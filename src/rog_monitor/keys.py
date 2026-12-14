"""Non-blocking single-key reader for the terminal (POSIX termios or Windows msvcrt)."""

import os
import select
import time
import sys

try:
    import termios
    import tty
except ImportError:  # non-POSIX fallback
    termios = None

try:
    import msvcrt  # Windows: console without termios
except ImportError:
    msvcrt = None

ESC = "\x1b"  # tecla Esc (ESC solitario) tal como la entrega KeyReader.get()
_ESC_BYTE = 0x1B
# Named keys the settings mode uses. Arrows come as CSI (ESC [ A) or, in application
# cursor mode, SS3 (ESC O A); any other sequence (mouse, F-keys, modifiers) is dropped.
ENTER, UP, DOWN, RIGHT, LEFT = "ENTER", "UP", "DOWN", "RIGHT", "LEFT"
MOUSE_ON = "\x1b[?1000h\x1b[?1006h"  # button presses + wheel, SGR coordinates
MOUSE_OFF = "\x1b[?1006l\x1b[?1000l"
_ARROWS = {ord("A"): UP, ord("B"): DOWN, ord("C"): RIGHT, ord("D"): LEFT}


MOUSE = "MOUSE:"  # prefix of the mouse events get() returns: MOUSE:<kind>:<x>:<y>, 0-based
_MOUSE_KINDS = {0: "click", 2: "right", 64: "up", 65: "down"}  # SGR button codes


def mouse_event(key: str) -> tuple[str, int, int] | None:
    """("click" | "right" | "up" | "down", x, y) for a MOUSE: key, None for any other key."""
    if not key.startswith(MOUSE):
        return None
    try:
        _, kind, x, y = key.split(":")
        return kind, int(x), int(y)
    except ValueError:
        return None


def _sgr_mouse(params: bytes, press: bool) -> str | None:
    """SGR report ESC [ < b ; x ; y M (press) / m (release). Only presses of the left and
    right buttons and the wheel count; drags, releases and other buttons are dropped."""
    try:
        b, x, y = (int(p) for p in params.decode("ascii").split(";"))
    except ValueError:
        return None
    kind = _MOUSE_KINDS.get(b)  # modifier bits (Shift, Alt, Ctrl, motion) give other codes
    if kind is None or not press:
        return None
    return f"{MOUSE}{kind}:{x - 1}:{y - 1}"


def _parse(buf: bytes) -> tuple[list[str], bytes]:
    """Separa `buf` en teclas imprimibles. Las flechas salen como UP/DOWN/LEFT/RIGHT y los
    clics y la rueda del ratón (SGR) como MOUSE:...; el resto de secuencias de escape
    (CSI, ratón X10, SS3, Alt+tecla, ESC solitario) se descarta entera.
    Devuelve (teclas, resto_incompleto)."""
    keys: list[str] = []
    i, n = 0, len(buf)
    while i < n:
        b = buf[i]
        if b != _ESC_BYTE:
            if 0x20 <= b < 0x7F:  # sólo ASCII imprimible; el resto se ignora
                keys.append(chr(b))
            elif b in (0x0A, 0x0D):  # Enter (cbreak turns CR into LF; msvcrt gives CR)
                keys.append(ENTER)
            i += 1
            continue
        if i + 1 >= n:
            return keys, buf[i:]  # ESC al final: ¿solitario o inicio de secuencia?
        nxt = buf[i + 1]
        if nxt == ord("["):
            if i + 2 >= n:
                return keys, buf[i:]
            if buf[i + 2] == ord("M"):  # ratón X10: ESC [ M + 3 bytes
                if i + 6 > n:
                    return keys, buf[i:]
                i += 6
                continue
            j = i + 2  # CSI: parámetros 0x30-0x3F, intermedios 0x20-0x2F, final 0x40-0x7E
            while j < n and 0x20 <= buf[j] <= 0x3F:
                j += 1
            if j >= n:
                return keys, buf[i:]
            if j == i + 2 and buf[j] in _ARROWS:  # bare arrow: ESC [ A..D, no parameters
                keys.append(_ARROWS[buf[j]])
            elif buf[i + 2] == ord("<") and buf[j] in (ord("M"), ord("m")):
                mouse = _sgr_mouse(buf[i + 3:j], buf[j] == ord("M"))
                if mouse:
                    keys.append(mouse)
            i = j + 1 if 0x40 <= buf[j] <= 0x7E else j  # malformada: tirar sólo el prefijo
        elif nxt == ord("O"):  # SS3: ESC O x
            if i + 3 > n:
                return keys, buf[i:]
            if buf[i + 2] in _ARROWS:
                keys.append(_ARROWS[buf[i + 2]])
            i += 3
        elif nxt == _ESC_BYTE:
            i += 1  # ESC suelto seguido de otra secuencia
        else:
            i += 2  # Alt+tecla
    return keys, b""


_WIN_SPECIAL = ("\x00", "\xe0")  # prefix of arrows/F1-F12 in msvcrt.getwch()


def _win_bytes(chars: str) -> bytes:
    """Characters read with msvcrt -> bytes for _parse(). Special keys
    (prefix \\x00 or \\xe0 + code) are dropped whole; Ctrl-C comes out as
    KeyboardInterrupt just like on POSIX; non-ASCII input is ignored."""
    out = bytearray()
    i = 0
    while i < len(chars):
        ch = chars[i]
        if ch in _WIN_SPECIAL:  # the settings mode also takes j/k and -/+ for these
            i += 2
            continue
        if ch == "\x03":
            raise KeyboardInterrupt
        if ord(ch) < 0x80:
            out.append(ord(ch))
        i += 1
    return bytes(out)


class KeyReader:
    def __init__(self, fd: int | None = None, mouse: bool = False):
        self.fd = fd  # None -> stdin; se resuelve en __enter__
        self.mouse = mouse  # report clicks and the wheel (POSIX terminals only)
        self._mouse_on = False
        self._saved = None
        self._queue: list[str] = []
        self._win = False  # True: reading through msvcrt (Windows)

    def __enter__(self):
        if msvcrt is not None and termios is None:
            # Windows: msvcrt reads the console without echo or Enter; there is no mode to restore
            self._win = sys.stdin is not None and sys.stdin.isatty()
            self.fd = None
            return self
        if termios is not None:
            fd = sys.stdin.fileno() if self.fd is None else self.fd
            if os.isatty(fd):
                self.fd = fd
                self._saved = termios.tcgetattr(fd)
                tty.setcbreak(fd)
                # Mouse like btop: clicks and the wheel come as SGR reports (1006), which
                # _parse() turns into MOUSE: keys. Shift+drag still selects text.
                if self.mouse and sys.stdout is not None and sys.stdout.isatty():
                    sys.stdout.write(MOUSE_ON)
                    sys.stdout.flush()
                    self._mouse_on = True
                return self
        self.fd = None
        return self

    def __exit__(self, *exc):
        if self._mouse_on:
            try:
                sys.stdout.write(MOUSE_OFF)
                sys.stdout.flush()
            except (OSError, ValueError):
                pass
            self._mouse_on = False
        if self._saved is not None:
            termios.tcsetattr(self.fd, termios.TCSADRAIN, self._saved)
            self._saved = None
        return False

    def _read(self, timeout: float) -> bytes:
        # os.read sobre el fd: sin el buffer de sys.stdin que escondía bytes a select()
        try:
            if not select.select([self.fd], [], [], timeout)[0]:
                return b""
            return os.read(self.fd, 1024)
        except (OSError, ValueError):  # closed or invalid fd (TUI-11): no key
            return b""

    def _win_read(self, timeout: float) -> bytes:
        """Waits up to `timeout` s for keys and reads them all (without blocking)."""
        end = time.monotonic() + timeout
        while not msvcrt.kbhit():
            left = end - time.monotonic()
            if left <= 0:
                return b""
            time.sleep(min(0.02, left))
        chars = []
        while msvcrt.kbhit() and len(chars) < 1024:
            chars.append(msvcrt.getwch())
        return _win_bytes("".join(chars))

    def get(self, timeout: float = 0.0) -> str | None:
        if self._win:
            if not self._queue:
                keys, rest = _parse(self._win_read(timeout))
                if rest:  # lone ESC or split VT sequence: wait a moment longer
                    more = self._win_read(0.05)
                    more_keys, rest = _parse(rest + more)
                    keys += more_keys
                    if rest == b"\x1b":
                        keys.append(ESC)
                self._queue = keys
            return self._queue.pop(0) if self._queue else None
        if self.fd is None:
            # sin TTY no hay teclas: respetar el timeout (si no, el bucle de la TUI gira al 100 %)
            time.sleep(timeout)
            return None
        if not self._queue:
            chunk = self._read(timeout)
            keys, rest = _parse(chunk)
            for _ in range(3):  # secuencia partida entre lecturas: esperar el resto
                if not rest:
                    break
                more = self._read(0.05)
                if not more:
                    if rest == b"\x1b":
                        keys.append(ESC)  # ESC solitario = tecla Esc; secuencia truncada: se descarta
                    break
                more_keys, rest = _parse(rest + more)
                keys += more_keys
            self._queue = keys
        return self._queue.pop(0) if self._queue else None
