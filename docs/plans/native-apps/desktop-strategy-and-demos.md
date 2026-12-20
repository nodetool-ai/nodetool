# NodeTool desktop strategy and demos

Open [the interactive prototype](desktop-vision-visualizer.html) locally. Its
graph is an illustration of the editing experience. Its clocks, receipts and
provider states do not measure an installed app.

**Build one native desktop app around the existing editors.** A creator should
be able to open a project, play a local synth, change a graph while it runs,
and ask an agent to edit a cut without losing the selection or the work.

## 1. Start with the shipping graph

The [native graph roles](../../../native/node-editor/qml/EditorRoles.qml)
already distinguish the canvas and cards from the shell. The
[theme](../../../native/ui_primitives/qml/Theme.qml) sets the dark canvas to
`#0b0c0e`, grid to `#24272d`, card to `#16181d` and chrome to `#111215`.
The [native design](../../../native/ui_primitives/DESIGN.md) also supports
light mode, system appearance, text scaling and reduced motion.

Keep the header, typed ports, editable fields, collapsed status strip,
selection and error states. Preserve [resizable media previews](../../../native/node-editor/docs/preview-node-parity.md),
the [live audio visualizer](../../../native/node-editor/tests/media/LiveAudioVisualizerTest.cpp)
and [parameter edits during a run](../../../native/node-editor/README.md#examples).
A creator adjusting gain should never need to open a separate inspector.

### What changes in the studio view

- Give the output more room by folding secondary docks on request. Restore the
  previous layout on exit. Keep essential controls and transport visible.
- Keep existing data type colors. Reserve a warm accent for transport and
  the active execution path. Pair it with a label or icon. A held result,
  pending batch, live node and failed node must remain distinguishable.
- Keep preview cards on the canvas. Place the realtime picture beside the
  graph. A card can show a sampled preview without owning a live GPU surface.
  Keep transport and agent controls outside that surface.
- Show a named edit target, pending changes and an inspect action. Keep cost
  and timing visible when known. Distinguish an estimate from a settled charge.

Use the [whole-window comparison](../../native-node-editor-visual-comparison.md#whole-window-captures)
with identical graphs, zoom, run state, dimensions and theme for both captures.
Check light and dark, increased text scale, keyboard use and reduced motion at
1280 × 720 and on a large display. Compare a local synth, a media graph and
a pending generation. Record frame times and memory with the same graph.
Keep a change only if the task gets easier without hiding ports or errors.

## 2. One application, several windows

| Option | Decision |
| --- | --- |
| O1. A Qt desktop app | Target. One application identity, project session, menu and command routing. Detach Graph, Timeline and tools into independent windows. |
| O2. Electron launches Qt editors | Bridge. Maintain updates, migration and access to unported editors until the replacement passes the release checks. |
| O3. Embed Qt windows in Electron | Decline. This would add compositor, input focus and display scaling integration work to the bridge. |

**D1. Keep ownership explicit.** The shell owns navigation, selection and
window restoration. The daemon owns local SQLite, project writes, secrets,
the writer lock and change feed. The Node sidecar hosts providers, generation
recovery and agents. Keep plug-in isolation. Retain the browser app for cloud,
self-hosted use and transitional editors.

**D2. Keep the rendering contracts separate.** The timeline uses QRhi. The
[realtime presenter](../graph-runner-realtime.md#91-why-wgpu-native-and-not-qrhi)
uses wgpu-native in a child window. Detach the surface before destruction.
Exercise moving a playing window between displays, closing it and reopening
it. Pass a saved asset or rendered take to the timeline. Live texture exchange
needs its own lifetime, synchronization and device-loss tests. O1 can ship
without it.

**D3. Measure the transition.** Compare packaged builds on the same machine
and project. Report total idle memory across children, cold launch to first
successful scrub, warm link to focused selection, dropped frames and audio
underruns. Treat 400 MB idle, 0.8 s cold and 200 ms warm as candidate budgets.
Publish measurements with machine, display, sample count and cache conditions.

## 3. Handover

### Runtime

Audit [sidecar steps T1–T11](sidecar.md#8-steps) against working builds.
T11 moves the local server off direct SQLite access. Before enabling shared
editing, open one project from Electron and Qt, edit from both, test conflicting
writes, restart the daemon and verify recovery without a second writer.
Use `nodetool://open/<surface>/<documentId>?project=<projectId>&timeMs=<ms>&nodeId=<id>`.
Resolve the project through the user's authorized projects. Validate the
selection and time. A stale link must preserve the open document.

### Agent edits

Build on [Assistant Review](../../../native/timeline/README.md) and
[the MCP host](../../../native/timeline/src/mcp/TimelineMcpHost.cpp).
The default review flow stages edits. Inspect jumps to the affected range.
Keep commits a reviewed group and Reject drops the proposal. Direct mode
applies edits immediately. Label the mode in recordings.

Group calls only when the client supplies a reliable turn boundary. Otherwise
show individual calls. Preserve per-call undo and version history. Offer Undo
Turn only for an unambiguous group with a valid base revision. Preserve
unrelated manual changes. Mark overlapping edits stale and offer inspection
before reapplying. Test a manual trim between two calls, a document switch,
a failed call and a disconnect during review.

### Migration

Keep existing project folders, database and keychain identities. Verify an
upgrade on copies of real projects, including unsaved edits, missing media,
provider recovery and rollback. Offer opt-in migration through the updater.
Retain the previous launch path until Home, Chat, editor coverage, accessibility,
crash recovery and updates pass on macOS and Windows. Give Sketch, 3D and
Mini Apps a tested route before retiring Electron.

## 4. First minute

| Time | Creator action | Product response |
| --- | --- | --- |
| 0–10 s | Choose a goal from Home | Show film, graph, music and agent setup above the fold at 1280 × 720. Name requirements on each choice. |
| 10–30 s | Open [Live Synth in a Room](../../../native/node-editor/examples/live-synth.json) or a bundled image example | Run locally with networking disabled. Start sound only on explicit play. |
| 30–45 s | Change a parameter | Show the result in place. Undo restores the previous value. |
| 45–60 s | Save a copy or ask for help | Reopen the editable project. Ask for credentials only for the selected operation. |

Probe available runtimes and configured clients without blocking launch.
Distinguish a detected CLI, authenticated session, installed model and usable
provider. Never display secret values. For Claude Code, offer
`nodetool mcp install --claude --timeline` or
`nodetool mcp install --claude --node-editor` separately. Use `--codex` for
Codex. Explain the configuration change before installation. Verify the
selected editor responds. Add a local Live Cut project once packaged playback,
synth availability and offline media have passed on clean machines.

## 5. Recording plan

Use real project files and show one edit through playback. Label accelerated
segments. Capture at 60 fps where supported and report measured playback
separately. Check the phone crop, audio mix and legibility before posting.

| Demo | Shot sequence | Evidence required |
| --- | --- | --- |
| X1 · A terminal agent edits a cut | 0–4 s prompt, 4–18 s edit and review, 18–32 s playback and a manual change | Rehearse the actual command catalog, including MIDI and JUCE device discovery. Verify the cut remains editable. |
| X2 · A custom shot picker | 0–5 s brief, 5–16 s labeled build, 16–35 s send a take to the timeline | Run the generated QML tool in the packaged host. Verify the target project and persisted asset. |
| X3 · Replace one shot | 0–7 s original, 7–14 s select and regenerate, 14–24 s compare | Verify unchanged neighbors, recoverable old take and actual generation time. |
| X4 · Sound drives light | 0–6 s shared gain control, 6–14 s hold it fixed and change the source, 14–22 s playback | Require WP22 and physical sync evidence. Use the supported audio graph. Claim JUCE input only after verifying that route. |
| X5 · Edit a running game | 0–6 s gameplay, 6–15 s change a rule, 15–28 s resume | Verify reload behavior and measured frame pacing in the same scene. |
| X6 · Open the project receipt | 0–14 s finished cut, 14–26 s open the ledger and sources | Reconcile every charged attempt, including retries. Use the observed total and flag unavailable prices. |

### Proposed `--demo-mode`

Apply a temporary 1.3× scale and hide developer noise. Keep errors and review
prompts visible. Place the action label beside the picture and derive it from
real tool events. Redact private paths and prompts. Make frame statistics and
the project receipt optional. Hide absent values. Rehearse with UI automation
and MCP, then verify that exit restores the user's layout and scale.

## 6. Execution sequence

| Milestone | Work | Exit evidence |
| --- | --- | --- |
| A1 | Capture the native baseline and refine presentation | Matched captures and interaction checks from section 1. A first-time user can start an offline example. |
| A2 | Record X1 with review and handover | A recorded, reproducible edit using the packaged relay. A subsequent manual edit survives undo. |
| A3 | Integrate the live picture | Verify [WP16](https://github.com/nodetool-ai/nodetool/issues/7407), [WP19](https://github.com/nodetool-ai/nodetool/issues/7410) and [WP20](https://github.com/nodetool-ai/nodetool/issues/7411). A shared control changes gain and shader amount during a delayed batch. Transport continues across swaps. |
| A4 | Record X4 | Pass [WP22](https://github.com/nodetool-ai/nodetool/issues/7413) with fixed controls and changing audio. Resolve [WP04](https://github.com/nodetool-ai/nodetool/issues/7395) physical sync and measure the actual recording. |
| A5 | Release the native shell | Pass bridge, upgrade, rollback, offline onboarding and window lifecycle checks. Switch the default installer after the opt-in rollout. |

Begin the daemon audit, shell and first-run work alongside A1. WP22 tap work
can start after WP19. Its [editor acceptance](../graph-runner-realtime.md#editor-acceptance)
requires WP20. X2, X3, X5 and X6 each ship when their evidence is ready.
Browser parity, export and isolated kernels keep their own milestones in the
[realtime implementation plan](../graph-runner-realtime-issues.md).
