"""Which operating system the app runs on (a single source of truth).

The TUI works on Linux (any distro or brand) and, in read-only mode, on
Windows. The /proc and /sys readers are Linux-only; on Windows the ones in
winsys.py are used. Nothing here starts processes or touches hardware.
"""

import sys

IS_WINDOWS = sys.platform == "win32"
IS_LINUX = sys.platform.startswith("linux")
