import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  BadgeCheck,
  CheckCircle2,
  GraduationCap,
  Loader2,
  Pencil,
  Plus,
  RefreshCw,
  Save,
  Search,
  Sparkles,
  ThumbsDown,
  ThumbsUp,
  Trash2,
  X,
} from "lucide-react";
import {
  createVerifiedQAApi,
  deleteVerifiedQAApi,
  fetchVerifiedQAsApi,
  reembedVerifiedQAApi,
  updateVerifiedQAApi,
} from "../../lib/api";

const THAI_SHORT_MONTHS = [
  "ม.ค.",
  "ก.พ.",
  "มี.ค.",
  "เม.ย.",
  "พ.ค.",
  "มิ.ย.",
  "ก.ค.",
  "ส.ค.",
  "ก.ย.",
  "ต.ค.",
  "พ.ย.",
  "ธ.ค.",
];

function formatThaiDateTime(iso) {
  if (!iso) return "-";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const day = d.getDate();
  const mon = THAI_SHORT_MONTHS[d.getMonth()];
  const year = d.getFullYear() + 543;
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${day} ${mon} ${year} ${hh}:${mm}`;
}

export default function AdminTrainingTab({
  token,
  user,
  groups = [],
  categories = [],
  draftFromLog = null,
  onClearDraft = null,
}) {
  const userPerms = user?.permissions || [];
  const canManage = user?.role === "super_admin" || userPerms.includes("training");
  const isGroupScoped =
    user?.role !== "super_admin" &&
    Array.isArray(user?.allowed_group_ids) &&
    user.allowed_group_ids.length > 0;
  const defaultScopedValue = isGroupScoped && groups.length > 0 ? `group:${groups[0].id}` : "";

  const [data, setData] = useState({ stats: {}, items: [], pending_downvoted: [] });
  const [loading, setLoading] = useState(true);
  const [searchQ, setSearchQ] = useState("");
  const [filterGroupId, setFilterGroupId] = useState("");
  const [notice, setNotice] = useState(null);

  // Create / Edit Form State
  const [editingId, setEditingId] = useState(null);
  const [questionPattern, setQuestionPattern] = useState("");
  const [keywords, setKeywords] = useState("");
  const [approvedAnswer, setApprovedAnswer] = useState("");
  const [referenceNote, setReferenceNote] = useState("");
  const [scopeValue, setScopeValue] = useState(defaultScopedValue); // "" | "group:<id>" | "cat:<id>"
  const [isActive, setIsActive] = useState(true);
  const [sourceLogId, setSourceLogId] = useState(null);
  const [saving, setSaving] = useState(false);
  const [reembeddingId, setReembeddingId] = useState(null);

  const formRef = useRef(null);

  const loadData = useCallback(async () => {
    if (!canManage) {
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const res = await fetchVerifiedQAsApi(token, {
        q: searchQ,
        groupId: filterGroupId,
      });
      setData(res);
    } catch (err) {
      setNotice({ type: "error", text: err.message });
    } finally {
      setLoading(false);
    }
  }, [token, searchQ, filterGroupId, canManage]);

  useEffect(() => {
    if (isGroupScoped && !scopeValue && groups.length > 0) {
      setScopeValue(`group:${groups[0].id}`);
    }
  }, [isGroupScoped, scopeValue, groups]);

  useEffect(() => {
    const t = setTimeout(() => {
      loadData();
    }, 250);
    return () => clearTimeout(t);
  }, [loadData]);

  // Pre-fill form when navigated from Question History ("สอน/รับรองคำตอบ")
  useEffect(() => {
    if (!draftFromLog) return;
    setEditingId(null);
    setQuestionPattern(draftFromLog.question_text || "");
    setApprovedAnswer(draftFromLog.answer_text || "");
    setKeywords("");
    setReferenceNote(
      Array.isArray(draftFromLog.cited_documents) && draftFromLog.cited_documents.length > 0
        ? draftFromLog.cited_documents.join(", ")
        : ""
    );
    setScopeValue(defaultScopedValue);
    setIsActive(true);
    setSourceLogId(draftFromLog.id || null);
    setNotice({
      type: "info",
      text: `ดึงคำถาม (#${draftFromLog.id}) มาเตรียมฝึกสอนน้อง OVEC แล้ว กรุณาตรวจแก้คำตอบให้สมบูรณ์แล้วกดบันทึกครับ`,
    });
    onClearDraft?.();
    setTimeout(() => {
      formRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    }, 80);
  }, [draftFromLog, onClearDraft, defaultScopedValue]);

  const resetForm = () => {
    setEditingId(null);
    setQuestionPattern("");
    setKeywords("");
    setApprovedAnswer("");
    setReferenceNote("");
    setScopeValue(defaultScopedValue);
    setIsActive(true);
    setSourceLogId(null);
  };

  const handleLoadFromDownvoted = (logItem) => {
    setEditingId(null);
    setQuestionPattern(logItem.question_text || "");
    setApprovedAnswer(logItem.answer_text || "");
    setKeywords("");
    setReferenceNote("");
    setScopeValue(defaultScopedValue);
    setIsActive(true);
    setSourceLogId(logItem.id);
    setNotice({
      type: "info",
      text: `ดึงคำถามที่ผู้ใช้แจ้งปรับปรุง (#${logItem.id}) เข้าสู่แบบฟอร์มแล้ว กรุณาปรับปรุงคำตอบมาตรฐานแล้วกดบันทึก`,
    });
    formRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  const handleStartEdit = (qa) => {
    setEditingId(qa.id);
    setQuestionPattern(qa.question_pattern || "");
    setKeywords(qa.keywords || "");
    setApprovedAnswer(qa.approved_answer || "");
    setReferenceNote(qa.reference_note || "");
    if (qa.category_id) {
      setScopeValue(`cat:${qa.category_id}`);
    } else if (qa.group_id) {
      setScopeValue(`group:${qa.group_id}`);
    } else {
      setScopeValue("");
    }
    setIsActive(Boolean(qa.is_active));
    setSourceLogId(qa.source_query_log_id || null);
    setNotice(null);
    formRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  const parseScope = () => {
    if (!scopeValue) return { group_id: null, category_id: null, clear_scope: true };
    if (scopeValue.startsWith("cat:")) {
      return { group_id: null, category_id: Number(scopeValue.slice(4)), clear_scope: false };
    }
    if (scopeValue.startsWith("group:")) {
      return { group_id: Number(scopeValue.slice(6)), category_id: null, clear_scope: false };
    }
    return { group_id: null, category_id: null, clear_scope: true };
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!questionPattern.trim() || !approvedAnswer.trim()) {
      setNotice({
        type: "error",
        text: "กรุณากรอกทั้ง 'คำถามตัวอย่าง' และ 'คำตอบมาตรฐานที่รับรอง' ให้ครบถ้วน",
      });
      return;
    }

    setSaving(true);
    setNotice(null);
    const scope = parseScope();

    try {
      if (editingId) {
        const res = await updateVerifiedQAApi(token, editingId, {
          question_pattern: questionPattern.trim(),
          keywords: keywords.trim(),
          approved_answer: approvedAnswer.trim(),
          reference_note: referenceNote.trim(),
          group_id: scope.group_id,
          category_id: scope.category_id,
          clear_scope: scope.clear_scope,
          is_active: isActive,
        });
        setNotice({
          type: res.embedding_warning ? "warning" : "success",
          text:
            res.embedding_warning ||
            "บันทึกการแก้ไขคำตอบรับรองและอัปเดตเวกเตอร์ให้น้อง OVEC เรียบร้อยแล้ว",
        });
      } else {
        const res = await createVerifiedQAApi(token, {
          question_pattern: questionPattern.trim(),
          keywords: keywords.trim() || null,
          approved_answer: approvedAnswer.trim(),
          reference_note: referenceNote.trim() || null,
          group_id: scope.group_id,
          category_id: scope.category_id,
          source_query_log_id: sourceLogId,
          is_active: isActive,
        });
        setNotice({
          type: res.embedding_warning ? "warning" : "success",
          text:
            res.embedding_warning ||
            "สอนน้อง OVEC สำเร็จแล้ว! ครั้งต่อไปที่มีคนถามเรื่องนี้หรือใกล้เคียง น้องจะยึดคำตอบรับรองนี้เป็นหลักทันที",
        });
      }
      resetForm();
      await loadData();
    } catch (err) {
      setNotice({ type: "error", text: err.message });
    } finally {
      setSaving(false);
    }
  };

  const handleToggleActive = async (qa) => {
    setNotice(null);
    try {
      await updateVerifiedQAApi(token, qa.id, { is_active: !qa.is_active });
      await loadData();
    } catch (err) {
      setNotice({ type: "error", text: err.message });
    }
  };

  const handleReembed = async (qa) => {
    setReembeddingId(qa.id);
    setNotice(null);
    try {
      await reembedVerifiedQAApi(token, qa.id);
      await loadData();
      setNotice({
        type: "success",
        text: `สร้างเวกเตอร์ให้คำตอบรับรอง #${qa.id} เรียบร้อยแล้ว`,
      });
    } catch (err) {
      setNotice({ type: "error", text: err.message });
    } finally {
      setReembeddingId(null);
    }
  };

  const handleDelete = async (qa) => {
    if (
      !window.confirm(
        `ยืนยันการลบคำตอบรับรอง "${qa.question_pattern.slice(0, 80)}" ?`
      )
    ) {
      return;
    }
    setNotice(null);
    try {
      await deleteVerifiedQAApi(token, qa.id);
      if (editingId === qa.id) resetForm();
      await loadData();
      setNotice({ type: "success", text: "ลบคำตอบรับรองเรียบร้อยแล้ว" });
    } catch (err) {
      setNotice({ type: "error", text: err.message });
    }
  };

  if (!canManage) {
    return (
      <div className="rounded-xl bg-white border border-stone-200 p-8 text-center text-sm text-stone-600">
        แท็บฝึกสอนน้อง OVEC (Verified Q&amp;A) สงวนสิทธิ์เฉพาะ Super Admin และ Knowledge Admin
      </div>
    );
  }

  const stats = data.stats || {};
  const items = data.items || [];
  const pendingDownvoted = data.pending_downvoted || [];

  return (
    <div className="space-y-5">
      {notice && (
        <div
          className={`rounded-xl px-4 py-3 text-xs sm:text-sm flex items-start gap-2.5 border ${
            notice.type === "error"
              ? "bg-rose-50 border-rose-200 text-rose-900"
              : notice.type === "warning"
              ? "bg-amber-50 border-amber-300 text-amber-950"
              : notice.type === "info"
              ? "bg-ovec-cream border-ovec-gold/60 text-stone-900"
              : "bg-emerald-50 border-emerald-200 text-emerald-900"
          }`}
        >
          {notice.type === "error" || notice.type === "warning" ? (
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" strokeWidth={1.75} />
          ) : (
            <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-700" strokeWidth={1.75} />
          )}
          <span className="flex-1">{notice.text}</span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="opacity-60 hover:opacity-100"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Header + 4 Training KPIs */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="rounded-xl bg-white border border-stone-200 border-t-[3px] border-t-ovec-maroon p-4">
          <div className="flex items-center justify-between text-xs font-medium text-stone-500">
            <span>คลังคำตอบรับรอง (Golden Q&amp;A)</span>
            <BadgeCheck className="w-4 h-4 text-ovec-maroon" strokeWidth={1.75} />
          </div>
          <div className="mt-2 text-2xl font-bold text-stone-900 tabular-nums">
            {(stats.active_qas || 0).toLocaleString()}
            <span className="text-xs font-normal text-stone-500 ml-1.5">
              / {(stats.total_qas || 0).toLocaleString()} รายการ
            </span>
          </div>
          <div className="mt-1 text-xs text-stone-500 tabular-nums">
            มีเวกเตอร์พร้อมค้นหา: {(stats.embedded_qas || 0).toLocaleString()} รายการ
          </div>
        </div>

        <div className="rounded-xl bg-white border border-stone-200 border-t-[3px] border-t-amber-500 p-4">
          <div className="flex items-center justify-between text-xs font-medium text-stone-500">
            <span>ยอดเรียกใช้งานช่วยตอบจริง</span>
            <Sparkles className="w-4 h-4 text-amber-600" strokeWidth={1.75} />
          </div>
          <div className="mt-2 text-2xl font-bold text-stone-900 tabular-nums">
            {(stats.total_hits || 0).toLocaleString()}
            <span className="text-xs font-normal text-stone-500 ml-1">ครั้ง</span>
          </div>
          <div className="mt-1 text-xs text-stone-500">
            น้อง OVEC หยิบคำตอบรับรองไปตอบ
          </div>
        </div>

        <div className="rounded-xl bg-white border border-stone-200 border-t-[3px] border-t-emerald-600 p-4">
          <div className="flex items-center justify-between text-xs font-medium text-stone-500">
            <span>ผลประเมินจากผู้ใช้งานจริง</span>
            <ThumbsUp className="w-4 h-4 text-emerald-600" strokeWidth={1.75} />
          </div>
          <div className="mt-2 flex items-center gap-3 tabular-nums">
            <span className="inline-flex items-center gap-1 text-lg font-bold text-emerald-700">
              <ThumbsUp className="w-4 h-4" />
              {(stats.feedback_up_total || 0).toLocaleString()}
            </span>
            <span className="inline-flex items-center gap-1 text-lg font-bold text-rose-700">
              <ThumbsDown className="w-4 h-4" />
              {(stats.feedback_down_total || 0).toLocaleString()}
            </span>
          </div>
          <div className="mt-1 text-xs text-stone-500">
            ตรงประเด็น vs แจ้งต้องปรับปรุง
          </div>
        </div>

        <div className="rounded-xl bg-white border border-stone-200 border-t-[3px] border-t-rose-600 p-4">
          <div className="flex items-center justify-between text-xs font-medium text-stone-500">
            <span>คำถามที่ผู้ใช้แจ้งปรับปรุง (รอสอน)</span>
            <ThumbsDown className="w-4 h-4 text-rose-600" strokeWidth={1.75} />
          </div>
          <div className="mt-2 text-2xl font-bold text-stone-900 tabular-nums">
            {(stats.pending_downvoted_count || 0).toLocaleString()}
            <span className="text-xs font-normal text-stone-500 ml-1">รายการ</span>
          </div>
          <div className="mt-1 text-xs text-stone-500">
            คลิกสอนได้ทันทีจากคิวด้านล่าง
          </div>
        </div>
      </div>

      {/* Pending Downvoted Questions Queue */}
      {pendingDownvoted.length > 0 && (
        <div className="rounded-xl bg-rose-50/60 border border-rose-200 p-4 sm:p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-bold text-rose-950 flex items-center gap-2">
              <ThumbsDown className="w-4 h-4 text-rose-700" strokeWidth={1.75} />
              คำถามที่ผู้ใช้งานกด &ldquo;ต้องปรับปรุง&rdquo; รอการฝึกสอน ({pendingDownvoted.length} รายการ)
            </h3>
            <span className="text-[11px] text-rose-800">
              กดปุ่ม &ldquo;สอนน้องจากคำถามนี้&rdquo; เพื่อปรับแก้คำตอบให้ถูกต้องแล้วบันทึกเข้าคลังรับรองทันที
            </span>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
            {pendingDownvoted.slice(0, 6).map((item) => (
              <div
                key={item.id}
                className="rounded-xl bg-white border border-rose-200/80 p-3.5 flex flex-col justify-between gap-2.5"
              >
                <div className="space-y-1">
                  <div className="flex items-center justify-between gap-2 text-[11px] text-stone-500">
                    <span>
                      #{item.id} • {item.category_name}
                    </span>
                    <span className="tabular-nums">{formatThaiDateTime(item.feedback_at || item.created_at)}</span>
                  </div>
                  <p className="text-xs sm:text-sm font-semibold text-stone-900">
                    {item.question_text}
                  </p>
                  {item.feedback_note && (
                    <div className="inline-block rounded-md bg-rose-50 border border-rose-200 px-2 py-0.5 text-[11px] text-rose-800">
                      ข้อเสนอแนะผู้ใช้: {item.feedback_note}
                    </div>
                  )}
                  {item.answer_text && (
                    <p className="text-[11px] text-stone-500 line-clamp-2">
                      คำตอบเดิม: {item.answer_text}
                    </p>
                  )}
                </div>

                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={() => handleLoadFromDownvoted(item)}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-ovec-maroon hover:bg-ovec-dark text-white px-3 py-1.5 text-xs font-semibold transition-colors"
                  >
                    <GraduationCap className="w-3.5 h-3.5 text-amber-300" strokeWidth={1.75} />
                    สอนน้องจากคำถามนี้
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Main 2-Column Workspace: Training Form + Verified Q&A List */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
        {/* Left: Create / Edit Verified Q&A Form */}
        <div
          ref={formRef}
          className="xl:col-span-5 rounded-xl bg-white border border-stone-200 p-4 sm:p-5 space-y-4"
        >
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm sm:text-base font-bold text-stone-900 flex items-center gap-2">
              <GraduationCap className="w-5 h-5 text-ovec-maroon" strokeWidth={1.75} />
              {editingId ? `แก้ไขคำตอบรับรอง (#${editingId})` : "สอนคำตอบมาตรฐานให้น้อง OVEC"}
            </h3>
            {(editingId || sourceLogId) && (
              <button
                type="button"
                onClick={resetForm}
                className="text-xs text-stone-500 hover:text-ovec-maroon underline"
              >
                ล้างแบบฟอร์ม
              </button>
            )}
          </div>

          <p className="text-xs text-stone-500 leading-relaxed">
            คำตอบที่บันทึกที่นี่จะถูกแปลงเป็นเวกเตอร์และจัดเป็น <strong>แหล่งอ้างอิงอันดับ 1</strong> ทุกครั้งที่ผู้ใช้ถามคำถามที่เหมือนหรือมีความหมายใกล้เคียง น้อง OVEC จะยึดเกณฑ์นี้เป็นหลักทันทีครับ
          </p>

          <form onSubmit={handleSubmit} className="space-y-3.5">
            <div>
              <label className="block text-xs font-semibold text-stone-700 mb-1">
                คำถามตัวอย่างจากผู้ใช้งาน *
              </label>
              <textarea
                rows={2}
                required
                value={questionPattern}
                onChange={(e) => setQuestionPattern(e.target.value)}
                placeholder="เช่น นักศึกษาขาดเรียนเกินกี่เปอร์เซ็นต์จึงหมดสิทธิ์สอบปลายภาค?"
                className="w-full rounded-lg border border-stone-300 px-3 py-2 text-xs sm:text-sm focus:border-ovec-maroon focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-stone-700 mb-1">
                คำพ้อง / คำย่อ / คำค้นเพิ่มเติม (คั่นด้วยลูกน้ำ , ไม่บังคับ)
              </label>
              <input
                type="text"
                value={keywords}
                onChange={(e) => setKeywords(e.target.value)}
                placeholder="เช่น มส., เวลาเรียน, 80%, หมดสิทธิ์สอบ, ขาดเรียน"
                className="w-full rounded-lg border border-stone-300 px-3 py-2 text-xs sm:text-sm focus:border-ovec-maroon focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-stone-700 mb-1">
                คำตอบมาตรฐานที่ผู้เชี่ยวชาญรับรอง *
              </label>
              <textarea
                rows={6}
                required
                value={approvedAnswer}
                onChange={(e) => setApprovedAnswer(e.target.value)}
                placeholder="ระบุข้อเท็จจริง เกณฑ์ เงื่อนไข และคำอธิบายที่ถูกต้องชัดเจนให้น้อง OVEC ยึดใช้ตอบ..."
                className="w-full rounded-lg border border-stone-300 px-3 py-2 text-xs sm:text-sm leading-relaxed focus:border-ovec-maroon focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-stone-700 mb-1">
                ชื่อประกาศ / ระเบียบ / หมวด-ข้อ ที่ใช้อ้างอิง (ไม่บังคับ)
              </label>
              <input
                type="text"
                value={referenceNote}
                onChange={(e) => setReferenceNote(e.target.value)}
                placeholder="เช่น ระเบียบ สอศ. ว่าด้วยการจัดการศึกษาฯ พ.ศ. 2567 ข้อ 28"
                className="w-full rounded-lg border border-stone-300 px-3 py-2 text-xs sm:text-sm focus:border-ovec-maroon focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-stone-700 mb-1">
                ขอบเขตการใช้งานคำตอบนี้
              </label>
              <select
                value={scopeValue}
                onChange={(e) => setScopeValue(e.target.value)}
                required={isGroupScoped}
                className="w-full rounded-lg border border-stone-300 px-3 py-2 text-xs sm:text-sm bg-white focus:border-ovec-maroon focus:outline-none"
              >
                {!isGroupScoped && (
                  <option value="">ทุกหมวดหมู่ (ใช้ได้กับทุกแชตและทุก Widget)</option>
                )}
                {groups.map((grp) => (
                  <optgroup key={grp.id} label={grp.name}>
                    <option value={`group:${grp.id}`}>ทั้งกลุ่มงาน: {grp.name}</option>
                    {categories
                      .filter((c) => c.group_id === grp.id)
                      .map((cat) => (
                        <option key={cat.id} value={`cat:${cat.id}`}>
                          └ หมวดหมู่: {cat.name}
                        </option>
                      ))}
                  </optgroup>
                ))}
              </select>
            </div>

            <label className="flex items-center gap-2 text-xs text-stone-700 cursor-pointer">
              <input
                type="checkbox"
                checked={isActive}
                onChange={(e) => setIsActive(e.target.checked)}
                className="rounded border-stone-300 text-ovec-maroon focus:ring-ovec-maroon"
              />
              <span>เปิดใช้งานคำตอบรับรองนี้ทันที</span>
            </label>

            <button
              type="submit"
              disabled={saving}
              className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-ovec-maroon hover:bg-ovec-dark disabled:bg-stone-300 text-white px-4 py-2.5 text-xs sm:text-sm font-semibold transition-colors"
            >
              {saving ? (
                <Loader2 className="w-4 h-4 animate-spin text-amber-300" />
              ) : editingId ? (
                <Save className="w-4 h-4 text-amber-300" />
              ) : (
                <Plus className="w-4 h-4 text-amber-300" />
              )}
              {editingId ? "บันทึกการแก้ไข & อัปเดตเวกเตอร์" : "บันทึกคำตอบรับรอง & สอนน้อง OVEC"}
            </button>
          </form>
        </div>

        {/* Right: Verified Q&A Repository */}
        <div className="xl:col-span-7 rounded-xl bg-white border border-stone-200 p-4 sm:p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm sm:text-base font-bold text-stone-900 flex items-center gap-2">
              <BadgeCheck className="w-5 h-5 text-ovec-maroon" strokeWidth={1.75} />
              คลังคำตอบรับรองทั้งหมด ({items.length} รายการ)
            </h3>
            <button
              type="button"
              onClick={loadData}
              disabled={loading}
              className="inline-flex items-center gap-1.5 rounded-lg border border-stone-200 bg-white hover:bg-stone-50 px-2.5 py-1.5 text-xs font-medium text-stone-700"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 text-ovec-maroon ${loading ? "animate-spin" : ""}`}
              />
              รีเฟรช
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
            <div className="sm:col-span-8 relative">
              <Search className="w-4 h-4 text-stone-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQ}
                onChange={(e) => setSearchQ(e.target.value)}
                placeholder="ค้นหาคำถาม คำพ้อง คำตอบ หรืออ้างอิง..."
                className="w-full rounded-lg border border-stone-300 pl-9 pr-3 py-2 text-xs sm:text-sm focus:border-ovec-maroon focus:outline-none"
              />
            </div>
            <select
              value={filterGroupId}
              onChange={(e) => setFilterGroupId(e.target.value)}
              className="sm:col-span-4 rounded-lg border border-stone-300 px-3 py-2 text-xs sm:text-sm bg-white focus:border-ovec-maroon focus:outline-none"
            >
              <option value="">ทุกกลุ่มงาน</option>
              {groups.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.name}
                </option>
              ))}
            </select>
          </div>

          {loading ? (
            <div className="py-10 text-center text-xs text-stone-500">
              <Loader2 className="w-5 h-5 animate-spin inline mr-2 text-ovec-maroon" />
              กำลังโหลดคลังคำตอบรับรอง...
            </div>
          ) : items.length === 0 ? (
            <div className="rounded-xl bg-ovec-cream/60 border border-dashed border-stone-300 p-8 text-center space-y-1.5">
              <GraduationCap className="w-8 h-8 text-ovec-maroon/60 mx-auto" strokeWidth={1.5} />
              <div className="text-sm font-semibold text-stone-800">
                ยังไม่มีคำตอบรับรองในคลัง
              </div>
              <p className="text-xs text-stone-500 max-w-md mx-auto">
                เริ่มเพิ่มคำถาม-คำตอบมาตรฐานด้านซ้าย หรือกดปุ่ม &ldquo;สอน/รับรองคำตอบ&rdquo; จากแท็บประวัติคำถาม เพื่อฝึกให้น้อง OVEC ตอบคำถามสำคัญได้แม่นยำยิ่งขึ้นครับ
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {items.map((qa) => (
                <div
                  key={qa.id}
                  className={`rounded-xl border p-3.5 space-y-2 transition-colors ${
                    qa.is_active
                      ? "bg-white border-stone-200 hover:border-ovec-maroon/40"
                      : "bg-stone-50 border-stone-200/80 opacity-75"
                  }`}
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                      <span
                        className={`rounded-full border px-2 py-0.5 font-medium ${
                          qa.is_active
                            ? "bg-emerald-50 border-emerald-200 text-emerald-800"
                            : "bg-stone-100 border-stone-300 text-stone-600"
                        }`}
                      >
                        {qa.is_active ? "เปิดใช้งาน" : "ปิดชั่วคราว"}
                      </span>
                      <span
                        className={`rounded-full border px-2 py-0.5 font-medium ${
                          qa.has_embedding
                            ? "bg-ovec-cream border-stone-200 text-ovec-maroon"
                            : "bg-amber-50 border-amber-200 text-amber-900"
                        }`}
                      >
                        {qa.has_embedding ? "มีเวกเตอร์แล้ว" : "จับคู่คำสำคัญเท่านั้น"}
                      </span>
                      <span className="rounded-full bg-stone-100 border border-stone-200 px-2 py-0.5 text-stone-700 tabular-nums">
                        เรียกตอบแล้ว {qa.hit_count} ครั้ง
                      </span>
                    </div>

                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => handleToggleActive(qa)}
                        className="rounded-md border border-stone-200 bg-white hover:bg-stone-50 px-2 py-1 text-[11px] font-medium text-stone-700"
                      >
                        {qa.is_active ? "ปิดพัก" : "เปิดใช้"}
                      </button>
                      {!qa.has_embedding && (
                        <button
                          type="button"
                          disabled={reembeddingId === qa.id}
                          onClick={() => handleReembed(qa)}
                          className="rounded-md border border-amber-300 bg-amber-50 hover:bg-amber-100 px-2 py-1 text-[11px] font-medium text-amber-900"
                        >
                          {reembeddingId === qa.id ? "..." : "สร้างเวกเตอร์"}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => handleStartEdit(qa)}
                        title="แก้ไข"
                        className="rounded-md border border-stone-200 bg-white hover:border-ovec-maroon hover:text-ovec-maroon p-1.5 text-stone-600"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                      </button>
                      {canManage && (
                        <button
                          type="button"
                          onClick={() => handleDelete(qa)}
                          title="ลบ"
                          className="rounded-md border border-stone-200 bg-white hover:bg-rose-50 hover:border-rose-200 hover:text-rose-700 p-1.5 text-stone-400"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>

                  <div>
                    <div className="text-xs sm:text-sm font-bold text-stone-900">
                      {qa.question_pattern}
                    </div>
                    {qa.keywords && (
                      <div className="text-[11px] text-stone-500 mt-0.5">
                        คำพ้อง/คำค้น: {qa.keywords}
                      </div>
                    )}
                  </div>

                  <p className="text-xs text-stone-700 whitespace-pre-wrap leading-relaxed bg-ovec-cream/50 border border-stone-100 rounded-lg p-2.5 line-clamp-4">
                    {qa.approved_answer}
                  </p>

                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-stone-500">
                    <span className="truncate">
                      {qa.scope_label}
                      {qa.reference_note ? ` • อ้างอิง: ${qa.reference_note}` : ""}
                    </span>
                    <span className="shrink-0 tabular-nums">
                      {qa.approved_by_name ? `โดย ${qa.approved_by_name} • ` : ""}
                      {formatThaiDateTime(qa.updated_at)}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
