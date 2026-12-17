const DEFAULT_API = "https://www.originlabs.im";
const BEEHIVE_KEY = /^(pk|sk)_live_[A-Za-z0-9]{16,60}$/;
const $ = (id) => document.getElementById(id);

function status(el, text, kind) {
  el.textContent = text;
  el.className = "status" + (kind ? " " + kind : "");
}

chrome.storage.local.get({ apiBase: DEFAULT_API, apiKey: "" }, (s) => {
  $("apiBase").value = s.apiBase;
  $("apiKey").value = s.apiKey;
});

$("save").onclick = async () => {
  const apiBase = ($("apiBase").value.trim() || DEFAULT_API).replace(/\/+$/, "");
  const apiKey = $("apiKey").value.trim();
  if (!apiKey) {
    await chrome.storage.local.remove("apiKey");
    return status($("connStatus"), "Try-On is off: it needs a Beehive key.", "bad");
  }
  if (!BEEHIVE_KEY.test(apiKey)) return status($("connStatus"), "Not saved. A Beehive key starts with sk_live_ or pk_live_.", "bad");
  // The key stays on this computer (storage.local), it isn't synced to your Google account.
  const save = () => chrome.storage.local.set({ apiBase, apiKey });
  status($("connStatus"), "Testing…");
  try {
    // check=1 asks whether the key works without starting a try-on (nothing is billed).
    const r = await fetch(apiBase + "/api/session?check=1", { headers: { "X-Api-Key": apiKey }, cache: "no-store" });
    if (r.status === 401) {
      await chrome.storage.local.remove("apiKey");
      return status($("connStatus"), "Not saved. Beehive doesn't know this key. Copy it again from the console.", "bad");
    }
    await save();
    const err = r.ok ? "" : (await r.json().catch(() => ({}))).error;
    if (r.ok) status($("connStatus"), "Saved. Connected.", "ok");
    // A site key can only be checked on a store page; it works on the domains listed on it.
    else if (err === "domain_not_allowed" && /^pk_/.test(apiKey)) status($("connStatus"), "Saved. That's a site key: it works on the stores listed on it under Keys and domains in the console. For any store, use a secret key (sk_live_…).", "ok");
    else if (err === "domain_not_allowed") status($("connStatus"), "Saved, but this key can't be used from the extension.", "bad");
    else if (err === "no_credit") status($("connStatus"), "Saved. The key works, but the team is out of credit.", "bad");
    else if (err === "team_inactive") status($("connStatus"), "Saved, but this team isn't approved for try-on yet.", "bad");
    else status($("connStatus"), "Saved. The try-on studio is offline right now.", "bad");
  } catch (e) {
    await save();
    status($("connStatus"), "Saved, but the server could not be reached.", "bad");
  }
};

async function showCameraState() {
  try {
    const p = await navigator.permissions.query({ name: "camera" });
    if (p.state === "granted") status($("camStatus"), "Camera allowed.", "ok");
    else if (p.state === "denied") status($("camStatus"), "Camera blocked. Allow it in Chrome's site settings for this extension.", "bad");
    p.onchange = showCameraState;
  } catch (e) {}
}
showCameraState();

$("cam").onclick = async () => {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
    const v = $("preview");
    v.srcObject = stream;
    v.style.display = "block";
    await v.play().catch(() => {});
    status($("camStatus"), "Camera allowed.", "ok");
    setTimeout(() => { stream.getTracks().forEach((t) => t.stop()); v.style.display = "none"; }, 2500);
  } catch (e) {
    status($("camStatus"), e.name === "NotFoundError" ? "No camera found." : "Camera was not allowed.", "bad");
  }
};
