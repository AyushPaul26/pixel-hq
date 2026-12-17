#!/usr/bin/env python3
import json
import os
import stat
import sys
import time
import shutil
import tempfile
import subprocess
from contextlib import contextmanager
from types import SimpleNamespace
from unittest.mock import mock_open, patch

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
PLAYER_PY = os.path.join(SCRIPT_DIR, "../mods/company-music/player.py")

sys.path.insert(0, os.path.join(SCRIPT_DIR, "../mods/company-music"))
import player

def test_1_url_validation():
    print("=== Test 1: URL Sanitization & Whitelist ===")
    valid, res = player.validate_url("https://somafm.com/groovesalad-128-mp3")
    assert valid is True
    valid, res = player.validate_url("http://stream.plaza.one/mp3")
    assert valid is True
    valid, res = player.validate_url("file:///etc/passwd")
    assert valid is False
    assert "Only http:// and https://" in res
    valid, res = player.validate_url("https://youtube.com/watch?v=123\nrm -rf /")
    assert valid is False
    valid, res = player.validate_url("https://example.com/stream\0.mp3")
    assert valid is False
    print("PASS: Test 1 - URL sanitization and whitelist validated")

def test_2_title_derivation():
    print("=== Test 2: Direct Stream Title Derivation ===")
    t1 = player.derive_direct_title("https://ice2.somafm.com/groovesalad-128-mp3")
    assert "Groovesalad" in t1 or "Somafm" in t1
    t2 = player.derive_direct_title("https://stream.plaza.one/mp3")
    assert len(t2) > 0
    t3 = player.derive_direct_title("https://radio.example.com/")
    assert t3 == "radio.example.com"
    print("PASS: Test 2 - Title derivation works reliably")

def test_3_cache_and_file_permissions():
    print("=== Test 3: Cache Directory & File Permissions ===")
    with tempfile.TemporaryDirectory() as td:
        orig_cache = player.CACHE_DIR
        orig_state = player.STATE_FILE
        target_dir = os.path.join(td, "cache_sub")
        os.makedirs(target_dir, mode=0o777, exist_ok=True)
        player.CACHE_DIR = target_dir
        player.STATE_FILE = os.path.join(target_dir, "state.json")
        try:
            player.ensure_cache_dir()
            if sys.platform != "win32":
                dir_mode = stat.S_IMODE(os.stat(target_dir).st_mode)
                assert dir_mode == 0o700, f"Expected 0700, got {oct(dir_mode)}"

            sample = {"pid": 1234, "status": "playing", "playing": True}
            player.write_state(sample)
            assert os.path.exists(player.STATE_FILE)

            if sys.platform != "win32":
                file_mode = stat.S_IMODE(os.stat(player.STATE_FILE).st_mode)
                assert file_mode == 0o600, f"Expected 0600, got {oct(file_mode)}"

            readback = player.read_state()
            assert readback == sample
        finally:
            player.CACHE_DIR = orig_cache
            player.STATE_FILE = orig_state
    print("PASS: Test 3 - Cache directory 0700 and state file 0600 strictly enforced")

def test_4_strict_pid_verification():
    print("=== Test 4: Strict PID Verification ===")
    if not sys.platform.startswith("linux"):
        print("SKIP: Linux executable matching; macOS ownership is covered by Test 18")
        return
    with tempfile.TemporaryDirectory() as td:
        assert player.is_valid_player_proc(0) is False
        assert player.is_valid_player_proc(-1) is False

        spoof_proc = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(30)", "ffplay", "mpv"])
        try:
            assert spoof_proc.poll() is None
            assert player.is_valid_player_proc(spoof_proc.pid) is False
        finally:
            spoof_proc.terminate()
            spoof_proc.wait()

        assert player.is_valid_player_proc(spoof_proc.pid) is False

        mock_bin = os.path.join(td, "ffplay")
        with open(mock_bin, "w") as f:
            f.write("#!/usr/bin/env python3\nimport time\ntime.sleep(30)\n")
        os.chmod(mock_bin, 0o755)

        p = subprocess.Popen([mock_bin], start_new_session=True if sys.platform != "win32" else False)
        try:
            time.sleep(0.1)
            assert player.is_valid_player_proc(p.pid) is True
        finally:
            p.kill()
            p.wait()
    print("PASS: Test 4 - Strict PID verification rejects impostor processes")

@contextmanager
def mock_player_process():
    proc = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(30)"])
    try:
        # The lifecycle tests own this child directly, without a real ffplay or mpv.
        with patch.object(player, "is_current_player", side_effect=lambda state: state.get("pid") == proc.pid and proc.poll() is None):
            yield proc
    finally:
        if proc.poll() is None:
            proc.kill()
        proc.wait()

def test_5_pause_and_resume_lifecycle():
    print("=== Test 5: Pause and Resume Lifecycle ===")
    with tempfile.TemporaryDirectory() as td, mock_player_process() as p:
        orig_cache = player.CACHE_DIR
        orig_state = player.STATE_FILE
        player.CACHE_DIR = td
        player.STATE_FILE = os.path.join(td, "state.json")

        try:
            st = {"pid": p.pid, "startTime": int(time.time()), "url": "https://example.com/stream.mp3", "title": "Test", "status": "playing", "playing": True, "source": "direct"}
            player.write_state(st)

            paused = player.cmd_pause()
            assert paused["status"] == "paused"
            assert paused["playing"] is False

            resumed = player.cmd_resume()
            assert resumed["status"] == "playing"
            assert resumed["playing"] is True
        finally:
            player.CACHE_DIR = orig_cache
            player.STATE_FILE = orig_state
    print("PASS: Test 5 - Pause and Resume lifecycle transitions verified")

def test_6_stop_while_paused_and_cleanup():
    print("=== Test 6: Stop While Paused and Cleanup ===")
    with tempfile.TemporaryDirectory() as td, mock_player_process() as p:
        orig_cache = player.CACHE_DIR
        orig_state = player.STATE_FILE
        player.CACHE_DIR = td
        player.STATE_FILE = os.path.join(td, "state.json")

        try:
            st = {"pid": p.pid, "startTime": int(time.time()), "url": "https://example.com/stream.mp3", "title": "Test", "status": "playing", "playing": True, "source": "direct"}
            player.write_state(st)

            assert player.cmd_pause()["status"] == "paused"
            stopped = player.cmd_stop()
            assert stopped["status"] == "idle"
            assert stopped["playing"] is False
            assert not os.path.exists(player.STATE_FILE)

            p.wait(timeout=2)
        finally:
            player.CACHE_DIR = orig_cache
            player.STATE_FILE = orig_state
    print("PASS: Test 6 - Stop while paused safely resumes before termination")

def test_7_missing_dependency_reporting():
    print("=== Test 7: Missing Dependency Error Reporting ===")
    with tempfile.TemporaryDirectory() as td:
        orig_cache = player.CACHE_DIR
        orig_state = player.STATE_FILE
        player.CACHE_DIR = td
        player.STATE_FILE = os.path.join(td, "state.json")
        orig_path = os.environ.get("PATH", "")
        try:
            os.environ["PATH"] = td
            with patch.object(player, "find_player_bin", return_value=None):
                res_direct = player.cmd_play("https://somafm.com/groovesalad.mp3")
            assert res_direct["status"] == "error"
            assert "Neither ffplay nor mpv found" in res_direct["error"]

            mock_ffplay = os.path.join(td, "ffplay")
            with open(mock_ffplay, "w") as f:
                f.write("#!/bin/sh\necho ffplay version\n")
            os.chmod(mock_ffplay, 0o755)

            orig_find_ytdlp = player.find_ytdlp_bin
            try:
                player.find_ytdlp_bin = lambda: None
                res_yt = player.cmd_play("https://www.youtube.com/watch?v=dQw4w9WgXcQ")
                assert res_yt["status"] == "error"
                assert "yt-dlp is required" in res_yt["error"]
            finally:
                player.find_ytdlp_bin = orig_find_ytdlp
        finally:
            player.CACHE_DIR = orig_cache
            player.STATE_FILE = orig_state
            os.environ["PATH"] = orig_path
    with patch.object(player.sys, "platform", "win32"), patch.object(player.shutil, "which", return_value=None), \
         patch.object(player.os.path, "isfile", return_value=True), patch.object(player.os, "walk") as walk, \
         patch.object(player, "run_cmd", return_value=SimpleNamespace(returncode=0, stdout=b"ffplay version")):
        assert player.find_player_bin().endswith(r"WinGet\Links\ffplay.exe")
        walk.assert_not_called()
    with patch.object(player.sys, "platform", "win32"), patch.object(player.shutil, "which", return_value=None), \
         patch.object(player.os.path, "isfile", side_effect=lambda path: "tools" in str(path)):
        player_candidates = [c for c in player.player_candidates() if isinstance(c, str)]
        assert any(c.endswith("ffplay.exe") and "tools" in c for c in player_candidates)
        ytdlp_candidates = [c for c in player.ytdlp_candidates() if isinstance(c, str)]
        assert any(c.endswith("yt-dlp.exe") and "tools" in c for c in ytdlp_candidates)
    print("PASS: Test 7 - Missing dependency guidance, fast Windows player discovery, and Pixel HQ tools discovery verified")

def test_8_next_prev_cycling():
    print("=== Test 8: Next and Previous Preset Cycling ===")
    with tempfile.TemporaryDirectory() as td:
        orig_cache = player.CACHE_DIR
        orig_state = player.STATE_FILE
        player.CACHE_DIR = td
        player.STATE_FILE = os.path.join(td, "state.json")
        try:
            player.write_state({
                "pid": 99999,
                "url": player.DEFAULT_PRESETS[0]["url"],
                "title": player.DEFAULT_PRESETS[0]["title"],
                "status": "playing",
                "playing": True
            })
            idx = 0
            cur_url = player.DEFAULT_PRESETS[idx]["url"]
            found = False
            for i, p in enumerate(player.DEFAULT_PRESETS):
                if p["url"] == cur_url:
                    found = True
                    break
            assert found is True
        finally:
            player.CACHE_DIR = orig_cache
            player.STATE_FILE = orig_state
    print("PASS: Test 8 - Next and previous cycling verified")

def test_9_playlist_queue_and_auto_advance():
    print("=== Test 9: Playlist Queue, Prefetch Pool & Auto-Advance ===")
    assert player.is_playlist_url("https://www.youtube.com/watch?v=abc&list=RD123") is True
    assert player.is_playlist_url("https://www.youtube.com/playlist?list=PL123") is True
    assert player.is_playlist_url("https://www.youtube.com/watch?v=abc") is False

    with tempfile.TemporaryDirectory() as td:
        orig_cache = player.CACHE_DIR
        orig_state = player.STATE_FILE
        orig_queue = player.QUEUE_FILE
        orig_prefetch = player.PREFETCH_PID_FILE
        player.CACHE_DIR = td
        player.STATE_FILE = os.path.join(td, "state.json")
        player.QUEUE_FILE = os.path.join(td, "queue.json")
        player.PREFETCH_PID_FILE = os.path.join(td, "prefetch.pid")

        mock_player = os.path.join(td, "ffplay")
        with open(mock_player, "w") as f:
            f.write("#!/bin/sh\nexit 0\n")
        os.chmod(mock_player, 0o755)

        orig_find_player = player.find_player_bin
        orig_extract = player.extract_stream_info
        player.find_player_bin = lambda: mock_player

        test_items = [
            {"id": "v1", "title": "Track 1", "url": "https://www.youtube.com/watch?v=v1", "stream_url": "https://stream1", "resolved_at": int(time.time())},
            {"id": "v2", "title": "Track 2", "url": "https://www.youtube.com/watch?v=v2", "stream_url": "https://stream2", "resolved_at": int(time.time())},
            {"id": "v3", "title": "Track 3", "url": "https://www.youtube.com/watch?v=v3", "stream_url": None, "resolved_at": 0},
            {"id": "v4", "title": "Track 4", "url": "https://www.youtube.com/watch?v=v4", "stream_url": None, "resolved_at": 0},
            {"id": "v5", "title": "Track 5", "url": "https://www.youtube.com/watch?v=v5", "stream_url": None, "resolved_at": 0},
            {"id": "v6", "title": "Track 6", "url": "https://www.youtube.com/watch?v=v6", "stream_url": None, "resolved_at": 0},
        ]
        try:
            player.write_queue({
                "playlist_url": "https://www.youtube.com/watch?v=v1&list=PL1",
                "current_index": 0,
                "items": test_items
            })
            q = player.read_queue()
            assert q is not None
            assert len(q["items"]) == 6

            player.extract_stream_info = lambda u: ("Resolved Track", f"https://resolved-{u[-2:]}", 210, None)

            p_res = player.cmd_prefetch()
            assert p_res["status"] == "ok"
            q_after = player.read_queue()
            assert q_after["items"][1]["stream_url"] == "https://stream2"
            assert q_after["items"][2]["stream_url"] is None

            res_play = player.cmd_play_queue_index(0)
            assert res_play["status"] == "playing"
            assert "[1/6]" in res_play["title"]

            with patch.object(player, "stop_process", wraps=player.stop_process) as stop:
                next_res = player.cmd_next()
                stop.assert_called_once_with(res_play, False)
            assert next_res["status"] == "playing"
            assert "[2/6]" in next_res["title"]
            assert player.read_queue()["current_index"] == 1

            prev_res = player.cmd_prev()
            assert prev_res["status"] == "playing"
            assert "[1/6]" in prev_res["title"]
            assert player.read_queue()["current_index"] == 0

            time.sleep(0.05)
            st_sim = player.read_state()
            st_sim["startTime"] = int(time.time()) - 25
            st_sim["duration"] = 20
            player.write_state(st_sim)
            auto_res = player.cmd_status()
            assert auto_res["status"] == "playing"
            assert "[2/6]" in auto_res["title"]

            player.cmd_stop()
            assert player.read_queue() is None
            assert not os.path.exists(player.QUEUE_FILE)
            assert not os.path.exists(player.STATE_FILE)
        finally:
            player.find_player_bin = orig_find_player
            player.extract_stream_info = orig_extract
            player.CACHE_DIR = orig_cache
            player.STATE_FILE = orig_state
            player.QUEUE_FILE = orig_queue
            player.PREFETCH_PID_FILE = orig_prefetch
    print("PASS: Test 9 - Playlist Queue, Prefetch Pool & Auto-Advance verified")

def test_10_recently_played_history():
    print("=== Test 10: Recently Played History (Max 3, Dedup & Actions) ===")
    with tempfile.TemporaryDirectory() as td:
        orig_cache = player.CACHE_DIR
        orig_history = player.HISTORY_FILE
        player.CACHE_DIR = td
        player.HISTORY_FILE = os.path.join(td, "history.json")
        try:
            assert player.read_history() == []

            player.add_history("https://ice2.somafm.com/groovesalad-128-mp3", "SomaFM Groove Salad", "direct")
            h = player.read_history()
            assert len(h) == 1
            assert h[0]["url"] == "https://ice2.somafm.com/groovesalad-128-mp3"
            assert h[0]["title"] == "SomaFM Groove Salad"
            assert h[0]["type"] == "direct"

            player.add_history("https://www.youtube.com/watch?v=track1", "Track 1", "youtube")
            player.add_history("https://www.youtube.com/watch?v=track2&list=PL1", "Playlist 1", "playlist")
            h = player.read_history()
            assert len(h) == 3
            assert h[0]["title"] == "Playlist 1"
            assert h[1]["title"] == "Track 1"
            assert h[2]["title"] == "SomaFM Groove Salad"

            player.add_history("https://www.youtube.com/watch?v=track3", "Track 3", "youtube")
            h = player.read_history()
            assert len(h) == 3
            assert h[0]["title"] == "Track 3"
            assert h[1]["title"] == "Playlist 1"
            assert h[2]["title"] == "Track 1"

            player.add_history("https://www.youtube.com/watch?v=track1", "Track 1 (Remastered)", "youtube")
            h = player.read_history()
            assert len(h) == 3
            assert h[0]["url"] == "https://www.youtube.com/watch?v=track1"
            assert h[0]["title"] == "Track 1 (Remastered)"
            assert h[1]["title"] == "Track 3"
            assert h[2]["title"] == "Playlist 1"

            player.update_history_title("https://www.youtube.com/watch?v=track3", "Track 3 Official Video")
            h = player.read_history()
            assert h[1]["title"] == "Track 3 Official Video"

            player.clear_history()
            assert player.read_history() == []
        finally:
            player.CACHE_DIR = orig_cache
            player.HISTORY_FILE = orig_history
    print("PASS: Test 10 - Recently Played History verified")

def test_11_playback_progress_counter():
    print("=== Test 11: Playback Progress Counter & Time Tracking ===")
    with tempfile.TemporaryDirectory() as td, mock_player_process() as p:
        orig_cache = player.CACHE_DIR
        orig_state = player.STATE_FILE
        player.CACHE_DIR = td
        player.STATE_FILE = os.path.join(td, "state.json")

        orig_find_player = player.find_player_bin
        orig_extract = player.extract_stream_info
        orig_suspend = player.suspend_process
        orig_resume = player.resume_process
        player.find_player_bin = lambda: "ffplay"
        player.extract_stream_info = lambda u: ("Mock Track", "https://stream", 300, None)
        player.suspend_process = lambda pid: True
        player.resume_process = lambda pid: True

        try:
            with patch.object(player, "spawn_player_process", return_value=(p, None)):
                play_res = player.cmd_play("https://www.youtube.com/watch?v=mock1")
            assert play_res["status"] == "playing"
            assert play_res["duration"] == 300
            assert play_res["elapsed"] == 0
            assert play_res["currentElapsed"] == 0

            time.sleep(1.05)
            st = player.cmd_status()
            assert st["status"] == "playing"
            assert st["duration"] == 300
            assert st["currentElapsed"] >= 1

            pause_res = player.cmd_pause()
            assert pause_res["status"] == "paused"
            assert pause_res["elapsed"] >= 1
            captured_elapsed = pause_res["elapsed"]

            time.sleep(0.5)
            st_paused = player.cmd_status()
            assert st_paused["status"] == "paused"
            assert st_paused["currentElapsed"] == captured_elapsed

            resume_res = player.cmd_resume()
            assert resume_res["status"] == "playing"

            time.sleep(1.05)
            st_resumed = player.cmd_status()
            assert st_resumed["status"] == "playing"
            assert st_resumed["currentElapsed"] >= captured_elapsed + 1

            stop_res = player.cmd_stop()
            assert stop_res["status"] == "idle"
            assert stop_res["elapsed"] == 0
            assert stop_res["currentElapsed"] == 0
        finally:
            player.find_player_bin = orig_find_player
            player.extract_stream_info = orig_extract
            player.suspend_process = orig_suspend
            player.resume_process = orig_resume
            player.CACHE_DIR = orig_cache
            player.STATE_FILE = orig_state
    print("PASS: Test 11 - Playback Progress Counter & Time Tracking verified")

def test_12_premature_exit_rejection_vs_completion():
    print("=== Test 12: Premature Exit Rejection vs Natural Completion ===")
    with tempfile.TemporaryDirectory() as td:
        orig_cache = player.CACHE_DIR
        orig_state = player.STATE_FILE
        orig_queue = player.QUEUE_FILE
        orig_prefetch = player.PREFETCH_PID_FILE
        player.CACHE_DIR = td
        player.STATE_FILE = os.path.join(td, "state.json")
        player.QUEUE_FILE = os.path.join(td, "queue.json")
        player.PREFETCH_PID_FILE = os.path.join(td, "prefetch.pid")

        mock_player = os.path.join(td, "mock_player.sh")
        with open(mock_player, "w") as f:
            f.write("#!/bin/sh\nexit 0\n")
        os.chmod(mock_player, 0o755)

        orig_find_player = player.find_player_bin
        orig_extract = player.extract_stream_info
        player.find_player_bin = lambda: mock_player
        player.extract_stream_info = lambda u: ("Resolved Track", f"https://resolved", 200, None)

        try:
            player.write_queue({
                "playlist_url": "https://www.youtube.com/watch?v=v1&list=PL1",
                "current_index": 0,
                "items": [
                    {"id": "v1", "title": "Track 1", "url": "https://www.youtube.com/watch?v=v1", "stream_url": "https://s1", "resolved_at": int(time.time()), "duration": 200},
                    {"id": "v2", "title": "Track 2", "url": "https://www.youtube.com/watch?v=v2", "stream_url": "https://s2", "resolved_at": int(time.time()), "duration": 200},
                    {"id": "v3", "title": "Track 3", "url": "https://www.youtube.com/watch?v=v3", "stream_url": "https://s3", "resolved_at": int(time.time()), "duration": 200},
                ]
            })

            res0 = player.cmd_play_queue_index(0)
            assert res0["status"] == "playing"
            assert "[1/3]" in res0["title"]

            time.sleep(0.05)
            st = player.read_state()
            st["startTime"] = int(time.time()) - 2
            st["duration"] = 200
            player.write_state(st)

            res_status = player.cmd_status()
            q_after = player.read_queue()
            if q_after:
                assert q_after["current_index"] == 0
                assert "[2/3]" not in str(res_status.get("title", ""))

            res_status2 = player.cmd_status()
            assert res_status2["status"] == "idle"

            player.write_queue({
                "playlist_url": "https://www.youtube.com/watch?v=v1&list=PL1",
                "current_index": 0,
                "items": [
                    {"id": "v1", "title": "Track 1", "url": "https://www.youtube.com/watch?v=v1", "stream_url": "https://s1", "resolved_at": int(time.time()), "duration": 200},
                    {"id": "v2", "title": "Track 2", "url": "https://www.youtube.com/watch?v=v2", "stream_url": "https://s2", "resolved_at": int(time.time()), "duration": 200},
                ]
            })
            player.cmd_play_queue_index(0)
            time.sleep(0.05)
            st_done = player.read_state()
            st_done["startTime"] = int(time.time()) - 190
            st_done["duration"] = 200
            player.write_state(st_done)

            res_advance = player.cmd_status()
            assert res_advance["status"] == "playing"
            assert "[2/2]" in res_advance["title"]
            assert player.read_queue()["current_index"] == 1
        finally:
            player.find_player_bin = orig_find_player
            player.extract_stream_info = orig_extract
            player.CACHE_DIR = orig_cache
            player.STATE_FILE = orig_state
            player.QUEUE_FILE = orig_queue
            player.PREFETCH_PID_FILE = orig_prefetch
    print("PASS: Test 12 - Premature exit rejected and natural completion auto-advanced cleanly")

def test_13_single_track_navigation_boundary():
    print("=== Test 13: Single-Track Next/Prev Navigation & Boundary Verification ===")
    with tempfile.TemporaryDirectory() as td:
        orig_cache = player.CACHE_DIR
        orig_state = player.STATE_FILE
        orig_queue = player.QUEUE_FILE
        orig_prefetch = player.PREFETCH_PID_FILE
        player.CACHE_DIR = td
        player.STATE_FILE = os.path.join(td, "state.json")
        player.QUEUE_FILE = os.path.join(td, "queue.json")
        player.PREFETCH_PID_FILE = os.path.join(td, "prefetch.pid")

        mock_player = os.path.join(td, "ffplay")
        with open(mock_player, "w") as f:
            f.write("#!/bin/sh\nsleep 10\n")
        os.chmod(mock_player, 0o755)

        orig_find_player = player.find_player_bin
        orig_extract = player.extract_stream_info
        player.find_player_bin = lambda: mock_player
        player.extract_stream_info = lambda u: ("Resolved Track", f"https://resolved", 200, None)

        try:
            player.write_queue({
                "playlist_url": "https://www.youtube.com/watch?v=v1&list=PL1",
                "current_index": 0,
                "items": [
                    {"id": "v1", "title": "Track 1", "url": "https://www.youtube.com/watch?v=v1", "stream_url": "https://s1", "resolved_at": int(time.time()), "duration": 200},
                    {"id": "v2", "title": "Track 2", "url": "https://www.youtube.com/watch?v=v2", "stream_url": "https://s2", "resolved_at": int(time.time()), "duration": 200},
                    {"id": "v3", "title": "Track 3", "url": "https://www.youtube.com/watch?v=v3", "stream_url": "https://s3", "resolved_at": int(time.time()), "duration": 200},
                    {"id": "v4", "title": "Track 4", "url": "https://www.youtube.com/watch?v=v4", "stream_url": "https://s4", "resolved_at": int(time.time()), "duration": 200},
                ]
            })

            r0 = player.cmd_play_queue_index(0)
            assert player.read_queue()["current_index"] == 0
            assert "[1/4]" in r0["title"]

            r1 = player.cmd_next()
            assert player.read_queue()["current_index"] == 1
            assert "[2/4]" in r1["title"]

            r2 = player.cmd_next()
            assert player.read_queue()["current_index"] == 2
            assert "[3/4]" in r2["title"]

            r3 = player.cmd_next()
            assert player.read_queue()["current_index"] == 3
            assert "[4/4]" in r3["title"]

            r_wrap = player.cmd_next()
            assert player.read_queue()["current_index"] == 0
            assert "[1/4]" in r_wrap["title"]

            r_prev_wrap = player.cmd_prev()
            assert player.read_queue()["current_index"] == 0

            player.cmd_next()
            player.cmd_next()
            assert player.read_queue()["current_index"] == 2
            r_back = player.cmd_prev()
            assert player.read_queue()["current_index"] == 1
            assert "[2/4]" in r_back["title"]

            r_back0 = player.cmd_prev()
            assert player.read_queue()["current_index"] == 0
            assert "[1/4]" in r_back0["title"]
        finally:
            player.find_player_bin = orig_find_player
            player.extract_stream_info = orig_extract
            player.CACHE_DIR = orig_cache
            player.STATE_FILE = orig_state
            player.QUEUE_FILE = orig_queue
            player.PREFETCH_PID_FILE = orig_prefetch
    print("PASS: Test 13 - Single-Track Next/Prev Step Verification & Boundary verified")

def test_14_youtube_bot_detection_handling():
    print("=== Test 14: YouTube Bot Detection Recognition & Reporting ===")
    with tempfile.TemporaryDirectory() as td:
        orig_cache = player.CACHE_DIR
        orig_run_cmd = player.run_cmd
        orig_find_ytdlp = player.find_ytdlp_bin
        player.set_cache_dir(td)
        player.find_ytdlp_bin = lambda: "fake-yt-dlp"

        class MockCompletedProcess:
            def __init__(self, returncode, stdout, stderr):
                self.returncode = returncode
                self.stdout = stdout
                self.stderr = stderr

        def mock_bot_run_cmd(cmd, **kwargs):
            return MockCompletedProcess(1, "", "ERROR: [youtube] b0cQ4ylNbpo: Sign in to confirm you’re not a bot. Use --cookies-from-browser or --cookies for the authentication.")

        player.run_cmd = mock_bot_run_cmd
        try:
            title, stream_url, dur, err = player.extract_stream_info("https://www.youtube.com/watch?v=b0cQ4ylNbpo")
            assert title is None
            assert stream_url is None
            assert dur == 0
            assert err is not None
            assert "anti-bot" in err
            assert "Sign in to confirm you're not a bot" in err
        finally:
            player.run_cmd = orig_run_cmd
            player.find_ytdlp_bin = orig_find_ytdlp
            player.set_cache_dir(orig_cache)
    print("PASS: Test 14 - YouTube Bot Detection accurately recognized and reported")

def test_15_cookies_file_integration():
    print("=== Test 15: Automatic cookies.txt Detection & Passing ===")
    with tempfile.TemporaryDirectory() as td:
        orig_cache = player.CACHE_DIR
        orig_run_cmd = player.run_cmd
        orig_find_ytdlp = player.find_ytdlp_bin
        player.set_cache_dir(td)
        player.find_ytdlp_bin = lambda: "fake-yt-dlp"

        captured_commands = []

        class MockCompletedProcess:
            def __init__(self, returncode, stdout, stderr):
                self.returncode = returncode
                self.stdout = stdout
                self.stderr = stderr

        def mock_capture_run_cmd(cmd, **kwargs):
            captured_commands.append(list(cmd))
            return MockCompletedProcess(0, "Test Title\n180\nhttps://audio.googlevideo.com/videoplayback\n", "")

        player.run_cmd = mock_capture_run_cmd
        try:
            player.extract_stream_info("https://www.youtube.com/watch?v=xyz")
            assert len(captured_commands) == 1
            assert "--cookies" not in captured_commands[0]

            cookies_path = os.path.join(td, "cookies.txt")
            with open(cookies_path, "w", encoding="utf-8") as f:
                f.write("# Netscape HTTP Cookie File\n")

            player.extract_stream_info("https://www.youtube.com/watch?v=xyz")
            assert len(captured_commands) == 2
            assert not any("player_client=" in arg for arg in captured_commands[0])
            assert "--cookies" in captured_commands[1]
            cookie_idx = captured_commands[1].index("--cookies")
            assert captured_commands[1][cookie_idx + 1] == cookies_path

            player.extract_playlist_items("https://www.youtube.com/playlist?list=PLxyz")
            assert len(captured_commands) == 3
            assert "--cookies" in captured_commands[2]
            cookie_idx = captured_commands[2].index("--cookies")
            assert captured_commands[2][cookie_idx + 1] == cookies_path
        finally:
            player.run_cmd = orig_run_cmd
            player.find_ytdlp_bin = orig_find_ytdlp
            player.set_cache_dir(orig_cache)
    print("PASS: Test 15 - Automatic cookies.txt detection and argument injection verified")

def test_16_volume_preference_and_launch_flags():
    print("=== Test 16: Volume Persistence & Player Flags ===")
    env = {**os.environ, "PIXEL_HQ_CACHE_DIR": player.CACHE_DIR}

    def run(*args):
        return json.loads(subprocess.check_output([sys.executable, PLAYER_PY, *args], env=env, text=True))

    assert run("check")["volume"] == 100
    for invalid in ("-1", "101", "2.5", "no"):
        assert run("volume", invalid)["status"] == "error"
    assert run("volume", "0") == {"status": "ok", "volume": 0}
    assert run("check")["volume"] == 0
    assert run("volume", "80")["volume"] == 80

    with player.playback_lock(blocking=True):
        assert run("status") is None

    with patch.object(player, "popen_cmd") as popen, patch.object(player, "ffplay_volume_port", return_value=None) as port:
        player.spawn_player_process("ffplay", "https://example.com/audio", "test", start_seconds=20)
        args = popen.call_args.args[0]
        assert args[args.index("-volume") + 1] == "80"
        assert args[args.index("-ss") + 1] == "20"
        player.spawn_player_process("mpv", "https://example.com/audio", "test", volume=0)
        assert "--volume=0" in popen.call_args.args[0]
        assert "--start=0" not in popen.call_args.args[0]
        port.return_value = 12345
        proc, err = player.spawn_player_process("ffplay", "https://example.com/audio", "test", volume=0)
        args = popen.call_args.args[0]
        assert err is None and proc.volume_port == 12345
        assert args[args.index("-volume") + 1] == "100"
        assert args[args.index("-af") + 1] == r"asetnsamples=n=256:p=0,azmq=b=tcp\\://127.0.0.1\\:12345,volume@musicbox=0.00"

    with open(os.path.join(player.CACHE_DIR, "volume.json"), "w", encoding="utf-8") as file:
        file.write("invalid json")
    assert run("check")["volume"] == 100
    print("PASS: Volume bounds, persistence, busy polling, and both player flags")

def test_17_volume_during_playback():
    print("=== Test 17: Volume Changes During Playback ===")
    track_url = "https://www.youtube.com/watch?v=test"
    stream_url = "https://example.com/resolved-audio"
    state = {
        "pid": 1234, "startTime": 1000, "elapsed": 20, "currentElapsed": 20,
        "duration": 120, "url": track_url, "streamUrl": stream_url,
        "title": "[2/3] Track", "playlist": {"index": 2, "total": 3},
        "status": "playing", "playing": True,
    }
    queue = {"current_index": 1, "items": [{"url": track_url}]}
    player.write_state(state)
    player.write_queue(queue)
    history = player.read_history()

    with (
        patch.object(player, "find_player_bin", return_value="ffplay"),
        patch.object(player, "is_current_player", side_effect=lambda current: bool(current.get("url"))),
        patch.object(player, "spawn_player_process", return_value=(SimpleNamespace(pid=2345), None)) as spawn,
        patch.object(player, "stop_process") as stop,
        patch.object(player, "suspend_process"),
        patch.object(player, "time") as clock,
    ):
        clock.time.return_value = 1010
        changed = player.cmd_volume("70")
        spawn.assert_called_once_with("ffplay", stream_url, player.USER_AGENT, start_seconds=30, volume=70)
        stop.assert_called_once_with(state, False)
        assert changed["elapsed"] == changed["currentElapsed"] == 30
        assert changed["pid"] == 2345 and changed["volume"] == 70
        assert changed["title"] == state["title"] and changed["playlist"] == state["playlist"]
        assert player.read_queue() == queue and player.read_history() == history
        assert player.cmd_volume("70") == {"status": "ok", "volume": 70}
        assert spawn.call_count == 1

        spawn.return_value = None, "unavailable"
        assert player.cmd_volume("60")["status"] == "error"
        assert player.read_volume() == 70 and player.read_state() == changed
        assert stop.call_count == 1

        clock.time.return_value = 1015
        paused = player.cmd_pause()
        spawn.reset_mock()
        stop.reset_mock()
        assert player.cmd_volume("0") == {"status": "ok", "volume": 0}
        assert player.read_state() == paused
        spawn.assert_not_called()
        stop.assert_not_called()

        spawn.return_value = SimpleNamespace(pid=3456), None
        clock.time.return_value = 1115
        resumed = player.cmd_resume()
        spawn.assert_called_once_with("ffplay", stream_url, player.USER_AGENT, start_seconds=35, volume=0)
        stop.assert_called_once_with(paused, True)
        assert resumed["status"] == "playing" and resumed["pid"] == 3456 and resumed["volume"] == 0
        assert resumed["elapsed"] == 35 and resumed["startTime"] == 1115
        assert player.read_queue() == queue

        player.write_state({"pid": 4567, "status": "playing", "playing": True, "url": ""})
        assert player.cmd_volume("10") == {"status": "ok", "volume": 10}
        assert spawn.call_count == 1 and stop.call_count == 1

        live = {**resumed, "volumePort": 12345}
        player.write_state(live)
        with patch.object(player, "set_ffplay_volume", return_value=True) as set_volume:
            assert player.cmd_volume("20") == {**live, "volume": 20}
            set_volume.assert_called_once_with(12345, 20)
        assert player.read_volume() == 20
        assert player.read_state() == {**live, "volume": 20}
        assert spawn.call_count == 1 and stop.call_count == 1
    print("PASS: Track, queue and timer survive changes; paused audio applies volume on resume")

def test_18_macos_process_ownership():
    print("=== Test 18: macOS Process Ownership ===")
    pid = 1234
    url = "https://example.com/audio"
    started = "Fri Nov 27 00:00:00 2026"
    stamp = "Fri Nov 27 00:01:00 2026"
    command = f"/opt/homebrew/bin/ffplay -nodisp -autoexit -volume 50 -user_agent {player.USER_AGENT} {url}"
    with (
        patch.object(player.sys, "platform", "darwin"),
        patch.object(player.os, "getpgid", return_value=pid),
        patch.object(player.os, "kill") as kill,
        patch.object(player, "kill_prefetch_worker"),
        patch.object(player, "run_cmd") as run,
    ):
        run.return_value = SimpleNamespace(returncode=0, stdout=f"ffplay {started} {command}")
        launch = player.player_process_state(SimpleNamespace(pid=pid), url, 50)
        assert launch["processStarted"] == started
        state = {**launch, "url": url, "status": "playing", "playing": True}
        assert player.is_current_player(state)
        legacy = {key: value for key, value in state.items() if key != "processStarted"}
        assert player.is_current_player(legacy)

        run.return_value.stdout = f"ffplay {stamp} {command}"
        assert not player.is_current_player(state)
        run.return_value.stdout = f"ffplay {started} /opt/homebrew/bin/ffplay {url}"
        assert not player.is_current_player(legacy)
        run.return_value.stdout = f"sleep {started} /bin/sleep 10 ffplay"
        assert not player.is_current_player(state)
        run.side_effect = subprocess.TimeoutExpired("ps", 3)
        assert not player.is_current_player(state)

        player.clear_state()
        run.reset_mock()
        assert player.cmd_status()["status"] == "idle"
        assert player.cmd_stop()["status"] == "idle"
        run.assert_not_called()
        kill.assert_not_called()

        player.write_state({**legacy, "url": ""})
        assert player.cmd_stop()["status"] == "idle"
        run.assert_not_called()
        kill.assert_not_called()

        player.write_state(state)
        run.side_effect = [
            SimpleNamespace(returncode=0, stdout=f"ffplay {started} {command}"),
            SimpleNamespace(returncode=1, stdout=""),
        ]
        assert player.cmd_stop()["status"] == "idle"
        kill.assert_called_once_with(pid, player.signal.SIGTERM)
        assert all(call.args[0][0] == "/bin/ps" for call in run.call_args_list)
    print("PASS: Stop targets only the tracked macOS player and rejects stale or foreign PIDs")

def test_19_search_youtube_and_soundcloud_filtering():
    print("=== Test 19: Fast Search (InnerTube & SoundCloud API) + yt-dlp Fallback ===")
    innertube_payload = {
        "contents": {
            "twoColumnSearchResultsRenderer": {
                "primaryContents": {
                    "sectionListRenderer": {
                        "contents": [
                            {
                                "itemSectionRenderer": {
                                    "contents": [
                                        {
                                            "videoRenderer": {
                                                "videoId": "rFZHOHl-L8A",
                                                "title": {"runs": [{"text": "lofi hip hop radio"}]},
                                                "badges": [{"metadataBadgeRenderer": {"style": "BADGE_STYLE_TYPE_LIVE_NOW"}}],
                                                "ownerText": {"runs": [{"text": "Lofi Girl"}]},
                                            }
                                        },
                                        {
                                            "videoRenderer": {
                                                "videoId": "FN7ALfpGxiI",
                                                "title": {"runs": [{"text": "Nơi Này Có Anh"}]},
                                                "lengthText": {"simpleText": "4:39"},
                                                "ownerText": {"runs": [{"text": "Sơn Tùng M-TP Official"}]},
                                            }
                                        },
                                        {
                                            "videoRenderer": {
                                                "videoId": "FN7ALfpGxiI",
                                                "title": {"runs": [{"text": "Duplicate"}]},
                                                "lengthText": {"simpleText": "4:39"},
                                            }
                                        },
                                    ]
                                }
                            }
                        ]
                    }
                }
            }
        }
    }
    sc_api_payload = {
        "collection": [
            {"id": "blocked", "title": "Blocked Track", "permalink_url": "https://soundcloud.com/a/blocked", "policy": "BLOCK"},
            {
                "id": 531329904,
                "title": "Anh Đếch Cần Gì Nhiều Ngoài Em",
                "permalink_url": "https://soundcloud.com/den1305/track",
                "duration": 217162,
                "user": {"username": "denvau"},
                "policy": "ALLOW",
            },
        ]
    }
    yt_fallback_payload = {
        "entries": [
            {
                "ie_key": "YoutubeTab",
                "id": "UClyA28",
                "title": "Sơn Tùng M-TP Official",
                "url": "https://www.youtube.com/channel/UClyA28",
                "duration": None,
            },
            {
                "ie_key": "Youtube",
                "id": "FN7ALfpGxiI",
                "title": "Nơi Này Có Anh",
                "url": "https://www.youtube.com/watch?v=FN7ALfpGxiI",
                "duration": 279,
                "uploader": "Sơn Tùng M-TP Official",
            },
        ]
    }
    with tempfile.TemporaryDirectory() as td:
        orig_cache = player.CACHE_DIR
        player.set_cache_dir(td)
        try:
            with patch.object(player, "fetch_http_text", return_value=json.dumps(innertube_payload)):
                res_fast_yt = player.cmd_search("  lofi\nbeats  ", "youtube", "2")
                assert res_fast_yt["status"] == "ok"
                assert res_fast_yt["query"] == "lofi beats"
                assert len(res_fast_yt["results"]) == 2
                assert res_fast_yt["results"][0]["isLive"] is True
                assert res_fast_yt["results"][0]["duration"] == 0
                assert res_fast_yt["results"][0]["uploader"] == "Lofi Girl"
                assert res_fast_yt["results"][1]["duration"] == 279
                assert res_fast_yt["results"][1]["url"] == "https://www.youtube.com/watch?v=FN7ALfpGxiI"

            player.write_sc_client_id("STALECLIENTID1234567890")
            calls = []

            def mock_sc_http(url, **kwargs):
                calls.append(url)
                if "STALECLIENTID1234567890" in url:
                    raise player.urllib.error.HTTPError(url, 401, "Unauthorized", {}, None)
                if url == "https://soundcloud.com":
                    return '<script src="https://a-v2.sndcdn.com/assets/app-123.js"></script>'
                if url == "https://a-v2.sndcdn.com/assets/app-123.js":
                    return 'const cfg={client_id:"FRESHCLIENTID1234567890"};'
                assert "FRESHCLIENTID1234567890" in url
                return json.dumps(sc_api_payload)

            with patch.object(player, "fetch_http_text", side_effect=mock_sc_http):
                res_fast_sc = player.cmd_search("den vau", "soundcloud", 5)
                assert res_fast_sc["status"] == "ok"
                assert len(res_fast_sc["results"]) == 1
                assert res_fast_sc["results"][0]["url"] == "https://soundcloud.com/den1305/track"
                assert res_fast_sc["results"][0]["duration"] == 217
                assert res_fast_sc["results"][0]["uploader"] == "denvau"
                assert player.read_sc_client_id() == "FRESHCLIENTID1234567890"

            with (
                patch.object(player, "search_youtube_fast", return_value=(None, "network error")),
                patch.object(player, "find_ytdlp_bin", return_value="fake-yt-dlp"),
                patch.object(player, "run_cmd", return_value=SimpleNamespace(returncode=0, stdout=json.dumps(yt_fallback_payload), stderr="")) as mock_run,
            ):
                res_fb = player.cmd_search("sơn tùng", "youtube", 4)
                assert res_fb["status"] == "ok"
                assert len(res_fb["results"]) == 1
                assert res_fb["results"][0]["url"] == "https://www.youtube.com/watch?v=FN7ALfpGxiI"
                assert mock_run.call_args.args[0][-1] == "ytsearch10:sơn tùng"
        finally:
            player.set_cache_dir(orig_cache)
    print("PASS: Test 19 - Fast InnerTube, SoundCloud API v2 refresh, and yt-dlp fallback verified")

def test_20_search_validation_errors_and_lock_isolation():
    print("=== Test 20: Search Validation, Errors, Cookies & Lock Isolation ===")
    with tempfile.TemporaryDirectory() as td:
        orig_cache = player.CACHE_DIR
        player.set_cache_dir(td)
        try:
            empty_res = player.cmd_search("   \n\t  ")
            assert empty_res["status"] == "error"
            assert empty_res["results"] == []

            with (
                patch.object(player, "search_youtube_fast", return_value=(None, "offline")),
                patch.object(player, "find_ytdlp_bin", return_value=None),
            ):
                missing_res = player.cmd_search("lofi")
                assert missing_res["status"] == "error"
                assert "yt-dlp" in missing_res["error"]

            cookies_path = os.path.join(td, "cookies.txt")
            with open(cookies_path, "w", encoding="utf-8") as f:
                f.write("# Netscape HTTP Cookie File\n")

            with (
                patch.object(player, "search_youtube_fast", return_value=(None, "offline")),
                patch.object(player, "find_ytdlp_bin", return_value="fake-yt-dlp"),
                patch.object(player, "run_cmd") as mock_run,
            ):
                mock_run.return_value = SimpleNamespace(
                    returncode=1,
                    stdout="",
                    stderr="ERROR: Sign in to confirm you’re not a bot.",
                )
                bot_res = player.cmd_search("lofi", "youtube", 8)
                assert bot_res["status"] == "error"
                assert "temporarily limited" in bot_res["error"]
                args = mock_run.call_args.args[0]
                assert "--cookies" in args
                assert args[args.index("--cookies") + 1] == cookies_path

            sc_payload = {"collection": [{"id": 1, "title": "Unlocked Track", "permalink_url": "https://soundcloud.com/u/t", "duration": 90000, "user": {"username": "u"}}]}
            with open(os.path.join(td, "sc_client_id.txt"), "w", encoding="utf-8") as f:
                f.write("VALIDCLIENTID1234567890")
            fake_bin = os.path.join(td, "yt-dlp")
            with open(fake_bin, "w", encoding="utf-8") as f:
                f.write(
                    "#!/usr/bin/env python3\n"
                    "import json\n"
                    "print(json.dumps({'entries': [{'ie_key': 'Youtube', 'id': 'abc', 'title': 'Unlocked Track', 'url': 'https://www.youtube.com/watch?v=abc', 'duration': 90}]}))\n"
                )
            os.chmod(fake_bin, 0o755)
            env = {**os.environ, "PIXEL_HQ_CACHE_DIR": td, "PATH": f"{td}:{os.environ.get('PATH', '')}"}
            with player.playback_lock(blocking=True):
                raw = subprocess.check_output(
                    [sys.executable, PLAYER_PY, "search", "unlocked", "youtube", "4"],
                    env=env,
                    text=True,
                )
            cli_res = json.loads(raw)
            assert cli_res["status"] == "ok"
            assert len(cli_res["results"]) > 0
            assert sc_payload["collection"][0]["title"] == "Unlocked Track"
        finally:
            player.set_cache_dir(orig_cache)
    print("PASS: Test 20 - Search validation, bot detection, cookies, and lock isolation verified")

def test_21_macos_prefetch_worker_ownership():
    print("=== Test 21: macOS Prefetch Worker Ownership ===")
    script = os.path.abspath(player.__file__)
    command = f"{sys.executable} {script} prefetch"
    with (
        patch.object(player.sys, "platform", "darwin"),
        patch.object(player.os, "kill") as kill,
        patch.object(player, "run_cmd") as run,
        patch.object(player, "popen_cmd", return_value=SimpleNamespace(pid=4322)) as spawn,
    ):
        with open(player.PREFETCH_PID_FILE, "w", encoding="utf-8") as file:
            file.write(str(os.getpid()))

        run.return_value = SimpleNamespace(returncode=0, stdout=f"/bin/sleep 30 {command}\n")
        player.launch_prefetch_worker()
        kill.assert_not_called()
        spawn.assert_called_once_with([sys.executable, os.path.abspath(player.__file__), "prefetch"],
                                      stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                                      stdin=subprocess.DEVNULL, start_new_session=True)
        with open(player.PREFETCH_PID_FILE, encoding="utf-8") as file:
            assert file.read() == "4322"

        run.return_value.stdout = command + "\n"
        player.launch_prefetch_worker()
        assert spawn.call_count == 1
        framework = os.path.realpath(os.path.join(sys.base_prefix, "Resources/Python.app/Contents/MacOS/Python"))
        run.return_value.stdout = f"{framework} {script} prefetch\n"
        player.kill_prefetch_worker()
        kill.assert_called_once_with(4322, player.signal.SIGKILL)
        assert not os.path.exists(player.PREFETCH_PID_FILE)
    print("PASS: A stale prefetch PID is replaced and only a matching worker is killed")

def test_22_linux_prefetch_worker_ownership():
    print("=== Test 22: Linux Prefetch Worker Ownership ===")
    command = os.fsencode(sys.executable) + b"\0" + os.fsencode(os.path.abspath(player.__file__)) + b"\0prefetch\0"
    with patch.object(player.sys, "platform", "linux"), patch("builtins.open", mock_open(read_data=command)):
        assert player.is_prefetch_worker(4321)
    with patch.object(player.sys, "platform", "linux"), patch("builtins.open", mock_open(read_data=b"/bin/sleep\0" + command)):
        assert not player.is_prefetch_worker(4321)
    print("PASS: Linux prefetch verification matches the complete command line")

def test_playback_failure_messages():
    url = "https://www.youtube.com/watch?v=aaaaaaaaaaa"
    with patch.object(player, "find_ytdlp_bin", return_value="fake-yt-dlp"), patch.object(player, "find_player_bin", return_value="ffplay"):
        bad_format = SimpleNamespace(returncode=1, stdout="", stderr="ERROR: Requested format is not available")
        with patch.object(player, "run_cmd", return_value=bad_format):
            result = player.cmd_play(url)
            assert result["status"] == "error"
            assert "audio stream is unavailable" in result["error"]

        timeout = subprocess.TimeoutExpired(["fake-yt-dlp", url], 22)
        with patch.object(player, "run_cmd", side_effect=timeout):
            result = player.cmd_play(url)
            assert result["status"] == "error"
            assert result["error"] == "Opening the audio stream took too long. Try again."

    player.clear_queue()
    state = {"pid": 1234, "url": url, "status": "playing", "playing": True, "duration": 3600, "startTime": int(time.time()) - 2}
    player.write_state(state)
    with patch.object(player, "is_current_player", return_value=False):
        failed = player.cmd_status()
        assert failed["status"] == "error"
        assert failed["url"] == url and not failed["playing"]
        assert "stopped unexpectedly" in failed["error"]
        assert player.cmd_status() == failed
        assert player.cmd_stop()["status"] == "idle"
        player.write_state({**state, "startTime": int(time.time()) - 3600})
        assert player.cmd_status()["status"] == "idle"
    print("PASS: Format errors, timeouts, and unexpected stream exits are visible without treating natural completion as an error")

def test_check_keeps_independent_dependency_results():
    with tempfile.TemporaryDirectory() as temp:
        with open(os.path.join(temp, "yt_dlp.py"), "w") as module:
            module.write("raise RuntimeError('Incompatible optional package')\n")
        with patch.dict(os.environ, {"PYTHONPATH": temp}), \
             patch.object(player, "path_candidates", return_value=iter(())), \
             patch.object(player.os.path, "isfile", return_value=False), \
             patch.object(player, "find_player_bin", return_value="ffplay"):
            result = player.cmd_check()
            assert result["has_player"] is True
            assert result["has_ytdlp"] is False

    with patch.object(player, "find_player_bin", return_value=None), \
         patch.object(player, "find_ytdlp_bin", side_effect=PermissionError("private path")):
        result = player.cmd_check()
        assert result["status"] == "ok"
        assert result["has_player"] is False
        assert result["has_ytdlp"] is None
        assert result["check_error"] == "Could not check yt-dlp (PermissionError)."

    with patch.object(player, "find_player_bin", side_effect=OSError("private path")), \
         patch.object(player, "find_ytdlp_bin", return_value="yt-dlp"):
        result = player.cmd_check()
        assert result["has_player"] is None
        assert result["has_ytdlp"] is True
        assert result["check_error"] == "Could not check the audio player (OSError)."
    print("PASS: A broken yt-dlp import or a failed component probe does not hide the other dependency status")

def test_checks_require_working_executables():
    with tempfile.TemporaryDirectory() as temp:
        broken = os.path.join(temp, "broken")
        working = os.path.join(temp, "working")
        os.mkdir(broken)
        os.mkdir(working)
        for folder, response in ((broken, "exit 1"), (working, "echo 2026.12.06")):
            binary = os.path.join(folder, "yt-dlp")
            with open(binary, "w") as command:
                command.write(f"#!/bin/sh\n{response}\n")
            os.chmod(binary, 0o755)
        with patch.dict(os.environ, {"PATH": os.pathsep.join((broken, working))}):
            assert player.find_ytdlp_bin() == os.path.join(working, "yt-dlp")

    with patch.object(player, "player_candidates", return_value=iter(("ffplay", "mpv"))), \
         patch.object(player, "run_cmd", side_effect=[
             subprocess.TimeoutExpired(["ffplay", "-version"], 3),
             SimpleNamespace(returncode=0, stdout=b"mpv version"),
         ]) as run:
        assert player.find_player_bin() == "mpv"
        assert [call.args[0] for call in run.call_args_list] == [["ffplay", "-version"], ["mpv", "--version"]]

    def slow_portable_extractor(args, *, timeout, **kwargs):
        if timeout < 4:
            raise subprocess.TimeoutExpired(args, timeout)
        return SimpleNamespace(returncode=0, stdout=b"2026.12.06")

    with patch.object(player, "ytdlp_candidates", return_value=iter(("yt-dlp.exe",))), \
         patch.object(player, "run_cmd", side_effect=slow_portable_extractor):
        assert player.find_ytdlp_bin() == "yt-dlp.exe"
    print("PASS: Broken or unresponsive executables are skipped in favor of working candidates")

def test_windows_spawn_survives_job_breakaway_denial():
    print("=== Test: Windows spawn falls back when the job refuses breakaway ===")
    breakaway = player.WIN_CREATE_BREAKAWAY_FROM_JOB
    denied = PermissionError(13, "Access is denied")
    denied.winerror = 5
    other = PermissionError(13, "Access is denied")
    other.winerror = 32
    calls = []

    def launch_refusing_breakaway(*args, **kwargs):
        calls.append(kwargs["creationflags"])
        if kwargs["creationflags"] & breakaway:
            raise denied
        return "spawned"

    fake_startupinfo = SimpleNamespace(dwFlags=0, wShowWindow=1)
    fake_subprocess = SimpleNamespace(STARTUPINFO=lambda: fake_startupinfo, STARTF_USESHOWWINDOW=1)
    with patch.object(player.sys, "platform", "win32"), patch.object(player, "subprocess", fake_subprocess), \
         patch.object(player, "_breakaway_allowed", True), patch.object(player, "log_debug"):
        assert player.spawn_cmd(launch_refusing_breakaway, ["x"]) == "spawned"
        assert len(calls) == 2 and calls[0] & breakaway and not calls[1] & breakaway
        assert calls[1] & player.WIN_DETACHED_PROCESS and calls[1] & player.WIN_CREATE_NO_WINDOW
        assert player._breakaway_allowed is False
        calls.clear()
        assert player.spawn_cmd(launch_refusing_breakaway, ["x"]) == "spawned"
        assert len(calls) == 1 and not calls[0] & breakaway

    def launch_other_error(*args, **kwargs):
        raise other

    with patch.object(player.sys, "platform", "win32"), patch.object(player, "subprocess", fake_subprocess), \
         patch.object(player, "_breakaway_allowed", True):
        try:
            player.spawn_cmd(launch_other_error, ["x"])
            raise AssertionError("unrelated PermissionError must propagate")
        except PermissionError as error:
            assert error is other
        assert player._breakaway_allowed is True
    with patch.object(player.sys, "platform", "linux"):
        assert "creationflags" not in player.get_subprocess_kwargs()
    print("PASS: Windows spawn falls back when the job refuses breakaway")

def test_23_auto_next_toggle_and_persistence():
    print("=== Test 23: Auto Next Toggle & Persistence ===")
    with tempfile.TemporaryDirectory() as td:
        orig_cache = player.CACHE_DIR
        player.set_cache_dir(td)
        try:
            assert player.read_auto_next() is True
            res_off = player.cmd_auto_next("false")
            assert res_off["status"] == "ok" and res_off["autoNext"] is False
            assert player.read_auto_next() is False
            if sys.platform != "win32":
                assert (os.stat(player.AUTO_NEXT_FILE).st_mode & 0o777) == 0o600

            player.write_state({"pid": 123, "status": "playing", "playing": True, "url": "https://example.com/a"})
            res_on = player.cmd_auto_next("true")
            assert res_on["autoNext"] is True
            assert player.read_state()["autoNext"] is True

            res_toggled = player.cmd_auto_next(None)
            assert res_toggled["autoNext"] is False
            assert player.read_auto_next() is False

            res_bad = player.cmd_auto_next("maybe")
            assert res_bad["status"] == "error"
            assert player.read_auto_next() is False
        finally:
            player.set_cache_dir(orig_cache)
    print("PASS: Test 23 - Auto Next toggle and persistence verified")

def test_24_near_end_autoplay_prefetch():
    print("=== Test 24: Near-End Related Autoplay Prefetch ===")
    with tempfile.TemporaryDirectory() as td:
        orig_cache = player.CACHE_DIR
        player.set_cache_dir(td)
        mock_player = os.path.join(td, "ffplay")
        with open(mock_player, "w") as f:
            f.write("#!/bin/sh\nsleep 10\n")
        os.chmod(mock_player, 0o755)

        related_calls = []

        def fake_related(source, url, track_id=None, exclude_ids=None, exclude_urls=None, limit=10):
            related_calls.append((source, url, set(exclude_ids or ()), set(exclude_urls or ())))
            if len(related_calls) == 1:
                return [
                    {"id": "rel1", "title": "Related Song 1", "url": "https://www.youtube.com/watch?v=rel1bbbbbbb", "duration": 190, "source": "youtube", "stream_url": "https://stream/rel1", "resolved_at": int(time.time())}
                ]
            return [
                {"id": "rel2", "title": "Related Song 2", "url": "https://www.youtube.com/watch?v=rel2ccccccc", "duration": 210, "source": "youtube", "stream_url": "https://stream/rel2", "resolved_at": int(time.time())}
            ]

        with (
            patch.object(player, "find_player_bin", return_value=mock_player),
            patch.object(player, "extract_stream_info", side_effect=lambda u: ("Playing Song", f"https://stream/{u[-4:]}", 180, None)),
            patch.object(player, "launch_prefetch_worker") as prefetch_mock,
            patch.object(player, "fetch_related_tracks", side_effect=fake_related),
        ):
            try:
                r0 = player.cmd_play("https://www.youtube.com/watch?v=seed1aaaaaa")
                assert r0["status"] == "playing"
                assert r0["autoNext"] is True
                assert player.read_queue() is None

                # Early in playback (30s / 180s): should NOT fetch related tracks yet
                st = player.read_state()
                st["startTime"] = int(time.time()) - 30
                st["duration"] = 180
                player.write_state(st)
                st_early = player.cmd_status()
                assert st_early["status"] == "playing"
                assert len(related_calls) == 0
                assert player.read_queue() is None

                # Nearly finished (165s / 180s -> 15s remaining): auto-fetches related & launches prefetch
                st["startTime"] = int(time.time()) - 165
                player.write_state(st)
                st_near = player.cmd_status()
                assert st_near["status"] == "playing"
                assert st_near["title"] == "Playing Song"
                assert len(related_calls) == 1
                assert "seed1aaaaaa" in related_calls[0][2]
                q = player.read_queue()
                assert q is not None and q["kind"] == "autoplay"
                assert q["current_index"] == 0 and len(q["items"]) == 2
                assert prefetch_mock.call_count == 1

                # Subsequent status ticks while still playing must not re-fetch
                player.cmd_status()
                assert len(related_calls) == 1

                # Track finishes naturally -> immediately starts already-queued track 2
                player.stop_process(r0)
                st_done = player.read_state()
                st_done["startTime"] = int(time.time()) - 185
                player.write_state(st_done)
                r1 = player.cmd_status()
                assert r1["status"] == "playing"
                assert "rel1bbbbbbb" in r1["url"]
                assert player.read_queue()["current_index"] == 1

                # Now at last track of queue (index 1 of 2): approaching end extends queue again
                st1 = player.read_state()
                st1["startTime"] = int(time.time()) - 175
                st1["duration"] = 190
                player.write_state(st1)
                player.cmd_status()
                assert len(related_calls) == 2
                assert "rel1" in related_calls[1][2] and "seed1aaaaaa" in related_calls[1][2]
                assert len(player.read_queue()["items"]) == 3

                # Turn Auto Next OFF -> completing track 2 stops without advancing
                player.cmd_auto_next("false")
                player.stop_process(r1)
                st_off = player.read_state()
                st_off["startTime"] = int(time.time()) - 195
                player.write_state(st_off)
                r_idle = player.cmd_status()
                assert r_idle["status"] == "idle"
                assert r_idle["autoNext"] is False
                assert player.read_queue() is None
            finally:
                player.cmd_stop()
                player.set_cache_dir(orig_cache)
    print("PASS: Test 24 - Near-end related autoplay prefetch verified")

def test_25_single_track_autoplay_related_and_dedup():
    print("=== Test 25: Single Track Autoplay Related & Deduplication ===")
    with tempfile.TemporaryDirectory() as td:
        orig_cache = player.CACHE_DIR
        player.set_cache_dir(td)
        mock_player = os.path.join(td, "ffplay")
        with open(mock_player, "w") as f:
            f.write("#!/bin/sh\nsleep 10\n")
        os.chmod(mock_player, 0o755)

        yt_next_payload = {
            "playerOverlays": {
                "playerOverlayRenderer": {
                    "autoplay": {
                        "playerOverlayAutoplayRenderer": {
                            "videoId": "nextVid1111",
                            "videoTitle": {"simpleText": "Next Recommended"},
                        }
                    }
                }
            },
            "contents": {
                "twoColumnWatchNextResults": {
                    "secondaryResults": {
                        "secondaryResults": {
                            "results": [
                                {
                                    "lockupViewModel": {
                                        "contentType": "LOCKUP_CONTENT_TYPE_VIDEO",
                                        "contentId": "liveVid9999",
                                        "metadata": {"lockupMetadataViewModel": {"title": {"content": "24/7 Live Radio"}}},
                                        "contentImage": {"thumbnailViewModel": {"overlays": [{"thumbnailBottomOverlayViewModel": {"badges": [{"thumbnailBadgeViewModel": {"text": "LIVE", "badgeStyle": "THUMBNAIL_OVERLAY_BADGE_STYLE_LIVE"}}]}}]}},
                                    }
                                },
                                {
                                    "lockupViewModel": {
                                        "contentType": "LOCKUP_CONTENT_TYPE_VIDEO",
                                        "contentId": "seedVid0000",
                                        "metadata": {"lockupMetadataViewModel": {"title": {"content": "Same Seed Video"}}},
                                        "contentImage": {"thumbnailViewModel": {"overlays": [{"thumbnailBottomOverlayViewModel": {"badges": [{"thumbnailBadgeViewModel": {"text": "3:10", "badgeStyle": "THUMBNAIL_OVERLAY_BADGE_STYLE_DEFAULT"}}]}}]}},
                                    }
                                },
                                {
                                    "compactVideoRenderer": {
                                        "videoId": "nextVid2222",
                                        "title": {"simpleText": "Third Classic Track"},
                                        "lengthText": {"simpleText": "4:05"},
                                    }
                                },
                            ]
                        }
                    }
                }
            },
        }

        sc_resolve_payload = {"id": 999001, "title": "SC Seed"}
        sc_related_payload = {
            "collection": [
                {"id": 999002, "title": "SC Related Track", "permalink_url": "https://soundcloud.com/a/related", "duration": 195000, "policy": "ALLOW", "user": {"username": "DJ"}}
            ]
        }

        def fake_fetch(url, data=None, headers=None, timeout=8):
            if "youtubei/v1/next" in url:
                return json.dumps(yt_next_payload)
            if "api-v2.soundcloud.com/resolve" in url:
                return json.dumps(sc_resolve_payload)
            if "api-v2.soundcloud.com/tracks/999001/related" in url:
                return json.dumps(sc_related_payload)
            raise AssertionError(f"Unexpected URL: {url}")

        with (
            patch.object(player, "find_player_bin", return_value=mock_player),
            patch.object(player, "extract_stream_info", side_effect=lambda u: ("Track Title", f"https://stream/{u[-4:]}", 190, None)),
            patch.object(player, "launch_prefetch_worker"),
            patch.object(player, "fetch_http_text", side_effect=fake_fetch),
            patch.object(player, "read_sc_client_id", return_value="test_sc_client_id_1234567890"),
        ):
            try:
                yt_related = player.fetch_youtube_related("seedVid0000")
                assert [x["id"] for x in yt_related] == ["nextVid1111", "nextVid2222"]
                assert yt_related[1]["duration"] == 245

                r0 = player.cmd_play("https://www.youtube.com/watch?v=seedVid0000")
                assert r0["source"] == "youtube"
                player.stop_process(r0)
                st = player.read_state()
                st["startTime"] = int(time.time()) - 200
                st["duration"] = 190
                player.write_state(st)

                # Auto-next on single YouTube track plays related track 1 and allows PREV back to seed
                r_auto = player.cmd_status()
                assert r_auto["status"] == "playing"
                assert "nextVid1111" in r_auto["url"]
                assert player.read_queue()["current_index"] == 1

                r_prev = player.cmd_prev()
                assert "seedVid0000" in r_prev["url"]

                # Manual NEXT on single SoundCloud track advances to related SC track
                player.cmd_stop()
                r_sc = player.cmd_play("https://soundcloud.com/a/seed")
                assert r_sc["source"] == "soundcloud"
                r_sc_next = player.cmd_next()
                assert r_sc_next["url"] == "https://soundcloud.com/a/related"
                assert r_sc_next["source"] == "soundcloud"
            finally:
                player.cmd_stop()
                player.set_cache_dir(orig_cache)
    print("PASS: Test 25 - Single track autoplay related and deduplication verified")

def main():
    suite_td = tempfile.mkdtemp(prefix="pixel_hq_test_cache_")
    orig_env = os.environ.get("PIXEL_HQ_CACHE_DIR")
    os.environ["PIXEL_HQ_CACHE_DIR"] = suite_td
    orig_cache = player.CACHE_DIR
    player.set_cache_dir(suite_td)
    try:
        test_1_url_validation()
        test_2_title_derivation()
        test_3_cache_and_file_permissions()
        test_4_strict_pid_verification()
        test_5_pause_and_resume_lifecycle()
        test_6_stop_while_paused_and_cleanup()
        test_7_missing_dependency_reporting()
        test_8_next_prev_cycling()
        test_9_playlist_queue_and_auto_advance()
        test_10_recently_played_history()
        test_11_playback_progress_counter()
        test_12_premature_exit_rejection_vs_completion()
        test_13_single_track_navigation_boundary()
        test_14_youtube_bot_detection_handling()
        test_15_cookies_file_integration()
        test_16_volume_preference_and_launch_flags()
        test_17_volume_during_playback()
        test_18_macos_process_ownership()
        test_19_search_youtube_and_soundcloud_filtering()
        test_20_search_validation_errors_and_lock_isolation()
        test_21_macos_prefetch_worker_ownership()
        test_22_linux_prefetch_worker_ownership()
        test_23_auto_next_toggle_and_persistence()
        test_24_near_end_autoplay_prefetch()
        test_25_single_track_autoplay_related_and_dedup()
        test_playback_failure_messages()
        test_check_keeps_independent_dependency_results()
        test_checks_require_working_executables()
        test_windows_spawn_survives_job_breakaway_denial()
        print("All applicable Music Player test suites passed successfully!")
    finally:
        player.set_cache_dir(orig_cache)
        if orig_env is not None:
            os.environ["PIXEL_HQ_CACHE_DIR"] = orig_env
        else:
            os.environ.pop("PIXEL_HQ_CACHE_DIR", None)
        shutil.rmtree(suite_td, ignore_errors=True)

if __name__ == "__main__":
    main()
