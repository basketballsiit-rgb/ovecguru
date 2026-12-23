import { useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  BookOpen,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  FileText,
  Loader2,
  Mic,
  MicOff,
  RotateCcw,
  SearchCheck,
  SendHorizontal,
  Square,
  X,
} from "lucide-react";
import { apiUrl, fetchPublicWidgetConfigApi, streamWidgetChatApi } from "../lib/api";
import { formatThaiDate } from "../lib/format";
import AnswerFeedbackBar from "./AnswerFeedbackBar";
import FormattedAnswer from "./FormattedAnswer";

export default function WidgetChat({ widgetKey, parentOrigin = "" }) {
  const baseUrl = import.meta.env.BASE_URL || "/";
  const mascotFullSrc = `${baseUrl}assets/ovec-mascot.png`;
  const mascotAvatarSrc = `${baseUrl}assets/ovec-mascot-avatar.png`;

  const [config, setConfig] = useState(null);
  const [configError, setConfigError] = useState("");
  const [loadingConfig, setLoadingConfig] = useState(true);

  const [messages, setMessages] = useState([]);
  const [input, setInput] = useState("");
  const [isStreaming, setIsStreaming] = useState(false);
  const [isListening, setIsListening] = useState(false);
  const [expandedCiteKey, setExpandedCiteKey] = useState(null);

  const abortRef = useRef(null);
  const recognitionRef = useRef(null);
  const messagesEndRef = useRef(null);

  useEffect(() => {
    let cancelled = false;
    setLoadingConfig(true);
    setConfigError("");

    fetchPublicWidgetConfigApi(widgetKey, parentOrigin)
      .then((data) => {
        if (!cancelled) setConfig(data);
      })
      .catch((err) => {
        if (!cancelled) {
          setConfigError(err.message || "ไม่สามารถโหลดข้อมูลผู้ช่วย น้อง OVEC ได้");
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingConfig(false);
      });

    return () => {
      cancelled = true;
    };
  }, [widgetKey, parentOrigin]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  const handleCloseParent = () => {
    if (window.parent && window.parent !== window) {
      window.parent.postMessage({ type: "ovec-widget-close" }, "*");
    }
  };

  const handleStopStreaming = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    setIsStreaming(false);
  };

  const handleReset = () => {
    handleStopStreaming();
    setMessages([]);
    setExpandedCiteKey(null);
  };

  const handleToggleVoice = () => {
    const SpeechRecognition =
      window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRecognition) return;

    if (isListening && recognitionRef.current) {
      recognitionRef.current.stop();
      setIsListening(false);
      return;
    }

    const recognition = new SpeechRecognition();
    recognition.lang = "th-TH";
    recognition.interimResults = true;
    recognition.continuous = false;

    recognition.onstart = () => setIsListening(true);
    recognition.onend = () => setIsListening(false);
    recognition.onerror = () => setIsListening(false);
    recognition.onresult = (event) => {
      let transcript = "";
      for (let i = 0; i < event.results.length; i += 1) {
        transcript += event.results[i][0].transcript;
      }
      setInput(transcript);
    };

    recognitionRef.current = recognition;
    recognition.start();
  };

  const sendQuestion = async (rawText) => {
    const question = (rawText ?? input).trim();
    if (!question || isStreaming || !config) return;

    setInput("");
    const userMsgId = `u-${Date.now()}`;
    const botMsgId = `b-${Date.now() + 1}`;
    const mascotLabel = config.mascot_name || "น้อง OVEC";
    const recentHistory = messages
      .filter((m) => !m.streaming && (m.role === "user" || m.role === "assistant") && m.content?.trim())
      .slice(-4)
      .map((m) => ({ role: m.role, content: m.content.trim().slice(0, 600) }));

    setMessages((prev) => [
      ...prev,
      { id: userMsgId, role: "user", content: question },
      {
        id: botMsgId,
        role: "assistant",
        content: "",
        streaming: true,
        traceStage: `${mascotLabel} กำลังสืบค้นเอกสารอ้างอิง...`,
        metadata: null,
        error: null,
      },
    ]);

    const controller = new AbortController();
    abortRef.current = controller;
    setIsStreaming(true);

    try {
      await streamWidgetChatApi({
        widgetKey,
        question,
        parentOrigin,
        history: recentHistory,
        signal: controller.signal,
        onMetadata: (meta) => {
          setMessages((prev) =>
            prev.map((m) =>
              m.id === botMsgId
                ? {
                    ...m,
                    metadata: meta,
                    traceStage: meta.grounded
                      ? meta.verified_qa_matched
                        ? meta.citations?.length > 0
                          ? `พบคำตอบรับรอง สอศ. + เอกสาร ${meta.citations.length} ฉบับ`
                          : "พบคำตอบรับรองโดยผู้เชี่ยวชาญ สอศ."
                        : `พบเอกสารอ้างอิง ${meta.citations?.length || 0} ฉบับ`
                      : "ไม่พบเอกสารตรงตามเกณฑ์ • บันทึก Knowledge Gap แล้ว",
                  }
                : m
            )
          );
        },
        onToken: (delta) => {
          setMessages((prev) =>
            prev.map((m) =>
              m.id === botMsgId
                ? { ...m, content: (m.content || "") + delta }
                : m
            )
          );
        },
        onError: (errMsg) => {
          setMessages((prev) =>
            prev.map((m) =>
              m.id === botMsgId ? { ...m, error: errMsg, streaming: false } : m
            )
          );
        },
        onDone: (donePayload) => {
          setMessages((prev) =>
            prev.map((m) =>
              m.id === botMsgId
                ? {
                    ...m,
                    streaming: false,
                    queryLogId: donePayload?.query_log_id || m.queryLogId || null,
                  }
                : m
            )
          );
        },
      });
    } catch (err) {
      if (err.name !== "AbortError") {
        setMessages((prev) =>
          prev.map((m) =>
            m.id === botMsgId
              ? {
                  ...m,
                  streaming: false,
                  traceStage: "เชื่อมต่อไม่สำเร็จ",
                  error: err.message || "ไม่สามารถติดต่อผู้ช่วย น้อง OVEC ได้",
                }
              : m
          )
        );
      } else {
        setMessages((prev) =>
          prev.map((m) => (m.id === botMsgId ? { ...m, streaming: false } : m))
        );
      }
    } finally {
      abortRef.current = null;
      setIsStreaming(false);
    }
  };

  if (loadingConfig) {
    return (
      <div className="h-screen w-screen bg-ovec-cream flex flex-col items-center justify-center gap-2 text-stone-600 p-6">
        <Loader2 className="w-6 h-6 text-ovec-maroon animate-spin" />
        <span className="text-xs font-medium">กำลังเรียกผู้ช่วย น้อง OVEC...</span>
      </div>
    );
  }

  if (configError || !config) {
    return (
      <div className="h-screen w-screen bg-ovec-cream flex flex-col items-center justify-center p-6 text-center gap-3">
        <div className="w-12 h-12 rounded-full bg-rose-50 border border-rose-200 flex items-center justify-center text-ovec-maroon">
          <AlertTriangle className="w-6 h-6" strokeWidth={1.75} />
        </div>
        <div className="text-sm font-semibold text-stone-900">
          ไม่สามารถเปิดผู้ช่วย น้อง OVEC ได้
        </div>
        <p className="text-xs text-stone-600 max-w-xs leading-relaxed">
          {configError || "ไม่พบโปรไฟล์ Widget หรือถูกปิดใช้งาน"}
        </p>
      </div>
    );
  }

  const mascotName = config.mascot_name || "น้อง OVEC";
  const hasSpeech =
    typeof window !== "undefined" &&
    Boolean(window.SpeechRecognition || window.webkitSpeechRecognition);

  return (
    <div className="h-screen w-screen flex flex-col bg-ovec-cream text-stone-800 overflow-hidden">
      {/* Compact OVEC Header */}
      <header className="ovec-header-gradient border-b-2 border-ovec-gold px-3.5 py-2.5 text-white flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-10 h-10 rounded-full bg-white ring-2 ring-amber-400/90 p-0.5 shrink-0 overflow-hidden flex items-center justify-center">
            <img
              src={mascotAvatarSrc}
              alt={mascotName}
              className="w-full h-full object-contain"
            />
          </div>
          <div className="min-w-0">
            <div className="text-sm font-semibold leading-tight truncate">
              {mascotName}
            </div>
            <div className="text-[11px] text-rose-100/90 truncate">
              {config.name}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={handleReset}
            title="เริ่มบทสนทนาใหม่"
            className="p-1.5 rounded-lg text-rose-100 hover:bg-white/15 hover:text-white transition-colors"
          >
            <RotateCcw className="w-4 h-4" strokeWidth={1.75} />
          </button>
          <a
            href={baseUrl}
            target="_blank"
            rel="noopener noreferrer"
            title="เปิด OVEC GUIDE แบบเต็มหน้าจอ"
            className="p-1.5 rounded-lg text-rose-100 hover:bg-white/15 hover:text-white transition-colors"
          >
            <ExternalLink className="w-4 h-4" strokeWidth={1.75} />
          </a>
          {window.parent && window.parent !== window && (
            <button
              type="button"
              onClick={handleCloseParent}
              title="ปิดหน้าต่าง"
              className="p-1.5 rounded-lg text-rose-100 hover:bg-white/15 hover:text-white transition-colors"
            >
              <X className="w-4 h-4" strokeWidth={1.75} />
            </button>
          )}
        </div>
      </header>

      {/* Scope Bar */}
      <div className="bg-ovec-paper border-b border-stone-200 px-3.5 py-1.5 flex items-center justify-between gap-2 text-[11px] text-stone-600 shrink-0">
        <span className="truncate">
          ขอบเขตข้อมูล: <strong className="font-semibold text-ovec-maroon">{config.scope_label}</strong>
        </span>
        <span className="inline-flex items-center gap-1 text-emerald-700 font-medium shrink-0">
          <span className="w-1.5 h-1.5 rounded-full bg-emerald-600" />
          พร้อมตอบ
        </span>
      </div>

      {/* Scrollable Chat Body */}
      <div className="flex-1 overflow-y-auto px-3.5 py-3.5 space-y-3.5">
        {messages.length === 0 ? (
          <div className="space-y-3.5">
            {/* Mascot Welcome Card */}
            <div className="rounded-xl bg-white border border-stone-200 border-t-[3px] border-t-ovec-gold p-3.5 shadow-card flex items-center gap-3">
              <img
                src={mascotFullSrc}
                alt={mascotName}
                className="w-16 h-auto shrink-0 select-none drop-shadow-sm"
              />
              <div className="min-w-0 space-y-1">
                <div className="text-xs font-semibold text-ovec-maroon">
                  {mascotName} • OVEC GUIDE
                </div>
                <p className="text-xs text-stone-700 leading-relaxed">
                  {config.greeting_message}
                </p>
              </div>
            </div>

            {/* Tailored Sample Questions */}
            {config.sample_questions?.length > 0 && (
              <div className="space-y-1.5">
                <div className="text-[11px] font-medium text-stone-500 px-0.5">
                  คำถามแนะนำสำหรับระบบนี้
                </div>
                <div className="space-y-1.5">
                  {config.sample_questions.map((q, idx) => (
                    <button
                      key={idx}
                      type="button"
                      onClick={() => sendQuestion(q)}
                      className="w-full text-left rounded-xl bg-white border border-stone-200 hover:border-ovec-maroon/50 hover:bg-ovec-paper px-3 py-2.5 text-xs text-stone-800 leading-snug transition-colors"
                    >
                      {q}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        ) : (
          messages.map((msg) => {
            if (msg.role === "user") {
              return (
                <div key={msg.id} className="flex justify-end">
                  <div className="max-w-[85%] rounded-2xl rounded-tr-sm bg-ovec-maroon text-white px-3.5 py-2 text-xs leading-relaxed whitespace-pre-wrap">
                    {msg.content}
                  </div>
                </div>
              );
            }

            const citations = msg.metadata?.citations || [];
            const isGap = msg.metadata && msg.metadata.grounded === false;

            return (
              <div key={msg.id} className="flex items-start gap-2">
                <div className="w-8 h-8 rounded-full bg-white border border-stone-200 p-0.5 shrink-0 overflow-hidden flex items-center justify-center mt-0.5">
                  <img
                    src={mascotAvatarSrc}
                    alt={mascotName}
                    className="w-full h-full object-contain"
                  />
                </div>

                <div className="flex-1 min-w-0 space-y-2">
                  {msg.traceStage && (
                    <div className="inline-flex items-center gap-1.5 text-[11px] text-stone-500">
                      {msg.streaming ? (
                        <Loader2 className="w-3 h-3 text-ovec-maroon animate-spin shrink-0" />
                      ) : (
                        <SearchCheck
                          className="w-3 h-3 text-emerald-700 shrink-0"
                          strokeWidth={1.75}
                        />
                      )}
                      <span>{msg.traceStage}</span>
                    </div>
                  )}

                  <div className="rounded-2xl rounded-tl-sm bg-white border border-stone-200 px-3.5 py-2.5 shadow-card text-xs">
                    {msg.content ? (
                      <div className="[&_div]:text-xs [&_p]:text-xs [&_li]:text-xs [&_h4]:text-xs">
                        <FormattedAnswer content={msg.content} streaming={msg.streaming} />
                      </div>
                    ) : msg.streaming ? (
                      <span className="text-xs text-stone-400">กำลังเรียบเรียงคำตอบ...</span>
                    ) : null}

                    {msg.error && (
                      <div className="mt-2 rounded-lg bg-rose-50 border border-rose-200 px-2.5 py-2 text-[11px] text-rose-800">
                        {msg.error}
                      </div>
                    )}

                    {!msg.streaming && (
                      <AnswerFeedbackBar
                        queryLogId={msg.queryLogId}
                        answerText={msg.content}
                        compact
                        verifiedMatched={Boolean(msg.metadata?.verified_qa_matched)}
                        verifiedReference={msg.metadata?.verified_qa_reference || ""}
                      />
                    )}
                  </div>

                  {isGap && (
                    <div className="rounded-lg bg-amber-50/80 border border-amber-200 px-2.5 py-1.5 text-[11px] text-amber-950">
                      บันทึกคำถามเข้าสู่รายการ Knowledge Gap แล้ว เพื่อให้ สอศ. เพิ่มเอกสารอ้างอิงครับ
                    </div>
                  )}

                  {/* Compact Citations List inside Widget */}
                  {citations.length > 0 && (
                    <div className="space-y-1.5">
                      <div className="text-[11px] font-semibold text-stone-600">
                        เอกสารอ้างอิง ({citations.length} ฉบับ)
                      </div>
                      {citations.map((cit) => {
                        const cKey = `${msg.id}-${cit.document_id}`;
                        const isOpen = expandedCiteKey === cKey;
                        const matchedChunks = (cit.chunks || []).filter((c) => c.is_matched);

                        return (
                          <div
                            key={cit.document_id}
                            className="rounded-xl bg-white border border-stone-200 p-2.5 space-y-1.5"
                          >
                            <div className="flex items-start justify-between gap-2">
                              <div className="flex items-start gap-1.5 min-w-0">
                                <FileText
                                  className="w-3.5 h-3.5 text-ovec-maroon shrink-0 mt-0.5"
                                  strokeWidth={1.75}
                                />
                                <div className="min-w-0">
                                  <div className="text-[11px] font-semibold text-stone-900 leading-snug line-clamp-2">
                                    {cit.title}
                                  </div>
                                  <div className="text-[10px] text-stone-500 mt-0.5 tabular-nums">
                                    {formatThaiDate(cit.effective_date)} · {cit.category_name}
                                  </div>
                                </div>
                              </div>
                            </div>

                            <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                              {matchedChunks.length > 0 && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setExpandedCiteKey(isOpen ? null : cKey)
                                  }
                                  className="inline-flex items-center gap-1 rounded-md border border-stone-200 bg-ovec-paper hover:bg-stone-100 px-2 py-0.5 text-[11px] font-medium text-stone-700 transition-colors"
                                >
                                  {isOpen ? (
                                    <ChevronUp className="w-3 h-3" />
                                  ) : (
                                    <ChevronDown className="w-3 h-3" />
                                  )}
                                  {isOpen ? "ซ่อนข้อความอ้างอิง" : "ดูข้อความอ้างอิง"}
                                </button>
                              )}
                              <a
                                href={apiUrl(cit.file_url)}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 rounded-md bg-ovec-maroon hover:bg-ovec-dark text-white px-2 py-0.5 text-[11px] font-medium transition-colors"
                              >
                                <BookOpen className="w-3 h-3 text-amber-300" strokeWidth={1.75} />
                                เปิดไฟล์ PDF
                              </a>
                            </div>

                            {isOpen && matchedChunks.length > 0 && (
                              <div className="mt-1.5 space-y-1.5">
                                {matchedChunks.slice(0, 2).map((ch) => (
                                  <div
                                    key={ch.chunk_id}
                                    className="rounded-lg bg-amber-50/90 border-l-[3px] border-ovec-gold p-2 text-[11px] text-stone-800 leading-relaxed whitespace-pre-wrap"
                                  >
                                    {ch.clause_heading && (
                                      <div className="font-semibold text-amber-950 mb-0.5">
                                        {ch.clause_heading}
                                      </div>
                                    )}
                                    {ch.content_text}
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
            );
          })
        )}
        <div ref={messagesEndRef} />
      </div>

      {/* Compact Composer Footer */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          sendQuestion(input);
        }}
        className="bg-white border-t border-stone-200 p-2.5 space-y-1.5 shrink-0"
      >
        <div className="flex items-end gap-1.5">
          {hasSpeech && (
            <button
              type="button"
              onClick={handleToggleVoice}
              title={isListening ? "หยุดฟังเสียง" : "ถามด้วยเสียงภาษาไทย"}
              className={`p-2 rounded-lg border transition-colors shrink-0 ${
                isListening
                  ? "bg-rose-50 border-ovec-maroon text-ovec-maroon"
                  : "bg-ovec-paper border-stone-200 text-stone-600 hover:text-ovec-maroon"
              }`}
            >
              {isListening ? (
                <MicOff className="w-4 h-4" strokeWidth={1.75} />
              ) : (
                <Mic className="w-4 h-4" strokeWidth={1.75} />
              )}
            </button>
          )}

          <textarea
            rows={1}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                sendQuestion(input);
              }
            }}
            placeholder={`พิมพ์คำถามถึง${mascotName}...`}
            className="flex-1 resize-none rounded-lg border border-stone-300 bg-ovec-paper focus:bg-white px-3 py-2 text-xs text-stone-900 focus:border-ovec-maroon focus:outline-none max-h-24"
          />

          {isStreaming ? (
            <button
              type="button"
              onClick={handleStopStreaming}
              title="หยุดสร้างคำตอบ"
              className="p-2 rounded-lg bg-stone-800 hover:bg-stone-900 text-white transition-colors shrink-0"
            >
              <Square className="w-4 h-4" strokeWidth={1.75} />
            </button>
          ) : (
            <button
              type="submit"
              disabled={!input.trim()}
              title="ส่งคำถาม"
              className="p-2 rounded-lg bg-ovec-maroon hover:bg-ovec-dark disabled:bg-stone-300 text-white transition-colors shrink-0"
            >
              <SendHorizontal className="w-4 h-4" strokeWidth={1.75} />
            </button>
          )}
        </div>
        <div className="text-[10px] text-center text-stone-400">
          ขับเคลื่อนโดย OVEC GUIDE · ตอบจากเอกสารอ้างอิง สอศ. เท่านั้น
        </div>
      </form>
    </div>
  );
}
