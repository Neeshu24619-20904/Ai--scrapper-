import asyncio
import httpx
from app.scrapers.codeforces import fetch_upcoming_codeforces
from app.scrapers.unstop import fetch_unstop_hackathons


async def main() -> None:
    transport = httpx.AsyncHTTPTransport(retries=2)
    async with httpx.AsyncClient(transport=transport) as client:
        cf_results, unstop_results = await asyncio.gather(
            fetch_upcoming_codeforces(client),
            fetch_unstop_hackathons(client, limit=5),
        )

    print(f"Codeforces upcoming contests: {len(cf_results)}")
    for item in cf_results[:2]:
        print(item.model_dump_json(indent=2))

    print(f"\nUnstop hackathons scraped: {len(unstop_results)}")
    for item in unstop_results[:2]:
        print(item.model_dump_json(indent=2))


if __name__ == "__main__":
    asyncio.run(main())