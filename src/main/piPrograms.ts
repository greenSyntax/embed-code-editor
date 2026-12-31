// Python that runs on the Raspberry Pi. It is sent as part of a fixed command, and everything that
// changes goes in as JSON on its input, so names and passwords never become part of a command.
// The code must not contain a single quote.

const command = (code: string): string => `python3 -c '${code}'`

/** Lets this app's key sign in, and tells which model this is. */
export const SETUP = command(`
import json, os, sys
job = json.loads(sys.stdin.readline())
folder = os.path.join(os.path.expanduser("~"), ".ssh")
os.makedirs(folder, mode=0o700, exist_ok=True)
path = os.path.join(folder, "authorized_keys")
try:
    with open(path) as file:
        text = file.read()
except FileNotFoundError:
    text = ""
if job["key"] not in text.splitlines():
    with open(path, "a") as file:
        file.write(("" if text == "" or text.endswith("\\n") else "\\n") + job["key"] + "\\n")
    os.chmod(path, 0o600)
try:
    with open("/proc/device-tree/model") as file:
        model = file.read().strip("\\0\\n ")
except OSError:
    model = ""
print(json.dumps({"model": model}))
`)

/** Takes a sign-in key back out. */
export const FORGET = command(`
import json, os, sys
job = json.loads(sys.stdin.readline())
path = os.path.join(os.path.expanduser("~"), ".ssh", "authorized_keys")
with open(path) as file:
    lines = file.read().splitlines()
with open(path, "w") as file:
    file.writelines(line + "\\n" for line in lines if line != job["key"])
`)

/**
 * Saves the project's files on the Pi and runs one of them. When its input closes, because Stop was
 * pressed or the connection is gone, it interrupts the program as Control+C would, so that the
 * program can switch its pins off. After three seconds it ends it.
 */
export const RUN = command(`
import base64, json, os, signal, subprocess, sys, threading, time
job = json.loads(sys.stdin.buffer.readline())
root = os.path.join(os.path.expanduser("~"), "embed", job["name"])
os.makedirs(root, exist_ok=True)
os.chdir(root)
record = ".embed-files.json"
try:
    with open(record) as file:
        before = json.load(file)
except (OSError, ValueError):
    before = []
for path in set(before) - set(job["files"]):
    try:
        os.remove(path)
    except OSError:
        pass
for path, data in job["files"].items():
    if os.path.dirname(path):
        os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "wb") as file:
        file.write(base64.b64decode(data))
with open(record, "w") as file:
    json.dump(sorted(job["files"]), file)
child = subprocess.Popen([sys.executable, "-u", job["main"]], stdin=subprocess.DEVNULL, stderr=subprocess.STDOUT, start_new_session=True)
stopping = False
def send(number):
    try:
        os.killpg(child.pid, number)
    except OSError:
        pass
def watch():
    global stopping
    while os.read(0, 4096):
        pass
    stopping = True
    send(signal.SIGINT)
    time.sleep(3)
    send(signal.SIGKILL)
threading.Thread(target=watch, daemon=True).start()
print("started", file=sys.stderr, flush=True)
code = child.wait()
if stopping:
    send(signal.SIGKILL)
os._exit(code if code >= 0 else 128 - code)
`)
