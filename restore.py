"""Remembers which Claude Code chats are open, so closed ones can be reopened after a restart."""
import glob, json, os, shutil, subprocess, sys, threading, time

HERE = os.path.dirname(os.path.abspath(__file__))
STORE = os.path.join(HERE, "open-sessions.json")
CLAUDE = os.path.expanduser("~/.claude")
# Windows Terminal from inside WSL: the path comes from the Windows user's own folder.
WT = next(iter(glob.glob("/mnt/c/Users/*/AppData/Local/Microsoft/WindowsApps/wt.exe")), "wt.exe")
# Reopening chats opens Windows Terminal tabs, so it works in WSL and on Windows; elsewhere the list stays empty.
WINDOWS = sys.platform == "win32"
ENABLED = WINDOWS or bool(os.environ.get("WSL_DISTRO_NAME"))
EVERY, KEEP = 15, 7 * 24 * 3600
lock = threading.Lock()

def win_start(pid):
    """Creation time of a Windows process as a number (what Claude saves as procStart), or None if it isn't running."""
    import ctypes
    from ctypes import wintypes
    k = ctypes.windll.kernel32
    k.OpenProcess.restype = wintypes.HANDLE
    h = k.OpenProcess(0x1000, False, pid)  # query-limited-information
    if not h:
        return None
    try:
        t = [wintypes.FILETIME() for _ in range(4)]
        if not k.GetProcessTimes(h, *(ctypes.byref(x) for x in t)):
            return None
        return (t[0].dwHighDateTime << 32) | t[0].dwLowDateTime
    finally:
        k.CloseHandle(h)

def live_windows():
    found = []
    for f in glob.glob(os.path.join(CLAUDE, "sessions", "*.json")):
        try:
            s = json.load(open(f))
            start = win_start(s["pid"])
            if s.get("kind") != "interactive" or start is None or str(start) != str(s["procStart"]):
                continue
            # shortcut: --chrome can't be read from a Windows process cheaply, so chats reopen without it
            found.append({"id": s["sessionId"], "proc": f'{s["pid"]}:{start}', "cwd": s["cwd"],
                          "name": s.get("name") or "", "chrome": False})
        except (OSError, ValueError, KeyError):
            continue
    return found

def live():
    """Interactive chats whose process is running right now."""
    if WINDOWS:
        return live_windows()
    found = []
    for f in glob.glob(os.path.join(CLAUDE, "sessions", "*.json")):
        try:
            s = json.load(open(f))
            pid = s["pid"]
            # field 22 of stat is the start time; it stops a reused pid looking alive
            start = open(f"/proc/{pid}/stat").read().rsplit(")", 1)[1].split()[19]
            if s.get("kind") != "interactive" or start != str(s["procStart"]):
                continue
            args = open(f"/proc/{pid}/cmdline").read().split("\0")
            found.append({"id": s["sessionId"], "proc": f"{pid}:{start}", "cwd": s["cwd"],
                          "name": s.get("name") or "", "chrome": "--chrome" in args})
        except (OSError, ValueError, KeyError, IndexError):
            continue  # exited while we were reading it
    return found

def merge(saved, running, now):
    procs = {s["proc"] for s in running}
    ids = {s["id"] for s in running}
    # same process under a new id means /clear or /resume, not a closed chat
    out = {i: s for i, s in saved.items()
           if now - s["seen"] < KEEP and (i in ids or s["proc"] not in procs)}
    for s in running:
        out[s["id"]] = {**s, "seen": now}
    return out

def update():
    with lock:
        try:
            saved = json.load(open(STORE))
        except (OSError, ValueError):
            saved = {}
        running = live()
        saved = merge(saved, running, time.time())
        with open(STORE + ".tmp", "w") as f:
            json.dump(saved, f)
            f.flush(); os.fsync(f.fileno())
        os.replace(STORE + ".tmp", STORE)
        return saved, {s["id"] for s in running}

def closed():
    """Closed chats, newest first. Ones that closed together share a group number."""
    if not ENABLED:
        return []
    saved, running = update()
    rows = sorted((s for i, s in saved.items() if i not in running
                   and glob.glob(os.path.join(CLAUDE, "projects", "*", i + ".jsonl"))),
                  key=lambda s: -s["seen"])
    group, last, out = 0, None, []
    for s in rows:
        if last is not None and last - s["seen"] > 45:
            group += 1
        last = s["seen"]
        out.append({"id": s["id"], "name": s["name"], "cwd": s["cwd"], "seen": s["seen"], "group": group})
    return out

def command(s):
    if WINDOWS:
        cmd = [shutil.which("wt") or "wt.exe", "-w", "0", "new-tab", "--title", (s["name"] or "Claude").replace(";", " "),
               "-d", s["cwd"].replace(";", "\\;"), shutil.which("claude") or "claude", "--resume", s["id"]]
        return cmd + (["--chrome"] if s["chrome"] else [])
    # wt treats ";" as "next command", so nothing passed to it may contain one
    cmd = [WT, "-w", "0", "new-tab", "--title", (s["name"] or "Claude").replace(";", " "),
           "wsl.exe", "-d", os.environ.get("WSL_DISTRO_NAME", "Ubuntu"), "--cd", s["cwd"].replace(";", "\\;"),
           "--exec", "bash", "-lic", 'exec "$HOME/.local/bin/claude" "$@"', "claude", "--resume", s["id"]]
    return cmd + (["--chrome"] if s["chrome"] else [])

def reopen(ids):
    """Only chats on our own closed list can be opened. Returns how many were."""
    if not ENABLED:
        return 0
    ok = {s["id"] for s in closed()} & set(ids)
    saved, _ = update()
    for i in ok:
        subprocess.run(command(saved[i]), timeout=30, check=True)
        time.sleep(0.5)
    return len(ok)

def watch():
    if not ENABLED:
        return
    while True:
        try:
            update()
        except Exception as e:
            print("session tracking failed:", e, flush=True)
        time.sleep(EVERY)
