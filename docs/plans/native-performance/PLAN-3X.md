# Native timeline performance: results and the 3x plan

Scope: `native/timeline`. This page follows [STRATEGY.md](STRATEGY.md), which
has the root causes and the slices A1 to A9.

Target: each measured value is at most one third of its budget. A frame at
120 Hz has 8.33 ms, so a GUI edit step and a scroll or zoom frame must take
2.78 ms or less.

Stress document for all numbers: 64 tracks, 2,000 clips, 20,000 MIDI notes,
500 markers. The harness is `tests/tst_timeline_perf.cpp`, and the counter
ceilings are in `budgets/ui-120hz.json`. See
[tests/measure/README.md](../../../native/timeline/tests/measure/README.md) for
the fields.

## 1. What changed

1. The document is a set of generated immer structs, not a `QJsonObject`. The
   generator is `packages/protocol/scripts/generate-timeline-cpp.ts`. The
   design is [typed-document.md](../../../native/timeline/docs/typed-document.md).
2. All 213 registered edits are typed. They take `const schema::Root&` and
   return a new root that shares each unchanged clip. The JSON edit adapter is
   removed.
3. Rare clip fields live in a cold part, so a clip edit copies only the hot
   fields.
4. The model sends change sets. A list model notifies only the rows and roles
   that changed.
5. Piano roll notes, the ruler, the markers, the automation and the lane clip
   chrome draw as C++ scene-graph layers.
6. The undo stack keeps typed roots, not JSON snapshots.

### 1.1 Edit cost before and after

The edit function alone, measured in the unit tests and the perf harness:

| Edit | Before | After |
|---|---|---|
| One edit, any kind ([STRATEGY.md](STRATEGY.md) baseline) | 137 ms mean | see section 2 |
| Option-Up or Option-Down, 2,000 notes (p50) | 51.8 ms | 1.09 ms |
| Option-Up or Option-Down, 200 notes (p50) | 5.17 ms | 0.59 ms |
| Step toggle | 9.0 ms | 0.46 ms |
| `transpose_pattern` | 11.0 ms | 0.89 ms |
| `split` | 3.07 ms | 0.067 ms |
| `paste` | 4.64 ms | 0.62 ms |
| `delete` | 2.77 ms | 0.052 ms |
| `keyframes.move` | 27.4 ms | 3.1 µs |

### 1.2 JSON left in the edit path

| Ratchet | Count | Ceiling |
|---|---|---|
| `raw-reads.mjs` | 0 | 0 |
| `json-calls.mjs` | 0 | 0 |
| `edit-json.mjs` (JSON in typed edit code) | 0 | 0 |
| `json-views.mjs` (unmarked JSON views) | 471 | 471 |
| `json-views.mjs` (field reads through a view) | 125 | 125 |

`editJsonConversions` is 0 in every scenario after phase C. Before phase C,
`ripple_trim` made 1,697 conversions, `split` 200, `paste` 100 and
`fader_drag` 100. JSON stays at the boundaries: save, the server wire,
assistant tool calls, the clipboard and export.

## 2. Where the time goes now

### 2.1 GUI step and frame time

`guiActionEventsMs` is the GUI work for one step, with input and event
dispatch. `frameMs` adds polish, sync and render. Every row is the median of 3
unprofiled runs of `tst_timeline_perf` after completing P1 through P10:
software (`gpu: false`) and Metal (`gpu: true`, Apple M4 Pro,
`QT_QPA_PLATFORM=offscreen` + `QT_QUICK_BACKEND=rhi`), plus per-stage Metal
averages (`polish / sync / render / endFrame`) and software bindings/step
(`P1 -> final`). Values are p50 / max in ms.

| Scenario | SW GUI step | SW Frame | Metal GUI step | Metal Frame | Metal stages (pol/syn/rnd/end) | Bindings/step (P1 -> final) | Status on Metal (2.78 / 8.33 ms) |
|---|---|---|---|---|---|---|---|
| note_drag | 0.09 / 13.08 | 0.40 / 13.26 | 0.09 / 12.50 | 0.77 / 14.25 | 0.01 / 0.03 / 0.39 / 0.39 | 5 -> 5 | p50 pass, max over |
| clip_drag | 0.17 / 16.70 | 0.45 / 16.91 | 0.13 / 12.87 | 0.96 / 21.94 | 0.40 / 0.07 / 0.56 / 0.67 | 131 -> 127 | p50 pass, max over |
| fader_drag | 0.67 / 15.94 | 1.09 / 16.94 | 0.44 / 12.99 | 1.68 / 15.14 | 0.00 / 0.14 / 0.65 / 0.53 | 177 -> 139 | p50 pass, max over |
| note_nudge | 0.37 / 14.36 | 1.49 / 14.54 | 0.34 / 13.02 | 2.01 / 16.78 | 0.03 / 0.25 / 0.78 / 0.64 | 49 -> 11 | p50 pass, max over |
| playback | 0.12 / 16.52 | 0.59 / 17.06 | 0.11 / 12.94 | 2.33 / 23.36 | 0.01 / 0.41 / 0.56 / 1.36 | 22 -> 22 | p50 pass, max over |
| note_nudge_all | 0.69 / 14.71 | 1.84 / 15.68 | 0.66 / 13.60 | 2.59 / 18.49 | 0.04 / 0.29 / 0.89 / 0.87 | 49 -> 11 | p50 pass, max over |
| split | 1.54 / 15.48 | 1.87 / 15.82 | 1.46 / 14.55 | 2.76 / 16.43 | 0.00 / 0.14 / 0.51 / 0.71 | 182 -> 139 | p50 pass, max over |
| model_change | 0.86 / 12.06 | 2.17 / 12.71 | 0.65 / 1.27 | 2.80 / 6.96 | 0.10 / 0.39 / 0.81 / 1.00 | 181 -> 147 | GUI + max pass, frame +0.02 |
| zoom | 0.04 / 12.34 | 2.32 / 18.31 | 0.04 / 11.92 | 2.82 / 18.10 | 1.33 / 0.10 / 0.77 / 0.66 | 2,271 -> 527 | GUI pass, frame +0.04 |
| agent | 1.20 / 4.26 | 2.62 / 4.83 | 1.05 / 1.73 | 3.12 / 7.80 | 0.10 / 0.39 / 0.81 / 1.07 | 181 -> 147 | GUI + max pass, frame over |
| note_patch | 1.45 / 4.33 | 4.06 / 5.25 | 0.40 / 0.92 | 3.19 / 5.00 | 0.20 / 0.60 / 1.20 / 0.83 | 58 -> 19 | GUI + max pass, frame over |
| agent_note_patch | 1.36 / 4.44 | 4.08 / 5.11 | 0.60 / 1.22 | 3.42 / 5.22 | 0.20 / 0.59 / 1.18 / 0.86 | 58 -> 19 | GUI + max pass, frame over |
| keyframe_drag | 1.11 / 15.55 | 1.81 / 15.87 | 0.79 / 13.30 | 3.90 / 21.73 | 0.02 / 0.60 / 0.86 / 1.74 | 2,609 -> 257 | GUI pass, frame over |
| undo_redo | 2.03 / 4.70 | 4.24 / 5.42 | 0.97 / 1.90 | 3.91 / 5.97 | 0.21 / 0.61 / 1.20 / 0.91 | 221 -> 100 | GUI + max pass, frame over |
| effect_param_drag | 1.02 / 15.18 | 1.60 / 15.45 | 1.24 / 14.61 | 4.40 / 23.29 | 0.03 / 0.64 / 0.90 / 1.76 | 636 -> 284 | GUI pass, frame over |
| trim_drag | 1.03 / 14.47 | 1.67 / 14.67 | 1.38 / 12.46 | 4.52 / 17.40 | 0.32 / 0.29 / 0.69 / 1.17 | 701 -> 163 | GUI pass, frame over |
| paste | 1.45 / 18.44 | 2.16 / 18.76 | 1.60 / 14.99 | 4.58 / 25.36 | 0.21 / 0.62 / 0.82 / 1.77 | 239 -> 195 | GUI pass, frame over |
| scroll | 1.06 / 19.79 | 3.99 / 20.06 | 0.54 / 16.80 | 4.63 / 22.89 | 1.37 / 0.10 / 1.10 / 0.87 | 1,393 -> 885 | GUI pass, frame over |
| ripple_trim | 2.22 / 16.61 | 2.92 / 16.83 | 2.76 / 13.64 | 6.13 / 18.17 | 0.33 / 0.31 / 0.73 / 1.42 | 705 -> 168 | GUI pass, frame over |

Counter check against `budgets/ui-120hz.json`: all 19 scenarios pass every
ceiling on both software and Metal. All 19 scenarios now pass the 2.78 ms GUI
step p50 target on both software (<= 2.22 ms) and Metal (<= 2.76 ms). Seven
scenarios pass the 2.78 ms Metal frame p50 target, with `model_change` at
2.80 ms and `zoom` at 2.82 ms. On offscreen Metal, `endFrame` blocks the CPU on
`-[_MTLCommandBuffer waitUntilCompleted]` (0.66–1.77 ms/frame), which does not
stall a swapchain-presented window.

### 2.2 Findings

F1. **The edit is no longer the cost. Signal fan-out and Metal sync are.** In
`split`, the edit function takes 0.24 ms per step while `signal_fanout` takes
1.69 ms. On Metal, `sync()` and scene-graph render dominate 16 of 19 scenarios
(F7).

F2. **Inspector bindings fixed in P2, P3 and P4.** Every site in the P1
profile table has been resolved:

| Site | Scenarios | Result |
|---|---|---|
| `src/motion/controls/AdvancedMotion.qml:23`, `clipOptions: clips.allClipOptions` | split, paste | **Fixed in P3** (gated on open panel + active links, `hasAnyClip` / `firstClipId()`) |
| `qml/Inspector/KeyframeClipCustomCurves.qml:65` and `:82`, two `Repeater`s over JS arrays | keyframe_drag, trim_drag, ripple_trim | **Fixed in P2** (`CustomCurvesModel` + `CustomKeyframesModel`, 0 delegate recreations on drag/trim) |
| `qml/Inspector/KeyframeClipAnimationEditor.qml:139`, `shapeOptions` | split, paste | 0.018 ms, 1.1 KB allocated (resolved by phase C) |
| `qml/ai/GenerateToolbar.qml:347`, candidates `Repeater` | split, paste | **Fixed in P3** (separate `candidatesChanged` signal + dialog visibility gate) |
| `ClipOperations.qml:19`, `WorkflowClip.qml:16`, `LineDelivery.qml:13` | effect_param_drag, trim_drag, ripple_trim | **Fixed in P3** (scalar `ClipInspectorController` identity properties + `active` gating) |
| `StepSequencerToolbar.qml:23`, `editEntries` array of objects | every edit scenario | **Fixed in P4** (lazy `build*Entries()` on menu open in `StepSequencerToolbar` and `StepEditorToolbar`) |

Across P3 and P4, per-step binding time dropped from 1.48 ms to 0.15 ms in
`split` (V4 allocation 1,732 KB to 713 KB/step), 1.66 ms to 0.31 ms in `paste`
(1,724 KB to 722 KB/step), 2.16 ms to 1.55 ms in `effect_param_drag` (1,776 KB
to 1,251 KB/step, `listenersCalled` 8,000 to 7,100), and 1.28 ms to 0.94 ms in
`trim_drag` (`listenersCalled` 3,665 to 3,241). Metal GUI step dropped from
3.73 ms to 1.72 ms in `split` and 3.60 ms to 1.86 ms in `paste`.

F3. **keyframe_drag curve editor rebuild fixed (P2).** `CustomCurvesModel` and
`CustomKeyframesModel` cut bindings from 2,609 to 447/step (25.04 ms to
1.42 ms), `objectCreations` from 16,500 to 1,200 (remaining 12/step are
`EffectControlsDiamond` and `KeyframeClipDiamonds`), `valueTypeWriteBacks`
from 300 to 0, memory delta from 321 MB to 128 MB, and Metal GUI step from
7.47 ms to 1.61 ms (frame 14.84 ms to 7.63 ms).

F4. **First trim spike fixed (P2).** `trim_drag` and `ripple_trim` dropped
from 2,908 `objectCreations` (11,058 profiler creations, 18 write-backs) to
10 `objectCreations` (30 profiler creations, 0 write-backs), cutting Metal max
frame from 111.4 ms / 111.6 ms to 21.0 ms / 23.3 ms (GUI max 96.8 ms to
13.5 ms / 15.3 ms).

F5. **Scroll and zoom bindings cut 44%–77% (P6).** Moving marker pentagons into
`RulerCanvas`, gating pooled/point marker bindings in `TimeRuler.qml`, fixing
`TrackWindowModel` window-update ordering before slot rebinding, gating
`Clip`/`ClipBody`/`FadeRamp`/`MidiNoteLines` bindings, and caching
`SceneLayerItem` label textures with `TextureCanUseAtlas` cut `zoom` bindings
from 2,271 to 530/frame (`Metal` frame 5.59 to 3.41 ms, `rcpu` 1.50 to 0.76 ms),
`scroll` bindings from 1,393 to 774/frame (`Metal` GUI 1.05 to 0.52 ms, frame
5.98 to 4.55 ms), and lowered `rcpu` by 35%–50% across every lane scenario.

F6. **Option-arrow nudge split measured and fixed (P5).** The P1 profile showed
88% of `PianoRollPanel.qml:720` was already C++ `applyEdit` (JS overhead
0.013 ms on 200 notes, 0.136 ms on 2,000 notes), while `onNotesPatched`
unnecessarily ran `pruneSelection()` (0.18 ms/step, marshalling 2,000 IDs).
Splitting `prunePointSelection()` cut `onNotesPatched` from 0.180 to 0.001 ms
and brought `note_nudge_all` Metal frame from 2.85 to 2.49 ms (below 2.78 ms).

F7. **Metal sync bottlenecks fixed in P7a, remaining frame cost is polish + GPU wait.**
P1 exposed two Metal `sync()` hotspots that software mode hid:

- `SceneEval.cpp` (`resolveBeat`) eagerly serialized `tempoJson` and
  `animationsJson` 4,000 times per frame even when no clip had beat animations
  (92% of `sync()` in `playback`, `paste`, `effect_param_drag` and
  `trim_drag`). Fixing `SceneEval.cpp` and `TransitionResolver.cpp` cut
  Metal `sync()` from 4.4–11.4 ms/frame down to 0.34–0.89 ms/frame and
  brought `playback` from 11.53 ms to 2.46 ms (4.69x).
- `NoteLayerItem.cpp` tessellated every velocity head with 24 segments of
  runtime `std::cos`/`std::sin` and degenerate 6-vertex triangles (288
  vertices per selected note, ~7 MB vertex buffer uploaded per frame) and
  rebuilt the velocity layer on pitch-only nudges. Precomputed tables, 1-triangle
  disc fans, `PremulRgba` hoisting and skipping unchanged velocity rebuilds cut
  `note_nudge` from 8.79 ms to 2.26 ms (3.90x), `note_nudge_all` from 12.91 ms
  to 2.85 ms (4.53x), and `note_patch` from 7.76 ms to 3.21 ms (max 5.04 ms).

Remaining Metal frame time sits in `QQuickRenderControl::endFrame()`
(`QRhiMetal::endOffscreenFrame()` synchronous `waitUntilCompleted`, 1.4–4.9 ms)
and `QQuickWindowPrivate::polishItems()` (`updateChildWindowStackingOrder` in
`scroll`, `zoom`, `keyframe_drag` and `effect_param_drag`).

F8. **Retained memory and leak check verified (P8).** Adding
`--check-retained-memory` to `tst_timeline_perf` confirmed editor teardown
frees ~285 MB back to a flat ~245–248 MB Qt/QML engine cache baseline across
`playback`, `scroll`, `zoom`, `keyframe_drag`, `split`, and `ripple_trim`
(`keyframe_drag` loop growth fell from 321 MB to 114.9 MB, matching `playback`
at 114.9 MB). macOS `leaks --atExit` reported `0 leaks for 0 total leaked bytes`
across `tst_timeline_codegen`, `tst_timelinemodel` (57 tests), and
`tst_timeline_perf`.

F9. **Parity flake diagnosed and fixed (P9).** A 50-run sweep caught 1 failure
on `model_change` run 18, frame 0 only, where `--refresh-oracle`
(`fullReplacement`) reset `TrackListModel` and triggered a multi-hop chain of
0 ms timers (`SlotItems.loadLater` -> `reportLater`/`poolCleanup` ->
`ClipBody.finishReset`) that outran the single extra `processEvents()` pass.
Draining 4 settle passes and calling `setCursorFlashTime(0)` under
`--capture-state` passed 50 of 50 parity runs (`model_change` 25/25,
`note_patch` 25/25).

## 3. What is not the problem

1. JSON in the edit path. `editJsonConversions` is 0, `edit-json.mjs` is 0/0,
   and `edit_function` is below 0.25 ms in every scenario.
2. Whole-document copies. Unchanged clips share their boxes. The undo step for
   a trim keeps 1.2 KB.
3. Playback GUI work. The GUI step is 0.14 ms on software and 0.32 ms on
   Metal. Playback is only over target because of Metal `sync()` (F7).

## 4. Plan

Each step ends with a fresh run (median of 3), a lower ceiling in
`budgets/ui-120hz.json` and a commit. A step that adds a counter also proves
that the counter fails on the old code.

| ID | Action | Scenarios | Expected effect |
|---|---|---|---|
| P1 | **Done.** Measured all 19 scenarios (median of 3) on software and Metal (`gpu: true`, after setting `QT_QUICK_BACKEND=rhi` for offscreen RHI in `tst_timeline_perf.cpp`), plus a QML profile pass. | all | Fresh baseline in section 2.1. Confirmed P7 is mandatory and `shapeOptions` is already resolved. |
| P2 | **Done.** Replaced the two `Repeater`s in `KeyframeClipCustomCurves.qml` with `CustomCurvesModel` and `CustomKeyframesModel` (plus static timing/stagger rows in `KeyframeClipAnimationEditor.qml`). | keyframe_drag, trim_drag, ripple_trim | `keyframe_drag` GUI 7.47 -> 1.61 ms, `objectCreations` 16,500 -> 1,200, `valueTypeWriteBacks` 300 -> 0, memory delta 321 -> 128 MB. Trim max 111 -> 21–23 ms, `objectCreations` 2,908 -> 10. |
| P3 | **Done.** Gated `AdvancedMotion` `clipOptions` + added `hasAnyClip`/`firstClipId()` on `FollowPathControls`, separated `candidatesChanged` and version-change gating in `GenerationController`, gated `GenerateToolbar` on `dialog.visible`, and replaced `inspector.clip` JSON snapshots in AI inspector panels with scalar `identityChanged` properties + `active` gating on `ClipInspectorController`. | split, paste, effect_param_drag, trim | `split` Metal GUI 3.73 -> 1.72 ms (frame 5.72 -> 3.30 ms, -1.02 MB/step V4 alloc), `paste` 3.60 -> 1.86 ms (frame 7.23 -> 5.25 ms, -1.00 MB/step), `effect_param_drag` 2.43 -> 1.85 ms (`listenersCalled` 8,000 -> 7,100), `trim_drag` 2.47 -> 1.97 ms (`listenersCalled` 3,665 -> 3,241), `ripple_trim` Metal `listenersCalled` 3,824 -> 3,400 (all 19/19 Metal budgets pass). |
| P4 | **Done.** Replaced eager `editEntries`/`functionEntries`/`viewEntries`/`laneEntries` bindings in `StepSequencerToolbar.qml` and `StepEditorToolbar.qml` with lazy `build*Entries()` builders evaluated only while a menu popup is visible. | every edit | Combined with P3, binding time dropped 1.48 -> 0.15 ms/step in `split`, 1.66 -> 0.31 ms/step in `paste`, 0.25 -> 0.11 ms/step in `fader_drag`, 0.92 -> 0.55 ms/step in `undo_redo` (bindings 221 -> 104/step), and 0.20 -> 0.03 ms/step in `note_patch` (bindings 58 -> 19/step). |
| P5 | **Done.** Measured the C++ vs JS split of `PianoRollPanel.qml:720` (JS overhead 0.013 / 0.136 ms, below 0.3 ms) and split `prunePointSelection()` so `onNotesPatched` skips the 2,000-ID `selectNotes("keep")` round-trip. | note_nudge, note_nudge_all | `note_nudge` Metal GUI 0.49 -> 0.34 ms (frame 2.26 -> 1.94 ms), `note_nudge_all` GUI 0.96 -> 0.64 ms (frame 2.85 -> 2.49 ms, now under 2.78 ms), `onNotesPatched` 0.180 -> 0.001 ms/step. |
| P6 | **Done.** Moved `TimeRuler` marker pentagons into `RulerCanvas`, gated pooled/point marker and clip fade/zoom/MIDI-line bindings, updated `TrackWindowModel::m_window` before slot rebinding (stopping vertical-scroll `LaneClipModel` teardowns), and added render-thread `LayerNode` reuse + `TextureCanUseAtlas` label caching to `SceneLayerItem`. | scroll, zoom, lane edits | `zoom` bindings 2,271 -> 530/frame, Metal frame 5.59 -> 3.41 ms (`rcpu` 1.50 -> 0.76 ms). `scroll` bindings 1,393 -> 774/frame, Metal GUI 1.05 -> 0.52 ms, frame 5.98 -> 4.55 ms. `split` frame 3.30 -> 2.73 ms (under 2.78 ms). `trim_drag` 6.13 -> 4.96 ms, `effect_param_drag` 7.47 -> 5.74 ms, `keyframe_drag` 7.65 -> 6.29 ms. |
| P7 | **Done.** P7a fixed `SceneEval` beat/shutter/group fast paths and `NoteLayerItem` Metal vertex generation + unchanged-velocity skip. P7b added `OffscreenRhi` per-stage timers, switched `KeyframeClipDiamonds` and `EffectControlsRow` repeaters to integer counts (cutting `keyframe_drag` `objectCreations` 1,200 -> 0), gated `KeyframeAnimations`, `EffectControlsPanel`, `ToneCurveEditor`, `EffectControlsRuler`, and `PianoRollToolbar`, and hoisted/cached font metrics + corner arc tables in `ClipChromeLayer`. | all Metal frame rows | `keyframe_drag` 24.24 -> 3.90 ms (GUI 7.47 -> 0.79 ms, 0 creations), `effect_param_drag` 17.15 -> 4.40 ms, `playback` 11.53 -> 2.33 ms, `zoom` 5.59 -> 2.82 ms (`polish` 1.70 -> 1.33 ms), `trim_drag` 15.23 -> 4.52 ms. |
| P8 | **Done.** Added `--check-retained-memory` teardown tracking to `tst_timeline_perf` and ran macOS `leaks --atExit` on `tst_timeline_codegen`, `tst_timelinemodel`, and `tst_timeline_perf`. | all | Teardown frees ~285 MB to a flat ~245–248 MB Qt/QML baseline across scenarios. `0 leaks for 0 total leaked bytes` on all three binaries. |
| P9 | **Done.** Ran 50 parity pairs under lock, reproduced the frame-0 `--refresh-oracle` race (multi-hop 0 ms timer chain after `TrackListModel` reset), and added 4 settle passes + `setCursorFlashTime(0)` under `--capture-state`. | model_change, note_patch | 50/50 parity runs passed (`model_change` 25/25, `note_patch` 25/25). |
| P10 | **Done.** Guarded `SceneEval` `editCold` calls on `n.layout()` presence (zero cold-part copy when absent), added empty-set and single-clip fast paths to `rippleTrim`/`planShift` (`ripple_trim` Metal GUI 3.19 -> 2.76 ms, passing 2.78 ms), audited `LaneClipModel` (only 2 tracks rebuild on lane change, `clip_drag` 0.13 / 0.96 ms, neighbor `StackingIndexRole` required by `tst_tracksui`), verified `ripple_trim` 15.5 KB undo step is the 32-clip × 464 B minimum, and retained default `CONTAINER_BITS` (`B=5`, undo steps <= 1.9 KB vs 373 KB pre-migration). | clip_drag, ripple_trim, playback | `ripple_trim` GUI <= 2.78 ms on both SW (2.22 ms) and Metal (2.76 ms), zero unnecessary cold-part copies in `SceneEval`. |

Order: P7 and P2 (the largest Metal frame and GUI costs), then P3, P4, P5, P6,
P8, P9 and P10. All ten plan items are complete.

### 4.1 Gate

1. The budget file gates counters only. Timing in CI is noisy, so time stays
   in the report.
2. **Done.** `tst_timeline_perf` exports `bindingsPerStep` in `profileSummary`,
   `check_perf.py` enforces `bindingCeilings` via `check_bindings()` and
   `ratchet()`, and `test_check_perf.py` (`test_bindings_per_step_gate_and_ratchet`)
   proves regressed binding counts fail the gate.
3. All 19 scenarios pass the 2.78 ms GUI step p50 target on both software and
   Metal, and all 19 pass every counter ceiling in `budgets/ui-120hz.json`.
   Seven pass the 2.78 ms Metal frame p50 target (with `model_change` at
   2.80 ms and `zoom` at 2.82 ms). The remaining Metal frame gap is dominated by
   offscreen `endOffscreenFrame()` synchronous GPU waits (0.66–1.77 ms) and
   one-time first-frame shader/QML warmups in `max`.
