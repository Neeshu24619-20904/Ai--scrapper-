import asyncio
import logging
from collections.abc import AsyncIterable
from contextlib import asynccontextmanager
from typing import Literal
from sqlalchemy import func , or_ , select 

import httpx
from apscheduler.schedulers.asyncio import AsyncIOScheduler
from fastapi import Depends, FastAPI, HTTPException, Request, status
from fastapi.middleware.cors import CORSMiddleware
from fastapi.sse import EventSourceResponse, ServerSentEvent
from pydantic import BaseModel, Field
from sqlalchemy import select, text
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.ai.advisory import generate_roi_advisory
from app.ai.embeddings import embed_texts
from app.auth import create_access_token, get_current_user, hash_password, verify_password
from app.database import AsyncSessionLocal, init_db
from app.models.tables import Opportunity, OpportunityMatch, UserAccount, UserProfile
from app.scrapers.codeforces import fetch_upcoming_codeforces
from app.scrapers.devpost import fetch_devpost_hackathons
from app.scrapers.unstop import fetch_unstop_hackathons
from app.models.tables import (
    MonitoredChannel,
    Opportunity,
    OpportunityMatch,
    user_accounts,
    UserProfile,
)


logger = logging.getLogger("uvicorn.error")
subscribers: set[tuple[int, asyncio.Queue[dict]]] = set()
scheduler = AsyncIOScheduler()
_scrape_lock = asyncio.Lock()


async def broadcast_event(account_id: int, payload: dict) -> None:
    for sub_account_id, queue in list(subscribers):
        if sub_account_id == account_id:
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

    if profile.account_id:
        await broadcast_event(
            profile.account_id,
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
            },
        )
    return True


async def execute_ingestion(db: AsyncSession, target_profile: UserProfile | None = None) -> dict:
    profiles = (
        [target_profile]
        if target_profile
        else (await db.scalars(select(UserProfile))).all()
    )
    if not profiles:
        return {"error": "Create a profile at POST /profile first."}

    transport = httpx.AsyncHTTPTransport(retries=2)
    async with httpx.AsyncClient(transport=transport, follow_redirects=True) as client:
        results = await asyncio.gather(
            fetch_upcoming_codeforces(client),
            fetch_unstop_hackathons(client, limit=15),
            fetch_devpost_hackathons(client, limit=15),
            return_exceptions=True,
        )

        all_items = []
        failed_scrapers = 0
        for idx, res in enumerate(results):
            if isinstance(res, Exception):
                failed_scrapers += 1
                logger.warning("Scraper %s failed during ingest: %s", idx, res)
            else:
                all_items.extend(res)

        if failed_scrapers == len(results) and not all_items:
            logger.error("All %s scrapers failed during ingestion.", len(results))
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail="All opportunity scrapers failed. Check backend logs for details.",
            )

        if all_items:
            vectors = await embed_texts([item.embedding_text for item in all_items])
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
                )
                await db.execute(stmt)
            await db.flush()

        pushed_count = 0
        for profile in profiles:
            matched_opp_ids = select(OpportunityMatch.opportunity_id).where(
                OpportunityMatch.user_id == profile.id
            )
            unmatched_opps = (
                await db.scalars(select(Opportunity).where(Opportunity.id.not_in(matched_opp_ids)))
            ).all()
            for opp in unmatched_opps:
                if await score_and_push_opportunity(db, client, profile, opp):
                    pushed_count += 1

    await db.commit()
    return {"scraped": len(all_items), "matched_and_streamed": pushed_count}


async def scheduled_scrape_job() -> None:
    if _scrape_lock.locked():
        logger.info("APScheduler: Scrape already in progress; skipping duplicate run.")
        return
    async with _scrape_lock:
        logger.info("APScheduler: Running background opportunity scrape...")
        try:
            async with AsyncSessionLocal() as session:
                result = await execute_ingestion(session)
                logger.info("APScheduler: Background scrape finished -> %s", result)
        except Exception:
            logger.exception("APScheduler: Background scrape failed")


@asynccontextmanager
async def lifespan(app: FastAPI):
    for attempt in range(1, 11):
        try:
            await init_db()
            async with AsyncSessionLocal() as session:
                await session.execute(
                    text("ALTER TABLE user_profiles ADD COLUMN IF NOT EXISTS account_id INTEGER UNIQUE;")
                )
                await session.commit()
            break
        except Exception as exc:
            if attempt == 10:
                raise
            logger.warning("Database not ready (%s/10): %s — retrying...", attempt, exc)
            await asyncio.sleep(2)

    scheduler.add_job(
        scheduled_scrape_job,
        trigger="interval",
        hours=4,
        id="career_radar_scrape",
        replace_existing=True,
        max_instances=1,
    )
    scheduler.start()
    logger.info("APScheduler started (interval: every 4 hours).")

    startup_scrape_task: asyncio.Task | None = None
    async with AsyncSessionLocal() as session:
        has_profile = await session.scalar(select(UserProfile.id).limit(1))
    if has_profile is not None:
        logger.info("Existing profile(s) detected; triggering immediate initial scrape.")
        startup_scrape_task = asyncio.create_task(scheduled_scrape_job())

    try:
        yield
    finally:
        if startup_scrape_task and not startup_scrape_task.done():
            startup_scrape_task.cancel()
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


class RegisterRequest(BaseModel):
    username: str = Field(min_length=3, max_length=80)
    email: str = Field(min_length=5, max_length=255)
    full_name: str = Field(min_length=1, max_length=160)
    password: str = Field(min_length=6, max_length=128)
    mobile_number: str | None = Field(default=None, max_length=32)
    professional_email: str | None = Field(default=None, max_length=255)
    goal_prompt: str | None = None
    target_role: str = "Software & AI Infrastructure Engineer"
    resume_summary: str = ""


class LoginRequest(BaseModel):
    username: str = Field(min_length=1, max_length=255)
    password: str = Field(min_length=1, max_length=128)

def serialize_user(account: UserAccount) -> dict:
    return {
        "id": account.id,
        "username": account.username,
        "email": account.email,
        "full_name": account.full_name,
        "mobile_number": account.mobile_number,
        "goal_prompt": account.goal_prompt,
    }
class ProfileSetupRequest(BaseModel):
    target_role: str
    resume_summary: str
    min_threshold: float = 0.25


class MatchActionRequest(BaseModel):
    status: Literal["unread", "saved", "dismissed", "completed"]





@app.post("/auth/register")
async def register(payload: RegisterRequest, db: AsyncSession = Depends(get_db)):
    clean_username = payload.username.strip().lower()
    clean_email = payload.email.strip().lower()

    existing = await db.scalar(
        select(UserAccount).where(
            or_(
                func.lower(UserAccount.username) == clean_username,
                func.lower(UserAccount.email) == clean_email,
            )
        )
    )
    if existing:
        raise HTTPException(
            status_code=409,
            detail="Username or primary email is already registered.",
        )

    goal_text = (payload.goal_prompt or "").strip()
    role_text = payload.target_role.strip() or "Software Engineer"
    summary_text = payload.resume_summary.strip() or goal_text or role_text
    embedding_input = f"Role: {role_text}\nGoal: {goal_text}\nSkills: {summary_text}"
    vector = encode_text(embedding_input)

    account = UserAccount(
        username=clean_username,
        email=clean_email,
        full_name=payload.full_name.strip(),
        password_hash=hash_password(payload.password),
        mobile_number=(payload.mobile_number or "").strip() or None,
        goal_prompt=goal_text or None,
        profile_embedding=vector,
    )
    db.add(account)
    await db.flush()

    profile = UserProfile(
        account_id=account.id,
        target_role=role_text,
        resume_summary=summary_text,
        profile_embedding=vector,
        min_threshold=0.25,
    )
    db.add(profile)

    # Auto-register optional academic/company email into monitored_channels
    prof_email = (payload.professional_email or "").strip().lower()
    if prof_email and prof_email != clean_email:
        db.add(
            MonitoredChannel(
                user_id=account.id,
                channel_type="imap",
                identifier=prof_email,
                label="Professional / Academic Email",
                allowlist_filter={"keywords": ["deadline", "assignment", "exam", "interview", "oa"]},
                is_active=True,
            )
        )

    await db.commit()
    await db.refresh(account)

    token = create_access_token(account)
    return {
        "access_token": token,
        "token_type": "bearer",
        "user": serialize_user(account),
    }


@app.post("/auth/login")
async def login(payload: LoginRequest, db: AsyncSession = Depends(get_db)):
    identifier = payload.username.strip().lower()
    account = await db.scalar(
        select(UserAccount).where(
            or_(
                func.lower(UserAccount.username) == identifier,
                func.lower(UserAccount.email) == identifier,
            )
        )
    )
    if not account or not verify_password(payload.password, account.password_hash):
        raise HTTPException(
            status_code=401,
            detail="Invalid username or password.",
        )

    token = create_access_token(account)
    return {
        "access_token": token,
        "token_type": "bearer",
        "user": serialize_user(account),
    }


@app.get("/auth/me")
async def auth_me(account: UserAccount = Depends(get_current_user)):
    return serialize_user(account)

    
@app.get("/health")
async def health():
    return {"status": "ok"}



@app.get("/profile")
async def get_profile(
    user: UserAccount = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    profile = await db.scalar(select(UserProfile).where(UserProfile.account_id == user.id))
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
async def upsert_profile(
    body: ProfileSetupRequest,
    user: UserAccount = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    [vec] = await embed_texts(
        [f"Target Role: {body.target_role}. Skills & Experience: {body.resume_summary}"]
    )
    profile = await db.scalar(select(UserProfile).where(UserProfile.account_id == user.id))
    if profile:
        profile.target_role = body.target_role
        profile.resume_summary = body.resume_summary
        profile.profile_embedding = vec
        profile.min_threshold = body.min_threshold
    else:
        profile = UserProfile(
            account_id=user.id,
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
async def run_ingestion(
    user: UserAccount = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    profile = await db.scalar(select(UserProfile).where(UserProfile.account_id == user.id))
    return await execute_ingestion(db, target_profile=profile)


@app.get("/matches")
async def list_matches(
    include_dismissed: bool = False,
    user: UserAccount = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    profile = await db.scalar(select(UserProfile).where(UserProfile.account_id == user.id))
    if not profile:
        return []

    query = (
        select(OpportunityMatch, Opportunity)
        .join(Opportunity, Opportunity.id == OpportunityMatch.opportunity_id)
        .where(OpportunityMatch.user_id == profile.id)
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
    user: UserAccount = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    profile = await db.scalar(select(UserProfile).where(UserProfile.account_id == user.id))
    match = await db.scalar(
        select(OpportunityMatch).where(
            OpportunityMatch.id == match_id,
            OpportunityMatch.user_id == (profile.id if profile else -1),
        )
    )
    if not match:
        raise HTTPException(status_code=404, detail="Match not found")

    match.status = body.status
    await db.commit()

    await broadcast_event(
        user.id,
        {
            "type": "match_updated",
            "match_id": match.id,
            "status": match.status,
        },
    )
    return {"match_id": match.id, "status": match.status}


@app.get("/stream", response_class=EventSourceResponse)
async def stream_opportunities(
    request: Request,
    user: UserAccount = Depends(get_current_user),
) -> AsyncIterable[ServerSentEvent]:
    queue: asyncio.Queue[dict] = asyncio.Queue()
    entry = (user.id, queue)
    subscribers.add(entry)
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
        subscribers.discard(entry)