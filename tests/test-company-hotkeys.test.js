const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

function element() {
  const view = new Proxy({ items: [], attrs: {} }, {
    get(target, name) {
      if (name in target) return target[name];
      return value => {
        if (name === "child") target.items.push(value);
        else if (name === "children") target.items.push(...value);
        else target.attrs[name] = value;
        return view;
      };
    },
  });
  return view;
}

function find(root, id) {
  if (root.attrs.id === id) return root;
  for (const child of root.items) {
    const match = typeof child !== "string" && find(child, id);
    if (match) return match;
  }
}

const texts = root => root.items.flatMap(child => typeof child === "string" ? [child] : texts(child));
const labels = (tree, row) => texts(find(tree, "hotkey-row-" + row)).slice(2);

const host = {};
let CompanyHotkeys, formatChord, resolveBindings, buildHotkeys;

test.before(async () => {
  const file = path.join(__dirname, "../mods/company-hotkeys/main.js");
  const source = fs.readFileSync(file, "utf8").replace(
    /^import (\{.*?\}) from "(?:gpui-kit|gpui-base|herdr)";$/gm,
    "const $1 = globalThis.companyHotkeysTestStubs;",
  );
  globalThis.companyHotkeysTestStubs = {
    View: class {}, div: element, svg: element, h_flex: element, v_flex: element,
    keys: () => host.live, shared: key => key === "layout" ? host.name : undefined,
    layout: () => host.layout, window: () => ({ platform: host.platform }),
    appHome: () => host.home,
    readTextFile: file => { host.reads.push(file); return host.raw; },
    props: () => host.props, closeOverlay: overlay => host.calls.push(overlay),
    run: action => host.calls.push(action),
  };
  try {
    const mod = await import("data:text/javascript;base64," + Buffer.from(source).toString("base64"));
    ({ CompanyHotkeys, formatChord, resolveBindings, buildHotkeys } = mod);
    assert.equal(mod.default, CompanyHotkeys);
  } finally {
    delete globalThis.companyHotkeysTestStubs;
  }
});

test.beforeEach(() => Object.assign(host, {
  platform: "linux", live: [], name: null, layout: null, props: {},
  home: "/config/herdr/", raw: null, reads: [], calls: [], tasks: [],
}));

function openView() {
  const view = new CompanyHotkeys();
  const cx = {
    focus_handle: () => ({ focus: () => host.calls.push("focus"), release: () => host.calls.push("release") }),
    spawn: task => host.tasks.push(task(cx)),
    notify: () => host.calls.push("notify"),
    stop_propagation: () => host.calls.push("stop"),
  };
  view.init({}, cx);
  return { view, render: () => view.render(cx), cx };
}

// Herdr lists sections and chords in BTreeMap order and serializes object commands.
function listing(config, serialize = true) {
  const entries = Object.keys(config).sort().flatMap(section =>
    Object.keys(config[section]).sort().map(keys => {
      const value = config[section][keys];
      return { section, keys, action: serialize && value && typeof value === "object" ? JSON.stringify(value) : value };
    }),
  );
  entries.push({ section: "global", keys: "ctrl-alt-shift-escape", action: "app.reset" });
  return entries;
}

function numbers(mod, action) {
  return Object.fromEntries([..."123456789"].map(n => [mod + "-" + n, action + ".select:" + n]));
}

// The complete shipped defaults, kept local so the suite needs no Herdr installation.
const defaults = {
  global: {
    ...numbers("alt", "space"), ...numbers("ctrl", "tab"),
    "alt-h": "pane.go:left", "alt-j": "pane.go:down", "alt-k": "pane.go:up", "alt-l": "pane.go:right",
    "alt-left": "pane.go:left", "alt-right": "pane.go:right",
    "alt-shift-h": "pane.swap:left", "alt-shift-j": "pane.swap:down",
    "alt-shift-k": "pane.swap:up", "alt-shift-l": "pane.swap:right",
    "ctrl-+": "app.zoom_in", "ctrl--": "app.zoom_out", "ctrl-0": "app.zoom_reset", "ctrl-=": "app.zoom_in",
    "ctrl-pagedown": "tab.next", "ctrl-pageup": "tab.prev", "ctrl-tab": "tab.next", "ctrl-shift-tab": "tab.prev",
    "alt-]": "tab.next", "alt-[": "tab.prev", "ctrl-shift-pagedown": "space.next", "ctrl-shift-pageup": "space.prev",
    "alt-down": "agent.next", "alt-up": "agent.prev",
    "ctrl-?": "app.help", "ctrl-shift-/": "app.help", "ctrl-shift-?": "app.help",
    "ctrl-shift-b": "layout.toggle:sidebar", "ctrl-shift-n": "space.new", "ctrl-shift-t": "tab.new",
    "ctrl-shift-k": "mod.open:picker", "ctrl-shift-p": "app.palette", "ctrl-,": "app.settings",
    "ctrl-shift-o": "pane.split:right", "ctrl-shift-e": "pane.split:down", "ctrl-shift-w": "tab.close",
    "ctrl-shift-x": "pane.close", "ctrl-shift-z": "pane.zoom", "ctrl-shift-l": "layout.switch",
    "f2": "tab.rename", "shift-f2": "space.rename",
  },
  terminal: {
    "ctrl-backspace": "send:\u0017", "ctrl-left": "send:\u001bb", "ctrl-right": "send:\u001bf",
    "ctrl-shift-c": "terminal.copy", "ctrl-shift-v": "terminal.paste", "ctrl-shift-f": "terminal.search",
    "ctrl-v": "terminal.paste_image", "ctrl-insert": "terminal.copy", "shift-insert": "terminal.paste",
  },
};

const macDefaults = {
  global: {
    "cmd-q": "app.quit", "cmd-h": "app.hide", "cmd-alt-h": "app.hide_others", "cmd-m": "window.minimize",
    "cmd-t": "tab.new", "cmd-w": "tab.close", "ctrl-tab": "tab.next", "ctrl-shift-tab": "tab.prev",
    "cmd-shift-]": "tab.next", "cmd-shift-[": "tab.prev", "cmd-alt-]": "space.next", "cmd-alt-[": "space.prev",
    "cmd-]": "agent.next", "cmd-[": "agent.prev", "cmd-shift-l": "layout.switch", "cmd-n": "space.new",
    "cmd-p": "mod.open:picker", "cmd-shift-p": "app.palette", "cmd-,": "app.settings",
    "cmd-d": "pane.split:right", "cmd-shift-d": "pane.split:down", "cmd-shift-w": "pane.close",
    "cmd-shift-enter": "pane.zoom", "cmd-alt-left": "pane.go:left", "cmd-alt-right": "pane.go:right",
    "cmd-alt-up": "pane.go:up", "cmd-alt-down": "pane.go:down", "cmd-alt-shift-left": "pane.swap:left",
    "cmd-alt-shift-right": "pane.swap:right", "cmd-alt-shift-up": "pane.swap:up", "cmd-alt-shift-down": "pane.swap:down",
    "f2": "tab.rename", "shift-f2": "space.rename", "cmd-/": "app.help", "cmd-shift-/": "app.help",
    "cmd-b": "layout.toggle:sidebar", "cmd-=": "app.zoom_in", "cmd-+": "app.zoom_in",
    "cmd--": "app.zoom_out", "cmd-0": "app.zoom_reset",
    ...numbers("cmd", "tab"), ...numbers("ctrl", "space"),
  },
  terminal: {
    "cmd-f": "terminal.search", "cmd-a": "terminal.select_all", "cmd-c": "terminal.copy", "cmd-v": "terminal.paste",
    "ctrl-v": "terminal.paste_image", "alt-left": "send:\u001bb", "alt-right": "send:\u001bf",
    "alt-backspace": "send:\u0017", "cmd-left": "send:\u0001", "cmd-right": "send:\u0005", "cmd-backspace": "send:\u0015",
  },
};

function sheet(bindings, platform = "linux") {
  const { categories, footer } = buildHotkeys(bindings, platform);
  const rows = Object.fromEntries(categories.flatMap(cat => cat.items.map(item => [item.action, item.labels])));
  return { rows, footer };
}

const hotkeys = (config, platform = "linux") => sheet(resolveBindings(listing(config), "pixel-hq", platform), platform);

for (const platform of ["linux", "windows", "macos"]) {
  test(platform + " defaults cover every shortcut row and the floor hints", () => {
    const mac = platform === "macos";
    const { rows, footer } = hotkeys(mac ? macDefaults : defaults, platform);
    assert.deepEqual(rows, {
      "mod.open:company-switcher": [],
      "space.next": [mac ? "Cmd + Alt + ]" : "Ctrl + Shift + PgDn"],
      "space.prev": [mac ? "Cmd + Alt + [" : "Ctrl + Shift + PgUp"],
      "space.new": [mac ? "Cmd + N" : "Ctrl + Shift + N"],
      "space.select": [mac ? "Ctrl + 1 … Ctrl + 9" : "Alt + 1 … Alt + 9"],
      "space.rename": ["Shift + F2"],
      "pane.split:right": [mac ? "Cmd + D" : "Ctrl + Shift + O"],
      "pane.split:down": [mac ? "Cmd + Shift + D" : "Ctrl + Shift + E"],
      "pane.close": [mac ? "Cmd + Shift + W" : "Ctrl + Shift + X"],
      "pane.zoom": [mac ? "Cmd + Shift + Enter" : "Ctrl + Shift + Z"],
      "layout.switch": [mac ? "Cmd + Shift + L" : "Ctrl + Shift + L"],
      "pane.go": mac ? ["Cmd + Alt + Left / Right / Up / Down"] : ["Alt + H / J / K / L", "Alt + Left", "Alt + Right"],
      "tab.new": [mac ? "Cmd + T" : "Ctrl + Shift + T"],
      "tab.close": [mac ? "Cmd + W" : "Ctrl + Shift + W"],
      "tab.next": mac ? ["Cmd + Shift + ]", "Ctrl + Tab"] : ["Alt + ]", "Ctrl + PgDn", "Ctrl + Tab"],
      "tab.prev": mac ? ["Cmd + Shift + [", "Ctrl + Shift + Tab"] : ["Alt + [", "Ctrl + PgUp", "Ctrl + Shift + Tab"],
      "tab.select": [mac ? "Cmd + 1 … Cmd + 9" : "Ctrl + 1 … Ctrl + 9"],
      "tab.rename": ["F2"],
      "terminal.copy": mac ? ["Cmd + C"] : ["Ctrl + Insert", "Ctrl + Shift + C"],
      "terminal.paste": mac ? ["Cmd + V"] : ["Ctrl + Shift + V", "Shift + Insert"],
      "terminal.search": [mac ? "Cmd + F" : "Ctrl + Shift + F"],
      "app.palette": [mac ? "Cmd + Shift + P" : "Ctrl + Shift + P"],
      "mod.open:company-music": ["Ctrl + Shift + M"],
      "app.settings": [mac ? "Cmd + ," : "Ctrl + ,"],
      "app.help": mac ? ["Cmd + /", "Cmd + Shift + /"] : ["Ctrl + ?", "Ctrl + Shift + /", "Ctrl + Shift + ?"],
      "layout.toggle:sidebar": [mac ? "Cmd + B" : "Ctrl + Shift + B"],
      "app.zoom_in": mac ? ["Cmd + +", "Cmd + -", "Cmd + 0"] : ["Ctrl + +", "Ctrl + -", "Ctrl + 0"],
    });
    assert.equal(footer, mac
      ? "CMD + ALT + [ / CMD + ALT + ] SWITCH FLOORS"
      : "CTRL + SHIFT + PGUP / CTRL + SHIFT + PGDN SWITCH FLOORS");
  });
}

test("formatChord preserves literal punctuation, shifted characters, sequences and unknown strokes", () => {
  for (const [chord, expected] of [
    ["ctrl--", "Ctrl + -"], ["-", "-"], ["cmd--", "Super + -"], ["ctrl-shift--", "Ctrl + Shift + -"],
    ["ctrl-+", "Ctrl + +"], ["ctrl->", "Ctrl + >"], ["sHiFt-cTrL->", "Ctrl + Shift + >"],
    ["ctrl-a->ä", "Ctrl + A"], ["secondary-T", "Ctrl + Shift + T"], ["A", "Shift + A"],
    ["ctrl-shift", "Ctrl + Shift"], ["shift-ctrl", "Ctrl + Shift"], ["ctrl", "Ctrl"],
    ["fn-alt-cmd-ctrl-shift", "Ctrl + Super + Alt + Fn + Shift"],
    ["  ctrl-a  \tf2\nctrl--\u0085f3  ", "Ctrl + A, F2, Ctrl + -, F3"], ["ctrl a", "Ctrl, A"],
    ["ctrl-no-such-key", "ctrl-no-such-key"], ["bad-MOD-k f2", "bad-MOD-k, F2"],
    ["ctrl-", "ctrl-"], ["ctrl-a->", "ctrl-a->"], ["ctrl--->x", "ctrl--->x"], ["a-b", "a-b"],
    ["ctrl-A->ä", "Ctrl + A"], ["ctrl-y->yz", "Ctrl + Y"], ["ctrl-a->ä-x", "Ctrl + X"],
    ["ctrl-a->ä-fn", "Ctrl + Fn + A"], ["ctrl-MENU", "Ctrl + Menu"], ["unknownKey", "Unknownkey"],
    ["__proto__ constructor toString", "__proto__, Constructor, Tostring"],
    ["f1 f12 f24 f25", "F1, F12, F24, F25"], ["  ", ""], [null, ""], [42, ""],
    ["pageup pagedown escape enter tab", "PgUp, PgDn, Esc, Enter, Tab"],
    ["backspace insert delete space", "Backspace, Insert, Delete, Space"],
    ["left right up down home end", "Left, Right, Up, Down, Home, End"],
  ]) assert.equal(formatChord(chord, "linux"), expected, String(chord));
});

test("formatChord recognizes only GPUI modifiers and uses platform labels", () => {
  for (const [os, cmd, secondary] of [["linux", "Super", "Ctrl"], ["windows", "Win", "Ctrl"], ["macos", "Cmd", "Cmd"]]) {
    for (const mod of ["cmd", "win", "super"]) {
      assert.equal(formatChord(mod + "-z", os), cmd + " + Z");
    }
    for (const chord of ["command-z", "control-1", "option-h", "meta-z"]) assert.equal(formatChord(chord, os), chord);
    assert.equal(formatChord("platform cmd function fn control ctrl", os), cmd + ", " + cmd + ", Fn, Fn, Ctrl, Ctrl");
    assert.equal(formatChord("secondary-T f2 ctrl--", os), secondary + " + Shift + T, F2, Ctrl + -");
    assert.equal(formatChord("fn-Shift-ALT-super-CtRl-ctrl-T", os), "Ctrl + " + cmd + " + Alt + Shift + Fn + T");
    assert.equal(formatChord("secondary-shift-b", os), secondary + " + Shift + B");
  }
});

test("only equivalent GPUI strokes shadow the same key, including across Unicode spaces", () => {
  for (const [base, override] of [
    ["cmd", "platform"], ["ctrl", "control"], ["fn", "function"], ["ctrl-shift", "shift-ctrl"],
    ["ctrl-menu", "Ctrl-Menu"], ["cmd-f25", "super-F25"], ["ctrl-a f2", "ctrl-a\u0085f2"],
    ["ctrl-y", "ctrl-y->yz"], ["ctrl-x", "ctrl-a->ä-x"], ["ctrl--", "secondary--"],
  ]) {
    const global = { [base]: "app.help" };
    assert.deepEqual(hotkeys({ global, "layout:pixel-hq": { [override]: "terminal" } }).rows["app.help"], [], base);
  }
  const global = { "ctrl-É": "app.help", "ctrl-A->ä": "tab.new", "a-b": "tab.close", toString: "tab.next" };
  const hide = { "ctrl-é": "terminal", "ctrl-shift-a": "terminal", "a b": "terminal", constructor: "__proto__" };
  const { rows } = hotkeys({ global, "layout:pixel-hq": hide });
  assert.deepEqual(rows["app.help"], ["Ctrl + É"]);
  assert.deepEqual(rows["tab.new"], ["Ctrl + A"]);
  assert.deepEqual(rows["tab.close"], ["a-b"]);
  assert.deepEqual(rows["tab.next"], ["Tostring"]);
});

test("layout overrides, terminal-only commands and exact unbinds are independent of input order", () => {
  const entries = listing({
    global: { "ctrl-t": "tab.new", f1: "space.prev", f2: "space.next", f3: "terminal.copy", f4: "terminal.paste" },
    "layout:other": { f1: "app.palette" },
    "layout:pixel-hq": { "secondary-t": "app.help", f2: "terminal", f3: "terminal.search", f5: "terminal.copy" },
    terminal: { "ctrl-t": "terminal.copy", f1: "tab.new", f2: "space.next", f3: "terminal", f4: "send:x", f5: "terminal.copy" },
  });
  const { rows, footer } = sheet(resolveBindings(entries.reverse(), "pixel-hq", "linux"));
  assert.deepEqual(rows["app.help"], ["Ctrl + T"]);
  assert.deepEqual(rows["app.palette"], []);
  assert.deepEqual(rows["terminal.copy"], ["Ctrl + T", "F5"]);
  assert.deepEqual(rows["terminal.search"], []);
  assert.deepEqual(rows["terminal.paste"], []);
  assert.deepEqual(rows["tab.new"], ["F1 (terminal)"]);
  assert.equal(footer, "F1 / F2 (TERMINAL) SWITCH FLOORS");
});

test("reset labels are hidden even with controls or Unicode case folding, only on the first stroke", () => {
  for (const key of ["escape", "Esc", "Escape->x", "e\u017fc", "e\u017fcape", "esc\u200b", "esc\ufeff",
    "e\u2060sc", "esc\u200e", "e\u034fscape", "esc\ufff9", "e\u0000sc", "esc\u001b", "e\u007fscape"]) {
    const { rows, footer } = hotkeys({
      global: { ["ctrl-alt-shift-" + key]: "space.next", "ctrl-alt-esc": "app.help" },
      "layout:pixel-hq": { ["shift-alt-ctrl-" + key + " f1"]: "space.prev", "ctrl-alt-e\u2060sc": "terminal" },
      terminal: { ["alt-ctrl-shift-" + key]: "mod.open:company-switcher", "f2 ctrl-alt-shift-escape": "terminal.copy" },
    });
    for (const action of ["space.next", "space.prev", "mod.open:company-switcher"]) assert.deepEqual(rows[action], [], key);
    assert.equal(footer, "");
    assert.deepEqual(rows["app.help"], ["Ctrl + Alt + Esc"]);
    assert.deepEqual(rows["terminal.copy"], ["F2, Ctrl + Alt + Shift + Esc"]);
  }
});

test("live and fallback commands validate argument shapes, aliases and unsigned select indices", () => {
  const config = { global: {
    f1: { command: "app.help", args: {} }, f2: { command: "mod.open", args: { name: "company-switcher" } },
    f3: { command: "pane.split", args: { direction: "right" } }, f4: { command: "pane.go", args: { direction: "up" } },
    f5: { command: "layout.toggle", args: { id: "sidebar" } }, f6: { command: "project.select", args: { index: 1 } },
    f7: "space.select:01", f8: "context.select:+2", f9: "mod.open:start", f10: "tab.select:010",
    f11: '{"command":"tab.select","args":{"index":3.0}}', f12: '{"command":"space.select","args":{"index":4e0}}',
    f13: '{"command":"\\u0074erminal.copy"}', f14: "project.prev", f15: "space.select:-1",
  } };
  for (const serialize of [true, false]) {
    const { rows, footer } = sheet(resolveBindings(listing(config, serialize), null, "linux"));
    for (const [i, action] of ["app.help", "mod.open:company-switcher", "pane.split:right", "pane.go", "layout.toggle:sidebar"].entries()) {
      assert.deepEqual(rows[action], ["F" + (i + 1)]);
    }
    assert.deepEqual(rows["space.select"], ["F6", "F7"]);
    assert.deepEqual(rows["tab.select"], ["F8"]);
    assert.deepEqual(rows["tab.new"], ["F9"]);
    assert.deepEqual(rows["terminal.copy"], ["F13"]);
    assert.equal(footer, "F2 FLOOR SWITCHER · F14 PREVIOUS FLOOR");
  }
});

test("invalid or off-sheet commands still shadow the same chord", () => {
  for (const action of [
    { command: "app.help", extra: true }, { command: "app.help", args: [] }, { command: "app.help", args: null },
    { command: "pane.split", args: { direction: "up" } }, { command: "pane.go:left" }, { command: "__proto__" },
    { command: "tab.select", args: { index: "2" } }, { command: "mod.open", args: { name: "company-music", x: 1 } },
    { command: "terminal.scroll", args: { lines: 6 } }, "{invalid", "terminal.select_all", "constructor", null, 42,
  ]) {
    const entries = listing({ global: { "ctrl-a f2": "app.help" }, "layout:pixel-hq": { "secondary-a\tF2": action } });
    assert.deepEqual([...resolveBindings(entries, "pixel-hq", "linux").keys()], ["mod.open:company-music"]);
  }
});

test("only complete number ranges and correctly mapped navigation quads collapse", () => {
  const global = { ...defaults.global, ...numbers("cmd", "space"), "alt-up": "pane.go:up", "alt-down": "pane.go:down" };
  assert.deepEqual(hotkeys({ global }).rows["pane.go"], ["Alt + H / J / K / L", "Alt + Left / Right / Up / Down"]);
  const { rows } = hotkeys({
    global, "layout:pixel-hq": { "alt-h": "terminal", "alt-up": "terminal", "alt-3": "tab.new" },
    terminal: { "alt-h": "pane.go:left", ...numbers("shift", "tab") },
  }, "windows");
  assert.deepEqual(rows["space.select"], ["Win + 1 … Win + 9", ...[..."12456789"].map(n => "Alt + " + n)]);
  assert.deepEqual(rows["tab.select"], ["Ctrl + 1 … Ctrl + 9", ...[..."123456789"].map(n => "Shift + " + n + " (terminal)")]);
  assert.deepEqual(rows["pane.go"].sort(), ["Alt + Down", "Alt + H (terminal)", "Alt + J", "Alt + K", "Alt + L", "Alt + Left", "Alt + Right"]);
  const swapped = hotkeys({ global, "layout:pixel-hq": { "alt-j": "pane.go:up", "alt-k": "pane.go:down" } });
  assert.deepEqual(swapped.rows["pane.go"], ["Alt + Left / Right / Up / Down", "Alt + H", "Alt + L", "Alt + J", "Alt + K"]);
});

test("zoom hides equals only when plus covers its modifiers, prefix and contexts", () => {
  const global = { "ctrl-+": "app.zoom_in", "ctrl-=": "app.zoom_in", "alt-=": "app.zoom_in",
    "ctrl-a =": "app.zoom_in", "ctrl-b +": "app.zoom_in", "alt--": "app.zoom_out", f7: "app.zoom_reset" };
  for (const value of ["terminal", "app.help", "app.zoom_in"]) {
    const { rows } = hotkeys({ global, terminal: { "ctrl-+": value } });
    const equals = value === "app.zoom_in" ? [] : ["Ctrl + ="];
    assert.deepEqual(rows["app.zoom_in"], ["Alt + =", "Ctrl + +", ...equals, "Ctrl + A, =", "Ctrl + B, +", "Alt + -", "F7"]);
  }
});

test("MusicBox never replaces an occupied key and configured sequences remain visible", () => {
  const music = "mod.open:company-music";
  for (const section of ["global", "layout:pixel-hq", "terminal"]) {
    for (const action of ["terminal", "app.palette", { command: "terminal.scroll" }]) {
      assert.deepEqual(hotkeys({ [section]: { "ctrl-M": action } }).rows[music], []);
    }
  }
  const global = { "ctrl-shift-m": "space.next" };
  const { rows, footer } = hotkeys({ global, terminal: { "ctrl-M": music } });
  assert.deepEqual(rows[music], ["Ctrl + Shift + M (terminal)"]);
  assert.deepEqual(rows["space.next"], ["Ctrl + Shift + M"]);
  assert.equal(footer, "CTRL + SHIFT + M NEXT FLOOR");
  const explicit = hotkeys({ global: { "alt-m": music, "ctrl-M": music, "ctrl-shift-m f1": "space.next" } });
  assert.deepEqual(explicit.rows[music], ["Alt + M", "Ctrl + Shift + M"]);
  assert.equal(explicit.footer, "CTRL + SHIFT + M, F1 NEXT FLOOR");
  assert.deepEqual(hotkeys({ terminal: { f3: music } }).rows[music], ["F3 (terminal)"]);
});

test("footer prefers non-terminal and bracket shortcuts and never guesses a switcher", () => {
  const switcher = "mod.open:company-switcher";
  const global = { "alt-s": switcher, f1: "space.prev", f2: "space.next" };
  const local = { "win-[": "space.prev", "win-]": "space.next" };
  assert.equal(hotkeys({ global, "layout:pixel-hq": local }, "windows").footer, "ALT + S FLOOR SWITCHER · WIN + [ / WIN + ] SWITCH FLOORS");
  assert.equal(hotkeys({ global, terminal: local }).footer, "ALT + S FLOOR SWITCHER · F1 / F2 SWITCH FLOORS");
  assert.equal(hotkeys({ global, "layout:pixel-hq": { "alt-s": "terminal", f2: "terminal" } }).footer, "F1 PREVIOUS FLOOR");
  for (const map of [new Map(), new Map([[switcher, []]])]) {
    const { rows, footer } = sheet(map);
    assert.ok(Object.values(rows).every(labels => labels.length === 0));
    assert.equal(footer, "");
  }
});

test("large maps and 700-stroke sequences retain their sheet shortcuts", () => {
  const long = Array(700).fill("a").join(" "), chars = "abcdefghijklmnopqrstuvwxyz0123456789";
  const global = { f5: "app.help", "ctrl-b f10 f11": "terminal.copy", [long]: "tab.new" };
  for (const action of [i => "send:" + i, () => "terminal.select_all", i => ({ command: "terminal.scroll", args: { lines: i + 1 } })]) {
    const terminal = {};
    for (let i = 0; i < 1200; i++) terminal["ctrl-b\t" + chars[Math.floor(i / 36)] + " " + chars[i % 36]] = action(i);
    const { rows } = hotkeys({ global, terminal });
    assert.deepEqual(rows["app.help"], ["F5"]);
    assert.deepEqual(rows["terminal.copy"], ["Ctrl + B, F10, F11"]);
    assert.deepEqual(rows["tab.new"], [Array(700).fill("A").join(", ")]);
  }
});

test("render caches live input by value, follows layout and platform changes and handles close controls", () => {
  host.layout = { preview: "layouts/desk.svg", children: [{ content: { mod: "company-agents" } }] };
  host.name = "custom";
  host.live = listing({ global: { "cmd-f5": "app.help" }, "layout:desk": { "cmd-f5": "terminal" },
    "layout:pixel-hq": { "cmd-f5": "tab.new" }, "layout:custom": { "cmd-f5": "space.prev" } });
  const { render, view, cx } = openView();
  const tree = render(), cached = view.sheetCache.model;
  assert.deepEqual(texts(tree).slice(-2), ["SUPER + F5 PREVIOUS FLOOR", "ESC CLOSE"]);
  host.live = host.live.map(entry => ({ ...entry }));
  render();
  assert.equal(view.sheetCache.model, cached);
  host.name = null;
  assert.deepEqual(labels(render(), "3-3"), ["—"]);
  host.layout.preview = null;
  assert.deepEqual(labels(render(), "2-0"), ["Super + F5"]);
  host.layout = null;
  assert.deepEqual(labels(render(), "3-3"), ["Super + F5"]);
  host.platform = "windows";
  assert.deepEqual(labels(render(), "3-3"), ["Win + F5"]);
  host.live[0].keys = "cmd-f6";
  assert.deepEqual(labels(render(), "3-3"), ["Win + F6"]);
  host.live[0].action = "terminal.copy";
  host.live.push({ section: "terminal", keys: "f7", action: "app.help" });
  assert.deepEqual(labels(render(), "2-6"), ["Win + F6"]);
  assert.deepEqual(labels(render(), "3-3"), ["F7 (terminal)"]);
  assert.deepEqual(host.reads, []);
  host.props.overlay = "help";
  tree.attrs.on_key_down({ key: "escape" }, cx);
  host.props = {};
  find(tree, "btn-esc-hotkeys").attrs.on_click();
  view.close();
  assert.deepEqual(host.calls, ["focus", "help", "stop", "overlay.close", "release"]);
  assert.equal(view.sheetCache, null);
});

test("fallback validates sections, index tokens and code point ordering on Windows", async () => {
  host.home = "C:/config/herdr/";
  host.raw = '{"terminal":["tab.new"],"global":{"f1":{"command":"space.select","args":{"index":4e0}},' +
    '"f2":{"command":"tab.select","args":{"index":3.0}},"f3":{"command":"context.select","args":{"index":2}},' +
    '"3.0":"3.0","f4":"send:\\"index\\":4e0",' +
    '"ctrl-\u{10000}":"space.prev","ctrl-\uff01":"space.prev","secondary-t":"app.help","ctrl-t":"tab.new","index":"app.help"}}';
  const { render, view } = openView();
  await Promise.all(host.tasks);
  const tree = render();
  assert.equal(view.rawKeys.find(e => e.keys === "3.0")?.action, "3.0");
  assert.equal(view.rawKeys.find(e => e.keys === "f4")?.action, 'send:"index":4e0');
  assert.deepEqual(labels(tree, "0-2"), ["Ctrl + \uff01", "Ctrl + \u{10000}"]);
  assert.deepEqual(labels(tree, "0-4"), ["—"]);
  assert.deepEqual(labels(tree, "2-4"), ["F3"]);
  assert.deepEqual(labels(tree, "2-0"), ["—"]);
  assert.deepEqual(labels(tree, "3-3"), ["Ctrl + T", "Index"]);
  assert.deepEqual(host.reads, ["C:\\config\\herdr\\keys.json"]);
});

test("one fallback per empty interval and no notification after a stale read or close", async () => {
  let finish;
  host.raw = new Promise(resolve => { finish = resolve; });
  const { view, render } = openView();
  render();
  host.live = listing({ global: { f2: "tab.new" } });
  assert.deepEqual(labels(render(), "2-0"), ["F2"]);
  host.live = [];
  host.raw = JSON.stringify({ terminal: { f3: { command: "tab.new" } } });
  render();
  await host.tasks[1];
  finish(JSON.stringify(defaults));
  await host.tasks[0];
  assert.deepEqual(labels(render(), "2-0"), ["F3 (terminal)"]);
  assert.deepEqual(host.reads, ["/config/herdr/keys.json", "/config/herdr/keys.json"]);
  host.live = listing({ global: { f4: "app.help" } });
  assert.deepEqual(labels(render(), "2-0"), ["—"]);
  host.live = [];
  render();
  view.close();
  await Promise.all(host.tasks);
  assert.equal(view.closed, true);
  assert.deepEqual(host.calls, ["focus", "notify", "release"]);
});
