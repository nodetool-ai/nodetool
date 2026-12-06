#!/usr/bin/env python3
"""Milestone M7: timeline readers that need media read through the Host.

Each moved file includes neither server/AssetCache.h nor server/ServerClient.h,
and names none of the tokens listed for it.
"""
import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parents[1] / "src"
HEADERS = ("server/AssetCache.h", "server/ServerClient.h")
# File -> tokens it must not name. The frame exporter keeps ServerClient for its Library
# upload (an asset write, after M8) and AssetCacheRoot for the program capture helper.
MOVED = {
    "ui/MediaPreviews.h": ("AssetCache", "ServerClient"),
    "ui/MediaPreviews.cpp": ("AssetCache", "ServerClient"),
    "assets/libraryscrub/LibraryScrub.h": ("AssetCache", "ServerClient"),
    "assets/libraryscrub/LibraryScrub.cpp": ("AssetCache", "ServerClient", "serverSaveTarget"),
    "scenedetect/ShotScan.h": ("AssetCache", "ServerClient"),
    "scenedetect/ShotScan.cpp": ("AssetCache", "ServerClient"),
    "assets/librarypreview/PreviewDuration.h": ("AssetCache", "ServerClient"),
    "export/FrameExporter.h": ("AssetCache::", "ServerClient"),
    "export/FrameExporter.cpp": ("AssetCache::", "resolveOriginalMedia", "MediaProtection"),
}

failures = []
for name, tokens in MOVED.items():
    path = ROOT / name
    if not path.is_file():
        failures.append(f"{name}: missing")
        continue
    text = path.read_text(encoding="utf-8")
    for header in HEADERS:
        if re.search(r'#\s*include\s*[<"]' + re.escape(header) + r'[>"]', text):
            failures.append(f"{name}: includes {header}")
    for token in tokens:
        if token in text:
            failures.append(f"{name}: names {token}")
for failure in failures:
    print(failure)
print(f"checked {len(MOVED)} files, {len(failures)} failures")
sys.exit(1 if failures or not MOVED else 0)
