#!/usr/bin/env bash
# Run a command against a dedicated, kernel-allocated Xvfb display (`-displayfd`)
# so parallel Linux render tests cannot compete for X11 window focus or display numbers.
set -euo pipefail

tmp=$(mktemp -d "${TMPDIR:-/tmp}/nt-xvfb.XXXXXX")
fifo="$tmp/display.fifo"
mkfifo "$fifo"
exec 3<>"$fifo"

xvfb_pid=""
cleanup() {
  exec 3>&- 2>/dev/null || true
  if [[ -n "$xvfb_pid" ]]; then
    kill "$xvfb_pid" 2>/dev/null || true
    wait "$xvfb_pid" 2>/dev/null || true
  fi
  rm -rf "$tmp"
}
trap cleanup EXIT

Xvfb -displayfd 3 -screen 0 1920x1080x24 -nolisten tcp -ac -noreset >/dev/null 2>&1 &
xvfb_pid=$!

if ! read -r -t 10 display <&3 || [[ -z "$display" ]]; then
  echo "with-xvfb.sh: Xvfb failed to publish a display number" >&2
  exit 1
fi
exec 3>&-

unset XAUTHORITY
rc=0
DISPLAY=":$display" "$@" || rc=$?
exit "$rc"
