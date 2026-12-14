"""Update offer for the TUI: on start, if the git checkout is behind its upstream,
the TUI asks once "update now / skip this version / later" with a few lines of
what is new.

Only a git checkout (scripts/install.sh) can update itself; a copied folder, a
portable build or a checkout with no upstream is left alone. Nothing here runs
as root, and nothing changes until the user presses the update key: the check
is a `git fetch` in a background thread, and the update is the same
`git pull --ff-only` + `pip install -r requirements.txt` as the desktop
app's Update button.
"""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
from pathlib import Path

from .config import CONFIG_DIR, write_atomic
from .osinfo import IS_WINDOWS

REPO_ROOT = Path(__file__).resolve().parents[2]
SKIP_FILE = CONFIG_DIR / "update-skip.json"
MAX_NOTES = 3
NOTE_WIDTH = 90

_PREFIX = re.compile(r"^[a-z]+(\([^)]*\))?!?:\s*", re.IGNORECASE)


def _git_env() -> dict:
    env = dict(os.environ)
    env["GIT_TERMINAL_PROMPT"] = "0"   # never wait on a password prompt
    env["GIT_ASKPASS"] = ""
    env["LC_ALL"] = "C"
    return env


def _git(root: Path, args: list[str], timeout: float) -> subprocess.CompletedProcess | None:
    git = shutil.which("git")
    if not git:
        return None
    try:
        return subprocess.run([git, "-C", str(root), *args], capture_output=True, text=True,
                              timeout=timeout, env=_git_env(), stdin=subprocess.DEVNULL)
    except (OSError, subprocess.SubprocessError):
        return None


def _out(res) -> str | None:
    return res.stdout.strip() if res is not None and res.returncode == 0 else None


def note_line(subject: str) -> str:
    """'feat(disk): yours vs system' -> 'Yours vs system' (no type prefix, one line)."""
    text = _PREFIX.sub("", subject.strip()).strip()
    if not text:
        return ""
    text = text[0].upper() + text[1:]
    return text if len(text) <= NOTE_WIDTH else text[:NOTE_WIDTH - 1].rstrip() + "…"


_INTERNAL = {"test", "tests", "ci", "chore", "build", "style", "refactor", "docs"}


def user_facing(subject: str) -> bool:
    """feat/fix/perf (or no type) first; tests, CI and chores only fill the gaps."""
    m = re.match(r"^([a-z]+)(\([^)]*\))?!?:", subject.strip(), re.IGNORECASE)
    return not m or m.group(1).lower() not in _INTERNAL


def is_checkout(root: Path = REPO_ROOT) -> bool:
    from . import PORTABLE
    if PORTABLE:  # the portable .pyz never updates itself, even if it sits in a clone
        return False
    return (root / ".git").exists()


FALLBACK_BRANCH = "master"
_BRANCH = re.compile(r"^[A-Za-z0-9._][A-Za-z0-9._/-]*$")


def main_branch(root: Path = REPO_ROOT) -> str:
    """GitHub's main branch (origin/HEAD), not the branch this copy happens to track:
    a clone left on an old feature branch would otherwise never see an update.
    Same rule as desktop/update-plan.js and the Tauri shell."""
    args = ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"]
    ref = _out(_git(root, args, 10))
    if not ref:
        _git(root, ["remote", "set-head", "origin", "--auto"], 30)
        ref = _out(_git(root, args, 10))
    name = ref[len("origin/"):] if ref and ref.startswith("origin/") else ""
    return name if _BRANCH.match(name) and ".." not in name else FALLBACK_BRANCH


def check(root: Path = REPO_ROOT, fetch_timeout: float = 30.0) -> dict | None:
    """What is new upstream, or None (nothing new, no git, no upstream, offline).

    {"sha": upstream commit, "behind": commits, "version": upstream VERSION,
     "local_version": this VERSION, "notes": up to 3 lines}
    """
    if not is_checkout(root):
        return None
    if _git(root, ["fetch", "--quiet", "origin"], fetch_timeout) is None:
        return None
    target = "origin/" + main_branch(root)
    sha = _out(_git(root, ["rev-parse", target], 10))
    behind = _out(_git(root, ["rev-list", "--count", f"HEAD..{target}"], 10))
    if not sha or not behind or not behind.isdigit() or int(behind) == 0:
        return None
    subjects = _out(_git(root, ["log", "--no-merges", "--format=%s", "-20",
                                f"HEAD..{target}"], 10)) or ""
    notes: list[str] = []
    for subject in sorted(subjects.splitlines(), key=lambda s: not user_facing(s)):  # stable
        line = note_line(subject)
        if line and line not in notes:
            notes.append(line)
        if len(notes) == MAX_NOTES:
            break
    try:
        local_version = (root / "VERSION").read_text(encoding="utf-8").strip()
    except OSError:
        local_version = None
    return {
        "sha": sha,
        "behind": int(behind),
        "version": _out(_git(root, ["show", f"{target}:VERSION"], 10)) or local_version,
        "local_version": local_version,
        "notes": notes,
    }


def skipped_sha(path: Path = SKIP_FILE) -> str | None:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    sha = data.get("sha") if isinstance(data, dict) else None
    return sha if isinstance(sha, str) else None


def skip(sha: str, path: Path = SKIP_FILE) -> bool:
    """Remember that this upstream commit was skipped; a newer one is offered again."""
    try:
        write_atomic(path, json.dumps({"sha": sha}) + "\n")
        return True
    except OSError:
        return False


def should_offer(info: dict | None, path: Path = SKIP_FILE) -> bool:
    return bool(info) and info.get("sha") != skipped_sha(path)


def _pip(root: Path) -> Path | None:
    venv = root / ".venv"
    pip = venv / ("Scripts/pip.exe" if IS_WINDOWS else "bin/pip")
    return pip if pip.exists() else None


def _fail(res, fallback: str) -> dict:
    if res is None:
        return {"ok": False, "err": "git"}
    lines = (res.stderr or res.stdout).strip().splitlines()
    return {"ok": False, "err": lines[-1] if lines else fallback}


def _to_main_branch(root: Path) -> dict:
    """Fast-forward to origin/<main branch>. A copy on another branch moves to it only when
    nothing is lost (no local changes to tracked files, every local commit already there)."""
    fetch = _git(root, ["fetch", "--quiet", "origin"], 120)
    if fetch is None or fetch.returncode != 0:
        return _fail(fetch, "git fetch")
    branch = main_branch(root)
    target = "origin/" + branch
    current = _out(_git(root, ["rev-parse", "--abbrev-ref", "HEAD"], 10)) or ""
    if current != branch:
        dirty = _git(root, ["status", "--porcelain", "--untracked-files=no"], 10)
        if dirty is None or dirty.returncode != 0:
            return _fail(dirty, "git status")
        if dirty.stdout.strip():
            return {"ok": False, "code": "local_changes",
                    "err": f"local changes on {current or 'this branch'}; commit or discard them before moving to {branch}"}
        inside = _git(root, ["merge-base", "--is-ancestor", "HEAD", target], 10)
        if inside is None or inside.returncode != 0:
            return {"ok": False, "code": "diverged",
                    "err": f"this copy is on {current or 'another branch'} with commits that are not in {branch}"}
        local = f"refs/heads/{branch}"
        if _out(_git(root, ["rev-parse", "--verify", "--quiet", local], 10)):
            behind_only = _git(root, ["merge-base", "--is-ancestor", local, target], 10)
            if behind_only is None or behind_only.returncode != 0:
                return {"ok": False, "code": "diverged",
                        "err": f"the local {branch} branch has commits that are not on GitHub"}
        sw = _git(root, ["checkout", "--quiet", branch], 30)
        if sw is None or sw.returncode != 0:
            sw = _git(root, ["checkout", "--quiet", "-b", branch, "--track", target], 30)
        if sw is None or sw.returncode != 0:
            return _fail(sw, "git checkout")
    ff = _git(root, ["merge", "--ff-only", "--quiet", target], 120)
    if ff is None or ff.returncode != 0:
        return _fail(ff, "git merge")
    return {"ok": True, "branch": branch, "switched": current if current != branch else None}


def apply(root: Path = REPO_ROOT) -> dict:
    """Fast-forward to GitHub's main branch, then the Python dependencies. Never touches
    local changes: an update that cannot fast-forward fails and leaves the checkout as it was.

    {"ok": bool, "err": str, "version_changed": bool, "deps": "updated"|"failed"|"skipped"}
    """
    before = (root / "VERSION").read_text(encoding="utf-8").strip() if (root / "VERSION").exists() else ""
    moved = _to_main_branch(root)
    if not moved["ok"]:
        return moved
    deps = "skipped"
    pip = _pip(root)
    if pip is not None and (root / "requirements.txt").exists():
        try:
            res = subprocess.run([str(pip), "install", "--quiet", "--upgrade", "-r",
                                  str(root / "requirements.txt")], capture_output=True,
                                 text=True, timeout=300, stdin=subprocess.DEVNULL)
            deps = "updated" if res.returncode == 0 else "failed"
        except (OSError, subprocess.SubprocessError):
            deps = "failed"
    try:
        after = (root / "VERSION").read_text(encoding="utf-8").strip()
    except OSError:
        after = before
    return {"ok": True, "err": "", "version_changed": after != before, "deps": deps}


LABELS = {
    "upd.title": {"es": "ACTUALIZACIÓN", "en": "UPDATE", "fr": "MISE À JOUR",
                  "it": "AGGIORNAMENTO", "pt": "ATUALIZAÇÃO", "zh": "更新", "ja": "アップデート",
                  "ko": "업데이트"},
    "upd.available": {"es": "Hay una versión nueva ({version}, {n} cambios).",
                      "en": "A new version is available ({version}, {n} changes).",
                      "fr": "Une nouvelle version est disponible ({version}, {n} changements).",
                      "it": "È disponibile una nuova versione ({version}, {n} modifiche).",
                      "pt": "Há uma versão nova ({version}, {n} alterações).",
                      "zh": "有新版本（{version}，{n} 项更改）。",
                      "ja": "新しいバージョンがあります（{version}、変更 {n} 件）。",
                      "ko": "새 버전이 있습니다 ({version}, 변경 {n}개)."},
    "upd.whats_new": {"es": "Lo nuevo:", "en": "What's new:", "fr": "Nouveautés :",
                      "it": "Novità:", "pt": "Novidades:", "zh": "新内容：", "ja": "新機能:",
                      "ko": "새로운 점:"},
    "upd.question": {"es": "¿Actualizar ya?", "en": "Update now?", "fr": "Mettre à jour maintenant ?",
                     "it": "Aggiornare ora?", "pt": "Atualizar agora?", "zh": "现在更新？",
                     "ja": "今すぐ更新しますか？", "ko": "지금 업데이트할까요?"},
    "upd.keys": {"es": "a  actualizar ya   ·   o  omitir esta versión   ·   Esc  más tarde",
                 "en": "a  update now   ·   o  skip this version   ·   Esc  later",
                 "fr": "a  mettre à jour   ·   o  ignorer cette version   ·   Esc  plus tard",
                 "it": "a  aggiorna ora   ·   o  salta questa versione   ·   Esc  più tardi",
                 "pt": "a  atualizar já   ·   o  saltar esta versão   ·   Esc  mais tarde",
                 "zh": "a  立即更新   ·   o  跳过此版本   ·   Esc  稍后",
                 "ja": "a  今すぐ更新   ·   o  このバージョンをスキップ   ·   Esc  後で",
                 "ko": "a  지금 업데이트   ·   o  이 버전 건너뛰기   ·   Esc  나중에"},
    "upd.running": {"es": "Actualizando…", "en": "Updating…", "fr": "Mise à jour…",
                    "it": "Aggiornamento…", "pt": "A atualizar…", "zh": "正在更新…",
                    "ja": "更新中…", "ko": "업데이트 중…"},
    "upd.done": {"es": "Actualizado. Sal (q) y vuelve a abrir monitor para aplicarlo.",
                 "en": "Updated. Quit (q) and open monitor again to apply it.",
                 "fr": "Mis à jour. Quittez (q) et relancez monitor pour l'appliquer.",
                 "it": "Aggiornato. Esci (q) e riapri monitor per applicarlo.",
                 "pt": "Atualizado. Sai (q) e abre o monitor de novo para aplicar.",
                 "zh": "已更新。按 q 退出并重新打开 monitor 以生效。",
                 "ja": "更新しました。q で終了し monitor を開き直すと反映されます。",
                 "ko": "업데이트했습니다. q로 종료하고 monitor를 다시 열면 적용됩니다."},
    "upd.reinstall": {"es": "La versión cambió: corre otra vez sudo bash scripts/install-system.sh.",
                      "en": "The version changed: run sudo bash scripts/install-system.sh again.",
                      "fr": "La version a changé : relancez sudo bash scripts/install-system.sh.",
                      "it": "La versione è cambiata: riesegui sudo bash scripts/install-system.sh.",
                      "pt": "A versão mudou: corre de novo sudo bash scripts/install-system.sh.",
                      "zh": "版本已变化：请再次运行 sudo bash scripts/install-system.sh。",
                      "ja": "バージョンが変わりました: sudo bash scripts/install-system.sh を再実行してください。",
                      "ko": "버전이 바뀌었습니다: sudo bash scripts/install-system.sh 를 다시 실행하세요."},
    "upd.deps_failed": {"es": "No se pudieron actualizar las dependencias de Python; corre bash scripts/install.sh.",
                        "en": "The Python dependencies could not be updated; run bash scripts/install.sh.",
                        "fr": "Les dépendances Python n'ont pas pu être mises à jour ; lancez bash scripts/install.sh.",
                        "it": "Impossibile aggiornare le dipendenze Python; esegui bash scripts/install.sh.",
                        "pt": "Não foi possível atualizar as dependências Python; corre bash scripts/install.sh.",
                        "zh": "无法更新 Python 依赖；请运行 bash scripts/install.sh。",
                        "ja": "Python の依存関係を更新できませんでした。bash scripts/install.sh を実行してください。",
                        "ko": "Python 의존성을 업데이트하지 못했습니다. bash scripts/install.sh 를 실행하세요."},
    "upd.failed": {"es": "No se pudo actualizar: {err}", "en": "Could not update: {err}",
                   "fr": "Mise à jour impossible : {err}", "it": "Aggiornamento non riuscito: {err}",
                   "pt": "Não foi possível atualizar: {err}", "zh": "更新失败：{err}",
                   "ja": "更新できませんでした: {err}", "ko": "업데이트 실패: {err}"},
    "upd.skipped": {"es": "Versión omitida; te aviso cuando salga otra.",
                    "en": "Version skipped; you will be told when another one is out.",
                    "fr": "Version ignorée ; vous serez prévenu de la suivante.",
                    "it": "Versione saltata; ti avviso quando ne esce un'altra.",
                    "pt": "Versão saltada; aviso quando sair outra.",
                    "zh": "已跳过此版本；有新版本时会再提示。",
                    "ja": "このバージョンをスキップしました。次の版が出たらお知らせします。",
                    "ko": "이 버전을 건너뛰었습니다. 다음 버전이 나오면 알려 드립니다."},
}


def panel_lines(offer: dict, t) -> list[str]:
    """Plain lines of the offer, for the TUI panel (and tests)."""
    lines = [t("upd.available", version=offer.get("version") or "?", n=offer.get("behind", 0))]
    notes = offer.get("notes") or []
    if notes:
        lines += ["", t("upd.whats_new")] + [f"  · {n}" for n in notes]
    lines += ["", t("upd.question")]
    return lines
