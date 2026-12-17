import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { clashes, snapshot } from "../mods/company-agents/crew.js";

const desks = (...cwds) => cwds.map((cwd, i) => ({ address: `t${i + 1}`, cwd }));
const ok = (stdout) => ({ code: 0, stdout });
const gitCall = (cwd, ...args) => ["git", args, { cwd, timeout: 8000 }];
const probe = (cwd) => gitCall(cwd, "rev-parse", "--show-toplevel", "--path-format=absolute", "--git-common-dir");
const status = (cwd) => gitCall(cwd, "--no-optional-locks", "status", "--porcelain=v1");

async function scan(items, git) {
  const calls = [];
  const snap = await snapshot((bin, args, opts) => {
    calls.push([bin, args, opts]);
    return Promise.resolve(git(opts.cwd, args));
  }, items);
  return { calls, snap };
}

test("separate repos need one probe per cwd and no status", async () => {
  const { calls, snap } = await scan(desks("/repo-a", "/repo-b"), (cwd) => ok(`${cwd}\n${cwd}/.git\n`));
  assert.deepEqual(calls, [probe("/repo-a"), probe("/repo-b")]);
  for (const desk of snap.values()) assert.deepEqual(desk.files, new Set());
  assert.deepEqual(clashes(snap, () => true), new Map());
});

test("two subfolders share one status and independent file sets", async () => {
  const { calls, snap } = await scan(desks("/repo/a", "/repo/b"), (_, args) =>
    ok(args[0] === "rev-parse" ? "/repo\r\n/repo/.git\r\n" : ' M "a file.js"\r\nR  old.js -> new.js\r\n'));
  assert.deepEqual(calls, [probe("/repo/a"), probe("/repo/b"), status("/repo")]);
  const files = ["a file.js", "new.js"];
  assert.deepEqual(clashes(snap, () => true).get("t1"), { kind: "folder", others: ["t2"], files });
  snap.get("t1").files.clear();
  assert.deepEqual(snap.get("t2").files, new Set(files));
});

test("two worktrees check status separately and flag only overlapping files", async () => {
  const { calls, snap } = await scan(desks("/repo", "/repo-wt"), (cwd, args) =>
    ok(args[0] === "rev-parse" ? `${cwd}\n/repo/.git\n` : ` M shared.js\n?? ${cwd.slice(1)}.js\n`));
  assert.deepEqual(calls, [probe("/repo"), probe("/repo-wt"), status("/repo"), status("/repo-wt")]);
  assert.deepEqual(clashes(snap, () => false).get("t1"), { kind: "file", others: ["t2"], files: ["shared.js"] });
});

test("Git without --no-optional-locks retries status once per worktree", async () => {
  const { calls, snap } = await scan(desks("/repo", "/repo-wt"), (cwd, args) => {
    if (args[0] === "rev-parse") return ok(cwd + "\n/repo/.git\n");
    if (args[0] === "--no-optional-locks") return { code: 129, stderr: "unknown option: --no-optional-locks" };
    return ok(" M shared.js\n");
  });
  for (const cwd of ["/repo", "/repo-wt"]) {
    assert.deepEqual(calls.filter(([, , opts]) => opts.cwd === cwd), [
      probe(cwd), status(cwd), gitCall(cwd, "status", "--porcelain=v1"),
    ]);
  }
  assert.deepEqual(clashes(snap, () => true).get("t1"), { kind: "file", others: ["t2"], files: ["shared.js"] });
});

test("other status failures stay local and never trigger a retry", async () => {
  for (const fail of [
    () => ({ code: 128, stderr: "failed with --no-optional-locks", stdout: " M ignored.js\n" }),
    () => ({ code: 129, stderr: "unknown option: --porcelain" }),
    () => Promise.reject(new Error("timeout")),
    () => { throw new Error("spawn failed"); },
  ]) {
    const { calls, snap } = await scan(desks("/bad", "/bad", "/repo", "/repo-wt"), (cwd, args) => {
      if (args[0] === "rev-parse") return ok(cwd + "\n" + (cwd === "/bad" ? "/bad" : "/repo") + "/.git\n");
      return cwd === "/bad" ? fail() : ok(" M shared.js\n");
    });
    assert.deepEqual(calls.filter(([, args]) => args.includes("status")), [
      status("/bad"), status("/repo"), status("/repo-wt"),
    ]);
    assert.deepEqual(snap.get("t1").files, new Set());
    assert.deepEqual(clashes(snap, () => false).get("t3"), { kind: "file", others: ["t4"], files: ["shared.js"] });
  }
});

test("only the last cwd for each address counts, even when two desks have the same cwd", async () => {
  const repo = (cwd, args) => ok(args[0] === "rev-parse" ? `${cwd}\n${cwd}/.git\n` : "");
  const [desk] = desks("/repo");
  const single = await scan([{ ...desk, cwd: "/old" }, desk, desk], repo);
  assert.deepEqual(single.calls, [probe("/repo")]);
  assert.equal(single.snap.size, 1);
  assert.equal(single.snap.get("t1").cwd, "/repo");
  const pair = await scan(desks("/repo", "/repo"), repo);
  assert.deepEqual(pair.calls, [probe("/repo"), status("/repo")]);
});

test("non-repos, failed execs and malformed output do not trigger a second probe", async () => {
  for (const git of [
    () => ({ code: 128, stderr: "fatal: not a git repository" }),
    () => ({ code: 128, stderr: "fatal: kein Git-Repository" }),
    () => Promise.reject(new Error("git unavailable")),
    () => { throw new Error("git unavailable"); },
    () => ok("/repo\n"),
    () => ok("/repo\n--git-common-dir\n"),
  ]) {
    const { calls, snap } = await scan(desks("/outside"), git);
    assert.deepEqual(calls, [probe("/outside")]);
    assert.deepEqual(snap.get("t1"), { cwd: "/outside", top: null, common: null, files: new Set() });
  }
});

test("older Git resolves the main repo's relative common dir from its root", async () => {
  for (const failure of [
    { code: 128, stderr: "unknown option --path-format" },
    { code: 128, stdout: "/repo\n" },
    ok("/repo\n--path-format=absolute\n.git\n"),
  ]) {
    const { calls, snap } = await scan(desks("/repo/sub", "/repo-wt"), (cwd, args) => {
      if (args[0] !== "rev-parse") return ok(" M shared.js\n");
      if (args.includes("--path-format=absolute")) return failure;
      if (args[1] === "--show-toplevel") return ok(cwd === "/repo/sub" ? "/repo\n" : "/repo-wt\n");
      return ok(cwd === "/repo" ? ".git\n" : "/repo/.git\n");
    });
    for (const [cwd, top] of [["/repo/sub", "/repo"], ["/repo-wt", "/repo-wt"]]) {
      assert.deepEqual(calls.filter(([, , opts]) => opts.cwd === cwd || opts.cwd === top), [
        probe(cwd), gitCall(cwd, "rev-parse", "--show-toplevel"),
        gitCall(top, "rev-parse", "--git-common-dir"), status(top),
      ]);
    }
    assert.equal(snap.get("t1").common, "/repo/.git");
    assert.equal(clashes(snap, () => true).get("t1").kind, "file");
  }
});

test("separate probes preserve path characters and use the worktree's separators", async () => {
  for (const [top, common, expected] of [
    ["/repo ", ".git", "/repo /.git"],
    ["/repo\\", "./.git", "/repo\\/.git"],
    ["/repo", "\\dir ", "/repo/\\dir "],
    ["/re\npo", "/re\npo/.git", "/re\npo/.git"],
    ["C:\\repo", ".git", "C:\\repo\\.git"],
    ["C:/repo", ".\\meta\\git", "C:/repo/meta/git"],
    ["\\\\server\\repo", "./meta/git", "\\\\server\\repo\\meta\\git"],
    ["C:\\linked", "\\\\server\\repo\\.git", "\\\\server\\repo\\.git"],
  ]) {
    const { calls, snap } = await scan(desks(top), (_, args) => {
      if (args.includes("--path-format=absolute")) {
        if (top.includes("\n")) return ok(top + "\n" + common + "\n");
        return { code: 128, stderr: "unknown option --path-format" };
      }
      return ok((args[1] === "--show-toplevel" ? top : common) + "\r\n");
    });
    assert.deepEqual(calls, [
      probe(top), gitCall(top, "rev-parse", "--show-toplevel"), gitCall(top, "rev-parse", "--git-common-dir"),
    ]);
    assert.deepEqual(snap.get("t1"), { cwd: top, top, common: expected, files: new Set() });
  }
});

test("real Git skips a lone repo and detects a shared edit across worktrees", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pixel-hq-crew-"));
  try {
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
    env.HOME = env.XDG_CONFIG_HOME = tmp;
    const options = { env, encoding: "utf8", timeout: 8000 };
    const git = (cwd, ...args) => execFileSync("git", args, { ...options, cwd });
    const run = (cwd, args) => {
      const { status: code, stdout, stderr } = spawnSync("git", args, { ...options, cwd });
      return { code, stdout, stderr };
    };
    const root = fs.realpathSync(tmp).split(path.sep).join("/");
    const main = `${root}/main`, linked = `${root}/linked`, solo = `${root}/solo`;
    git(root, "init", "-q", main);
    git(root, "init", "-q", solo);
    // Older Git needs a commit for worktree add. Link an unborn branch and let Git verify it.
    const admin = `${main}/.git/worktrees/linked`;
    fs.mkdirSync(admin, { recursive: true });
    fs.mkdirSync(linked);
    fs.writeFileSync(`${linked}/.git`, `gitdir: ${admin}\n`);
    fs.writeFileSync(`${admin}/HEAD`, "ref: refs/heads/other\n");
    fs.writeFileSync(`${admin}/commondir`, "../..\n");
    fs.writeFileSync(`${admin}/gitdir`, `${linked}/.git\n`);
    assert.ok(git(main, "worktree", "list", "--porcelain").split(/\r?\n/).includes(`worktree ${linked}`));
    for (const cwd of [main, linked, solo]) {
      const file = path.join(cwd, "shared.js");
      fs.writeFileSync(file, "initial\n");
      git(cwd, "add", "shared.js");
      fs.writeFileSync(file, `edited in ${path.basename(cwd)}\n`);
    }

    const lone = await scan(desks(solo), run);
    assert.equal(lone.snap.get("t1").top, solo);
    assert.equal(lone.calls.some(([, args]) => args.includes("status")), false);
    const pair = await scan(desks(main, linked), run);
    assert.deepEqual(pair.calls.filter(([, args]) => args[0] === "--no-optional-locks"), [status(main), status(linked)]);
    assert.deepEqual(clashes(pair.snap, () => true).get("t1"), {
      kind: "file", others: ["t2"], files: ["shared.js"],
    });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
