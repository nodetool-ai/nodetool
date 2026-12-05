#!/usr/bin/env python3
"""Node editor migration A0: network I/O stays in the files that use it today.

A file under src/ that names a Qt network token must be on ALLOWED. An
allowlisted file that no longer names a token fails too, so the list only
shrinks as the editor moves its I/O onto the Host.
"""
import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parents[1] / "src"
TOKENS = re.compile(r"QNetworkAccessManager|QNetworkReply|QNetworkRequest|QWebSocket")
ALLOWED = {
    "graph/CanvasDropController.cpp",
    "graph/CanvasDropController.h",
    "interfaces/ExampleGallery.cpp",
    "interfaces/ExampleGallery.h",
    "interfaces/WorkerFleet.cpp",
    "interfaces/WorkerFleet.h",
    "library/LibraryBrowser.cpp",
    "library/LibraryBrowser.h",
    "media/MediaResolver.cpp",
    "media/MediaResolver.h",
    "properties/AssetPickerController.cpp",
    "properties/AssetPickerController.h",
    "properties/ComfyWorkflowLoader.cpp",
    "properties/ComfyWorkflowLoader.h",
    "properties/DocumentPickerController.cpp",
    "properties/DocumentPickerController.h",
    "properties/ModelPickerController.cpp",
    "properties/ModelPickerController.h",
    "properties/ResourcePickerController.cpp",
    "properties/ResourcePickerController.h",
    "run/GenerationHistory.cpp",
    "run/GenerationHistory.h",
    "run/PreviewSourceAssets.cpp",
    "run/PreviewSourceAssets.h",
    "run/RunTraceController.cpp",
    "run/RunTraceController.h",
    "server/AccountJobs.cpp",
    "server/AccountJobs.h",
    "server/BundledServer.cpp",
    "server/ComfyBackend.cpp",
    "server/ComfyBackend.h",
    "server/PackSetup.cpp",
    "server/PackSetup.h",
    "server/ProjectFolder.cpp",
    "server/ProjectFolder.h",
    "server/SetupController.cpp",
    "server/SetupController.h",
    "server/StoryDocumentSource.cpp",
    "server/StoryDocumentSource.h",
    "server/WorkflowBrowser.cpp",
    "server/WorkflowBrowser.h",
    "server/WorkflowSession.cpp",
    "server/WorkflowSession.h",
    "server/WorkflowVersions.cpp",
    "server/WorkflowVersions.h",
    "ui/ChildSourceLoader.cpp",
    "ui/EditorChatTools.cpp",
    "ui/EditorTabs.cpp",
}

failures = []
checked = 0
for path in sorted(ROOT.rglob("*")):
    if path.suffix not in (".h", ".cpp", ".hpp", ".mm") or not path.is_file():
        continue
    checked += 1
    name = path.relative_to(ROOT).as_posix()
    names = bool(TOKENS.search(path.read_text(encoding="utf-8", errors="replace")))
    if names and name not in ALLOWED:
        failures.append(f"{name}: names a network token and is not allowlisted")
    if not names and name in ALLOWED:
        failures.append(f"{name}: no longer names a network token; remove it from ALLOWED")
for name in sorted(ALLOWED):
    if not (ROOT / name).is_file():
        failures.append(f"{name}: allowlisted but missing; remove it from ALLOWED")
for failure in failures:
    print(failure)
print(f"checked {checked} files, {len(ALLOWED)} allowlisted, {len(failures)} failures")
sys.exit(1 if failures or checked == 0 else 0)
