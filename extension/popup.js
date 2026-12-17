const $ = (id) => document.getElementById(id);

chrome.tabs.query({ active: true, currentWindow: true }, ([tab]) => {
  let host = "";
  try { host = new URL(tab.url).hostname; } catch (e) {}
  if (!host) { $("on").disabled = true; $("site").textContent = "Not available on this page"; return; }
  $("site").textContent = host;
  const key = "off:" + host;
  chrome.storage.sync.get([key], (s) => { $("on").checked = !s[key]; });
  $("on").onchange = () => {
    if ($("on").checked) chrome.storage.sync.remove(key);
    else chrome.storage.sync.set({ [key]: true });
  };
});

chrome.storage.local.get({ apiKey: "" }, (s) => { $("warn").hidden = !!s.apiKey; });
$("settings").onclick = () => { chrome.runtime.openOptionsPage(); window.close(); };
