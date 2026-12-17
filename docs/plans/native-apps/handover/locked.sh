#!/bin/zsh
# Usage: locked.sh <command...>
# Two builds that name the same build folder (cmake --build <dir>, --build,
# -B, -C) wait for each other, because ninja has no lock of its own. Builds in
# different folders run in parallel. A test run (ctest with no build in the
# same command) takes no lock, so it never blocks a build.
# A build waits at most 60 s for its memory floor and then runs with 2 jobs.
# It waits longer only while free memory is below 15%.
D=${NT_BUILD_LOCK_DIR:-$HOME/.cache/nodetool-build-locks}
ROOT=/Users/mg/workspace/nodetool-host
mkdir -p "$D/locks" "$D/running"
cmd="$*"

if print -r -- "$cmd" | grep -Eq '(^|[;&|( ])ctest( |$)' &&
   ! print -r -- "$cmd" | grep -Eq 'cmake +--build|(^|[;&|( ])ninja( |$)|(^|[ ])-B[ =]'; then
  cd "$ROOT" || exit 1
  eval "$cmd"
  exit $?
fi

dir=$(print -r -- "$cmd" | perl -ne '
  if (/cmake\s+--build\s+([^ ;&|]+)/) { print $1; exit }
  if (/(?:--build|-B|-C)[ =]+([^ ;&|"'\''\$]+)/) { print $1; exit }')
if [[ -n "$dir" ]]; then
  [[ "$dir" = /* ]] || dir="$ROOT/$dir"
  key=$(print -r -- "${dir:A}" | shasum | cut -c1-16)
else
  key=shared
fi
LOCK="$D/locks/$key.lock"

exec /usr/bin/lockf -t 3600 "$LOCK" /bin/zsh -c '
  D=$1; shift
  marker="$D/running/$$"
  trap "rm -f $marker" EXIT
  waited=0
  low=0
  while :; do
    free=$(memory_pressure | awk "/free percentage/ {gsub(\"%\",\"\",\$5); print \$5}")
    running=$(ls "$D/running" 2>/dev/null | while read p; do kill -0 $p 2>/dev/null && echo $p || rm -f "$D/running/$p"; done | wc -l | tr -d " ")
    need=$(( 35 + running * 10 ))
    [ "${free:-0}" -ge "$need" ] && break
    if [ "${free:-0}" -ge 15 ] && [ "$waited" -ge 60 ]; then low=1; break; fi
    echo "locked.sh: free memory ${free}% < ${need}% with ${running} builds running, waiting" >&2
    sleep 20
    waited=$(( waited + 20 ))
  done
  : > "$marker"
  n=$(( running + 1 ))
  if [ "$free" -ge 55 ]; then total=12; elif [ "$free" -ge 40 ]; then total=6; else total=2; fi
  jobs=$(( total / n )); [ "$jobs" -lt 2 ] && jobs=2
  [ "$low" -eq 1 ] && jobs=2
  export NT_JOBS=$jobs CMAKE_BUILD_PARALLEL_LEVEL=$jobs
  cd /Users/mg/workspace/nodetool-host
  eval "$@"' _ "$D" "$cmd"
