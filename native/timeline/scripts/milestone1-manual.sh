#!/usr/bin/env bash
# Milestone 1 of the sidecar plan (docs/plans/native-apps/sidecar.md 4.5) on
# the package, for a person at the machine. The packaged app reads the
# secrets master key from the Keychain and calls the real fal API, so an
# agent does not run this.
#
#   native/timeline/scripts/milestone1-manual.sh            # build, check, measure
#   native/timeline/scripts/milestone1-manual.sh --open     # also open the app
set -euo pipefail
cd "$(dirname "$0")/.."

app="build-package/NodeTool Timeline.app"

echo "1. Build the package (ad-hoc signature, no identity)."
scripts/package-macos.sh

echo "2. Check the package (no window, no sound)."
scripts/check-package-macos.sh "$app"

echo "3. Sizes of the sidecar part of the package."
backend="$app/Contents/Resources/backend"
[[ -d "$backend" ]] || backend=$(find "$app" -type d -name backend -print -quit)
du -sh "$backend" "$backend/sidecar.mjs" "$backend/runtime/node"
if find "$backend" -name '*.node' -print -quit | grep -q .; then
    echo "error: the backend folder holds a native addon" >&2
    exit 1
fi

if [[ "${1:-}" != "--open" ]]; then
    echo "Done. Run again with --open for the manual edit."
    exit 0
fi

cat <<'EOF'
4. The app opens now. In the app:
   a. Open a local project (not a server). Set the fal key in Settings if needed.
   b. Select a short video clip and run an AI clip edit on the whole clip.
      An edit of part of a clip answers "Editing part of a clip needs a
      NodeTool server" in this version.
   c. Expected: one new take on the clip, linked to the generated asset.
   d. Recovery: start a second edit, then quit the app at once (Cmd-Q) while
      the edit runs. Open the app and the same project again. Expected:
      after a short time the take arrives, once, with no second fal charge.
EOF
open "$app"
