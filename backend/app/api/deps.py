"""FastAPI dependencies for authentication, granular per-user RBAC, group scoping, and governance."""

from typing import Callable, List, Optional

from fastapi import Depends, HTTPException, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy.orm import Session

from app.core.permissions import ALL_PERMISSION_KEYS, ROLE_DEFAULT_PERMISSIONS
from app.core.security import JWTError, decode_access_token
from app.db.session import get_db
from app.models import GovernancePolicy, User, UserRole, UserStatus
from app.schemas.auth import UserResponse

bearer_scheme = HTTPBearer(auto_error=False)


def get_governance_policy(db: Session = Depends(get_db)) -> GovernancePolicy:
    """Fetch singleton governance policy (auto-creating default row id=1 if absent)."""
    policy = db.get(GovernancePolicy, 1)
    if policy is None:
        policy = GovernancePolicy(
            id=1,
            allow_knowledge_admin_manage_categories=False,
            allow_knowledge_admin_archive_docs=False,
            require_super_approve_for_ocr=True,
        )
        db.add(policy)
        db.commit()
        db.refresh(policy)
    return policy


def get_effective_permissions(user: User, policy: Optional[GovernancePolicy] = None) -> List[str]:
    """Resolve effective menu/action permissions for a user.

    - Super Admin ALWAYS receives all permissions.
    - If `user.permissions_json` is explicitly set, uses those exact custom checkboxes.
    - Otherwise inherits role defaults + global GovernancePolicy delegations.
    """
    if user.role == UserRole.SUPER_ADMIN:
        return list(ALL_PERMISSION_KEYS)

    custom = user.custom_permissions
    if custom is not None:
        return list(custom)

    perms = list(ROLE_DEFAULT_PERMISSIONS.get(user.role.value, []))
    if user.role == UserRole.KNOWLEDGE_ADMIN and policy is not None:
        if policy.allow_knowledge_admin_manage_categories and "taxonomy" not in perms:
            perms.append("taxonomy")
        if policy.allow_knowledge_admin_archive_docs and "documents_archive" not in perms:
            perms.append("documents_archive")
    return [k for k in ALL_PERMISSION_KEYS if k in set(perms)]


def has_permission(user: User, perm_key: str, policy: Optional[GovernancePolicy] = None) -> bool:
    if user.role == UserRole.SUPER_ADMIN:
        return True
    return perm_key in get_effective_permissions(user, policy)


def get_allowed_group_ids(user: User) -> Optional[List[int]]:
    """Return list of allowed DocumentGroup IDs for scoped users, or None for unrestricted access."""
    if user.role == UserRole.SUPER_ADMIN:
        return None
    ids = user.allowed_group_ids
    return ids if ids else None


def ensure_group_access(user: User, group_id: Optional[int]) -> None:
    """Enforce department/group scope when a user is restricted to specific DocumentGroups."""
    allowed = get_allowed_group_ids(user)
    if allowed is None:
        return
    if group_id is None or int(group_id) not in allowed:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="คุณได้รับสิทธิ์ให้ดูแลเฉพาะกลุ่มงานที่กำหนดไว้เท่านั้น ไม่สามารถดำเนินการกับกลุ่มงานอื่นได้",
        )


def serialize_user_response(user: User, policy: Optional[GovernancePolicy] = None) -> UserResponse:
    """Build UserResponse including resolved effective permissions and department group scope."""
    return UserResponse(
        id=user.id,
        full_name=user.full_name,
        email=user.email,
        department=user.department,
        role=user.role,
        status=user.status,
        is_primary_super=user.is_primary_super,
        must_change_password=bool(user.must_change_password),
        password_hashed=user.password_hashed,
        permissions=get_effective_permissions(user, policy),
        custom_permissions=user.custom_permissions,
        allowed_group_ids=user.allowed_group_ids,
        created_at=user.created_at,
        updated_at=user.updated_at,
    )


def get_current_user_allow_password_change(
    credentials: Optional[HTTPAuthorizationCredentials] = Depends(bearer_scheme),
    db: Session = Depends(get_db),
) -> User:
    """Authenticate caller from Bearer JWT and verify active account status (allows first-login password change)."""
    if credentials is None or credentials.scheme.lower() != "bearer":
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="กรุณาเข้าสู่ระบบก่อนใช้งาน (ไม่พบ Token)",
            headers={"WWW-Authenticate": "Bearer"},
        )

    try:
        payload = decode_access_token(credentials.credentials)
        sub = payload.get("sub")
        user_id = int(sub) if sub is not None else None
    except (JWTError, ValueError, TypeError):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Token ไม่ถูกต้องหรือหมดอายุ กรุณาเข้าสู่ระบบใหม่",
            headers={"WWW-Authenticate": "Bearer"},
        )

    if user_id is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Token ไม่สมบูรณ์",
        )

    user = db.get(User, user_id)
    if user is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="ไม่พบบัญชีผู้ใช้งานนี้ในระบบ",
        )
    if user.status != UserStatus.ACTIVE:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="บัญชีผู้ใช้งานนี้ถูกระงับสิทธิ์การใช้งาน",
        )
    return user


def get_current_user(
    current_user: User = Depends(get_current_user_allow_password_change),
) -> User:
    """Enforce active authentication AND block all protected APIs until first-login password change is completed."""
    if current_user.must_change_password:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="กรุณาเปลี่ยนรหัสผ่านใหม่ก่อนเข้าใช้งานระบบ (บังคับเปลี่ยนรหัสผ่านเมื่อเข้าสู่ระบบครั้งแรก)",
            headers={"X-Must-Change-Password": "1"},
        )
    return current_user


def require_roles(*allowed_roles: UserRole) -> Callable[[User], User]:
    """Dependency factory enforcing that the authenticated user holds one of allowed_roles."""

    def _checker(current_user: User = Depends(get_current_user)) -> User:
        if current_user.role not in allowed_roles:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="คุณไม่มีสิทธิ์เข้าถึงฟังก์ชันนี้",
            )
        return current_user

    return _checker


def require_permission(*perm_keys: str) -> Callable[[User, GovernancePolicy], User]:
    """Dependency factory requiring the authenticated user to hold at least one of perm_keys."""

    def _checker(
        current_user: User = Depends(get_current_user),
        policy: GovernancePolicy = Depends(get_governance_policy),
    ) -> User:
        if current_user.role == UserRole.SUPER_ADMIN:
            return current_user
        effective = set(get_effective_permissions(current_user, policy))
        if any(k in effective for k in perm_keys):
            return current_user
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="บัญชีของคุณไม่ได้รับสิทธิ์เข้าถึงเมนูหรือฟังก์ชันนี้ กรุณาติดต่อผู้ดูแลระบบสูงสุด (Super Admin)",
        )

    return _checker


def require_category_manager(
    current_user: User = Depends(get_current_user),
    policy: GovernancePolicy = Depends(get_governance_policy),
) -> User:
    """Enforce per-user 'taxonomy' permission or governance policy for managing categories."""
    if has_permission(current_user, "taxonomy", policy):
        return current_user
    raise HTTPException(
        status_code=status.HTTP_403_FORBIDDEN,
        detail="คุณไม่ได้รับสิทธิ์จัดการกลุ่มประเภทและหมวดหมู่เอกสาร กรุณาติดต่อ Super Admin",
    )


def ensure_can_archive_document(user: User, policy: GovernancePolicy) -> None:
    """Enforce per-user 'documents_archive' permission or governance policy."""
    if has_permission(user, "documents_archive", policy):
        return
    raise HTTPException(
        status_code=status.HTTP_403_FORBIDDEN,
        detail="บัญชีของคุณไม่ได้รับสิทธิ์ยกเลิก แทนที่ หรือลบเอกสาร กรุณาติดต่อ Super Admin",
    )


def ensure_can_commit_document(
    user: User,
    policy: GovernancePolicy,
    ingestion_type: str,
) -> None:
    """Enforce per-user 'documents' permission & OCR approval governance policy."""
    if user.role == UserRole.SUPER_ADMIN:
        return
    if not has_permission(user, "documents", policy):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="คุณไม่มีสิทธิ์นำเข้าเอกสารสู่คลังความรู้",
        )
    if ingestion_type == "pdf_ocr" and policy.require_super_approve_for_ocr:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="นโยบายปัจจุบันกำหนดให้เอกสารที่ผ่านการสกัดด้วย OCR ต้องได้รับการอนุมัติและนำเข้าโดย Super Admin เท่านั้น",
        )
