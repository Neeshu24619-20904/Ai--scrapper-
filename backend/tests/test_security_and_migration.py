import os
import unittest
from unittest.mock import AsyncMock, MagicMock, patch

from fastapi.testclient import TestClient


class TestStreamAuthAndJwt(unittest.TestCase):
    def test_stream_rejects_query_token_and_accepts_bearer_header(self):
        with patch.dict(os.environ, {"JWT_SECRET": "a" * 40}):
            from app.auth import create_access_token
            from app.main import app

            token = create_access_token(1, "user@example.com")
            fake_user = MagicMock()
            fake_user.id = 1
            fake_user.email = "user@example.com"

            mock_session = AsyncMock()
            mock_session.scalar = AsyncMock(return_value=fake_user)
            mock_cm = AsyncMock()
            mock_cm.__aenter__ = AsyncMock(return_value=mock_session)
            mock_cm.__aexit__ = AsyncMock(return_value=False)

            with patch("app.auth.AsyncSessionLocal", return_value=mock_cm):
                client = TestClient(app)

                # Query parameter token must be rejected
                res_query = client.get(f"/stream?token={token}")
                self.assertEqual(res_query.status_code, 401)

                # Bearer header must be accepted
                with client.stream(
                    "GET",
                    "/stream",
                    headers={"Authorization": f"Bearer {token}"},
                ) as res_header:
                    self.assertEqual(res_header.status_code, 200)
                    first_chunk = next(res_header.iter_lines())
                    self.assertTrue(
                        "connected" in first_chunk or "listening" in first_chunk
                    )


class TestSchemaMigration(unittest.IsolatedAsyncioTestCase):
    async def test_migrate_opportunities_tags_from_array_to_json(self):
        from app.database import migrate_opportunities_tags_column

        conn = AsyncMock()
        conn.scalar = AsyncMock(return_value="ARRAY")
        conn.execute = AsyncMock()

        await migrate_opportunities_tags_column(conn)
        conn.execute.assert_awaited_once()

    async def test_migrate_opportunities_tags_noop_when_already_json(self):
        from app.database import migrate_opportunities_tags_column

        conn = AsyncMock()
        conn.scalar = AsyncMock(return_value="json")
        conn.execute = AsyncMock()

        await migrate_opportunities_tags_column(conn)
        conn.execute.assert_not_awaited()


if __name__ == "__main__":
    unittest.main()
