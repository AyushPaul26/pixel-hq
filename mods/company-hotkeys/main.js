import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { run, props, closeOverlay, keys, appHome, readTextFile, window, shared, layout } from "herdr";

const MONO = "JetBrains Mono, Menlo, monospace";

const notch = (c, [l, r, t, b]) => [
  div().absolute().left(l + 2).right(r + 2).top(t).bottom(b).bg(c),
  div().absolute().left(l).right(r).top(t + 2).bottom(b + 2).bg(c),
];
const box = (frame, fill, shadow) => [
  ...notch(shadow, [2, 0, 2, 0]),
  ...notch(frame, [0, 2, 0, 2]),
  ...notch(fill, [2, 4, 2, 4]),
];

const HOTKEY_CATEGORIES = [
  {
    category: "Workspace Floors",
    items: [
      { action: "mod.open:company-switcher", name: "Floor Switcher", desc: "Open floor switcher" },
      { action: "space.next", name: "Next Floor", desc: "Switch to next workspace floor" },
      { action: "space.prev", name: "Previous Floor", desc: "Switch to previous workspace floor" },
      { action: "space.new", name: "New Floor", desc: "Create a new workspace floor" },
      { action: "space.select", name: "Jump to Floor 1–9", desc: "Jump directly to floor 1–9" },
      { action: "space.rename", name: "Rename Floor", desc: "Rename current workspace floor" },
    ],
  },
  {
    category: "Split Panes",
    items: [
      { action: "pane.split:right", name: "Split Right", desc: "Split active pane vertically to the right" },
      { action: "pane.split:down", name: "Split Down", desc: "Split active pane horizontally downward" },
      { action: "pane.close", name: "Close Pane", desc: "Close active workspace pane" },
      { action: "pane.zoom", name: "Toggle Zoom", desc: "Toggle maximize / restore active pane" },
      { action: "layout.switch", name: "Switch Layout", desc: "Switch active display layout" },
      { action: "pane.go", name: "Focus Navigation", desc: "Navigate focus between adjacent panes" },
    ],
  },
  {
    category: "Tabs & Terminals",
    items: [
      { action: "tab.new", name: "New Tab", desc: "Open a new terminal tab in active pane" },
      { action: "tab.close", name: "Close Tab", desc: "Close current terminal tab" },
      { action: "tab.next", name: "Next Tab", desc: "Switch to next tab" },
      { action: "tab.prev", name: "Previous Tab", desc: "Switch to previous tab" },
      { action: "tab.select", name: "Jump to Tab 1–9", desc: "Jump directly to tab 1–9" },
      { action: "tab.rename", name: "Rename Tab", desc: "Rename current terminal tab" },
      { action: "terminal.copy", name: "Copy Selection", desc: "Copy selection from terminal" },
      { action: "terminal.paste", name: "Paste", desc: "Paste clipboard text into terminal" },
      { action: "terminal.search", name: "Search Terminal", desc: "Search scrollback buffer in terminal" },
    ],
  },
  {
    category: "System & Palette",
    items: [
      { action: "app.palette", name: "Command Palette", desc: "Open global command palette" },
      { action: "mod.open:company-music", name: "Pixel MusicBox", desc: "Toggle Pixel MusicBox player" },
      { action: "app.settings", name: "Settings", desc: "Open application settings" },
      { action: "app.help", name: "Help", desc: "Open help and documentation" },
      { action: "layout.toggle:sidebar", name: "Toggle Sidebar", desc: "Toggle left sidebar" },
      { action: "app.zoom_in", name: "Zoom In / Out / Reset", desc: "Adjust UI zoom scale" },
    ],
  },
];

const CTRL = 1, PLATFORM = 2, ALT = 4, SHIFT = 8, FN = 16;
const MODIFIERS = new Map([
  ["ctrl", CTRL], ["alt", ALT], ["shift", SHIFT], ["fn", FN],
  ["cmd", PLATFORM], ["super", PLATFORM], ["win", PLATFORM],
]);
const MODIFIER_ORDER = ["control", "platform", "alt", "shift", "function"];
const LABELS = new Map([
  ["control", "Ctrl"], ["function", "Fn"], ["pageup", "PgUp"], ["pagedown", "PgDn"], ["escape", "Esc"],
]);
// Stroke tokens have no whitespace, so joining their IDs with a space is unambiguous.
const strokeId = (mods, key) => mods + ":" + key;
const rawStroke = raw => ({ raw, id: "!" + raw });
const lowerAscii = text => text.replace(/[A-Z]/g, c => c.toLowerCase());

function parseStroke(stroke, platform) {
  const parts = stroke.split("-");
  let mods = 0, key;
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i], lower = lowerAscii(part), next = parts[i + 1];
    const mod = lower === "secondary" ? (platform === "macos" ? PLATFORM : CTRL) : MODIFIERS.get(lower);
    if (mod) mods |= mod;
    else if (next === undefined) {
      if (part.length === 1 && part !== lower) mods |= SHIFT;
      key = lower;
    } else if (next === "" && stroke.endsWith("-")) {
      key = "-";
      break;
    } else if (next.startsWith(">") && next.length > 1) {
      key = part; // GPUI matches the key before ->, preserving its case.
      i++;
    } else return rawStroke(stroke);
  }
  if (key === undefined) {
    const pressed = (mods & SHIFT) || (mods & CTRL) || (mods & ALT) || (mods & PLATFORM) || (mods & FN);
    key = MODIFIER_ORDER[Math.log2(pressed)];
    mods &= ~pressed;
  }
  return key ? { mods, key, id: strokeId(mods, key) } : rawStroke(stroke);
}

function keyLabel(key, platform) {
  if (key === "platform") return platform === "macos" ? "Cmd" : platform === "windows" ? "Win" : "Super";
  const first = String.fromCodePoint(key.codePointAt(0));
  return LABELS.get(key) ?? first.toUpperCase() + key.slice(first.length);
}

function isResetStroke(stroke, platform) {
  if (stroke.mods !== (CTRL | ALT | SHIFT)) return false;
  // Only the safety check folds invisible characters and footer capitalization.
  const label = keyLabel(stroke.key, platform).replace(/[\p{Default_Ignorable_Code_Point}\p{Cc}\p{Cf}]/gu, "").toUpperCase();
  return label === "ESC" || label === "ESCAPE";
}

function formatBinding({ strokes, terminalOnly }, platform) {
  const chord = strokes.map(({ raw, mods, key }) => {
    if (raw) return raw;
    const held = MODIFIER_ORDER.filter((_, i) => mods & (1 << i));
    return [...held, key].map(k => keyLabel(k, platform)).join(" + ");
  }).join(", ");
  return chord + (terminalOnly ? " (terminal)" : "");
}

const tokens = text => typeof text === "string" ? text.match(/\P{White_Space}+/gu) ?? [] : [];
export function formatChord(chord, platform) {
  return formatBinding({ strokes: tokens(chord).map(token => parseStroke(token, platform)) }, platform);
}

export function activeLayout(name, root) {
  if (typeof name === "string" && name.trim()) return name;
  const preview = typeof root?.preview === "string" && root.preview.match(/^layouts[\\/]([^\\/]+)\.svg$/);
  const hasAgents = node => node?.content?.mod === "company-agents" || (Array.isArray(node?.children) && node.children.some(hasAgents));
  return preview ? preview[1] : hasAgents(root) ? "pixel-hq" : null;
}

const LEGACY = /^(?:project\.|context\.|mod\.open:start)/;
const MUSIC = "mod.open:company-music";
const DIGITS = [..."123456789"], ARROWS = ["left", "right", "up", "down"];
const ARGUMENTS = new Map([
  ["mod.open", "name"], ["layout.toggle", "id"], ["pane.split", "direction"],
  ["pane.go", "direction"], ["space.select", "index"], ["tab.select", "index"],
]);
const ACTIONS = new Set([
  ...HOTKEY_CATEGORIES.flatMap(cat => cat.items.map(item => item.action)).filter(a => !ARGUMENTS.has(a)),
  ...DIGITS.flatMap(n => ["space.select:" + n, "tab.select:" + n]),
  ...ARROWS.map(direction => "pane.go:" + direction), "app.zoom_out", "app.zoom_reset",
]);

function plainObject(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function currentName(name) {
  if (name === "mod.open:start") return "tab.new";
  return name.replace(/^project\./, "space.").replace(/^context\./, "tab.");
}

// keys() serializes commands, while the fallback supplies plain objects.
// Unrecognized actions still occupy their chord in the section.
function bindingAction(raw) {
  let value = raw;
  if (typeof raw === "string") {
    if (raw.startsWith("send:")) return null;
    if (ACTIONS.has(raw)) return raw;
    if (!raw.trimStart().startsWith("{")) {
      if (!LEGACY.test(raw) && !/^(?:space|tab)\.select:/.test(raw)) return null;
      const action = currentName(raw).replace(/^((?:space|tab)\.select:)\+?0*([1-9])$/, "$1$2");
      return ACTIONS.has(action) ? action : null;
    }
    // Skip unrelated serialized commands without decoding their argument lists.
    const name = raw.match(/"command"\s*:\s*"([^"]+)"/)?.[1];
    if (!raw.includes("\\u") && !ACTIONS.has(name) && !ARGUMENTS.has(name) && !LEGACY.test(name)) return null;
    try { value = JSON.parse(raw); } catch { return null; }
  }
  if (!plainObject(value) || !Object.hasOwn(value, "command") || typeof value.command !== "string" ||
      Object.keys(value).some(k => k !== "command" && k !== "args")) return null;
  const command = currentName(value.command), args = Object.hasOwn(value, "args") ? value.args : {};
  if (!plainObject(args) || command.includes(":")) return null;
  const names = Object.keys(args);
  if (!names.length) return ACTIONS.has(command) ? command : null;
  const name = names[0], arg = args[name];
  if (names.length !== 1 || ARGUMENTS.get(command) !== name) return null;
  if (name === "index") {
    if (!Number.isInteger(arg) || (typeof raw === "string" && !/:\s*[1-9]\s*\}/.test(raw))) return null;
  } else if (typeof arg !== "string") return null;
  const action = command + ":" + arg;
  return ACTIONS.has(action) ? action : null;
}

// Herdr installs section keys in Rust BTreeMap (Unicode code point) order.
function keyOrder(a, b) {
  if (a === b) return 0;
  for (let i = 0; i < a.length && i < b.length;) {
    const point = a.codePointAt(i), other = b.codePointAt(i);
    if (point !== other) return point - other;
    i += point > 0xffff ? 2 : 1;
  }
  return a.length - b.length;
}

export function resolveBindings(entries, layoutName, platform) {
  const cache = new Map(), actions = new Map();
  function stroke(token) {
    if (!cache.has(token)) cache.set(token, parseStroke(token, platform));
    return cache.get(token);
  }
  const music = stroke("ctrl-shift-m"), musicId = music.id;
  const roots = new Set([musicId]), ids = new Set([musicId]);
  const records = [], others = [], sections = new Set(["global", "terminal"]);
  if (layoutName) sections.add("layout:" + layoutName);
  for (const entry of entries ?? []) {
    if (!sections.has(entry?.section) || typeof entry.keys !== "string") continue;
    if (!actions.has(entry.action)) actions.set(entry.action, bindingAction(entry.action));
    const action = actions.get(entry.action);
    if (!action) { others.push(entry); continue; }
    const strokes = tokens(entry.keys).map(stroke);
    if (!strokes.length || isResetStroke(strokes[0], platform)) continue;
    const id = strokes.map(s => s.id).join(" ");
    roots.add(strokes[0].id);
    ids.add(id);
    records.push({ entry, id, binding: { action, strokes, id } });
  }
  // Off-sheet commands only matter if they shadow the same complete chord.
  for (const entry of others) {
    const parts = /^[!-~]+(?: [!-~]+)*$/.test(entry.keys) ? entry.keys.split(" ") : tokens(entry.keys);
    if (!parts.length) continue;
    let id = stroke(parts[0]).id;
    if (!roots.has(id)) continue;
    for (let i = 1; i < parts.length; i++) id += " " + stroke(parts[i]).id;
    if (ids.has(id)) records.push({ entry, id, binding: null });
  }

  const normal = new Map(), terminal = new Map(), bindings = new Map();
  records.sort(({ entry: a }, { entry: b }) => keyOrder(a.section, b.section) || keyOrder(a.keys, b.keys));
  for (const { entry, id, binding } of records) {
    // A global pass-through only reserves a free MusicBox key.
    if (entry.section === "global" && entry.action === "terminal" && (id !== musicId || normal.has(id))) continue;
    (entry.section === "terminal" ? terminal : normal).set(id, binding);
  }
  const focused = new Map([...normal, ...terminal]);
  function add(binding, terminalOnly = false, inTerminal = true) {
    if (!bindings.has(binding.action)) bindings.set(binding.action, []);
    bindings.get(binding.action).push({ ...binding, terminalOnly, inTerminal });
  }
  for (const [id, b] of normal) {
    if (b && !b.action.startsWith("terminal.")) add(b, false, focused.get(id)?.action === b.action);
  }
  for (const [id, b] of focused) {
    if (b?.action.startsWith("terminal.")) add(b);
    else if (b && b.action !== normal.get(id)?.action) add(b, true);
  }
  if (!bindings.has(MUSIC) && !normal.has(musicId) && !terminal.has(musicId)) add({ action: MUSIC, strokes: [music], id: musicId });
  return bindings;
}

function groupedChords(bindings, action, platform) {
  const panes = action === "pane.go", targets = panes ? ARROWS : DIGITS;
  const remaining = new Set(targets.flatMap(t => bindings.get(action + ":" + t) ?? []));
  const singles = new Map();
  for (const b of remaining) {
    if (!b.terminalOnly && b.strokes.length === 1) singles.set(b.id, b);
  }
  const labels = [];
  const sets = panes ? [[..."hjkl"], ARROWS] : [DIGITS];
  for (const keys of sets) {
    const order = keys[0] === "h" ? ["left", "down", "up", "right"] : keys;
    for (const first of singles.values()) {
      const { key, mods } = first.strokes[0];
      if (key !== keys[0]) continue;
      const group = keys.map(k => singles.get(strokeId(mods, k)));
      if (!group.every((b, i) => b?.action === action + ":" + order[i])) continue;
      for (const b of group) remaining.delete(b);
      const start = formatBinding(first, platform);
      labels.push(panes ? [start, ...keys.slice(1).map(k => keyLabel(k, platform))].join(" / ")
        : start + " … " + formatBinding(group.at(-1), platform));
    }
  }
  return labels.concat([...remaining].map(b => formatBinding(b, platform)));
}

function zoomBindings(bindings) {
  const zoom = bindings.get("app.zoom_in") ?? [];
  // Drop only the final + or =, keeping all previous strokes and the modifiers.
  const prefix = b => b.terminalOnly + ":" + b.id.slice(0, -1);
  const plus = new Map(zoom.filter(b => b.strokes.at(-1).key === "+").map(b => [prefix(b), b]));
  return zoom.filter(b => {
    const other = b.strokes.at(-1).key === "=" && plus.get(prefix(b));
    return !other || (b.inTerminal && !other.inTerminal);
  }).concat(bindings.get("app.zoom_out") ?? [], bindings.get("app.zoom_reset") ?? []);
}

export function buildHotkeys(bindings, platform) {
  function labels(action) {
    if (action === "pane.go" || action === "space.select" || action === "tab.select") return groupedChords(bindings, action, platform);
    const chords = action === "app.zoom_in" ? zoomBindings(bindings) : bindings.get(action) ?? [];
    return chords.map(b => formatBinding(b, platform));
  }
  const categories = HOTKEY_CATEGORIES.map(cat => ({
    ...cat, items: cat.items.map(item => ({ ...item, labels: labels(item.action) })),
  }));
  function hint(action, preferred) {
    const all = bindings.get(action) ?? [], normal = all.filter(b => !b.terminalOnly);
    const choices = normal.length ? normal : all;
    const choice = (preferred && choices.find(b => b.strokes.at(-1).key === preferred)) || choices[0];
    return choice ? formatBinding(choice, platform).toUpperCase() : "";
  }
  const hints = [], switcher = hint("mod.open:company-switcher");
  const prev = hint("space.prev", "["), next = hint("space.next", "]");
  if (switcher) hints.push(switcher + " FLOOR SWITCHER");
  if (prev && next) hints.push(prev + " / " + next + " SWITCH FLOORS");
  else if (prev) hints.push(prev + " PREVIOUS FLOOR");
  else if (next) hints.push(next + " NEXT FLOOR");
  return { categories, footer: hints.join(" · ") };
}

function keysPath(home) {
  const file = home.replace(/[\\/]+$/, "") + "/keys.json";
  return /^[a-z]:[\\/]|^\\\\/i.test(home) ? file.replace(/\//g, "\\") : file;
}

function fileEntries(raw) {
  const safe = raw.replace(/"(?:[^"\\]|\\.)*"|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/g,
    token => token[0] !== '"' && /[.eE]/.test(token) ? "null" : token);
  const config = JSON.parse(safe);
  if (!plainObject(config)) return [];
  return Object.entries(config).flatMap(([section, map]) => !plainObject(map) ? [] :
    Object.entries(map).map(([keys, action]) => ({ section, keys, action })));
}

function badges(labels) {
  if (!labels.length) return [div().font_family(MONO).text_size(11).text_color("#585b70").child("—")];
  return labels.map(label => div().px(6).py(1.5).bg("#11111b").border_1().border_color("#45475a")
    .text_size(9).font_bold().font_family(MONO).text_color("#89b4fa").child(label));
}

export default class CompanyHotkeys extends View {
  init(_props, cx) {
    this.closed = false;
    this.keysEpoch = 0;
    this.rawKeys = this.sheetCache = null;
    this.handle = cx.focus_handle();
    this.handle.focus();
    if (!keys()?.length) this.readFallback(cx);
  }

  liveKeys() {
    const live = keys();
    if (live?.length && this.rawKeys !== null) {
      this.keysEpoch++;
      this.rawKeys = this.sheetCache = null;
    }
    return live;
  }

  readFallback(cx) {
    if (this.closed || this.rawKeys !== null) return;
    const epoch = this.keysEpoch;
    this.rawKeys = [];
    this.sheetCache = null;
    cx.spawn(async cx => {
      try {
        const home = appHome();
        if (!home) return;
        const raw = await readTextFile(keysPath(home));
        if (this.closed || epoch !== this.keysEpoch || this.liveKeys()?.length || !raw) return;
        this.rawKeys = fileEntries(raw);
        cx.notify();
      } catch {}
    });
  }

  close() {
    this.closed = true;
    this.sheetCache = null;
    this.handle?.release?.();
  }

  closeModal() {
    const ov = props()?.overlay;
    if (ov) closeOverlay(ov);
    else run("overlay.close");
  }

  render(cx) {
    const live = this.liveKeys();
    if (!live?.length) this.readFallback(cx);
    const entries = live?.length ? live : this.rawKeys ?? [];
    const platform = window()?.platform, name = activeLayout(shared("layout"), layout());
    const snapshot = [name, platform], last = this.sheetCache?.snapshot;
    for (const e of entries) snapshot.push(e?.section, e?.keys, typeof e?.action === "object" ? JSON.stringify(e.action) : e?.action);
    if (snapshot.length !== last?.length || snapshot.some((value, i) => value !== last[i])) {
      this.sheetCache = { snapshot, model: buildHotkeys(resolveBindings(entries, name, platform), platform) };
    }
    const { categories, footer } = this.sheetCache.model;

    return v_flex()
      .id("company-hotkeys")
      .track_focus(this.handle)
      .on_key_down((e, cx) => {
        if (e.key === "escape") {
          this.closeModal();
          cx.stop_propagation();
        }
      })
      .size_full()
      .min_h(0)
      .relative()
      .children(box("#45475a", "#181825", "#11111b"))
      .child(
        v_flex()
          .relative()
          .size_full()
          .p(12)
          .gap(8)
          .font_family(MONO)
          .text_size(12)
          .child(
            h_flex()
              .h(30)
              .px(4)
              .pb(6)
              .items_center()
              .justify_between()
              .border_b(1)
              .border_color("#313244")
              .child(
                h_flex()
                  .gap(8)
                  .items_center()
                  .child(svg("mods/company-brand/keyboard.svg").size(15).text_color("#89b4fa"))
                  .child(
                    div()
                      .text_size(12)
                      .font_bold()
                      .text_color("#cdd6f4")
                      .child("HOTKEYS REFERENCE"),
                  )
                  .child(
                    div()
                      .px(5)
                      .py(1)
                      .bg("#89b4fa18")
                      .border_1()
                      .border_color("#89b4fa44")
                      .text_size(9)
                      .font_bold()
                      .text_color("#89b4fa")
                      .child("READ-ONLY"),
                  ),
              )
              .child(
                h_flex()
                  .id("btn-esc-hotkeys")
                  .relative()
                  .h(22)
                  .px(8)
                  .items_center()
                  .justify_center()
                  .cursor_pointer()
                  .children(box("#45475a", "#313244", "#11111b"))
                  .hover((s) => s.text_color("#ffffff"))
                  .on_click((_e, _cx) => this.closeModal())
                  .child(
                    div()
                      .font_family(MONO)
                      .text_size(9.5)
                      .font_bold()
                      .text_color("#a6adc8")
                      .child("ESC"),
                  ),
              ),
          )
      .child(
        v_flex()
          .id("hotkeys-scroll-area")
          .flex_1()
          .min_h(0)
          .gap(8)
          .overflow_y_scrollbar()
          .children(
            categories.map((cat, catIdx) =>
              v_flex()
                .id(`hotkey-cat-${catIdx}`)
                .p(6)
                .gap(5)
                .bg("#14141e")
                .border_1()
                .border_color("#262637")
                .child(
                  h_flex()
                    .px(8)
                    .py(3)
                    .bg("#1e1e2e")
                    .border_1()
                    .border_color("#313244")
                    .items_center()
                    .child(
                      div()
                        .font_bold()
                        .font_family(MONO)
                        .text_size(10)
                        .text_color("#89b4fa")
                        .child(`■ ${cat.category.toUpperCase()} ■`),
                    ),
                )
                .child(
                  v_flex()
                    .gap(3)
                    .children(
                      cat.items.map((item, itemIdx) =>
                        h_flex()
                          .id(`hotkey-row-${catIdx}-${itemIdx}`)
                          .px(8)
                          .py(4)
                          .bg("#181825")
                          .border_1()
                          .border_color("#262637")
                          .items_center()
                          .justify_between()
                          .hover((s) => s.bg("#222334").border_color("#3b3e5b"))
                          .child(
                            v_flex()
                              .flex_1()
                              .min_w(0)
                              .gap(1)
                              .child(
                                div()
                                  .font_family(MONO)
                                  .text_size(11)
                                  .font_bold()
                                  .text_color("#cdd6f4")
                                  .child(item.name),
                              )
                              .child(
                                div()
                                  .font_family(MONO)
                                  .text_size(9)
                                  .text_color("#6c7086")
                                  .child(item.desc),
                              ),
                          )
                          .child(
                            h_flex()
                              .gap(4)
                              .items_center()
                              .flex_wrap()
                              .children(badges(item.labels)),
                          ),
                      ),
                    ),
                ),
            ),
          ),
      )
          .child(
            h_flex()
              .h(24)
              .px(6)
              .items_center()
              .justify_between()
              .border_t(1)
              .border_color("#313244")
              .font_family(MONO)
              .text_size(9)
              .text_color("#6c7086")
              .child(footer)
              .child("ESC CLOSE"),
          ),
      );
  }
}

export { CompanyHotkeys };
