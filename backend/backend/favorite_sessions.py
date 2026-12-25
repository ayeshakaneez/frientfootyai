"""A login proves which user's favorites an API request may access."""

from datetime import timedelta
from hashlib import sha256
from secrets import token_urlsafe

from fastapi import Depends, HTTPException
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy import text
from sqlalchemy.orm import Session

from .database import get_db
from .models import utc_now


# Reserved for the shared list. The guest can never sign in as an account.
GUEST_EMAIL = "guest@footyai.invalid"
GUEST_NAME = "Footy Guest"

bearer = HTTPBearer(auto_error=False)


def start_session(db, user_id):
    # The browser keeps the random token. SQL stores only its hash.
    token = token_urlsafe(32)
    now = utc_now()
    db.execute(text("DELETE FROM favorite_sessions WHERE expires_at <= :now"), {"now": now})
    query = text("""
        INSERT INTO favorite_sessions (token_hash, user_id, expires_at)
        VALUES (:token_hash, :user_id, :expires_at)
    """)
    db.execute(query, {
        "token_hash": sha256(token.encode()).hexdigest(),
        "user_id": user_id,
        "expires_at": now + timedelta(days=30),
    })
    return token


def session_hash(credentials: HTTPAuthorizationCredentials | None = Depends(bearer)):
    if not credentials:
        raise HTTPException(401, "Sign in to use database favorites.")
    return sha256(credentials.credentials.encode()).hexdigest()


def current_user_id(token_hash: str = Depends(session_hash), db: Session = Depends(get_db)):
    query = text("""
        SELECT user_id FROM favorite_sessions
        WHERE token_hash = :token_hash AND expires_at > :now
    """)
    user_id = db.execute(query, {"token_hash": token_hash, "now": utc_now()}).scalar()
    if user_id is None:
        raise HTTPException(401, "Sign in again to use database favorites.")
    return user_id
