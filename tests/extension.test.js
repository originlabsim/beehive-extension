// Run with: node --test
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const EXT = path.join(__dirname, "..", "extension");
const read = (f) => fs.readFileSync(path.join(EXT, f), "utf8");
const files = fs.readdirSync(EXT).filter((f) => /\.(js|html|css|json)$/.test(f));

test("every file the manifest names exists", () => {
  const m = JSON.parse(read("manifest.json"));
  assert.equal(m.manifest_version, 3);
  const named = [...Object.values(m.icons), m.background.service_worker, m.action.default_popup, m.options_page,
    ...m.content_scripts.flatMap((c) => c.js), ...m.web_accessible_resources.flatMap((w) => w.resources)];
  for (const f of named) assert.ok(fs.existsSync(path.join(EXT, f)), f);
});

test("pages have no inline scripts (Chrome refuses them) and only load files that exist", () => {
  for (const f of files.filter((x) => x.endsWith(".html"))) {
    for (const [tag, src] of read(f).matchAll(/<script(?: src="([^"]+)")?>/g)) assert.ok(src, `${f}: ${tag}`);
    for (const [, u] of read(f).matchAll(/<(?:script src|link rel="stylesheet" href)="([^"]+)"/g)) {
      assert.ok(fs.existsSync(path.join(EXT, u)), `${f}: ${u}`);
    }
  }
});

test("no real key is committed", () => {
  for (const f of files) assert.doesNotMatch(read(f), /\b[ps]k_live_[A-Za-z0-9]{16,}/, f);
});

test("a try-on pass works once, and made-up passes never work", async () => {
  const session = {};
  let onMessage;
  const on = { addListener() {} };
  vm.runInNewContext(read("background.js"), {
    crypto, URLSearchParams,
    chrome: {
      runtime: { onInstalled: on, onMessage: { addListener: (f) => { onMessage = f; } } },
      windows: { onRemoved: on },
      storage: { session: {
        get: async ([k]) => (k in session ? { [k]: session[k] } : {}),
        set: async (o) => { Object.assign(session, o); },
        remove: async (k) => { delete session[k]; },
      } },
    },
  });
  const ask = (msg) => new Promise((reply) => onMessage(msg, {}, reply));
  const pass = await ask({ type: "bhx-new-pass" });
  assert.ok(pass.length > 30);
  assert.equal(await ask({ type: "bhx-use-pass", pass: "made-up" }), false);
  assert.equal(await ask({ type: "bhx-use-pass", pass: "" }), false);
  assert.equal(await ask({ type: "bhx-use-pass", pass }), true);
  assert.equal(await ask({ type: "bhx-use-pass", pass }), false);
});
