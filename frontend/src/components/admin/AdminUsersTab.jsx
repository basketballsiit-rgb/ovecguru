import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Crown,
  Eye,
  EyeOff,
  FolderTree,
  KeyRound,
  Pencil,
  RefreshCw,
  Save,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  Trash2,
  UserPlus,
  Users,
  X,
} from "lucide-react";
import {
  createUserApi,
  deleteUserApi,
  fetchPermissionCatalogApi,
  fetchUsersApi,
  transferPrimarySuperApi,
  updateGovernancePolicyApi,
  updateUserApi,
} from "../../lib/api";

const ROLE_OPTIONS = [
  { value: "super_admin", label: "ผู้ดูแลระบบสูงสุด (Super Admin)" },
  { value: "knowledge_admin", label: "ผู้ดูแลคลังความรู้ (Knowledge Admin)" },
  { value: "ocr_reviewer", label: "ผู้ตรวจสอบเอกสาร OCR (OCR Reviewer)" },
  { value: "college_staff", label: "เจ้าหน้าที่สถานศึกษา (College Staff)" },
];

const ROLE_SHORT_LABELS = {
  super_admin: "Super Admin",
  knowledge_admin: "Knowledge Admin",
  ocr_reviewer: "OCR Reviewer",
  college_staff: "College Staff",
};

const ROLE_BADGE_MAP = {
  super_admin: "bg-rose-100 text-ovec-dark border-rose-300",
  knowledge_admin: "bg-blue-50 text-blue-800 border-blue-200",
  ocr_reviewer: "bg-amber-50 text-amber-900 border-amber-200",
  college_staff: "bg-stone-100 text-stone-700 border-stone-200",
};

const FALLBACK_PERMISSION_CATALOG = [
  {
    key: "documents",
    label: "คลังเอกสาร & นำเข้าข้อมูล RAG",
    description: "อัปโหลด สกัดข้อความ OCR แก้ไข และนำเข้าเอกสารเข้าสู่คลังความรู้",
  },
  {
    key: "documents_archive",
    label: "ยกเลิก / แทนที่ / ลบเอกสาร",
    description: "จัดเก็บเอกสารเข้าคลังเก่า (Archive) แทนที่ประกาศเดิม หรือลบเอกสารถาวร",
  },
  {
    key: "training",
    label: "ฝึกสอนน้อง OVEC (Q&A)",
    description: "เพิ่ม แก้ไข และรับรองคำตอบมาตรฐาน (Verified Q&A / Golden Answers)",
  },
  {
    key: "query_logs",
    label: "ประวัติคำถาม & สถิติ",
    description: "ดูรายงานประวัติคำถาม–คำตอบ ผลประเมินผู้ใช้ และส่งออกไฟล์ CSV",
  },
  {
    key: "taxonomy",
    label: "กลุ่มประเภท & หมวดหมู่เอกสาร",
    description: "สร้าง แก้ไข และจัดการหมวดหมู่เอกสารในขอบเขตที่รับผิดชอบ",
  },
  {
    key: "widgets",
    label: "เชื่อมต่อระบบอื่น (Widget น้อง OVEC)",
    description: "สร้างและจัดการโค้ดฝัง Widget น้อง OVEC สำหรับเว็บไซต์/ระบบงานอื่น",
  },
  {
    key: "api_monitor",
    label: "สถานะ & โควตา Cloud AI API",
    description: "ตรวจสอบสถานะการเชื่อมต่อ ปริมาณการใช้งาน และแจ้งเตือนโควตา API",
  },
  {
    key: "architecture",
    label: "ดูสถาปัตยกรรมระบบ",
    description: "เข้าดูข้อมูลโครงสร้างระบบและค่าการเชื่อมต่อ (แก้ไข AI Key เฉพาะ Super Admin)",
  },
];

const FALLBACK_ROLE_DEFAULTS = {
  super_admin: FALLBACK_PERMISSION_CATALOG.map((p) => p.key),
  knowledge_admin: ["documents", "training", "query_logs", "api_monitor", "architecture"],
  ocr_reviewer: ["documents"],
  college_staff: [],
};

const SHORT_PERM_LABELS = {
  documents: "เอกสาร",
  documents_archive: "ลบ/Archive",
  training: "ฝึกสอน Q&A",
  query_logs: "ประวัติคำถาม",
  taxonomy: "หมวดหมู่",
  widgets: "Widget",
  api_monitor: "สถานะ API",
  architecture: "สถาปัตยกรรม",
};

function resolveRolePreset(roleValue, roleDefaults, policy) {
  const base = [...(roleDefaults[roleValue] || [])];
  if (roleValue === "knowledge_admin" && policy) {
    if (policy.allow_knowledge_admin_manage_categories && !base.includes("taxonomy")) {
      base.push("taxonomy");
    }
    if (policy.allow_knowledge_admin_archive_docs && !base.includes("documents_archive")) {
      base.push("documents_archive");
    }
  }
  return base;
}

function generateTempPassword(length = 10) {
  const upper = "ABCDEFGHJKLMNPQRSTUVWXYZ";
  const lower = "abcdefghijkmnpqrstuvwxyz";
  const digits = "23456789";
  const all = upper + lower + digits;
  const pick = (pool) => {
    if (typeof window !== "undefined" && window.crypto?.getRandomValues) {
      const arr = new Uint32Array(1);
      window.crypto.getRandomValues(arr);
      return pool[arr[0] % pool.length];
    }
    return pool[Math.floor(Math.random() * pool.length)];
  };
  const chars = [pick(upper), pick(lower), pick(digits), pick(digits)];
  while (chars.length < length) chars.push(pick(all));
  for (let i = chars.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return `Ovec${chars.slice(0, 6).join("")}`;
}

export default function AdminUsersTab({
  token,
  user,
  policy,
  groups = [],
  onSessionRefresh,
}) {
  const isSuperAdmin = user.role === "super_admin";
  const formRef = useRef(null);

  const [users, setUsers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [searchQ, setSearchQ] = useState("");
  const [filterRole, setFilterRole] = useState("");
  const [filterStatus, setFilterStatus] = useState("");

  // Permission catalog loaded from backend
  const [permissionCatalog, setPermissionCatalog] = useState(FALLBACK_PERMISSION_CATALOG);
  const [roleDefaults, setRoleDefaults] = useState(FALLBACK_ROLE_DEFAULTS);

  // Add/Edit user form state
  const [editingId, setEditingId] = useState(null);
  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [department, setDepartment] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [copiedTempPw, setCopiedTempPw] = useState(false);
  const [mustChangePassword, setMustChangePassword] = useState(true);
  const [role, setRole] = useState("knowledge_admin");
  const [status, setStatus] = useState("active");

  // Granular per-user permissions & group scope state
  const [useDefaultPermissions, setUseDefaultPermissions] = useState(true);
  const [selectedPermissions, setSelectedPermissions] = useState(() =>
    resolveRolePreset("knowledge_admin", FALLBACK_ROLE_DEFAULTS, policy)
  );
  const [scopeMode, setScopeMode] = useState("all"); // "all" | "selected"
  const [selectedGroupIds, setSelectedGroupIds] = useState([]);
  const [savingUser, setSavingUser] = useState(false);

  // Governance policy state
  const [polCategories, setPolCategories] = useState(
    Boolean(policy?.allow_knowledge_admin_manage_categories)
  );
  const [polArchive, setPolArchive] = useState(
    Boolean(policy?.allow_knowledge_admin_archive_docs)
  );
  const [polOcrApprove, setPolOcrApprove] = useState(
    Boolean(policy?.require_super_approve_for_ocr)
  );
  const [savingPolicy, setSavingPolicy] = useState(false);

  // Transfer Primary Super Admin state
  const [transferTargetId, setTransferTargetId] = useState("");
  const [transferring, setTransferring] = useState(false);

  const [notice, setNotice] = useState(null);

  useEffect(() => {
    if (policy) {
      setPolCategories(Boolean(policy.allow_knowledge_admin_manage_categories));
      setPolArchive(Boolean(policy.allow_knowledge_admin_archive_docs));
      setPolOcrApprove(Boolean(policy.require_super_approve_for_ocr));
    }
  }, [policy]);

  useEffect(() => {
    if (!isSuperAdmin) return;
    fetchPermissionCatalogApi(token)
      .then((res) => {
        if (Array.isArray(res?.permissions) && res.permissions.length > 0) {
          setPermissionCatalog(res.permissions);
        }
        if (res?.role_defaults && typeof res.role_defaults === "object") {
          setRoleDefaults(res.role_defaults);
        }
      })
      .catch(() => {});
  }, [token, isSuperAdmin]);

  const loadUsers = useCallback(async () => {
    if (!isSuperAdmin) {
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const data = await fetchUsersApi(token, {
        q: searchQ || undefined,
        role: filterRole || undefined,
        status: filterStatus || undefined,
      });
      setUsers(data.items || []);
    } catch (err) {
      setNotice({ type: "error", text: err.message });
    } finally {
      setLoading(false);
    }
  }, [token, isSuperAdmin, searchQ, filterRole, filterStatus]);

  useEffect(() => {
    loadUsers();
  }, [loadUsers]);

  const groupNameById = useMemo(() => {
    const map = {};
    for (const g of groups) {
      map[g.id] = g.name;
    }
    return map;
  }, [groups]);

  const primarySuperUser = useMemo(
    () => users.find((u) => u.is_primary_super),
    [users]
  );

  const transferCandidates = useMemo(
    () =>
      users.filter(
        (u) => u.role === "super_admin" && u.status === "active" && !u.is_primary_super
      ),
    [users]
  );

  const resetUserForm = () => {
    setEditingId(null);
    setFullName("");
    setEmail("");
    setDepartment("");
    setPassword("");
    setShowPassword(false);
    setCopiedTempPw(false);
    setMustChangePassword(true);
    setRole("knowledge_admin");
    setStatus("active");
    setUseDefaultPermissions(true);
    setSelectedPermissions(resolveRolePreset("knowledge_admin", roleDefaults, policy));
    setScopeMode("all");
    setSelectedGroupIds([]);
  };

  const handleRoleChange = (nextRole) => {
    setRole(nextRole);
    if (nextRole === "super_admin") {
      setUseDefaultPermissions(true);
      setSelectedPermissions(permissionCatalog.map((p) => p.key));
      setScopeMode("all");
      setSelectedGroupIds([]);
    } else if (useDefaultPermissions) {
      setSelectedPermissions(resolveRolePreset(nextRole, roleDefaults, policy));
    }
  };

  const handleTogglePermission = (permKey) => {
    setUseDefaultPermissions(false);
    setSelectedPermissions((prev) =>
      prev.includes(permKey) ? prev.filter((k) => k !== permKey) : [...prev, permKey]
    );
  };

  const handleToggleGroup = (groupId) => {
    setSelectedGroupIds((prev) =>
      prev.includes(groupId) ? prev.filter((id) => id !== groupId) : [...prev, groupId]
    );
  };

  const handleSaveUser = async (e) => {
    e.preventDefault();
    setNotice(null);

    if (role !== "super_admin" && scopeMode === "selected" && selectedGroupIds.length === 0) {
      setNotice({
        type: "error",
        text: "กรุณาเลือกอย่างน้อย 1 กลุ่มงานที่ดูแลได้ หรือเปลี่ยนขอบเขตเป็น 'ทุกกลุ่มงาน (ไม่จำกัด)'",
      });
      return;
    }

    setSavingUser(true);
    try {
      const groupScopePayload =
        role === "super_admin" || scopeMode === "all" ? [] : selectedGroupIds;

      if (editingId) {
        const payload = {
          full_name: fullName.trim(),
          email: email.trim(),
          department: department.trim(),
          role,
          status,
          must_change_password: mustChangePassword,
          use_default_permissions: role === "super_admin" ? true : useDefaultPermissions,
          permissions:
            role === "super_admin" || useDefaultPermissions ? null : selectedPermissions,
          allowed_group_ids: groupScopePayload,
        };
        if (password.trim()) payload.password = password.trim();
        await updateUserApi(token, editingId, payload);
        setNotice({
          type: "success",
          text: "บันทึกการแก้ไขบัญชีผู้ใช้งานและสิทธิ์การเข้าถึงเรียบร้อยแล้ว",
        });
      } else {
        await createUserApi(token, {
          full_name: fullName.trim(),
          email: email.trim(),
          department: department.trim(),
          password: password.trim(),
          role,
          status,
          must_change_password: mustChangePassword,
          permissions:
            role === "super_admin" || useDefaultPermissions ? null : selectedPermissions,
          allowed_group_ids: groupScopePayload,
        });
        setNotice({
          type: "success",
          text: mustChangePassword
            ? "เพิ่มบัญชีผู้ใช้งานเรียบร้อยแล้ว (ระบบจะบังคับให้เปลี่ยนรหัสผ่านเมื่อเข้าสู่ระบบครั้งแรก)"
            : "เพิ่มบัญชีผู้ใช้งานและกำหนดสิทธิ์เรียบร้อยแล้ว",
        });
      }
      resetUserForm();
      await Promise.all([loadUsers(), onSessionRefresh()]);
    } catch (err) {
      setNotice({ type: "error", text: err.message });
    } finally {
      setSavingUser(false);
    }
  };

  const handleEditUserClick = (u) => {
    setEditingId(u.id);
    setFullName(u.full_name);
    setEmail(u.email);
    setDepartment(u.department || "");
    setPassword("");
    setShowPassword(false);
    setCopiedTempPw(false);
    setMustChangePassword(Boolean(u.must_change_password));
    setRole(u.role);
    setStatus(u.status);

    if (u.role === "super_admin") {
      setUseDefaultPermissions(true);
      setSelectedPermissions(permissionCatalog.map((p) => p.key));
      setScopeMode("all");
      setSelectedGroupIds([]);
    } else {
      const isDefault = u.custom_permissions === null || u.custom_permissions === undefined;
      setUseDefaultPermissions(isDefault);
      setSelectedPermissions(
        isDefault
          ? resolveRolePreset(u.role, roleDefaults, policy)
          : [...(u.custom_permissions || [])]
      );
      const grpIds = Array.isArray(u.allowed_group_ids) ? u.allowed_group_ids : [];
      setScopeMode(grpIds.length > 0 ? "selected" : "all");
      setSelectedGroupIds(grpIds);
    }
    setNotice(null);
    formRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  const handleDeleteUser = async (target) => {
    if (!window.confirm(`ยืนยันการลบบัญชีผู้ใช้งาน "${target.full_name}" (${target.email}) ?`)) {
      return;
    }
    setNotice(null);
    try {
      await deleteUserApi(token, target.id);
      if (editingId === target.id) resetUserForm();
      await loadUsers();
      setNotice({ type: "success", text: `ลบผู้ใช้งาน "${target.full_name}" เรียบร้อยแล้ว` });
    } catch (err) {
      setNotice({ type: "error", text: err.message });
    }
  };

  const handleSavePolicy = async (e) => {
    e.preventDefault();
    setSavingPolicy(true);
    setNotice(null);
    try {
      await updateGovernancePolicyApi(token, {
        allow_knowledge_admin_manage_categories: polCategories,
        allow_knowledge_admin_archive_docs: polArchive,
        require_super_approve_for_ocr: polOcrApprove,
      });
      await Promise.all([onSessionRefresh(), loadUsers()]);
      setNotice({
        type: "success",
        text: "บันทึกนโยบาย Super Admin Governance ลงฐานข้อมูลและบังคับใช้ทันทีแล้ว",
      });
    } catch (err) {
      setNotice({ type: "error", text: err.message });
    } finally {
      setSavingPolicy(false);
    }
  };

  const handleTransferPrimary = async (e) => {
    e.preventDefault();
    if (!transferTargetId) return;
    const target = transferCandidates.find((u) => String(u.id) === String(transferTargetId));
    if (
      !window.confirm(
        `ยืนยันการโอนย้ายตำแหน่ง Primary Super Admin ให้กับ "${target?.full_name}" (${target?.email}) ?`
      )
    ) {
      return;
    }
    setTransferring(true);
    setNotice(null);
    try {
      await transferPrimarySuperApi(token, Number(transferTargetId));
      setTransferTargetId("");
      await Promise.all([loadUsers(), onSessionRefresh()]);
      setNotice({
        type: "success",
        text: `โอนย้ายตำแหน่ง Primary Super Admin ให้ "${target?.full_name}" เรียบร้อยแล้ว`,
      });
    } catch (err) {
      setNotice({ type: "error", text: err.message });
    } finally {
      setTransferring(false);
    }
  };

  if (!isSuperAdmin) {
    return (
      <div className="rounded-2xl bg-amber-50 border border-amber-300 p-6 text-sm text-amber-950 flex items-start gap-3">
        <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
        <div>
          <div className="font-bold">จำกัดสิทธิ์เฉพาะผู้ดูแลระบบสูงสุด (Super Admin)</div>
          <p className="text-xs sm:text-sm mt-1">
            เฉพาะบัญชีระดับ Super Admin เท่านั้นที่สามารถจัดการรายชื่อผู้ใช้งาน กำหนดสิทธิ์รายเมนู โอนย้าย Primary Super Admin และตั้งค่านโยบาย Governance ได้
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {notice && (
        <div
          className={`rounded-2xl px-4 py-3 text-xs sm:text-sm flex items-center gap-2 border ${
            notice.type === "error"
              ? "bg-rose-50 border-rose-200 text-rose-900"
              : "bg-emerald-50 border-emerald-200 text-emerald-900"
          }`}
        >
          {notice.type === "error" ? (
            <AlertTriangle className="w-4 h-4 shrink-0" />
          ) : (
            <CheckCircle2 className="w-4 h-4 shrink-0" />
          )}
          <span>{notice.text}</span>
        </div>
      )}

      {/* Add/Edit User Form (with Per-User Permission Matrix + Department Group Scope) + Users Table */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
        {/* Left: User & Granular Permissions Form */}
        <form
          ref={formRef}
          onSubmit={handleSaveUser}
          className="xl:col-span-5 rounded-2xl bg-white border border-stone-200 border-t-[3px] border-t-ovec-maroon p-5 shadow-card space-y-3.5"
        >
          <div className="flex items-center justify-between">
            <h3 className="text-base font-bold text-stone-900 flex items-center gap-2">
              <UserPlus className="w-5 h-5 text-ovec-maroon" strokeWidth={1.75} />
              {editingId ? "แก้ไขผู้ใช้งาน & กำหนดสิทธิ์" : "เพิ่มผู้ใช้งาน & กำหนดสิทธิ์"}
            </h3>
            {editingId && (
              <button
                type="button"
                onClick={resetUserForm}
                className="text-xs text-stone-500 hover:text-stone-800 inline-flex items-center gap-0.5"
              >
                <X className="w-3.5 h-3.5" /> ยกเลิก
              </button>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-stone-700 mb-1">
                ชื่อ-นามสกุล *
              </label>
              <input
                type="text"
                required
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                placeholder="เช่น นายสมชาย รักอาชีวะ"
                className="w-full rounded-xl border border-stone-300 px-3 py-2 text-sm focus:border-ovec-maroon focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-stone-700 mb-1">
                อีเมลเข้าสู่ระบบ *
              </label>
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="name@ovec.go.th"
                className="w-full rounded-xl border border-stone-300 px-3 py-2 text-sm focus:border-ovec-maroon focus:outline-none"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-stone-700 mb-1">
                หน่วยงาน / กลุ่มงาน
              </label>
              <input
                type="text"
                value={department}
                onChange={(e) => setDepartment(e.target.value)}
                placeholder="เช่น กลุ่มงานวิชาการ / กลุ่มบริหาร"
                className="w-full rounded-xl border border-stone-300 px-3 py-2 text-sm focus:border-ovec-maroon focus:outline-none"
              />
            </div>

            <div>
              <div className="flex items-center justify-between gap-1 mb-1">
                <label className="block text-xs font-semibold text-stone-700">
                  {editingId ? "ตั้งรหัสผ่านใหม่ (เว้นว่างหากไม่เปลี่ยน)" : "รหัสผ่านเริ่มต้น *"}
                </label>
                <button
                  type="button"
                  onClick={() => {
                    const tempPw = generateTempPassword();
                    setPassword(tempPw);
                    setShowPassword(true);
                    setMustChangePassword(true);
                  }}
                  className="inline-flex items-center gap-1 text-[11px] font-medium text-ovec-maroon hover:underline"
                >
                  <RefreshCw className="w-3 h-3" />
                  สุ่มรหัสชั่วคราว
                </button>
              </div>
              <div className="relative">
                <input
                  type={showPassword ? "text" : "password"}
                  required={!editingId}
                  minLength={6}
                  value={password}
                  onChange={(e) => {
                    const val = e.target.value;
                    setPassword(val);
                    if (editingId && val.trim()) {
                      setMustChangePassword(true);
                    }
                  }}
                  placeholder={editingId ? "กรอกเฉพาะเมื่อต้องการรีเซ็ตรหัส" : "อย่างน้อย 6 ตัวอักษร"}
                  className="w-full rounded-xl border border-stone-300 pl-3 pr-16 py-2 text-sm focus:border-ovec-maroon focus:outline-none"
                />
                <div className="absolute right-2 top-2 flex items-center gap-1">
                  {password && (
                    <button
                      type="button"
                      onClick={async () => {
                        try {
                          await navigator.clipboard.writeText(password);
                          setCopiedTempPw(true);
                          setTimeout(() => setCopiedTempPw(false), 1800);
                        } catch {
                          // ignore
                        }
                      }}
                      title="คัดลอกรหัสผ่านเริ่มต้น"
                      className="p-1 text-stone-400 hover:text-ovec-maroon"
                    >
                      {copiedTempPw ? (
                        <Check className="w-3.5 h-3.5 text-emerald-600" />
                      ) : (
                        <Copy className="w-3.5 h-3.5" />
                      )}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setShowPassword((v) => !v)}
                    title={showPassword ? "ซ่อนรหัสผ่าน" : "แสดงรหัสผ่าน"}
                    className="p-1 text-stone-400 hover:text-stone-700"
                  >
                    {showPassword ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                  </button>
                </div>
              </div>
            </div>
          </div>

          <div className="space-y-1.5 -mt-1">
            <label className="flex items-start gap-2 rounded-lg bg-amber-50/70 border border-amber-200/80 px-2.5 py-2 text-xs text-amber-950 cursor-pointer">
              <input
                type="checkbox"
                checked={mustChangePassword}
                onChange={(e) => setMustChangePassword(e.target.checked)}
                className="mt-0.5 rounded border-amber-300 text-ovec-maroon focus:ring-ovec-maroon"
              />
              <span className="leading-snug">
                <strong>บังคับเปลี่ยนรหัสผ่านเมื่อเข้าสู่ระบบครั้งแรก</strong> (แนะนำสำหรับบัญชีที่ตั้งรหัสเริ่มต้นให้)
              </span>
            </label>
            <p className="text-[11px] text-stone-500 flex items-center gap-1">
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-700 shrink-0" strokeWidth={1.75} />
              <span>เข้ารหัส RSA-OAEP ก่อนส่ง และจัดเก็บเป็น bcrypt Hash ($2b$12) ทุกบัญชี</span>
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-stone-700 mb-1">
                บทบาทตั้งต้น (Role)
              </label>
              <select
                value={role}
                onChange={(e) => handleRoleChange(e.target.value)}
                className="w-full rounded-xl border border-stone-300 bg-white px-2.5 py-2 text-xs focus:border-ovec-maroon focus:outline-none"
              >
                {ROLE_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-semibold text-stone-700 mb-1">สถานะบัญชี</label>
              <select
                value={status}
                onChange={(e) => setStatus(e.target.value)}
                className="w-full rounded-xl border border-stone-300 bg-white px-2.5 py-2 text-xs focus:border-ovec-maroon focus:outline-none"
              >
                <option value="active">เปิดใช้งาน (Active)</option>
                <option value="suspended">ระงับสิทธิ์ (Suspended)</option>
              </select>
            </div>
          </div>

          {/* Granular Menu Permissions Matrix */}
          {role === "super_admin" ? (
            <div className="rounded-xl bg-amber-50/80 border border-amber-200 p-3 text-xs text-amber-950 flex items-start gap-2">
              <Crown className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" strokeWidth={1.75} />
              <span className="leading-relaxed">
                <strong>ผู้ดูแลระบบสูงสุด (Super Admin)</strong> ได้รับสิทธิ์เข้าถึงครบทุกเมนูใน RAG Console และดูแลได้ทุกกลุ่มงานโดยอัตโนมัติ
              </span>
            </div>
          ) : (
            <div className="space-y-3 pt-1">
              {/* Section 1: Menu Permissions */}
              <div className="rounded-xl border border-stone-200 bg-ovec-paper/70 p-3.5 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-xs font-bold text-stone-900 flex items-center gap-1.5">
                    <SlidersHorizontal className="w-3.5 h-3.5 text-ovec-maroon" strokeWidth={1.75} />
                    สิทธิ์เข้าถึงเมนูใน RAG Console
                  </div>

                  <div className="inline-flex rounded-lg border border-stone-200 bg-white p-0.5 text-[11px]">
                    <button
                      type="button"
                      onClick={() => {
                        setUseDefaultPermissions(true);
                        setSelectedPermissions(resolveRolePreset(role, roleDefaults, policy));
                      }}
                      className={`px-2 py-0.5 rounded-md font-medium transition-colors ${
                        useDefaultPermissions
                          ? "bg-ovec-maroon text-white"
                          : "text-stone-600 hover:text-ovec-maroon"
                      }`}
                    >
                      ค่าเริ่มต้นตามบทบาท
                    </button>
                    <button
                      type="button"
                      onClick={() => setUseDefaultPermissions(false)}
                      className={`px-2 py-0.5 rounded-md font-medium transition-colors ${
                        !useDefaultPermissions
                          ? "bg-ovec-maroon text-white"
                          : "text-stone-600 hover:text-ovec-maroon"
                      }`}
                    >
                      กำหนดรายเมนูเอง
                    </button>
                  </div>
                </div>

                <div className="flex items-center justify-between text-[11px] text-stone-500">
                  <span>
                    {useDefaultPermissions
                      ? "ติ๊กเปลี่ยนรายการใดก็ได้เพื่อปรับเป็นสิทธิ์เฉพาะบุคคล"
                      : `เลือกแล้ว ${selectedPermissions.length} / ${permissionCatalog.length} เมนู (แท็บที่ไม่ได้เลือกจะถูกซ่อนอัตโนมัติ)`}
                  </span>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => {
                        setUseDefaultPermissions(false);
                        setSelectedPermissions(permissionCatalog.map((p) => p.key));
                      }}
                      className="text-ovec-maroon hover:underline font-medium"
                    >
                      เลือกทั้งหมด
                    </button>
                    <span className="text-stone-300">|</span>
                    <button
                      type="button"
                      onClick={() => {
                        setUseDefaultPermissions(false);
                        setSelectedPermissions([]);
                      }}
                      className="text-stone-500 hover:text-stone-800 hover:underline"
                    >
                      ล้าง
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-1.5 max-h-64 overflow-y-auto pr-0.5">
                  {permissionCatalog.map((perm) => {
                    const checked = selectedPermissions.includes(perm.key);
                    return (
                      <label
                        key={perm.key}
                        className={`flex items-start gap-2.5 rounded-lg border px-2.5 py-2 cursor-pointer transition-colors ${
                          checked
                            ? "bg-white border-ovec-maroon/40"
                            : "bg-white/60 border-stone-200 hover:border-stone-300"
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => handleTogglePermission(perm.key)}
                          className="mt-0.5 rounded border-stone-300 text-ovec-maroon focus:ring-ovec-maroon"
                        />
                        <div className="min-w-0">
                          <div className="text-xs font-semibold text-stone-900 leading-tight">
                            {perm.label}
                          </div>
                          <div className="text-[11px] text-stone-500 leading-snug mt-0.5">
                            {perm.description}
                          </div>
                        </div>
                      </label>
                    );
                  })}
                </div>
              </div>

              {/* Section 2: Department / Document Group Scope */}
              <div className="rounded-xl border border-stone-200 bg-ovec-paper/70 p-3.5 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-xs font-bold text-stone-900 flex items-center gap-1.5">
                    <FolderTree className="w-3.5 h-3.5 text-ovec-maroon" strokeWidth={1.75} />
                    ขอบเขตกลุ่มงาน / หมวดเอกสารที่ดูแลได้
                  </div>

                  <div className="inline-flex rounded-lg border border-stone-200 bg-white p-0.5 text-[11px]">
                    <button
                      type="button"
                      onClick={() => {
                        setScopeMode("all");
                        setSelectedGroupIds([]);
                      }}
                      className={`px-2 py-0.5 rounded-md font-medium transition-colors ${
                        scopeMode === "all"
                          ? "bg-ovec-maroon text-white"
                          : "text-stone-600 hover:text-ovec-maroon"
                      }`}
                    >
                      ทุกกลุ่มงาน
                    </button>
                    <button
                      type="button"
                      onClick={() => setScopeMode("selected")}
                      className={`px-2 py-0.5 rounded-md font-medium transition-colors ${
                        scopeMode === "selected"
                          ? "bg-ovec-maroon text-white"
                          : "text-stone-600 hover:text-ovec-maroon"
                      }`}
                    >
                      เฉพาะกลุ่มที่เลือก
                    </button>
                  </div>
                </div>

                {scopeMode === "all" ? (
                  <p className="text-[11px] text-stone-500">
                    จัดการเอกสาร คำตอบรับรอง (Q&amp;A) หมวดหมู่ และ Widget ได้ทุกกลุ่มประเภทเอกสาร
                  </p>
                ) : groups.length === 0 ? (
                  <p className="text-[11px] text-amber-800">
                    ยังไม่มีกลุ่มประเภทเอกสารในระบบ กรุณาสร้างกลุ่มที่แท็บ &ldquo;กลุ่มประเภท &amp; หมวดหมู่เอกสาร&rdquo; ก่อน
                  </p>
                ) : (
                  <div className="space-y-2">
                    <p className="text-[11px] text-stone-500">
                      เลือกกลุ่มงานที่ผู้ใช้นี้รับผิดชอบ (ระบบจะจำกัดสิทธิ์ทั้งหน้าจอและ API ให้จัดการได้เฉพาะกลุ่มที่เลือกเท่านั้น)
                    </p>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 max-h-40 overflow-y-auto pr-0.5">
                      {groups.map((grp) => {
                        const checked = selectedGroupIds.includes(grp.id);
                        return (
                          <label
                            key={grp.id}
                            className={`flex items-center gap-2 rounded-lg border px-2.5 py-1.5 text-xs cursor-pointer transition-colors ${
                              checked
                                ? "bg-rose-50/70 border-ovec-maroon/50 text-ovec-dark font-medium"
                                : "bg-white border-stone-200 text-stone-700 hover:border-stone-300"
                            }`}
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => handleToggleGroup(grp.id)}
                              className="rounded border-stone-300 text-ovec-maroon focus:ring-ovec-maroon"
                            />
                            <span className="truncate" title={grp.name}>
                              {grp.name}
                            </span>
                          </label>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}

          <button
            type="submit"
            disabled={savingUser}
            className="w-full rounded-xl bg-ovec-maroon hover:bg-ovec-dark text-white py-2.5 text-sm font-semibold shadow-sm transition disabled:opacity-60"
          >
            {savingUser
              ? "กำลังบันทึก..."
              : editingId
              ? "บันทึกการแก้ไขบัญชี & สิทธิ์"
              : "สร้างบัญชีผู้ใช้งาน"}
          </button>
        </form>

        {/* Right: Users Directory Table */}
        <div className="xl:col-span-7 rounded-2xl bg-white border border-stone-200 p-5 shadow-card space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-base font-bold text-stone-900 flex items-center gap-2">
              <Users className="w-5 h-5 text-ovec-maroon" strokeWidth={1.75} />
              รายชื่อผู้ใช้งานทั้งหมด ({users.length} บัญชี)
            </h3>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
            <div className="sm:col-span-5 relative">
              <Search className="w-3.5 h-3.5 text-stone-400 absolute left-3 top-2.5" />
              <input
                type="text"
                value={searchQ}
                onChange={(e) => setSearchQ(e.target.value)}
                placeholder="ค้นหาชื่อ อีเมล หรือหน่วยงาน..."
                className="w-full rounded-xl border border-stone-300 pl-8 pr-3 py-1.5 text-xs focus:border-ovec-maroon focus:outline-none"
              />
            </div>

            <select
              value={filterRole}
              onChange={(e) => setFilterRole(e.target.value)}
              className="sm:col-span-4 rounded-xl border border-stone-300 bg-white px-2.5 py-1.5 text-xs focus:border-ovec-maroon focus:outline-none"
            >
              <option value="">ทุกบทบาท</option>
              {ROLE_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>

            <select
              value={filterStatus}
              onChange={(e) => setFilterStatus(e.target.value)}
              className="sm:col-span-3 rounded-xl border border-stone-300 bg-white px-2.5 py-1.5 text-xs focus:border-ovec-maroon focus:outline-none"
            >
              <option value="">ทุกสถานะ</option>
              <option value="active">Active</option>
              <option value="suspended">Suspended</option>
            </select>
          </div>

          {loading ? (
            <div className="py-8 text-center text-xs text-stone-500">
              กำลังโหลดรายชื่อผู้ใช้งาน...
            </div>
          ) : users.length === 0 ? (
            <div className="py-8 text-center text-xs text-stone-500 bg-stone-50 rounded-xl border border-dashed border-stone-200">
              ไม่พบบัญชีผู้ใช้งานตามเงื่อนไขที่ค้นหา
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs sm:text-sm">
                <thead>
                  <tr className="border-b border-stone-200 text-xs font-medium text-stone-500">
                    <th className="py-2.5 pr-3">ผู้ใช้งาน</th>
                    <th className="py-2.5 px-2">บทบาท &amp; สิทธิ์เมนู</th>
                    <th className="py-2.5 px-2">ขอบเขตกลุ่มงาน</th>
                    <th className="py-2.5 px-2">สถานะ</th>
                    <th className="py-2.5 pl-2 text-right">จัดการ</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-stone-100 align-top">
                  {users.map((u) => {
                    const effectivePerms = Array.isArray(u.permissions) ? u.permissions : [];
                    const isCustom = u.role !== "super_admin" && u.custom_permissions !== null;
                    const grpIds = Array.isArray(u.allowed_group_ids) ? u.allowed_group_ids : [];

                    return (
                      <tr key={u.id} className="hover:bg-ovec-paper transition-colors">
                        <td className="py-3 pr-3">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="font-semibold text-stone-900">{u.full_name}</span>
                            {u.is_primary_super && (
                              <span className="inline-flex items-center gap-0.5 rounded bg-amber-50 border border-amber-300/80 px-1.5 py-0 text-[10px] font-medium text-amber-900">
                                <Crown className="w-2.5 h-2.5 text-amber-700" strokeWidth={1.75} />
                                Primary
                              </span>
                            )}
                          </div>
                          <div className="text-xs text-stone-500">{u.email}</div>
                          {u.department && (
                            <div className="text-[11px] text-stone-400">{u.department}</div>
                          )}
                        </td>

                        <td className="py-3 px-2 space-y-1.5">
                          <div className="flex flex-wrap items-center gap-1">
                            <span
                              className={`inline-flex rounded-md border px-2 py-0.5 text-[11px] font-medium ${
                                ROLE_BADGE_MAP[u.role] || "bg-stone-100 text-stone-700"
                              }`}
                            >
                              {ROLE_SHORT_LABELS[u.role] || u.role}
                            </span>
                            {isCustom && (
                              <span className="inline-flex rounded bg-ovec-cream border border-ovec-gold/60 px-1.5 py-0.5 text-[10px] font-medium text-amber-950">
                                กำหนดเอง
                              </span>
                            )}
                          </div>

                          {u.role === "super_admin" ? (
                            <div className="text-[11px] text-stone-500">
                              ครบทุกเมนู ({permissionCatalog.length}/{permissionCatalog.length})
                            </div>
                          ) : effectivePerms.length === 0 ? (
                            <div className="text-[11px] text-stone-400">
                              ไม่มีสิทธิ์เข้าเมนู Console
                            </div>
                          ) : (
                            <div className="flex flex-wrap gap-1 max-w-[210px]">
                              {effectivePerms.slice(0, 3).map((key) => (
                                <span
                                  key={key}
                                  className="inline-flex rounded bg-stone-100 border border-stone-200 px-1.5 py-0.2 text-[10px] text-stone-700"
                                >
                                  {SHORT_PERM_LABELS[key] || key}
                                </span>
                              ))}
                              {effectivePerms.length > 3 && (
                                <span
                                  title={effectivePerms
                                    .map((k) => SHORT_PERM_LABELS[k] || k)
                                    .join(", ")}
                                  className="inline-flex rounded bg-stone-100 border border-stone-200 px-1.5 py-0.2 text-[10px] font-medium text-ovec-maroon"
                                >
                                  +{effectivePerms.length - 3} เมนู
                                </span>
                              )}
                            </div>
                          )}
                        </td>

                        <td className="py-3 px-2">
                          {u.role === "super_admin" || grpIds.length === 0 ? (
                            <span className="inline-flex items-center rounded-md bg-stone-100 border border-stone-200 px-2 py-0.5 text-[11px] text-stone-600">
                              ทุกกลุ่มงาน
                            </span>
                          ) : (
                            <div className="flex flex-wrap gap-1 max-w-[160px]">
                              {grpIds.map((gid) => (
                                <span
                                  key={gid}
                                  className="inline-flex items-center gap-1 rounded-md bg-rose-50 border border-rose-200 px-1.5 py-0.5 text-[10px] font-medium text-ovec-maroon"
                                >
                                  <FolderTree className="w-2.5 h-2.5 shrink-0" />
                                  <span className="truncate max-w-[115px]">
                                    {groupNameById[gid] || `กลุ่ม #${gid}`}
                                  </span>
                                </span>
                              ))}
                            </div>
                          )}
                        </td>

                        <td className="py-3 px-2 space-y-1 whitespace-nowrap">
                          <div>
                            <span
                              className={`inline-flex items-center gap-1.5 text-xs font-medium ${
                                u.status === "active" ? "text-emerald-700" : "text-rose-700"
                              }`}
                            >
                              <span
                                className={`w-1.5 h-1.5 rounded-full ${
                                  u.status === "active" ? "bg-emerald-600" : "bg-rose-600"
                                }`}
                              />
                              {u.status === "active" ? "Active" : "Suspended"}
                            </span>
                          </div>
                          {u.password_hashed !== false && (
                            <div>
                              <span className="inline-flex items-center gap-1 rounded bg-emerald-50 border border-emerald-200 px-1.5 py-0.5 text-[10px] font-medium text-emerald-800">
                                <ShieldCheck className="w-2.5 h-2.5 shrink-0" />
                                bcrypt Hash
                              </span>
                            </div>
                          )}
                          {u.must_change_password && (
                            <div>
                              <span className="inline-flex items-center gap-1 rounded bg-amber-50 border border-amber-200 px-1.5 py-0.5 text-[10px] font-medium text-amber-900">
                                <KeyRound className="w-2.5 h-2.5 shrink-0" />
                                รอเปลี่ยนรหัสครั้งแรก
                              </span>
                            </div>
                          )}
                        </td>

                        <td className="py-3 pl-2 text-right whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => handleEditUserClick(u)}
                            className="p-1.5 rounded-lg text-stone-500 hover:bg-stone-100 hover:text-ovec-maroon transition-colors mr-1"
                            title="แก้ไขผู้ใช้งานและสิทธิ์"
                          >
                            <Pencil className="w-3.5 h-3.5" strokeWidth={1.75} />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeleteUser(u)}
                            className="p-1.5 rounded-lg text-stone-500 hover:bg-rose-50 hover:text-rose-700 transition-colors"
                            title="ลบผู้ใช้งาน"
                          >
                            <Trash2 className="w-3.5 h-3.5" strokeWidth={1.75} />
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      {/* Super Admin Governance Card (Global Role Defaults & Primary Super Transfer) */}
      <div className="rounded-2xl bg-white border border-stone-200 border-t-[3px] border-t-ovec-gold shadow-card overflow-hidden">
        <div className="px-5 py-3.5 bg-ovec-paper border-b border-stone-200 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Crown className="w-4 h-4 text-ovec-maroon" strokeWidth={1.75} />
            <h3 className="text-sm sm:text-base font-semibold text-stone-900">
              นโยบายผู้ดูแลระบบสูงสุด (Super Admin Governance)
            </h3>
          </div>
          {primarySuperUser && (
            <span className="text-xs bg-amber-50 border border-amber-300/80 px-2.5 py-1 rounded-md text-amber-950">
              Primary Super Admin ปัจจุบัน:{" "}
              <strong className="font-semibold">{primarySuperUser.full_name}</strong>
            </span>
          )}
        </div>

        <div className="p-5 grid grid-cols-1 lg:grid-cols-12 gap-5">
          {/* 3 Governance Policy Toggles */}
          <form onSubmit={handleSavePolicy} className="lg:col-span-7 space-y-3">
            <div className="text-xs font-semibold text-stone-700">
              นโยบายส่วนกลางสำหรับบัญชีที่ใช้สิทธิ์ค่าเริ่มต้นตามบทบาท (บังคับใช้จริงทุก API)
            </div>

            <label className="flex items-start gap-3 p-3 rounded-xl bg-ovec-cream/70 border border-stone-200 cursor-pointer">
              <input
                type="checkbox"
                checked={polCategories}
                onChange={(e) => setPolCategories(e.target.checked)}
                className="mt-0.5 rounded border-stone-300 text-ovec-maroon focus:ring-ovec-maroon"
              />
              <div className="text-xs sm:text-sm">
                <div className="font-semibold text-stone-900">
                  อนุญาต Knowledge Admin จัดการกลุ่มประเภทและหมวดหมู่เอกสาร
                </div>
                <div className="text-xs text-stone-500">
                  allow_knowledge_admin_manage_categories
                </div>
              </div>
            </label>

            <label className="flex items-start gap-3 p-3 rounded-xl bg-ovec-cream/70 border border-stone-200 cursor-pointer">
              <input
                type="checkbox"
                checked={polArchive}
                onChange={(e) => setPolArchive(e.target.checked)}
                className="mt-0.5 rounded border-stone-300 text-ovec-maroon focus:ring-ovec-maroon"
              />
              <div className="text-xs sm:text-sm">
                <div className="font-semibold text-stone-900">
                  อนุญาต Knowledge Admin ยกเลิก/จัดเก็บเอกสารเก่า (Archive) และแทนที่ประกาศเดิม
                </div>
                <div className="text-xs text-stone-500">
                  allow_knowledge_admin_archive_docs
                </div>
              </div>
            </label>

            <label className="flex items-start gap-3 p-3 rounded-xl bg-ovec-cream/70 border border-stone-200 cursor-pointer">
              <input
                type="checkbox"
                checked={polOcrApprove}
                onChange={(e) => setPolOcrApprove(e.target.checked)}
                className="mt-0.5 rounded border-stone-300 text-ovec-maroon focus:ring-ovec-maroon"
              />
              <div className="text-xs sm:text-sm">
                <div className="font-semibold text-stone-900">
                  บังคับให้เอกสารที่สกัดด้วย Thai OCR ต้องได้รับอนุมัติและนำเข้าโดย Super Admin
                </div>
                <div className="text-xs text-stone-500">
                  require_super_approve_for_ocr
                </div>
              </div>
            </label>

            <button
              type="submit"
              disabled={savingPolicy}
              className="inline-flex items-center gap-1.5 rounded-xl bg-ovec-maroon hover:bg-ovec-dark text-white px-4 py-2 text-xs sm:text-sm font-semibold shadow-sm transition disabled:opacity-60"
            >
              <Save className="w-4 h-4 text-amber-300" />
              {savingPolicy ? "กำลังบันทึกนโยบาย..." : "บันทึกนโยบายลงฐานข้อมูล"}
            </button>
          </form>

          {/* Transfer Primary Super Admin */}
          <form
            onSubmit={handleTransferPrimary}
            className="lg:col-span-5 rounded-xl bg-amber-50/70 border border-amber-200 p-4 flex flex-col justify-between space-y-3"
          >
            <div className="space-y-2">
              <div className="text-xs font-bold text-amber-950 flex items-center gap-1.5">
                <ShieldCheck className="w-4 h-4 text-amber-700" />
                โอนย้ายตำแหน่ง Primary Super Admin
              </div>
              <p className="text-xs text-amber-900/90 leading-relaxed">
                เฉพาะผู้ถือตำแหน่ง Primary Super Admin คนปัจจุบันเท่านั้นที่สามารถโอนย้ายตำแหน่งให้ Super Admin ที่มีสถานะ Active ท่านอื่นได้ ระบบบังคับกฎเหล็กห้ามลบหรือระงับ Super Admin คนสุดท้ายเด็ดขาด
              </p>

              <select
                value={transferTargetId}
                onChange={(e) => setTransferTargetId(e.target.value)}
                disabled={!user.is_primary_super || transferCandidates.length === 0}
                className="w-full rounded-xl border border-amber-300 bg-white px-3 py-2 text-xs sm:text-sm focus:border-ovec-maroon focus:outline-none disabled:bg-stone-100"
              >
                <option value="">
                  {transferCandidates.length === 0
                    ? "-- ยังไม่มี Super Admin ท่านอื่นที่พร้อมรับโอน --"
                    : "-- เลือกผู้ดูแลระบบสูงสุดที่จะรับตำแหน่ง --"}
                </option>
                {transferCandidates.map((cand) => (
                  <option key={cand.id} value={cand.id}>
                    {cand.full_name} ({cand.email})
                  </option>
                ))}
              </select>
            </div>

            <button
              type="submit"
              disabled={!user.is_primary_super || !transferTargetId || transferring}
              className="w-full rounded-xl bg-amber-600 hover:bg-amber-700 disabled:bg-stone-300 text-white py-2 px-4 text-xs font-semibold shadow-sm transition"
            >
              {transferring ? "กำลังโอนย้ายตำแหน่ง..." : "ยืนยันโอนย้าย Primary Super Admin"}
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}
