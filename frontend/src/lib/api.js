/**
 * Complete API client for OVEC GURU Backend (FastAPI + SSE Streaming + RAG Console).
 * Automatically supports subpath deployments (e.g. https://service.npc.ac.th/ovec_guru/).
 */

import {
  buildEncryptedNamedField,
  buildEncryptedPasswordFields,
  clearCachedPublicKey,
} from "./crypto";

const API_BASE = (
  import.meta.env.VITE_API_BASE ??
  (import.meta.env.BASE_URL && import.meta.env.BASE_URL !== "/"
    ? import.meta.env.BASE_URL.replace(/\/$/, "")
    : "")
).replace(/\/$/, "");

export function apiUrl(path) {
  if (!path) return "";
  if (/^https?:\/\//i.test(path)) return path;
  const normalized = path.startsWith("/") ? path : `/${path}`;
  if (API_BASE && normalized.startsWith(`${API_BASE}/`)) return normalized;
  return `${API_BASE}${normalized}`;
}

function authHeaders(token, extra = {}) {
  return {
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...extra,
  };
}

async function handleJsonResponse(res, fallbackMessage) {
  const rawText = await res.text().catch(() => "");
  let data = {};
  if (rawText) {
    try {
      data = JSON.parse(rawText);
    } catch {
      data = {};
    }
  }
  if (!res.ok) {
    const detail = Array.isArray(data.detail)
      ? data.detail.map((d) => d.msg).join(", ")
      : data.detail;
    if (detail) {
      throw new Error(detail);
    }
    if (res.status === 413) {
      throw new Error(
        `${fallbackMessage} (HTTP 413: ขนาดข้อมูลใหญ่เกินขีดจำกัดของ Nginx client_max_body_size)`
      );
    }
    if (res.status === 502 || res.status === 504) {
      throw new Error(
        `${fallbackMessage} (HTTP ${res.status}: เซิร์ฟเวอร์ใช้เวลาประมวลผลนานเกินกำหนดหรือกำลังรีสตาร์ท กรุณาลองใหม่อีกครั้ง)`
      );
    }
    const cleanSnippet = rawText.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 140);
    throw new Error(
      cleanSnippet
        ? `${fallbackMessage} (HTTP ${res.status}: ${cleanSnippet})`
        : `${fallbackMessage} (HTTP ${res.status})`
    );
  }
  return data;
}

// ==============================================================================
// Public / System / Categories
// ==============================================================================

export async function fetchHealth() {
  const res = await fetch(apiUrl("/api/health"));
  return handleJsonResponse(res, "ไม่สามารถเชื่อมต่อ Backend ได้");
}

export async function fetchCategories(groupId = null) {
  const qs = groupId ? `?group_id=${encodeURIComponent(groupId)}` : "";
  const res = await fetch(apiUrl(`/api/categories${qs}`));
  return handleJsonResponse(res, "ไม่สามารถโหลดหมวดหมู่เอกสารได้");
}

export async function fetchGroups() {
  const res = await fetch(apiUrl("/api/admin/groups"));
  return handleJsonResponse(res, "ไม่สามารถโหลดกลุ่มประเภทเอกสารได้");
}

// ==============================================================================
// Authentication & Session (RSA-OAEP-256 Transport Encryption + Backend bcrypt)
// ==============================================================================

export async function fetchAuthPublicKeyApi() {
  const res = await fetch(apiUrl("/api/auth/public-key"), { cache: "no-store" });
  return handleJsonResponse(res, "ไม่สามารถดึงกุญแจเข้ารหัสจากระบบได้");
}

async function fetchWithEncryptedPassword(url, init, plainPassword, mergeBody) {
  const pwFields = await buildEncryptedPasswordFields(
    plainPassword,
    fetchAuthPublicKeyApi,
    false
  );
  let res = await fetch(url, {
    ...init,
    body: JSON.stringify(mergeBody(pwFields)),
  });

  // If server rotated/reinitialized its RSA key while the tab stayed open, refresh & retry once
  if (res.status === 400 && res.headers.get("x-auth-key-expired") === "1") {
    clearCachedPublicKey();
    const freshFields = await buildEncryptedPasswordFields(
      plainPassword,
      fetchAuthPublicKeyApi,
      true
    );
    res = await fetch(url, {
      ...init,
      body: JSON.stringify(mergeBody(freshFields)),
    });
  }
  return res;
}

export async function loginApi(email, password) {
  const res = await fetchWithEncryptedPassword(
    apiUrl("/api/auth/login"),
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
    },
    password,
    (pwFields) => ({ email, ...pwFields })
  );
  return handleJsonResponse(res, "เข้าสู่ระบบไม่สำเร็จ");
}

export async function fetchMeApi(token) {
  const res = await fetch(apiUrl("/api/auth/me"), { headers: authHeaders(token) });
  return handleJsonResponse(res, "Session หมดอายุ");
}

export async function changePasswordApi(token, { currentPassword, newPassword }) {
  const buildBody = async (forceRefresh = false) => {
    const curFields = await buildEncryptedNamedField(
      currentPassword,
      "current_password",
      "current_password_encrypted",
      fetchAuthPublicKeyApi,
      forceRefresh
    );
    const newFields = await buildEncryptedNamedField(
      newPassword,
      "new_password",
      "new_password_encrypted",
      fetchAuthPublicKeyApi,
      false
    );
    return JSON.stringify({ ...curFields, ...newFields });
  };

  let res = await fetch(apiUrl("/api/auth/change-password"), {
    method: "POST",
    headers: authHeaders(token, { "Content-Type": "application/json" }),
    body: await buildBody(false),
  });

  if (res.status === 400 && res.headers.get("x-auth-key-expired") === "1") {
    clearCachedPublicKey();
    res = await fetch(apiUrl("/api/auth/change-password"), {
      method: "POST",
      headers: authHeaders(token, { "Content-Type": "application/json" }),
      body: await buildBody(true),
    });
  }

  return handleJsonResponse(res, "ไม่สามารถเปลี่ยนรหัสผ่านได้");
}

// ==============================================================================
// Groups & Categories CRUD
// ==============================================================================

export async function createGroupApi(token, payload) {
  const res = await fetch(apiUrl("/api/admin/groups"), {
    method: "POST",
    headers: authHeaders(token, { "Content-Type": "application/json" }),
    body: JSON.stringify(payload),
  });
  return handleJsonResponse(res, "ไม่สามารถสร้างกลุ่มประเภทเอกสารได้");
}

export async function updateGroupApi(token, groupId, payload) {
  const res = await fetch(apiUrl(`/api/admin/groups/${groupId}`), {
    method: "PATCH",
    headers: authHeaders(token, { "Content-Type": "application/json" }),
    body: JSON.stringify(payload),
  });
  return handleJsonResponse(res, "ไม่สามารถแก้ไขกลุ่มประเภทเอกสารได้");
}

export async function deleteGroupApi(token, groupId) {
  const res = await fetch(apiUrl(`/api/admin/groups/${groupId}`), {
    method: "DELETE",
    headers: authHeaders(token),
  });
  return handleJsonResponse(res, "ไม่สามารถลบกลุ่มประเภทเอกสารได้");
}

export async function createCategoryApi(token, payload) {
  const res = await fetch(apiUrl("/api/categories"), {
    method: "POST",
    headers: authHeaders(token, { "Content-Type": "application/json" }),
    body: JSON.stringify(payload),
  });
  return handleJsonResponse(res, "ไม่สามารถสร้างหมวดหมู่เอกสารได้");
}

export async function updateCategoryApi(token, categoryId, payload) {
  const res = await fetch(apiUrl(`/api/categories/${categoryId}`), {
    method: "PATCH",
    headers: authHeaders(token, { "Content-Type": "application/json" }),
    body: JSON.stringify(payload),
  });
  return handleJsonResponse(res, "ไม่สามารถแก้ไขหมวดหมู่เอกสารได้");
}

export async function deleteCategoryApi(token, categoryId) {
  const res = await fetch(apiUrl(`/api/categories/${categoryId}`), {
    method: "DELETE",
    headers: authHeaders(token),
  });
  return handleJsonResponse(res, "ไม่สามารถลบหมวดหมู่เอกสารได้");
}

// ==============================================================================
// Documents, OCR Preview, Structure-Aware Chunking & Knowledge Gaps
// ==============================================================================

export async function extractPreviewApi(token, file, forceOcr = false) {
  const formData = new FormData();
  formData.append("file", file);
  const qs = forceOcr ? "?force_ocr=true" : "";
  const res = await fetch(apiUrl(`/api/documents/extract-preview${qs}`), {
    method: "POST",
    headers: authHeaders(token),
    body: formData,
  });
  return handleJsonResponse(res, "ไม่สามารถสกัดข้อความจากไฟล์ได้");
}

export async function chunkPreviewApi(token, text, maxChars = 1200) {
  const res = await fetch(apiUrl("/api/documents/chunk-preview"), {
    method: "POST",
    headers: authHeaders(token, { "Content-Type": "application/json" }),
    body: JSON.stringify({ text, max_chars: maxChars }),
  });
  return handleJsonResponse(res, "ไม่สามารถคำนวณตัวอย่าง Chunk ได้");
}

export async function commitDocumentApi(token, payload) {
  const res = await fetch(apiUrl("/api/documents/commit"), {
    method: "POST",
    headers: authHeaders(token, { "Content-Type": "application/json" }),
    body: JSON.stringify(payload),
  });
  return handleJsonResponse(res, "ไม่สามารถนำเข้าเอกสารสู่คลัง Vector DB ได้");
}

export async function fetchDocumentsApi({ status, categoryId, groupId, groupIds, q } = {}) {
  const params = new URLSearchParams();
  if (status) params.set("status", status);
  if (categoryId) params.set("category_id", String(categoryId));
  if (groupId) {
    params.set("group_id", String(groupId));
  } else if (Array.isArray(groupIds) && groupIds.length > 0) {
    params.set("group_ids", groupIds.join(","));
  }
  if (q && q.trim()) params.set("q", q.trim());
  const qs = params.toString() ? `?${params.toString()}` : "";
  const res = await fetch(apiUrl(`/api/documents${qs}`));
  return handleJsonResponse(res, "ไม่สามารถโหลดรายการเอกสารได้");
}

export async function updateDocumentStatusApi(token, documentId, newStatus) {
  const res = await fetch(apiUrl(`/api/documents/${documentId}/status`), {
    method: "PATCH",
    headers: authHeaders(token, { "Content-Type": "application/json" }),
    body: JSON.stringify({ status: newStatus }),
  });
  return handleJsonResponse(res, "ไม่สามารถเปลี่ยนสถานะเอกสารได้");
}

export async function fetchDocumentDetailApi(documentId) {
  const res = await fetch(apiUrl(`/api/documents/${documentId}`));
  return handleJsonResponse(res, "ไม่สามารถโหลดรายละเอียดเอกสารได้");
}

export async function updateDocumentApi(token, documentId, payload) {
  const res = await fetch(apiUrl(`/api/documents/${documentId}`), {
    method: "PATCH",
    headers: authHeaders(token, { "Content-Type": "application/json" }),
    body: JSON.stringify(payload),
  });
  return handleJsonResponse(res, "ไม่สามารถแก้ไขข้อมูลเอกสารได้");
}

export async function reembedDocumentApi(token, documentId) {
  const res = await fetch(apiUrl(`/api/documents/${documentId}/reembed`), {
    method: "POST",
    headers: authHeaders(token),
  });
  return handleJsonResponse(res, "ไม่สามารถสร้างเวกเตอร์ใหม่ได้");
}

export async function deleteDocumentApi(token, documentId) {
  const res = await fetch(apiUrl(`/api/documents/${documentId}`), {
    method: "DELETE",
    headers: authHeaders(token),
  });
  return handleJsonResponse(res, "ไม่สามารถลบเอกสารได้");
}

export async function fetchKnowledgeGapsApi(token, status = null) {
  const qs = status ? `?status=${encodeURIComponent(status)}` : "";
  const res = await fetch(apiUrl(`/api/admin/knowledge-gaps${qs}`), {
    headers: authHeaders(token),
  });
  return handleJsonResponse(res, "ไม่สามารถโหลดรายการ Knowledge Gaps ได้");
}

export async function updateKnowledgeGapApi(token, gapId, payload) {
  const res = await fetch(apiUrl(`/api/admin/knowledge-gaps/${gapId}`), {
    method: "PATCH",
    headers: authHeaders(token, { "Content-Type": "application/json" }),
    body: JSON.stringify(payload),
  });
  return handleJsonResponse(res, "ไม่สามารถอัปเดตรายการ Knowledge Gap ได้");
}

// ==============================================================================
// Admin Users, Granular Permissions & Super Admin Governance
// ==============================================================================

export async function fetchPermissionCatalogApi(token) {
  const res = await fetch(apiUrl("/api/admin/permissions/catalog"), {
    headers: authHeaders(token),
  });
  return handleJsonResponse(res, "ไม่สามารถโหลดรายการสิทธิ์เข้าถึงเมนูได้");
}

export async function fetchUsersApi(token, { q, role, status } = {}) {
  const params = new URLSearchParams();
  if (q && q.trim()) params.set("q", q.trim());
  if (role) params.set("role", role);
  if (status) params.set("status", status);
  const qs = params.toString() ? `?${params.toString()}` : "";
  const res = await fetch(apiUrl(`/api/admin/users${qs}`), {
    headers: authHeaders(token),
  });
  return handleJsonResponse(res, "ไม่สามารถโหลดรายชื่อผู้ใช้งานได้");
}

export async function createUserApi(token, payload) {
  const { password, ...rest } = payload || {};
  const res = await fetchWithEncryptedPassword(
    apiUrl("/api/admin/users"),
    {
      method: "POST",
      headers: authHeaders(token, { "Content-Type": "application/json" }),
    },
    password || "",
    (pwFields) => ({ ...rest, ...pwFields })
  );
  return handleJsonResponse(res, "ไม่สามารถเพิ่มผู้ใช้งานได้");
}

export async function updateUserApi(token, userId, payload) {
  const { password, ...rest } = payload || {};
  if (password) {
    const res = await fetchWithEncryptedPassword(
      apiUrl(`/api/admin/users/${userId}`),
      {
        method: "PATCH",
        headers: authHeaders(token, { "Content-Type": "application/json" }),
      },
      password,
      (pwFields) => ({ ...rest, ...pwFields })
    );
    return handleJsonResponse(res, "ไม่สามารถแก้ไขผู้ใช้งานได้");
  }
  const res = await fetch(apiUrl(`/api/admin/users/${userId}`), {
    method: "PATCH",
    headers: authHeaders(token, { "Content-Type": "application/json" }),
    body: JSON.stringify(rest),
  });
  return handleJsonResponse(res, "ไม่สามารถแก้ไขผู้ใช้งานได้");
}

export async function deleteUserApi(token, userId) {
  const res = await fetch(apiUrl(`/api/admin/users/${userId}`), {
    method: "DELETE",
    headers: authHeaders(token),
  });
  return handleJsonResponse(res, "ไม่สามารถลบผู้ใช้งานได้");
}

export async function updateGovernancePolicyApi(token, payload) {
  const res = await fetch(apiUrl("/api/admin/governance/policy"), {
    method: "PUT",
    headers: authHeaders(token, { "Content-Type": "application/json" }),
    body: JSON.stringify(payload),
  });
  return handleJsonResponse(res, "ไม่สามารถบันทึกนโยบายสิทธิ์ได้");
}

export async function transferPrimarySuperApi(token, targetUserId) {
  const res = await fetch(apiUrl("/api/admin/governance/transfer-primary"), {
    method: "POST",
    headers: authHeaders(token, { "Content-Type": "application/json" }),
    body: JSON.stringify({ target_user_id: targetUserId }),
  });
  return handleJsonResponse(res, "ไม่สามารถโอนย้ายตำแหน่ง Primary Super Admin ได้");
}

export async function fetchAiConfigApi(token) {
  const res = await fetch(apiUrl("/api/admin/ai-config"), {
    headers: authHeaders(token),
  });
  return handleJsonResponse(res, "ไม่สามารถโหลดค่าตั้งค่า Cloud AI API ได้");
}

export async function updateAiConfigApi(token, payload) {
  const res = await fetch(apiUrl("/api/admin/ai-config"), {
    method: "PUT",
    headers: authHeaders(token, { "Content-Type": "application/json" }),
    body: JSON.stringify(payload),
  });
  return handleJsonResponse(res, "ไม่สามารถบันทึกค่าตั้งค่า Cloud AI API ได้");
}

export async function testAiConfigApi(token) {
  const res = await fetch(apiUrl("/api/admin/ai-config/test"), {
    method: "POST",
    headers: authHeaders(token),
  });
  return handleJsonResponse(res, "ทดสอบเชื่อมต่อ Cloud AI API ไม่สำเร็จ");
}

// ==============================================================================
// Admin API Monitor & Quota Dashboard
// ==============================================================================

export async function fetchApiMonitorSummaryApi(token, days = 7) {
  const res = await fetch(apiUrl(`/api/admin/api-monitor/summary?days=${encodeURIComponent(days)}`), {
    headers: authHeaders(token),
  });
  return handleJsonResponse(res, "ไม่สามารถโหลดข้อมูลสถานะและปริมาณการใช้ API ได้");
}

export async function updateApiMonitorSettingsApi(token, payload) {
  const res = await fetch(apiUrl("/api/admin/api-monitor/settings"), {
    method: "PUT",
    headers: authHeaders(token, { "Content-Type": "application/json" }),
    body: JSON.stringify(payload),
  });
  return handleJsonResponse(res, "ไม่สามารถบันทึกเพดานแจ้งเตือนโควตาได้");
}

export async function runLiveApiCheckApi(token) {
  const res = await fetch(apiUrl("/api/admin/api-monitor/live-check"), {
    method: "POST",
    headers: authHeaders(token),
  });
  return handleJsonResponse(res, "ไม่สามารถทดสอบการเชื่อมต่อ Cloud AI API ได้");
}

export async function pruneApiUsageLogsApi(token, olderThanDays = 30) {
  const res = await fetch(
    apiUrl(`/api/admin/api-monitor/logs?older_than_days=${encodeURIComponent(olderThanDays)}`),
    {
      method: "DELETE",
      headers: authHeaders(token),
    }
  );
  return handleJsonResponse(res, "ไม่สามารถล้างประวัติ Log API ได้");
}

// ==============================================================================
// Admin Question History, FAQ Analytics & CSV Export
// ==============================================================================

export async function fetchQueryLogsSummaryApi(token, days = 30) {
  const res = await fetch(
    apiUrl(`/api/admin/query-logs/summary?days=${encodeURIComponent(days)}`),
    {
      headers: authHeaders(token),
    }
  );
  return handleJsonResponse(res, "ไม่สามารถโหลดสถิติคำถามได้");
}

export async function fetchQueryLogsApi(
  token,
  { days = 30, q = "", source = "", status = "", feedback = "", limit = 30, offset = 0 } = {}
) {
  const params = new URLSearchParams();
  params.set("days", String(days));
  params.set("limit", String(limit));
  params.set("offset", String(offset));
  if (q && q.trim()) params.set("q", q.trim());
  if (source) params.set("source", source);
  if (status) params.set("status", status);
  if (feedback) params.set("feedback", feedback);
  const res = await fetch(apiUrl(`/api/admin/query-logs?${params.toString()}`), {
    headers: authHeaders(token),
  });
  return handleJsonResponse(res, "ไม่สามารถโหลดรายการประวัติคำถามได้");
}

export async function exportQueryLogsCsvApi(
  token,
  { days = 30, q = "", source = "", status = "", feedback = "" } = {}
) {
  const params = new URLSearchParams();
  params.set("days", String(days));
  if (q && q.trim()) params.set("q", q.trim());
  if (source) params.set("source", source);
  if (status) params.set("status", status);
  if (feedback) params.set("feedback", feedback);
  const res = await fetch(apiUrl(`/api/admin/query-logs/export?${params.toString()}`), {
    headers: authHeaders(token),
  });
  if (!res.ok) {
    return handleJsonResponse(res, "ไม่สามารถส่งออกไฟล์ CSV ได้");
  }
  const blob = await res.blob();
  const disp = res.headers.get("content-disposition") || "";
  const match = disp.match(/filename="([^"]+)"/i);
  const filename = match ? match[1] : "ovec_guide_questions.csv";
  const url = window.URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.URL.revokeObjectURL(url);
  return { filename };
}

export async function deleteQueryLogApi(token, logId) {
  const res = await fetch(apiUrl(`/api/admin/query-logs/${logId}`), {
    method: "DELETE",
    headers: authHeaders(token),
  });
  return handleJsonResponse(res, "ไม่สามารถลบรายการประวัติคำถามได้");
}

export async function pruneQueryLogsApi(token, olderThanDays = 90) {
  const res = await fetch(
    apiUrl(`/api/admin/query-logs?older_than_days=${encodeURIComponent(olderThanDays)}`),
    {
      method: "DELETE",
      headers: authHeaders(token),
    }
  );
  return handleJsonResponse(res, "ไม่สามารถล้างประวัติคำถามเก่าได้");
}

// ==============================================================================
// User Answer Feedback (👍/👎) & Verified Q&A Training (Golden Answers)
// ==============================================================================

export async function submitAnswerFeedbackApi({ queryLogId, rating, note = null }) {
  const res = await fetch(apiUrl("/api/chat/feedback"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      query_log_id: queryLogId,
      rating,
      note: note && note.trim() ? note.trim() : null,
    }),
  });
  return handleJsonResponse(res, "ไม่สามารถบันทึกการประเมินคำตอบได้");
}

export async function fetchVerifiedQAsApi(token, { q = "", groupId = "" } = {}) {
  const params = new URLSearchParams();
  if (q && q.trim()) params.set("q", q.trim());
  if (groupId) params.set("group_id", String(groupId));
  const qs = params.toString() ? `?${params.toString()}` : "";
  const res = await fetch(apiUrl(`/api/admin/verified-qas${qs}`), {
    headers: authHeaders(token),
  });
  return handleJsonResponse(res, "ไม่สามารถโหลดคลังคำตอบรับรองได้");
}

export async function createVerifiedQAApi(token, payload) {
  const res = await fetch(apiUrl("/api/admin/verified-qas"), {
    method: "POST",
    headers: authHeaders(token, { "Content-Type": "application/json" }),
    body: JSON.stringify(payload),
  });
  return handleJsonResponse(res, "ไม่สามารถบันทึกคำตอบรับรองได้");
}

export async function updateVerifiedQAApi(token, qaId, payload) {
  const res = await fetch(apiUrl(`/api/admin/verified-qas/${qaId}`), {
    method: "PATCH",
    headers: authHeaders(token, { "Content-Type": "application/json" }),
    body: JSON.stringify(payload),
  });
  return handleJsonResponse(res, "ไม่สามารถแก้ไขคำตอบรับรองได้");
}

export async function reembedVerifiedQAApi(token, qaId) {
  const res = await fetch(apiUrl(`/api/admin/verified-qas/${qaId}/reembed`), {
    method: "POST",
    headers: authHeaders(token),
  });
  return handleJsonResponse(res, "ไม่สามารถสร้างเวกเตอร์ให้คำตอบรับรองได้");
}

export async function deleteVerifiedQAApi(token, qaId) {
  const res = await fetch(apiUrl(`/api/admin/verified-qas/${qaId}`), {
    method: "DELETE",
    headers: authHeaders(token),
  });
  return handleJsonResponse(res, "ไม่สามารถลบคำตอบรับรองได้");
}

// ==============================================================================
// Embeddable Mascot Widgets ('น้อง OVEC') — Admin CRUD & Public Runtime
// ==============================================================================

export async function fetchAdminWidgetsApi(token) {
  const res = await fetch(apiUrl("/api/admin/widgets"), {
    headers: authHeaders(token),
  });
  return handleJsonResponse(res, "ไม่สามารถโหลดรายการ Widget ได้");
}

export async function createWidgetApi(token, payload) {
  const res = await fetch(apiUrl("/api/admin/widgets"), {
    method: "POST",
    headers: authHeaders(token, { "Content-Type": "application/json" }),
    body: JSON.stringify(payload),
  });
  return handleJsonResponse(res, "ไม่สามารถสร้างโปรไฟล์ Widget ได้");
}

export async function updateWidgetApi(token, widgetId, payload) {
  const res = await fetch(apiUrl(`/api/admin/widgets/${widgetId}`), {
    method: "PATCH",
    headers: authHeaders(token, { "Content-Type": "application/json" }),
    body: JSON.stringify(payload),
  });
  return handleJsonResponse(res, "ไม่สามารถแก้ไขโปรไฟล์ Widget ได้");
}

export async function rotateWidgetKeyApi(token, widgetId) {
  const res = await fetch(apiUrl(`/api/admin/widgets/${widgetId}/rotate-key`), {
    method: "POST",
    headers: authHeaders(token),
  });
  return handleJsonResponse(res, "ไม่สามารถสร้าง Widget Key ใหม่ได้");
}

export async function deleteWidgetApi(token, widgetId) {
  const res = await fetch(apiUrl(`/api/admin/widgets/${widgetId}`), {
    method: "DELETE",
    headers: authHeaders(token),
  });
  return handleJsonResponse(res, "ไม่สามารถลบโปรไฟล์ Widget ได้");
}

export async function fetchPublicWidgetConfigApi(widgetKey, parentOrigin = "") {
  const qs = parentOrigin ? `?parent_origin=${encodeURIComponent(parentOrigin)}` : "";
  const res = await fetch(apiUrl(`/api/widget/config/${encodeURIComponent(widgetKey)}${qs}`));
  return handleJsonResponse(res, "ไม่สามารถโหลดข้อมูลผู้ช่วย น้อง OVEC ได้");
}

export async function streamWidgetChatApi({
  widgetKey,
  question,
  documentId = null,
  parentOrigin = "",
  topK = 5,
  history = null,
  signal,
  onMetadata,
  onToken,
  onError,
  onDone,
}) {
  const res = await fetch(apiUrl("/api/widget/chat/stream"), {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(parentOrigin ? { "X-Widget-Origin": parentOrigin } : {}),
    },
    body: JSON.stringify({
      widget_key: widgetKey,
      question,
      document_id: documentId,
      parent_origin: parentOrigin || undefined,
      top_k: topK,
      ...(Array.isArray(history) && history.length > 0 ? { history } : {}),
    }),
    signal,
  });

  if (!res.ok) {
    let message = "ไม่สามารถเชื่อมต่อผู้ช่วย น้อง OVEC ได้";
    try {
      const err = await res.json();
      if (err.detail) message = err.detail;
    } catch {
      // ignore
    }
    throw new Error(message);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder("utf-8");
  let buffer = "";

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    const blocks = buffer.split(/\r?\n\r?\n/);
    buffer = blocks.pop() || "";

    for (const block of blocks) {
      const lines = block.split(/\r?\n/);
      let eventName = "message";
      const dataLines = [];

      for (const line of lines) {
        if (line.startsWith("event:")) {
          eventName = line.slice(6).trim();
        } else if (line.startsWith("data:")) {
          dataLines.push(line.slice(5).trim());
        }
      }

      if (!dataLines.length) continue;
      let payload;
      try {
        payload = JSON.parse(dataLines.join("\n"));
      } catch {
        continue;
      }

      if (eventName === "metadata") {
        onMetadata?.(payload);
      } else if (eventName === "token") {
        onToken?.(payload.text || "");
      } else if (eventName === "error") {
        onError?.(payload.message || "เกิดข้อผิดพลาดระหว่างสร้างคำตอบ");
      } else if (eventName === "done") {
        onDone?.(payload);
      }
    }
  }
}

// ==============================================================================
// Chatbot SSE Streaming
// ==============================================================================

export async function streamChatApi({
  question,
  categoryId = null,
  documentId = null,
  source = "main_chat",
  topK = 5,
  history = null,
  signal,
  onMetadata,
  onToken,
  onError,
  onDone,
}) {
  const res = await fetch(apiUrl("/api/chat/stream"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      question,
      category_id: categoryId,
      document_id: documentId,
      source,
      top_k: topK,
      ...(Array.isArray(history) && history.length > 0 ? { history } : {}),
    }),
    signal,
  });

  if (!res.ok) {
    let message = "ไม่สามารถเชื่อมต่อระบบแชตบอทได้";
    try {
      const err = await res.json();
      if (err.detail) message = err.detail;
    } catch {
      // ignore
    }
    throw new Error(message);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder("utf-8");
  let buffer = "";

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    const blocks = buffer.split(/\r?\n\r?\n/);
    buffer = blocks.pop() || "";

    for (const block of blocks) {
      const lines = block.split(/\r?\n/);
      let eventName = "message";
      const dataLines = [];

      for (const line of lines) {
        if (line.startsWith("event:")) {
          eventName = line.slice(6).trim();
        } else if (line.startsWith("data:")) {
          dataLines.push(line.slice(5).trim());
        }
      }

      if (!dataLines.length) continue;
      let payload;
      try {
        payload = JSON.parse(dataLines.join("\n"));
      } catch {
        continue;
      }

      if (eventName === "metadata") {
        onMetadata?.(payload);
      } else if (eventName === "token") {
        onToken?.(payload.text || "");
      } else if (eventName === "error") {
        onError?.(payload.message || "เกิดข้อผิดพลาดระหว่างสร้างคำตอบ");
      } else if (eventName === "done") {
        onDone?.(payload);
      }
    }
  }
}
