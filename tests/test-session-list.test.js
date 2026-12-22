const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

function element() {
  const node = { items: [], key: null, click: null };
  const view = new Proxy(node, {
    get(target, name) {
      if (name in target) return target[name];
      return (value, configure) => {
        if (name === "id") target.key = value;
        if (name === "on_click") target.click = value;
        if (name === "child") target.items.push(value);
        if (name === "children") target.items.push(...value);
        if (name === "when" && value) configure(view);
        return view;
      };
    },
  });
  return view;
}

function nodes(view) {
  if (!view || typeof view === "string") return [];
  return [view, ...view.items.flatMap(nodes)];
}

const file = path.join(__dirname, "../mods/company-agents/linked-sessions.js");
const source = fs.readFileSync(file, "utf8").replace(/^import .*;$/gm, "").replace(/^export /gm, "");

function createList(host, query) {
  const create = new Function("div", "h_flex", "v_flex", "InputState", "Input", ...Object.keys(host),
    source + "\nreturn new SessionHistory();");
  return create(element, element, element, { new: () => ({ on() {}, value: query }) },
    { new: element }, ...Object.values(host));
}

test("saved sessions keep child rows inline and open the selected provider once", async () => {
  const folder = "/projects/example";
  const child = { id: "claude:child", cliId: "child", provider: "claude", title: "Child task",
    folder: folder + "/.claude/worktrees/task", available: true, terminal: "t2", children: [] };
  const parent = { ...child, id: "claude:parent", cliId: "parent", title: "Main plan",
    folder, terminal: null, children: [child] };
  const codex = { ...parent, id: "codex:code", cliId: "code", provider: "codex", title: "Codex task", children: [] };
  const gemini = { ...codex, id: "gemini:gem", cliId: "gem", provider: "gemini", title: "Gemini task" };
  const pi = { ...codex, id: "pi:one", cliId: "one", provider: "pi", title: "Pi task",
    piCommand: "pi", sessionPath: "/saved sessions/pi/one.jsonl" };
  const omp = { ...pi, id: "pi:two", cliId: "two", piCommand: "omp", sessionPath: "/saved sessions/omp/two.jsonl" };
  const opencode = { ...codex, id: "opencode:ses_abc", cliId: "ses_abc", provider: "opencode", title: "OpenCode task" };
  const calls = [];
  let query = "";
  let scan;
  const host = {
    appHome: () => "/app",
    agents: () => [],
    checking: () => false,
    exec: async (bin, [, script, args]) => {
      assert.equal(bin, "python3");
      assert.equal(script, "/app/mods/company-agents/session-history.py");
      assert.deepEqual(JSON.parse(args).folders, [folder]);
      return { code: 0, stdout: JSON.stringify([parent, codex, gemini, pi, omp, opencode]) };
    },
    focused: () => ({ cwd: folder, terminal: "t1" }),
    home: () => "/home",
    knownAgents: async () => [{ key: "codex", run: ["/opt/tools/codex", "--no-daemon", "--profile", "work"] }],
    panes: () => [],
    run: (name, args) => calls.push({ name, args }),
    spaces: () => [{ id: "example", active: true, tabs: [] }],
    terminals: () => [{ address: "t2", state: "live" }],
    window: () => ({ platform: "macos", visible: true }),
  };

  const list = createList(host, () => query);
  const cx = { notify() {}, spawn(callback) { scan = callback(cx); } };
  const render = () => nodes(list.render(cx, {}));
  const rows = (view) => view.map((node) => node.key).filter((key) => key?.startsWith("session-open-"));
  const click = (key) => {
    const node = render().find((item) => item.key === key);
    assert.equal(typeof node?.click, "function", key);
    return node.click(null, cx);
  };

  assert.equal(list.render(cx, {}), null);
  await scan;
  assert.deepEqual(rows(render()), ["session-open-claude:parent", "session-open-claude:child",
    "session-open-codex:code", "session-open-gemini:gem", "session-open-pi:one", "session-open-pi:two",
    "session-open-opencode:ses_abc"]);
  click("session-fold-claude:parent");
  assert.ok(!rows(render()).includes("session-open-claude:child"));

  query = "Child task";
  assert.deepEqual(rows(render()), ["session-open-claude:parent", "session-open-claude:child"]);
  click("session-open-claude:child");
  assert.deepEqual(calls.pop(), { name: "agent.focus", args: { terminal: "t2" } });

  query = "";
  click("session-provider-codex");
  assert.deepEqual(rows(render()), ["session-open-codex:code"]);
  const resume = render().find((node) => node.key === "session-open-codex:code").click;
  await Promise.all([resume(null, cx), resume(null, cx)]);

  click("session-provider-gemini");
  assert.deepEqual(rows(render()), ["session-open-gemini:gem"]);
  await click("session-open-gemini:gem");
  click("session-provider-pi");
  assert.deepEqual(rows(render()), ["session-open-pi:one", "session-open-pi:two"]);
  await click("session-open-pi:one");
  await click("session-open-pi:two");
  click("session-provider-opencode");
  assert.deepEqual(rows(render()), ["session-open-opencode:ses_abc"]);
  await click("session-open-opencode:ses_abc");
  assert.deepEqual(calls.map(({ name, args }) => [name, args.folder, args.argv]), [
    ["tab.new", folder, ["/opt/tools/codex", "--no-daemon", "--profile", "work", "resume", "code"]],
    ["tab.new", folder, ["gemini", "--resume", "gem"]],
    ["tab.new", folder, ["pi", "--session", pi.sessionPath]],
    ["tab.new", folder, ["omp", "--session", omp.sessionPath]],
    ["tab.new", folder, ["opencode", "--session", "ses_abc"]],
  ]);
});

test("the title folds the whole panel and the choice survives a restart", async () => {
  const folder = "/projects/example";
  const row = { id: "claude:task", provider: "claude", title: "Saved Claude task", folder, children: [] };
  const store = new Map();
  let scan;
  const host = {
    appHome: () => "/app",
    agents: () => [],
    checking: () => false,
    exec: async () => ({ code: 0, stdout: JSON.stringify([row]) }),
    focused: () => ({ cwd: folder }),
    home: () => "/home",
    localStorage: { getItem: (key) => store.get(key) ?? null, setItem: (key, value) => store.set(key, value) },
    panes: () => [],
    spaces: () => [{ id: "example", active: true, tabs: [] }],
    terminals: () => [],
    window: () => ({ platform: "macos", visible: true }),
  };
  let redraws = 0;
  const cx = { notify() { redraws += 1; }, spawn(callback) { scan = callback(cx); } };
  const open = async () => {
    const list = createList(host, () => "");
    list.render(cx, {});
    await scan;
    return list;
  };
  const keys = (list) => nodes(list.render(cx, {})).map((node) => node.key).filter(Boolean);
  const clickTitle = (list) => {
    const before = redraws;
    nodes(list.render(cx, {})).find((node) => node.key === "saved-session-title").click(null, cx);
    assert.equal(redraws, before + 1);
  };

  const list = await open();
  assert.ok(keys(list).includes("session-open-claude:task"));
  clickTitle(list);
  assert.deepEqual(keys(list), ["saved-session-panel", "saved-session-title"]);

  const restarted = await open();
  assert.deepEqual(keys(restarted), ["saved-session-panel", "saved-session-title"]);
  clickTitle(restarted);
  assert.ok(keys(restarted).includes("session-open-claude:task"));
  assert.ok(keys(await open()).includes("session-open-claude:task"));
});

test("refresh errors keep the last snapshot for the same project", async () => {
  let folder = "/projects/example";
  let time = 20000;
  let error = false;
  let scan;
  const claude = { id: "claude:task", provider: "claude", title: "Saved Claude task", folder, children: [] };
  const host = {
    appHome: () => "/app",
    agents: () => [],
    checking: () => false,
    Date: { now: () => time },
    exec: async () => {
      if (error) throw new Error("Timed out");
      return { code: 0, stdout: JSON.stringify([claude]) };
    },
    focused: () => ({ cwd: folder }),
    home: () => "/home",
    panes: () => [],
    spaces: () => [{ id: "example", active: true, tabs: [] }],
    terminals: () => [],
    window: () => ({ platform: "macos", visible: true }),
  };
  const list = createList(host, () => "");
  const cx = { notify() {}, spawn(callback) { scan = callback(cx); } };
  list.render(cx, {});
  await scan;
  assert.ok(nodes(list.render(cx, {})).some((node) => node.key === "session-open-claude:task"));

  error = true;
  time += 13000;
  list.refresh(cx, true);
  await scan;
  assert.ok(nodes(list.render(cx, {})).some((node) => node.key === "session-open-claude:task"));

  folder = "/projects/other";
  assert.equal(list.render(cx, {}), null);
  await scan;
  assert.equal(list.render(cx, {}), null);
});

test("opening Gemini checks the live tab first and starts Seatbelt histories with Seatbelt", async () => {
  const folder = "/projects/example";
  const idle = { address: "t7", state: "live", program: { key: "gemini" } };
  const row = { id: "gemini:current", cliId: "current", provider: "gemini", title: "Gemini task",
    folder, available: true, terminal: null, children: [] };
  const calls = [];
  const notices = [];
  const host = {
    appHome: () => "/app",
    agents: () => [],
    checking: () => false,
    exec: async (_bin, [, , mode, payload]) => {
      assert.equal(mode, "--gemini-live");
      const query = JSON.parse(payload);
      assert.equal(query.folder, folder);
      assert.deepEqual(query.live, [{
        address: "t7", provider: "gemini", pid: 42, argv: ["gemini"], folder,
      }]);
      return { code: 0, stdout: JSON.stringify({
        terminal: query.cliId === "current" ? "t7" : null, uncertain: query.cliId === "unknown",
      }) };
    },
    focused: () => ({ cwd: folder, terminal: "t1" }),
    hc: async ([command, address]) => {
      assert.deepEqual([command, address], ["get", "t7"]);
      return { code: 0, stdout: JSON.stringify({
        ...idle, foreground: { pid: 42, argv: ["gemini"], cwd: folder },
      }) };
    },
    home: () => "/home",
    notify: (notice) => notices.push(notice),
    panes: () => [],
    run: (name, args) => calls.push({ name, args }),
    spaces: () => [{ id: "example", active: true, tabs: [] }],
    terminals: () => [idle],
    window: () => ({ platform: "macos", visible: true }),
  };
  const list = createList(host, () => "");
  const cx = { notify() {} };
  await list.open(row, cx);
  await list.open({ ...row, id: "gemini:unknown", cliId: "unknown" }, cx);
  await list.open({ ...row, id: "gemini:seatbelt", cliId: "seatbelt", geminiSandbox: "sandbox-exec" }, cx);
  assert.deepEqual(calls, [
    { name: "agent.focus", args: { terminal: "t7" } },
    { name: "tab.new", args: { space: "example", name: row.title, folder,
      argv: ["env", "GEMINI_SANDBOX=sandbox-exec", "gemini", "--resume", "seatbelt"] } },
  ]);
  assert.match(notices[0].body, /no session ID/);
});

test("Gemini startup hook keeps existing settings and is installed once", async () => {
  const existing = { hooks: { SessionStart: [{ hooks: [{ name: "my-hook", command: "echo hello" }] }] },
    tools: { sandbox: true } };
  let raw = JSON.stringify(existing);
  const writes = [];
  const setup = new Function("appHome", "home", "exec", "readTextFile", "writeTextFile",
    source + "\nreturn setupGeminiSessionHook;")(
    () => "/app's folder", () => "/home",
    async (bin, args) => {
      assert.deepEqual([bin, args], ["printenv", ["GEMINI_CLI_HOME"]]);
      return { code: 0, stdout: "/gemini-home\n" };
    },
    async () => raw,
    async (path, next, expected) => {
      assert.equal(path, "/gemini-home/.gemini/settings.json");
      assert.equal(expected, raw);
      raw = next;
      writes.push(next);
    });
  await setup();
  await setup();
  assert.equal(writes.length, 1);
  const config = JSON.parse(raw);
  assert.deepEqual(config.tools, existing.tools);
  assert.deepEqual(config.hooks.SessionStart[0], existing.hooks.SessionStart[0]);
  const hook = config.hooks.SessionStart[1].hooks[0];
  assert.equal(hook.name, "pixel-hq-session-start");
  assert.ok(hook.command.includes('if [ -n "$HC_TERMINAL_ID" ]'));
  assert.ok(hook.command.includes("exec python3 -I -B '/app'\\''s folder/mods/company-agents/session-history.py' --gemini-start"));

  raw = '{"hooksConfig":{"enabled":false}}';
  await setup();
  assert.equal(writes.length, 1);
});
