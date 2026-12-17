/**
 * OVEC GUIDE — Embeddable 'น้อง OVEC' Mascot Chat Widget Loader
 * Usage on any external website (HTML, PHP, WordPress, Laravel, React, .NET):
 *   <script src="https://service.npc.ac.th/ovec_guru/widget.js" data-widget-key="wk_xxxx" async></script>
 *
 * Isolates all styles via Shadow DOM + iframe so host-page CSS is never affected.
 */
(function () {
  "use strict";

  if (window.__OVEC_GUIDE_WIDGET_LOADED__) return;

  var scriptEl =
    document.currentScript ||
    (function () {
      var scripts = document.getElementsByTagName("script");
      for (var i = scripts.length - 1; i >= 0; i--) {
        if (scripts[i].src && scripts[i].src.indexOf("widget.js") !== -1) {
          return scripts[i];
        }
      }
      return null;
    })();

  if (!scriptEl) return;

  var widgetKey = (scriptEl.getAttribute("data-widget-key") || "").trim();
  if (!widgetKey) {
    console.warn("[OVEC GUIDE] Missing data-widget-key attribute on widget.js script tag.");
    return;
  }

  var overridePosition = (scriptEl.getAttribute("data-position") || "").trim();
  var scriptUrl;
  try {
    scriptUrl = new URL(scriptEl.src, window.location.href);
  } catch (e) {
    return;
  }

  // Derive base path e.g. "https://service.npc.ac.th/ovec_guru/"
  var baseUrl = scriptUrl.origin + scriptUrl.pathname.replace(/widget\.js(?:\?.*)?$/i, "");
  if (baseUrl.charAt(baseUrl.length - 1) !== "/") baseUrl += "/";

  var parentOrigin = window.location.origin || "";
  var configEndpoint =
    baseUrl +
    "api/widget/config/" +
    encodeURIComponent(widgetKey) +
    "?parent_origin=" +
    encodeURIComponent(parentOrigin);

  window.__OVEC_GUIDE_WIDGET_LOADED__ = true;

  function mountWidget(cfg) {
    var position =
      overridePosition === "bottom-left" || overridePosition === "bottom-right"
        ? overridePosition
        : cfg.position === "bottom-left"
        ? "bottom-left"
        : "bottom-right";

    var isLeft = position === "bottom-left";
    var mascotName = cfg.mascot_name || "น้อง OVEC";
    var bubblePrompt = cfg.bubble_prompt || "สงสัยเรื่องระเบียบ ถามน้อง OVEC ได้ครับ";
    var mascotImgUrl = baseUrl + "assets/ovec-mascot.png";
    var iframeSrc =
      baseUrl +
      "?mode=widget&key=" +
      encodeURIComponent(widgetKey) +
      "&parent_origin=" +
      encodeURIComponent(parentOrigin);

    var host = document.createElement("div");
    host.id = "ovec-guide-widget-root";
    host.style.position = "fixed";
    host.style.zIndex = "2147483000";
    host.style.bottom = "18px";
    host.style[isLeft ? "left" : "right"] = "18px";
    host.style.pointerEvents = "none";

    var shadow = host.attachShadow ? host.attachShadow({ mode: "open" }) : host;

    var style = document.createElement("style");
    style.textContent =
      "*, *::before, *::after { box-sizing: border-box; font-family: 'IBM Plex Sans Thai', 'Segoe UI', Tahoma, sans-serif; }" +
      ".ovec-wrap { position: relative; height: 100%; display: flex; flex-direction: column; justify-content: flex-end; align-items: " +
      (isLeft ? "flex-start" : "flex-end") +
      "; gap: 8px; pointer-events: none; }" +
      ".ovec-panel { pointer-events: auto; width: 392px; max-width: calc(100vw - 24px); flex: 1 1 auto; min-height: 0; max-height: 580px; height: 100%; " +
      "border-radius: 18px; overflow: hidden; background: #faf7f2; border: 1px solid #d6d3d1; " +
      "box-shadow: 0 20px 50px -12px rgba(45, 7, 14, 0.32), 0 4px 12px rgba(0, 0, 0, 0.08); " +
      "display: none; transform-origin: " +
      (isLeft ? "bottom left" : "bottom right") +
      "; }" +
      ".ovec-panel.open { display: block; animation: ovecPop 180ms cubic-bezier(0.22, 1, 0.36, 1); }" +
      "@keyframes ovecPop { from { opacity: 0; transform: translateY(10px) scale(0.97); } to { opacity: 1; transform: translateY(0) scale(1); } }" +
      ".ovec-iframe { width: 100%; height: 100%; border: 0; display: block; background: #faf7f2; }" +
      ".ovec-launcher-row { flex-shrink: 0; display: flex; align-items: flex-end; gap: 10px; flex-direction: " +
      (isLeft ? "row-reverse" : "row") +
      "; pointer-events: none; }" +
      ".ovec-bubble { pointer-events: auto; position: relative; max-width: 224px; background: #ffffff; color: #1c1917; " +
      "border: 1px solid #e7e5e4; border-top: 2.5px solid #f59e0b; border-radius: 14px; " +
      "padding: 9px 26px 9px 12px; font-size: 13px; line-height: 1.45; cursor: pointer; " +
      "box-shadow: 0 10px 26px -8px rgba(45, 7, 14, 0.22); transition: transform 160ms ease, border-color 160ms ease; margin-bottom: 10px; }" +
      ".ovec-bubble:hover { transform: translateY(-2px); border-color: #7c1121; }" +
      ".ovec-bubble-title { font-size: 11px; font-weight: 700; color: #7c1121; margin-bottom: 2px; }" +
      ".ovec-bubble-close { position: absolute; top: 5px; right: 6px; width: 18px; height: 18px; border: 0; background: transparent; " +
      "color: #78716c; font-size: 14px; line-height: 1; cursor: pointer; border-radius: 4px; display: flex; align-items: center; justify-content: center; }" +
      ".ovec-bubble-close:hover { background: #f5f5f4; color: #1c1917; }" +
      ".ovec-btn { pointer-events: auto; position: relative; border: 0; background: transparent; padding: 0; cursor: pointer; " +
      "display: flex; flex-direction: column; align-items: center; outline: none; transition: transform 180ms ease; }" +
      ".ovec-btn:hover { transform: translateY(-4px); }" +
      ".ovec-btn:focus-visible { outline: 2px solid #f59e0b; outline-offset: 4px; border-radius: 14px; }" +
      ".ovec-mascot-img { width: 68px; height: auto; display: block; filter: drop-shadow(0 8px 14px rgba(45, 7, 14, 0.28)); user-select: none; transition: width 150ms ease; }" +
      ".ovec-wrap.is-open .ovec-mascot-img { width: 54px; }" +
      ".ovec-badge { margin-top: -6px; background: linear-gradient(135deg, #4d0712 0%, #7c1121 60%, #98182b 100%); " +
      "color: #ffffff; border: 1.5px solid #f59e0b; border-radius: 999px; padding: 2px 10px; font-size: 11px; font-weight: 600; " +
      "letter-spacing: 0.01em; white-space: nowrap; box-shadow: 0 4px 10px rgba(77, 7, 18, 0.25); }" +
      "@media (max-width: 480px) { .ovec-panel { width: calc(100vw - 16px); max-height: none; } .ovec-bubble { display: none; } }";

    var wrap = document.createElement("div");
    wrap.className = "ovec-wrap";

    var panel = document.createElement("div");
    panel.className = "ovec-panel";

    var iframeLoaded = false;
    var iframe = document.createElement("iframe");
    iframe.className = "ovec-iframe";
    iframe.title = mascotName + " — OVEC GUIDE";
    iframe.setAttribute("allow", "microphone; clipboard-write");
    panel.appendChild(iframe);

    var launcherRow = document.createElement("div");
    launcherRow.className = "ovec-launcher-row";

    var bubble = null;
    var bubbleDismissed = false;
    if (bubblePrompt) {
      bubble = document.createElement("div");
      bubble.className = "ovec-bubble";
      bubble.setAttribute("role", "button");
      bubble.setAttribute("tabindex", "0");

      var bTitle = document.createElement("div");
      bTitle.className = "ovec-bubble-title";
      bTitle.textContent = mascotName;

      var bText = document.createElement("div");
      bText.textContent = bubblePrompt;

      var bClose = document.createElement("button");
      bClose.type = "button";
      bClose.className = "ovec-bubble-close";
      bClose.setAttribute("aria-label", "ปิดข้อความทักทาย");
      bClose.textContent = "×";
      bClose.addEventListener("click", function (ev) {
        ev.stopPropagation();
        bubbleDismissed = true;
        bubble.style.display = "none";
      });

      bubble.appendChild(bTitle);
      bubble.appendChild(bText);
      bubble.appendChild(bClose);
      bubble.addEventListener("click", function () {
        openPanel();
      });
      launcherRow.appendChild(bubble);
    }

    var btn = document.createElement("button");
    btn.type = "button";
    btn.className = "ovec-btn";
    btn.setAttribute("aria-label", "เปิดหน้าต่างสอบถาม " + mascotName);

    var img = document.createElement("img");
    img.className = "ovec-mascot-img";
    img.src = mascotImgUrl;
    img.alt = mascotName;
    img.draggable = false;

    var badge = document.createElement("span");
    badge.className = "ovec-badge";
    badge.textContent = mascotName;

    btn.appendChild(img);
    btn.appendChild(badge);
    launcherRow.appendChild(btn);

    wrap.appendChild(panel);
    wrap.appendChild(launcherRow);
    shadow.appendChild(style);
    shadow.appendChild(wrap);

    var isOpen = false;

    function openPanel() {
      if (!iframeLoaded) {
        iframe.src = iframeSrc;
        iframeLoaded = true;
      }
      isOpen = true;
      host.style.top = "14px";
      host.style.bottom = "14px";
      wrap.classList.add("is-open");
      panel.classList.add("open");
      if (bubble) bubble.style.display = "none";
      badge.textContent = "ปิดหน้าต่าง";
    }

    function closePanel() {
      isOpen = false;
      host.style.top = "auto";
      host.style.bottom = "18px";
      wrap.classList.remove("is-open");
      panel.classList.remove("open");
      if (bubble && !bubbleDismissed) bubble.style.display = "block";
      badge.textContent = mascotName;
    }

    function togglePanel() {
      if (isOpen) closePanel();
      else openPanel();
    }

    btn.addEventListener("click", togglePanel);

    window.addEventListener("message", function (event) {
      if (!event || !event.data) return;
      if (event.data.type === "ovec-widget-close") {
        closePanel();
      }
    });

    window.OvecGuideWidget = {
      open: openPanel,
      close: closePanel,
      toggle: togglePanel,
    };

    document.body.appendChild(host);
  }

  function init() {
    fetch(configEndpoint, { method: "GET", mode: "cors", credentials: "omit" })
      .then(function (res) {
        if (!res.ok) throw new Error("Widget config status " + res.status);
        return res.json();
      })
      .then(function (cfg) {
        if (cfg && cfg.is_active) {
          mountWidget(cfg);
        }
      })
      .catch(function (err) {
        console.warn("[OVEC GUIDE] Widget unavailable:", err && err.message ? err.message : err);
      });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
