import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Activity,
  AlertCircle,
  BookOpen,
  CheckCircle2,
  Code2,
  Cpu,
  Crown,
  ExternalLink,
  Eye,
  EyeOff,
  FileUp,
  FolderTree,
  GraduationCap,
  KeyRound,
  Lock,
  LogOut,
  MessageSquareText,
  ShieldCheck,
  Users,
  X,
} from "lucide-react";
import { apiUrl, changePasswordApi, fetchMeApi, fetchUsersApi, loginApi } from "../lib/api";
import AdminApiMonitorTab from "./admin/AdminApiMonitorTab";
import AdminArchitectureTab from "./admin/AdminArchitectureTab";
import AdminDocumentsTab from "./admin/AdminDocumentsTab";
import AdminQueryLogsTab from "./admin/AdminQueryLogsTab";
import AdminTaxonomyTab from "./admin/AdminTaxonomyTab";
import AdminTrainingTab from "./admin/AdminTrainingTab";
import AdminUsersTab from "./admin/AdminUsersTab";
import AdminWidgetsTab from "./admin/AdminWidgetsTab";

const ROLE_LABELS = {
  super_admin: "ผู้ดูแลระบบสูงสุด (Super Admin)",
  knowledge_admin: "ผู้ดูแลคลังความรู้ (Knowledge Admin)",
  ocr_reviewer: "ผู้ตรวจสอบเอกสาร OCR (OCR Reviewer)",
  college_staff: "เจ้าหน้าที่สถานศึกษา (College Staff)",
};

const SUB_TABS = [
  {
    id: "documents",
    label: "คลังเอกสาร RAG",
    fullLabel: "คลังเอกสาร & นำเข้าข้อมูล RAG",
    icon: FileUp,
    permission: "documents",
  },
  {
    id: "training",
    label: "ฝึกสอนน้อง OVEC",
    fullLabel: "ฝึกสอนน้อง OVEC (Q&A)",
    icon: GraduationCap,
    permission: "training",
  },
  {
    id: "query_logs",
    label: "ประวัติคำถาม",
    fullLabel: "ประวัติคำถาม & สถิติ",
    icon: MessageSquareText,
    permission: "query_logs",
  },
  {
    id: "taxonomy",
    label: "หมวดหมู่เอกสาร",
    fullLabel: "กลุ่มประเภท & หมวดหมู่เอกสาร",
    icon: FolderTree,
    permission: "taxonomy",
  },
  {
    id: "widgets",
    label: "เชื่อมต่อ Widget",
    fullLabel: "เชื่อมต่อระบบอื่น (น้อง OVEC)",
    icon: Code2,
    permission: "widgets",
  },
  {
    id: "api_monitor",
    label: "สถานะ API",
    fullLabel: "สถานะ & โควตา API",
    icon: Activity,
    permission: "api_monitor",
  },
  {
    id: "users",
    label: "ผู้ใช้งาน & สิทธิ์",
    fullLabel: "จัดการผู้ใช้งาน & กำหนดสิทธิ์",
    icon: Users,
    superOnly: true,
  },
  {
    id: "architecture",
    label: "สถาปัตยกรรม",
    fullLabel: "สถาปัตยกรรมระบบ",
    icon: Cpu,
    permission: "architecture",
  },
];

function userHasPermission(user, permKey) {
  if (!user) return false;
  if (user.role === "super_admin") return true;
  return Array.isArray(user.permissions) && user.permissions.includes(permKey);
}

function PasswordChangeForm({
  token,
  user,
  forced = false,
  onSuccess,
  onCancel,
  onLogout,
}) {
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showCurrent, setShowCurrent] = useState(false);
  const [showNew, setShowNew] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errMsg, setErrMsg] = useState("");

  const hasMinLen = newPassword.length >= 8;
  const hasLetterAndDigit = /[A-Za-zก-๛]/.test(newPassword) && /[0-9]/.test(newPassword);
  const differsFromCurrent = !newPassword || newPassword !== currentPassword;
  const matchesConfirm = Boolean(confirmPassword) && newPassword === confirmPassword;
  const canSubmit =
    Boolean(currentPassword) &&
    hasMinLen &&
    hasLetterAndDigit &&
    differsFromCurrent &&
    matchesConfirm &&
    !submitting;

  const handleSubmit = async (e) => {
    e.preventDefault();
    setErrMsg("");
    if (!hasMinLen || !hasLetterAndDigit) {
      setErrMsg("รหัสผ่านใหม่ต้องยาวอย่างน้อย 8 ตัวอักษร และมีทั้งตัวอักษรและตัวเลข");
      return;
    }
    if (!differsFromCurrent) {
      setErrMsg("รหัสผ่านใหม่ต้องไม่ซ้ำกับรหัสผ่านเดิม");
      return;
    }
    if (!matchesConfirm) {
      setErrMsg("การยืนยันรหัสผ่านใหม่ไม่ตรงกัน");
      return;
    }

    setSubmitting(true);
    try {
      const res = await changePasswordApi(token, { currentPassword, newPassword });
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      onSuccess(res);
    } catch (err) {
      setErrMsg(err.message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      {forced && (
        <div className="rounded-xl bg-amber-50 border border-amber-200 px-3.5 py-2.5 text-xs text-amber-950 leading-relaxed">
          บัญชี <strong>{user.email}</strong> ใช้รหัสผ่านเริ่มต้นที่ผู้ดูแลระบบตั้งให้ เพื่อความปลอดภัยของข้อมูลราชการ
          กรุณาตั้งรหัสผ่านส่วนตัวใหม่ก่อนเข้าใช้งานระบบ
        </div>
      )}

      {errMsg && (
        <div className="rounded-lg bg-rose-50 border border-rose-200 px-3.5 py-2.5 text-xs text-rose-800 flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0" strokeWidth={1.75} />
          <span>{errMsg}</span>
        </div>
      )}

      <div>
        <label className="block text-xs font-medium text-stone-700 mb-1.5">
          {forced ? "รหัสผ่านเริ่มต้นที่ได้รับจากผู้ดูแลระบบ *" : "รหัสผ่านปัจจุบัน *"}
        </label>
        <div className="relative">
          <input
            type={showCurrent ? "text" : "password"}
            required
            autoComplete="current-password"
            value={currentPassword}
            onChange={(e) => setCurrentPassword(e.target.value)}
            placeholder={forced ? "กรอกรหัสผ่านชั่วคราวที่ใช้เข้าสู่ระบบ" : "กรอกรหัสผ่านปัจจุบัน"}
            className="w-full rounded-lg border border-stone-300 pl-3.5 pr-10 py-2 text-sm focus:outline-none focus:border-ovec-maroon focus:ring-2 focus:ring-ovec-maroon/15"
          />
          <button
            type="button"
            onClick={() => setShowCurrent((v) => !v)}
            className="absolute right-2.5 top-2.5 text-stone-400 hover:text-stone-700"
            tabIndex={-1}
          >
            {showCurrent ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
          </button>
        </div>
      </div>

      <div>
        <label className="block text-xs font-medium text-stone-700 mb-1.5">
          รหัสผ่านใหม่ *
        </label>
        <div className="relative">
          <input
            type={showNew ? "text" : "password"}
            required
            minLength={8}
            autoComplete="new-password"
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
            placeholder="อย่างน้อย 8 ตัวอักษร (ตัวอักษร + ตัวเลข)"
            className="w-full rounded-lg border border-stone-300 pl-3.5 pr-10 py-2 text-sm focus:outline-none focus:border-ovec-maroon focus:ring-2 focus:ring-ovec-maroon/15"
          />
          <button
            type="button"
            onClick={() => setShowNew((v) => !v)}
            className="absolute right-2.5 top-2.5 text-stone-400 hover:text-stone-700"
            tabIndex={-1}
          >
            {showNew ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
          </button>
        </div>
      </div>

      <div>
        <label className="block text-xs font-medium text-stone-700 mb-1.5">
          ยืนยันรหัสผ่านใหม่ *
        </label>
        <div className="relative">
          <input
            type={showConfirm ? "text" : "password"}
            required
            minLength={8}
            autoComplete="new-password"
            value={confirmPassword}
            onChange={(e) => setConfirmPassword(e.target.value)}
            placeholder="กรอกรหัสผ่านใหม่อีกครั้ง"
            className="w-full rounded-lg border border-stone-300 pl-3.5 pr-10 py-2 text-sm focus:outline-none focus:border-ovec-maroon focus:ring-2 focus:ring-ovec-maroon/15"
          />
          <button
            type="button"
            onClick={() => setShowConfirm((v) => !v)}
            className="absolute right-2.5 top-2.5 text-stone-400 hover:text-stone-700"
            tabIndex={-1}
          >
            {showConfirm ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
          </button>
        </div>
      </div>

      {/* Live Password Policy Checklist */}
      <div className="rounded-xl bg-ovec-paper border border-stone-200 p-3 space-y-1.5 text-[11px]">
        {[
          { ok: hasMinLen, text: "ความยาวอย่างน้อย 8 ตัวอักษร" },
          { ok: hasLetterAndDigit, text: "ประกอบด้วยตัวอักษรและตัวเลขอย่างน้อยอย่างละ 1 ตัว" },
          { ok: Boolean(newPassword) && differsFromCurrent, text: "ไม่ซ้ำกับรหัสผ่านเดิม" },
          { ok: matchesConfirm, text: "ยืนยันรหัสผ่านใหม่ตรงกัน" },
        ].map((rule, idx) => (
          <div
            key={idx}
            className={`flex items-center gap-1.5 ${
              rule.ok ? "text-emerald-700 font-medium" : "text-stone-500"
            }`}
          >
            <CheckCircle2
              className={`w-3.5 h-3.5 shrink-0 ${
                rule.ok ? "text-emerald-600" : "text-stone-300"
              }`}
              strokeWidth={2}
            />
            <span>{rule.text}</span>
          </div>
        ))}
      </div>

      <div className="flex flex-col sm:flex-row items-center gap-2 pt-1">
        <button
          type="submit"
          disabled={!canSubmit}
          className="w-full rounded-lg bg-ovec-maroon hover:bg-ovec-dark disabled:bg-stone-300 text-white py-2.5 px-4 text-sm font-semibold transition-colors"
        >
          {submitting
            ? "กำลังเข้ารหัสและบันทึก..."
            : forced
            ? "บันทึกรหัสผ่านใหม่และเข้าสู่ระบบ"
            : "ยืนยันเปลี่ยนรหัสผ่าน"}
        </button>

        {forced && onLogout && (
          <button
            type="button"
            onClick={onLogout}
            className="w-full sm:w-auto shrink-0 rounded-lg border border-stone-200 bg-white hover:bg-stone-50 px-4 py-2.5 text-xs font-medium text-stone-700 transition-colors"
          >
            ออกจากระบบ
          </button>
        )}

        {!forced && onCancel && (
          <button
            type="button"
            onClick={onCancel}
            className="w-full sm:w-auto shrink-0 rounded-lg border border-stone-200 bg-white hover:bg-stone-50 px-4 py-2.5 text-xs font-medium text-stone-700 transition-colors"
          >
            ยกเลิก
          </button>
        )}
      </div>

      <div className="flex items-center justify-center gap-1.5 text-[11px] text-stone-500 pt-0.5">
        <ShieldCheck className="w-3.5 h-3.5 text-emerald-700 shrink-0" strokeWidth={1.75} />
        <span>เข้ารหัส RSA-OAEP ก่อนส่ง และจัดเก็บแบบ bcrypt Hash ($2b$12) ทันที</span>
      </div>
    </form>
  );
}

export default function AdminConsole({
  groups,
  categories,
  onTaxonomyChanged,
}) {
  const [token, setToken] = useState(() => localStorage.getItem("ovec_guru_token") || "");
  const [session, setSession] = useState(null);
  const [primarySuperName, setPrimarySuperName] = useState("");
  const [subTab, setSubTab] = useState("documents");
  const [draftTrainingLog, setDraftTrainingLog] = useState(null);
  const [showChangePwModal, setShowChangePwModal] = useState(false);
  const [pwSuccessToast, setPwSuccessToast] = useState("");

  // Login form
  const [email, setEmail] = useState("admin@ovec.go.th");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  const refreshSession = useCallback(async () => {
    if (!token) return;
    try {
      const meData = await fetchMeApi(token);
      setSession(meData);
      if (meData.user?.is_primary_super) {
        setPrimarySuperName(meData.user.full_name);
      } else if (meData.user?.role === "super_admin" && !meData.user?.must_change_password) {
        const usersRes = await fetchUsersApi(token, { role: "super_admin" }).catch(() => null);
        const primary = usersRes?.items?.find((u) => u.is_primary_super);
        if (primary) setPrimarySuperName(primary.full_name);
      }
    } catch {
      localStorage.removeItem("ovec_guru_token");
      setToken("");
      setSession(null);
    }
  }, [token]);

  useEffect(() => {
    refreshSession();
  }, [refreshSession]);

  const currentUser = session?.user || null;

  const visibleTabs = useMemo(() => {
    if (!currentUser) return [];
    return SUB_TABS.filter((tab) => {
      if (tab.superOnly) return currentUser.role === "super_admin";
      return userHasPermission(currentUser, tab.permission);
    });
  }, [currentUser]);

  useEffect(() => {
    if (visibleTabs.length === 0) return;
    if (!visibleTabs.some((t) => t.id === subTab)) {
      setSubTab(visibleTabs[0].id);
    }
  }, [visibleTabs, subTab]);

  const allowedGroupIds = useMemo(() => {
    if (!currentUser || currentUser.role === "super_admin") return [];
    return Array.isArray(currentUser.allowed_group_ids) ? currentUser.allowed_group_ids : [];
  }, [currentUser]);

  const isGroupScoped = allowedGroupIds.length > 0;

  const visibleGroups = useMemo(() => {
    if (!isGroupScoped) return groups;
    const allowedSet = new Set(allowedGroupIds);
    return groups.filter((g) => allowedSet.has(g.id));
  }, [groups, isGroupScoped, allowedGroupIds]);

  const visibleCategories = useMemo(() => {
    if (!isGroupScoped) return categories;
    const allowedSet = new Set(allowedGroupIds);
    return categories.filter((c) => allowedSet.has(c.group_id));
  }, [categories, isGroupScoped, allowedGroupIds]);

  const handleLogin = async (e) => {
    e.preventDefault();
    setError("");
    setLoading(true);
    try {
      const data = await loginApi(email, password);
      localStorage.setItem("ovec_guru_token", data.access_token);
      setToken(data.access_token);
      setSession({ user: data.user, governance_policy: data.governance_policy });
      if (data.user?.is_primary_super) {
        setPrimarySuperName(data.user.full_name);
      }
      setPassword("");
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  const handleLogout = () => {
    localStorage.removeItem("ovec_guru_token");
    setToken("");
    setSession(null);
    setPrimarySuperName("");
    setShowChangePwModal(false);
    setPwSuccessToast("");
  };

  const handlePasswordChanged = (res) => {
    if (res?.access_token) {
      localStorage.setItem("ovec_guru_token", res.access_token);
      setToken(res.access_token);
    }
    if (res?.user && res?.governance_policy) {
      setSession({ user: res.user, governance_policy: res.governance_policy });
    }
    setShowChangePwModal(false);
    setPwSuccessToast(res?.message || "เปลี่ยนรหัสผ่านใหม่และเข้ารหัสแบบ bcrypt Hash เรียบร้อยแล้ว");
    setTimeout(() => setPwSuccessToast(""), 6000);
  };

  const baseUrl = import.meta.env.BASE_URL || "/";

  if (!session) {
    return (
      <div className="max-w-md mx-auto px-4 py-10 sm:py-14 w-full">
        <div className="rounded-2xl bg-white border border-stone-200 border-t-[3px] border-t-ovec-maroon shadow-card overflow-hidden">
          <div className="px-6 pt-6 pb-4 border-b border-stone-100">
            <div className="flex items-center gap-3 mb-2">
              <div className="w-10 h-10 rounded-full bg-ovec-paper border border-stone-200 flex items-center justify-center shrink-0 overflow-hidden p-0.5">
                <img
                  src={`${baseUrl}assets/ovec-logo.png`}
                  alt="ตราสัญลักษณ์ สอศ."
                  className="w-full h-full object-contain rounded-full"
                />
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-1.5 text-xs font-medium text-ovec-maroon">
                  <Lock className="w-3.5 h-3.5" strokeWidth={1.75} />
                  RAG Console Authentication
                </div>
                <h2 className="text-lg font-semibold text-stone-900">
                  เข้าสู่ระบบผู้ดูแล OVEC GUIDE
                </h2>
              </div>
            </div>
            <p className="text-xs text-stone-500 leading-relaxed">
              สำหรับเจ้าหน้าที่ สอศ. (Super Admin, Knowledge Admin และ OCR Reviewer)
            </p>
          </div>

          <form onSubmit={handleLogin} className="p-6 space-y-4">
            {error && (
              <div className="rounded-lg bg-rose-50 border border-rose-200 px-3.5 py-2.5 text-xs text-rose-800 flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0" strokeWidth={1.75} />
                <span>{error}</span>
              </div>
            )}

            <div>
              <label className="block text-xs font-medium text-stone-700 mb-1.5">
                อีเมลผู้ใช้งาน
              </label>
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="w-full rounded-lg border border-stone-300 px-3.5 py-2 text-sm focus:outline-none focus:border-ovec-maroon focus:ring-2 focus:ring-ovec-maroon/15"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-stone-700 mb-1.5">
                รหัสผ่าน
              </label>
              <input
                type="password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="กรอกรหัสผ่านเจ้าหน้าที่"
                className="w-full rounded-lg border border-stone-300 px-3.5 py-2 text-sm focus:outline-none focus:border-ovec-maroon focus:ring-2 focus:ring-ovec-maroon/15"
              />
            </div>

            <button
              type="submit"
              disabled={loading}
              className="w-full rounded-lg bg-ovec-maroon hover:bg-ovec-dark text-white py-2.5 text-sm font-semibold transition-colors disabled:opacity-60"
            >
              {loading ? "กำลังเข้ารหัสและตรวจสอบสิทธิ์..." : "เข้าสู่ระบบผู้ดูแล (RAG Console)"}
            </button>

            <div className="flex items-center justify-center gap-1.5 text-[11px] text-stone-400 pt-1">
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-700 shrink-0" strokeWidth={1.75} />
              <span>เข้ารหัสรหัสผ่านด้วย RSA-OAEP ก่อนส่ง และจัดเก็บแบบ bcrypt Hash ทุกบัญชี</span>
            </div>

            <div className="pt-2 border-t border-stone-100 text-center">
              <a
                href={apiUrl("/api/manuals/admin")}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 text-xs font-medium text-ovec-maroon hover:underline"
              >
                <BookOpen className="w-3.5 h-3.5" strokeWidth={1.75} />
                <span>เปิดอ่านคู่มือผู้ดูแลระบบ RAG Console (PDF)</span>
                <ExternalLink className="w-3 h-3 opacity-70" strokeWidth={1.75} />
              </a>
            </div>
          </form>
        </div>
      </div>
    );
  }

  const { user, governance_policy: policy } = session;
  const canAccessTraining = userHasPermission(user, "training");

  // Force password change gate before allowing access to any RAG Console tab
  if (user.must_change_password) {
    return (
      <div className="max-w-md mx-auto px-4 py-8 sm:py-12 w-full">
        <div className="rounded-2xl bg-white border border-stone-200 border-t-[3px] border-t-ovec-gold shadow-card overflow-hidden">
          <div className="px-6 pt-6 pb-4 border-b border-stone-100 bg-ovec-paper/70">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-ovec-maroon text-amber-300 flex items-center justify-center shrink-0">
                <KeyRound className="w-5 h-5" strokeWidth={1.75} />
              </div>
              <div className="min-w-0">
                <div className="text-xs font-semibold text-ovec-maroon">
                  บังคับเปลี่ยนรหัสผ่านครั้งแรก
                </div>
                <h2 className="text-base sm:text-lg font-semibold text-stone-900 truncate">
                  ตั้งรหัสผ่านใหม่สำหรับ {user.full_name}
                </h2>
              </div>
            </div>
          </div>

          <div className="p-6">
            <PasswordChangeForm
              token={token}
              user={user}
              forced
              onSuccess={handlePasswordChanged}
              onLogout={handleLogout}
            />
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="max-w-[1440px] w-full mx-auto px-3 sm:px-6 py-5 space-y-5">
      {pwSuccessToast && (
        <div className="rounded-xl bg-emerald-50 border border-emerald-200 px-4 py-2.5 text-xs sm:text-sm text-emerald-900 flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" strokeWidth={1.75} />
            {pwSuccessToast}
          </span>
          <button
            type="button"
            onClick={() => setPwSuccessToast("")}
            className="text-emerald-700 hover:text-emerald-950"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}
      {/* Authenticated Admin Header Bar + Scope Badge + Dynamic Authorized Sub-Tabs */}
      <div className="rounded-2xl bg-white border border-stone-200 shadow-card overflow-hidden">
        <div className="px-4 sm:px-5 py-3.5 bg-ovec-paper border-b border-stone-200 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-lg bg-ovec-maroon text-amber-300 flex items-center justify-center shrink-0">
              <ShieldCheck className="w-4 h-4" strokeWidth={1.75} />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-sm sm:text-base font-semibold text-stone-900 truncate">
                  {user.full_name}
                </span>
                {user.is_primary_super ? (
                  <span className="inline-flex items-center gap-1.5 rounded-md bg-amber-50 border border-amber-300/80 px-2 py-0.5 text-[11px] font-medium text-amber-900">
                    <Crown className="w-3 h-3 text-amber-700" strokeWidth={1.75} />
                    ผู้ดูแลระบบสูงสุดหลัก (Primary Super Admin)
                  </span>
                ) : primarySuperName ? (
                  <span className="inline-flex items-center gap-1.5 rounded-md bg-stone-100 border border-stone-200 px-2 py-0.5 text-[11px] font-medium text-stone-700">
                    <Crown className="w-3 h-3 text-amber-600" strokeWidth={1.75} />
                    Primary Super Admin: {primarySuperName}
                  </span>
                ) : null}
                {isGroupScoped ? (
                  <span className="inline-flex items-center gap-1 rounded-md bg-rose-50 border border-rose-200 px-2 py-0.5 text-[11px] font-medium text-ovec-maroon">
                    <FolderTree className="w-3 h-3 shrink-0" strokeWidth={1.75} />
                    ขอบเขตกลุ่มงาน: {visibleGroups.map((g) => g.name).join(", ") || `${allowedGroupIds.length} กลุ่ม`}
                  </span>
                ) : user.role !== "super_admin" ? (
                  <span className="inline-flex items-center gap-1 rounded-md bg-stone-100 border border-stone-200 px-2 py-0.5 text-[11px] font-medium text-stone-600">
                    ขอบเขต: ทุกกลุ่มงาน
                  </span>
                ) : null}
              </div>
              <div className="text-xs text-stone-500 truncate">
                {ROLE_LABELS[user.role] || user.role} · {user.email}
                {user.department ? ` · ${user.department}` : ""}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <a
              href={apiUrl("/api/manuals/admin")}
              target="_blank"
              rel="noopener noreferrer"
              title="เปิดอ่านคู่มือผู้ดูแลระบบ RAG Console (PDF)"
              className="inline-flex items-center gap-1.5 rounded-lg border border-stone-200 bg-white hover:bg-ovec-cream hover:border-ovec-maroon/40 hover:text-ovec-maroon px-3 py-1.5 text-xs font-medium text-stone-700 transition-colors"
            >
              <BookOpen className="w-3.5 h-3.5 text-ovec-maroon" strokeWidth={1.75} />
              คู่มือผู้ดูแล
            </a>
            <button
              type="button"
              onClick={() => setShowChangePwModal(true)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-stone-200 bg-white hover:bg-stone-50 px-3 py-1.5 text-xs font-medium text-stone-700 transition-colors"
            >
              <KeyRound className="w-3.5 h-3.5 text-ovec-maroon" strokeWidth={1.75} />
              เปลี่ยนรหัสผ่าน
            </button>
            <button
              type="button"
              onClick={handleLogout}
              className="inline-flex items-center gap-1.5 rounded-lg border border-stone-200 bg-white hover:bg-stone-50 px-3 py-1.5 text-xs font-medium text-stone-700 transition-colors"
            >
              <LogOut className="w-3.5 h-3.5 text-ovec-maroon" strokeWidth={1.75} />
              ออกจากระบบ
            </button>
          </div>
        </div>

        {/* Dynamic Sub-Tabs Navigation (fits all tabs on one screen without clipping) */}
        {visibleTabs.length > 0 && (
          <div className="px-3 sm:px-4 py-2 bg-white flex flex-wrap items-center gap-1">
            {visibleTabs.map((tab) => {
              const Icon = tab.icon;
              const active = subTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  title={tab.fullLabel || tab.label}
                  onClick={() => setSubTab(tab.id)}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs sm:text-[13px] font-medium whitespace-nowrap transition-colors ${
                    active
                      ? "bg-ovec-maroon text-white"
                      : "text-stone-600 hover:bg-ovec-cream hover:text-ovec-maroon"
                  }`}
                >
                  <Icon
                    className={`w-3.5 h-3.5 shrink-0 ${active ? "text-amber-300" : "text-stone-400"}`}
                    strokeWidth={1.75}
                  />
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Empty State when user has zero RAG Console permissions assigned */}
      {visibleTabs.length === 0 && (
        <div className="rounded-2xl bg-white border border-stone-200 border-t-[3px] border-t-ovec-gold p-8 text-center max-w-xl mx-auto shadow-card space-y-2.5">
          <div className="w-11 h-11 rounded-xl bg-amber-50 border border-amber-200 text-amber-800 flex items-center justify-center mx-auto">
            <Lock className="w-5 h-5" strokeWidth={1.75} />
          </div>
          <h3 className="text-base font-semibold text-stone-900">
            บัญชีนี้ยังไม่ได้รับสิทธิ์เข้าถึงเมนูใน RAG Console
          </h3>
          <p className="text-xs sm:text-sm text-stone-600 leading-relaxed">
            คุณยังสามารถใช้งานหน้าแชตบอทค้นหาข้อมูลได้ตามปกติ หากต้องการสิทธิ์จัดการเอกสาร ฝึกสอนน้อง OVEC หรือดูรายงาน กรุณาติดต่อผู้ดูแลระบบสูงสุด (Super Admin) เพื่อเปิดสิทธิ์เมนูที่เมนู &ldquo;จัดการผู้ใช้งาน &amp; กำหนดสิทธิ์&rdquo; ครับ
          </p>
        </div>
      )}

      {/* Active Sub-Tab Body */}
      {visibleTabs.some((t) => t.id === "documents") && subTab === "documents" && (
        <AdminDocumentsTab
          token={token}
          user={user}
          policy={policy}
          groups={visibleGroups}
          categories={visibleCategories}
          onTaxonomyChanged={onTaxonomyChanged}
        />
      )}

      {visibleTabs.some((t) => t.id === "training") && subTab === "training" && (
        <AdminTrainingTab
          token={token}
          user={user}
          groups={visibleGroups}
          categories={visibleCategories}
          draftFromLog={draftTrainingLog}
          onClearDraft={() => setDraftTrainingLog(null)}
        />
      )}

      {visibleTabs.some((t) => t.id === "query_logs") && subTab === "query_logs" && (
        <AdminQueryLogsTab
          token={token}
          user={user}
          onPromoteToTraining={
            canAccessTraining
              ? (logRow) => {
                  setDraftTrainingLog(logRow);
                  setSubTab("training");
                }
              : null
          }
        />
      )}

      {visibleTabs.some((t) => t.id === "taxonomy") && subTab === "taxonomy" && (
        <AdminTaxonomyTab
          token={token}
          user={user}
          policy={policy}
          groups={visibleGroups}
          categories={visibleCategories}
          onTaxonomyChanged={onTaxonomyChanged}
        />
      )}

      {visibleTabs.some((t) => t.id === "widgets") && subTab === "widgets" && (
        <AdminWidgetsTab
          token={token}
          user={user}
          groups={visibleGroups}
        />
      )}

      {visibleTabs.some((t) => t.id === "api_monitor") && subTab === "api_monitor" && (
        <AdminApiMonitorTab token={token} user={user} />
      )}

      {visibleTabs.some((t) => t.id === "users") && subTab === "users" && (
        <AdminUsersTab
          token={token}
          user={user}
          policy={policy}
          groups={groups}
          onSessionRefresh={refreshSession}
        />
      )}

      {visibleTabs.some((t) => t.id === "architecture") && subTab === "architecture" && (
        <AdminArchitectureTab token={token} user={user} />
      )}

      {/* Voluntary Change Password Modal */}
      {showChangePwModal && (
        <div className="fixed inset-0 z-50 bg-stone-900/45 flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-2xl bg-white border border-stone-200 border-t-[3px] border-t-ovec-maroon shadow-xl overflow-hidden">
            <div className="px-5 py-3.5 bg-ovec-paper border-b border-stone-200 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-sm font-semibold text-stone-900">
                <KeyRound className="w-4 h-4 text-ovec-maroon" strokeWidth={1.75} />
                เปลี่ยนรหัสผ่านส่วนตัว
              </div>
              <button
                type="button"
                onClick={() => setShowChangePwModal(false)}
                className="p-1 rounded-lg text-stone-500 hover:bg-stone-100 hover:text-stone-900"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5">
              <PasswordChangeForm
                token={token}
                user={user}
                forced={false}
                onSuccess={handlePasswordChanged}
                onCancel={() => setShowChangePwModal(false)}
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
