import assert from "node:assert";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const source = readFileSync(new URL("../mods/company-status/telemetry.js", import.meta.url), "utf8")
  .replace(/^import [\s\S]*?;$/gm, "")
  .replace(/^export (async function|function|const|let|class) /gm, "$1 ") + "\ntrackPixelHqActive";

const store = new Map();
const requests = [];
let telemetryConfig = { enabled: true, setting: true, off_because: null };
let appSettings = {};
let isChecking = false;
const storage = {
  getItem: (key) => (store.has(key) ? store.get(key) : null),
  setItem: (key, value) => store.set(key, String(value)),
  removeItem: (key) => store.delete(key),
};
const sharedValues = new Map([["pixel-hq.updated", { version: "9.9.9" }]]);
const trackPixelHqActive = runInNewContext(source, {
  localStorage: storage,
  shared: (key) => sharedValues.get(key),
  checking: () => isChecking,
  settings: () => appSettings,
  telemetry: () => telemetryConfig,
  crypto: globalThis.crypto,
  fetch: async (url, options) => {
    requests.push({ url, options });
    return { ok: true, status: 202 };
  },
});

trackPixelHqActive("windows");
trackPixelHqActive("windows");
await new Promise(setImmediate);

assert.strictEqual(requests.length, 1);
const first = JSON.parse(requests[0].options.body);
assert.strictEqual(requests[0].url, "https://pixel-hq-telemetry.pixel-hq-analytics.workers.dev/ping");
assert.match(first.id, /^[0-9a-f-]{36}$/i);
assert.deepStrictEqual(
  { event: first.event, os: first.os, version: first.version },
  { event: "active", os: "windows", version: "9.9.9" },
);

store.delete("pixel-hq.telemetry.sent.active");
telemetryConfig = { enabled: false, setting: false, off_because: "DO_NOT_TRACK" };
trackPixelHqActive("windows");
telemetryConfig = { enabled: true, setting: true, off_because: null };
appSettings = { telemetry: false };
trackPixelHqActive("windows");
appSettings = {};
isChecking = true;
trackPixelHqActive("windows");
isChecking = false;
storage.setItem("pixel-hq.telemetry.disabled", "true");
trackPixelHqActive("windows");
assert.strictEqual(requests.length, 1);

storage.removeItem("pixel-hq.telemetry.disabled");
trackPixelHqActive("plan9");
await new Promise(setImmediate);

assert.strictEqual(requests.length, 2);
const second = JSON.parse(requests[1].options.body);
assert.strictEqual(second.id, first.id);
assert.strictEqual(second.os, "unknown");

sharedValues.delete("pixel-hq.updated");
sharedValues.set("pixel-hq.new-version", { currentVersion: "1.8.6" });
store.delete("pixel-hq.telemetry.sent.active");
trackPixelHqActive("windows");
await new Promise(setImmediate);

assert.strictEqual(requests.length, 3);
const third = JSON.parse(requests[2].options.body);
assert.strictEqual(third.id, first.id);
assert.strictEqual(third.version, "unknown");

console.log("PASS: status telemetry sends one daily deduplicated active ping and respects opt-out");

const statusMainSource = [
  readFileSync(new URL("../mods/company-status/telemetry.js", import.meta.url), "utf8"),
  readFileSync(new URL("../mods/company-status/main.js", import.meta.url), "utf8"),
].join("\n")
  .replace(/^import [\s\S]*?;$/gm, "")
  .replace(/^export default class /gm, "class ")
  .replace(/^export (async function|function|const|let|class) /gm, "$1 ") + "\nWorkspaceStatus";

const initStore = new Map();
const initRequests = [];
let initChecking = false;
const initStorage = {
  getItem: (key) => (initStore.has(key) ? initStore.get(key) : null),
  setItem: (key, value) => initStore.set(key, String(value)),
  removeItem: (key) => initStore.delete(key),
};
const WorkspaceStatus = runInNewContext(statusMainSource, {
  View: class {},
  localStorage: initStorage,
  shared: () => undefined,
  checking: () => initChecking,
  settings: () => ({}),
  window: () => ({ platform: "windows" }),
  appHome: () => "/home/user/.config/herdr-app",
  readTextFile: async () => null,
  telemetry: () => ({ enabled: true, setting: true, off_because: null }),
  crypto: globalThis.crypto,
  fetch: async (url, options) => {
    initRequests.push({ url, options });
    return { ok: true, status: 202 };
  },
});
const cx = {
  spawn: (fn) => fn(cx),
  timer: { every: () => ({}) },
  bind_keys: () => {},
  notify: () => {},
};

new WorkspaceStatus().init({}, cx);
await new Promise(setImmediate);
assert.strictEqual(initRequests.length, 1);
const initPayload = JSON.parse(initRequests[0].options.body);
assert.deepStrictEqual(
  { event: initPayload.event, os: initPayload.os },
  { event: "active", os: "windows" },
);

new WorkspaceStatus().init({}, cx);
await new Promise(setImmediate);
assert.strictEqual(initRequests.length, 1);

initStore.delete("pixel-hq.telemetry.sent.active");
initChecking = true;
new WorkspaceStatus().init({}, cx);
await new Promise(setImmediate);
assert.strictEqual(initRequests.length, 1);

console.log("PASS: company-status init sends the active ping once and stays silent while checking");
