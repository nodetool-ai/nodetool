#!/usr/bin/env python3
"""Build code-split wasm32 document cores (smoke, workflow, script, storyboard, timeline, extras) from native/document-cores/."""
import argparse
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys

SMOKE_EXPORTED_FUNCTIONS = [
    "_malloc",
    "_free",
    "_nt_doc_create",
    "_nt_doc_dispose",
    "_nt_doc_destroy",
    "_nt_doc_is_disposed",
    "_nt_doc_smoke_init",
    "_nt_doc_smoke_apply_op",
    "_nt_doc_smoke_get_snapshot",
    "_nt_doc_smoke_mint_id",
    "_nt_doc_smoke_format_json",
    "_nt_doc_smoke_js_number",
    "_nt_doc_last_output_ptr",
    "_nt_doc_last_output_len",
]

SMOKE_SOURCES = [
    "common/save_json.cpp",
    "common/id_seed.cpp",
    "common/smoke_core.cpp",
    "common/c_abi.cpp",
]

WORKFLOW_EXPORTED_FUNCTIONS = [
    "_malloc",
    "_free",
    "_nt_wf_create",
    "_nt_wf_dispose",
    "_nt_wf_destroy",
    "_nt_wf_is_disposed",
    "_nt_wf_init",
    "_nt_wf_apply_op",
    "_nt_wf_apply_batch",
    "_nt_wf_apply_delta",
    "_nt_wf_apply_op_compact",
    "_nt_wf_apply_batch_compact",
    "_nt_wf_apply_delta_compact",
    "_nt_wf_get_snapshot",
    "_nt_wf_analyze_code",
    "_nt_wf_last_output_ptr",
    "_nt_wf_last_output_len",
]

WORKFLOW_SOURCES = [
    "common/save_json.cpp",
    "common/id_seed.cpp",
    "workflow/code_inference.cpp",
    "workflow/workflow_core.cpp",
    "workflow/workflow_c_abi.cpp",
]

SCRIPT_EXPORTED_FUNCTIONS = [
    "_malloc",
    "_free",
    "_nt_script_create",
    "_nt_script_dispose",
    "_nt_script_destroy",
    "_nt_script_is_disposed",
    "_nt_script_init",
    "_nt_script_apply_op",
    "_nt_script_apply_batch",
    "_nt_script_apply_delta",
    "_nt_script_apply_op_compact",
    "_nt_script_apply_batch_compact",
    "_nt_script_apply_delta_compact",
    "_nt_script_get_snapshot",
    "_nt_script_last_output_ptr",
    "_nt_script_last_output_len",
]

SCRIPT_SOURCES = [
    "common/save_json.cpp",
    "common/id_seed.cpp",
    "script/script_core.cpp",
    "script/script_c_abi.cpp",
]

STORYBOARD_EXPORTED_FUNCTIONS = [
    "_malloc",
    "_free",
    "_nt_sb_create",
    "_nt_sb_dispose",
    "_nt_sb_destroy",
    "_nt_sb_is_disposed",
    "_nt_sb_init",
    "_nt_sb_apply_op",
    "_nt_sb_apply_batch",
    "_nt_sb_apply_delta",
    "_nt_sb_apply_op_compact",
    "_nt_sb_apply_batch_compact",
    "_nt_sb_apply_delta_compact",
    "_nt_sb_get_snapshot",
    "_nt_sb_last_output_ptr",
    "_nt_sb_last_output_len",
]

STORYBOARD_SOURCES = [
    "common/save_json.cpp",
    "common/id_seed.cpp",
    "storyboard/storyboard_normalize.cpp",
    "storyboard/storyboard_core.cpp",
    "storyboard/storyboard_c_abi.cpp",
]

TIMELINE_EXPORTED_FUNCTIONS = [
    "_malloc",
    "_free",
    "_nt_tl_create",
    "_nt_tl_dispose",
    "_nt_tl_destroy",
    "_nt_tl_is_disposed",
    "_nt_tl_init",
    "_nt_tl_apply_op",
    "_nt_tl_apply_batch",
    "_nt_tl_apply_delta",
    "_nt_tl_apply_op_compact",
    "_nt_tl_apply_batch_compact",
    "_nt_tl_apply_delta_compact",
    "_nt_tl_get_snapshot",
    "_nt_tl_are_ops_independent",
    "_nt_tl_last_output_ptr",
    "_nt_tl_last_output_len",
]

TIMELINE_SOURCES = [
    "common/save_json.cpp",
    "common/id_seed.cpp",
    "timeline/timeline_core.cpp",
    "timeline/timeline_c_abi.cpp",
]

EXTRAS_EXPORTED_FUNCTIONS = [
    "_malloc",
    "_free",
    "_nt_extra_create",
    "_nt_extra_dispose",
    "_nt_extra_destroy",
    "_nt_extra_is_disposed",
    "_nt_extra_init",
    "_nt_extra_apply_op",
    "_nt_extra_apply_batch",
    "_nt_extra_apply_delta",
    "_nt_extra_apply_op_compact",
    "_nt_extra_apply_batch_compact",
    "_nt_extra_apply_delta_compact",
    "_nt_extra_get_snapshot",
    "_nt_extra_apply_json_patch",
    "_nt_extra_compute_json_patch",
    "_nt_extra_apply_unified_diff",
    "_nt_extra_compute_unified_diff",
    "_nt_extra_invert_unified_diff",
    "_nt_extra_last_output_ptr",
    "_nt_extra_last_output_len",
]

EXTRAS_SOURCES = [
    "common/save_json.cpp",
    "common/id_seed.cpp",
    "common/patch_engine.cpp",
    "extras/sketch_core.cpp",
    "extras/application_core.cpp",
    "extras/jsscript_core.cpp",
    "extras/game_core.cpp",
    "extras/model3d_core.cpp",
    "extras/text_document_core.cpp",
    "extras/extras_core.cpp",
    "extras/extras_c_abi.cpp",
]

COMPILE_FLAGS = [
    "-std=c++20",
    "-O2",
    "-fexceptions",
    "-fno-fast-math",
    "-ffp-contract=off",
    "-Wall",
    "-Wextra",
    "-Werror",
]


def resolve_compiler(sdk: Path | None) -> tuple[list[str], dict[str, str]]:
    env = dict(os.environ)
    if sdk is not None:
        sdk = sdk.resolve()
        emxx = sdk / "upstream/emscripten/em++.py"
        if not emxx.is_file():
            raise RuntimeError(f"Emscripten compiler not found under SDK: {emxx}")
        env["EM_CONFIG"] = str(sdk / ".emscripten")
        env["EMSDK_PYTHON"] = sys.executable
        return [sys.executable, str(emxx)], env
    for candidate in ("/opt/homebrew/bin/em++", shutil.which("em++")):
        if candidate and Path(candidate).is_file():
            return [candidate], env
    raise RuntimeError("em++ not found in PATH or /opt/homebrew/bin/em++; pass --sdk <emsdk-dir> or install Emscripten")


def resolve_nlohmann_include(repo_root: Path, explicit: Path | None) -> Path:
    if explicit is not None:
        inc = explicit.resolve()
        if (inc / "nlohmann/json.hpp").is_file():
            return inc
        raise RuntimeError(f"Missing nlohmann/json.hpp in {inc}")
    candidates = [
        repo_root / "native/document-cores/build/_deps/nlohmann_json-src/include",
        repo_root / "native/daemon/build-release/_deps/nlohmann_json-src/include",
        repo_root / "native/daemon/build-asan/_deps/nlohmann_json-src/include",
    ]
    for candidate in candidates:
        if (candidate / "nlohmann/json.hpp").is_file():
            return candidate
    raise RuntimeError(
        "nlohmann/json.hpp not found in native/document-cores/build or native/daemon/build-release; "
        "configure native/document-cores first or pass --nlohmann-include"
    )


def build_target(
    *,
    name: str,
    sources: list[str],
    exported_functions: list[str],
    manifest_name: str,
    compiler: list[str],
    env: dict[str, str],
    core_root: Path,
    nlohmann_inc: Path,
    out_dir: Path,
    version_line: str,
) -> int:
    command = [
        *compiler,
        *COMPILE_FLAGS,
        "-sMODULARIZE=1",
        "-sEXPORT_ES6=1",
        # The TypeScript loader supplies wasmBinary in Node as well as the browser.
        # Emscripten's Node file loader imports node:module into browser bundles.
        "-sENVIRONMENT=web,worker",
        '-sINCOMING_MODULE_JS_API=["wasmBinary","instantiateWasm"]',
        "-sALLOW_MEMORY_GROWTH=1",
        "-sINITIAL_MEMORY=16777216",
        "-sSTACK_SIZE=262144",
        "-sFILESYSTEM=0",
        "-sDYNAMIC_EXECUTION=0",
        "-sTEXTDECODER=1",
        "-sEXPORTED_FUNCTIONS=" + json.dumps(exported_functions),
        '-sEXPORTED_RUNTIME_METHODS=["HEAPU8","UTF8ToString","stringToUTF8","lengthBytesUTF8"]',
        f"-I{core_root}",
        f"-I{nlohmann_inc}",
        *[str(core_root / rel) for rel in sources],
        "-o",
        str(out_dir / f"{name}.mjs"),
    ]

    result = subprocess.run(command, env=env, capture_output=True, text=True, timeout=600)
    if result.returncode != 0:
        if result.stdout:
            sys.stderr.write(result.stdout)
        if result.stderr:
            sys.stderr.write(result.stderr)
        return result.returncode

    wasm_path = out_dir / f"{name}.wasm"
    js_path = out_dir / f"{name}.mjs"
    manifest = {
        "target": name,
        "compiler": version_line,
        "flags": COMPILE_FLAGS,
        "sources": sources,
        "wasmBytes": wasm_path.stat().st_size,
        "jsBytes": js_path.stat().st_size,
    }
    (out_dir / manifest_name).write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    print(f"Built {wasm_path} ({manifest['wasmBytes']} bytes) and {js_path} ({manifest['jsBytes']} bytes)")
    return 0


def main() -> int:
    core_root = Path(__file__).resolve().parents[1]
    repo_root = core_root.parents[1]

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--sdk", type=Path, default=None, help="Path to pinned emsdk directory (optional if em++ is installed)")
    parser.add_argument("--nlohmann-include", type=Path, default=None, help="Include directory containing nlohmann/json.hpp")
    parser.add_argument(
        "--target",
        choices=("all", "smoke", "workflow", "script", "storyboard", "timeline", "extras"),
        default="all",
        help="Which code-split wasm module(s) to build (default: all)",
    )
    parser.add_argument(
        "--out",
        type=Path,
        default=repo_root / "packages/document-cores-wasm/wasm",
        help="Output directory for generated .mjs/.wasm/.json artifacts",
    )
    args = parser.parse_args()

    nlohmann_inc = resolve_nlohmann_include(repo_root, args.nlohmann_include)
    out_dir = args.out.resolve()
    out_dir.mkdir(parents=True, exist_ok=True)

    compiler, env = resolve_compiler(args.sdk)
    version_proc = subprocess.run([*compiler, "--version"], env=env, capture_output=True, text=True, check=True)
    version_line = version_proc.stdout.splitlines()[0] if version_proc.stdout else "unknown"

    if args.target in ("all", "smoke"):
        rc = build_target(
            name="smoke",
            sources=SMOKE_SOURCES,
            exported_functions=SMOKE_EXPORTED_FUNCTIONS,
            manifest_name="build.json",
            compiler=compiler,
            env=env,
            core_root=core_root,
            nlohmann_inc=nlohmann_inc,
            out_dir=out_dir,
            version_line=version_line,
        )
        if rc != 0:
            return rc

    if args.target in ("all", "workflow"):
        rc = build_target(
            name="workflow",
            sources=WORKFLOW_SOURCES,
            exported_functions=WORKFLOW_EXPORTED_FUNCTIONS,
            manifest_name="workflow.build.json",
            compiler=compiler,
            env=env,
            core_root=core_root,
            nlohmann_inc=nlohmann_inc,
            out_dir=out_dir,
            version_line=version_line,
        )
        if rc != 0:
            return rc

    if args.target in ("all", "script"):
        rc = build_target(
            name="script",
            sources=SCRIPT_SOURCES,
            exported_functions=SCRIPT_EXPORTED_FUNCTIONS,
            manifest_name="script.build.json",
            compiler=compiler,
            env=env,
            core_root=core_root,
            nlohmann_inc=nlohmann_inc,
            out_dir=out_dir,
            version_line=version_line,
        )
        if rc != 0:
            return rc

    if args.target in ("all", "storyboard"):
        rc = build_target(
            name="storyboard",
            sources=STORYBOARD_SOURCES,
            exported_functions=STORYBOARD_EXPORTED_FUNCTIONS,
            manifest_name="storyboard.build.json",
            compiler=compiler,
            env=env,
            core_root=core_root,
            nlohmann_inc=nlohmann_inc,
            out_dir=out_dir,
            version_line=version_line,
        )
        if rc != 0:
            return rc

    if args.target in ("all", "timeline"):
        rc = build_target(
            name="timeline",
            sources=TIMELINE_SOURCES,
            exported_functions=TIMELINE_EXPORTED_FUNCTIONS,
            manifest_name="timeline.build.json",
            compiler=compiler,
            env=env,
            core_root=core_root,
            nlohmann_inc=nlohmann_inc,
            out_dir=out_dir,
            version_line=version_line,
        )
        if rc != 0:
            return rc

    if args.target in ("all", "extras"):
        rc = build_target(
            name="extras",
            sources=EXTRAS_SOURCES,
            exported_functions=EXTRAS_EXPORTED_FUNCTIONS,
            manifest_name="extras.build.json",
            compiler=compiler,
            env=env,
            core_root=core_root,
            nlohmann_inc=nlohmann_inc,
            out_dir=out_dir,
            version_line=version_line,
        )
        if rc != 0:
            return rc

    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (OSError, RuntimeError, subprocess.SubprocessError) as error:
        print(error, file=sys.stderr)
        sys.exit(1)
