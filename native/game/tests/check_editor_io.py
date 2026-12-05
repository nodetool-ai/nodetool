#!/usr/bin/env python3
"""Game editor migration A0: editor files outside src/editor/host name no I/O class.

This is a name check, not an I/O analysis. A file under src/editor that is not
under src/editor/host fails when its text names one of TOKENS that its
allowlist entry does not list. I/O through other APIs (std::fstream, POSIX
calls, QProcess, QImage::save) passes unseen. An allowlisted file also
fails when it no longer names a listed token, so the list shrinks as A1 to A6
move I/O behind the host seam.
"""
import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parents[1] / "src" / "editor"
TOKENS = ("QFile", "QSaveFile", "QDir", "std::async", "QNetworkAccessManager", "QWebSocket")
PATTERN = re.compile(r"(?<![\w:])(" + "|".join(re.escape(t) for t in TOKENS) + r")(?!\w)")
SUFFIXES = {".h", ".hpp", ".cpp", ".mm", ".qml", ".js"}
# File (relative to src/editor) -> tokens it names today.
ALLOWLIST = {
    "AssetBrowserModel.cpp": {"QDir"},
    "EditorController.cpp": {"QDir", "QFile"},
    "Main.cpp": {"QDir"},
}

failures = []
inspected = 0
for path in sorted(ROOT.rglob("*")):
    if not path.is_file() or path.suffix not in SUFFIXES:
        continue
    name = path.relative_to(ROOT).as_posix()
    if name.startswith("host/"):
        continue
    inspected += 1
    named = set(PATTERN.findall(path.read_text(encoding="utf-8")))
    allowed = ALLOWLIST.get(name, set())
    for token in sorted(named - allowed):
        failures.append(f"{name}: names {token}")
    for token in sorted(allowed - named):
        failures.append(f"{name}: no longer names {token}, remove it from the allowlist")
for name in sorted(ALLOWLIST):
    if not (ROOT / name).is_file():
        failures.append(f"{name}: allowlisted but missing")
if inspected == 0:
    failures.append(f"inspected no files under {ROOT}")
for failure in failures:
    print(failure)
print(f"checked {inspected} files, {len(failures)} failures")
sys.exit(1 if failures else 0)
