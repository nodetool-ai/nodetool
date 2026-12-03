#!/usr/bin/env bash
# Build specific CMake targets in an isolated agent build directory with bounded
# CPU concurrency (-j 2) and load-average throttling (-l 8) to avoid OOMs and
# keep >=4 cores free on a 12-core host.
#
# Usage:
#   native/game/scripts/build-agent.sh <agent-id> <target1> [target2 ...]
set -euo pipefail

if [[ $# -lt 2 ]]; then
  echo "Usage: $0 <agent-id> <target1> [target2 ...]" >&2
  exit 2
fi

AGENT_ID="$1"
shift

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
GAME_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
BUILD_DIR="$GAME_DIR/build-$AGENT_ID"

JOBS="${NATIVE_GAME_AGENT_JOBS:-2}"
MAX_LOAD="${NATIVE_GAME_MAX_LOAD:-8}"

# Enable cross-worktree and cross-build-dir ccache hits.
export CCACHE_BASEDIR="$(cd "$GAME_DIR/../.." && pwd)"
export CCACHE_NOHASHDIR=true
export CCACHE_SLOPPINESS="time_macros,include_file_mtime,include_file_ctime"

cmake --build "$BUILD_DIR" --target "$@" -- -j "$JOBS" -l "$MAX_LOAD"
