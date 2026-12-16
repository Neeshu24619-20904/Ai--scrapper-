import asyncio
from collections.abc import AsyncIterable
from contextlib import asynccontextmanager
from datetime import datetime, timezone
import hashlib
import json
import logging
import os
from typing import Literal

from apscheduler.schedulers.asyncio import AsyncIOScheduler
from fastapi import Depends, FastAPI, Header, HTTPException, Request, status
from fastapi.middleware.cors import CORSMiddleware
from fastapi.sse import EventSourceResponse, ServerSentEvent
import httpx
from pydantic import BaseModel, Field
from sqlalchemy import func, or_, select, text
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.ai.advisory import generate_roi_advisory
from app.ai.embeddings import embed_texts
from app.auth import (
    create_access_token,
    get_current_user,
    hash_password,
    verify_password,
)
from app.database import AsyncSessionLocal, init_db
from app.models.tables import (
    MonitoredChannel,
    Opportunity,
    OpportunityMatch,
    UserAccount,
    UserProfile,
)
from app.scrapers.codeforces import fetch_upcoming_codeforces
from app.scrapers.devpost import fetch_devpost_hackathons
from app.scrapers.unstop import fetch_unstop_hackathons
from app.services.email_watcher import (
    DEFAULT_KEYWORDS,
    encrypt_secret,
    extract_structured_opportunity,
    infer_imap_host,
    persist_channel_item,
    poll_all_email_channels,
    sync_email_channel,
)

logger = logging.getLogger("uvicorn.error")
subscribers: set[tuple[int, asyncio.Queue[dict]]] = set()
scheduler = AsyncIOScheduler()
_scrape_lock = asyncio.Lock()

WHATSAPP_BRIDGE_URL = os.getenv("WHATSAPP_BRIDGE_URL", "http://127.0.0.1:8001")
INTERNAL_BRIDGE_SECRET = os.getenv("INTERNAL_BRIDGE_SECRET", "career-radar-internal")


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


async def execute_ingestion(
    db: AsyncSession, target_profile: UserProfile | None = None
) -> dict:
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
                await db.scalars(
                    select(Opportunity).where(Opportunity.id.not_in(matched_opp_ids))
                )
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
                    text(
                        "ALTER TABLE user_profiles ADD COLUMN IF NOT EXISTS account_id INTEGER UNIQUE;"
                    )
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
    scheduler.add_job(
        poll_all_email_channels,
        trigger="interval",
        minutes=15,
        id="poll_email_channels",
        replace_existing=True,
        max_instances=1,
    )
    scheduler.start()
    logger.info("APScheduler started (scrape: 4h, email channels: 15m).")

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


class ProfileSetupRequest(BaseModel):
    target_role: str
    resume_summary: str
    min_threshold: float = 0.25


class MatchActionRequest(BaseModel):
    status: Literal["unread", "saved", "dismissed", "completed"]


class EmailChannelCreateRequest(BaseModel):
    email: str = Field(min_length=5, max_length=255)
    password: str = Field(min_length=1, max_length=255)
    label: str = Field(default="Academic / Work Inbox", max_length=100)
    imap_host: str | None = None
    imap_port: int = 993
    keywords: list[str] | None = None


class WhatsAppAllowlistRequest(BaseModel):
    allowed_jids: list[str] = Field(default_factory=list)
    keywords: list[str] | None = None
    monitor_all_groups: bool = False


class WhatsAppIncomingPayload(BaseModel):
    message_id: str
    chat_jid: str
    is_group: bool = False
    group_subject: str = ""
    sender_name: str = "Unknown"
    text: str
    timestamp: int = 0


def serialize_user(account: UserAccount) -> dict:
    return {
        "id": account.id,
        "username": account.username,
        "email": account.email,
        "full_name": account.full_name,
        "mobile_number": account.mobile_number,
        "goal_prompt": account.goal_prompt,
    }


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
    [vector] = await embed_texts([embedding_input])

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

    prof_email = (payload.professional_email or "").strip().lower()
    if prof_email and prof_email != clean_email:
        db.add(
            MonitoredChannel(
                user_id=account.id,
                channel_type="imap",
                identifier=prof_email,
                label="Professional / Academic Email",
                allowlist_filter={
                    "keywords": ["deadline", "assignment", "exam", "interview", "oa"]
                },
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
    profile = await db.scalar(
        select(UserProfile).where(UserProfile.account_id == user.id)
    )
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
    profile = await db.scalar(
        select(UserProfile).where(UserProfile.account_id == user.id)
    )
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
        await db.scalars(
            select(Opportunity).where(Opportunity.id.not_in(matched_opp_ids))
        )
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
    profile = await db.scalar(
        select(UserProfile).where(UserProfile.account_id == user.id)
    )
    return await execute_ingestion(db, target_profile=profile)


@app.get("/matches")
async def list_matches(
    include_dismissed: bool = False,
    user: UserAccount = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    profile = await db.scalar(
        select(UserProfile).where(UserProfile.account_id == user.id)
    )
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
    profile = await db.scalar(
        select(UserProfile).where(UserProfile.account_id == user.id)
    )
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


# --- Multi-Email Channel Routes (Task 3) ---


@app.get("/channels")
async def list_channels(
    account: UserAccount = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    rows = (
        await db.scalars(
            select(MonitoredChannel)
            .where(MonitoredChannel.user_id == account.id)
            .order_by(MonitoredChannel.created_at.desc())
        )
    ).all()
    return [
        {
            "id": ch.id,
            "channel_type": ch.channel_type,
            "identifier": ch.identifier,
            "label": ch.label,
            "has_credentials": bool(ch.auth_credentials_enc),
            "allowlist_filter": ch.allowlist_filter or {},
            "is_active": ch.is_active,
            "last_synced_at": ch.last_synced_at.isoformat()
            if ch.last_synced_at
            else None,
        }
        for ch in rows
    ]


@app.post("/channels/email")
async def add_or_update_email_channel(
    payload: EmailChannelCreateRequest,
    account: UserAccount = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    clean_email = payload.email.strip().lower()
    host = (payload.imap_host or "").strip() or infer_imap_host(clean_email)
    enc_creds = encrypt_secret(
        json.dumps(
            {
                "imap_host": host,
                "imap_port": payload.imap_port,
                "password": payload.password,
            }
        )
    )
    keywords = payload.keywords if payload.keywords else DEFAULT_KEYWORDS

    existing = await db.scalar(
        select(MonitoredChannel).where(
            MonitoredChannel.user_id == account.id,
            MonitoredChannel.channel_type == "imap",
            MonitoredChannel.identifier == clean_email,
        )
    )
    if existing:
        existing.label = payload.label.strip() or existing.label
        existing.auth_credentials_enc = enc_creds
        existing.allowlist_filter = {"keywords": keywords}
        existing.is_active = True
        channel = existing
    else:
        channel = MonitoredChannel(
            user_id=account.id,
            channel_type="imap",
            identifier=clean_email,
            label=payload.label.strip() or "Email Inbox",
            auth_credentials_enc=enc_creds,
            allowlist_filter={"keywords": keywords},
            is_active=True,
        )
        db.add(channel)

    await db.commit()
    await db.refresh(channel)

    ingested = await sync_email_channel(db, channel, goal_prompt=account.goal_prompt)
    return {
        "id": channel.id,
        "identifier": channel.identifier,
        "imap_host": host,
        "ingested_count": ingested,
    }


@app.post("/channels/{channel_id}/sync")
async def trigger_channel_sync(
    channel_id: int,
    account: UserAccount = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    channel = await db.scalar(
        select(MonitoredChannel).where(
            MonitoredChannel.id == channel_id,
            MonitoredChannel.user_id == account.id,
        )
    )
    if not channel:
        raise HTTPException(status_code=404, detail="Channel not found.")
    if channel.channel_type != "imap":
        raise HTTPException(
            status_code=400, detail="Only IMAP channels support manual pull sync."
        )

    ingested = await sync_email_channel(db, channel, goal_prompt=account.goal_prompt)
    return {"channel_id": channel.id, "ingested_count": ingested}


@app.delete("/channels/{channel_id}")
async def delete_channel(
    channel_id: int,
    account: UserAccount = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    channel = await db.scalar(
        select(MonitoredChannel).where(
            MonitoredChannel.id == channel_id,
            MonitoredChannel.user_id == account.id,
        )
    )
    if not channel:
        raise HTTPException(status_code=404, detail="Channel not found.")
    await db.delete(channel)
    await db.commit()
    return {"deleted": True, "id": channel_id}


# --- WhatsApp Bridge Routes (Task 4) ---


@app.get("/channels/whatsapp/qr")
async def get_whatsapp_qr(_account: UserAccount = Depends(get_current_user)):
    try:
        async with httpx.AsyncClient(timeout=5.0) as client:
            resp = await client.get(f"{WHATSAPP_BRIDGE_URL}/qr")
            resp.raise_for_status()
            return resp.json()
    except Exception as exc:
        raise HTTPException(
            status_code=503,
            detail=f"WhatsApp bridge offline on {WHATSAPP_BRIDGE_URL}: {exc}",
        )


@app.get("/channels/whatsapp/groups")
async def get_whatsapp_groups(_account: UserAccount = Depends(get_current_user)):
    try:
        async with httpx.AsyncClient(timeout=10.0) as client:
            resp = await client.get(f"{WHATSAPP_BRIDGE_URL}/groups")
            if resp.status_code != 200:
                raise HTTPException(status_code=resp.status_code, detail=resp.text)
            return resp.json()
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(
            status_code=503, detail=f"WhatsApp bridge unavailable: {exc}"
        )


@app.post("/channels/whatsapp/allowlist")
async def configure_whatsapp_allowlist(
    payload: WhatsAppAllowlistRequest,
    account: UserAccount = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    keywords = payload.keywords if payload.keywords else DEFAULT_KEYWORDS
    filter_cfg = {
        "allowed_jids": payload.allowed_jids,
        "keywords": keywords,
        "monitor_all_groups": payload.monitor_all_groups,
    }

    existing = await db.scalar(
        select(MonitoredChannel).where(
            MonitoredChannel.user_id == account.id,
            MonitoredChannel.channel_type == "whatsapp_web",
        )
    )
    if existing:
        existing.allowlist_filter = filter_cfg
        existing.is_active = True
        channel = existing
    else:
        channel = MonitoredChannel(
            user_id=account.id,
            channel_type="whatsapp_web",
            identifier="whatsapp_primary",
            label="WhatsApp Groups & Notices",
            allowlist_filter=filter_cfg,
            is_active=True,
        )
        db.add(channel)

    await db.commit()
    await db.refresh(channel)
    return {"id": channel.id, "allowlist_filter": channel.allowlist_filter}


@app.post("/internal/ingest/whatsapp")
async def internal_ingest_whatsapp(
    payload: WhatsAppIncomingPayload,
    x_internal_secret: str = Header(default=""),
    db: AsyncSession = Depends(get_db),
):
    if x_internal_secret != INTERNAL_BRIDGE_SECRET:
        raise HTTPException(status_code=403, detail="Invalid internal bridge secret.")

    wa_channels = (
        await db.scalars(
            select(MonitoredChannel).where(
                MonitoredChannel.channel_type == "whatsapp_web",
                MonitoredChannel.is_active.is_(True),
            )
        )
    ).all()

    matched_users = 0
    for ch in wa_channels:
        cfg = ch.allowlist_filter or {}
        allowed_jids: list[str] = cfg.get("allowed_jids", [])
        monitor_all = bool(cfg.get("monitor_all_groups", False))
        keywords = [k.lower() for k in cfg.get("keywords", DEFAULT_KEYWORDS)]

        if not monitor_all and payload.chat_jid not in allowed_jids:
            continue

        text_lower = f"{payload.group_subject}\n{payload.text}".lower()
        if keywords and not any(kw in text_lower for kw in keywords):
            continue

        account = await db.scalar(
            select(UserAccount).where(UserAccount.id == ch.user_id)
        )
        source_label = (
            f"WhatsApp ({payload.group_subject})"
            if payload.group_subject
            else f"WhatsApp ({payload.sender_name})"
        )
        extracted = await extract_structured_opportunity(
            source_label=source_label,
            raw_title=payload.group_subject
            or f"WhatsApp alert from {payload.sender_name}",
            raw_content=payload.text,
            goal_prompt=account.goal_prompt if account else None,
        )
        if not extracted.get("is_actionable", True):
            continue

        deadline_at: datetime | None = None
        if extracted.get("deadline_iso"):
            try:
                deadline_at = datetime.fromisoformat(
                    str(extracted["deadline_iso"]).replace("Z", "+00:00")
                )
            except ValueError:
                deadline_at = None

        ext_hash = hashlib.sha256(
            f"{ch.user_id}:{payload.chat_jid}:{payload.message_id}".encode("utf-8")
        ).hexdigest()[:32]

        opp = await persist_channel_item(
            db,
            user_id=ch.user_id,
            channel_id=ch.id,
            source_tag="whatsapp",
            external_id=f"wa_{ext_hash}",
            title=str(extracted.get("title") or payload.text[:120]),
            category=str(extracted.get("category") or "notice"),
            raw_snippet=f"[{payload.group_subject or payload.sender_name}] {payload.text[:800]}",
            url="https://web.whatsapp.com",
            deadline_at=deadline_at,
            importance_note=str(
                extracted.get("importance_note")
                or f"Important WhatsApp update from {payload.group_subject or payload.sender_name}"
            ),
            tags=["whatsapp", payload.group_subject or "dm"],
        )
        if opp:
            ch.last_synced_at = datetime.now(timezone.utc)
            matched_users += 1
            await broadcast_event(
                ch.user_id,
                {
                    "type": "new_opportunity",
                    "match_id": opp.id,
                    "title": opp.title,
                    "source": opp.source,
                    "category": opp.category,
                    "url": opp.url,
                    "starts_at": None,
                    "deadline_at": opp.deadline_at.isoformat()
                    if opp.deadline_at
                    else None,
                    "tags": opp.tags or [],
                    "score": 0.85,
                    "roi_advisory": extracted.get("importance_note"),
                    "status": "unread",
                },
            )

    await db.commit()
    return {"processed": True, "matched_users": matched_users}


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
                yield ServerSentEvent(
                    event=payload.get("type", "message"), data=payload
                )
            except asyncio.TimeoutError:
                yield ServerSentEvent(comment="keepalive")
    finally:
        subscribers.discard(entry)