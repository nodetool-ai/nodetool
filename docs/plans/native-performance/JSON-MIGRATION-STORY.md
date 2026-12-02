# From 137 ms to Zero JSON: The Native Timeline Typed-Document Migration

Between November 27 and November 30, 2026, 78 commits (654 files, 203,032
insertions, 109,077 deletions) plus the current uncommitted pass moved
`native/timeline` off a `QJsonObject` document onto generated `immer` structs.

Stress project used for every number below: 64 tracks, 2,000 clips, 20,000 MIDI
notes, 500 markers (2.2 MB as JSON).

## Milestone Summary

| Date | Commit | Milestone | Headline result |
|---|---|---|---|
| 2026-11-27 | `964d824241` | Perf harness and counter ratchet | Split a 113 ms MIDI edit: 90 ms in listener fan-out |
| 2026-11-28 | `b5675ccd21` | `ChangeSet` notifications | Coarse C++ signal connections 35 to 0 |
| 2026-11-28 | `f26815f494` | Typed undo checkpoints and worker savers | Dense note edit 33.6 to 18.1 ms, save hashes 40 to 0 |
| 2026-11-29 | `ce24d519bb` | Zod-to-C++ code generator | Lossless `TimelineSchema.{h,cpp}` with `extras` |
| 2026-11-29 | `ce25e455a5` | `immer` v0.9.1 persistent tree | Undo memory ~373 KB to 3.5–6 KB per step |
| 2026-11-29 | `3e4a341b42` | Delete `raw` JSON member | `raw-reads.mjs` 1,252 to 0 across 8 parallel agents |
| 2026-11-30 | `65e92a0daa` | Full 286-test gate sweep | Fixed 5 silent semantic shifts after removing `raw` |
| 2026-11-30 | `974663cacb` | Drop per-edit whole-clip JSON encodes | `model_change` 8.30 to 1.07 ms, `undo_redo` 8.45 to 1.48 ms |
| 2026-11-30 | `2e016dd8eb` | Copy-on-write cold parts | `TimelineClip` 2,288 to 464 B, `Document` 656 to 144 B |
| 2026-11-30 | `cab8518797` | All 213 edits typed, adapter deleted | `keyframes.move` 27 ms to 3 µs, `split` 3.1 to 0.07 ms |
| 2026-11-30 | `5d63c5b2a8` | Typed step-pattern ops and merges | `edit-json.mjs` 88 to 27, step toggle 9.0 to 0.46 ms |
| 2026-11-30 | working tree | Typed `PatternExpand` + last 4 hits | `edit-json.mjs` 27 to 0 (`editJsonConversions` = 0) |
| 2026-11-30 | working tree | Metal sync + QML inspector passes (P1, P7a, P2–P4) | `playback` 11.53 to 2.46 ms, 18/19 Metal GUI steps <= 1.97 ms |

## 1. The 137-millisecond edit (November 27)

At the start of the week, the native timeline had one canonical data structure:
a 2.2 MB `QJsonObject`. Every registered edit had the signature
`std::function<QJsonObject(QJsonObject, const QJsonObject&)>`. Touch one note,
and the engine copied the whole document, compared all 2,000 clips against
their previous JSON to discover what moved, parsed the changed clips twice,
kept full before-and-after documents on the undo stack, and fired
`timelineChanged` (34 C++ listeners) and `clipsChanged` (27 listeners).

On the stress project, one edit took 137 ms mean (335 ms max). Forty edits
copied 1.16 GB across the C++/QML bridge. Committing a drag on a 2,000-note
clip took 240 to 292 ms before a single frame rendered.

Before changing any data structure, commit `964d824241` built the harness
([tst_timeline_perf.cpp](../../../native/timeline/tests/tst_timeline_perf.cpp))
and a ratchet file
([ui-120hz.json](../../../native/timeline/budgets/ui-120hz.json)) that only
accepted lower counter ceilings. The first phase split showed why guessing
would have wasted days: on a dense MIDI edit, 90 of 113 ms sat in listener
fan-out after the coarse change signal, while untyped `property var` bindings
cost only 0.3 ms per zoom frame. [STRATEGY.md](STRATEGY.md) locked that
evidence in as slices A1 through A9.

## 2. Clearing the noise before replacing the core (November 27–28)

The first two days cleared out the layers sitting on top of the document so the
core cost would stand alone:

- Typed clip fields replaced entity maps on the QML boundary (`72ed449f25`),
  and note drags switched from full-clip overwrites to typed patches
  (`d372cdbd25`).
- `ChangeSet` notifications replaced coarse model signals (`b172c93d88`,
  `b5675ccd21`), dropping C++ coarse connections from 35 to 0.
- Piano roll notes, the ruler, markers, automation curves, and lane clip chrome
  moved from QML `Canvas` and `Repeater` trees into C++ scene-graph items
  (`740ab3dc34`, `a2354c1f0a`, `2a42961faa`).
- Typed undo checkpoints and worker-thread savers (`f26815f494`) dropped save
  hashes from 40 to 0 and cut a dense note edit from 33.6 ms to 18.1 ms.

That took the timeline from 137 ms per edit to 18 ms, still more than twice a
120 Hz frame. The remaining wall was the JSON document itself.

## 3. Generating the typed tree from Zod (November 29)

Instead of hand-maintaining a second schema in C++, commit `ce24d519bb` added a
Zod definition walker
([generate-timeline-cpp.ts](../../../packages/protocol/scripts/generate-timeline-cpp.ts))
that emits `TimelineSchema.{h,cpp}` with lossless `fromJson`/`toJson` and an
`extras` map for unknown wire keys. A codegen check in CI guards drift against
the TypeScript schema.

The design
([typed-document.md](../../../native/timeline/docs/typed-document.md),
`b775fbe2e5`, revised after the Astra review in `486f0ffacf`) paired those
generated structs with `immer` v0.9.1 (`ce25e455a5`). Unchanged clips and notes
share memory across revisions, and `QUndoStack` keeps two typed roots instead
of serialized snapshots. Undo memory fell from ~373 KB per step to 3.5–6 KB.

One early surprise showed how strict round-trip fidelity had to be: generated
`fromJson` originally applied Zod `.trim()` rules during decode, which meant
loading and saving a file could silently mutate strings. Commit `8a773dd51b`
kept the exact wire value on decode and moved trimming to edit normalization.

## 4. Deleting `raw` across 1,252 call sites (November 29–30)

Next came the largest mechanical sweep: removing the `raw` `QJsonObject` member
from `Timeline`, `Track`, and `Clip`.

Commit `816dd42f77` moved the generated schema into `timeline-player` and added
a ratchet ([raw-reads.mjs](../../../native/timeline/tests/ratchets/raw-reads.mjs))
starting at a ceiling of 1,252 reads. Commit `717567c7ea` added generated
`<name>Or(fallback)` getters to match `raw.value(key).toX(fallback)` semantics,
and added [json-calls.mjs](../../../native/timeline/tests/ratchets/json-calls.mjs)
so `json(key)` could only read unknown `extras`. Then in `3e4a341b42`, eight
parallel agents converted every remaining call site to typed members and marked
the true I/O edges with `json-boundary`. The `raw` members were deleted. The
ratchet hit 0.

Deleting `raw` passed the core model tests right away, then the full gate run
(`65e92a0daa`, building all 227 `tst_*` targets and running all 286 tests one
by one) caught five silent semantic shifts that JSON had hidden:

- `canSave` stayed true after closing a document because `hasDocument` had
  previously checked whether `raw` was empty.
- An absent `automationMode` compared equal to `""` until comparisons became
  presence-aware.
- A `json-boundary` comment accidentally swallowed a `setTimeline` call in
  `tst_storyworkspace`.
- Integer schema fields parsed fractional keyframe samples as `0` until the
  generator learned to preserve fractional values in `extras`.
- `tst_colorspaceversion` compared the whole serialized document instead of the
  version field.

## 5. Cold parts and all 213 edits (November 30)

With `raw` gone, two big costs surfaced immediately. First, several UI
controllers (`StepSequencer`, `ClipInspector`, `PianoRoll`, `MusicPanel`,
`Assist`, and `MarkerWindowModel`) were still encoding whole clips or the whole
document back to JSON on every edit. Removing those in `974663cacb` dropped
`model_change` from 8.30 to 1.07 ms, `undo_redo` from 8.45 to 1.48 ms, and
`note_patch` from 2.87 to 0.61 ms.

Second, a typed `TimelineClip` weighed 2,288 bytes because every rare field (AI
prompt, versions, reframe, time remap, transitions) sat inline. Copying one
clip on every drag frame still burned memory. Commits `2e016dd8eb` and
`1a808d9d24` split rare fields into copy-on-write `<Name>Cold` parts (never
allocated when all defaults) while keeping drag-hot fields (`effects`,
`animations`, `paramCurves`, `audioEffects`) inline. `TimelineClip` shrank
from 2,288 to 464 bytes, `MidiNote` from 128 to 88, and `Document` from 656 to
144. Undo bytes per step fell by 2x to 3x across every drag and edit scenario.

Then came the edit registry itself. Every group of edits followed the same
discipline: write the typed version, run a differential parity suite row by row
against the old JSON edit (including no-ops, refusals, and error text), freeze
the outputs as expected fixtures, and delete the JSON implementation.

- Timing and trim (`1a808d9d24`, 19 edits, 239 parity rows): `trimClipEnd`
  dropped from 2.86 ms to 0.023 ms, `rippleTrimClipEnd` from 4.55 ms to
  0.32 ms, `moveClip` from 2.75 ms to 0.023 ms.
- Structure, keyframes, mixer, automation, music, MIDI, instruments,
  storyboard, and assistant (`cab8518797`): all 213 registered edits ran on the
  typed `immer` tree. The JSON edit adapter in `EditRegistry` was deleted, and
  its ratchet ceiling hit 0. On the stress document, `keyframes.move` fell from
  27 ms to 3 µs, `split` from 3.1 ms to 0.07 ms, and `delete_time` from 68 ms
  to 1.9 ms.
- Piano roll note moves (`0b9db8f021`): Option-Up/Down on 2,000 notes fell from
  51.8 ms to 1.1 ms, and `editJsonConversions` was added to the perf harness.

## 6. Hunting the last 88 JSON hits to zero (November 30)

Deleting the adapter proved edits no longer round-tripped the whole document,
but a new ratchet
([edit-json.mjs](../../../native/timeline/tests/ratchets/edit-json.mjs)) found
88 places where typed edit code still dropped down to `QJsonObject` internally.

Commit `5d63c5b2a8` typed step-pattern ops (178 parity rows, step toggle 9.0 ms
to 0.46 ms, `transpose_pattern` 11.0 ms to 0.89 ms), caption and text style
merges, and transition patches (48 rows). That cut `edit-json.mjs` from 88 to
27.

Twenty-three of those last 27 hits lived inside one file: the JSON pattern
expansion engine in
[PatternExpand.cpp](../../../native/timeline/src/midi/PatternExpand.cpp). The
next pass ported `expandPattern`, `midiToPattern`,
`deriveTrackAutomationFromPatterns`, `rowSchedule`, and `normalizePattern` onto
`schema::StepPattern`, `schema::MidiNote`, and `schema::TimelineClip`,
parity-tested every rate, swing, tie, loop, mono, probability, velocity,
transpose, and automation case, froze the fixtures, and deleted the JSON
engine. Then the final four stragglers in
[MidiNotes.cpp](../../../native/timeline/src/midi/MidiNotes.cpp),
[MusicSectionEdits.cpp](../../../native/timeline/src/edit/MusicSectionEdits.cpp),
and [ChannelEdits.cpp](../../../native/timeline/src/edit/ChannelEdits.cpp)
moved to typed structs.

All three edit-path ratchets now read zero: `raw-reads.mjs` 0/0,
`json-calls.mjs` 0/0, `edit-json.mjs` 0/0, and `editJsonConversions` is 0 in
every scenario. JSON now stays at the boundaries: save, server wire, assistant
payloads, clipboard, and export.

## 7. What surfaced once JSON got out of the way (November 30)

Removing JSON exposed what had been hiding behind it ([PLAN-3X.md](PLAN-3X.md)).

First, fixing offscreen Metal RHI in
[tst_timeline_perf.cpp](../../../native/timeline/tests/tst_timeline_perf.cpp)
(`QT_QUICK_BACKEND=rhi`) showed that software rendering had been skipping
`QQuickRhiItem` completely. On Metal,
[SceneEval.cpp](../../../native/timeline-player/src/preview/SceneEval.cpp) was
still serializing `tempoJson` and `animationsJson` 4,000 times per frame inside
`resolveBeat`, even when no clip had beat animations, and
[NoteLayerItem.cpp](../../../native/timeline/src/midi/NoteLayerItem.cpp) was
rebuilding 288-vertex velocity discs with runtime `std::cos`/`std::sin` on
every pitch nudge. Fixing those two cut `playback` on Metal from 11.53 ms to
2.46 ms and `note_nudge` from 8.79 ms to 2.26 ms.

Second, QML inspector bindings were now the slowest part of every edit:

- Replacing nested JS-array `Repeater`s in
  [KeyframeClipCustomCurves.qml](../../../native/timeline/qml/Inspector/KeyframeClipCustomCurves.qml)
  with C++
  [CustomCurvesModel](../../../native/timeline/src/edit/keyframes/CustomCurvesModel.h)
  dropped `keyframe_drag` object creations from 16,500 to 1,200, Metal GUI step
  from 7.47 ms to 1.61 ms, and `trim_drag` max frame from 111.4 ms to 21.0 ms.
- Gating
  [AdvancedMotion.qml](../../../native/timeline/src/motion/controls/AdvancedMotion.qml),
  [GenerationController](../../../native/timeline/src/ai/GenerationController.cpp),
  [ClipInspectorController](../../../native/timeline/src/edit/keyframes/ClipInspectorController.cpp),
  and the step toolbar menus cut per-step V4 allocation by 1 MB in `split` and
  `paste`, dropped `split` Metal GUI step from 3.73 ms to 1.72 ms, and brought
  all 19 scenarios under every counter ceiling on both software and Metal.

Four days earlier, one edit took 137 ms and copied 29 MB of JSON. Now the edit
function runs in under 0.25 ms, zero JSON conversions occur in the edit path,
and 18 of 19 scenarios finish their GUI step on Metal in under 2 ms.
