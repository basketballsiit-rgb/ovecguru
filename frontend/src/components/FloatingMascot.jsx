import { useEffect, useRef, useState } from "react";
import {
  BookOpen,
  ChevronDown,
  ChevronUp,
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
import { apiUrl, streamChatApi } from "../lib/api";
import { formatThaiDate } from "../lib/format";
import AnswerFeedbackBar from "./AnswerFeedbackBar";
import FormattedAnswer from "./FormattedAnswer";

const QUICK_PROMPTS = [
  "แนวทางการจัดการอาชีวศึกษาระบบทวิภาคีมีเกณฑ์อย่างไร",
  "ระเบียบการจัดซื้อจัดจ้างและบริหารพัสดุภาครัฐกำหนดไว้อย่างไร",
  "เกณฑ์การวัดและประเมินผลการเรียนระดับ ปวช. ปวส. เป็นอย่างไร",
];

export default function FloatingMascot({ categories = [] }) {
  const baseUrl = import.meta.env.BASE_URL || "/";
  const mascotFullSrc = `${baseUrl}assets/ovec-mascot.png`;
  const mascotAvatarSrc = `${baseUrl}assets/ovec-mascot-avatar.png`;

  const [isOpen, setIsOpen] = useState(false);
  const [bubbleVisible, setBubbleVisible] = useState(true);
  const [selectedCategoryId, setSelectedCategoryId] = useState("");
  const [messages, setMessages] = useState([]);
  const [input, setInput] = useState("");
  const [isStreaming, setIsStreaming] = useState(false);
  const [isListening, setIsListening] = useState(false);
  const [expandedCiteKey, setExpandedCiteKey] = useState(null);

  const abortRef = useRef(null);
  const recognitionRef = useRef(null);
  const endRef = useRef(null);

  useEffect(() => {
    if (isOpen) {
      endRef.current?.scrollIntoView({ behavior: "smooth" });
    }
  }, [messages, isOpen]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      recognitionRef.current?.stop?.();
    };
  }, []);

  const handleStop = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    setIsStreaming(false);
  };

  const handleReset = () => {
    handleStop();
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
    if (!question || isStreaming) return;

    setInput("");
    const userMsgId = `fu-${Date.now()}`;
    const botMsgId = `fb-${Date.now() + 1}`;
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
        traceStage: "น้อง OVEC กำลังค้นหาเอกสารอ้างอิง...",
        metadata: null,
        error: null,
      },
    ]);

    const controller = new AbortController();
    abortRef.current = controller;
    setIsStreaming(true);

    try {
      await streamChatApi({
        question,
        categoryId: selectedCategoryId ? Number(selectedCategoryId) : null,
        source: "floating_mascot",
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

  const hasSpeech =
    typeof window !== "undefined" &&
    Boolean(window.SpeechRecognition || window.webkitSpeechRecognition);

  return (
    <div
      className={`fixed ${
        isOpen ? "top-3 bottom-3 sm:top-4 sm:bottom-4" : "bottom-24 sm:bottom-5"
      } right-3 sm:right-5 z-50 flex flex-col justify-end items-end gap-2 pointer-events-none`}
    >
      {/* Floating Compact Chat Panel */}
      {isOpen && (
        <div
          role="dialog"
          aria-label="หน้าต่างผู้ช่วยด่วน น้อง OVEC"
          className="pointer-events-auto w-[calc(100vw-24px)] sm:w-[392px] flex-1 min-h-0 max-h-[560px] rounded-2xl bg-ovec-cream border border-stone-300 shadow-2xl flex flex-col overflow-hidden"
        >
          {/* Header */}
          <div className="ovec-header-gradient border-b-2 border-ovec-gold px-3.5 py-2.5 text-white flex items-center justify-between gap-2 shrink-0">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-9 h-9 rounded-full bg-white ring-2 ring-amber-400/90 p-0.5 shrink-0 overflow-hidden flex items-center justify-center">
                <img
                  src={mascotAvatarSrc}
                  alt="น้อง OVEC"
                  className="w-full h-full object-contain"
                />
              </div>
              <div className="min-w-0">
                <div className="text-sm font-semibold leading-tight truncate">
                  น้อง OVEC
                </div>
                <div className="text-[11px] text-rose-100/90 truncate">
                  ผู้ช่วยด่วน OVEC GUIDE (สอศ.)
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
              <button
                type="button"
                onClick={() => setIsOpen(false)}
                title="ปิดหน้าต่าง"
                className="p-1.5 rounded-lg text-rose-100 hover:bg-white/15 hover:text-white transition-colors"
              >
                <X className="w-4 h-4" strokeWidth={1.75} />
              </button>
            </div>
          </div>

          {/* Category Quick Scope */}
          <div className="bg-ovec-paper border-b border-stone-200 px-3 py-1.5 flex items-center gap-2 shrink-0">
            <span className="text-[11px] text-stone-500 shrink-0">หมวดหมู่:</span>
            <select
              value={selectedCategoryId}
              onChange={(e) => setSelectedCategoryId(e.target.value)}
              className="flex-1 min-w-0 rounded-md border border-stone-200 bg-white px-2 py-1 text-[11px] text-stone-800 focus:border-ovec-maroon focus:outline-none"
            >
              <option value="">คลังความรู้ สอศ. ทั้งหมด</option>
              {categories.map((cat) => (
                <option key={cat.id} value={cat.id}>
                  {cat.name}
                </option>
              ))}
            </select>
          </div>

          {/* Messages Body */}
          <div className="flex-1 min-h-0 overflow-y-auto px-3.5 py-3 space-y-3">
            {messages.length === 0 ? (
              <div className="space-y-3">
                <div className="rounded-xl bg-white border border-stone-200 border-t-[3px] border-t-ovec-gold p-3 shadow-card flex items-center gap-3">
                  <img
                    src={mascotFullSrc}
                    alt="น้อง OVEC"
                    className="w-14 h-auto shrink-0 select-none"
                  />
                  <div className="min-w-0 space-y-0.5">
                    <div className="text-xs font-semibold text-ovec-maroon">
                      สวัสดีครับ น้อง OVEC ยินดีให้บริการ
                    </div>
                    <p className="text-[11px] text-stone-600 leading-relaxed">
                      สอบถามระเบียบ ประกาศ และแนวปฏิบัติ สอศ. ได้ทันที พร้อมระบุเอกสารอ้างอิงและเปิดไฟล์ PDF ต้นฉบับครับ
                    </p>
                  </div>
                </div>

                <div className="space-y-1.5">
                  <div className="text-[11px] font-medium text-stone-500">
                    คำถามยอดนิยม
                  </div>
                  {QUICK_PROMPTS.map((q, idx) => (
                    <button
                      key={idx}
                      type="button"
                      onClick={() => sendQuestion(q)}
                      className="w-full text-left rounded-xl bg-white border border-stone-200 hover:border-ovec-maroon/50 hover:bg-ovec-paper px-3 py-2 text-xs text-stone-800 leading-snug transition-colors"
                    >
                      {q}
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              messages.map((msg) => {
                if (msg.role === "user") {
                  return (
                    <div key={msg.id} className="flex justify-end">
                      <div className="max-w-[85%] rounded-2xl rounded-tr-sm bg-ovec-maroon text-white px-3 py-2 text-xs leading-relaxed whitespace-pre-wrap">
                        {msg.content}
                      </div>
                    </div>
                  );
                }

                const citations = msg.metadata?.citations || [];

                return (
                  <div key={msg.id} className="flex items-start gap-2">
                    <div className="w-8 h-8 rounded-full bg-white border border-stone-200 p-0.5 shrink-0 overflow-hidden flex items-center justify-center mt-0.5">
                      <img
                        src={mascotAvatarSrc}
                        alt="น้อง OVEC"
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

                      <div className="rounded-2xl rounded-tl-sm bg-white border border-stone-200 px-3 py-2.5 shadow-card text-xs">
                        {msg.content ? (
                          <div className="[&_div]:text-xs [&_p]:text-xs [&_li]:text-xs [&_h4]:text-xs">
                            <FormattedAnswer
                              content={msg.content}
                              streaming={msg.streaming}
                            />
                          </div>
                        ) : msg.streaming ? (
                          <span className="text-xs text-stone-400">
                            กำลังเรียบเรียงคำตอบ...
                          </span>
                        ) : null}

                        {msg.error && (
                          <div className="mt-2 rounded-lg bg-rose-50 border border-rose-200 px-2.5 py-1.5 text-[11px] text-rose-800">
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

                      {citations.length > 0 && (
                        <div className="space-y-1.5">
                          {citations.map((cit) => {
                            const cKey = `${msg.id}-${cit.document_id}`;
                            const openCite = expandedCiteKey === cKey;
                            const matched = (cit.chunks || []).filter((c) => c.is_matched);

                            return (
                              <div
                                key={cit.document_id}
                                className="rounded-xl bg-white border border-stone-200 p-2 space-y-1.5"
                              >
                                <div className="flex items-start gap-1.5">
                                  <FileText
                                    className="w-3.5 h-3.5 text-ovec-maroon shrink-0 mt-0.5"
                                    strokeWidth={1.75}
                                  />
                                  <div className="min-w-0">
                                    <div className="text-[11px] font-semibold text-stone-900 leading-snug line-clamp-2">
                                      {cit.title}
                                    </div>
                                    <div className="text-[10px] text-stone-500 tabular-nums">
                                      {formatThaiDate(cit.effective_date)} · {cit.category_name}
                                    </div>
                                  </div>
                                </div>

                                <div className="flex flex-wrap items-center gap-1.5">
                                  {matched.length > 0 && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setExpandedCiteKey(openCite ? null : cKey)
                                      }
                                      className="inline-flex items-center gap-1 rounded-md border border-stone-200 bg-ovec-paper px-2 py-0.5 text-[11px] font-medium text-stone-700 hover:bg-stone-100 transition-colors"
                                    >
                                      {openCite ? (
                                        <ChevronUp className="w-3 h-3" />
                                      ) : (
                                        <ChevronDown className="w-3 h-3" />
                                      )}
                                      {openCite ? "ซ่อนข้ออ้างอิง" : "ดูข้ออ้างอิง"}
                                    </button>
                                  )}
                                  <a
                                    href={apiUrl(cit.file_url)}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="inline-flex items-center gap-1 rounded-md bg-ovec-maroon hover:bg-ovec-dark text-white px-2 py-0.5 text-[11px] font-medium transition-colors"
                                  >
                                    <BookOpen
                                      className="w-3 h-3 text-amber-300"
                                      strokeWidth={1.75}
                                    />
                                    เปิดไฟล์ PDF
                                  </a>
                                </div>

                                {openCite && matched.length > 0 && (
                                  <div className="space-y-1">
                                    {matched.slice(0, 2).map((ch) => (
                                      <div
                                        key={ch.chunk_id}
                                        className="rounded-lg bg-amber-50/90 border-l-[3px] border-ovec-gold p-2 text-[11px] text-stone-800 whitespace-pre-wrap leading-relaxed"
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
            <div ref={endRef} />
          </div>

          {/* Input Bar */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              sendQuestion(input);
            }}
            className="bg-white border-t border-stone-200 p-2.5 flex items-end gap-1.5 shrink-0"
          >
            {hasSpeech && (
              <button
                type="button"
                onClick={handleToggleVoice}
                title={isListening ? "หยุดฟัง" : "ถามด้วยเสียงภาษาไทย"}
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
              placeholder="พิมพ์คำถามถึงน้อง OVEC..."
              className="flex-1 resize-none rounded-lg border border-stone-300 bg-ovec-paper focus:bg-white px-3 py-2 text-xs text-stone-900 focus:border-ovec-maroon focus:outline-none max-h-24"
            />

            {isStreaming ? (
              <button
                type="button"
                onClick={handleStop}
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
          </form>
        </div>
      )}

      {/* Bottom-Right Floating Mascot Row */}
      <div className="shrink-0 flex items-end gap-2.5 pointer-events-none">
        {!isOpen && bubbleVisible && (
          <div
            role="button"
            tabIndex={0}
            onClick={() => setIsOpen(true)}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                setIsOpen(true);
              }
            }}
            className="pointer-events-auto hidden md:block relative max-w-[210px] rounded-xl bg-white border border-stone-200 border-t-[2.5px] border-t-ovec-gold px-3 py-2 pr-6 shadow-lg cursor-pointer hover:border-ovec-maroon/50 transition-colors mb-2"
          >
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setBubbleVisible(false);
              }}
              aria-label="ปิดข้อความทักทาย"
              className="absolute top-1 right-1 p-0.5 rounded text-stone-400 hover:text-stone-700 hover:bg-stone-100"
            >
              <X className="w-3 h-3" />
            </button>
            <div className="text-[11px] font-semibold text-ovec-maroon">น้อง OVEC</div>
            <div className="text-xs text-stone-700 leading-snug mt-0.5">
              มีข้อสงสัยเรื่องระเบียบ ถามน้อง OVEC ได้ครับ
            </div>
          </div>
        )}

        <button
          type="button"
          onClick={() => setIsOpen((v) => !v)}
          aria-label={isOpen ? "ปิดหน้าต่างน้อง OVEC" : "เปิดหน้าต่างสอบถาม น้อง OVEC"}
          className="pointer-events-auto group flex flex-col items-center focus:outline-none transition-transform duration-150 hover:-translate-y-1"
        >
          <img
            src={mascotFullSrc}
            alt="น้อง OVEC"
            draggable={false}
            className={`${
              isOpen ? "w-11 sm:w-[54px]" : "w-14 sm:w-[68px]"
            } h-auto select-none drop-shadow-[0_8px_14px_rgba(45,7,14,0.28)] transition-all duration-150`}
          />
          <span className="-mt-1.5 ovec-header-gradient border-[1.5px] border-ovec-gold text-white text-[11px] font-semibold px-2.5 py-0.5 rounded-full shadow-md whitespace-nowrap">
            {isOpen ? "ปิดหน้าต่าง" : "น้อง OVEC"}
          </span>
        </button>
      </div>
    </div>
  );
}
