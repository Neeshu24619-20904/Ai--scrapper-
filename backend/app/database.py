import os
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from app.models.tables import Base

DATABASE_URL = os.getenv(
    "DATABASE_URL",
    "postgresql+asyncpg://radar:radar_pass@127.0.0.1:5433/career_radar",
)

engine = create_async_engine(DATABASE_URL, echo=False, pool_pre_ping=True)
AsyncSessionLocal = async_sessionmaker(
    engine, class_=AsyncSession, expire_on_commit=False
)


async def migrate_opportunities_tags_column(conn) -> None:
    """Idempotently migrate legacy PostgreSQL ARRAY `opportunities.tags` to JSON."""
    data_type = await conn.scalar(
        text(
            """
            SELECT data_type
            FROM information_schema.columns
            WHERE table_schema = current_schema()
              AND table_name = 'opportunities'
              AND column_name = 'tags'
            """
        )
    )
    if data_type == "ARRAY":
        await conn.execute(
            text(
                """
                ALTER TABLE opportunities
                ALTER COLUMN tags TYPE json
                USING COALESCE(to_json(tags), '[]'::json)
                """
            )
        )


async def init_db() -> None:
    async with engine.begin() as conn:
        await conn.execute(text("CREATE EXTENSION IF NOT EXISTS vector"))
        await conn.run_sync(Base.metadata.create_all)
        await migrate_opportunities_tags_column(conn)
