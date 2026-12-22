"""Password hashing (bcrypt $2b$12), RSA-OAEP-256 transport decryption, and JWT helpers."""

import base64
import hashlib
import logging
import os
import re
import threading
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Dict, Optional, Tuple

import bcrypt
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import padding, rsa
from jose import JWTError, jwt

from app.core.config import PROJECT_ROOT, settings

logger = logging.getLogger("ovec_guru.security")

_BCRYPT_RE = re.compile(r"^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$")
_BCRYPT_ROUNDS = 12
_ENVELOPE_PREFIX = "enc_v1:"

_rsa_lock = threading.Lock()
_cached_private_key: Optional[Any] = None
_cached_public_pem: Optional[str] = None
_cached_key_id: Optional[str] = None


class TransportDecryptError(ValueError):
    """Raised when an RSA-OAEP encrypted credential payload cannot be decrypted."""

    def __init__(self, message: str, key_mismatch: bool = False) -> None:
        super().__init__(message)
        self.key_mismatch = key_mismatch


def is_bcrypt_hash(value: Optional[str]) -> bool:
    """Return True if value is a valid 60-character bcrypt hash ($2a$/$2b$/$2y$)."""
    if not value or not isinstance(value, str):
        return False
    return bool(_BCRYPT_RE.match(value))


def _prepare_bcrypt_bytes(plain_password: str) -> bytes:
    """Ensure passwords (including long Thai UTF-8 passwords >72 bytes) never crash bcrypt 4.x/5.x
    while staying 100% backward compatible with all existing <=72-byte hashes.
    """
    raw = plain_password.encode("utf-8")
    if len(raw) <= 72:
        return raw
    return hashlib.sha256(raw).hexdigest().encode("ascii")


def hash_password(plain_password: str) -> str:
    """Hash a plaintext password using bcrypt ($2b$12) with random salt."""
    prepared = _prepare_bcrypt_bytes(plain_password)
    return bcrypt.hashpw(prepared, bcrypt.gensalt(rounds=_BCRYPT_ROUNDS)).decode("utf-8")


def verify_password(plain_password: str, password_hash: str) -> bool:
    """Verify a plaintext password against a stored bcrypt hash."""
    if not plain_password or not password_hash:
        return False
    hash_bytes = password_hash.encode("utf-8")
    raw = plain_password.encode("utf-8")
    try:
        if len(raw) <= 72:
            return bcrypt.checkpw(raw, hash_bytes)
        # Long UTF-8 passwords (>72 bytes): verify SHA-256 pre-hash first, fallback to legacy 72-byte slice
        prehashed = hashlib.sha256(raw).hexdigest().encode("ascii")
        if bcrypt.checkpw(prehashed, hash_bytes):
            return True
        return bcrypt.checkpw(raw[:72], hash_bytes)
    except ValueError:
        return False


def _resolve_rsa_key_path() -> Path:
    """Store shared RSA private key under settings.CACHE_DIR so multi-worker Uvicorn shares one key."""
    candidates = [
        Path(settings.CACHE_DIR),
        PROJECT_ROOT / "cache",
    ]
    for folder in candidates:
        try:
            folder.mkdir(parents=True, exist_ok=True)
            return folder / "auth_rsa_private.pem"
        except OSError:
            continue
    return PROJECT_ROOT / ".auth_rsa_private.pem"


def _compute_key_id(public_pem: str) -> str:
    return hashlib.sha256(public_pem.encode("utf-8")).hexdigest()[:12]


def _load_or_create_rsa_keypair(force_reload: bool = False) -> Tuple[Any, str, str]:
    """Load shared RSA-2048 keypair from disk (atomically creating if absent)."""
    global _cached_private_key, _cached_public_pem, _cached_key_id

    with _rsa_lock:
        if not force_reload and _cached_private_key is not None and _cached_public_pem and _cached_key_id:
            return _cached_private_key, _cached_public_pem, _cached_key_id

        key_path = _resolve_rsa_key_path()
        private_key = None

        if key_path.is_file():
            try:
                pem_bytes = key_path.read_bytes()
                private_key = serialization.load_pem_private_key(pem_bytes, password=None)
            except Exception as exc:
                logger.warning("Failed to load existing RSA key at %s (%s); regenerating.", key_path, exc)

        if private_key is None:
            new_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
            pem_bytes = new_key.private_bytes(
                encoding=serialization.Encoding.PEM,
                format=serialization.PrivateFormat.PKCS8,
                encryption_algorithm=serialization.NoEncryption(),
            )
            tmp_path = key_path.with_name(f"{key_path.name}.{os.getpid()}.tmp")
            try:
                tmp_path.write_bytes(pem_bytes)
                try:
                    os.chmod(tmp_path, 0o600)
                except OSError:
                    pass
                try:
                    # Atomic hard-link ensures only 1 worker wins on concurrent multi-worker boot
                    os.link(str(tmp_path), str(key_path))
                    private_key = new_key
                except FileExistsError:
                    # Another Uvicorn worker created the key milliseconds earlier — load theirs!
                    private_key = serialization.load_pem_private_key(
                        key_path.read_bytes(), password=None
                    )
                except OSError:
                    # Fallback on filesystems without hard-link support
                    os.replace(str(tmp_path), str(key_path))
                    private_key = new_key
                finally:
                    if tmp_path.exists():
                        try:
                            tmp_path.unlink()
                        except OSError:
                            pass
            except OSError as exc:
                logger.warning("Could not persist RSA key to %s (%s); using in-memory key.", key_path, exc)
                private_key = new_key

        public_pem = private_key.public_key().public_bytes(
            encoding=serialization.Encoding.PEM,
            format=serialization.PublicFormat.SubjectPublicKeyInfo,
        ).decode("ascii")
        key_id = _compute_key_id(public_pem)

        _cached_private_key = private_key
        _cached_public_pem = public_pem
        _cached_key_id = key_id
        return private_key, public_pem, key_id


def get_transport_public_key_info() -> Dict[str, str]:
    """Return RSA-OAEP-256 public key PEM & key_id for browser-side credential encryption."""
    _, public_pem, key_id = _load_or_create_rsa_keypair()
    return {
        "key_id": key_id,
        "algorithm": "RSA-OAEP-256",
        "public_key_pem": public_pem,
    }


def decrypt_transport_password(envelope: str) -> str:
    """Decrypt an `enc_v1:<key_id>:<base64_rsa_oaep>` password envelope in memory."""
    raw = (envelope or "").strip()
    if not raw.startswith(_ENVELOPE_PREFIX):
        raise TransportDecryptError("รูปแบบรหัสผ่านที่เข้ารหัสไม่ถูกต้อง")

    parts = raw.split(":", 2)
    if len(parts) != 3:
        raise TransportDecryptError("รูปแบบแพ็กเก็ตการเข้ารหัสรหัสผ่านไม่สมบูรณ์")

    _, env_key_id, b64_cipher = parts
    private_key, _, current_key_id = _load_or_create_rsa_keypair()

    if env_key_id != current_key_id:
        # Reload from disk once in case another worker rotated or initialized the shared key
        private_key, _, current_key_id = _load_or_create_rsa_keypair(force_reload=True)
        if env_key_id != current_key_id:
            raise TransportDecryptError(
                "กุญแจเข้ารหัสของเซิร์ฟเวอร์ถูกอัปเดต กรุณาลองส่งใหม่อีกครั้ง",
                key_mismatch=True,
            )

    try:
        ciphertext = base64.b64decode(b64_cipher, validate=True)
        plaintext_bytes = private_key.decrypt(
            ciphertext,
            padding.OAEP(
                mgf=padding.MGF1(algorithm=hashes.SHA256()),
                algorithm=hashes.SHA256(),
                label=None,
            ),
        )
        return plaintext_bytes.decode("utf-8")
    except Exception as exc:
        raise TransportDecryptError(
            "ไม่สามารถถอดรหัสข้อมูลรหัสผ่านได้ กรุณารีเฟรชหน้าเว็บแล้วลองใหม่",
            key_mismatch=True,
        ) from exc


def resolve_submitted_password(
    password: Optional[str] = None,
    password_encrypted: Optional[str] = None,
) -> Optional[str]:
    """Extract password from either encrypted transport envelope or fallback plaintext field."""
    if password_encrypted and password_encrypted.strip():
        return decrypt_transport_password(password_encrypted)
    if password is not None and password != "":
        return password
    return None


def create_access_token(user_id: int, role: str, extra_claims: Optional[Dict[str, Any]] = None) -> str:
    """Generate a signed JWT access token."""
    now = datetime.now(timezone.utc)
    expire = now + timedelta(minutes=settings.JWT_ACCESS_TOKEN_EXPIRE_MINUTES)
    payload: Dict[str, Any] = {
        "sub": str(user_id),
        "role": role,
        "iat": int(now.timestamp()),
        "exp": int(expire.timestamp()),
    }
    if extra_claims:
        payload.update(extra_claims)
    return jwt.encode(payload, settings.JWT_SECRET, algorithm=settings.JWT_ALGORITHM)


def decode_access_token(token: str) -> Dict[str, Any]:
    """Decode and validate a JWT access token; raises JWTError on failure."""
    return jwt.decode(token, settings.JWT_SECRET, algorithms=[settings.JWT_ALGORITHM])


__all__ = [
    "JWTError",
    "TransportDecryptError",
    "is_bcrypt_hash",
    "hash_password",
    "verify_password",
    "get_transport_public_key_info",
    "decrypt_transport_password",
    "resolve_submitted_password",
    "create_access_token",
    "decode_access_token",
]
