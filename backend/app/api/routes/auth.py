"""Authentication routes: public key transport encryption, login returning JWT, and user profile."""

import re

from fastapi import APIRouter, Depends, HTTPException, Response, status
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.api.deps import (
    get_current_user_allow_password_change,
    get_governance_policy,
    serialize_user_response,
)
from app.core.security import (
    TransportDecryptError,
    create_access_token,
    get_transport_public_key_info,
    hash_password,
    resolve_submitted_password,
    verify_password,
)
from app.db.session import get_db
from app.models import GovernancePolicy, User, UserStatus
from app.schemas.auth import (
    ChangePasswordRequest,
    ChangePasswordResponse,
    GovernancePolicyResponse,
    LoginRequest,
    MeResponse,
    PublicKeyResponse,
    TokenResponse,
)

router = APIRouter(prefix="/api/auth", tags=["Authentication"])


@router.get("/public-key", response_model=PublicKeyResponse)
def get_auth_public_key(response: Response) -> PublicKeyResponse:
    """Return RSA-OAEP-256 public key so browsers encrypt passwords before transmission."""
    response.headers["Cache-Control"] = "no-store"
    info = get_transport_public_key_info()
    return PublicKeyResponse(**info)


@router.post("/login", response_model=TokenResponse)
def login(
    payload: LoginRequest,
    db: Session = Depends(get_db),
    policy: GovernancePolicy = Depends(get_governance_policy),
) -> TokenResponse:
    """Authenticate with email + RSA-OAEP encrypted (or fallback) password and issue a Bearer JWT token."""
    try:
        plain_password = resolve_submitted_password(
            password=payload.password,
            password_encrypted=payload.password_encrypted,
        )
    except TransportDecryptError as exc:
        headers = {"X-Auth-Key-Expired": "1"} if exc.key_mismatch else None
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(exc),
            headers=headers,
        )

    if not plain_password:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="กรุณากรอกรหัสผ่านให้ครบถ้วน",
        )

    user = db.scalar(select(User).where(func.lower(User.email) == payload.email.lower().strip()))
    if user is None or not verify_password(plain_password, user.password_hash):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="อีเมลหรือรหัสผ่านไม่ถูกต้อง",
        )
    if user.status != UserStatus.ACTIVE:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="บัญชีผู้ใช้งานนี้ถูกระงับสิทธิ์การใช้งาน กรุณาติดต่อผู้ดูแลระบบสูงสุด",
        )

    token = create_access_token(
        user_id=user.id,
        role=user.role.value,
        extra_claims={"is_primary_super": user.is_primary_super},
    )
    return TokenResponse(
        access_token=token,
        token_type="bearer",
        user=serialize_user_response(user, policy),
        governance_policy=GovernancePolicyResponse.model_validate(policy),
    )


@router.get("/me", response_model=MeResponse)
def get_me(
    current_user: User = Depends(get_current_user_allow_password_change),
    policy: GovernancePolicy = Depends(get_governance_policy),
) -> MeResponse:
    """Return the authenticated user's profile and active governance policy."""
    return MeResponse(
        user=serialize_user_response(current_user, policy),
        governance_policy=GovernancePolicyResponse.model_validate(policy),
    )


@router.post("/change-password", response_model=ChangePasswordResponse)
def change_password(
    payload: ChangePasswordRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user_allow_password_change),
    policy: GovernancePolicy = Depends(get_governance_policy),
) -> ChangePasswordResponse:
    """Change the authenticated user's password (required on first login when must_change_password=True).

    Decrypts RSA-OAEP-256 credentials, validates strength, rejects password reuse, stores bcrypt ($2b$12) hash,
    clears must_change_password, and issues a fresh Bearer JWT token.
    """
    try:
        plain_current = resolve_submitted_password(
            password=payload.current_password,
            password_encrypted=payload.current_password_encrypted,
        )
        plain_new = resolve_submitted_password(
            password=payload.new_password,
            password_encrypted=payload.new_password_encrypted,
        )
    except TransportDecryptError as exc:
        headers = {"X-Auth-Key-Expired": "1"} if exc.key_mismatch else None
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(exc),
            headers=headers,
        )

    if not plain_current or not plain_new:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="กรุณากรอกรหัสผ่านเดิมและรหัสผ่านใหม่ให้ครบถ้วน",
        )

    if not verify_password(plain_current, current_user.password_hash):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="รหัสผ่านเดิมไม่ถูกต้อง กรุณาตรวจสอบอีกครั้ง",
        )

    if len(plain_new) < 8 or len(plain_new) > 128:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="รหัสผ่านใหม่ต้องมีความยาวอย่างน้อย 8 ตัวอักษร (สูงสุด 128 ตัวอักษร)",
        )

    has_letter = bool(re.search(r"[A-Za-zก-๛]", plain_new))
    has_digit = bool(re.search(r"[0-9]", plain_new))
    if not (has_letter and has_digit):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="รหัสผ่านใหม่ต้องประกอบด้วยตัวอักษรและตัวเลขอย่างน้อยอย่างละ 1 ตัว",
        )

    if verify_password(plain_new, current_user.password_hash):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="รหัสผ่านใหม่ต้องไม่ซ้ำกับรหัสผ่านเดิม กรุณาตั้งรหัสผ่านใหม่ที่แตกต่างออกไป",
        )

    current_user.password_hash = hash_password(plain_new)
    current_user.must_change_password = False
    db.commit()
    db.refresh(current_user)

    fresh_token = create_access_token(
        user_id=current_user.id,
        role=current_user.role.value,
        extra_claims={"is_primary_super": current_user.is_primary_super},
    )
    return ChangePasswordResponse(
        message="เปลี่ยนรหัสผ่านใหม่และเข้ารหัสแบบ bcrypt Hash เรียบร้อยแล้ว",
        access_token=fresh_token,
        token_type="bearer",
        user=serialize_user_response(current_user, policy),
        governance_policy=GovernancePolicyResponse.model_validate(policy),
    )
