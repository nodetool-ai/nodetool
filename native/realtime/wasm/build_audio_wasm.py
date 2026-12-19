"""Build the WP24 wasm32 audio executor module from WP05/WP06/WP07 C++ sources."""
import argparse
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys

EXPORTED_FUNCTIONS = [
    "_malloc",
    "_free",
    "_nt_rt_audio_create",
    "_nt_rt_audio_destroy",
    "_nt_rt_audio_clear_slots",
    "_nt_rt_audio_stage_slot",
    "_nt_rt_audio_load_plan",
    "_nt_rt_audio_last_error",
    "_nt_rt_audio_reset",
    "_nt_rt_audio_set_tempo",
    "_nt_rt_audio_has_plan",
    "_nt_rt_audio_sample_rate",
    "_nt_rt_audio_quantum",
    "_nt_rt_audio_channels",
    "_nt_rt_audio_sink_count",
    "_nt_rt_audio_playback_sink_index",
    "_nt_rt_audio_sink_is_device",
    "_nt_rt_audio_node_count",
    "_nt_rt_audio_param_count",
    "_nt_rt_audio_param_slot_ids",
    "_nt_rt_audio_param_buffer",
    "_nt_rt_audio_set_param_by_index",
    "_nt_rt_audio_set_param_by_slot",
    "_nt_rt_audio_push_event",
    "_nt_rt_audio_process_quantum",
    "_nt_rt_audio_sink_ptr",
    "_nt_rt_audio_meter_peak",
    "_nt_rt_audio_meter_rms",
    "_nt_rt_audio_stream_frame",
    "_nt_rt_audio_non_finite_count",
    "_nt_rt_audio_late_event_count",
    "_nt_rt_audio_dropped_event_count",
    "_nt_rt_audio_linked_states",
]

CORE_SOURCES = [
    "src/plan.cpp",
    "src/custom_shader.cpp",
    "src/control.cpp",
    "src/math.cpp",
    "src/audio.cpp",
    "src/dsp.cpp",
    "wasm/audio_wasm.cpp",
]

# RT-N6: disable fast-math and FMA contraction; avoid relaxed SIMD for level-3 parity.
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
    found = shutil.which("em++")
    if not found:
        raise RuntimeError("em++ not found in PATH; pass --sdk <emsdk-dir> or install Emscripten")
    return [found], env


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--sdk", type=Path, default=None, help="Path to pinned emsdk directory (optional if em++ is on PATH)")
    parser.add_argument("--native-build", type=Path, required=True, help="Configured native/realtime build dir providing generated/plan_schema.h and nlohmann_json")
    parser.add_argument("--out", type=Path, required=True, help="Output directory for realtime-audio.mjs and realtime-audio.wasm")
    args = parser.parse_args()

    root = Path(__file__).resolve().parents[1]
    native_build = args.native_build.resolve()
    out_dir = args.out.resolve()
    out_dir.mkdir(parents=True, exist_ok=True)

    generated_dir = native_build / "generated"
    nlohmann_inc = native_build / "_deps/nlohmann_json-src/include"
    if not (generated_dir / "plan_schema.h").is_file():
        raise RuntimeError(f"Missing generated/plan_schema.h in {native_build}; configure native/realtime first")
    if not (nlohmann_inc / "nlohmann/json.hpp").is_file():
        raise RuntimeError(f"Missing nlohmann/json.hpp in {nlohmann_inc}; configure native/realtime first")

    compiler, env = resolve_compiler(args.sdk)
    # Build a worklet-safe ES module: instantiate with wasmBinary passed from the host,
    # no DOM/fetch assumptions, and no runtime memory growth during quantum processing.
    command = [
        *compiler,
        *COMPILE_FLAGS,
        "-sMODULARIZE=1",
        "-sEXPORT_ES6=1",
        "-sENVIRONMENT=web,worker,shell",
        "-sALLOW_MEMORY_GROWTH=1",
        "-sINITIAL_MEMORY=16777216",
        "-sSTACK_SIZE=262144",
        "-sFILESYSTEM=0",
        "-sDYNAMIC_EXECUTION=0",
        "-sTEXTDECODER=1",
        "-sEXPORTED_FUNCTIONS=" + json.dumps(EXPORTED_FUNCTIONS),
        "-sEXPORTED_RUNTIME_METHODS=[\"HEAPU8\",\"HEAPU32\",\"HEAPF32\",\"UTF8ToString\",\"stringToUTF8\",\"lengthBytesUTF8\"]",
        f"-I{root / 'include'}",
        f"-I{root / 'src'}",
        f"-I{root / 'wasm'}",
        f"-I{generated_dir}",
        f"-I{nlohmann_inc}",
        *[str(root / rel) for rel in CORE_SOURCES],
        "-o",
        str(out_dir / "realtime-audio.mjs"),
    ]

    log_path = out_dir / "build.log"
    with log_path.open("w", encoding="utf-8") as log:
        result = subprocess.run(command, env=env, stdout=log, stderr=subprocess.STDOUT, timeout=600)
    if result.returncode != 0:
        sys.stderr.write(log_path.read_text(encoding="utf-8"))
        return result.returncode

    version_proc = subprocess.run([*compiler, "--version"], env=env, capture_output=True, text=True, check=True)
    version_line = version_proc.stdout.splitlines()[0] if version_proc.stdout else "unknown"
    wasm_path = out_dir / "realtime-audio.wasm"
    js_path = out_dir / "realtime-audio.mjs"
    manifest = {
        "compiler": version_line,
        "flags": COMPILE_FLAGS,
        "sources": CORE_SOURCES,
        "wasmBytes": wasm_path.stat().st_size,
        "jsBytes": js_path.stat().st_size,
    }
    (out_dir / "build.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    print(f"Built {wasm_path} ({manifest['wasmBytes']} bytes) and {js_path} ({manifest['jsBytes']} bytes)")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (OSError, RuntimeError, subprocess.SubprocessError) as error:
        print(error, file=sys.stderr)
        sys.exit(1)
