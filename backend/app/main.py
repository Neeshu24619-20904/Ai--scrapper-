import asyncio
import logging
from collections.abc import AsyncIterable
from contextlib import asynccontextmanager
from typing import Literal

import httpx
from apscheduler.schedulers.asyncio import AsyncIOScheduler
from fastapi import Depends, FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.sse import EventSourceResponse, ServerSentEvent
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.ai.advisory import generate_roi_advisory
from app.ai.embeddings import embed_texts
from app.database import AsyncSessionLocal, init_db
from app.models.tables import Opportunity, OpportunityMatch, UserProfile
from app.scrapers.codeforces import fetch_upcoming_codeforces
from app.scrapers.devpost import fetch_devpost_hackathons
from app.scrapers.unstop import fetch_unstop_hackathons

logger = logging.getLogger("uvicorn.error")
subscribers: set[asyncio.Queue[dict]] = set()
scheduler = AsyncIOScheduler()


async def broadcast_event(payload: dict) -> None:
    for queue in list(subscribers):
        await queue.put(payload)


async def score_and_push_opportunity(
    db: AsyncSession,
    client: httpx.AsyncClient,
    profile: UserProfile,
    opp: Opportunity,
) -> bool:
    sim_stmt = select(
        1 - Opportunity.event_embedding.cosine_distance(profile.profile_embedding)
    ).where(Opportunity.id == opp.id)
    score = float(await db.scalar(sim_stmt) or 0.0)

    if score < profile.min_threshold:
        return False

    advisory = await generate_roi_advisory(
        client=client,
        target_role=profile.target_role,
        resume_summary=profile.resume_summary,
        event_title=opp.title,
        event_summary=opp.embedding_text,
        score=score,
    )

    match_row = OpportunityMatch(
        user_id=profile.id,
        opportunity_id=opp.id,
        similarity_score=score,
        roi_advisory=advisory,
    )
    db.add(match_row)
    await db.flush()

    await broadcast_event(
        {
            "type": "new_opportunity",
            "match_id": match_row.id,
            "title": opp.title,
            "source": opp.source,
            "category": opp.category,
            "url": opp.url,
            "starts_at": opp.starts_at.isoformat() if opp.starts_at else None,
            "deadline_at": opp.deadline_at.isoformat() if opp.deadline_at else None,
            "tags": opp.tags or [],
            "score": round(score, 3),
            "roi_advisory": advisory,
            "status": "unread",
        }
    )
    return True


async def execute_ingestion(db: AsyncSession) -> dict:
    profile = await db.scalar(select(UserProfile).limit(1))
    if not profile:
        return {"error": "Create a profile at POST /profile first."}

    transport = httpx.AsyncHTTPTransport(retries=2)
    async with httpx.AsyncClient(transport=transport) as client:
        results = await asyncio.gather(
            fetch_upcoming_codeforces(client),
            fetch_unstop_hackathons(client, limit=15),
            fetch_devpost_hackathons(client, limit=15),
            return_exceptions=True,
        )

        all_items = []
        for idx, res in enumerate(results):
            if isinstance(res, Exception):
                logger.warning("Scraper %s failed during ingest: %s", idx, res)
            else:
                all_items.extend(res)

        if not all_items:
            return {"scraped": 0, "matched_and_streamed": 0}

        vectors = await embed_texts([item.embedding_text for item in all_items])
        pushed_count = 0

        for item, vec in zip(all_items, vectors):
            stmt = (
                pg_insert(Opportunity)
                .values(
                    source=item.source,
                    external_id=item.external_id,
                    title=item.title,
                    category=item.category,
                    url=str(item.url),
                    starts_at=item.starts_at,
                    deadline_at=item.deadline_at,
                    tags=item.tags,
                    embedding_text=item.embedding_text,
                    event_embedding=vec,
                )
                .on_conflict_do_nothing(index_elements=["external_id"])
                .returning(Opportunity.id)
            )
            opp_id = await db.scalar(stmt)
            if not opp_id:
                continue

            opp = await db.scalar(select(Opportunity).where(Opportunity.id == opp_id))
            if opp and await score_and_push_opportunity(db, client, profile, opp):
                pushed_count += 1

    await db.commit()
    return {"scraped": len(all_items), "matched_and_streamed": pushed_count}


async def scheduled_scrape_job() -> None:
    logger.info("APScheduler: Running background opportunity scrape...")
    async with AsyncSessionLocal() as session:
        result = await execute_ingestion(session)
        logger.info("APScheduler: Background scrape finished -> %s", result)


@asynccontextmanager
async def lifespan(app: FastAPI):
    await init_db()
    scheduler.add_job(
        scheduled_scrape_job,
        trigger="interval",
        hours=4,
        id="career_radar_scrape",
        replace_existing=True,
    )
    scheduler.start()
    logger.info("APScheduler started (interval: every 4 hours).")
    try:
        yield
    finally:
        scheduler.shutdown(wait=False)


app = FastAPI(title="Career Radar Engine", lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://localhost:3000",
        "http://127.0.0.1:3000",
        "tauri://localhost",
        "http://tauri.localhost",
    ],
    allow_methods=["*"],
    allow_headers=["*"],
)


async def get_db() -> AsyncIterable[AsyncSession]:
    async with AsyncSessionLocal() as session:
        yield session


class ProfileSetupRequest(BaseModel):
    target_role: str
    resume_summary: str
    min_threshold: float = 0.25


class MatchActionRequest(BaseModel):
    status: Literal["unread", "saved", "dismissed", "completed"]


@app.get("/profile")
async def get_profile(db: AsyncSession = Depends(get_db)):
    profile = await db.scalar(select(UserProfile).limit(1))
    if not profile:
        return {"configured": False}
    return {
        "configured": True,
        "target_role": profile.target_role,
        "resume_summary": profile.resume_summary,
        "min_threshold": profile.min_threshold,
        "updated_at": profile.updated_at,
    }


@app.post("/profile")
async def upsert_profile(body: ProfileSetupRequest, db: AsyncSession = Depends(get_db)):
    [vec] = await embed_texts(
        [f"Target Role: {body.target_role}. Skills & Experience: {body.resume_summary}"]
    )
    profile = await db.scalar(select(UserProfile).limit(1))
    if profile:
        profile.target_role = body.target_role
        profile.resume_summary = body.resume_summary
        profile.profile_embedding = vec
        profile.min_threshold = body.min_threshold
    else:
        profile = UserProfile(
            target_role=body.target_role,
            resume_summary=body.resume_summary,
            profile_embedding=vec,
            min_threshold=body.min_threshold,
        )
        db.add(profile)
    await db.flush()

    existing_rows = (
        await db.execute(
            select(OpportunityMatch, Opportunity)
            .join(Opportunity, Opportunity.id == OpportunityMatch.opportunity_id)
            .where(OpportunityMatch.user_id == profile.id)
        )
    ).all()
    for match_row, opp in existing_rows:
        sim_stmt = select(
            1 - Opportunity.event_embedding.cosine_distance(profile.profile_embedding)
        ).where(Opportunity.id == opp.id)
        match_row.similarity_score = float(await db.scalar(sim_stmt) or 0.0)

    matched_opp_ids = select(OpportunityMatch.opportunity_id).where(
        OpportunityMatch.user_id == profile.id
    )
    unmatched_opps = (
        await db.scalars(select(Opportunity).where(Opportunity.id.not_in(matched_opp_ids)))
    ).all()

    newly_matched = 0
    async with httpx.AsyncClient() as client:
        for opp in unmatched_opps:
            if await score_and_push_opportunity(db, client, profile, opp):
                newly_matched += 1

    await db.commit()
    return {
        "status": "saved",
        "target_role": profile.target_role,
        "min_threshold": profile.min_threshold,
        "newly_matched": newly_matched,
    }


@app.post("/ingest/run")
async def run_ingestion(db: AsyncSession = Depends(get_db)):
    return await execute_ingestion(db)


@app.get("/matches")
async def list_matches(include_dismissed: bool = False, db: AsyncSession = Depends(get_db)):
    query = (
        select(OpportunityMatch, Opportunity)
        .join(Opportunity, Opportunity.id == OpportunityMatch.opportunity_id)
        .order_by(OpportunityMatch.similarity_score.desc())
        .limit(30)
    )
    if not include_dismissed:
        query = query.where(OpportunityMatch.status != "dismissed")

    rows = (await db.execute(query)).all()
    return [
        {
            "match_id": match.id,
            "title": opp.title,
            "source": opp.source,
            "category": opp.category,
            "url": opp.url,
            "starts_at": opp.starts_at,
            "deadline_at": opp.deadline_at,
            "tags": opp.tags or [],
            "similarity_score": round(match.similarity_score, 3),
            "roi_advisory": match.roi_advisory,
            "status": match.status,
        }
        for match, opp in rows
    ]


@app.patch("/matches/{match_id}")
async def update_match_status(
    match_id: int,
    body: MatchActionRequest,
    db: AsyncSession = Depends(get_db),
):
    match = await db.scalar(select(OpportunityMatch).where(OpportunityMatch.id == match_id))
    if not match:
        raise HTTPException(status_code=404, detail="Match not found")

    match.status = body.status
    await db.commit()

    await broadcast_event(
        {
            "type": "match_updated",
            "match_id": match.id,
            "status": match.status,
        }
    )
    return {"match_id": match.id, "status": match.status}


@app.get("/stream", response_class=EventSourceResponse)
async def stream_opportunities(request: Request) -> AsyncIterable[ServerSentEvent]:
    queue: asyncio.Queue[dict] = asyncio.Queue()
    subscribers.add(queue)
    try:
        yield ServerSentEvent(event="connected", data={"status": "listening"})
        while True:
            if await request.is_disconnected():
                break
            try:
                payload = await asyncio.wait_for(queue.get(), timeout=15.0)
                yield ServerSentEvent(event=payload.get("type", "message"), data=payload)
            except asyncio.TimeoutError:
                yield ServerSentEvent(comment="keepalive")
    finally:
        subscribers.discard(queue)
