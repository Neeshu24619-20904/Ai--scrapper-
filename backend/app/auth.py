import base64
import hashlib
import hmac
import json
import os
import secrets
import time
from pathlib import Path
from fastapi import Depends, HTTPException, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy import select

from app.database import AsyncSessionLocal
from app.models.tables import UserAccount

_MIN_SECRET_LENGTH = 32
_LOCAL_SECRET_FILE = Path(__file__).resolve().parent.parent / ".jwt_secret"


def _load_jwt_secret() -> bytes:
    configured = os.getenv("JWT_SECRET", "").strip()
    if configured:
        if len(configured) < _MIN_SECRET_LENGTH:
            raise RuntimeError(
                f"JWT_SECRET must be at least {_MIN_SECRET_LENGTH} characters long. "
                'Generate one with: python -c "import secrets; print(secrets.token_urlsafe(48))"'
            )
        return configured.encode("utf-8")

    env_name = (os.getenv("ENV") or os.getenv("ENVIRONMENT") or "development").strip().lower()
    if env_name in {"prod", "production"}:
        raise RuntimeError(
            "JWT_SECRET environment variable is required when ENV=production."
        )

    if _LOCAL_SECRET_FILE.exists():
        stored = _LOCAL_SECRET_FILE.read_text(encoding="utf-8").strip()
        if len(stored) >= _MIN_SECRET_LENGTH:
            return stored.encode("utf-8")

    generated = secrets.token_urlsafe(48)
    _LOCAL_SECRET_FILE.write_text(generated, encoding="utf-8")
    try:
        os.chmod(_LOCAL_SECRET_FILE, 0o600)
    except OSError:
        pass
    return generated.encode("utf-8")


SECRET_KEY = _load_jwt_secret()
TOKEN_TTL_SECONDS = 60 * 60 * 24 * 7  # 7 days
bearer_scheme = HTTPBearer(auto_error=False)


def hash_password(password: str) -> str:
    salt = secrets.token_bytes(16)
    dk = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, 200_000)
    return f"{base64.b64encode(salt).decode()}${base64.b64encode(dk).decode()}"


def verify_password(password: str, stored_hash: str) -> bool:
    try:
        salt_b64, dk_b64 = stored_hash.split("$", 1)
        salt = base64.b64decode(salt_b64)
        expected = base64.b64decode(dk_b64)
        actual = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, 200_000)
        return hmac.compare_digest(actual, expected)
    except Exception:
        return False


def _b64url_encode(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


def _b64url_decode(data: str) -> bytes:
    padding = "=" * (-len(data) % 4)
    return base64.urlsafe_b64decode(data + padding)


def create_access_token(user_id: int, email: str) -> str:
    header = _b64url_encode(json.dumps({"alg": "HS256", "typ": "JWT"}).encode())
    payload = _b64url_encode(
        json.dumps(
            {"sub": str(user_id), "email": email, "exp": int(time.time()) + TOKEN_TTL_SECONDS}
        ).encode()
    )
    signing_input = f"{header}.{payload}".encode()
    sig = _b64url_encode(hmac.new(SECRET_KEY, signing_input, hashlib.sha256).digest())
    return f"{header}.{payload}.{sig}"


def decode_access_token(token: str) -> dict:
    try:
        header_b64, payload_b64, sig_b64 = token.split(".")
        signing_input = f"{header_b64}.{payload_b64}".encode()
        expected_sig = _b64url_encode(hmac.new(SECRET_KEY, signing_input, hashlib.sha256).digest())
        if not hmac.compare_digest(sig_b64, expected_sig):
            raise ValueError("Invalid signature")
        payload = json.loads(_b64url_decode(payload_b64))
        if payload.get("exp", 0) < int(time.time()):
            raise ValueError("Token expired")
        return payload
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or expired session token",
        ) from exc


async def get_current_user(
    creds: HTTPAuthorizationCredentials | None = Depends(bearer_scheme),
) -> UserAccount:
    raw_token = creds.credentials if creds else None
    if not raw_token:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Authentication required")

    payload = decode_access_token(raw_token)
    user_id = int(payload["sub"])

    async with AsyncSessionLocal() as db:
        user = await db.scalar(select(UserAccount).where(UserAccount.id == user_id))
        if not user:
            raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="User not found")
        return user
