"""Qué sistema operativo corre la app (una sola fuente de verdad).

La TUI funciona en Linux (cualquier distro o marca) y, en modo solo lectura, en
Windows. Los lectores de /proc y /sys son de Linux; en Windows se usan los de
winsys.py. Nada aquí lanza procesos ni toca hardware.
"""

import sys

IS_WINDOWS = sys.platform == "win32"
IS_LINUX = sys.platform.startswith("linux")
