"""Authentication routes: public key transport encryption, login returning JWT, and user profile."""

from fastapi import APIRouter, Depends, HTTPException, Response, status
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.api.deps import get_current_user, get_governance_policy, serialize_user_response
from app.core.security import (
    TransportDecryptError,
    create_access_token,
    get_transport_public_key_info,
    resolve_submitted_password,
    verify_password,
)
from app.db.session import get_db
from app.models import GovernancePolicy, User, UserStatus
from app.schemas.auth import (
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
    current_user: User = Depends(get_current_user),
    policy: GovernancePolicy = Depends(get_governance_policy),
) -> MeResponse:
    """Return the authenticated user's profile and active governance policy."""
    return MeResponse(
        user=serialize_user_response(current_user, policy),
        governance_policy=GovernancePolicyResponse.model_validate(policy),
    )
