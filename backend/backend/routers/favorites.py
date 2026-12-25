"""Save a history card in the shared guest list or a signed-in user's list."""

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from feature_flags import load_features
from ..database import get_db
from ..favorite_sessions import GUEST_EMAIL, GUEST_NAME, bearer, current_user_id, session_hash
from ..sql_queries import insert_id
from . import batches, processing

router = APIRouter(prefix="/api/favorites", tags=["favorites"])


def guest_user_id(db):
    # This marker cannot be used as a password. Never use an existing personal account.
    guest = {"username": GUEST_NAME, "email": GUEST_EMAIL, "password_hash": "!guest-favorites"}
    find_guest = text("""
        SELECT user_id FROM users
        WHERE email = :email AND username = :username AND password_hash = :password_hash
    """)
    user_id = db.scalar(find_guest, guest)
    if user_id is not None:
        return user_id

    # On the first visit SQL assigns the ID. All guests reuse that same row.
    create_guest = """
        INSERT INTO users (username, email, password_hash)
        OUTPUT INSERTED.user_id
        VALUES (:username, :email, :password_hash)
    """
    try:
        user_id = insert_id(db, create_guest, guest)
        db.commit()
        return user_id
    except IntegrityError:
        # Two first visits can arrive together. The other request may have created it.
        db.rollback()
        user_id = db.scalar(find_guest, guest)
        if user_id is None:
            raise HTTPException(409, "The guest name or email already belongs to another account.")
        return user_id


def favorite_owner(db: Session = Depends(get_db), credentials=Depends(bearer)):
    # The server chooses the list. No user ID comes from the browser.
    flags = load_features(log=False)
    if flags.get("authentication", True):
        if not flags["favorite_matches_backend"]:
            raise HTTPException(403, "Database favorites are disabled.")
        token_hash = session_hash(credentials)
        return current_user_id(token_hash, db)

    if not flags.get("guest_favorites_backend", False):
        raise HTTPException(403, "Guest database favorites are disabled.")
    return guest_user_id(db)


@router.get("")
def list_favorites(user_id: int = Depends(favorite_owner), db: Session = Depends(get_db)):
    query = text("SELECT card_id FROM favorites WHERE user_id = :user_id ORDER BY card_id")
    result = db.execute(query, {"user_id": user_id})
    # This screen needs just the card IDs, such as "match:25".
    return result.scalars().all()


@router.put("/{card_id}")
def add_favorite(card_id: str, user_id: int = Depends(favorite_owner), db: Session = Depends(get_db)):
    # History deletion takes the same lock. A card cannot disappear while we save it.
    with batches.LOCK:
        # Only visible cards can be saved. A batch has one bookmark for all clips.
        found = False
        for card in processing.match_history(db=db):
            if "batchId" in card:
                key = "batch:" + card["batchId"]
            else:
                key = "match:" + str(card["matchId"])
            if key == card_id:
                found = True
                break
        if not found:
            raise HTTPException(404, "This match is no longer in History.")

        # Pressing Save twice should leave just one bookmark.
        saved = list_favorites(user_id, db)
        if card_id in saved:
            return saved
        query = text("INSERT INTO favorites (user_id, card_id) VALUES (:user_id, :card_id)")
        db.execute(query, {"user_id": user_id, "card_id": card_id})
        db.commit()
        return list_favorites(user_id, db)


@router.delete("/{card_id}")
def remove_favorite(card_id: str, user_id: int = Depends(favorite_owner), db: Session = Depends(get_db)):
    # Removing a bookmark leaves the original history card and its videos alone.
    query = text("DELETE FROM favorites WHERE user_id = :user_id AND card_id = :card_id")
    db.execute(query, {"user_id": user_id, "card_id": card_id})
    db.commit()
    return list_favorites(user_id, db)
