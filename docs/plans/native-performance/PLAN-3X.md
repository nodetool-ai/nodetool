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
| `edit-json.mjs` (JSON in typed edit code) | 5 | 27 |
| `json-views.mjs` (unmarked JSON views) | 471 | 471 |
| `json-views.mjs` (field reads through a view) | 125 | 125 |

`editJsonConversions` is 0 in every scenario after phase C. Before phase C,
`ripple_trim` made 1,697 conversions, `split` 200, `paste` 100 and
`fader_drag` 100. JSON stays at the boundaries: save, the server wire,
assistant tool calls, the clipboard and export.

## 2. Where the time goes now

### 2.1 GUI step and frame time

`guiActionEventsMs` is the GUI work for one step, with input and event
dispatch. `frameMs` adds render and sync on the software backend (`gpu:
false`). The values are p50 / max in ms.

| Scenario | GUI step | Frame | Status against 2.78 ms |
|---|---|---|---|
| note_drag | 0.10 / 14.3 | 0.40 / 14.5 | pass |
| fader_drag (C) | 0.82 / 14.3 | 1.33 / 15.5 | pass |
| playback | 0.96 / 34.8 | 2.98 / 36.1 | frame over |
| note_nudge | 0.99 / 21.1 | 4.39 / 21.3 | frame over |
| note_patch | 1.08 / 4.2 | 4.10 / 4.8 | frame over |
| model_change (C) | 0.93 / 4.2 | 3.39 / 5.5 | frame over |
| agent (C) | 1.32 / 4.1 | 3.84 / 5.7 | frame over |
| clip_drag (C) | 0.12 / 16.4 | 3.47 / 36.5 | frame over |
| trim_drag (C) | 2.02 / 101.0 | 3.62 / 105.9 | max and frame over |
| undo_redo (C) | 2.30 / 5.1 | 4.93 / 6.2 | frame over |
| split (C) | 3.02 / 21.4 | 5.10 / 19.8 | over |
| ripple_trim (C) | 3.23 / 101.7 | 6.93 / 125.5 | over |
| paste (C) | 3.31 / 24.1 | 5.91 / 22.8 | over |
| note_nudge_all | 3.32 / 22.7 | 7.81 / 22.9 | over |
| effect_param_drag | 4.18 / 30.3 | 4.70 / 30.6 | over |
| scroll | 4.80 / 20.8 | 5.12 / 21.1 | over |
| zoom | 5.01 / 23.2 | 5.67 / 23.5 | over |
| keyframe_drag | 10.66 / 23.7 | 10.90 / 23.9 | over |

Rows marked (C) take the GUI step from the phase C run, median of 3. All other
values, and every frame value, come from single runs on 2026-11-30 before
phase C. Section 4 starts with a fresh measurement of every row.

### 2.2 Findings

F1. **The edit is no longer the cost. The listeners are.** In `split`, the
edit function takes 0.32 ms of a 3 ms to 4 ms step, and the signal fan-out
takes 3.0 ms. Each scenario shows the same order: `signal_fanout` is the
largest phase.

F2. **A few inspector bindings rebuild on every document change.** The QML
profile names the sites (time and allocation for each step):

| Site | Scenarios | Cost for each step |
|---|---|---|
| `src/motion/controls/AdvancedMotion.qml:23`, `clipOptions: clips.allClipOptions` | split, paste | 1.5 ms to 1.7 ms, about 1 MB allocated |
| `qml/Inspector/KeyframeClipCustomCurves.qml:65` and `:82`, two `Repeater`s over JS arrays | keyframe_drag, trim_drag, ripple_trim | 4.4 ms binding and 1.5 ms object creation in keyframe_drag |
| `qml/Inspector/KeyframeClipAnimationEditor.qml:139`, `shapeOptions` | split, paste | 0.3 ms |
| `qml/ai/GenerateToolbar.qml:347`, candidates `Repeater` | split, paste | 0.3 ms |
| `ClipOperations.qml:19`, `WorkflowClip.qml:16`, `LineDelivery.qml:13` | effect_param_drag, trim_drag, ripple_trim | 0.1 ms to 0.15 ms, 80 KB to 126 KB each |
| `StepSequencerToolbar.qml:23`, `editEntries` array of objects | every edit scenario | 0.1 ms to 0.3 ms |

Phase C changed `FollowPathControls` (the source of `allClipOptions` and
`shapeOptions`). The fresh measurement must confirm how much of that cost is
left.

F3. **keyframe_drag rebuilds the curve editor on each move.** It runs 2,609
bindings and creates 600 objects for each step: 60,000 creations in 100
steps.

F4. **The first trim move creates 11,058 objects.** That is the 100 ms max in
trim_drag and ripple_trim. The profile puts part of it in the same curve
editor `Repeater` (F3).

F5. **Scroll and zoom run too many bindings for each frame.** Scroll runs
1,385 bindings and zoom 2,270 for each frame. Scroll also creates 3,595
objects in 120 frames. The top sites are `TimeRuler.qml:155`, `:158` and
`:239`, `TrackLane.qml:67` and `ClipBody.qml:479`.

F6. **The Option-arrow key handler is the cost of a note nudge.**
`PianoRollPanel.qml:720` (`Keys.onPressed`) takes 0.8 ms for each step with
200 notes and 1.7 ms with 2,000 notes. That includes the typed
`moveSelection` call. The split between the JS and the C++ call is not
measured yet.

F7. **Render and sync add about 3 ms for each frame on the software
backend.** `note_patch` has a 1.08 ms GUI step and a 4.10 ms frame. The
harness ran without a GPU. A Metal run must decide if this cost is real on the
target machine.

F8. **Memory grows by 115 MB to 336 MB in each scenario run.**
`mallocInUseAfter` minus `mallocInUseBefore` includes the window, the delegates
and the caches that the run creates, so this number is not a leak by itself.
keyframe_drag grows the most (336 MB), which matches F3. The undo stack keeps
15.5 KB for each ripple_trim step and 1.2 KB for each trim_drag step.

F9. **The parity check fails sometimes.** 5 of 15 parity runs of
model_change and note_patch failed and then passed on rerun. The cause is not
known.

## 3. What is not the problem

1. JSON in the edit path. `editJsonConversions` is 0 and the edit function is
   below 0.4 ms in every scenario.
2. Whole-document copies. Unchanged clips share their boxes. The undo step for
   a trim keeps 1.2 KB.
3. Playback. The GUI step is 0.96 ms. Only the frame on the software backend
   is over target.

## 4. Plan

Each step ends with a fresh run (median of 3), a lower ceiling in
`budgets/ui-120hz.json` and a commit. A step that adds a counter also proves
that the counter fails on the old code.

| ID | Action | Scenarios | Expected effect |
|---|---|---|---|
| P1 | Measure every scenario on HEAD after the engine and phase C commits, median of 3, also on Metal (`gpu: true`). | all | A current baseline. It decides P7. |
| P2 | Replace the two `Repeater`s in `KeyframeClipCustomCurves.qml` with a C++ list model for the curves and the keyframes, with row-level `dataChanged`. A move changes one row. | keyframe_drag, trim_drag, ripple_trim | keyframe_drag GUI step from 10.7 ms to below 1 ms. The 100 ms first trim move falls with F4. |
| P3 | Give the inspector option lists (`allClipOptions`, `shapeOptions`, the generate candidates, `ClipOperations`, `WorkflowClip`, `LineDelivery`) a C++ model that updates only on a change kind that affects it, such as a clip added, removed or renamed. A timing edit does not touch them. | split, paste, effect_param_drag, trim | About 2 ms less for each step in split and paste. |
| P4 | Make `editEntries` in `StepSequencerToolbar.qml` static. Bind `enabled` to separate properties. | every edit | 0.1 ms to 0.3 ms for each edit. |
| P5 | Measure the C++ part of `moveSelection` in the nudge. Move the key decision to a C++ shortcut handler if the JS part is above 0.3 ms. | note_nudge, note_nudge_all | note_nudge_all GUI step below 2.78 ms. |
| P6 | Cut the bindings for each scroll and zoom frame. Draw the `TimeRuler` text and ticks in the existing ruler scene-graph layer. Reuse lane and clip delegates instead of creating them on scroll. | scroll, zoom | Frame p50 below 2.78 ms. |
| P7 | If the Metal run of P1 still shows 3 ms of render and sync, profile the scene graph (batches, uploads, text nodes) for one note_patch frame. | all frame rows | Frame p50 below 2.78 ms. |
| P8 | Add a retained-memory check: run a scenario, tear the window down, and compare `mallocInUse` with the value before the window. Run AddressSanitizer leak detection on tst_timeline_perf. Then the Astra review checks the typed document for leaks. | all | Separates a leak from caches (F8). |
| P9 | Find the cause of the parity flake in model_change and note_patch. Run the parity check 50 times under the lock and record each failure. | model_change, note_patch | A stable gate. |
| P10 | Close the open items from the perf round notes: the `clip_drag` lane change (`LaneClipModel` notifies about 7 lanes for each move), the `SceneEval` cold-part copy (1,840 B for each patched clip), the immer branching factor (`CONTAINER_BITS`), and the 15.5 KB undo step of ripple_trim. | clip_drag, ripple_trim, playback | Smaller frames and undo memory. |

Order: P1, then P2 and P3 (the largest costs), then P4, P5, P6, P7, P8,
P9 and P10.

### 4.1 Gate

1. The budget file gates counters only. Timing in CI is noisy, so time stays
   in the report.
2. Add a counter for bindings run in each step, from the QML profile. Then
   the fixes in P2 to P6 lock as counter ceilings.
3. The 3x target is met when each row in section 2.1 has a GUI step p50 and a
   frame p50 of 2.78 ms or less, and a max below 8.33 ms, on Metal, median of
   3.
