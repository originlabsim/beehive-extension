// Opens settings on first install (to add the Beehive key and allow the camera), and
// opens the try-on in its own window when a site blocks the camera inside the page.
// There is one try-on window: pressing Try-On again sends the new product to it.
chrome.runtime.onInstalled.addListener((details) => {
  if (details.reason === "install") chrome.runtime.openOptionsPage();
});

// Any website may load panel.html (the try-on sits inside the shop's page), so the panel only starts
// the camera and a billed session when it is given a one-time pass, made here when Try-On is pressed.
async function newPass() {
  const pass = crypto.randomUUID();
  await chrome.storage.session.set({ ["pass:" + pass]: true });
  return pass;
}
async function usePass(pass) {
  const k = "pass:" + pass;
  const ok = !!(await chrome.storage.session.get([k]))[k];
  if (ok) await chrome.storage.session.remove(k);
  return ok;
}

let tryWindow = null; // { windowId, tabId }

chrome.windows.onRemoved.addListener((id) => {
  if (tryWindow && tryWindow.windowId === id) tryWindow = null;
});

async function openWindow(product) {
  if (tryWindow) {
    try {
      await chrome.windows.update(tryWindow.windowId, { focused: true });
      await chrome.tabs.sendMessage(tryWindow.tabId, { type: "bhx-product", product });
      return;
    } catch (e) {
      tryWindow = null; // closed or not ready: open a new one
    }
  }
  const url = chrome.runtime.getURL("panel.html") + "?window=1&" +
    new URLSearchParams(Object.assign({}, product, { pass: await newPass() }));
  const w = await chrome.windows.create({ url, type: "popup", width: 720, height: 560 });
  tryWindow = { windowId: w.id, tabId: w.tabs && w.tabs[0] ? w.tabs[0].id : null };
}

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (msg && msg.type === "bhx-open-settings") {
    chrome.runtime.openOptionsPage();
    reply({ ok: true });
  } else if (msg && msg.type === "bhx-open-window") {
    openWindow(msg.params || {}).then(() => reply({ ok: true }), () => reply({ ok: false }));
    return true; // reply comes later
  } else if (msg && msg.type === "bhx-new-pass") {
    newPass().then(reply, () => reply(""));
    return true;
  } else if (msg && msg.type === "bhx-use-pass") {
    usePass(msg.pass).then(reply, () => reply(false));
    return true;
  }
});
