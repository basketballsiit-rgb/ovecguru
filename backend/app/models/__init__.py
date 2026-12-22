"""Export all SQLAlchemy models so Base.metadata registers every table."""

from app.models.api_usage import ApiMonitorSettings, ApiUsageLog
from app.models.document import (
    Document,
    DocumentCategory,
    DocumentChunk,
    DocumentGroup,
    DocumentStatus,
    IngestionType,
)
from app.models.governance import GovernancePolicy
from app.models.knowledge_gap import KnowledgeGap, KnowledgeGapStatus
from app.models.query_log import ChatQueryLog
from app.models.user import User, UserRole, UserStatus
from app.models.verified_qa import VerifiedQA
from app.models.widget import WidgetClient

__all__ = [
    "ApiUsageLog",
    "ApiMonitorSettings",
    "ChatQueryLog",
    "VerifiedQA",
    "User",
    "UserRole",
    "UserStatus",
    "GovernancePolicy",
    "DocumentGroup",
    "DocumentCategory",
    "Document",
    "DocumentStatus",
    "IngestionType",
    "DocumentChunk",
    "KnowledgeGap",
    "KnowledgeGapStatus",
    "WidgetClient",
]
