import enum
from datetime import datetime
from typing import List, Optional

from sqlalchemy import Boolean, DateTime, Enum as SAEnum, Integer, String, Text, func
from sqlalchemy.orm import Mapped, mapped_column, relationship, validates

from app.core.permissions import parse_json_int_list, parse_json_str_list
from app.core.security import hash_password, is_bcrypt_hash
from app.db.base import Base


class UserRole(str, enum.Enum):
    SUPER_ADMIN = "super_admin"
    KNOWLEDGE_ADMIN = "knowledge_admin"
    OCR_REVIEWER = "ocr_reviewer"
    COLLEGE_STAFF = "college_staff"


class UserStatus(str, enum.Enum):
    ACTIVE = "active"
    SUSPENDED = "suspended"


class User(Base):
    __tablename__ = "users"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    full_name: Mapped[str] = mapped_column(String(255), nullable=False)
    email: Mapped[str] = mapped_column(String(255), unique=True, index=True, nullable=False)
    password_hash: Mapped[str] = mapped_column(String(255), nullable=False)
    department: Mapped[str] = mapped_column(String(255), nullable=False, default="")
    role: Mapped[UserRole] = mapped_column(
        SAEnum(
            UserRole,
            values_callable=lambda enum_cls: [e.value for e in enum_cls],
            native_enum=False,
            length=32,
        ),
        nullable=False,
        default=UserRole.COLLEGE_STAFF,
        index=True,
    )
    status: Mapped[UserStatus] = mapped_column(
        SAEnum(
            UserStatus,
            values_callable=lambda enum_cls: [e.value for e in enum_cls],
            native_enum=False,
            length=16,
        ),
        nullable=False,
        default=UserStatus.ACTIVE,
        index=True,
    )
    is_primary_super: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    must_change_password: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    # Optional per-user granular menu permissions (JSON list of keys; NULL = use role defaults)
    permissions_json: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    # Optional department scope (JSON list of document_group IDs; NULL/empty = all groups)
    allowed_group_ids_json: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False
    )

    documents = relationship("Document", back_populates="creator")

    @validates("password_hash")
    def _ensure_bcrypt_password_hash(self, _key: str, value: str) -> str:
        """Guarantee that NO user password can ever be stored in plaintext in the database."""
        if not value:
            raise ValueError("password_hash cannot be empty")
        if is_bcrypt_hash(value):
            return value
        return hash_password(value)

    @property
    def password_hashed(self) -> bool:
        return is_bcrypt_hash(self.password_hash)

    @property
    def custom_permissions(self) -> Optional[List[str]]:
        return parse_json_str_list(self.permissions_json)

    @property
    def allowed_group_ids(self) -> List[int]:
        if self.role == UserRole.SUPER_ADMIN:
            return []
        return parse_json_int_list(self.allowed_group_ids_json)

    def __repr__(self) -> str:
        return f"<User id={self.id} email={self.email!r} role={self.role.value!r}>"
