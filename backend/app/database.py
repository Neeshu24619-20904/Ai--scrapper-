import os
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from app.models.tables import Base , user_accounts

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


async def migrate_schema_columns(conn) -> None:
    """Idempotently add new columns to pre-existing tables across upgrades."""
    statements = [
        # user_accounts extensions
        "ALTER TABLE user_accounts ADD COLUMN IF NOT EXISTS username VARCHAR(80)",
        "CREATE UNIQUE INDEX IF NOT EXISTS ix_user_accounts_username ON user_accounts (username)",
        """
        UPDATE user_accounts
        SET username = split_part(email, '@', 1) || '_' || id::text
        WHERE username IS NULL
        """,
        "ALTER TABLE user_accounts ADD COLUMN IF NOT EXISTS mobile_number VARCHAR(32)",
        "ALTER TABLE user_accounts ADD COLUMN IF NOT EXISTS goal_prompt TEXT",
        "ALTER TABLE user_accounts ADD COLUMN IF NOT EXISTS profile_embedding vector(384)",
        # opportunities extensions
        """
        ALTER TABLE opportunities
        ADD COLUMN IF NOT EXISTS source_id INTEGER
        REFERENCES scrape_sources(id) ON DELETE SET NULL
        """,
        """
        ALTER TABLE opportunities
        ADD COLUMN IF NOT EXISTS channel_id INTEGER
        REFERENCES monitored_channels(id) ON DELETE SET NULL
        """,
        "ALTER TABLE opportunities ADD COLUMN IF NOT EXISTS raw_snippet TEXT",
        # opportunity_matches safeguard
        """
        ALTER TABLE opportunity_matches
        ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ DEFAULT NOW()
        """,
    ]
    for stmt in statements:
        await conn.execute(text(stmt))


async def init_db() -> None:
    async with engine.begin() as conn:
        await conn.execute(text("CREATE EXTENSION IF NOT EXISTS vector"))
        await conn.run_sync(Base.metadata.create_all)
        await migrate_opportunities_tags_column(conn)
        await migrate_schema_columns(conn)