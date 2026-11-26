
from datetime import datetime, timezone
import httpx
from app.schemas.opportunity import OpportunityItem

CODEFORCES_CONTEST_API = "https://codeforces.com/api/contest.list"


async def fetch_upcoming_codeforces(client: httpx.AsyncClient) -> list[OpportunityItem]:
    response = await client.get(CODEFORCES_CONTEST_API, params={"gym": "false"}, timeout=15.0)
    response.raise_for_status()
    payload = response.json()

    if payload.get("status") != "OK":
        raise RuntimeError(f"Codeforces API error: {payload.get('comment', 'Unknown error')}")

    opportunities: list[OpportunityItem] = []

    for contest in payload.get("result", []):
        if contest.get("phase") != "BEFORE":
            continue

        contest_id = contest["id"]
        name = contest["name"]
        contest_type = contest.get("type", "CF")
        duration_mins = contest.get("durationSeconds", 0) // 60
        start_ts = contest.get("startTimeSeconds")

        starts_at = (
            datetime.fromtimestamp(start_ts, tz=timezone.utc)
            if start_ts is not None
            else None
        )

        semantic_summary = (
            f"Competitive Programming Contest: {name} ({contest_type}). "
            f"Duration: {duration_mins} minutes. Covers algorithms, data structures, "
            f"dynamic programming, graphs, and time-constrained problem solving."
        )

        opportunities.append(
            OpportunityItem(
                source="codeforces",
                external_id=f"cf_{contest_id}",
                title=name,
                category="cp_contest",
                url=f"https://codeforces.com/contests/{contest_id}",
                starts_at=starts_at,
                deadline_at=starts_at,
                duration_minutes=duration_mins,
                tags=["competitive-programming", "algorithms", contest_type.lower()],
                embedding_text=semantic_summary,
            )
        )

    opportunities.sort(key=lambda item: item.starts_at or datetime.max.replace(tzinfo=timezone.utc))
    return opportunities