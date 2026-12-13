#!/usr/bin/env python3
"""Runs the TUI through a real pty and waits for it to paint its main screen.

`script(1)` gives the child a zero-sized terminal on CI, which makes opentui paint nothing, so the smoke test uses a
real pty with an explicit window size instead. Exits 0 when the main screen renders, 1 when it does not, 2 on SIGILL.
"""
import fcntl
import os
import pty
import re
import select
import signal
import struct
import sys
import termios
import time

if len(sys.argv) < 4:
    print("usage: tui-pty.py <qemu> <cpu> <binary> [ld-prefix]", file=sys.stderr)
    sys.exit(2)

qemu, cpu, binary = sys.argv[1], sys.argv[2], sys.argv[3]
ld_prefix = sys.argv[4] if len(sys.argv) > 4 else None
argv = [qemu]
if ld_prefix:
    argv += ["-L", ld_prefix]
argv += ["-cpu", cpu, binary, "--standalone"]

env = dict(os.environ)
# Test-home mode changes how the CLI renders; the TUI needs a normal interactive environment.
env.pop("OPENCODE_TEST_HOME", None)
env["TERM"] = "xterm-256color"
env["COLORTERM"] = "truecolor"
env["LINES"] = "40"
env["COLUMNS"] = "120"

pid, fd = pty.fork()
if pid == 0:
    try:
        os.chdir(env.get("LEGACY_TUI_CWD", os.getcwd()))
        os.execvpe(argv[0], argv, env)
    except BaseException as error:  # noqa: BLE001 - last resort before exec
        os.write(2, f"exec failed: {error}\n".encode())
        os._exit(127)

# The child's terminal starts at 0x0 when stdin is a pipe; give opentui a real size.
fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", 40, 120, 0, 0))

pattern = re.compile(r"Ask anything|shift\+tab|ctrl\+p commands")
deadline = time.time() + 150
buffer = b""
rendered = False
while time.time() < deadline:
    readable, _, _ = select.select([fd], [], [], 0.5)
    if readable:
        try:
            chunk = os.read(fd, 65536)
        except OSError:
            break
        if not chunk:
            break
        buffer += chunk
        text = buffer.decode("utf-8", "replace")
        if re.search(r"Illegal instruction|SIGILL|signal 4", text):
            os.kill(pid, signal.SIGKILL)
            os.waitpid(pid, 0)
            print("illegal instruction while rendering the TUI", file=sys.stderr)
            print(text[-4000:], file=sys.stderr)
            sys.exit(2)
        if pattern.search(re.sub(r"\x1b\[[0-9;?]*[a-zA-Z]", "", text)):
            rendered = True
            break

try:
    if rendered:
        os.kill(pid, signal.SIGTERM)
        try:
            os.kill(pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
    else:
        os.kill(pid, signal.SIGKILL)
    os.waitpid(pid, 0)
except ProcessLookupError:
    pass

if not rendered:
    print(f"TUI did not paint its main screen ({len(buffer)} bytes captured)", file=sys.stderr)
    print(re.sub(r"\x1b\[[0-9;?]*[a-zA-Z]", "", buffer.decode("utf-8", "replace"))[-4000:], file=sys.stderr)
    sys.exit(1)
