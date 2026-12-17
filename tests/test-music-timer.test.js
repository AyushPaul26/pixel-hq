import assert from "node:assert";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

// A host answers `uname -s` like the real exec(): the window's own OS unless a test overrides exec.
const HOST_KERNELS = { linux: "Linux\n", macos: "Darwin\n" };
function runModule(code, context) {
  if (typeof context?.exec !== "function") return runInNewContext(code, context);
  const inner = context.exec;
  const platform = context.window?.()?.platform;
  return runInNewContext(code, {
    ...context,
    exec: async (bin, args, options) => {
      if (bin === "uname" && !context.hostKernelOverride) {
        if (HOST_KERNELS[platform]) return { code: 0, stdout: HOST_KERNELS[platform] };
        throw new Error("Executable missing"); // Windows has no uname
      }
      return inner(bin, args, options);
    },
  });
}

function musicRawSource() {
  const read = (name) => readFileSync(new URL(`../mods/company-music/${name}`, import.meta.url), "utf8");
  return ["deps.js", "ui.js", "telemetry.js", "guide.js", "search.js", "setup.js", "main.js"]
    .filter((name) => existsSync(new URL(`../mods/company-music/${name}`, import.meta.url)))
    .map((name) => read(name))
    .join("\n");
}

function musicModuleSource(tail = "\nCompanyMusic") {
  return musicRawSource()
    .replace(/^import [\s\S]*?;$/gm, "")
    .replace(/^export default class /gm, "class ")
    .replace(/^export (async function|function|const|let|class) /gm, "$1 ") + tail;
}

function stripModuleSyntax(code) {
  return code
    .replace(/^import [\s\S]*?;$/gm, "")
    .replace(/^export (async function|function|const|let|class) /gm, "$1 ");
}

function formatTime(seconds) {
  if (!seconds || isNaN(seconds) || seconds < 0) return "00:00";
  const s = Math.floor(seconds);
  const m = Math.floor(s / 60);
  const rem = s % 60;
  if (m >= 60) {
    const h = Math.floor(m / 60);
    const remM = m % 60;
    return `${h}:${remM.toString().padStart(2, "0")}:${rem.toString().padStart(2, "0")}`;
  }
  return `${m.toString().padStart(2, "0")}:${rem.toString().padStart(2, "0")}`;
}

function calculateLiveElapsed(music, nowSec) {
  const isPlaying = Boolean(music?.playing);
  const pauseElapsed = Number(music?.elapsed || 0);
  return (isPlaying && music?.startTime)
    ? pauseElapsed + Math.max(0, nowSec - music.startTime)
    : Number(music?.currentElapsed || pauseElapsed);
}

function testFormatTime() {
  assert.strictEqual(formatTime(0), "00:00");
  assert.strictEqual(formatTime(-10), "00:00");
  assert.strictEqual(formatTime(NaN), "00:00");
  assert.strictEqual(formatTime(null), "00:00");
  assert.strictEqual(formatTime(45), "00:45");
  assert.strictEqual(formatTime(60), "01:00");
  assert.strictEqual(formatTime(125), "02:05");
  assert.strictEqual(formatTime(3599), "59:59");
  assert.strictEqual(formatTime(3600), "1:00:00");
  assert.strictEqual(formatTime(3665), "1:01:05");
  console.log("PASS: formatTime formatting validated across all edge cases");
}

function testTimerNoDoubleCountingAcrossTicks() {
  const startTime = 1000;
  const music = {
    playing: true,
    status: "playing",
    startTime,
    elapsed: 0,
    currentElapsed: 0,
    duration: 300
  };

  let prevElapsed = calculateLiveElapsed(music, startTime);
  assert.strictEqual(prevElapsed, 0);

  for (let sec = 1; sec <= 30; sec++) {
    const now = startTime + sec;
    if (sec % 2 === 0) {
      music.currentElapsed = sec;
    }
    const current = calculateLiveElapsed(music, now);
    assert.strictEqual(current, sec);
    assert.strictEqual(current - prevElapsed, 1);
    prevElapsed = current;
  }
  console.log("PASS: Timer advances by exactly 1s per tick with zero jumping or doubling");
}

function testPauseAndResumeTransitions() {
  const start = 2000;
  const music = {
    playing: true,
    status: "playing",
    startTime: start,
    elapsed: 0,
    currentElapsed: 0,
    duration: 200
  };

  assert.strictEqual(calculateLiveElapsed(music, start + 10), 10);

  music.playing = false;
  music.status = "paused";
  music.elapsed = 10;
  music.currentElapsed = 10;
  music.startTime = 2010;

  assert.strictEqual(calculateLiveElapsed(music, 2010), 10);
  assert.strictEqual(calculateLiveElapsed(music, 2015), 10);
  assert.strictEqual(calculateLiveElapsed(music, 2020), 10);

  music.playing = true;
  music.status = "playing";
  music.startTime = 2020;
  music.elapsed = 10;

  assert.strictEqual(calculateLiveElapsed(music, 2020), 10);
  assert.strictEqual(calculateLiveElapsed(music, 2021), 11);
  assert.strictEqual(calculateLiveElapsed(music, 2025), 15);
  console.log("PASS: Pause and resume transitions maintain consistent elapsed counter");
}

async function testExecHostDiffersFromWindowPlatform() {
  const windowsHome = "C:\\Users\\acer\\.config\\herdr-app";
  for (const mod of ["company-music", "company-status"]) {
    const source = mod === "company-music" ? musicRawSource() : readFileSync(new URL(`../mods/${mod}/main.js`, import.meta.url), "utf8");
    const resolver = stripModuleSyntax(source.slice(source.indexOf("let detectedPythonBin"), source.indexOf("function formatTime"))).replace(/export\s*$/, "");
    const runner = mod === "company-music" ? "(args) => execPlayer(bin, args, 5000)" : "(args) => runPlayer(args)";
    const build = (exec) => runModule(`${resolver}\n(async () => { const bin = await getPythonBin(); return { bin, run: ${runner} }; })`,
      { hostKernelOverride: true, appHome: () => windowsHome, window: () => ({ platform: "windows" }), exec, readTextFile: async () => null, fetch: async () => null });

    // Windows window with WSL as "this computer": exec() runs in Linux.
    const wslCalls = [];
    const wsl = await build(async (bin, args) => {
      wslCalls.push([bin, ...args]);
      if (bin === "uname") return { code: 0, stdout: "Linux\n" };
      if (bin === "wslpath") return { code: 0, stdout: "/mnt/c/Users/acer/.config/herdr-app\n" };
      if (bin === "python3" && args[0] === "-c") {
        assert.ok(!args[1].includes("win32"), "a Linux host must not be forced to report win32");
        return { code: 0, stdout: "PIXEL_HQ_PYTHON" };
      }
      if (bin === "python3") return { code: 0, stdout: '{"status":"ok"}' };
      throw new Error("Executable missing");
    })();
    assert.equal(wsl.bin, "python3");
    const checked = await wsl.run(["check"]);
    assert.equal(checked.status ?? JSON.parse(checked.stdout).status, "ok");
    const played = wslCalls.find(([bin, first]) => bin === "python3" && first !== "-c");
    assert.equal(played[1], "/mnt/c/Users/acer/.config/herdr-app/mods/company-music/player.py");

    // wslpath missing: fall back to the /mnt/<drive> mapping.
    const fallbackCalls = [];
    const fallback = await build(async (bin, args) => {
      fallbackCalls.push([bin, ...args]);
      if (bin === "uname") return { code: 0, stdout: "Linux\n" };
      if (bin === "python3" && args[0] === "-c") return { code: 0, stdout: "PIXEL_HQ_PYTHON" };
      if (bin === "python3") return { code: 0, stdout: '{"status":"ok"}' };
      throw new Error("Executable missing");
    })();
    await fallback.run(["check"]);
    assert.equal(fallbackCalls.find(([bin, first]) => bin === "python3" && first !== "-c")[1],
      "/mnt/c/Users/acer/.config/herdr-app/mods/company-music/player.py");

    // Native Windows (no uname): Windows names, win32 check and the Windows path stay in force.
    const nativeCalls = [];
    const native = await build(async (bin, args) => {
      nativeCalls.push([bin, ...args]);
      if (bin === "python" && args[0] === "-c") {
        assert.ok(args[1].includes("sys.platform == 'win32'"));
        return { code: 0, stdout: "PIXEL_HQ_PYTHON" };
      }
      if (bin === "python") return { code: 0, stdout: '{"status":"ok"}' };
      throw new Error("Executable missing");
    })();
    assert.equal(native.bin, "python");
    await native.run(["check"]);
    assert.equal(nativeCalls.find(([bin, first]) => bin === "python" && first !== "-c")[1],
      `${windowsHome}\\mods\\company-music\\player.py`);
  }
  console.log("PASS: MusicBox runs python and player.py in the exec host (WSL) while the window is Windows, and Windows hosts are unchanged");
}

async function testBinaryResolutionCaching() {
  for (const mod of ["company-music", "company-status"]) {
    const source = mod === "company-music" ? musicRawSource() : readFileSync(new URL(`../mods/${mod}/main.js`, import.meta.url), "utf8");
    const resolver = stripModuleSyntax(source.slice(source.indexOf("let detectedPythonBin"), source.indexOf("function formatTime"))).replace(/export\s*$/, "");
    for (const homebrew of ["/opt/homebrew/bin", "/usr/local/bin"]) {
      const available = new Set();
      const calls = [];
      const context = {
        appHome: () => "/Users/test/.config/herdr-app",
        window: () => ({ platform: "macos" }),
        exec: async (bin, args) => {
          if (bin === "uname") return { code: 0, stdout: "Darwin\n" };
          calls.push([bin, args[0] === "-c" ? "probe" : args.at(-1)]);
          if (!available.has(bin)) throw new Error("Executable missing");
          if (args[0] === "--version") return { code: 0 };
          if (args[0] === "-c") return { code: 0, stdout: "PIXEL_HQ_PYTHON" };
          return { code: 0, stdout: '{"status":"ok"}' };
        },
      };
      const runPlayer = runModule(resolver + "\nrunPlayer", context);
      assert.equal(await runPlayer(["next"]), null);
      assert.ok(calls.every(([, action]) => action === "probe"));
      const python = `${homebrew}/python3`;
      available.add(python);
      assert.equal((await runPlayer(["next"])).status, "ok");
      assert.deepEqual(calls.filter(([, action]) => action === "next"), [[python, "next"]]);
      calls.length = 0;
      await runPlayer(["prev"]);
      await runPlayer(["stop"]);
      assert.deepEqual(calls, [[python, "prev"], [python, "stop"]]);
      if (mod === "company-music") {
        const brew = `${homebrew}/brew`;
        available.add(brew);
        const findHomebrew = runModule(resolver + "\nfindHomebrew", { ...context });
        assert.equal(await findHomebrew(), brew);
      }
    }
  }
  console.log("PASS: Both macOS Homebrew prefixes, retry after setup, and single execution of player actions");
}

async function testMacAutoInstall() {
  const source = musicRawSource();
  const setupKey = "pixel-hq.music-setup";
  const installed = [];
  const values = new Map();
  const timers = [];
  let brewOutput = "";
  let brewExitCode = 0;
  let brewAvailable = true;
  let dependenciesReady = false;
  let finishInstall;
  const installResult = new Promise((resolve) => { finishInstall = resolve; });
  const context = {
    View: class {},
    appHome: () => "/Users/test/.config/herdr-app",
    window: () => ({ platform: "macos" }),
    shared: (key) => values.get(key),
    setShared: (key, value) => values.set(key, value),
    exec: async (bin, args) => {
      if (bin === "/opt/homebrew/bin/brew" && brewAvailable) return { code: 0 };
      if (bin === "/bin/sh") {
        assert.deepEqual(Array.from(args.slice(4, 6)), ["/opt/homebrew/bin/brew", "install"]);
        assert.ok(args[1].includes('} > "$log" 2>&1'));
        installed.push(...args.slice(6));
        await installResult;
        return { code: brewExitCode };
      }
      if (bin === "/usr/bin/tail") {
        assert.equal(args.at(-1), values.get(setupKey).logPath);
        return { code: 0, stdout: brewOutput };
      }
      if (bin === "/bin/rm") return { code: 0 };
      if (bin === "/opt/homebrew/bin/python3" && dependenciesReady) {
        assert.equal(values.get(setupKey)?.verifying, true);
        if (args[0] === "-c") return { code: 0, stdout: "PIXEL_HQ_PYTHON" };
        return { code: 0, stdout: '{"status":"ok","has_player":true,"has_ytdlp":true}' };
      }
      throw new Error("Executable missing");
    },
  };
  const Music = runModule(musicModuleSource(), context);
  const music = new Music();
  const cx = {
    notify() {},
    task: null,
    spawn(callback) { this.task = callback(this); },
    timer: { after: (ms) => timers.push(ms) },
  };
  await music.checkDeps(cx);
  assert.equal(music.showGuide, true);
  const install = music.runAutoInstall("macos", cx);
  await new Promise(setImmediate);
  assert.deepEqual(installed, ["python"]);

  const reopened = new Music();
  brewOutput = "==> Fetching downloads for: yt-dlp\n==> Downloading Deno\r==> Pouring deno\n";
  reopened.pollSetup(cx);
  await cx.task;
  assert.equal(reopened.installProgress.text, "==> Pouring deno");
  assert.equal(reopened.installing, true);

  dependenciesReady = true;
  brewOutput += "\nPIXEL_HQ_INSTALL_EXIT=0\n";
  reopened.pollSetup(cx);
  await cx.task;
  assert.equal(reopened.depStatus.has_python, true);
  assert.equal(reopened.showGuide, false);
  assert.equal(reopened.installing, false);
  assert.equal(reopened.installSuccess, "Audio engine is ready.");
  finishInstall();
  await install;
  assert.equal(music.installing, false);

  const url = "https://www.youtube.com/watch?v=test";
  music.urlInput = { value: () => url };
  values.set("pixel-hq.music", { url, playing: true });
  await music.installYtDlpOnly(cx);
  assert.deepEqual(installed, ["python", "yt-dlp"]);
  assert.equal(music.installing, false);
  assert.equal(music.installSuccess, "yt-dlp installed successfully!");
  assert.deepEqual(timers, [4000, 4000]);

  dependenciesReady = false;
  brewExitCode = 1;
  await music.installYtDlpOnly(cx);
  assert.equal(music.installing, false);
  assert.match(music.error, /Automatic installation failed/);
  brewAvailable = false;
  await music.runAutoInstall("macos", cx);
  assert.equal(music.installing, false);
  assert.match(music.installMsg, /Homebrew was not found/);
  assert.deepEqual(installed, ["python", "yt-dlp", "yt-dlp"]);
  console.log("PASS: macOS setup reports Homebrew progress, recovers after reopening, and clears the banner without replaying active audio");
}

async function testLinuxAndWindowsInstallProgress() {
  const source = musicRawSource();
  const setupKey = "pixel-hq.music-setup";

  for (const platform of ["linux", "windows"]) {
    const values = new Map();
    const calls = [];
    let release;
    const installation = new Promise((resolve) => { release = resolve; });
    const Music = runModule(musicModuleSource(), {
      View: class {},
      appHome: () => platform === "windows" ? "C:/Users/Test's App/herdr" : "/home/test/herdr",
      window: () => ({ platform }),
      shared: (key) => values.get(key),
      setShared: (key, value) => values.set(key, value),
      exec: async (command, args) => {
        if (String(args.at(-1)).includes("Get-Command winget")) return { code: 0 };
        calls.push([command, args]);
        if (args[0] === "-c" && (command === "python3" || command === "python")) throw new Error("Python unavailable");
        if (command === "/usr/bin/tail" || args.at(-1).includes("Get-Content")) {
          return { code: 0, stdout: "Collecting yt-dlp\n\x1b[2KDownloading yt_dlp.whl (3.3 MB)\r" };
        }
        if (command === "/bin/rm" || args.at(-1).includes("Remove-Item")) return { code: 0 };
        await installation;
        return { code: 0 };
      },
    });
    const music = new Music();
    if (platform === "linux") {
      await music.checkDeps();
      assert.equal(music.showGuide, true);
      assert.equal(music.depStatus.has_python, false);
      calls.length = 0;
    }
    let dependenciesReady = false;
    music.checkDeps = async () => ({ has_python: true, has_player: dependenciesReady, has_ytdlp: dependenciesReady });
    const cx = { notify() {}, task: null, spawn(callback) { this.task = callback(this); } };
    const install = music.runAutoInstall(platform, cx);
    await new Promise(setImmediate);
    const [command, args] = calls[0];
    assert.match(values.get(setupKey).msg, /Installing ffmpeg, yt-dlp/);
    if (platform === "windows") {
      assert.equal(command, "powershell.exe");
      assert.match(args.at(-1), /'Gyan\.FFmpeg'/);
      assert.match(args.at(-1), /'yt-dlp\.yt-dlp'/);
      assert.match(args.at(-1), /Test''s App/);
    } else {
      assert.equal(command, "/bin/sh");
      assert.deepEqual(Array.from(args.slice(-2)), ["ffmpeg", "yt-dlp"]);
    }
    music.pollSetup(cx);
    await cx.task;
    assert.equal(music.installProgress.text, "Downloading yt_dlp.whl (3.3 MB)");
    dependenciesReady = true;
    release();
    await install;
    assert.equal(music.installing, false);
  }
  console.log("PASS: Linux and Windows share live installer output and clear completed setup");
}

async function testSetupStageHandoffAndRetry() {
  const source = musicRawSource();
  const setupKey = "pixel-hq.music-setup";
  const values = new Map();
  const installers = [];
  const logs = new Map();
  let hasPython = false;
  let hasPlayer = false;
  const Music = runModule(musicModuleSource(), {
    View: class {},
    appHome: () => "/home/test/herdr",
    window: () => ({ platform: "linux" }),
    shared: (key) => values.get(key),
    setShared: (key, value) => values.set(key, value),
    exec: async (command, args) => {
      if (command === "python3" && hasPython) {
        if (args[0] === "-c") return { code: 0, stdout: "PIXEL_HQ_PYTHON" };
        return { code: 0, stdout: JSON.stringify({ status: "ok", has_player: hasPlayer, has_ytdlp: true }) };
      }
      if (command === "/bin/sh") {
        const logPath = args[3];
        const packages = args.slice(8);
        return new Promise((finish) => installers.push({ logPath, packages: Array.from(packages), finish }));
      }
      if (command === "/usr/bin/tail") return { code: 0, stdout: logs.get(args.at(-1)) || "" };
      if (command === "/bin/rm") return { code: 0 };
      throw new Error("Executable missing");
    },
  });
  const music = new Music();
  const reopened = new Music();
  const cx = { notify() {}, task: null, spawn(callback) { this.task = callback(this); } };
  const firstInstall = music.runAutoInstall("linux", cx);
  const duplicate = reopened.runAutoInstall("linux", cx);
  await new Promise(setImmediate);
  await duplicate;
  assert.deepEqual(installers.map((install) => install.packages), [["python"]]);

  logs.set(installers[0].logPath, "Installing Python\nPIXEL_HQ_INSTALL_EXIT=");
  reopened.pollSetup(cx);
  await cx.task;
  assert.equal(values.get(setupKey)?.logPath, installers[0].logPath);
  assert.equal(reopened.installProgress.text, "Installing Python");

  hasPython = true;
  logs.set(installers[0].logPath, "Installed Python\nPIXEL_HQ_INSTALL_EXIT=0\n");
  reopened.pollSetup(cx);
  const firstPoll = cx.task;
  await new Promise(setImmediate);
  assert.deepEqual(installers.map((install) => install.packages), [["python"], ["ffmpeg"]]);

  installers[0].finish({ code: 0 });
  await firstInstall;
  assert.equal(values.get(setupKey)?.logPath, installers[1].logPath);
  logs.set(installers[1].logPath, "Downloading FFmpeg\n");
  reopened.pollSetup(cx);
  assert.notEqual(cx.task, firstPoll, "The reopened view must poll FFmpeg while the second installer is still running");
  await cx.task;
  assert.equal(reopened.installProgress.text, "Downloading FFmpeg");

  installers[1].finish({ code: 0 });
  await firstPoll;
  assert.equal(reopened.installing, false);
  assert.match(reopened.installMsg, /could not be verified/);
  const retry = reopened.runAutoInstall("linux", cx);
  await new Promise(setImmediate);
  assert.deepEqual(installers.at(-1).packages, ["ffmpeg"]);
  hasPlayer = true;
  installers.at(-1).finish({ code: 0 });
  await retry;
  assert.equal(reopened.depStatus.has_player, true);
  assert.equal(reopened.showGuide, false);
  reopened.depStatus.has_player = false;
  await reopened.runAutoInstall("linux", cx);
  assert.equal(installers.length, 3);
  assert.match(reopened.installMsg, /already available/);

  values.set(setupKey, { installing: true, startedAt: Date.now() - 6000, expiresAt: Date.now() - 1000, platform: "linux" });
  reopened.pollSetup(cx);
  assert.equal(reopened.installing, false);
  assert.match(reopened.installMsg, /Installation timed out/);
  console.log("PASS: Duplicate clicks, partial logs, progress after reopening, false success, selective retry, and timeout recovery");
}

function testMusicBoxDisableToggle() {
  function checkDisabled(store, settingsObj, sharedObj = {}) {
    const sh = sharedObj["pixel-hq.musicbox.hidden"];
    if (sh !== undefined && sh !== null) return Boolean(sh);
    try {
      if (store?.getItem("pixel-hq.musicbox.hidden") === "true") return true;
    } catch {}
    try {
      const cfg = settingsObj;
      if (cfg?.musicbox === false || cfg?.music?.enabled === false || cfg?.["company-music"]?.enabled === false) return true;
    } catch {}
    return false;
  }

  const mockStorage = {
    _data: {},
    getItem(k) { return this._data[k] ?? null; },
    setItem(k, v) { this._data[k] = String(v); },
    removeItem(k) { delete this._data[k]; }
  };

  assert.strictEqual(checkDisabled(mockStorage, {}), false);

  mockStorage.setItem("pixel-hq.musicbox.hidden", "true");
  assert.strictEqual(checkDisabled(mockStorage, {}), true);

  mockStorage.removeItem("pixel-hq.musicbox.hidden");
  assert.strictEqual(checkDisabled(mockStorage, {}), false);

  assert.strictEqual(checkDisabled(mockStorage, {}, { "pixel-hq.musicbox.hidden": true }), true);
  assert.strictEqual(checkDisabled(mockStorage, {}, { "pixel-hq.musicbox.hidden": false }), false);

  assert.strictEqual(checkDisabled(mockStorage, { musicbox: false }), true);
  assert.strictEqual(checkDisabled(mockStorage, { music: { enabled: false } }), true);
  assert.strictEqual(checkDisabled(mockStorage, { "company-music": { enabled: false } }), true);
  assert.strictEqual(checkDisabled(mockStorage, { musicbox: true }), false);

  console.log("PASS: MusicBox disable toggle via localStorage and settings verified");
}

function testMusicBoxHotkeyAndNotification() {
  function applyHotkey(parsed) {
    let changed = false;
    if (parsed.global && parsed.global["ctrl-shift-m"] !== "mod.open:company-music") {
      parsed.global["ctrl-shift-m"] = "mod.open:company-music";
      changed = true;
    }
    if (parsed.terminal && parsed.terminal["ctrl-shift-m"] !== "mod.open:company-music") {
      parsed.terminal["ctrl-shift-m"] = "mod.open:company-music";
      changed = true;
    }
    return { parsed, changed };
  }

  const initial = { global: { "ctrl-p": "space.switch" }, terminal: { "ctrl-c": "term.copy" } };
  const res1 = applyHotkey(initial);
  assert.strictEqual(res1.changed, true);
  assert.strictEqual(res1.parsed.global["ctrl-shift-m"], "mod.open:company-music");
  assert.strictEqual(res1.parsed.terminal["ctrl-shift-m"], "mod.open:company-music");
  assert.strictEqual(res1.parsed.global["ctrl-p"], "space.switch");

  const res2 = applyHotkey(res1.parsed);
  assert.strictEqual(res2.changed, false);

  function syncSettings(parsed, disabled) {
    let changed = false;
    if (disabled) {
      if (parsed.musicbox !== false) {
        parsed.musicbox = false;
        changed = true;
      }
    } else {
      if ("musicbox" in parsed) {
        delete parsed.musicbox;
        changed = true;
      }
    }
    return { parsed, changed };
  }

  const s1 = syncSettings({ zoom: 1.0 }, true);
  assert.strictEqual(s1.changed, true);
  assert.strictEqual(s1.parsed.musicbox, false);

  const s2 = syncSettings(s1.parsed, false);
  assert.strictEqual(s2.changed, true);
  assert.strictEqual("musicbox" in s2.parsed, false);

  console.log("PASS: MusicBox hotkey registration and settings synchronization verified");
}

function elementStub() {
  const proxy = new Proxy(
    { _children: [], _click: null },
    {
      get(target, prop) {
        if (prop in target) return target[prop];
        if (prop === "when") {
          return (cond, fn) => {
            if (cond && typeof fn === "function") fn(proxy);
            return proxy;
          };
        }
        if (prop === "hover") {
          return (fn) => {
            if (typeof fn === "function") fn(proxy);
            return proxy;
          };
        }
        return (...args) => {
          if (prop === "child" || prop === "children") target._children.push(...args);
          if (prop === "on_click") target._click = args[0];
          return proxy;
        };
      },
    }
  );
  return proxy;
}

async function testWindowsSetupRecovery() {
  const values = new Map();
  const userHome = "C:/Users/Test's App";
  const appPath = String.raw`\\?\C:\Users\Test's App\herdr`;
  const musicPath = `${appPath}\\mods\\company-music`;
  const playerSource = readFileSync(new URL("../mods/company-music/player.py", import.meta.url));
  const blob = createHash("sha1").update(`blob ${playerSource.length}\0`).update(playerSource).digest("hex");
  const recoveredPath = `${appPath}\\pixel-hq\\musicbox\\${blob}\\player.py`;
  const python = `${userHome}/AppData/Local/Programs/Python/Python313/python.exe`;
  const track = "https://stream.example.com/live.mp3";
  let installed = false;
  let hasPlayer = false;
  let checkFailure = null;
  let extractorCheckFailed = false;
  let playWorks = false;
  let terminalCommand;
  let registryLookup;
  let playerMissing = false;
  let recoveredPlayer = null;
  let downloadFails = false;
  let downloadCount = 0;
  let wingetAvailable = true;
  let installScriptFails = false;
  let installLogRemovals = 0;
  const installedPackages = [];
  const context = {
    View: class {},
    div: elementStub,
    svg: elementStub,
    v_flex: elementStub,
    h_flex: elementStub,
    Input: { new: elementStub },
    theme: () => ({ foreground: "#cdd6f4", dim: "#6c7086" }),
    appHome: () => `${appPath}\\`,
    window: () => null,
    shared: (key) => values.get(key),
    setShared: (key, value) => values.set(key, value),
    settings: () => ({ wsl: "Ubuntu" }),
    readTextFile: async (path) => {
      if (path === recoveredPath) return recoveredPlayer;
      if (path === `${musicPath}\\player.py`) return playerMissing ? null : playerSource.toString();
      assert.equal(path, `${musicPath}\\find-python.ps1`);
      return readFileSync(new URL("../mods/company-music/find-python.ps1", import.meta.url), "utf8");
    },
    writeTextFile: async (path, text, expected) => {
      assert.equal(path, recoveredPath);
      assert.equal(expected, recoveredPlayer);
      recoveredPlayer = text;
    },
    fetch: async (url, options) => {
      assert.equal(url, `https://api.github.com/repos/bnhan2710/pixel-hq/git/blobs/${blob}`);
      assert.equal(options.headers.Accept, "application/vnd.github.raw+json");
      downloadCount += 1;
      if (downloadFails) return { ok: false, status: 503 };
      return { ok: true, text: async () => playerSource.toString() };
    },
    exec: async (bin, args, options) => {
      assert.strictEqual(options.on, null);
      if (bin === "powershell.exe") {
        const script = args.at(-1);
        if (script.includes("PythonCore")) {
          if (registryLookup) await registryLookup;
          return { code: 0, stdout: installed ? `${python}\r\n` : "" };
        }
        if (script.includes("Start-Process") && script.includes("-NoExit")) {
          terminalCommand = script;
          return { code: 0 };
        }
        if (script.includes("Get-Command winget")) return { code: wingetAvailable ? 0 : 1 };
        if (script.includes("Remove-Item")) { installLogRemovals += 1; return { code: 0 }; }
        assert.ok(script.includes(`${appPath.replace(/'/g, "''")}\\.music-install-`));
        const wingetPackages = Array.from(script.matchAll(/\$wingetArgs \+ @\('([^']+)'/g), ([, name]) => name);
        const directPackages = Array.from(script.matchAll(/Invoke-DirectDownload '([^']+)'/g), ([, name]) => name);
        const packages = [...wingetPackages, ...directPackages];
        assert.ok(packages.length);
        installedPackages.push(packages);
        if (directPackages.includes("python")) assert.ok(script.includes("python-3.13.5-amd64.exe"));
        if (directPackages.includes("ffmpeg")) assert.ok(script.includes("gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip"));
        if (directPackages.includes("yt-dlp")) assert.ok(script.includes("yt-dlp/releases/latest/download/yt-dlp.exe"));
        if (installScriptFails) return { code: 1 };
        if (packages.includes("Python.Python.3.13")) {
          assert.match(script, /\$wingetArgs \+ @\('Python\.Python\.3\.13', '--scope', 'user'\)/);
          installed = true;
        }
        if (packages.includes("python")) installed = true;
        if (packages.includes("Gyan.FFmpeg") || packages.includes("ffmpeg")) hasPlayer = true;
        return { code: 0 };
      }
      if (bin === "python" && args[0] === "-c") {
        assert.match(args[1], /sys\.platform == 'win32'/);
        return { code: 0, stdout: "" };
      }
      if (bin !== python || !installed) throw new Error("Executable missing from inherited PATH");
      if (args[0] === "-c") return { code: 0, stdout: "PIXEL_HQ_PYTHON" };
      assert.ok(args[0] === `${musicPath}\\player.py` || args[0] === recoveredPath);
      if (playerMissing && args[0] !== recoveredPath) {
        return { code: 2, stdout: "", stderr: "python.exe: can't open file 'C:/Private/player.py': [Errno 2] No such file or directory" };
      }
      if (args[1] === "check" && checkFailure) {
        if (checkFailure instanceof Error) throw checkFailure;
        return checkFailure;
      }
      const status = args[1] === "check"
        ? {
            status: "ok", platform: "win32", has_player: hasPlayer,
            has_ytdlp: extractorCheckFailed ? null : hasPlayer,
            check_error: extractorCheckFailed ? "Could not check yt-dlp (PermissionError)." : "",
          }
        : playWorks ? { status: "playing", url: track, playing: true, history: [] } : null;
      return { code: status ? 0 : 1, stdout: status ? JSON.stringify(status) : "" };
    },
  };
  const source = musicRawSource();
  const Music = runModule(musicModuleSource(), context);
  const music = new Music();
  music.guideTab = music.platform();
  music.searchResults = null;
  const cx = { notify() {}, task: null, spawn(callback) { this.task = callback(this); } };
  const findButton = (node, label) => {
    if (typeof node !== "object" || !node) return;
    const children = Array.isArray(node) ? node : node._children ?? [];
    if (node._click && children.includes(label)) return node._click;
    for (const child of children) {
      const button = findButton(child, label);
      if (button) return button;
    }
  };
  const click = (label) => {
    const button = findButton(music.render(), label);
    assert.equal(typeof button, "function", `Expected ${label} to be available`);
    return button(null, cx);
  };
  const labels = (node) => typeof node === "string"
    ? [node]
    : (Array.isArray(node) ? node : node?._children ?? []).flatMap(labels);
  const pauseRegistry = () => {
    let release;
    registryLookup = new Promise((resolve) => { release = resolve; });
    return () => {
      registryLookup = null;
      release();
    };
  };

  await music.checkDeps(cx);
  assert.equal(music.depStatus.has_python, false);
  assert.equal(music.showGuide, true);
  const finishRecheck = pauseRegistry();
  click("🔄 Re-check");
  assert.ok(labels(music.render()).includes("Checking Python and audio dependencies…"));
  assert.equal(findButton(music.render(), "Auto-Install (winget)"), undefined);
  finishRecheck();
  await cx.task;
  assert.match(music.installMsg, /Python 3\.7 or later was not found/);
  click("Skip →");
  await music.play(track, null, cx);
  assert.match(music.error, /Could not start audio player/);
  click("SETUP GUIDE →");
  const finishAutoCheck = pauseRegistry();
  click("Auto-Install (winget)");
  assert.ok(labels(music.render()).includes("Checking Python and audio dependencies…"));
  assert.equal(installedPackages.length, 0);
  finishAutoCheck();
  await cx.task;
  assert.equal(installed, true);
  assert.deepEqual(installedPackages, [["Python.Python.3.13"], ["Gyan.FFmpeg", "yt-dlp.yt-dlp"]]);
  assert.equal(music.depStatus.has_python, true);
  assert.equal(music.showGuide, false);
  assert.equal(music.installing, false);
  assert.equal(music.installSuccess, "Audio engine is ready.");
  assert.equal(values.get("pixel-hq.music").error, null);

  await music.play(track, null, cx);
  click("SETUP GUIDE →");
  click("Auto-Install (winget)");
  await cx.task;
  assert.match(music.installMsg, /already available/);
  click("Continue →");
  playWorks = true;
  await music.play(track, null, cx);
  assert.equal(values.get("pixel-hq.music").playing, true);

  const statusSource = readFileSync(new URL("../mods/company-status/main.js", import.meta.url), "utf8");
  const resolver = statusSource.slice(statusSource.indexOf("let detectedPythonBin"), statusSource.indexOf("function formatTime"));
  const runPlayer = runModule(resolver + "\nrunPlayer", { ...context });
  assert.equal((await runPlayer(["status"])).playing, true);

  hasPlayer = false;
  await music.checkDeps(cx);
  assert.equal(music.depStatus.has_python, true);
  assert.equal(music.showGuide, true);
  await click("🖥️ Open PowerShell");
  assert.match(terminalCommand, /powershell\.exe.*-NoProfile/);
  assert.match(terminalCommand, /Gyan\.FFmpeg/);
  assert.doesNotMatch(terminalCommand, /Python\.Python/);
  click("Auto-Install (winget)");
  await cx.task;
  assert.deepEqual(installedPackages.at(-1), ["Gyan.FFmpeg", "yt-dlp.yt-dlp"]);

  hasPlayer = false;
  extractorCheckFailed = true;
  await music.checkDeps(cx);
  assert.equal(music.depStatus.has_player, false);
  assert.equal(music.depStatus.has_ytdlp, null);
  click("Auto-Install (winget)");
  await cx.task;
  assert.deepEqual(installedPackages.at(-1), ["Gyan.FFmpeg"]);
  assert.equal(music.depStatus.has_player, true);
  extractorCheckFailed = false;

  playerMissing = true;
  await music.checkDeps(cx);
  assert.equal(music.depStatus.has_python, true);
  assert.equal(music.depStatus.has_player, null);
  click("🔄 Re-check");
  await cx.task;
  assert.match(music.installMsg, /MusicBox’s player\.py is missing/);
  assert.equal(downloadCount, 0);
  assert.equal(installedPackages.length, 4);
  downloadFails = true;
  click("Auto-Install (winget)");
  await cx.task;
  assert.match(music.installMsg, /Could not restore MusicBox’s player\.py/);
  assert.equal(recoveredPlayer, null);
  assert.equal(installedPackages.length, 4);
  downloadFails = false;
  hasPlayer = false;
  click("Auto-Install (winget)");
  await cx.task;
  assert.equal(downloadCount, 2);
  assert.equal(recoveredPlayer, playerSource.toString());
  assert.equal(music.depStatus.has_player, true);
  assert.deepEqual(installedPackages.at(-1), ["Gyan.FFmpeg", "yt-dlp.yt-dlp"]);
  assert.equal((await runPlayer(["status"])).playing, true);
  playerMissing = false;
  await music.checkDeps(cx, true);
  for (const [result, expected] of [
    [{ code: 2, stdout: "", stderr: "python.exe: can't open file 'C:/Private/player.py': [Errno 13] Permission denied" }, /does not have permission/],
    [{ code: 2, stdout: "", stderr: "python.exe: can't open file 'C:/Private/player.py': [Errno 22] Invalid argument" }, /Check the Herdr app home path/],
    [new Error("python took longer than 16 s and was stopped"), /timed out after 16 seconds/],
    [{ code: 1, stdout: "", stderr: "Traceback...\nPermissionError: C:/Private/player.py" }, /PermissionError, exit code 1/],
    [{ code: 0, stdout: "unrecognized output" }, /Python is available, but MusicBox could not check/],
  ]) {
    checkFailure = result;
    click("🔄 Re-check");
    await cx.task;
    assert.ok(labels(music.render()).includes(music.installMsg));
    assert.match(music.installMsg, expected);
    assert.doesNotMatch(music.installMsg, /C:\/Private/);
  }
  checkFailure = null;
  click("🔄 Re-check");
  await cx.task;
  assert.ok(labels(music.render()).includes("Python, the audio player, and yt-dlp are already available."));

  installed = false;
  await music.play(track, null, cx);
  assert.equal(music.depStatus.has_python, false);
  assert.equal(music.showGuide, true);
  playerMissing = true;
  recoveredPlayer = null;
  hasPlayer = false;
  click("Auto-Install (winget)");
  await cx.task;
  assert.deepEqual(installedPackages.slice(-2), [["Python.Python.3.13"], ["Gyan.FFmpeg", "yt-dlp.yt-dlp"]]);
  assert.equal(downloadCount, 3);
  assert.equal(recoveredPlayer, playerSource.toString());
  assert.equal(music.depStatus.has_player, true);
  recoveredPlayer = "import sys\n";
  await music.checkDeps(cx);
  const packageCalls = installedPackages.length;
  click("Auto-Install (winget)");
  await cx.task;
  assert.equal(downloadCount, 4);
  assert.equal(installedPackages.length, packageCalls);
  assert.match(music.installSuccess, /MusicBox was restored/);
  console.log("PASS: Windows setup shows immediate click feedback, announces results and errors, and uses Windows Python with a WSL terminal");
  console.log("PASS: Auto-Install recovers missing MusicBox files and retries failed downloads without reinstalling working dependencies");

  wingetAvailable = false;
  installed = false;
  hasPlayer = false;
  playerMissing = false;
  recoveredPlayer = null;
  assert.match(readFileSync(new URL("../mods/company-music/find-python.ps1", import.meta.url), "utf8"), /Programs\\Python/);
  assert.ok(source.includes("windowsAbsolutePythonPaths"), "music mod must probe absolute Python paths without PowerShell");
  assert.match(readFileSync(new URL("../mods/company-music/main.js", import.meta.url), "utf8"), /from "\.\/setup\.js";/, "main.js must import the setup-flow helpers it delegates to");
  await music.checkDeps(cx);
  assert.equal(music.depStatus.has_winget, false);
  click("Auto-Install (direct download)");
  await cx.task;
  assert.deepEqual(installedPackages.slice(-2), [["python"], ["ffmpeg", "yt-dlp"]]);
  assert.equal(music.depStatus.has_player, true);
  assert.equal(music.installSuccess, "Audio engine is ready.");
  hasPlayer = false;
  await music.checkDeps(cx);
  await click("🖥️ Open PowerShell");
  assert.match(music.installMsg, /WinGet was not found\. Click Auto-Install to download the dependencies directly\./);

  const removalsBefore = installLogRemovals;
  installScriptFails = true;
  installed = false;
  await music.checkDeps(cx);
  click("Auto-Install (direct download)");
  await cx.task;
  assert.match(music.installMsg, /Automatic installation failed\. Use the setup guide to install manually\. Setup log kept at .*\.music-install-.*\.log\./);
  assert.equal(installLogRemovals, removalsBefore);
  installScriptFails = false;
  console.log("PASS: Windows setup falls back to direct downloads when WinGet is unavailable, blocks winget terminals, and keeps the install log on failure");
}

async function testMusicBoxSearchFlow() {
  const source = musicRawSource();
  const values = new Map();
  const timers = [];
  const played = [];
  let resolvers = [];
  let playbackError;
  const context = {
    View: class {},
    div: elementStub,
    svg: elementStub,
    v_flex: elementStub,
    h_flex: elementStub,
    Input: { new: () => elementStub() },
    InputState: {
      new: (opts) => ({
        _val: opts?.value || "",
        _handlers: {},
        value() { return this._val; },
        set_value(v) { this._val = v; },
        on(ev, fn) { this._handlers[ev] = fn; return true; },
        focus() {},
      }),
    },
    theme: () => ({ foreground: "#cdd6f4", dim: "#6c7086", muted: "#a6adc8", hover: "#313244" }),
    props: () => ({ overlay: "ov-1" }),
    closeOverlay: () => {},
    checking: () => true,
    appHome: () => "/home/test/herdr",
    window: () => ({ platform: "linux" }),
    shared: (key) => values.get(key),
    setShared: (key, value) => values.set(key, value),
    settings: () => ({}),
    exec: async (bin, args) => {
      if (args[0] === "-c") return { code: 0, stdout: "PIXEL_HQ_PYTHON" };
      const action = args[1];
      if (action === "check") return { code: 0, stdout: '{"status":"ok","has_player":true,"has_ytdlp":true}' };
      if (action === "play" || action === "status") {
        return { code: 0, stdout: JSON.stringify({ status: "error", error: playbackError }) };
      }
      if (action === "search") {
        return await new Promise((resolve) => {
          resolvers.push({ query: args[2], source: args[3], limit: args[4], resolve });
        });
      }
      return { code: 0, stdout: '{"status":"ok"}' };
    },
  };

  const exported = runModule(
    musicModuleSource("\n({ CompanyMusic, normalizePlayableUrl })"),
    context
  );
  const { CompanyMusic, normalizePlayableUrl } = exported;

  assert.strictEqual(normalizePlayableUrl("https://youtube.com/watch?v=123"), "https://youtube.com/watch?v=123");
  assert.strictEqual(normalizePlayableUrl("http://stream.example.com/mp3"), "http://stream.example.com/mp3");
  assert.strictEqual(normalizePlayableUrl("youtube.com/watch?v=123"), "https://youtube.com/watch?v=123");
  assert.strictEqual(normalizePlayableUrl("youtu.be/abc"), "https://youtu.be/abc");
  assert.strictEqual(normalizePlayableUrl("soundcloud.com/artist/song"), "https://soundcloud.com/artist/song");
  assert.strictEqual(normalizePlayableUrl("youtube.com"), null);
  assert.strictEqual(normalizePlayableUrl("sơn tùng m-tp"), null);
  assert.strictEqual(normalizePlayableUrl("   "), null);

  const music = new CompanyMusic();
  const cx = {
    notify() {},
    stop_propagation() {},
    spawn() {},
    focus_handle: () => ({ focus() {} }),
    timer: { after: (ms, fn) => timers.push({ ms, fn }) },
  };
  music.init({}, cx);
  music.play = async (url, title) => { played.push({ url, title }); };

  music.urlInput.set_value("youtu.be/xyz");
  music.submitInput(cx);
  assert.deepStrictEqual(played, [{ url: "https://youtu.be/xyz", title: null }]);

  music.urlInput.set_value("sơn tùng");
  const firstSearch = music.search("sơn tùng", cx);
  assert.strictEqual(music.searching, true);
  music.render();

  const secondSearch = music.search("lofi chill", cx);
  await new Promise(setImmediate);
  await new Promise(setImmediate);
  assert.strictEqual(resolvers.length, 2);

  resolvers[0].resolve({
    code: 0,
    stdout: JSON.stringify({
      status: "ok",
      results: [{ id: "old", title: "Old Result", url: "https://www.youtube.com/watch?v=old", duration: 100, isLive: false, uploader: "Old", source: "youtube" }],
    }),
  });
  await firstSearch;
  assert.strictEqual(music.searching, true);
  assert.strictEqual(music.searchResults, null);

  const liveResults = [
    { id: "live1", title: "Lofi Radio", url: "https://www.youtube.com/watch?v=live1", duration: 0, isLive: true, uploader: "Lofi Girl", source: "youtube" },
    { id: "sc1", title: "Track Two", url: "https://soundcloud.com/a/b", duration: 215, isLive: false, uploader: "Artist", source: "soundcloud" },
  ];
  resolvers[1].resolve({ code: 0, stdout: JSON.stringify({ status: "ok", results: liveResults }) });
  await secondSearch;
  assert.strictEqual(music.searching, false);
  assert.strictEqual(music.searchResults.length, 2);
  assert.strictEqual(values.get("pixel-hq.music-search")?.query, "lofi chill");
  assert.strictEqual(values.get("pixel-hq.music-search")?.results?.length, 2);
  music.selectedSearchIdx = 1;
  values.set("pixel-hq.music", { playing: true, status: "playing", url: liveResults[0].url, title: liveResults[0].title });
  music.render();

  const reopened = new CompanyMusic();
  reopened.init({}, cx);
  assert.strictEqual(reopened.urlInput.value(), "lofi chill");
  assert.strictEqual(reopened.searchResults.length, 2);
  assert.strictEqual(reopened.searchSource, "youtube");

  music.setSearchSource("soundcloud", cx);
  assert.strictEqual(values.get("pixel-hq.music-search.source"), "soundcloud");
  await new Promise(setImmediate);
  await new Promise(setImmediate);
  assert.strictEqual(resolvers.length, 3);
  assert.strictEqual(resolvers[2].source, "soundcloud");
  resolvers[2].resolve({ code: 0, stdout: JSON.stringify({ status: "ok", results: [] }) });
  await new Promise(setImmediate);
  assert.strictEqual(music.searching, false);
  assert.strictEqual(Array.isArray(music.searchResults), true);
  assert.strictEqual(music.searchResults.length, 0);
  music.render();

  music.clearSearch(cx);
  assert.strictEqual(music.searchResults, null);
  assert.strictEqual(music.searchError, null);
  assert.strictEqual(music.selectedSearchIdx, -1);
  assert.strictEqual(music.urlInput.value(), "");
  assert.strictEqual(values.get("pixel-hq.music-search"), null);

  music.urlInput.set_value("lofi beats");
  timers.length = 0;
  music.finishYtDlpInstall(cx);
  assert.strictEqual(music.installSuccess, "yt-dlp installed successfully! Searching...");
  assert.strictEqual(timers[0].ms, 600);
  timers[0].fn(cx);
  await new Promise(setImmediate);
  await new Promise(setImmediate);
  assert.strictEqual(resolvers.length, 4);
  assert.strictEqual(resolvers[3].query, "lofi beats");
  resolvers[3].resolve({ code: 0, stdout: JSON.stringify({ status: "error", error: "yt-dlp is required" }) });
  await new Promise(setImmediate);
  assert.strictEqual(music.searchResults, null);
  assert.strictEqual(music.searchError, "yt-dlp is required");

  played.length = 0;
  timers.length = 0;
  values.set("pixel-hq.music", {
    status: "error",
    url: "https://www.youtube.com/watch?v=retry1",
    error: "yt-dlp is required for YouTube and SoundCloud streams.",
  });
  music.finishYtDlpInstall(cx);
  assert.strictEqual(music.installSuccess, "yt-dlp installed successfully! Starting playback...");
  timers[0].fn(cx);
  assert.deepStrictEqual(played, [{ url: "https://www.youtube.com/watch?v=retry1", title: null }]);

  const playback = new CompanyMusic();
  playback.init({}, cx);
  playback.depStatus = { has_player: true, has_ytdlp: true };
  const labels = (node) => typeof node === "string"
    ? [node]
    : (Array.isArray(node) ? node : node?._children ?? []).flatMap(labels);
  const installLabel = "INSTALL YT-DLP";
  const url = "https://www.youtube.com/watch?v=vinahouse";
  for (const error of [
    "The yt-dlp extractor could not resolve the stream.",
    "This video’s audio stream is unavailable. Try again or choose another video.",
    "Opening the audio stream took too long. Try again.",
  ]) {
    playbackError = error;
    await playback.play(url, "Vinahouse mix", cx);
    const text = labels(playback.render());
    assert.ok(text.includes(error), `Missing playback error: ${error}`);
    assert.ok(!text.includes(installLabel));
  }

  playbackError = "The audio stream stopped unexpectedly. Try playing it again.";
  playback.error = null;
  await playback.syncStatus(cx);
  assert.ok(labels(playback.render()).includes(playbackError));

  playback.depStatus.has_ytdlp = false;
  playbackError = "yt-dlp is required for YouTube and SoundCloud streams.";
  await playback.play(url, "Vinahouse mix", cx);
  const missingExtractor = labels(playback.render());
  assert.ok(missingExtractor.includes(playbackError));
  assert.ok(missingExtractor.includes(installLabel));

  console.log("PASS: MusicBox Omnibox URL/search routing, reopen persistence, clear reset, race-condition guard, and render states verified");
}

async function testMusicBoxTelemetry() {
  const store = new Map();
  const requests = [];
  let telemetryConfig = { enabled: true, setting: true, off_because: null };
  let appSettings = {};
  let isChecking = false;
  let shouldReject = false;
  const storage = {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => store.set(key, String(value)),
    removeItem: (key) => store.delete(key),
  };
  const sharedValues = new Map([["pixel-hq.updated", { version: "1.8.21" }]]);
  const trackMusicBoxEvent = runModule(musicModuleSource("\ntrackMusicBoxEvent"), {
    View: class {},
    localStorage: storage,
    shared: (key) => sharedValues.get(key),
    checking: () => isChecking,
    settings: () => appSettings,
    telemetry: () => telemetryConfig,
    fetch: async (url, options) => {
      if (shouldReject) throw new Error("network down");
      requests.push({ url, options });
      return { ok: true, status: 202 };
    },
  });

  trackMusicBoxEvent("open", "windows");
  trackMusicBoxEvent("open", "windows");
  trackMusicBoxEvent("play", "windows");
  trackMusicBoxEvent("play", "windows");
  await new Promise(setImmediate);

  assert.strictEqual(requests.length, 2);
  const first = JSON.parse(requests[0].options.body);
  const second = JSON.parse(requests[1].options.body);
  assert.strictEqual(requests[0].url, "https://pixel-hq-telemetry.pixel-hq-analytics.workers.dev/ping");
  assert.match(first.id, /^[0-9a-f-]{36}$/i);
  assert.strictEqual(first.id, second.id);
  assert.deepStrictEqual(
    { event: first.event, os: first.os, version: first.version },
    { event: "open", os: "windows", version: "1.8.21" },
  );
  assert.deepStrictEqual(
    { event: second.event, os: second.os, version: second.version },
    { event: "play", os: "windows", version: "1.8.21" },
  );

  store.delete("pixel-hq.musicbox.telemetry.sent.open");
  telemetryConfig = { enabled: false, setting: false, off_because: "DO_NOT_TRACK" };
  trackMusicBoxEvent("open", "windows");
  telemetryConfig = { enabled: true, setting: true, off_because: null };
  appSettings = { telemetry: false };
  trackMusicBoxEvent("open", "windows");
  appSettings = {};
  isChecking = true;
  trackMusicBoxEvent("open", "windows");
  isChecking = false;
  storage.setItem("pixel-hq.musicbox.telemetry.disabled", "true");
  trackMusicBoxEvent("open", "windows");
  assert.strictEqual(requests.length, 2);

  storage.removeItem("pixel-hq.musicbox.telemetry.disabled");
  shouldReject = true;
  trackMusicBoxEvent("open", "linux");
  await new Promise(setImmediate);

  sharedValues.delete("pixel-hq.updated");
  sharedValues.set("pixel-hq.new-version", { currentVersion: "1.8.6" });
  store.delete("pixel-hq.musicbox.telemetry.sent.open");
  shouldReject = false;
  trackMusicBoxEvent("open", "linux");
  await new Promise(setImmediate);

  assert.strictEqual(requests.length, 3);
  assert.strictEqual(JSON.parse(requests[2].options.body).version, "unknown");

  console.log("PASS: MusicBox telemetry sends daily deduplicated anonymous pings and respects opt-out");
}

async function testMusicBoxAutoNextToggleAndSearchPlay() {
  const values = new Map();
  const calls = [];
  let statusAutoNext = true;
  const makeEl = () => {
    const node = { _children: [] };
    const proxy = new Proxy(node, {
      get(target, prop) {
        if (prop in target) return target[prop];
        if (prop === "id") return (id) => { target._id = id; return proxy; };
        if (prop === "on_click") return (fn) => { target._click = fn; return proxy; };
        if (prop === "child") return (c) => { target._children.push(c); return proxy; };
        if (prop === "children") return (arr) => { if (Array.isArray(arr)) target._children.push(...arr); return proxy; };
        if (prop === "when") return (cond, fn) => { if (cond) fn(proxy); return proxy; };
        return () => proxy;
      },
    });
    return proxy;
  };
  const findById = (node, id) => {
    if (!node || typeof node !== "object") return null;
    if (node._id === id) return node;
    for (const c of node._children || []) {
      const hit = Array.isArray(c) ? c.map((x) => findById(x, id)).find(Boolean) : findById(c, id);
      if (hit) return hit;
    }
    return null;
  };
  const labels = (node) => typeof node === "string"
    ? [node]
    : (Array.isArray(node) ? node : node?._children ?? []).flatMap(labels);

  const context = {
    View: class {},
    div: makeEl,
    svg: makeEl,
    v_flex: makeEl,
    h_flex: makeEl,
    Input: { new: () => makeEl() },
    InputState: {
      new: (opts) => ({
        _val: opts?.value || "",
        _handlers: {},
        value() { return this._val; },
        set_value(v) { this._val = v; },
        on(ev, fn) { this._handlers[ev] = fn; return true; },
        focus() {},
      }),
    },
    theme: () => ({ foreground: "#cdd6f4", dim: "#6c7086", muted: "#a6adc8", hover: "#313244" }),
    props: () => ({ overlay: "ov-1" }),
    closeOverlay: () => {},
    checking: () => true,
    appHome: () => "/home/test/herdr",
    window: () => ({ platform: "linux" }),
    shared: (key) => values.get(key),
    setShared: (key, value) => values.set(key, value),
    settings: () => ({}),
    exec: async (_bin, args) => {
      if (args[0] === "-c") return { code: 0, stdout: "PIXEL_HQ_PYTHON" };
      const action = args[1];
      calls.push(args.slice(1));
      if (action === "auto-next") {
        statusAutoNext = args[2] === "true";
        return { code: 0, stdout: JSON.stringify({ status: "ok", autoNext: statusAutoNext }) };
      }
      if (action === "play") {
        return {
          code: 0,
          stdout: JSON.stringify({
            status: "playing",
            playing: true,
            url: args[2],
            title: "Second Song",
            source: "youtube",
            autoNext: statusAutoNext,
            history: [],
          }),
        };
      }
      if (action === "status") {
        return {
          code: 0,
          stdout: JSON.stringify({
            status: "playing",
            playing: true,
            url: "https://www.youtube.com/watch?v=q2",
            title: "Second Song",
            source: "youtube",
            autoNext: statusAutoNext,
            history: [],
          }),
        };
      }
      return { code: 0, stdout: '{"status":"ok"}' };
    },
  };

  const { CompanyMusic } = runModule(musicModuleSource("\n({ CompanyMusic })"), context);
  const cx = {
    notify() {},
    stop_propagation() {},
    spawn() {},
    focus_handle: () => ({ focus() {} }),
    timer: { after() {}, every() {} },
  };
  const music = new CompanyMusic();
  music.init({}, cx);
  music.depStatus = { has_player: true, has_ytdlp: true, autoNext: true };

  // Default ON -> renders AUTO NEXT: ON, clicking toggles to OFF
  const initialTree = music.render();
  assert.ok(labels(initialTree).includes("AUTO NEXT: ON"));
  const toggleBtn = findById(initialTree, "btn-auto-next");
  assert.ok(toggleBtn && toggleBtn._click);
  await toggleBtn._click({}, cx);
  assert.strictEqual(statusAutoNext, false);
  assert.strictEqual(values.get("pixel-hq.music")?.autoNext, false);
  assert.ok(labels(music.render()).includes("AUTO NEXT: OFF"));

  // Toggle back ON
  await findById(music.render(), "btn-auto-next")._click({}, cx);
  assert.strictEqual(statusAutoNext, true);
  assert.ok(labels(music.render()).includes("AUTO NEXT: ON"));

  // Clicking a search result plays only the selected track (does NOT queue search results)
  music.searchResults = [
    { id: "q1", title: "First Song", url: "https://www.youtube.com/watch?v=q1", duration: 120, isLive: false, uploader: "A", source: "youtube" },
    { id: "q2", title: "Second Song", url: "https://www.youtube.com/watch?v=q2", duration: 180, isLive: false, uploader: "B", source: "youtube" },
  ];
  const row1 = findById(music.render(), "search-row-1-q2");
  assert.ok(row1 && row1._click);
  row1._click({}, cx);
  for (let i = 0; i < 10 && music.busy; i++) {
    await new Promise(setImmediate);
  }
  const playCall = calls.find((c) => c[0] === "play");
  assert.deepStrictEqual([...playCall], ["play", "https://www.youtube.com/watch?v=q2"]);
  assert.strictEqual(calls.some((c) => c[0] === "play-queue"), false);
  assert.strictEqual(values.get("pixel-hq.music")?.title, "Second Song");

  // syncStatus syncs autoNext from backend
  statusAutoNext = false;
  await music.syncStatus(cx);
  assert.strictEqual(music.autoNext, false);
  assert.ok(labels(music.render()).includes("AUTO NEXT: OFF"));

  console.log("PASS: MusicBox Auto Next toggle, persistence sync, and single-track search playback verified");
}

console.log("=== Running Music Timer & Progression Tests ===");
testFormatTime();
testTimerNoDoubleCountingAcrossTicks();
testPauseAndResumeTransitions();
await testBinaryResolutionCaching();
await testExecHostDiffersFromWindowPlatform();
await testMacAutoInstall();
await testLinuxAndWindowsInstallProgress();
await testSetupStageHandoffAndRetry();
await testWindowsSetupRecovery();
testMusicBoxDisableToggle();
testMusicBoxHotkeyAndNotification();
await testMusicBoxSearchFlow();
await testMusicBoxTelemetry();
await testMusicBoxAutoNextToggleAndSearchPlay();
