import httpx
from app.schemas.opportunity import OpportunityItem

DEVPOST_API = "https://devpost.com/api/hackathons"


async def fetch_devpost_hackathons(client: httpx.AsyncClient, limit: int = 15) -> list[OpportunityItem]:
    params = [
        ("status[]", "upcoming"),
        ("status[]", "open"),
        ("order_by", "deadline"),
    ]
    headers = {
        "User-Agent": (
            "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 "
            "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
        ),
        "Accept": "application/json",
    }

    response = await client.get(DEVPOST_API, params=params, headers=headers, timeout=15.0)
    response.raise_for_status()
    items = response.json().get("hackathons") or []

    opportunities: list[OpportunityItem] = []

    for item in items[:limit]:
        hack_id = item.get("id")
        title = (item.get("title") or "").strip()
        url = (item.get("url") or "").strip()
        if not hack_id or not title or not url:
            continue

        org_name = (item.get("organization_name") or "Devpost").strip()
        themes = [
            t.get("name", "").strip().lower()
            for t in (item.get("themes") or [])
            if t.get("name")
        ]
        tags = list(dict.fromkeys(["hackathon", "devpost", *themes]))
        period = item.get("submission_period_dates") or ""

        semantic_summary = (
            f"Hackathon: {title} organized by {org_name}. "
            f"Themes and technologies: {', '.join(themes) if themes else 'Software Engineering, AI, Cloud'}. "
            f"Window: {period}."
        )

        opportunities.append(
            OpportunityItem(
                source="devpost",
                external_id=f"devpost_{hack_id}",
                title=title,
                category="hackathon",
                url=url,
                tags=tags,
                embedding_text=semantic_summary,
            )
        )

    return opportunities
