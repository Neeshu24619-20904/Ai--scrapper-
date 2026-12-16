import asyncio
import base64
from datetime import datetime, timedelta, timezone
import email
from email.header import decode_header
from email.message import Message
import hashlib
import imaplib
import io
import json
import logging
import math
import os
import re
from typing import Any

from cryptography.fernet import Fernet
import httpx
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.database import AsyncSessionLocal
from app.models.tables import (
    MonitoredChannel,
    Opportunity,
    OpportunityMatch,
    UserFeedItem,
    UserProfile,
)

logger = logging.getLogger("career_radar.email_watcher")

DEFAULT_KEYWORDS = [
    "deadline",
    "assignment",
    "exam",
    "quiz",
    "submission",
    "submit",
    "due",
    "interview",
    "online assessment",
    "oa",
    "shortlist",
    "hackathon",
    "contest",
    "notice",
]

DOMAIN_IMAP_MAP = {
    "gmail.com": "imap.gmail.com",
    "googlemail.com": "imap.gmail.com",
    "outlook.com": "outlook.office365.com",
    "hotmail.com": "outlook.office365.com",
    "live.com": "outlook.office365.com",
    "yahoo.com": "imap.mail.yahoo.com",
}

_EMBEDDER = None


def _get_fernet() -> Fernet:
    secret = os.getenv("JWT_SECRET", "career-radar-dev-secret-key").encode("utf-8")
    digest = hashlib.sha256(secret).digest()
    return Fernet(base64.urlsafe_b64encode(digest))


def encrypt_secret(raw_value: str) -> str:
    return _get_fernet().encrypt(raw_value.encode("utf-8")).decode("utf-8")


def decrypt_secret(enc_value: str) -> str:
    return _get_fernet().decrypt(enc_value.encode("utf-8")).decode("utf-8")


def infer_imap_host(email_address: str) -> str:
    domain = email_address.split("@")[-1].strip().lower()
    return DOMAIN_IMAP_MAP.get(domain, f"imap.{domain}")


def compute_384_embedding(text: str) -> list[float]:
    """Use sentence-transformers all-MiniLM-L6-v2 if available, else deterministic 384-d vector."""
    global _EMBEDDER
    if _EMBEDDER is None:
        try:
            from sentence_transformers import SentenceTransformer

            _EMBEDDER = SentenceTransformer("all-MiniLM-L6-v2")
        except Exception:
            _EMBEDDER = False

    if _EMBEDDER:
        vec = _EMBEDDER.encode(text, normalize_embeddings=True)
        return [float(x) for x in vec.tolist()]

    # Deterministic 384-d hashed bag-of-words fallback
    vec = [0.0] * 384
    tokens = re.findall(r"[a-z0-9_+#.-]+", text.lower())
    for tok in tokens:
        h = int(hashlib.sha256(tok.encode("utf-8")).hexdigest(), 16)
        idx = h % 384
        sign = 1.0 if ((h >> 8) & 1) == 0 else -1.0
        vec[idx] += sign
    norm = math.sqrt(sum(v * v for v in vec)) or 1.0
    return [v / norm for v in vec]


def cosine_similarity(a: list[float], b: list[float]) -> float:
    if not a or not b or len(a) != len(b):
        return 0.5
    dot = sum(x * y for x, y in zip(a, b))
    na = math.sqrt(sum(x * x for x in a)) or 1.0
    nb = math.sqrt(sum(y * y for y in b)) or 1.0
    return max(0.0, min(1.0, dot / (na * nb)))


def compute_urgency_score(deadline_at: datetime | None) -> float:
    if not deadline_at:
        return 0.25
    now = datetime.now(timezone.utc)
    if deadline_at.tzinfo is None:
        deadline_at = deadline_at.replace(tzinfo=timezone.utc)
    hours_left = (deadline_at - now).total_seconds() / 3600.0
    if hours_left <= 0:
        return 0.10
    if hours_left <= 24:
        return 1.0
    if hours_left <= 72:
        return 0.85
    if hours_left <= 168:
        return 0.65
    return 0.40


def _decode_mime_header(value: str | None) -> str:
    if not value:
        return ""
    parts = decode_header(value)
    decoded: list[str] = []
    for chunk, charset in parts:
        if isinstance(chunk, bytes):
            decoded.append(chunk.decode(charset or "utf-8", errors="replace"))
        else:
            decoded.append(chunk)
    return "".join(decoded).strip()


def _extract_pdf_text(pdf_bytes: bytes) -> str:
    try:
        from pypdf import PdfReader

        reader = PdfReader(io.BytesIO(pdf_bytes))
        pages = [page.extract_text() or "" for page in reader.pages[:5]]
        return "\n".join(pages).strip()
    except Exception:
        return ""


def _parse_email_message(msg: Message) -> tuple[str, str]:
    """Extract plain text body and up to 3,000 chars of PDF attachment text."""
    body_chunks: list[str] = []
    attachment_chunks: list[str] = []

    if msg.is_multipart():
        for part in msg.walk():
            content_type = part.get_content_type()
            disposition = str(part.get("Content-Disposition") or "").lower()
            filename = _decode_mime_header(part.get_filename())

            if content_type == "text/plain" and "attachment" not in disposition:
                payload = part.get_payload(decode=True)
                if payload:
                    charset = part.get_content_charset() or "utf-8"
                    body_chunks.append(payload.decode(charset, errors="replace"))
            elif content_type == "application/pdf" or filename.lower().endswith(".pdf"):
                payload = part.get_payload(decode=True)
                if payload:
                    pdf_text = _extract_pdf_text(payload)
                    if pdf_text:
                        attachment_chunks.append(f"[PDF: {filename}]\n{pdf_text[:2500]}")
    else:
        payload = msg.get_payload(decode=True)
        if payload:
            charset = msg.get_content_charset() or "utf-8"
            body_chunks.append(payload.decode(charset, errors="replace"))

    body_text = "\n".join(body_chunks).strip()
    att_text = "\n".join(attachment_chunks).strip()
    return body_text[:4000], att_text[:3000]


def _fetch_imap_messages_sync(
    host: str,
    port: int,
    username: str,
    password: str,
    max_messages: int = 20,
) -> list[dict[str, str]]:
    results: list[dict[str, str]] = []
    mail = imaplib.IMAP4_SSL(host, port)
    try:
        mail.login(username, password)
        mail.select("INBOX")
        status, data = mail.search(None, "ALL")
        if status != "OK" or not data or not data[0]:
            return results

        msg_ids = data[0].split()[-max_messages:]
        for num in reversed(msg_ids):
            res_status, msg_data = mail.fetch(num, "(RFC822)")
            if res_status != "OK" or not msg_data:
                continue
            raw_bytes = None
            for item in msg_data:
                if isinstance(item, tuple):
                    raw_bytes = item[1]
                    break
            if not raw_bytes:
                continue

            parsed = email.message_from_bytes(raw_bytes)
            message_id = _decode_mime_header(parsed.get("Message-ID")) or f"imap-{num.decode()}"
            subject = _decode_mime_header(parsed.get("Subject")) or "(No Subject)"
            sender = _decode_mime_header(parsed.get("From"))
            date_hdr = _decode_mime_header(parsed.get("Date"))
            body_text, att_text = _parse_email_message(parsed)

            results.append(
                {
                    "message_id": message_id,
                    "subject": subject,
                    "sender": sender,
                    "date": date_hdr,
                    "body": body_text,
                    "attachments": att_text,
                }
            )
    finally:
        try:
            mail.logout()
        except Exception:
            pass
    return results


def _fallback_extract_deadline(title: str, content: str) -> dict[str, Any]:
    """Deterministic fallback parser for deadlines when no LLM endpoint is configured."""
    combined = f"{title}\n{content}"
    deadline_dt: datetime | None = None

    iso_match = re.search(
        r"\b(20\d{2}-\d{2}-\d{2})(?:[T\s](\d{2}:\d{2}))?\b", combined
    )
    if iso_match:
        date_str = iso_match.group(1)
        time_str = iso_match.group(2) or "23:59"
        try:
            deadline_dt = datetime.fromisoformat(f"{date_str}T{time_str}:00+00:00")
        except ValueError:
            deadline_dt = None
    elif re.search(r"\btomorrow\b", combined, re.IGNORECASE):
        deadline_dt = datetime.now(timezone.utc) + timedelta(days=1)

    lower = combined.lower()
    if any(k in lower for k in ["assignment", "exam", "quiz", "lab", "course", "syllabus"]):
        category = "academic"
    elif any(k in lower for k in ["interview", "oa", "assessment", "intern", "hiring"]):
        category = "internship"
    elif any(k in lower for k in ["contest", "hackathon", "codeforces", "gsoc"]):
        category = "contest"
    else:
        category = "notice"

    return {
        "is_actionable": True,
        "title": title[:280],
        "category": category,
        "deadline_iso": deadline_dt.isoformat() if deadline_dt else None,
        "importance_note": f"Extracted from monitored channel ({category}).",
    }


async def extract_structured_opportunity(
    source_label: str,
    raw_title: str,
    raw_content: str,
    goal_prompt: str | None = None,
) -> dict[str, Any]:
    """Extract structured opportunity metadata using OpenAI-compatible LLM or heuristic fallback."""
    api_key = os.getenv("OPENAI_API_KEY") or os.getenv("LLM_API_KEY")
    base_url = os.getenv("LLM_BASE_URL", "https://api.openai.com/v1").rstrip("/")
    model = os.getenv("LLM_MODEL", "gpt-4o-mini")

    if not api_key and "127.0.0.1" not in base_url and "localhost" not in base_url:
        return _fallback_extract_deadline(raw_title, raw_content)

    now_iso = datetime.now(timezone.utc).isoformat()
    system_prompt = (
        "You extract actionable deadlines, contests, OAs, and announcements for a student/developer. "
        "Return ONLY valid JSON with keys: "
        '{"is_actionable": bool, "title": str, "category": "academic"|"contest"|"internship"|"notice", '
        '"deadline_iso": str|null, "importance_note": str}. '
        f"Current UTC time is {now_iso}."
    )
    user_msg = (
        f"User Goal: {goal_prompt or 'Software & AI Engineering'}\n"
        f"Source: {source_label}\n"
        f"Title: {raw_title}\n"
        f"Content:\n{raw_content[:3000]}"
    )

    try:
        headers = {"Content-Type": "application/json"}
        if api_key:
            headers["Authorization"] = f"Bearer {api_key}"
        async with httpx.AsyncClient(timeout=15.0) as client:
            resp = await client.post(
                f"{base_url}/chat/completions",
                headers=headers,
                json={
                    "model": model,
                    "messages": [
                        {"role": "system", "content": system_prompt},
                        {"role": "user", "content": user_msg},
                    ],
                    "temperature": 0.1,
                    "response_format": {"type": "json_object"},
                },
            )
            resp.raise_for_status()
            content = resp.json()["choices"][0]["message"]["content"]
            parsed = json.loads(content)
            if isinstance(parsed, dict) and "title" in parsed:
                return parsed
    except Exception as exc:
        logger.debug("LLM extraction fallback triggered: %s", exc)

    return _fallback_extract_deadline(raw_title, raw_content)


async def persist_channel_item(
    db: AsyncSession,
    *,
    user_id: int,
    channel_id: int | None,
    source_tag: str,
    external_id: str,
    title: str,
    category: str,
    raw_snippet: str,
    url: str,
    deadline_at: datetime | None,
    importance_note: str,
    tags: list[str],
) -> Opportunity | None:
    """Insert an Opportunity and link it to OpportunityMatch + UserFeedItem for the user."""
    existing = await db.scalar(
        select(Opportunity).where(Opportunity.external_id == external_id)
    )
    if existing:
        return None

    embed_text = f"{title}\nCategory: {category}\n{raw_snippet[:1000]}"
    event_vec = compute_384_embedding(embed_text)

    opp = Opportunity(
        channel_id=channel_id,
        source=source_tag,
        external_id=external_id,
        title=title[:300],
        category=category[:50],
        raw_snippet=raw_snippet[:4000],
        url=url[:600],
        deadline_at=deadline_at,
        tags=tags,
        embedding_text=embed_text,
        event_embedding=event_vec,
    )
    db.add(opp)
    await db.flush()

    profile = await db.scalar(
        select(UserProfile).where(UserProfile.account_id == user_id)
    )
    sim_score = (
        cosine_similarity(list(profile.profile_embedding), event_vec)
        if profile and profile.profile_embedding is not None
        else 0.65
    )
    urgency = compute_urgency_score(deadline_at)
    final_priority = round(0.55 * sim_score + 0.45 * urgency, 4)

    if profile:
        db.add(
            OpportunityMatch(
                user_id=profile.id,
                opportunity_id=opp.id,
                similarity_score=round(sim_score, 4),
                roi_advisory=importance_note,
                status="unread",
            )
        )

    db.add(
        UserFeedItem(
            user_id=user_id,
            opportunity_id=opp.id,
            similarity_score=round(sim_score, 4),
            urgency_score=round(urgency, 4),
            final_priority_score=final_priority,
            ai_importance_note=importance_note,
            status="unread",
        )
    )
    return opp


async def sync_email_channel(
    db: AsyncSession, channel: MonitoredChannel, goal_prompt: str | None = None
) -> int:
    """Poll one IMAP MonitoredChannel and ingest matching deadline/academic emails."""
    if not channel.auth_credentials_enc:
        return 0

    try:
        creds = json.loads(decrypt_secret(channel.auth_credentials_enc))
    except Exception as exc:
        logger.warning("Failed to decrypt credentials for channel %s: %s", channel.id, exc)
        return 0

    host = creds.get("imap_host") or infer_imap_host(channel.identifier)
    port = int(creds.get("imap_port", 993))
    password = creds.get("password", "")
    if not password:
        return 0

    raw_emails = await asyncio.to_thread(
        _fetch_imap_messages_sync, host, port, channel.identifier, password, 20
    )

    keywords = [
        k.lower()
        for k in (channel.allowlist_filter or {}).get("keywords", DEFAULT_KEYWORDS)
    ]

    inserted = 0
    for item in raw_emails:
        haystack = f"{item['subject']}\n{item['body']}\n{item['attachments']}".lower()
        if keywords and not any(kw in haystack for kw in keywords):
            continue

        ext_hash = hashlib.sha256(
            f"{channel.id}:{item['message_id']}".encode("utf-8")
        ).hexdigest()[:32]
        external_id = f"email_{ext_hash}"

        already = await db.scalar(
            select(Opportunity.id).where(Opportunity.external_id == external_id)
        )
        if already:
            continue

        extracted = await extract_structured_opportunity(
            source_label=f"Email ({channel.identifier})",
            raw_title=item["subject"],
            raw_content=f"From: {item['sender']}\n{item['body']}\n{item['attachments']}",
            goal_prompt=goal_prompt,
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

        opp = await persist_channel_item(
            db,
            user_id=channel.user_id,
            channel_id=channel.id,
            source_tag="email",
            external_id=external_id,
            title=str(extracted.get("title") or item["subject"]),
            category=str(extracted.get("category") or "academic"),
            raw_snippet=f"From {item['sender']}: {item['body'][:600]}",
            url=f"mailto:{channel.identifier}",
            deadline_at=deadline_at,
            importance_note=str(
                extracted.get("importance_note")
                or f"Important email from {item['sender']}"
            ),
            tags=["email", channel.label or "inbox"],
        )
        if opp:
            inserted += 1

    channel.last_synced_at = datetime.now(timezone.utc)
    await db.commit()
    return inserted


async def poll_all_email_channels() -> int:
    """Background APScheduler entrypoint to sync all active IMAP channels."""
    total = 0
    async with AsyncSessionLocal() as db:
        channels = (
            await db.scalars(
                select(MonitoredChannel).where(
                    MonitoredChannel.is_active.is_(True),
                    MonitoredChannel.channel_type == "imap",
                )
            )
        ).all()
        for ch in channels:
            try:
                total += await sync_email_channel(db, ch)
            except Exception as exc:
                logger.error("Error syncing email channel %s: %s", ch.id, exc)
    return total