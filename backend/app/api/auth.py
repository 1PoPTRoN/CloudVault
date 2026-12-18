import secrets
from fastapi import APIRouter, Depends, HTTPException, Request, Response
from fastapi.security import OAuth2PasswordRequestForm
from datetime import datetime, timedelta
from bson import ObjectId
from app.schemas import (
    UserCreate, UserOut, Token, GoogleAuthRequest,
    ForgotPasswordRequest, ResetPasswordRequest,
    ChangePasswordRequest,
)
from app.api.deps import get_current_user
from app.core.security import (
    hash_password, verify_password, create_access_token,
    create_reset_token, verify_reset_token,
    generate_refresh_token, hash_token,
)
from app.core.database import users_col, refresh_tokens_col
from app.core.email import send_password_reset_email
from google.oauth2 import id_token
from google.auth.transport import requests

from app.core.config import settings

router = APIRouter()

REFRESH_COOKIE_NAME = "cv_refresh_token"


def _cookie_flags(request: Request) -> dict:
    is_https = (
        request.url.scheme == "https"
        or request.headers.get("x-forwarded-proto", "").lower() == "https"
        or (settings.FRONTEND_URL or "").startswith("https://")
    )
    return {
        "httponly": True,
        "secure": is_https,
        "samesite": "none" if is_https else "lax",
        "path": "/api/auth",
    }


async def _issue_refresh_cookie(
    response: Response,
    request: Request,
    user_id: str,
    family_id: str | None = None,
) -> None:
    raw_token = generate_refresh_token()
    family = family_id or secrets.token_hex(16)
    now = datetime.utcnow()
    await refresh_tokens_col.insert_one({
        "token_hash": hash_token(raw_token),
        "user_id": user_id,
        "family_id": family,
        "used": False,
        "revoked": False,
        "expires_at": now + timedelta(days=settings.REFRESH_TOKEN_EXPIRE_DAYS),
        "created_at": now,
    })
    response.set_cookie(
        key=REFRESH_COOKIE_NAME,
        value=raw_token,
        max_age=settings.REFRESH_TOKEN_EXPIRE_DAYS * 86400,
        **_cookie_flags(request),
    )


def _clear_refresh_cookie(response: Response, request: Request) -> None:
    response.delete_cookie(key=REFRESH_COOKIE_NAME, **_cookie_flags(request))


def _require_csrf_header(request: Request) -> None:
    if request.headers.get("X-Requested-With") != "CloudVault":
        raise HTTPException(status_code=403, detail="Missing CSRF protection header")


@router.post("/register", response_model=UserOut)
async def register(user: UserCreate):
    existing_user = await users_col.find_one({"email": user.email})
    if existing_user:
        raise HTTPException(status_code=400, detail="Email already registered")

    hashed_pw = hash_password(user.password)
    new_user = {
        "full_name": user.full_name,
        "email": user.email,
        "hashed_password": hashed_pw,
        "auth_provider": "email",
        "created_at": datetime.utcnow(),
        "storage_used_bytes": 0
    }

    result = await users_col.insert_one(new_user)
    new_user["id"] = str(result.inserted_id)
    return new_user


@router.post("/login", response_model=Token)
async def login(
    request: Request,
    response: Response,
    form_data: OAuth2PasswordRequestForm = Depends(),
):
    user = await users_col.find_one({"email": form_data.username})
    if not user or not verify_password(form_data.password, user["hashed_password"]):
        raise HTTPException(status_code=400, detail="Incorrect email or password")

    user_id = str(user["_id"])
    access_token = create_access_token(data={"sub": user_id})
    await _issue_refresh_cookie(response, request, user_id)
    return {
        "access_token": access_token,
        "token_type": "bearer",
        "full_name": user.get("full_name", "User"),
        "auth_provider": user.get("auth_provider", "email"),
        "email": user.get("email", ""),
    }


@router.post("/google", response_model=Token)
async def google_auth(
    payload: GoogleAuthRequest,
    request: Request,
    response: Response,
):
    try:
        audience = settings.GOOGLE_CLIENT_ID if settings.GOOGLE_CLIENT_ID != "YOUR_GOOGLE_CLIENT_ID" else None

        idinfo = id_token.verify_oauth2_token(
            payload.credential,
            requests.Request(),
            audience,
            clock_skew_in_seconds=10
        )

        email = idinfo.get("email")
        name = idinfo.get("name")

        if not email:
            raise HTTPException(status_code=400, detail="Google token missing email")

        user = await users_col.find_one({"email": email})

        if not user:
            new_user = {
                "full_name": name,
                "email": email,
                "hashed_password": "",
                "auth_provider": "google",
                "created_at": datetime.utcnow(),
                "storage_used_bytes": 0
            }
            result = await users_col.insert_one(new_user)
            user_id = str(result.inserted_id)
        else:
            user_id = str(user["_id"])

        access_token = create_access_token(data={"sub": user_id})
        await _issue_refresh_cookie(response, request, user_id)
        display_name = user.get("full_name", name) if user else name

        return {
            "access_token": access_token,
            "token_type": "bearer",
            "full_name": display_name,
            "auth_provider": "google",
            "email": email,
        }

    except ValueError as e:
        raise HTTPException(status_code=401, detail=f"Invalid Google token: {str(e)}")


@router.post("/refresh", response_model=Token)
async def refresh_session(request: Request, response: Response):
    """Rotate HttpOnly refresh cookie and return a fresh short-lived access token."""
    _require_csrf_header(request)
    raw_token = request.cookies.get(REFRESH_COOKIE_NAME)
    if not raw_token:
        raise HTTPException(status_code=401, detail="Missing refresh token")

    token_hash = hash_token(raw_token)
    token_doc = await refresh_tokens_col.find_one({"token_hash": token_hash})
    if not token_doc:
        _clear_refresh_cookie(response, request)
        raise HTTPException(status_code=401, detail="Invalid refresh token")

    # Reuse / revocation detection — revoke entire session family if replayed
    if token_doc.get("used") or token_doc.get("revoked"):
        await refresh_tokens_col.update_many(
            {"family_id": token_doc["family_id"]},
            {"$set": {"revoked": True}},
        )
        _clear_refresh_cookie(response, request)
        raise HTTPException(status_code=401, detail="Session revoked. Please log in again.")

    if token_doc["expires_at"] < datetime.utcnow():
        await refresh_tokens_col.update_one(
            {"_id": token_doc["_id"]},
            {"$set": {"revoked": True}},
        )
        _clear_refresh_cookie(response, request)
        raise HTTPException(status_code=401, detail="Refresh token expired")

    # Atomically mark this refresh token as used (prevents double-spend race)
    claimed = await refresh_tokens_col.find_one_and_update(
        {"_id": token_doc["_id"], "used": False, "revoked": False},
        {"$set": {"used": True, "used_at": datetime.utcnow()}},
    )
    if not claimed:
        await refresh_tokens_col.update_many(
            {"family_id": token_doc["family_id"]},
            {"$set": {"revoked": True}},
        )
        _clear_refresh_cookie(response, request)
        raise HTTPException(status_code=401, detail="Refresh token already used")

    user = await users_col.find_one({"_id": ObjectId(token_doc["user_id"])})
    if not user:
        _clear_refresh_cookie(response, request)
        raise HTTPException(status_code=401, detail="User not found")

    user_id = str(user["_id"])
    new_access = create_access_token(data={"sub": user_id})
    await _issue_refresh_cookie(response, request, user_id, family_id=token_doc["family_id"])

    return {
        "access_token": new_access,
        "token_type": "bearer",
        "full_name": user.get("full_name", "User"),
        "auth_provider": user.get("auth_provider", "email"),
        "email": user.get("email", ""),
    }


@router.post("/logout")
async def logout(request: Request, response: Response):
    """Revoke the refresh token family in MongoDB and clear the HttpOnly cookie."""
    _require_csrf_header(request)
    raw_token = request.cookies.get(REFRESH_COOKIE_NAME)
    if raw_token:
        token_doc = await refresh_tokens_col.find_one({"token_hash": hash_token(raw_token)})
        if token_doc:
            await refresh_tokens_col.update_many(
                {"family_id": token_doc["family_id"]},
                {"$set": {"revoked": True}},
            )
    _clear_refresh_cookie(response, request)
    return {"message": "Logged out successfully"}


@router.get("/me", response_model=UserOut)
async def get_me(current_user: UserOut = Depends(get_current_user)):
    return current_user


@router.post("/change-password")
async def change_password(
    body: ChangePasswordRequest,
    current_user: UserOut = Depends(get_current_user),
):
    """Change password (for email users) or set a new password (for Google users)."""
    user = await users_col.find_one({"_id": ObjectId(current_user.id)})

    if not user:
        raise HTTPException(status_code=404, detail="User not found")

    # Google users have no existing password — just set one
    if user.get("auth_provider") == "google":
        if body.current_password:
            raise HTTPException(status_code=400, detail="Google accounts don't have a password")
        hashed_pw = hash_password(body.new_password)
        await users_col.update_one({"_id": user["_id"]}, {"$set": {"hashed_password": hashed_pw}})
        await refresh_tokens_col.update_many(
            {"user_id": str(user["_id"])}, {"$set": {"revoked": True}}
        )
        return {"message": "Password set successfully"}

    # Email users must verify current password
    if not verify_password(body.current_password, user.get("hashed_password", "")):
        raise HTTPException(status_code=400, detail="Current password is incorrect")

    if len(body.new_password) < 8:
        raise HTTPException(status_code=400, detail="Password must be at least 8 characters")

    hashed_pw = hash_password(body.new_password)
    await users_col.update_one({"_id": user["_id"]}, {"$set": {"hashed_password": hashed_pw}})
    await refresh_tokens_col.update_many(
        {"user_id": str(user["_id"])}, {"$set": {"revoked": True}}
    )
    return {"message": "Password changed successfully"}


@router.post("/forgot-password")
async def forgot_password(body: ForgotPasswordRequest):
    """Send a password-reset email if the account exists."""
    user = await users_col.find_one({"email": body.email})

    # Always return 200 to prevent email enumeration
    if user:
        token = create_reset_token(body.email)
        reset_url = f"{settings.FRONTEND_URL}/reset-password/{token}"
        full_name = user.get("full_name", "User")
        sent = send_password_reset_email(body.email, reset_url, full_name)
        if not sent:
            print(f"Failed to send reset email to {body.email}")

    return {"message": "If that email is registered, a reset link has been sent."}


@router.post("/reset-password")
async def reset_password(body: ResetPasswordRequest):
    """Validate token and update the user's password."""
    email = verify_reset_token(body.token)
    if not email:
        raise HTTPException(status_code=400, detail="Reset link is invalid or expired.")

    user = await users_col.find_one({"email": email})
    if not user:
        raise HTTPException(status_code=404, detail="User not found.")

    if not user.get("hashed_password"):
        raise HTTPException(
            status_code=400,
            detail="This account uses Google Sign-In. Set a password in account settings instead."
        )

    hashed_pw = hash_password(body.new_password)
    await users_col.update_one({"_id": user["_id"]}, {"$set": {"hashed_password": hashed_pw}})
    await refresh_tokens_col.update_many(
        {"user_id": str(user["_id"])}, {"$set": {"revoked": True}}
    )

    return {"message": "Password updated successfully. You can now log in."}
