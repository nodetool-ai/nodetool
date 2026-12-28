// Declining-baseline ratchet for transport targets and runtime media state (P1):
//  1. Direct serverSaveTarget() calls outside host resolution (declining per-file ceiling).
//  2. Fake media URI construction ("pending://", "error://") (declining per-file ceiling, 0 after P2.3).
//
// Run: node native/timeline/tests/ratchets/transport-targets.mjs [--list]
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const SERVER_SAVE_TARGET_BASELINES = {
  // Host resolution and server-only entry points:
  "timeline/src/server/GenerationTarget.cpp": 1,
  "timeline/src/server/SaveCli.cpp": 2,
  "timeline/src/server/ServerSource.cpp": 1,
  "timeline/src/server/ServerSource.h": 1,
  "timeline/src/server/TimelineList/TimelineDocumentCheck.cpp": 1,
  "timeline/src/server/TimelineList/TimelineDocumentController.cpp": 1,
  "timeline/src/server/TimelineList/TimelineListCheck.cpp": 1,
  "timeline/src/server/TimelineList/TimelineSession.cpp": 3,
  "timeline/src/server/TimelineMediaHost.cpp": 1,
  "timeline/src/server/projectfolder/ProjectFolderState.cpp": 2,
  "timeline/src/main.cpp": 2,
  "timeline/src/app/Preferences/Preferences.cpp": 1,
  // Feature callers frozen until P2.3 migration:
  "timeline/src/activity/ActivityController.cpp": 1,
  "timeline/src/activity/local/LocalActivity.cpp": 1,
  "timeline/src/activity/local/LocalActivityStore.cpp": 1,
  "timeline/src/ai/catalog/EntityReferenceController.cpp": 1,
  "timeline/src/aiassist/AssistController.cpp": 7,
  "timeline/src/aiassist/AssistantSession.cpp": 5,
  "timeline/src/aiassist/ProductionReview.cpp": 2,
  "timeline/src/assets/AssetBrowser.cpp": 2,
  "timeline/src/assets/ClipMediaResolver.cpp": 2,
  "timeline/src/edit/sourceEdit/SourceMonitor.cpp": 1,
  "timeline/src/entities/EntityLibrary.cpp": 1,
  "timeline/src/export/FrameExporter.cpp": 2,
  "timeline/src/interchange/PremiereTransfer.cpp": 1,
  "timeline/src/music/MusicCleanup.cpp": 1,
  "timeline/src/music/MusicCleanupActions.cpp": 1,
  "timeline/src/music/MusicSetup.cpp": 1,
  "timeline/src/projectfiles/TimelineProjectFiles.cpp": 3,
  "timeline/src/providersettings/TimelineProviderSource.cpp": 1,
  "timeline/src/reference/ReferenceController.cpp": 1,
  "timeline/src/remix/clip/RemixBackend.cpp": 1,
};

const FAKE_MEDIA_URI_BASELINES = {
  "timeline-player/src/server/ServerTimeline.cpp": 1,
  "timeline-player/src/server/ServerTimelineMedia.cpp": 2,
};

const SERVER_SAVE_TARGET_RE = /\bserverSaveTarget\s*\(/g;
const FAKE_MEDIA_URI_PRODUCER_RE = /mediaPath\s*=\s*"(?:pending|error):\/\//g;

function* walkFiles(dir) {
  let entries;
  try {
    entries = readdirSync(dir);
  } catch {
    return;
  }
  for (const name of entries) {
    if (name === "generated" || name === "third_party" || name === "build" || name.startsWith("build-")) continue;
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) {
      yield* walkFiles(full);
    } else if (/\.(cpp|h|mm)$/.test(name)) {
      yield full;
    }
  }
}

export function auditTransportTargets(nativeRoot, opts = {}) {
  const saveTargetBaselines = opts.serverSaveTargetBaselines ?? SERVER_SAVE_TARGET_BASELINES;
  const fakeUriBaselines = opts.fakeMediaUriBaselines ?? FAKE_MEDIA_URI_BASELINES;
  const roots = opts.roots ?? ["timeline/src", "timeline-player/src"];

  const failures = [];
  const notes = [];
  let inspected = 0;
  let saveTargetTotal = 0;
  let fakeUriTotal = 0;

  for (const sub of roots) {
    for (const full of walkFiles(join(nativeRoot, sub))) {
      const rel = relative(nativeRoot, full).replace(/\\/g, "/");
      if (/\/tst_|Test\.cpp$/.test(rel)) continue;
      ++inspected;
      const lines = readFileSync(full, "utf8").split("\n");
      let saveCount = 0;
      let uriCount = 0;
      for (const line of lines) {
        if (/^\s*\/\//.test(line)) continue;
        const codeNoComment = line.replace(/(?<!:)\/\/.*$/, "");
        const sm = codeNoComment.match(SERVER_SAVE_TARGET_RE);
        if (sm) saveCount += sm.length;
        const um = line.match(FAKE_MEDIA_URI_PRODUCER_RE);
        if (um) uriCount += um.length;
      }
      saveTargetTotal += saveCount;
      fakeUriTotal += uriCount;

      const saveCeiling = saveTargetBaselines[rel] ?? 0;
      if (saveCount > saveCeiling) {
        failures.push(
          `${rel}: direct serverSaveTarget() count ${saveCount} exceeds ceiling ${saveCeiling} (use nt::server::generationTarget or TimelineHost)`
        );
      } else if (saveCount < saveCeiling) {
        notes.push(`${rel}: serverSaveTarget() improved ${saveCeiling} -> ${saveCount}`);
      }

      const uriCeiling = fakeUriBaselines[rel] ?? 0;
      if (uriCount > uriCeiling) {
        failures.push(
          `${rel}: fake media URI producer count ${uriCount} exceeds ceiling ${uriCeiling} (use MediaLoadState)`
        );
      } else if (uriCount < uriCeiling) {
        notes.push(`${rel}: fake media URI producer improved ${uriCeiling} -> ${uriCount}`);
      }
    }
  }

  return { failures, notes, inspected, saveTargetTotal, fakeUriTotal };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const nativeRoot = join(dirname(fileURLToPath(import.meta.url)), "../../..");
  const res = auditTransportTargets(nativeRoot);
  if (res.inspected === 0) {
    console.error("transport-targets: no production files inspected");
    process.exit(2);
  }
  for (const note of res.notes) console.log(`NOTE ${note}`);
  console.log(
    `transport-targets: serverSaveTarget=${res.saveTargetTotal}, fakeMediaUri=${res.fakeUriTotal}, files=${res.inspected}, failures=${res.failures.length}`
  );
  if (res.failures.length > 0) {
    for (const f of res.failures) console.error(`FAIL ${f}`);
    process.exit(1);
  }
}
