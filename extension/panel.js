// Beehive Try-On panel: sends the camera to Beehive over a WebSocket and shows the edited
// video that comes back (start → frame_meta + JPEG frames → output_frame + JPEG, with acks).
// Runs as an extension page, in the shop page's iframe or in its own window. Beehive serves
// this same file for stores that use the embed script; IS_EXT tells the two apart.
const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const IN_WINDOW = params.get("window") === "1";
const IS_EXT = !!(typeof chrome !== "undefined" && chrome.storage && chrome.runtime && chrome.runtime.id);
const DEFAULT_API = "https://www.originlabs.im";
const W = 960, H = 552, FPS = 18, MAX_PENDING = 32;
const IDLE_LIMIT_MS = 5 * 60 * 1000;   // pause after 5 min without changing item (frees the GPU)
const HIDDEN_LIMIT_MS = 15 * 1000;     // pause 15 s after the tab is hidden
// Optional session length set by the retailer's embed (data-session-seconds -> ?limit=).
// The countdown starts at the first edited frame and keeps running across item switches.
const LIMIT_S = Math.max(0, parseInt(params.get("limit"), 10) || 0);
let clockTimer = null, clockEnd = 0;
// Keys (pk_live_/sk_live_) are billed per second of edited video: /api/session returns
// { meter: { id, token, max_seconds, url } } and the panel reports seconds every 10 s.
let meter = null, meterFrom = 0, meterTimer = null, meterStopTimer = null;
const METER_STOPS = {
  no_credit: ["Try-On is paused for this store", "Please try again later."],
  daily_cap: ["Try-On has reached today's limit", "This store's try-on is back tomorrow."],
  monthly_cap: ["Try-On has reached this month's limit", "Please try again later."],
  bad_key: ["Try-On isn't available here right now", "Please try again later."],
  team_inactive: ["Try-On isn't available here right now", "Please try again later."],
  rate: ["Lots of try-ons from here", "Please wait a little and try again."],
  max_length: ["Session ended", "Press Resume to keep trying on."],
  playground_limit: ["That's today's free playground time", "It starts again tomorrow (Singapore time). Your store's embed isn't affected."],
};

// The store page this panel is embedded in, so the server can check the site key's domains.
// ancestorOrigins is set by the browser; Firefox lacks it, so fall back to the referrer, which the
// embed script pins to the store's origin (referrerpolicy="origin" on the iframe).
const isSiteKey = () => /^pk_/.test(settings.apiKey || "");
const siteHost = () => { try { return new URL(storeSite).hostname.replace(/^www\./, ""); } catch (e) { return "this store"; } };

function embedOrigin() {
  try { const a = location.ancestorOrigins; if (a && a.length) return a[0]; } catch (e) {}
  try { return document.referrer ? new URL(document.referrer).origin : ""; } catch (e) { return ""; }
}

let product = { img: params.get("img") || "", title: params.get("title") || "" };
// Extension only: the store page the try-on was opened from (content.js passes ?site=).
let storeSite = params.get("site") || "";
// Extension only: set once the one-time pass from a real Try-On press is accepted (background.js).
let allowed = !IS_EXT;
let settings = { apiBase: DEFAULT_API, apiKey: "" };
let ws = null, stream = null, sid = 0, granted = false, started = false;
let tickTimer = null, pingTimer = null, idleTimer = null, hiddenTimer = null;
let sent = 0, acked = 0, recv = 0, pendingMeta = null, tickBusy = false, stopped = false;
const refCache = new Map();
const capture = document.createElement("canvas");
const out = $("out"), outCtx = out.getContext("2d"), cam = $("cam");

const ACCESSORY = /\b(necklace|earrings?|ring|bracelet|bangle|pendant|chain|jewell?ery|jewelry|watch|sunglasses|glasses|eyewear|hat|cap|beanie|headband|hair ?clip|brooch|anklet|scarf)\b/i;
const accessoryPrompt =
  "Put the exact accessory from the reference image on the subject, as a precise copy: keep its shape, " +
  "size, thickness, material, color and fine details unchanged (for a necklace: the same thin chain and the " +
  "same pendant design, resting naturally on the neck and collarbone; for earrings: on the earlobes; for " +
  "glasses or a hat: on the face or head; for a watch: on the wrist). Keep it small and true to real-life scale; do not enlarge, " +
  "thicken or simplify it. Preserve the subject's face, body, pose, hands, clothing, background, lighting " +
  "and motion.";
const garmentPrompt =
  "Put the clothing item from the reference image on the subject. Preserve the subject's face, body, pose, " +
  "hands, background, lighting, and motion. Match the garment's color, fabric, graphics, and fit.";
const promptFor = (p) => (ACCESSORY.test(p.title || "") ? accessoryPrompt : garmentPrompt);

// ---------- UI helpers ----------
function setMsg(title, sub = "", actions = []) {
  document.body.classList.remove("live");
  $("msgTitle").textContent = title;
  $("msgSub").textContent = sub;
  const box = $("msgActions");
  box.textContent = "";
  for (const a of actions) {
    const b = document.createElement("button");
    b.textContent = a.label;
    if (a.ghost) b.className = "ghost";
    b.onclick = a.run;
    box.appendChild(b);
  }
}
function setPill(text) { $("pill").hidden = !text; $("pill").textContent = text || ""; }
function showProduct() { $("product").src = product.img || ""; }
const toParent = (data) => { if (!IN_WINDOW) window.parent.postMessage(Object.assign({ bhx: true }, data), "*"); };
const openSettings = () => { if (IS_EXT) chrome.runtime.sendMessage({ type: "bhx-open-settings" }); };

// ---------- camera ----------
async function ensureCamera() {
  if (stream && stream.active) return;
  stream = await navigator.mediaDevices.getUserMedia({
    video: { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: "user" }, audio: false,
  });
  cam.srcObject = stream;
  await cam.play().catch(() => {});
}

function cameraError(err) {
  stopped = true;
  document.body.classList.add("stopped");
  // Extension inside a store's page: many stores forbid the camera in embedded frames, and Chrome can't
  // ask for it there. Move to the try-on's own window, where Chrome asks for the camera directly.
  if (IS_EXT && !IN_WINDOW && (!err || err.name !== "NotFoundError")) {
    setMsg("Opening the try-on in its own window…", "This store doesn't allow the camera inside its pages.");
    setTimeout(() => toParent({ bhx: "popout", product }), 400);
    return;
  }
  if (IS_EXT && IN_WINDOW && err && err.name === "NotAllowedError") {
    setMsg("Allow the camera", "Press the camera icon in the address bar or the prompt above, choose Allow, then press Try again.",
      [{ label: "Try again", run: connect }, { label: "Open settings", ghost: true, run: openSettings }]);
    return;
  }
  const actions = IS_EXT ? [{ label: "Allow camera", run: openSettings }] : [{ label: "Try again", run: connect }];
  if (!IN_WINDOW) actions.push({ label: "Open in window", ghost: true, run: () => toParent({ bhx: "popout", product }) });
  setMsg("Camera is blocked", err && err.name === "NotFoundError" ? "No camera found on this device."
    : IS_EXT ? "Allow the camera for Beehive Try-On, or open the try-on in its own window."
      : "Allow the camera in your browser (the camera icon in the address bar), or open the try-on in its own window.", actions);
}

// ---------- reference image ----------
async function refDataUrl(url) {
  if (!url) return null;
  if (refCache.has(url)) return refCache.get(url);
  // The extension may fetch any image; the web panel goes through the Beehive image proxy
  // for photos hosted on other sites (no CORS there).
  let fetchUrl = url;
  if (!IS_EXT && !url.startsWith("data:") && new URL(url, location.href).origin !== location.origin) {
    fetchUrl = "/api/image?url=" + encodeURIComponent(url);
  }
  const resp = await fetch(fetchUrl, { credentials: "omit", cache: "force-cache" });
  if (!resp.ok) throw new Error("image " + resp.status);
  const bmp = await createImageBitmap(await resp.blob());
  const s = Math.min(1, 1024 / Math.max(bmp.width, bmp.height));
  const c = document.createElement("canvas");
  c.width = Math.round(bmp.width * s); c.height = Math.round(bmp.height * s);
  const ctx = c.getContext("2d");
  ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(bmp, 0, 0, c.width, c.height);
  const data = c.toDataURL("image/jpeg", 0.92);
  refCache.set(url, data);
  return data;
}

// ---------- session ----------
async function connect() {
  if (!allowed) return;
  stopped = false;
  document.body.classList.remove("stopped");
  setMsg("Starting camera…");
  try { await ensureCamera(); } catch (e) { cameraError(e); return; }
  $("guide").hidden = false;
  setMsg("Connecting…", "Stand back so your head and shoulders fit in the outline.");
  let sess;
  try {
    const r = await fetch(settings.apiBase.replace(/\/+$/, "") + "/api/session?item=" + encodeURIComponent((product.title || "").slice(0, 120)), {
      headers: !IS_EXT ? { "X-Api-Key": settings.apiKey, "X-Embed-Origin": embedOrigin() }
        : isSiteKey() && storeSite ? { "X-Api-Key": settings.apiKey, "X-Embed-Origin": storeSite }
        : { "X-Api-Key": settings.apiKey },
      cache: "no-store",
    });
    if (r.status === 401) return fail("Key not accepted",
      IS_EXT ? "Check the key in Beehive Try-On settings." : "This store's Try-On key is not valid.", IS_EXT);
    if (r.status === 402 || r.status === 429 || r.status === 403) {
      const err = (await r.json().catch(() => ({}))).error;
      if (METER_STOPS[err]) return fail(...METER_STOPS[err]);
    }
    if (r.status === 403) return fail("Try-On isn't enabled on this website",
      !IS_EXT ? "This store's Try-On key is not set up for this domain."
        : isSiteKey() ? "Add " + siteHost() + " to your site key under Keys and domains in the console, or use a secret key (sk_live_…)."
        : "Check the key in Beehive Try-On settings.", IS_EXT);
    if (!r.ok) return fail("Try-On studio is offline", "Please try again later.");
    sess = await r.json();
    meter = sess.meter && sess.meter.id ? sess.meter : null;
    meterFrom = 0;
  } catch (e) {
    return fail("Can't reach the Try-On service", "Check your internet connection.");
  }
  try {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 6000);
    const h = await fetch(sess.health || (sess.backend + "/health?bh_token=" + encodeURIComponent(sess.token)),
      { cache: "no-store", signal: ctl.signal }).finally(() => clearTimeout(timer));
    if (!h.ok) throw new Error("health " + h.status);
  } catch (e) {
    return fail("Try-On is offline", "The try-on studio is switched off right now. Please try again later.");
  }
  // Some servers need the GPU time booked before the video connection opens.
  let mint = "";
  if (sess.mint) {
    const msid = crypto.randomUUID ? crypto.randomUUID() : Date.now() + "-" + Math.random().toString(16).slice(2);
    try {
      const info = await (await fetch(sess.mint + encodeURIComponent(msid), { cache: "no-store" })).json();
      if (info.stashed) mint = "mint=" + encodeURIComponent(msid) + "&";
    } catch (e) {}
  }
  const url = sess.backend.replace(/^http/, "ws") + "/ws?" + mint + (sess.auth || "bh_token=" + encodeURIComponent(sess.token));
  const socket = new WebSocket(url);
  ws = socket;
  socket.binaryType = "arraybuffer";
  socket.onmessage = (ev) => { if (ws === socket) onMessage(ev); };
  socket.onclose = () => {
    if (ws !== socket) return;
    stopTicks();
    if (!stopped) fail("Connection lost", "The try-on stopped unexpectedly.");
  };
}

function onMessage(ev) {
  if (typeof ev.data === "string") {
    let msg;
    try { msg = JSON.parse(ev.data); } catch (e) { return; }
    if (msg.session_id && msg.session_id !== String(sid)) return;
    const fin = Number(msg.frames_in);
    if (Number.isFinite(fin)) acked = Math.max(acked, fin);
    switch (msg.type) {
      case "queue_position": {
        const ahead = Number(msg.ahead != null ? msg.ahead : msg.position) || 0;
        setMsg("Someone else is trying on", `You're next${ahead > 1 ? ` after ${ahead} people` : ""}. It starts automatically.`);
        break;
      }
      case "session_granted": granted = true; beginSession(); break;
      case "started": started = true; startTicks(); break;
      case "output_frame": pendingMeta = msg; break;
      case "chunk_done": send({ type: "ack", recv }); break;
      case "session_timeout": case "lease_expired": pause("Session ended", "Press Resume to keep trying on."); break;
      case "error": fail("Something went wrong", String(msg.message || "Server error")); break;
    }
    return;
  }
  const meta = pendingMeta;
  pendingMeta = null;
  if (!started || !meta || (meta.session_id && meta.session_id !== String(sid))) return;
  recv += 1;
  if (recv % 4 === 0) send({ type: "ack", recv });
  createImageBitmap(new Blob([ev.data], { type: "image/jpeg" })).then((bmp) => {
    if (out.width !== bmp.width || out.height !== bmp.height) { out.width = bmp.width; out.height = bmp.height; }
    outCtx.drawImage(bmp, 0, 0);
    bmp.close && bmp.close();
    if (!document.body.classList.contains("live")) {
      document.body.classList.add("live");
      startClock();
      startMeter();
      $("guide").hidden = true;
      $("snap").disabled = false;
    }
    setPill("");
  }).catch(() => {});
}

function send(obj) {
  if (ws && ws.readyState === WebSocket.OPEN) {
    try { ws.send(JSON.stringify(Object.assign({ session_id: String(sid) }, obj))); } catch (e) {}
  }
}

async function beginSession() {
  if (!ws || ws.readyState !== WebSocket.OPEN || !granted) return;
  stopTicks();
  sid += 1;
  const mySid = sid;
  started = false; sent = 0; acked = 0; recv = 0; pendingMeta = null;
  const isLive = document.body.classList.contains("live");
  if (isLive) setPill("Switching item…");
  else setMsg("Dressing you up…", product.title || "");
  let ref = null;
  try { ref = await refDataUrl(product.img); } catch (e) {
    return fail("Couldn't load this product photo", "Try another item.");
  }
  if (mySid !== sid || !ws || ws.readyState !== WebSocket.OPEN) return;
  ws.send(JSON.stringify({
    type: "start", session_id: String(sid), prompt: promptFor(product), width: W, height: H,
    num_inference_steps: 2, use_pe: false, detection_mode: "off", seed: 42, kv_reset_frames: 1300,
    output_quality: 85, fps: FPS, output_codec: "mjpeg", input_codec: "mjpeg", ref_image: ref,
    max_temporal_ids: 8, freeze_kv_on_static: true, static_diff_thresh: 0.5, profile_timings: false,
  }));
  resetIdle();
}

function startTicks() {
  stopTicks();
  tickTimer = setInterval(tick, Math.floor(1000 / FPS));
  pingTimer = setInterval(() => send({ type: "ping", t: Date.now(), recv, rtt: 0 }), 1000);
}
function stopTicks() {
  clearInterval(tickTimer); clearInterval(pingTimer);
  tickTimer = pingTimer = null;
}

function drawCapture() {
  capture.width = W; capture.height = H;
  const ctx = capture.getContext("2d");
  const sw = cam.videoWidth || W, sh = cam.videoHeight || H;
  const dst = W / H;
  let cw, ch, sx, sy;
  if (sw / sh > dst) { ch = sh; cw = Math.round(sh * dst); sx = Math.round((sw - cw) / 2); sy = 0; }
  else { cw = sw; ch = Math.round(sw / dst); sx = 0; sy = Math.round((sh - ch) / 2); }
  ctx.save();
  ctx.translate(W, 0); ctx.scale(-1, 1);   // selfie mirror, like the Beehive page
  ctx.drawImage(cam, sx, sy, cw, ch, 0, 0, W, H);
  ctx.restore();
}

async function tick() {
  if (tickBusy || !started || !ws || ws.readyState !== WebSocket.OPEN) return;
  if (sent - acked >= MAX_PENDING || !cam.videoWidth) return;
  tickBusy = true;
  try {
    drawCapture();
    const blob = await new Promise((ok) => capture.toBlob(ok, "image/jpeg", 0.9));
    if (!blob || !started || !ws || ws.readyState !== WebSocket.OPEN) return;
    sent += 1;
    ws.send(JSON.stringify({ session_id: String(sid), type: "frame_meta", seq: sent, t_capture_ms: Date.now() }));
    ws.send(blob);
  } finally {
    tickBusy = false;
  }
}

// ---------- session time limit ----------
function startClock() {
  if (!LIMIT_S || clockTimer) return;
  clockEnd = Date.now() + LIMIT_S * 1000;
  const t = $("timer");
  const draw = () => {
    const left = Math.max(0, Math.ceil((clockEnd - Date.now()) / 1000));
    t.textContent = `0:${String(left).padStart(2, "0")}`.replace(/^0:(\d{3,})$/, (m, n) => `${Math.floor(n / 60)}:${String(n % 60).padStart(2, "0")}`);
    t.classList.toggle("low", left <= 5);
    if (left <= 0) {
      stopClock();
      pause("Time's up", `Each try-on lasts ${LIMIT_S} seconds. Start another one any time.`, "Try again");
    }
  };
  t.hidden = false;
  draw();
  clockTimer = setInterval(draw, 250);
}
function stopClock() {
  clearInterval(clockTimer);
  clockTimer = null;
  $("timer").hidden = true;
}

// ---------- metering (console keys) ----------
const meterSeconds = () => (meterFrom ? Math.floor((Date.now() - meterFrom) / 1000) : 0);
function meterPost(op, keepalive) {
  if (!meter) return Promise.resolve(null);
  const body = JSON.stringify({ id: meter.id, token: meter.token, seconds: meterSeconds(), op });
  return fetch(meter.url, { method: "POST", body, keepalive, headers: { "Content-Type": "text/plain" }, cache: "no-store" })
    .then((r) => r.json()).catch(() => null);
}
function startMeter() {
  if (!meter || meterFrom) return;
  meterFrom = Date.now();
  const m = meter;
  meterTimer = setInterval(async () => {
    const d = await meterPost("beat");
    if (meter === m && d && d.stop) meterStop(d.reason);
  }, 10000);
  if (m.max_seconds > 0) meterStopTimer = setTimeout(() => { if (meter === m) meterStop("max_length"); }, m.max_seconds * 1000);
}
function meterStop(reason) {
  const [title, sub] = METER_STOPS[reason] || METER_STOPS.max_length;
  pause(title, sub, reason === "max_length" ? "Resume" : "Try again");
}
// Every way a session stops goes through closeSocket, which reports the final seconds once.
function endMeter() {
  clearInterval(meterTimer); clearTimeout(meterStopTimer);
  meterTimer = meterStopTimer = null;
  if (meter) meterPost("end", true);
  meter = null; meterFrom = 0;
}

// ---------- stop / pause ----------
function closeSocket() {
  stopTicks();
  endMeter();
  const s = ws;
  ws = null; granted = false; started = false;
  if (s) {
    try { if (s.readyState === WebSocket.OPEN) s.send(JSON.stringify({ session_id: String(sid), type: "stop" })); } catch (e) {}
    try { s.close(); } catch (e) {}
  }
}
function stopCamera() {
  if (stream) stream.getTracks().forEach((t) => t.stop());
  stream = null;
}
function shutdown() {
  stopped = true;
  stopClock();
  clearTimeout(idleTimer); clearTimeout(hiddenTimer);
  closeSocket();
  stopCamera();
}
function fail(title, sub, settingsLink) {
  stopped = true;
  stopClock();
  closeSocket();
  document.body.classList.add("stopped");
  const actions = [{ label: "Try again", run: connect }];
  if (settingsLink) actions.unshift({ label: "Open settings", run: openSettings });
  setMsg(title, sub, actions);
}
function pause(title, sub, again = "Resume") {
  shutdown();
  document.body.classList.add("stopped");
  setPill("");
  setMsg(title, sub, [{ label: again, run: connect }]);
}
function resetIdle() {
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => pause("Paused", "Still there? Press Resume to continue trying on."), IDLE_LIMIT_MS);
}

document.addEventListener("visibilitychange", () => {
  clearTimeout(hiddenTimer);
  if (document.hidden && !stopped) {
    hiddenTimer = setTimeout(() => pause("Paused", "The try-on pauses when you switch tabs."), HIDDEN_LIMIT_MS);
  }
});
addEventListener("pagehide", shutdown);

// ---------- controls ----------
$("snap").onclick = () => {
  out.toBlob((b) => {
    if (!b) return;
    const a = document.createElement("a");
    a.href = URL.createObjectURL(b);
    a.download = `beehive-tryon-${new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19)}.png`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }, "image/png");
};
const cmpOn = () => document.body.classList.add("compare");
const cmpOff = () => document.body.classList.remove("compare");
$("compare").addEventListener("pointerdown", cmpOn);
for (const ev of ["pointerup", "pointerleave", "pointercancel"]) $("compare").addEventListener(ev, cmpOff);

// Messages from the shop page's content script: switch item, or close.
addEventListener("message", (e) => {
  if (e.source !== window.parent || !e.data || !e.data.bhx) return;
  if (e.data.bhx === "product" && e.data.product && e.data.product.img) {
    product = e.data.product;
    showProduct();
    if (stopped) connect();
    else if (granted) beginSession();
  } else if (e.data.bhx === "close") {
    shutdown();
  }
});

// The try-on window (extension): the store page sends the next product through the background.
if (IS_EXT && IN_WINDOW) {
  chrome.runtime.onMessage.addListener((msg) => {
    if (!msg || msg.type !== "bhx-product" || !msg.product || !msg.product.img) return;
    // A different store: with a site key the session must be re-checked against that store's domain.
    if (msg.product.site && msg.product.site !== storeSite) {
      storeSite = msg.product.site;
      if (isSiteKey() && !stopped) shutdown();
    }
    product = msg.product;
    showProduct();
    if (stopped) connect();
    else if (granted) beginSession();
  });
}

function init(s) {
  settings = s;
  showProduct();
  if (!settings.apiKey) {
    document.body.classList.add("stopped");
    if (IS_EXT) {
      setMsg("Add your Beehive key", "Try-On needs a key. Open settings to add it.",
        [{ label: "Open settings", run: openSettings }, { label: "Try again", ghost: true, run: start }]);
    } else {
      setMsg("Try-On is not set up", "This store's Try-On key is missing.");
    }
    return;
  }
  connect();
}

function start() {
  if (IS_EXT) chrome.storage.local.get({ apiBase: DEFAULT_API, apiKey: "" }, init);
  else init({ apiBase: location.origin, apiKey: params.get("key") || "" });
}

if (IS_EXT) {
  chrome.runtime.sendMessage({ type: "bhx-use-pass", pass: params.get("pass") || "" }, (ok) => {
    allowed = !!ok;
    if (allowed) return start();
    document.body.classList.add("stopped");
    setMsg("Press Try-On on a product photo", "The try-on only starts from its own button.");
  });
} else {
  start();
}
