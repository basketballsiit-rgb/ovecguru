import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Code2,
  Copy,
  Eye,
  Globe,
  KeyRound,
  PauseCircle,
  Pencil,
  PlayCircle,
  Plus,
  RefreshCw,
  ShieldCheck,
  Trash2,
  X,
} from "lucide-react";
import {
  createWidgetApi,
  deleteWidgetApi,
  fetchAdminWidgetsApi,
  rotateWidgetKeyApi,
  updateWidgetApi,
} from "../../lib/api";

const DEFAULT_GREETING =
  "สวัสดีครับ น้อง OVEC พร้อมช่วยค้นหาคำตอบจากระเบียบ ประกาศ และแนวปฏิบัติของ สอศ. ให้ครับ";
const DEFAULT_BUBBLE = "มีข้อสงสัยเรื่องระเบียบ ถามน้อง OVEC ได้ครับ";

const QUICK_WIDGET_PRESETS = [
  {
    label: "ระบบพัสดุ/การเงิน",
    name: "ระบบจัดซื้อจัดจ้างและการเงิน",
    mascotName: "น้อง OVEC พัสดุ",
    bubblePrompt: "สงสัยระเบียบจัดซื้อจัดจ้าง ถามน้อง OVEC ได้ครับ",
    greeting:
      "สวัสดีครับ น้อง OVEC พัสดุ พร้อมช่วยตอบคำถามเกี่ยวกับระเบียบการจัดซื้อจัดจ้าง การบริหารพัสดุ และการเบิกจ่ายครับ",
    samples:
      "วงเงินการจัดซื้อจัดจ้างโดยวิธีเฉพาะเจาะจงกำหนดไว้เท่าใด\nการแต่งตั้งคณะกรรมการตรวจรับพัสดุต้องมีกี่คน\nเงื่อนไขการใช้จ่ายเงินรายได้สถานศึกษามีอะไรบ้าง",
  },
  {
    label: "ระบบทะเบียน/รับสมัคร",
    name: "ระบบงานทะเบียนและรับสมัครนักเรียน",
    mascotName: "น้อง OVEC ทะเบียน",
    bubblePrompt: "สอบถามการรับสมัคร ปวช./ปวส. ได้ที่นี่ครับ",
    greeting:
      "สวัสดีครับ น้อง OVEC ทะเบียน พร้อมช่วยตอบคำถามเรื่องการรับสมัคร หลักสูตร ปวช./ปวส. และการวัดประเมินผลครับ",
    samples:
      "คุณสมบัติผู้สมัครเข้าเรียนระดับ ปวช. และ ปวส. มีอะไรบ้าง\nเกณฑ์การวัดและประเมินผลการเรียนอาชีวศึกษาเป็นอย่างไร\nการขอรับทุนการศึกษาและ กยศ. ต้องทำอย่างไร",
  },
  {
    label: "เว็บไซต์สถานศึกษา",
    name: "เว็บไซต์สถานศึกษา สอศ.",
    mascotName: "น้อง OVEC",
    bubblePrompt: "มีข้อสงสัยเรื่องระเบียบ สอศ. ถามน้อง OVEC ได้ครับ",
    greeting: DEFAULT_GREETING,
    samples:
      "แนวทางการจัดการอาชีวศึกษาระบบทวิภาคีมีเกณฑ์อย่างไร\nหลักเกณฑ์การขอมีหรือเลื่อนวิทยฐานะข้าราชการครู สอศ.\nระเบียบการลาและสวัสดิการข้าราชการครูและบุคลากร",
  },
];

export default function AdminWidgetsTab({ token, user, groups = [] }) {
  const userPerms = user?.permissions || [];
  const canManage = user?.role === "super_admin" || userPerms.includes("widgets");
  const isGroupScoped =
    user?.role !== "super_admin" &&
    Array.isArray(user?.allowed_group_ids) &&
    user.allowed_group_ids.length > 0;
  const defaultScopedValue = isGroupScoped && groups.length > 0 ? `group:${groups[0].id}` : "";
  const baseUrl = import.meta.env.BASE_URL || "/";
  const mascotFullSrc = `${baseUrl}assets/ovec-mascot.png`;

  const [widgets, setWidgets] = useState([]);
  const [loading, setLoading] = useState(true);
  const [notice, setNotice] = useState(null);
  const [copiedKey, setCopiedKey] = useState(null);
  const [previewWidget, setPreviewWidget] = useState(null);

  // Create / Edit Form State
  const [editingId, setEditingId] = useState(null);
  const [name, setName] = useState("");
  const [mascotName, setMascotName] = useState("น้อง OVEC");
  const [scopeValue, setScopeValue] = useState(defaultScopedValue); // "" | "group:<id>" | "cat:<id>"
  const [bubblePrompt, setBubblePrompt] = useState(DEFAULT_BUBBLE);
  const [greetingMessage, setGreetingMessage] = useState(DEFAULT_GREETING);
  const [samplesText, setSamplesText] = useState("");
  const [allowedOrigins, setAllowedOrigins] = useState("*");
  const [position, setPosition] = useState("bottom-right");
  const [rateLimit, setRateLimit] = useState(20);
  const [isActive, setIsActive] = useState(true);
  const [saving, setSaving] = useState(false);
  const nameInputRef = useRef(null);

  const loadWidgets = useCallback(async () => {
    setLoading(true);
    try {
      const list = await fetchAdminWidgetsApi(token);
      setWidgets(Array.isArray(list) ? list : []);
    } catch (err) {
      setNotice({ type: "error", text: err.message });
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    if (isGroupScoped && !scopeValue && groups.length > 0) {
      setScopeValue(`group:${groups[0].id}`);
    }
  }, [isGroupScoped, scopeValue, groups]);

  useEffect(() => {
    loadWidgets();
  }, [loadWidgets]);

  const resetForm = () => {
    setEditingId(null);
    setName("");
    setMascotName("น้อง OVEC");
    setScopeValue(defaultScopedValue);
    setBubblePrompt(DEFAULT_BUBBLE);
    setGreetingMessage(DEFAULT_GREETING);
    setSamplesText("");
    setAllowedOrigins("*");
    setPosition("bottom-right");
    setRateLimit(20);
    setIsActive(true);
  };

  const startEdit = (w) => {
    setEditingId(w.id);
    setName(w.name || "");
    setMascotName(w.mascot_name || "น้อง OVEC");
    if (w.category_id) {
      setScopeValue(`cat:${w.category_id}`);
    } else if (w.group_id) {
      setScopeValue(`group:${w.group_id}`);
    } else {
      setScopeValue("");
    }
    setBubblePrompt(w.bubble_prompt || DEFAULT_BUBBLE);
    setGreetingMessage(w.greeting_message || DEFAULT_GREETING);
    setSamplesText((w.sample_questions || []).join("\n"));
    setAllowedOrigins(w.allowed_origins || "*");
    setPosition(w.position || "bottom-right");
    setRateLimit(w.rate_limit_per_min || 20);
    setIsActive(Boolean(w.is_active));
    setNotice(null);
  };

  const buildEmbedSnippet = (widgetKey) => {
    const origin = typeof window !== "undefined" ? window.location.origin : "https://service.npc.ac.th";
    const normalizedBase = baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`;
    const scriptSrc = `${origin}${normalizedBase}widget.js`;
    return `<script src="${scriptSrc}" data-widget-key="${widgetKey}" async></script>`;
  };

  const handleCopySnippet = async (widgetKey) => {
    const snippet = buildEmbedSnippet(widgetKey);
    try {
      await navigator.clipboard.writeText(snippet);
    } catch {
      const ta = document.createElement("textarea");
      ta.value = snippet;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      document.body.removeChild(ta);
    }
    setCopiedKey(widgetKey);
    setTimeout(() => setCopiedKey(null), 2000);
  };

  const applyPreset = (preset) => {
    setEditingId(null);
    setName(preset.name);
    setMascotName(preset.mascotName);
    setBubblePrompt(preset.bubblePrompt);
    setGreetingMessage(preset.greeting);
    setSamplesText(preset.samples);
    setNotice(null);
    nameInputRef.current?.focus();
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!name.trim()) {
      setNotice({
        type: "error",
        text: "กรุณากรอก 'ชื่อระบบภายนอกที่จะนำไปติดตั้ง' ก่อนกดสร้างโปรไฟล์ครับ",
      });
      nameInputRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
      nameInputRef.current?.focus();
      return;
    }
    setSaving(true);
    setNotice(null);

    let groupId = null;
    let categoryId = null;
    if (scopeValue.startsWith("group:")) {
      groupId = Number(scopeValue.slice(6));
    } else if (scopeValue.startsWith("cat:")) {
      categoryId = Number(scopeValue.slice(4));
    }

    const sampleQuestions = samplesText
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .slice(0, 6);

    try {
      if (editingId) {
        await updateWidgetApi(token, editingId, {
          name: name.trim(),
          mascot_name: mascotName.trim() || "น้อง OVEC",
          greeting_message: greetingMessage.trim() || DEFAULT_GREETING,
          bubble_prompt: bubblePrompt.trim(),
          group_id: groupId,
          category_id: categoryId,
          clear_scope: !groupId && !categoryId,
          sample_questions: sampleQuestions,
          allowed_origins: allowedOrigins.trim() || "*",
          position,
          rate_limit_per_min: Number(rateLimit) || 20,
          is_active: isActive,
        });
        setNotice({
          type: "success",
          text: `บันทึกการแก้ไขโปรไฟล์ Widget "${name.trim()}" เรียบร้อยแล้ว (มีผลกับระบบปลายทางทันที)`,
        });
      } else {
        await createWidgetApi(token, {
          name: name.trim(),
          mascot_name: mascotName.trim() || "น้อง OVEC",
          greeting_message: greetingMessage.trim() || DEFAULT_GREETING,
          bubble_prompt: bubblePrompt.trim(),
          group_id: groupId,
          category_id: categoryId,
          sample_questions: sampleQuestions,
          allowed_origins: allowedOrigins.trim() || "*",
          position,
          rate_limit_per_min: Number(rateLimit) || 20,
          is_active: isActive,
        });
        setNotice({
          type: "success",
          text: `สร้างโปรไฟล์ผู้ช่วย น้อง OVEC สำหรับ "${name.trim()}" สำเร็จ พร้อมคัดลอกโค้ดไปติดตั้งได้เลย`,
        });
      }
      resetForm();
      await loadWidgets();
    } catch (err) {
      setNotice({ type: "error", text: err.message });
    } finally {
      setSaving(false);
    }
  };

  const handleToggleActive = async (w) => {
    setNotice(null);
    try {
      await updateWidgetApi(token, w.id, { is_active: !w.is_active });
      await loadWidgets();
      setNotice({
        type: "success",
        text: `${!w.is_active ? "เปิดใช้งาน" : "หยุดใช้งานชั่วคราว"} Widget "${w.name}" เรียบร้อยแล้ว`,
      });
    } catch (err) {
      setNotice({ type: "error", text: err.message });
    }
  };

  const handleRotateKey = async (w) => {
    if (
      !window.confirm(
        `ยืนยันการสร้าง Widget Key ใหม่สำหรับ "${w.name}" ?\n(โค้ดเดิมที่นำไปติดบนระบบอื่นจะต้องอัปเดต Key ใหม่จึงจะใช้งานต่อได้)`
      )
    ) {
      return;
    }
    setNotice(null);
    try {
      await rotateWidgetKeyApi(token, w.id);
      await loadWidgets();
      setNotice({
        type: "success",
        text: `สร้าง Widget Key ใหม่สำหรับ "${w.name}" เรียบร้อยแล้ว`,
      });
    } catch (err) {
      setNotice({ type: "error", text: err.message });
    }
  };

  const handleDelete = async (w) => {
    if (!window.confirm(`ยืนยันการลบโปรไฟล์ Widget "${w.name}" ?`)) return;
    setNotice(null);
    try {
      await deleteWidgetApi(token, w.id);
      if (editingId === w.id) resetForm();
      await loadWidgets();
      setNotice({ type: "success", text: `ลบโปรไฟล์ Widget "${w.name}" เรียบร้อยแล้ว` });
    } catch (err) {
      setNotice({ type: "error", text: err.message });
    }
  };

  return (
    <div className="space-y-5">
      {/* Intro Banner featuring Nong OVEC */}
      <div className="rounded-2xl bg-white border border-stone-200 border-t-[3px] border-t-ovec-gold p-5 shadow-card flex flex-col sm:flex-row items-start sm:items-center gap-4">
        <img
          src={mascotFullSrc}
          alt="น้อง OVEC Mascot"
          className="w-16 h-auto shrink-0 select-none drop-shadow-sm"
        />
        <div className="min-w-0 flex-1 space-y-1">
          <h3 className="text-base font-semibold text-stone-900">
            เชื่อมต่อผู้ช่วย "น้อง OVEC" ไปยังระบบและเว็บไซต์อื่น (Embeddable Mascot Widget)
          </h3>
          <p className="text-xs sm:text-sm text-stone-600 leading-relaxed">
            สร้างโปรไฟล์แยกตามแต่ละระบบ (เช่น ระบบพัสดุ, ระบบทะเบียน, เว็บไซต์วิทยาลัย) กำหนดขอบเขตหมวดหมู่เอกสารและโดเมนที่อนุญาต
            แล้วนำโค้ด <code className="rounded bg-stone-100 px-1.5 py-0.5 text-xs text-ovec-dark">&lt;script&gt;</code> เพียง 1 บรรทัดไปวางก่อนปิด{" "}
            <code className="rounded bg-stone-100 px-1.5 py-0.5 text-xs text-ovec-dark">&lt;/body&gt;</code> ในระบบปลายทางได้ทันที
          </p>
        </div>
      </div>

      {!canManage && (
        <div className="rounded-xl bg-amber-50 border border-amber-200 px-4 py-3 text-xs sm:text-sm text-amber-950 flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0 text-amber-700" strokeWidth={1.75} />
          <span>
            บัญชีของคุณไม่ได้รับสิทธิ์จัดการโปรไฟล์ Widget น้อง OVEC กรุณาติดต่อผู้ดูแลระบบสูงสุด (Super Admin)
          </span>
        </div>
      )}

      {notice && (
        <div
          className={`rounded-xl px-4 py-3 text-xs sm:text-sm flex items-center gap-2 border ${
            notice.type === "error"
              ? "bg-rose-50 border-rose-200 text-rose-900"
              : "bg-emerald-50 border-emerald-200 text-emerald-900"
          }`}
        >
          {notice.type === "error" ? (
            <AlertTriangle className="w-4 h-4 shrink-0" strokeWidth={1.75} />
          ) : (
            <CheckCircle2 className="w-4 h-4 shrink-0" strokeWidth={1.75} />
          )}
          <span>{notice.text}</span>
        </div>
      )}

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
        {/* LEFT COLUMN: Create / Edit Widget Profile */}
        <form
          onSubmit={handleSubmit}
          noValidate
          className="xl:col-span-5 rounded-2xl bg-white border border-stone-200 p-5 shadow-card space-y-3.5"
        >
          <div className="flex items-center justify-between gap-2 pb-2 border-b border-stone-100">
            <h4 className="text-sm sm:text-base font-semibold text-stone-900 flex items-center gap-2">
              <Code2 className="w-4 h-4 text-ovec-maroon" strokeWidth={1.75} />
              {editingId ? "แก้ไขโปรไฟล์ Widget" : "สร้างโปรไฟล์ระบบภายนอกใหม่"}
            </h4>
            {editingId && (
              <button
                type="button"
                onClick={resetForm}
                className="text-xs text-stone-500 hover:text-stone-900 inline-flex items-center gap-1"
              >
                <X className="w-3.5 h-3.5" /> ยกเลิกแก้ไข
              </button>
            )}
          </div>

          {canManage && !editingId && (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] font-medium text-stone-500">เติมค่าตัวอย่างด่วน:</span>
              {QUICK_WIDGET_PRESETS.map((p) => (
                <button
                  key={p.label}
                  type="button"
                  onClick={() => applyPreset(p)}
                  className="rounded-md border border-stone-200 bg-ovec-paper hover:border-ovec-maroon/50 hover:text-ovec-maroon px-2 py-0.5 text-[11px] font-medium text-stone-700 transition-colors"
                >
                  + {p.label}
                </button>
              ))}
            </div>
          )}

          <div>
            <label className="block text-xs font-medium text-stone-700 mb-1">
              ชื่อระบบภายนอกที่จะนำไปติดตั้ง *
            </label>
            <input
              ref={nameInputRef}
              type="text"
              required
              disabled={!canManage}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="เช่น ระบบจัดซื้อจัดจ้าง / เว็บไซต์วิทยาลัยเทคนิค..."
              className="w-full rounded-lg border border-stone-300 px-3 py-2 text-sm focus:border-ovec-maroon focus:outline-none disabled:bg-stone-100"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-stone-700 mb-1">
                ชื่อเรียก Mascot
              </label>
              <input
                type="text"
                required
                disabled={!canManage}
                value={mascotName}
                onChange={(e) => setMascotName(e.target.value)}
                placeholder="น้อง OVEC"
                className="w-full rounded-lg border border-stone-300 px-3 py-2 text-sm focus:border-ovec-maroon focus:outline-none disabled:bg-stone-100"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-stone-700 mb-1">
                ขอบเขตเอกสารที่ให้ค้นหา
              </label>
              <select
                disabled={!canManage}
                value={scopeValue}
                onChange={(e) => setScopeValue(e.target.value)}
                required={isGroupScoped}
                className="w-full rounded-lg border border-stone-300 bg-white px-2.5 py-2 text-xs sm:text-sm focus:border-ovec-maroon focus:outline-none disabled:bg-stone-100"
              >
                {!isGroupScoped && (
                  <option value="">คลังความรู้ สอศ. ทั้งหมด</option>
                )}
                {groups.map((grp) => (
                  <optgroup key={grp.id} label={grp.name}>
                    <option value={`group:${grp.id}`}>
                      ทั้งกลุ่มหลัก: {grp.name}
                    </option>
                    {(grp.categories || []).map((cat) => (
                      <option key={cat.id} value={`cat:${cat.id}`}>
                        ↳ เฉพาะหมวด: {cat.name}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-stone-700 mb-1">
              ข้อความบอลลูนข้างตัว Mascot (เว้นว่างได้หากไม่ต้องการแสดง)
            </label>
            <input
              type="text"
              disabled={!canManage}
              value={bubblePrompt}
              onChange={(e) => setBubblePrompt(e.target.value)}
              placeholder="สงสัยเรื่องระเบียบ ถามน้อง OVEC ได้ครับ"
              className="w-full rounded-lg border border-stone-300 px-3 py-2 text-xs sm:text-sm focus:border-ovec-maroon focus:outline-none disabled:bg-stone-100"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-stone-700 mb-1">
              ข้อความทักทายเมื่อเปิดกล่องแชต *
            </label>
            <textarea
              rows={2}
              required
              disabled={!canManage}
              value={greetingMessage}
              onChange={(e) => setGreetingMessage(e.target.value)}
              className="w-full rounded-lg border border-stone-300 px-3 py-2 text-xs sm:text-sm focus:border-ovec-maroon focus:outline-none disabled:bg-stone-100"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-stone-700 mb-1">
              คำถามแนะนำเฉพาะระบบนี้ (บรรทัดละ 1 คำถาม สูงสุด 4 ข้อ)
            </label>
            <textarea
              rows={3}
              disabled={!canManage}
              value={samplesText}
              onChange={(e) => setSamplesText(e.target.value)}
              placeholder={"วงเงินการจัดซื้อจัดจ้างโดยวิธีเฉพาะเจาะจงกำหนดไว้เท่าใด\nการตรวจรับพัสดุต้องแต่งตั้งคณะกรรมการกี่คน"}
              className="w-full rounded-lg border border-stone-300 px-3 py-2 text-xs focus:border-ovec-maroon focus:outline-none disabled:bg-stone-100"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-stone-700 mb-1">
              โดเมนที่อนุญาตให้เรียกใช้งาน (Allowed Domains)
            </label>
            <input
              type="text"
              disabled={!canManage}
              value={allowedOrigins}
              onChange={(e) => setAllowedOrigins(e.target.value)}
              placeholder="* หรือ https://rms.npc.ac.th, *.npc.ac.th"
              className="w-full rounded-lg border border-stone-300 px-3 py-2 text-xs font-mono focus:border-ovec-maroon focus:outline-none disabled:bg-stone-100"
            />
            <p className="text-[11px] text-stone-500 mt-1">
              ใส่ <code className="text-stone-700">*</code> เพื่ออนุญาตทุกเว็บระหว่างทดสอบ หรือระบุโดเมนคั่นด้วยลูกน้ำ เช่น <code className="text-stone-700">*.npc.ac.th, https://ovec.go.th</code>
            </p>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-stone-700 mb-1">
                ตำแหน่ง Mascot บนหน้าจอ
              </label>
              <select
                disabled={!canManage}
                value={position}
                onChange={(e) => setPosition(e.target.value)}
                className="w-full rounded-lg border border-stone-300 bg-white px-2.5 py-2 text-xs focus:border-ovec-maroon focus:outline-none disabled:bg-stone-100"
              >
                <option value="bottom-right">มุมขวาล่าง (แนะนำ)</option>
                <option value="bottom-left">มุมซ้ายล่าง</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-stone-700 mb-1">
                จำกัดคำถาม (ครั้ง/นาที/IP)
              </label>
              <input
                type="number"
                min={3}
                max={120}
                disabled={!canManage}
                value={rateLimit}
                onChange={(e) => setRateLimit(e.target.value)}
                className="w-full rounded-lg border border-stone-300 px-3 py-2 text-xs tabular-nums focus:border-ovec-maroon focus:outline-none disabled:bg-stone-100"
              />
            </div>
          </div>

          <label className="inline-flex items-center gap-2 text-xs text-stone-700 cursor-pointer">
            <input
              type="checkbox"
              disabled={!canManage}
              checked={isActive}
              onChange={(e) => setIsActive(e.target.checked)}
              className="rounded border-stone-300 text-ovec-maroon focus:ring-ovec-maroon"
            />
            เปิดใช้งาน Widget นี้ทันที
          </label>

          <button
            type="submit"
            disabled={!canManage || saving}
            className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg bg-ovec-maroon hover:bg-ovec-dark disabled:bg-stone-300 text-white py-2.5 px-4 text-sm font-semibold transition-colors cursor-pointer disabled:cursor-not-allowed"
          >
            <Plus className="w-4 h-4 text-amber-300" strokeWidth={1.75} />
            {saving
              ? "กำลังบันทึก..."
              : editingId
              ? "บันทึกการแก้ไข Widget"
              : "สร้างโปรไฟล์ น้อง OVEC Widget"}
          </button>
        </form>

        {/* RIGHT COLUMN: Registered Widgets + Embed Code + Live Preview */}
        <div className="xl:col-span-7 space-y-4">
          <div className="rounded-2xl bg-white border border-stone-200 p-5 shadow-card space-y-4">
            <div className="flex items-center justify-between gap-2">
              <h4 className="text-sm sm:text-base font-semibold text-stone-900 flex items-center gap-2 tabular-nums">
                <Globe className="w-4 h-4 text-ovec-maroon" strokeWidth={1.75} />
                ระบบที่เชื่อมต่อทั้งหมด ({widgets.length} โปรไฟล์)
              </h4>
              <button
                type="button"
                onClick={loadWidgets}
                className="inline-flex items-center gap-1 rounded-lg border border-stone-200 px-2.5 py-1 text-xs font-medium text-stone-600 hover:bg-stone-50 transition-colors"
              >
                <RefreshCw className="w-3.5 h-3.5" strokeWidth={1.75} />
                รีเฟรช
              </button>
            </div>

            {loading ? (
              <div className="py-10 text-center text-xs text-stone-500">
                กำลังโหลดรายการ Widget...
              </div>
            ) : widgets.length === 0 ? (
              <div className="py-10 text-center text-xs text-stone-500 bg-stone-50 rounded-xl border border-dashed border-stone-200">
                ยังไม่มีโปรไฟล์ Widget — สร้างโปรไฟล์แรกจากแบบฟอร์มด้านซ้ายได้เลย
              </div>
            ) : (
              <div className="space-y-3.5">
                {widgets.map((w) => {
                  const snippet = buildEmbedSnippet(w.widget_key);
                  const isCopied = copiedKey === w.widget_key;

                  return (
                    <div
                      key={w.id}
                      className="rounded-xl border border-stone-200 bg-ovec-paper/70 p-4 space-y-3"
                    >
                      {/* Top Header Row */}
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span
                              className={`inline-flex items-center gap-1.5 text-[11px] font-medium ${
                                w.is_active ? "text-emerald-700" : "text-stone-500"
                              }`}
                            >
                              <span
                                className={`w-1.5 h-1.5 rounded-full ${
                                  w.is_active ? "bg-emerald-600" : "bg-stone-400"
                                }`}
                              />
                              {w.is_active ? "เปิดใช้งาน" : "ปิดชั่วคราว"}
                            </span>
                            <span className="text-stone-300">·</span>
                            <span className="text-[11px] text-ovec-maroon font-medium">
                              {w.scope_label}
                            </span>
                            <span className="text-stone-300">·</span>
                            <span className="text-[11px] text-stone-500 tabular-nums">
                              ถามแล้ว {w.total_queries.toLocaleString()} ครั้ง
                            </span>
                          </div>
                          <h5 className="text-sm font-semibold text-stone-900 mt-1">
                            {w.name}{" "}
                            <span className="text-xs font-normal text-stone-500">
                              ({w.mascot_name})
                            </span>
                          </h5>
                          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-stone-500 tabular-nums">
                            <span className="inline-flex items-center gap-1">
                              <ShieldCheck className="w-3 h-3 text-stone-400" strokeWidth={1.75} />
                              โดเมน: <code className="text-stone-700">{w.allowed_origins}</code>
                            </span>
                            <span>จำกัด {w.rate_limit_per_min} ครั้ง/นาที</span>
                            <span>
                              ตำแหน่ง: {w.position === "bottom-left" ? "ซ้ายล่าง" : "ขวาล่าง"}
                            </span>
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={() => setPreviewWidget(w)}
                            className="inline-flex items-center gap-1 rounded-lg bg-ovec-maroon hover:bg-ovec-dark text-white px-2.5 py-1 text-[11px] font-medium transition-colors"
                            title="ทดลองใช้งานผู้ช่วย น้อง OVEC จริง"
                          >
                            <Eye className="w-3.5 h-3.5 text-amber-300" strokeWidth={1.75} />
                            พรีวิว
                          </button>

                          {canManage && (
                            <>
                              <button
                                type="button"
                                onClick={() => startEdit(w)}
                                className="p-1.5 rounded-lg border border-stone-200 bg-white text-stone-600 hover:text-ovec-maroon transition-colors"
                                title="แก้ไขโปรไฟล์"
                              >
                                <Pencil className="w-3.5 h-3.5" strokeWidth={1.75} />
                              </button>
                              <button
                                type="button"
                                onClick={() => handleToggleActive(w)}
                                className="p-1.5 rounded-lg border border-stone-200 bg-white text-stone-600 hover:text-amber-700 transition-colors"
                                title={w.is_active ? "ปิดใช้งานชั่วคราว" : "เปิดใช้งาน"}
                              >
                                {w.is_active ? (
                                  <PauseCircle className="w-3.5 h-3.5" strokeWidth={1.75} />
                                ) : (
                                  <PlayCircle className="w-3.5 h-3.5 text-emerald-700" strokeWidth={1.75} />
                                )}
                              </button>
                              <button
                                type="button"
                                onClick={() => handleRotateKey(w)}
                                className="p-1.5 rounded-lg border border-stone-200 bg-white text-stone-600 hover:text-ovec-maroon transition-colors"
                                title="สร้าง Widget Key ใหม่"
                              >
                                <KeyRound className="w-3.5 h-3.5" strokeWidth={1.75} />
                              </button>
                              <button
                                type="button"
                                onClick={() => handleDelete(w)}
                                className="p-1.5 rounded-lg border border-rose-200 bg-rose-50/70 text-rose-700 hover:bg-rose-100 transition-colors"
                                title="ลบโปรไฟล์"
                              >
                                <Trash2 className="w-3.5 h-3.5" strokeWidth={1.75} />
                              </button>
                            </>
                          )}
                        </div>
                      </div>

                      {/* 1-Line Embed Code Box */}
                      <div className="rounded-lg bg-stone-900 text-stone-100 p-2.5 flex items-center justify-between gap-2">
                        <code className="text-[11px] font-mono break-all leading-relaxed text-amber-100/95 flex-1">
                          {snippet}
                        </code>
                        <button
                          type="button"
                          onClick={() => handleCopySnippet(w.widget_key)}
                          className="shrink-0 inline-flex items-center gap-1 rounded-md bg-white/10 hover:bg-white/20 border border-white/15 px-2.5 py-1 text-[11px] font-medium text-white transition-colors"
                        >
                          {isCopied ? (
                            <>
                              <Check className="w-3 h-3 text-emerald-300" strokeWidth={1.75} />
                              คัดลอกแล้ว
                            </>
                          ) : (
                            <>
                              <Copy className="w-3 h-3" strokeWidth={1.75} />
                              คัดลอกโค้ด
                            </>
                          )}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Live Interactive Preview Modal */}
      {previewWidget && (
        <div className="fixed inset-0 z-50 bg-stone-900/50 flex items-center justify-center p-4">
          <div className="w-full max-w-4xl rounded-2xl bg-white border border-stone-200 border-t-[3px] border-t-ovec-gold shadow-xl overflow-hidden flex flex-col max-h-[90vh]">
            <div className="px-5 py-3.5 bg-white border-b border-stone-200 flex items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="text-sm font-semibold text-stone-900 truncate">
                  ทดสอบพรีวิวจริง: {previewWidget.name} ({previewWidget.mascot_name})
                </div>
                <div className="text-[11px] text-stone-500">
                  {previewWidget.scope_label} · ลองพิมพ์คำถามเพื่อทดสอบการสืบค้นเฉพาะขอบเขตของระบบนี้ได้เลย
                </div>
              </div>
              <button
                type="button"
                onClick={() => setPreviewWidget(null)}
                className="p-1.5 rounded-lg text-stone-500 hover:bg-stone-100 hover:text-stone-900 transition-colors"
              >
                <X className="w-4 h-4" strokeWidth={1.75} />
              </button>
            </div>

            <div className="p-5 bg-ovec-cream/80 flex flex-col lg:flex-row items-center lg:items-stretch justify-center gap-6 overflow-y-auto">
              {/* Simulated External Page Floating Launcher */}
              <div className="w-full lg:w-72 rounded-xl bg-white border border-stone-200 p-4 flex flex-col justify-between gap-4">
                <div className="space-y-1.5">
                  <div className="text-xs font-semibold text-stone-800">
                    ตัวอย่างปุ่มลอยบนหน้าเว็บระบบอื่น
                  </div>
                  <p className="text-[11px] text-stone-500 leading-relaxed">
                    เมื่อนำโค้ดไปวาง น้อง OVEC จะลอยอยู่มุม{previewWidget.position === "bottom-left" ? "ซ้ายล่าง" : "ขวาล่าง"}ของหน้าจอโดยไม่กระทบ CSS เดิมของเว็บปลายทาง
                  </p>
                </div>

                <div className="rounded-xl bg-stone-100/80 border border-dashed border-stone-300 p-4 flex items-end justify-end gap-2.5 min-h-[160px]">
                  {previewWidget.bubble_prompt && (
                    <div className="rounded-xl bg-white border border-stone-200 border-t-2 border-t-ovec-gold px-3 py-2 text-[11px] text-stone-800 shadow-sm max-w-[165px] mb-2">
                      <div className="font-semibold text-ovec-maroon text-[10px]">
                        {previewWidget.mascot_name}
                      </div>
                      <div className="leading-snug mt-0.5">{previewWidget.bubble_prompt}</div>
                    </div>
                  )}
                  <div className="flex flex-col items-center shrink-0">
                    <img
                      src={mascotFullSrc}
                      alt={previewWidget.mascot_name}
                      className="w-16 h-auto drop-shadow-md select-none"
                    />
                    <span className="-mt-1.5 rounded-full ovec-header-gradient border border-ovec-gold px-2.5 py-0.5 text-[10px] font-semibold text-white">
                      {previewWidget.mascot_name}
                    </span>
                  </div>
                </div>
              </div>

              {/* Live Working Widget Iframe */}
              <div className="w-full sm:w-[392px] h-[540px] rounded-2xl overflow-hidden border border-stone-300 shadow-lg bg-ovec-cream shrink-0">
                <iframe
                  title={`Live preview ${previewWidget.name}`}
                  src={`${baseUrl}?mode=widget&key=${encodeURIComponent(
                    previewWidget.widget_key
                  )}&parent_origin=${encodeURIComponent(window.location.origin)}`}
                  className="w-full h-full border-0"
                />
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
