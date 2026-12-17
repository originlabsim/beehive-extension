// Adds a "Try-On" button to product photos and opens the floating try-on panel.
// Two modes, same file:
//  - Chrome extension content script: finds product photos on any shop; the panel is an
//    extension page, and the Beehive key comes from the extension's settings.
//    No buttons appear until a Beehive key is saved there.
//  - Embed script for retailers (Beehive serves this same file as /embed/tryon.js):
//      <script src="https://www.originlabs.im/embed/tryon.js" data-key="pk_live_..." async></script>
//    Mark product photos with data-beehive-tryon (optional: data-beehive-title,
//    data-beehive-src for a larger image); without marks it finds photos itself.
(() => {
  if (window.top !== window || window.__beehiveTryOn) return;
  window.__beehiveTryOn = true;

  const IS_EXT = !!(typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.id);
  const SCRIPT = IS_EXT ? null : (document.currentScript ||
    Array.from(document.scripts).find((s) => /\/embed\/tryon\.js/.test(s.src)));
  const BASE = IS_EXT ? chrome.runtime.getURL("") : new URL("./", SCRIPT ? SCRIPT.src : location.href).href;
  const PANEL_URL = BASE + "panel.html";
  const SITE_KEY = SCRIPT ? (SCRIPT.dataset.key || "") : "";
  const SELECTOR = SCRIPT ? (SCRIPT.dataset.selector || "") : "";
  // Button label (data-button-text), plain text only.
  const BUTTON_TEXT = ((SCRIPT && SCRIPT.dataset.buttonText) || "Try-On").slice(0, 24)
    .replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  // Per-session time limit for the embed: 30 seconds unless data-session-seconds sets another.
  const SESSION_SECONDS = SCRIPT ? (parseInt(SCRIPT.dataset.sessionSeconds, 10) || 30) : 0;

  const MIN_W = 140, MIN_H = 170, MIN_NATURAL = 200;
  // 4:3 shows ~77% of the model's 960x552 frame; a tall panel would crop it to a close-up.
  const PANEL_W = 440, PANEL_H = 330;
  let enabled = !IS_EXT; // the extension waits for a key and the per-site switch
  let panel = null;

  // ---------- product photo detection ----------
  function bestSrc(img) {
    let best = img.currentSrc || img.src || "";
    let bestW = 0;
    const set = img.getAttribute("srcset") || (img.parentElement && img.parentElement.tagName === "PICTURE" &&
      Array.from(img.parentElement.querySelectorAll("source")).map((s) => s.getAttribute("srcset")).join(","));
    if (set) {
      for (const part of String(set).split(",")) {
        const [u, d] = part.trim().split(/\s+/);
        const w = d && d.endsWith("w") ? parseInt(d, 10) : 0;
        if (u && w > bestW) { bestW = w; best = u; }
      }
    }
    try { return new URL(best, location.href).href; } catch (e) { return ""; }
  }

  const explicitMode = () => !!(SELECTOR || document.querySelector("img[data-beehive-tryon]"));
  const isMarked = (img) => img.hasAttribute("data-beehive-tryon") || (SELECTOR && img.matches(SELECTOR));

  function looksLikeProduct(img) {
    if (img.dataset.bhx) return false;
    if (explicitMode()) return isMarked(img);
    if (img.closest("header, nav, footer, [role=banner], [role=navigation], #bhx-panel-host")) return false;
    const r = img.getBoundingClientRect();
    if (r.width < MIN_W || r.height < MIN_H) return false;
    if ((img.naturalWidth || 0) < MIN_NATURAL || (img.naturalHeight || 0) < MIN_NATURAL) return false;
    const ar = r.height / r.width;
    if (ar < 0.75 || ar > 2.6) return false;
    const src = img.currentSrc || img.src || "";
    if (!/^https?:/.test(src) || /\.svg(\?|$)/i.test(src)) return false;
    return true;
  }

  function chipFor(img) {
    let box = img.parentElement;
    if (!box) return;
    if (box.tagName === "PICTURE" && box.parentElement) box = box.parentElement;
    if (box.querySelector(":scope > .bhx-chip-host")) { img.dataset.bhx = "1"; return; }
    if (getComputedStyle(box).position === "static") box.style.position = "relative";
    img.dataset.bhx = "1";

    const host = document.createElement("div");
    host.className = "bhx-chip-host";
    for (const [k, v] of Object.entries({ position: "absolute", top: "10px", left: "10px", "z-index": "2147483000",
      margin: "0", padding: "0", width: "auto", height: "auto", display: "block", "pointer-events": "auto" })) {
      host.style.setProperty(k, v, "important");
    }
    const root = host.attachShadow({ mode: "closed" });
    root.innerHTML = `<style>
      button{all:initial;box-sizing:border-box;display:inline-flex;align-items:center;gap:6px;height:30px;padding:0 12px;
        border-radius:999px;background:rgba(255,255,255,.94);color:#141414;font:600 13px/1 system-ui,-apple-system,"Segoe UI",sans-serif;
        box-shadow:0 1px 3px rgba(0,0,0,.18),0 0 0 1px rgba(0,0,0,.06);cursor:pointer;transition:transform .12s,background .12s}
      button:hover{background:#ff5a00;color:#fff;transform:translateY(-1px)}
      svg{width:14px;height:14px}
    </style><button type="button" title="Try this on with your camera"><svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 2l2.2 6.6L21 11l-6.8 2.4L12 20l-2.2-6.6L3 11l6.8-2.4z"/></svg>${BUTTON_TEXT}</button>`;
    const stop = (e) => { e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation(); };
    for (const ev of ["pointerdown", "mousedown", "mouseup", "touchstart"]) host.addEventListener(ev, (e) => e.stopPropagation(), true);
    host.addEventListener("click", (e) => {
      stop(e);
      const src = img.getAttribute("data-beehive-src");
      openPanel({
        img: src ? new URL(src, location.href).href : bestSrc(img),
        title: (img.getAttribute("data-beehive-title") || img.alt || document.title || "").slice(0, 120),
      });
    }, true);
    box.appendChild(host);
  }

  let scanTimer = null;
  function scan() {
    scanTimer = null;
    if (!enabled) return;
    for (const img of document.images) {
      try { if (looksLikeProduct(img)) chipFor(img); } catch (e) {}
    }
  }
  function scheduleScan() { if (!scanTimer) scanTimer = setTimeout(scan, 400); }

  function removeChips() {
    document.querySelectorAll(".bhx-chip-host").forEach((h) => h.remove());
    document.querySelectorAll("img[data-bhx]").forEach((i) => delete i.dataset.bhx);
  }

  // ---------- floating panel ----------
  // In the extension, site = the store page's origin, so a site key (pk_live_…) can be checked
  // against the domains listed on it.
  const panelParams = (product) => new URLSearchParams(Object.assign({}, product,
    SITE_KEY ? { key: SITE_KEY } : {}, SESSION_SECONDS ? { limit: SESSION_SECONDS } : {},
    IS_EXT ? { site: location.origin } : {}));
  const withSite = (product) => Object.assign({}, product || {}, { site: location.origin });

  // Stores that forbid the camera inside their pages: once the try-on has moved to its own window
  // there, later presses go straight to that window (remembered per site).
  const POP_KEY = "popout:" + location.hostname;
  let popOut = false;
  if (IS_EXT) chrome.storage.local.get([POP_KEY], (s) => { popOut = !!s[POP_KEY]; });

  function openPanel(product) {
    if (IS_EXT && popOut) {
      chrome.runtime.sendMessage({ type: "bhx-open-window", params: withSite(product) });
      return;
    }
    if (panel) {
      panel.frame.contentWindow.postMessage({ bhx: "product", product }, "*");
      panel.setMin(false);
      return;
    }
    const host = document.createElement("div");
    host.id = "bhx-panel-host";
    for (const [k, v] of Object.entries({ position: "fixed", left: "24px", bottom: "24px", "z-index": "2147483647",
      width: `min(${PANEL_W}px, calc(100vw - 32px))`, margin: "0", padding: "0", display: "block" })) {
      host.style.setProperty(k, v, "important");
    }
    const root = host.attachShadow({ mode: "closed" });
    root.innerHTML = `<style>
      .p{width:100%;border-radius:16px;overflow:hidden;background:#111;box-shadow:0 18px 50px rgba(0,0,0,.35),0 0 0 1px rgba(0,0,0,.08);
         font:600 14px/1 system-ui,-apple-system,"Segoe UI",sans-serif;color:#141414}
      .h{display:flex;align-items:center;gap:8px;height:44px;padding:0 6px 0 14px;background:#fff;cursor:grab;user-select:none}
      .h:active{cursor:grabbing}
      .dot{width:9px;height:9px;border-radius:3px;background:#ff5a00}
      .t{flex:1}
      .b{all:initial;display:grid;place-items:center;width:32px;height:32px;border-radius:8px;cursor:pointer;color:#555;font:500 18px/1 system-ui}
      .b:hover{background:#f1f1f1;color:#111}
      iframe{display:block;width:100%;height:auto;aspect-ratio:${PANEL_W}/${PANEL_H};border:0;background:#111}
      .p.min iframe{height:0;aspect-ratio:auto}
    </style>
    <div class="p"><div class="h"><span class="dot"></span><span class="t">Beehive Try-On</span>
      <button class="b" data-a="min" title="Minimise">–</button><button class="b" data-a="close" title="Close">×</button></div>
      <iframe allow="camera; autoplay; clipboard-write" title="Beehive Try-On"></iframe></div>`;
    const frame = root.querySelector("iframe");
    frame.referrerPolicy = "origin";
    if (IS_EXT) {
      // One-time pass from the extension, so that no website can start the panel by itself.
      chrome.runtime.sendMessage({ type: "bhx-new-pass" }, (pass) => {
        frame.src = PANEL_URL + "?" + panelParams(Object.assign({}, product, { pass }));
      });
    } else {
      frame.src = PANEL_URL + "?" + panelParams(product);
    }
    const p = root.querySelector(".p");
    const setMin = (m) => { p.classList.toggle("min", m); };
    root.querySelector('[data-a="min"]').onclick = (e) => { e.stopPropagation(); setMin(!p.classList.contains("min")); };
    root.querySelector('[data-a="close"]').onclick = (e) => { e.stopPropagation(); closePanel(); };

    // drag by the header
    const head = root.querySelector(".h");
    head.addEventListener("pointerdown", (e) => {
      if (e.target.closest(".b")) return;
      const r = host.getBoundingClientRect();
      const dx = e.clientX - r.left, dy = e.clientY - r.top;
      head.setPointerCapture(e.pointerId);
      const move = (ev) => {
        const x = Math.min(Math.max(0, ev.clientX - dx), innerWidth - r.width);
        const y = Math.min(Math.max(0, ev.clientY - dy), innerHeight - 44);
        host.style.setProperty("left", x + "px", "important");
        host.style.setProperty("top", y + "px", "important");
        host.style.setProperty("bottom", "auto", "important");
      };
      const up = () => { head.removeEventListener("pointermove", move); head.removeEventListener("pointerup", up); };
      head.addEventListener("pointermove", move);
      head.addEventListener("pointerup", up);
    });

    document.documentElement.appendChild(host);
    panel = { host, frame, setMin };
  }

  function closePanel() {
    if (!panel) return;
    try { panel.frame.contentWindow.postMessage({ bhx: "close" }, "*"); } catch (e) {}
    const h = panel.host;
    panel = null;
    setTimeout(() => h.remove(), 150);
  }

  // Messages from the panel iframe (only accept our own extension origin).
  const EXT_ORIGIN = new URL(BASE).origin;
  window.addEventListener("message", (e) => {
    if (e.origin !== EXT_ORIGIN || !e.data || !e.data.bhx) return;
    if (e.data.bhx === "close") closePanel();
    if (e.data.bhx === "popout" && panel) {
      if (IS_EXT) {
        popOut = true;
        chrome.storage.local.set({ [POP_KEY]: true });
        chrome.runtime.sendMessage({ type: "bhx-open-window", params: withSite(e.data.product) });
      }
      else window.open(PANEL_URL + "?window=1&" + panelParams(e.data.product || {}), "beehive-tryon", "popup,width=640,height=520");
      closePanel();
    }
  });

  // ---------- settings (extension: a key is needed, and the toolbar popup can switch a site off) ----------
  if (IS_EXT) {
    const offKey = "off:" + location.hostname;
    const refresh = async () => {
      const [{ apiKey }, off] = await Promise.all([
        chrome.storage.local.get({ apiKey: "" }), chrome.storage.sync.get([offKey])]);
      enabled = !!apiKey && !off[offKey];
      if (enabled) scan(); else { removeChips(); closePanel(); }
    };
    refresh();
    chrome.storage.onChanged.addListener((changes) => {
      if ("apiKey" in changes || offKey in changes) refresh();
    });
  } else {
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", scan, { once: true });
    else scan();
  }

  new MutationObserver(scheduleScan).observe(document.documentElement, { childList: true, subtree: true });
  document.addEventListener("load", (e) => { if (e.target && e.target.tagName === "IMG") scheduleScan(); }, true);
  addEventListener("scroll", scheduleScan, { passive: true });
  addEventListener("resize", scheduleScan, { passive: true });
})();
