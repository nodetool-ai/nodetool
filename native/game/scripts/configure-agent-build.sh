#!/usr/bin/env bash
# Configure an isolated per-agent CMake build directory for native/game with:
# - Shared read-only FetchContent sources (no re-downloads or Jolt/QuickJS re-extraction)
# - ccache compiler launcher (reuses pre-warmed object cache across worktrees)
# - Strict job pools (compile=2, link=1) to prevent OOMs and 12-core CPU saturation
#
# Usage:
#   native/game/scripts/configure-agent-build.sh <agent-id> [--headless|--player|--editor] [--deps-root <path>]
set -euo pipefail

if [[ $# -lt 1 ]]; then
  echo "Usage: $0 <agent-id> [--headless|--player|--editor] [--deps-root <path>]" >&2
  exit 2
fi

AGENT_ID="$1"
shift

MODE="headless"
DEPS_ROOT=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --headless) MODE="headless"; shift ;;
    --player) MODE="player"; shift ;;
    --editor) MODE="editor"; shift ;;
    --deps-root) DEPS_ROOT="$2"; shift 2 ;;
    *) echo "Unknown argument: $1" >&2; exit 2 ;;
  esac
done

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
GAME_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
BUILD_DIR="$GAME_DIR/build-$AGENT_ID"

# Locate pre-populated _deps from current checkout or another git worktree.
if [[ -z "$DEPS_ROOT" ]]; then
  if [[ -d "$GAME_DIR/build/_deps/jolt-src" ]]; then
    DEPS_ROOT="$GAME_DIR/build/_deps"
  else
    while IFS= read -r wt; do
      if [[ -d "$wt/native/game/build/_deps/jolt-src" ]]; then
        DEPS_ROOT="$wt/native/game/build/_deps"
        if [[ -d "$DEPS_ROOT/entt-src" ]]; then
          break
        fi
      fi
    done < <(git -C "$GAME_DIR" worktree list --porcelain | awk '/^worktree /{print substr($0,10)}')
  fi
fi

CMAKE_ARGS=(
  -S "$GAME_DIR"
  -B "$BUILD_DIR"
  -G Ninja
  -DCMAKE_BUILD_TYPE=RelWithDebInfo
  -DCMAKE_EXPORT_COMPILE_COMMANDS=ON
  "-DCMAKE_JOB_POOLS=compile=2;link=1"
  -DCMAKE_JOB_POOL_COMPILE=compile
  -DCMAKE_JOB_POOL_LINK=link
  -DGAME_BUILD_DEPENDENCY_PROBES=OFF
)

if command -v ccache >/dev/null 2>&1; then
  CMAKE_ARGS+=(
    -DCMAKE_C_COMPILER_LAUNCHER=ccache
    -DCMAKE_CXX_COMPILER_LAUNCHER=ccache
  )
fi

if [[ -n "$DEPS_ROOT" ]]; then
  if [[ -d "$DEPS_ROOT/jolt-src" ]]; then
    CMAKE_ARGS+=("-DFETCHCONTENT_SOURCE_DIR_JOLT=$DEPS_ROOT/jolt-src")
  fi
  if [[ -d "$DEPS_ROOT/quickjs-src" ]]; then
    CMAKE_ARGS+=("-DFETCHCONTENT_SOURCE_DIR_QUICKJS=$DEPS_ROOT/quickjs-src")
  fi
  if [[ -d "$DEPS_ROOT/json-src" ]]; then
    CMAKE_ARGS+=("-DFETCHCONTENT_SOURCE_DIR_JSON=$DEPS_ROOT/json-src")
  fi
  if [[ -d "$DEPS_ROOT/entt-src" ]]; then
    CMAKE_ARGS+=("-DFETCHCONTENT_SOURCE_DIR_ENTT=$DEPS_ROOT/entt-src")
  fi
fi

case "$MODE" in
  headless)
    CMAKE_ARGS+=(-DGAME_BUILD_PLAYER=OFF -DGAME_BUILD_EDITOR=OFF)
    ;;
  player)
    CMAKE_ARGS+=(-DGAME_BUILD_PLAYER=ON -DGAME_BUILD_EDITOR=OFF)
    ;;
  editor)
    CMAKE_ARGS+=(-DGAME_BUILD_PLAYER=ON -DGAME_BUILD_EDITOR=ON)
    ;;
esac

cmake "${CMAKE_ARGS[@]}"
echo "Configured $BUILD_DIR ($MODE)"
