"""Account routes. FastAPI checks the request body and supplies a database session."""

import bcrypt
from fastapi import APIRouter, Depends, HTTPException, Request, status
from sqlalchemy import text
from sqlalchemy.orm import Session

from feature_flags import load_features
from ..database import get_db
from ..favorite_sessions import GUEST_EMAIL, GUEST_NAME, session_hash, start_session
from ..models import utc_now
from ..sql_queries import insert_id
from ..schemas import AuthResponse, LoginRequest, RegisterRequest, UserResponse


router = APIRouter(prefix="/api/users", tags=["users"])


def _log_action(db, user_id, action, request):
    """Save the action in the same transaction as the login or registration."""
    insert_log = text("""
        INSERT INTO user_logs (user_id, action, [timestamp], ip_address)
        VALUES (:user_id, :action, :timestamp, :ip_address)
    """)
    ip_address = None
    if request.client:
        ip_address = request.client.host

    parameters = {
        "user_id": user_id,
        "action": action,
        "timestamp": utc_now(),
        "ip_address": ip_address,
    }
    db.execute(insert_log, parameters)


@router.post(
    "/register",
    response_model=AuthResponse,
    response_model_exclude_none=True,
    status_code=status.HTTP_201_CREATED,
)
def register(payload: RegisterRequest, request: Request, db: Session = Depends(get_db)):
    email = payload.email.lower().strip()
    username = payload.username.strip()
    if email == GUEST_EMAIL or username.lower() == GUEST_NAME.lower():
        raise HTTPException(status_code=409, detail="This name or email is reserved for guest favorites.")

    # Compare names without case differences, but save the spelling the user entered.
    find_duplicate = text("""
        SELECT user_id
        FROM users
        WHERE LOWER(email) = :email OR LOWER(username) = :username
    """)
    search = {"email": email, "username": username.lower()}
    result = db.execute(find_duplicate, search)
    duplicate = result.first()
    if duplicate is not None:
        raise HTTPException(status_code=409, detail="Email or username is already registered.")

    password_bytes = payload.password.encode("utf-8")
    salt = bcrypt.gensalt()
    password_hash = bcrypt.hashpw(password_bytes, salt).decode()

    # Match the names in this dictionary to the SQL placeholders below.
    new_user = {
        "username": username,
        "email": email,
        "password_hash": password_hash,
    }
    insert_user = """
        INSERT INTO users (username, email, password_hash)
        OUTPUT INSERTED.user_id
        VALUES (:username, :email, :password_hash)
    """
    user_id = insert_id(db, insert_user, new_user)
    _log_action(db, user_id, "register", request)
    db.commit()

    registered_user = UserResponse(userId=user_id, username=username, email=email)
    return AuthResponse(success=True, message="Account created successfully.", user=registered_user)


@router.post("/login", response_model=AuthResponse, response_model_exclude_none=True)
def login(payload: LoginRequest, request: Request, db: Session = Depends(get_db)):
    # 1. FastAPI checked the form against LoginRequest. Look up the email.
    email = payload.email.lower().strip()
    find_user = text("""
        SELECT user_id, username, email, password_hash
        FROM users
        WHERE LOWER(email) = :email
    """)
    result = db.execute(find_user, {"email": email})
    user = result.first()

    # 2. Check the password. Both failures use the same message to protect account details.
    if user is None or email == GUEST_EMAIL:
        raise HTTPException(status_code=401, detail="Invalid email or password.")

    entered_password = payload.password.encode("utf-8")
    stored_hash = user.password_hash.encode()
    password_matches = bcrypt.checkpw(entered_password, stored_hash)
    if not password_matches:
        raise HTTPException(status_code=401, detail="Invalid email or password.")

    # 3. Record the login and start a session if favorites use the database.
    _log_action(db, user.user_id, "login", request)
    flags = load_features(log=False)
    token = None
    if flags["favorite_matches_backend"]:
        token = start_session(db, user.user_id)
    db.commit()

    # Send only the public account fields to React. Keep the password hash private.
    signed_in_user = UserResponse(userId=user.user_id, username=user.username, email=user.email)
    return AuthResponse(
        success=True,
        message="Login successful.",
        user=signed_in_user,
        favoriteToken=token,
    )


@router.post("/logout", status_code=204)
def logout(token_hash: str = Depends(session_hash), db: Session = Depends(get_db)):
    # End this browser's session only. The saved favorites stay in SQL.
    query = text("DELETE FROM favorite_sessions WHERE token_hash = :token_hash")
    db.execute(query, {"token_hash": token_hash})
    db.commit()
