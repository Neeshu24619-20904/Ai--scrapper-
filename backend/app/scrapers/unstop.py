from datetime import datetime
import httpx
from app.schemas.opportunity import OpportunityItem

UNSTOP_SEARCH_API = "https://unstop.com/api/public/opportunity/search-result"


async def fetch_unstop_hackathons(client: httpx.AsyncClient, limit: int = 15) -> list[OpportunityItem]:
    params = {
        "opportunity": "hackathons",
        "oppstatus": "open",
        "per_page": limit,
    }
    headers = {
        "User-Agent": (
            "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 "
            "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
        ),
        "Accept": "application/json",
    }

    response = await client.get(UNSTOP_SEARCH_API, params=params, headers=headers, timeout=15.0)
    response.raise_for_status()
    items = (response.json().get("data") or {}).get("data") or []

    opportunities: list[OpportunityItem] = []

    for item in items[:limit]:
        opp_id = item.get("id")
        title = (item.get("title") or "").strip()
        seo_url = item.get("seo_url") or ""
        if not opp_id or not title:
            continue

        full_url = seo_url if seo_url.startswith("http") else f"https://unstop.com/{seo_url.lstrip('/')}"
        org_name = (item.get("organisation") or {}).get("name", "Unknown Organizer")
        filters = [f.get("name", "").lower() for f in (item.get("filters") or []) if f.get("name")]
        tags = list(dict.fromkeys(["hackathon", "unstop", *filters]))

        regn = item.get("regnRequirements") or {}
        end_date_raw = regn.get("end_regn_dt") or item.get("end_date")
        deadline_at = None
        if end_date_raw:
            try:
                deadline_at = datetime.fromisoformat(end_date_raw.replace("Z", "+00:00"))
            except ValueError:
                deadline_at = None

        semantic_summary = (
            f"Hackathon: {title} hosted by {org_name}. "
            f"Domains and skills: {', '.join(filters) if filters else 'Software Engineering, Problem Solving'}."
        )

        opportunities.append(
            OpportunityItem(
                source="unstop",
                external_id=f"unstop_{opp_id}",
                title=title,
                category="hackathon",
                url=full_url,
                deadline_at=deadline_at,
                tags=tags,
                embedding_text=semantic_summary,
            )
        )

    return opportunities
