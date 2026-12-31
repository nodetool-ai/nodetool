# Timeline editor

The [web editor](../../editor_host/timeline/components/TimelineEditor.tsx)
at `/timeline/:sequenceId` mounts the
[Timeline package](../../../../packages/timeline-editor/README.md).
The package owns tracks, playback and editing. The
[web host](../../editor_host/timeline/) supplies generation, linked documents
and workspace panels. This directory keeps the earlier imports working.

## Editing model

The tracks region follows the editing habits of Premiere and Final Cut, on
a keyboard layout the user picks in the shortcut sheet (`?`):
[`timelineKeymap.ts`](../../../../packages/timeline-editor/src/components/timelineKeymap.ts) holds the two layouts and the window handler in
`TracksRegion` resolves every key through it.

- **Ripple** (toolbar toggle): trims and Delete close the gap they would
  leave, on every unlocked track. Shift+Delete ripple-deletes regardless.
  Ctrl-drag on a clip edge rolls the cut with its neighbour. Close gap sits
  in the empty-lane menu.
- **Drop modes** (toolbar): Overwrite, Insert or Overlap decide what a
  dropped clip does to the clips under it; Ctrl on release forces Insert.
- **Edit points**: clicking a trim handle selects that edge. E extends it to
  the playhead, Ctrl+Alt+arrows nudge it a frame (Alt+, and Alt+. in the Final
  Cut layout).
- **Transitions on the cut**: drag the wedge's right edge for length,
  Ctrl+D (Ctrl+T in the Final Cut layout) cross-fades into the selected clips
  (the predecessor is extended under them), the clip menu adds or removes one.
- **Audio fades**: a clip the mixer sounds (audio, video, midi) carries a grip
  at each top corner — drag it inward for a fade in or out, back to the corner
  to remove it. Right-clicking a grip picks the curve: Linear, S-curve, +3 dB
  or -3 dB, the same four Final Cut offers. Alt+T fades the selection in and
  out by half a second, the clip menu does the same for one clip, and the
  inspector's Audio section edits both lengths and both curves. The preview
  and the server export ramp along the same curve.
- **Keyframes**: Opacity, Position, Scale, Rotation and the 3D camera rows
  work like Premiere's Effect Controls. The stopwatch turns animation on,
  then every edit keys the value at the playhead. An animated row shows a
  lane of its keyframes with ◀ ◆ ▶ to step, add or delete, drag to retime
  and right-click for easing. The math is `Inspector/keyframeRows.ts`. The
  clip draws its keyframes as diamonds that drag the same way, and a preview
  gizmo drag on an animated part keys it. Alt+K toggles a keyframe on the
  last row touched.
- **Source viewer** (Source tab): mark in and out on the explorer's selected
  asset, then Append, Insert or Overwrite it at the playhead.
- **Playback**: J/K/L shuttle, I/O mark a loop range shown on the ruler, M
  adds a marker, Up/Down step between cuts.
- **Zoom and pan**: Ctrl/Cmd+wheel zooms at the cursor, and so does a macOS
  trackpad pinch — Chromium reports one as a synthetic ctrlKey wheel, Safari as
  WebKit gesture events, and both land on the same anchored zoom. A two-finger
  horizontal swipe or Shift+wheel pans the lanes.
- **Source slip**: Alt+horizontal wheel over a video or audio clip, or a drag
  with the Slip tool, moves its source window while leaving its sequence
  position unchanged.
- **Tools**: the toolbar follows Premiere's Tools panel. Select, Track select
  (every clip from the click on), Ripple edit, Rolling edit, Rate stretch,
  Cut and Slip. The edge tools pick the mode in `useClipTrim`'s
  `trimModeFor`; the body tools (Cut, Slip, Track select) act in
  `useClipDrag`.

## Simple and Expert modes

The editor opens in Simple mode. The document bar keeps the title, the save
state, undo, the canvas size and frame rate chips (they open Project
settings), the Simple / Expert switch and Export. On phones the bar has no
room for the switch or the chips, so Simple and Expert sit in the ⋮ menu,
which holds nothing else in Simple mode. The preview sits over the
tracks with no dock and no status bar. Its bar keeps Go to start, Play, the
timecode, mute and full screen. The tracks toolbar keeps Generate, Add track and
zoom, and each track header is one row: glyph, name, index and one show or
mute toggle. The context menus and keyboard shortcuts work as in Expert mode,
except Alt+M, because DAW mode is Expert mode's.

Expert mode adds the dock and its workspaces, DAW mode, the full toolbars,
track controls and the status bar. The
[web host](../../editor_host/timeline/TimelineEditorMode.ts) saves the choice
per user in localStorage. The editor provides
[`TimelineSimpleModeContext`](../../../../packages/timeline-editor/src/stores/TimelineEditorMode.ts),
so `TracksRegion`, `TrackHeader` and
`PreviewArea` drop their expert controls only inside a Simple-mode editor. The
lab shows both modes (`daw-lab.html?view=editor`, add `&mode=expert`).

## Workspaces

On desktop the panels use the [shared dock](../../../../packages/editor-kit/src/dock/).
The panel list and the built-in workspaces are defined in
[`TimelineDockLayout.ts`](../../../../packages/timeline-editor/src/stores/TimelineDockLayout.ts), and the
panel titles and icons are in [`dock/timelinePanels.tsx`](../../../../packages/timeline-editor/src/components/dock/timelinePanels.tsx).

| Panel id | Title | Default region |
| --- | --- | --- |
| `program` | Program (DAW in DAW mode) | Viewport |
| `source` | Source | Viewport |
| `tracks` | Timeline | Bottom |
| `transcript` | Script | Left |
| `storyboard` | Storyboard | Left |
| `inspector` | Inspector | Right |
| `effectControls` | Effect Controls | Right |
| `motion` | Motion | Right |
| `color` | Color | Right |
| `shot` | Shot | Right |
| `instruments` | Instruments | Right |
| `assistant` | Assistant | Right |
| `ai` | AI | Right |
| `history` | History | Right |
| `code` | Code | Right |

The right group follows the native editor's order and ids, and
`native/timeline/src/dock/TimelineDockPolicy.cpp` ports the same list. Each clip control
has one panel, all in
[`Inspector/TimelineClipPanels.tsx`](../../editor_host/timeline/components/Inspector/TimelineClipPanels.tsx) except
the Inspector:

- **Inspector**: what the clip is. Identity, takes, text, shape, 3D, MIDI,
  Media, Timing, caption style and Transition.
- **Effect Controls**: Render or Audio, Transform, Effects, Mask, Matte and
  Time remap.
- **Motion**: Animate and Audio drive.
- **Color**: the Color section.
- **AI**: the generation form of a generated clip, AI edit, Extend, Image to
  video, line delivery, Subject matte, Smart reframe and Tracking. Native keeps
  Smart reframe and Follow object in its Motion panel.

`program` and `tracks` are required and cannot be hidden. Source, Shot,
Instruments, Code and, when the sequence has one, Script open only when they
have something to show. Until then Open Source and the other panel commands
show a short notice.

The four built-in workspaces, in menu order. Editing is the default.

- **Editing**: Script on the left, Program and Source over the Timeline, and
  the right group with Inspector active.
- **Script**: Source hidden and a wider Script column.
- **Assistant**: Assistant active in the right group, which is wider, with
  Script and Source hidden.
- **Review**: Program and Timeline only. Script, Source and the right group
  are hidden.

The layout menu switches between the built-in workspaces and saved layouts.
Save layout as saves the current one, and Rename layout and Delete layout
apply to saved layouts only. Reset to saved layout re-applies the layout you
last chose and discards moves, resizes and hidden panels made since. The
Panels section shows and hides each panel.

The keys below are bound in the shared part of
[`timelineKeymap.ts`](../../../../packages/timeline-editor/src/components/timelineKeymap.ts), so both keyboard layouts use
them. Shift+Space on a tab comes from the shared dock.

| Key | Action |
| --- | --- |
| `` ` `` | Maximize or restore the panel group under focus, or the one last clicked |
| Ctrl+`` ` `` | Program monitor full screen |
| Alt+Shift+1 to 4 | Switch to Editing, Script, Assistant or Review |
| Alt+Shift+0 | Reset the workspace |
| Shift+Space on a tab | Maximize that tab's group |

The command menu lists the same actions, such as Open Inspector and Workspace: Script.

Layouts persist per user in browser storage under `nodetool.timeline-layout.v1`.
The full key adds `:user:<id>` for a signed-in user and `:anonymous` otherwise,
so layouts do not follow the user to another browser.

## Phone layout

Below the `sm` breakpoint (`useTimelineIsMobile`, matching `MobileClassProvider`
and the sketch editor) the shell drops to one column:

- **TimelineDocumentBar** keeps Export as its one button. The Workspace menu
  and the panel toggles leave, and Video / DAW moves into the ⋮ menu with
  Settings, Save as asset and the other exports.
- **Preview** takes the full width. Inspector, Effect Controls, Motion,
  Color, AI, Assistant, History, and the script transcript move into a bottom
  sheet opened from the status bar, so
  preview and tracks — the two you need at once — stay stacked and both usable.
- **Track headers** narrow to 132px and drop the reorder grip (HTML5 drag
  doesn't fire from touch) and the type glyph (the V1 / A1 chip already carries
  the type). The control row scrolls: an audio track has six toggles and the
  header fits four.
- **Toolbar** buttons go icon-only on a 44px row.

Touch gestures, since a phone has no right-click, no hover, and no Ctrl+wheel:

| Gesture | Effect |
| --- | --- |
| Long press a clip | Clip menu (split, duplicate, lock, replace, delete) |
| Long press empty lane | Lane menu (add text, add generated clip) |
| Drag a clip | Move it, across tracks included |
| Drag a clip edge | Trim (22px hit area, 8px visible grip) |
| Drag empty lane | Scroll the timeline — marquee select is mouse-only |
| Two-finger pinch | Zoom, anchored between the fingers |
| Drag the divider | Resize the tracks panel |

Long press is `useLongPress`, which composes with the existing pointer handlers
rather than replacing them, so a hold and a drag can share one element.

## Asset Drag-and-Drop

### From the Storyboard panel → TrackLane

The Storyboard panel (`storyboard/TimelineStoryboardPanel.tsx`) lists one
board's shots. It opens on the first board the cut links to. Drag a shot onto
a video or overlay lane, or onto the empty area below the tracks to create a
video track. Press Enter on a focused shot to place it at the playhead.

The clip is the clip assembly lays down for that shot: `shotClipPlacements` in
`@nodetool-ai/timeline` resolves the picture, length and source window by the
rules of `buildStoryboardTimeline`. The clip carries `storyboardBoardId` and
`storyboardShotId`, so it follows the shot's selected take. A video shot also
gets its audio twin on a free audio track (`shotAudioClip`). A shot with no
picture yet cannot be dragged. The drop uses the drop mode and snapping of an
asset drop and is one undo entry (`dnd/shotToClipAdapter.ts`).

### From AssetExplorer → TrackLane (supported)

Drag any image, video, audio or 3D-model asset from the `AssetExplorer` panel
and drop it onto a compatible track lane:

| Asset type | Valid track types |
|-----------|-------------------|
| `image/*` | `video`, `overlay` |
| `video/*` | `video`, `overlay` |
| `audio/*` | `audio` |
| `model/*` | `video`, `overlay` |

A clip is created at the drop position with:
- `sourceType = "imported"` and `status = "generated"` (the asset *is* its output).
- `durationMs` derived from `asset.duration` (× 1 000 to convert seconds → ms),
  falling back to 4 000 ms for assets without duration metadata.
- `currentAssetId` pointing to the dragged asset.

A model lands as a `model3d` clip carrying `DEFAULT_MODEL3D_STYLE` — 3D is
picture, so it goes where a title goes and never onto an audio lane. A glTF
has no duration of its own, so the clip is 4 000 ms long whatever the asset
says. A `.glb` or `.gltf` name also reads as a model wherever the whole asset
is known (`assetToClip`), which covers an upload typed
`application/octet-stream`; a lane drop matches on the content type alone.
The same clip is one click away without a drag: the lane's add-clip menu has
a "3D model" entry listing the library's models.

Dropping onto an incompatible track (e.g. audio onto a video lane) shows a
brief warning banner and does **not** create a clip.

### From OS file system → Timeline (out of scope)

Dragging a file directly from the operating system's file explorer into the
timeline is **not** supported. The recommended workflow is:

1. Drop the file onto the `Dropzone` in the `AssetExplorer` panel.
   The file is uploaded and appears as a new asset in your library.
2. Once the upload completes, drag the resulting asset from `AssetExplorer`
   onto the desired track lane in the timeline.

This keeps the upload and clip-creation paths separate, ensures assets are
persisted in the database before being referenced by a clip, and avoids
partial-upload states in the timeline document.

## MIDI tracks

A `midi` track carries clips whose content is notes rather than a file, played
by the track's own synth. It mixes exactly like an audio track — gain, fades,
mute/solo, the DSP chain, the offline export — because the notes become an
`AudioBuffer` before they reach any of that.

- **Milliseconds stay the master clock.** A note's `startTick` / `durationTick`
  are ticks (960 per quarter note) counted from its clip's *content* start, so
  trimming the clip hides notes instead of deleting them, and a split copies
  them and moves `inPointMs`. Reading a tick as a time needs the tempo, so
  `setTempo` rescales every midi clip around `tempo.offsetMs` through
  `rescaleClipsForTempo` and leaves every other clip where the editor put it —
  a picture cut does not move because the music got slower.
- **The track owns the instrument**, not the clip: moving a clip to another
  midi track changes its sound. A new midi track gets
  `DEFAULT_MIDI_INSTRUMENT`.
- **Render path**: [`preview/midiRender.ts`](../../../../packages/timeline-editor/src/components/preview/midiRender.ts) turns a clip into a mono buffer with
  the pure renderer in `@nodetool-ai/timeline/midi`, caches it under
  `midiRenderKey` (notes + window + tempo + instrument + sample rate) and runs
  it in a module worker when the host has one. `AudioGraph` takes
  `{ clip, buffer }` where an audio clip gives `{ clip, assetUrl }`; everything
  downstream is unchanged. An edit while playing moves the render key, and the
  audio top-up pass stops that clip's sources and re-adds it at the playhead.
  [`render/renderAudio.ts`](../../../../packages/timeline-editor/src/components/render/renderAudio.ts) renders midi clips inline on the offline context, so
  an export sounds like the preview. [`preview/audition.ts`](../../editor_host/timeline/components/preview/audition.ts) plays one note
  through the same voice on its own short-lived context.
- **Not supported on a midi clip**: `speedMultiplier` and `timeRemap`. The
  validator rejects them; the editor ignores them.

### Editing a part

- **Tempo** lives in Project settings (in the document bar's ⋮ menu): BPM, time
  signature and where beat one sits. It is document state the autosave already
  carries, so applying it calls the store's `setTempo` rather than the
  `width`/`height`/`fps` PATCH the same dialog does — and the dialog says what
  the change will do to the parts already in the document.
- **Bars ruler and grid**: the toolbar's Bars toggle switches `TimeRuler` from
  timecode to bar lines with beat ticks (`rulerMode` on `TimelineUIStore`; the
  tick list is `computeBarRulerTicks` in `Tracks/tempoGrid.ts`, so the labels
  are testable without a canvas). The division select next to it sets
  `gridDivision` — bar, beat, or a note value — which is what `collectSnapCandidates`
  offers as extra snap targets, over the visible range only, whenever the
  magnet is on and the document either has a midi track or is read in bars.
  The status bar's readout follows the ruler: bar.beat.tick in bars mode,
  timecode otherwise.
- **Detect beats** on an audio or video clip's context menu decodes the clip
  in the browser, measures its tempo with `analyzeOnsets`, then sets the
  document tempo and drops a "Bar N" marker on every bar inside the clip in
  one undo step (`useDetectClipBeats`). The ruler switches to bars. A clip
  without a steady beat changes nothing.
- **Instrument**: a midi track header carries a preset select
  (`MIDI_INSTRUMENT_PRESETS`, reading "Custom" when the voice matches none) and
  an Edit toggle that expands `TrackInstrumentPanel` under the row, the way the
  DSP chain editor does. Waveform, ADSR, cutoff (log 20 Hz–20 kHz), resonance
  and gain each write the track and audition a middle C, debounced so a slider
  drag plays one note rather than sixty.
- **Note edits**: selecting a midi clip shows `Inspector/ClipMidiSection` —
  note and audible-note counts, transpose (±1, ±12), quantize (division,
  strength, onsets or onsets+lengths) and velocity scaling. Each Apply is one
  store action (`transposeClip`, `quantizeClip`, `scaleClipVelocity`) and one
  undo entry.

### The piano roll

`pianoRoll/PianoRollPanel` is the clip editor: a resizable strip under the
tracks, opened by double-clicking a midi clip, by "Edit notes" in the clip
menu, or by the Inspector's Edit notes button. `pianoRollClipId`,
`pianoRollHeightPx`, `openPianoRoll` and `closePianoRoll` live on
`TimelineUIStore`; the panel closes itself when the clip it edits is gone. The
right dock group is 360 px wide in the Editing workspace, so the panel stacks
below the tracks instead. On a phone it replaces the tracks region with a Back
control.

- **What it draws** (`PianoRoll` + `PianoRollGrid`, `PianoRollKeyboard`,
  `PianoRollRuler`, `PianoRollVelocityLane`): a clickable keyboard column that
  auditions through the track's own voice, a bars:beats ruler built from
  `computeBarRulerTicks` over the timeline milliseconds the clip's content
  plays at, the note grid, and one velocity bar per note. It shows the clip's
  **content**, not its window: everything outside `inPointMs …
  inPointMs + durationMs` is shaded, because a trim hides notes rather than
  deleting them. The playhead is written into the DOM from the playback store's
  transient time channel, so a playing timeline does not re-render the panel.
- **Gestures**: click empty space to add a note one grid unit long at velocity
  100 (auditioned); click to select, Shift+click to toggle, drag empty space to
  marquee-select (overlap, not containment); drag a note body to move it in
  ticks and semitones, snapped to `gridDivision` unless Alt is held, auditioning
  each new pitch; drag the last 8 px to resize; double-click to delete; drag a
  velocity bar to set that note's velocity.
- **Keys** (the panel is focusable and `TracksRegion`'s window handler skips
  `[data-timeline-piano-roll]`, so these never reach the clip keymap):
  Delete/Backspace removes the selection, Ctrl/Cmd+A selects all, Ctrl/Cmd+D
  duplicates one grid unit past the selection's end, ←/→ nudge by a grid unit,
  ↑/↓ by a semitone (Shift for an octave), Escape clears the selection and then
  closes the panel.
- **Zoom and scroll** follow [`timelineWheel.ts`](../../../../packages/timeline-editor/src/components/Tracks/timelineWheel.ts): Ctrl/Cmd+wheel zooms anchored
  at the cursor, Shift+wheel and a two-finger horizontal swipe pan, a plain
  vertical wheel scrolls the 128 pitches. The view opens framed on the clip's
  window and centred on its notes (C3..C5 when there are none).
- **Undo**: every pointer gesture is one entry — the drag writes through
  `setClipNotes` on each move (so the audio top-up pass re-renders the clip as
  you edit) with the temporal middleware paused by `useTimelineHistoryBatch`,
  the same way a clip drag works. Each keyboard action writes once, so it is
  one entry by construction.
- **Where the math lives**: the note-list edits are pure functions in
  `@nodetool-ai/timeline` (`midi/notesEdit.ts`: `addNote`, `removeNotes`,
  `moveNotes` — clamped as a group so a chord keeps its spacing — `resizeNotes`,
  `setVelocity`, `duplicateNotes`, `notesInRect`, `snapTick`), and the pixel
  mapping is `pianoRoll/pianoRollGeometry.ts` (`tickToX`, `xToTick`, `pitchToY`,
  `yToPitch`, `noteRect`, `hitTestNote` with its 8 px end grip, `isBlackKey`,
  `pitchName`, `initialTopPitch`). Both are unit-tested without a canvas.

Seven agent tools drive it — `ui_timeline_add_midi_clip`,
`ui_timeline_set_notes` (the whole list, not a merge), `ui_timeline_set_tempo`,
`ui_timeline_set_track_instrument`, `ui_timeline_transpose_clip`,
`ui_timeline_quantize_notes` and `ui_timeline_scale_velocity`.
`ui_timeline_get_state` reports the resolved tempo, each track's instrument and
the preset it matches, and each midi clip's note count.

## DAW mode

The Workspace menu in the document bar (Video editing or Audio (DAW), or
Alt+M in every keyboard layout) is a
persisted layout flag, `dawMode` on `TimelineLayoutStore`. It changes the
layout only; the document is the same.

- **Body**: `daw/dock/DawWorkspace` replaces the preview row, the tracks
  divider and the piano-roll strip. On desktop it fills the Program panel, and
  the Source, Timeline and Script panels are hidden. The lab page renders the
  same component (`daw-lab.html?view=daw&tab=devices`).
- **Transport**: `PreviewArea` stays mounted with `audioOnly`, so it keeps the
  `AudioGraph`, the `PlaybackClock` and the Space binding, but renders no
  compositor. `daw/transport/DawTransport` replaces its control bar: play,
  stop, return to start, loop, metronome, bars:beats:ticks and timecode, BPM
  and time signature (`setTempo`), listener volume and a master peak meter.
  Loop on with no out point sets the in/out range over the selected clips, or
  the whole bars on screen. The metronome (`daw/transport/metronome.ts`)
  schedules its clicks on the graph's context from the clock's anchor and
  connects to the destination, never the mix bus, so an export has no clicks.
- **Tracks**: the ruler reads in bars while DAW mode is on, so snapping
  follows the beat grid. `trackRowHeightPx` gives midi, audio and chord tracks
  a 96 px default (a height the user set still wins) and collapses video,
  overlay and subtitle tracks to a 32 px strip.
- **Dock**: Mixer, Devices, Piano roll and Harmony tabs, resizable, height and
  tab persisted. Opening the piano roll (double-click a midi clip) brings its
  tab forward. Devices shows one channel's chain left to right: the
  instrument (`instrumentView`, else `TrackInstrumentPanel`), each insert
  (`fxView(type)` or `fxView("fable:<kind>")`, else the knob editor
  `TrackEffectParams`), and an add card. Selecting a clip focuses its track,
  the track header's instrument button focuses the track and opens the tab,
  and the picker also offers the master.

## 3D clips

A glTF asset on a `video` or `overlay` track is a clip with
`mediaType: "model3d"`. The model sits in `currentAssetId`, where an image clip
keeps its image, so replace, versions, thumbnails and the dependency hash work
unchanged. Everything the timeline adds is `model3dStyle`: the camera (orbit
terms, a glTF camera by name, or a free camera), which glTF animation plays and
how fast,
lighting preset and intensity, background, and the bake once one exists.
`DEFAULT_MODEL3D_STYLE` in `@nodetool-ai/timeline` is what a dropped model
starts with.

The animation runs on the clip's own source time, so trimming, speed and a time
remap retime it exactly as they retime video, and `animation.speed` multiplies
on top. Four animated channels (`cameraAzimuth`, `cameraElevation`,
`cameraZoom`, `cameraFov`) fold onto the authored pose and keyframe like any
other channel; on a clip that is not 3D they are ignored. The `orbit` preset
drives `cameraAzimuth`, which is what makes a turntable one `animate_clip`
call.

### Free camera

`camera.mode: "free"` places the camera in world space and does not fit the
model. It reads four fields:

| Field | Meaning | Default |
| --- | --- | --- |
| `position` | Camera eye, glTF world units | `[0, 1.6, 5]` |
| `target` | Look-at point, glTF world units | `[0, 1, 0]` |
| `rollDeg` | Roll around the view axis. Positive turns the horizon clockwise in the picture | `0` |
| `fovDeg` | Vertical field of view | required |

Free mode ignores `azimuthDeg`, `elevationDeg`, `zoom` and `targetOffset`, but
the clip keeps them, so switching back to `orbit` restores the old pose.
`orbitCameraToFree` converts an orbit camera to the free camera that draws the
same picture. It needs the model's bounding sphere and the picture's aspect.

Seven additive channels drive the free camera: `cameraPosX`, `cameraPosY`,
`cameraPosZ`, `cameraTargetX`, `cameraTargetY`, `cameraTargetZ` and
`cameraRoll`. `cameraFov` is its lens. `model3dCameraPropertiesFor(mode)` lists
the channels a mode reads. `focalLengthMmToFovDeg` and `fovDegToFocalLengthMm`
convert between a lens in millimetres and `fovDeg` on a 24 mm tall sensor.

`MODEL3D_CAMERA_MOVES` lists ten move presets: pan, tilt, orbit, push in,
truck, crane, pedestal, zoom, dolly zoom and dutch.
`applyModel3DCameraMove(clip, move, options)` writes one into the clip's
keyframe animation, starting from the camera the keyframes give at the start of
the move. Angles are in degrees, distances are fractions of the distance from
the eye to the target, and zoom is a factor on the focal length.

#### Editing a free camera

The 3D model section of the inspector (`Inspector/ClipModel3DSection.tsx`)
offers Free next to Orbit and Scene camera. Switching from Orbit to Free calls
`orbitCameraToFree` with the bounding sphere the render session reports as
`bounds` and the sequence aspect, so the picture stays the same. In Free mode
the section shows Position, Target, Lens in millimetres and Roll in degrees,
each with a keyframe row, and hides the orbit fields. `cameraRowsFor(mode)` in
`Inspector/keyframeRows.ts` picks the rows.

| Action | Where | Effect |
| --- | --- | --- |
| Key camera | Inspector button, or Alt+C with a 3D clip selected | Keys all eight free camera channels at the playhead in one undo step |
| Camera move | Inspector button | Opens a menu with the ten presets, an amount in the preset's unit and a duration that defaults to playhead through clip end. Add move calls `applyModel3DCameraMove` in one undo step |
| Orbit | Alt-drag in the preview | Turns the eye around the target |
| Truck | Alt+Shift-drag in the preview | Slides eye and target together |
| Dolly | Alt-wheel in the preview | Moves the eye along the view axis |
| Lens | Alt+Ctrl-wheel in the preview | Changes the focal length |

A preview gesture writes a key at the playhead when the camera is keyed and
edits the authored pose when it is not. Each gesture is one undo step. The
gesture math is in [`preview/model3dFreeCameraGesture.ts`](../../../../packages/timeline-editor/src/components/preview/model3dFreeCameraGesture.ts), and the patches the
inspector and the gestures write are in `Inspector/model3dFreeCamera.ts`.

#### Blockout set

"Blockout set" in the add-clip menu creates a new glTF asset with a ground
plane (`model3dSet.ts`) and places a `model3d` clip on it with a free camera
and an opaque grey background. "Edit set" in the inspector opens the asset in
the 3D model editor as a workspace tab. Saving there bumps
`AssetRevisionStore`, and the preview and the inspector reload the model.
The standalone `/timeline/:id` route has no workspace tabs, so Edit set does
nothing visible there.

### Render passes

A render session draws one of four passes per frame, chosen by the host through
`Model3DRenderFrame.pass`. The pass is not stored on the clip.

| Pass | Picture |
| --- | --- |
| `beauty` | The model's own materials. The default |
| `clay` | Every mesh in one mid-grey matte material, under the clip's lighting |
| `depth` | Linear distance from the camera. Near is white, far is black, and the range spans the model's bounding box as seen from the camera |
| `normal` | View-space normals as RGB |

`Model3DLayerSource.frame(layer, anim, size, pass)` takes the pass in the
browser. `renderGlbFramesHeadless` takes it on each frame on the server.

### Live rendering

[`preview/Model3DLayerSource.ts`](../../../../packages/timeline-editor/src/components/preview/Model3DLayerSource.ts) holds one three.js render session per active 3D
clip — a GLB loaded once onto an `OffscreenCanvas`, then asked for frame after
frame — and hands that canvas to the compositor as the layer's
`CompositeSource`, so the live preview and the export draw the same pixels from
the same code. A session owns a WebGL context, so the pool holds at most
`MAX_MODEL3D_LAYERS` (two) and evicts the least recently drawn; the scene model
caps live 3D layers at the same number and reports a third as a dropped layer
with reason `model3d_layer_cap`. A baked clip is a video layer and counts
against the video cap instead.

Lighting, intensity, background and the animation selection fix a session, so
changing one re-creates it; the camera is per frame, so orbiting, keying a
camera channel and scrubbing never reload the model. Without WebGL, or with a
GLB that will not load, the clip draws the outlined placeholder a missing asset
draws rather than leaving a silent gap.

Alt-drag on the preview turns the selected 3D clip's azimuth and elevation and
Alt-wheel dollies its zoom ([`preview/model3dOrbitGesture.ts`](../../../../packages/timeline-editor/src/components/preview/model3dOrbitGesture.ts), at three.js
`OrbitControls` rates so the model editor and the timeline turn by the same
amount); both write `model3dStyle.camera` through `patchClip`, one undo entry
per gesture. Lane filmstrips and the agent's `ui_timeline_get_clip_frames` draw
from the same source on a separate one-session pool
(`Tracks/model3dClipFrames.ts`), so building a strip cannot evict the clip being
scrubbed.

### Bake

The inspector's Bake row and the `bake_model3d_clip` op render the clip through
`nodetool.blender.RenderAnimation` and store `{ assetId, dependencyHash }` under
`model3dStyle.bake`. Blender is sent the evaluated sample list — one model time
and one camera per output frame — so a trimmed, sped-up, reversed or looped clip
bakes as what it plays. An opaque style muxes to MP4 H.264; a transparent one
encodes to WebM VP9 `yuva420p` so the bake still composites over the footage
under it.

The scene model plays a bake as a video layer only while its hash still matches
the clip, seeking it by clip-local time (frame *i* is the clip's *i*-th frame,
whatever its in point). A style, trim, speed, remap, duration or sequence-format
edit makes the bake stale and the live layer draws again; moving or fading the
clip does not, because those apply to the baked layer the way they apply to any
video. A browser that cannot decode an alpha bake — Safari decodes VP9 and
throws the alpha away — falls back to the live layer with a `bake_undecodable`
degradation instead of drawing an opaque box over the footage
([`preview/bakeDecoding.ts`](../../../../packages/timeline-editor/src/components/preview/bakeDecoding.ts)).

### Blockout reference

A 3D clip with a `free` camera is a Blockout: a rough set filmed with a keyed
camera. The inspector's Reference row (`Inspector/BlockoutReferenceSection.tsx`)
and the `render_model3d_reference` op render the clip's span to a grey video
and store `{ assetId, dependencyHash, pass }` under `model3dStyle.reference`.
The pass is `clay` (shaded grey, the default), `depth` or `normal`.

In the browser the frames come from `computeModel3DReferenceFrames` and go
through the three.js session the preview uses
([`render/renderBlockoutReference.ts`](../../../../packages/timeline-editor/src/components/render/renderBlockoutReference.ts)), then mediabunny encodes them to H.264
MP4, the encoder the export uses. `useBlockoutReference` uploads the video as
an asset and writes the clip. Progress, cancel and the last failure live in
`BlockoutReferenceStore`, keyed by sequence and clip. The server draws the same
frame list through the headless three.js host.

A reference ignores the clip's lighting and background. It is always drawn
with the studio light on an opaque neutral background
(`model3dReferenceSession`), so the dependency hash covers only the asset, the
camera, the animation, the clip's timing and the sequence format. An edit to
any of those marks the reference stale (`model3dReferenceStatus`), and the row
shows it. A reference is never composited: it is an input to generation.

### From the agent

Four ops reach a 3D clip: `add_model3d_clip`, `set_model3d_style`,
`bake_model3d_clip` and `render_model3d_reference`. The browser's `ui_timeline_edit` and the server's
`edit_timeline` dispatch them from the same op union, and each is also a
standalone `ui_timeline_*` tool.
`validate_timeline` reports `model3d_style_missing` (a `model3d` clip with no
style or no asset) as an error and `bake_stale` as a warning.
`preview_timeline_frame` renders 3D layers server-side and reports each one's
camera and animation time — [docs/harnesses.md § 3D clips in
preview_timeline_frame](../../../../docs/harnesses.md#3d-clips-in-preview_timeline_frame).

## Storyboard shots

A video clip linked to a storyboard shot (`storyboardBoardId` and
`storyboardShotId`, set by assembly or by **Link to shot** in the Inspector)
plays the shot's selected take. The shot owns the takes. When its selection
changes, on the board or here, every unlocked clip following the shot,
its audio twin included, gets the new take in one undo step
(`useLinkedShotTakes`, `applyShotTakeToClip` in `@nodetool-ai/timeline`). A
take shorter than the clip's source window moves or shortens the window.

While the editor is open, `TimelineLinkedBoards` loads and autosaves the boards
its shot clips come from, unless another editor already saves the board.

Selecting a shot clip adds a **Shot** tab to the right dock group:

- **Takes** lists the shot's renders. Picking one switches the cut to it.
  **New take** renders another with the board's render dialog.
- **Shot** is a one-column form over the board's shot draft (`shotDraft`). Save
  writes only the fields changed here.
- **Derived shot** takes N frames of the clip as reference images, adds a
  reference-mode shot after this one on the board, and puts its clip on a new
  track above this one over the same span. The render dialog opens on the new
  shot.

### Shot blockout

A `model3d` clip that carries a shot's `storyboardBoardId` and
`storyboardShotId` is that shot's Blockout (`blockoutClipForShot`). It does not
follow the shot: `clipsFollowingShot` reads video and audio clips only, so
picking a take never replaces the set. The link is made from the **Blockout**
section of the Shot tab, which offers the 3D clips that overlap the shot's
clip, or from the Shot row of the 3D clip's inspector section. A shot has one
Blockout (`blockoutLinkPatches`).

**New take** on a shot with a Blockout decides what the video model receives
from the tasks the model catalog reports for it (`modelTakesReferenceVideo`),
never from the model's name:

1. A model that declares `reference_to_video` gets the reference video in
   `reference_videos`, with the shot prompt, the entity reference images and
   the shot's still as a reference image. The reference is rendered first when
   it is missing or stale.
2. Any other model gets no reference. The camera move is written into the
   prompt as a sentence (`describeModel3DCameraMove`), and the dialog says so
   before the render starts.

`applyBlockoutToClipRequest` ([`lib/storyboard/blockoutRequest.ts`](../../lib/storyboard/blockoutRequest.ts)) applies that
decision to the `generate_media` payload. The take records the reference hash
it was made from as `render_inputs.blockout_reference_hash`. The storyboard's
stale check ignores it, and the Shot tab compares it with the clip's current
hash (`isBlockoutTakeStale`) to mark a take made from an older Blockout.

## Persistence

Every `TimelineStore` mutation (clip add, move, trim, split, delete) is
observed by the autosave hook, which PATCHes the sequence document via the
timeline REST API (NOD-299). Changes survive a page refresh. Concurrent
edits from another tab are out of scope (last-write-wins via `updated_at`).

## Video export

The **Export** action renders the sequence in the browser. Preview and export
share the scene description, placement math, drawing rules and effect
pre-pass in `@nodetool-ai/timeline/render`.

- [`TimelineRenderer`](../../../../packages/timeline-editor/src/components/render/TimelineRenderer.ts)
  steps the playhead in exact `1 / fps`
  increments and requests each video source at its precise timestamp.
  [`render/SequentialVideoSource.ts`](../../../../packages/timeline-editor/src/components/render/SequentialVideoSource.ts) reuses a decoder for supported forward
  streams and hands decoded `VideoFrame`s directly to the compositor. WebGPU
  imports eligible frames as external textures and copies the source when
  import is unavailable. Other sources use video-element seeks and wait for
  `seeked` before compositing. The renderer composites at full sequence
  resolution, encodes frames with WebCodecs, and muxes via [mediabunny](https://mediabunny.dev).
- [`renderTimelineAudio`](../../../../packages/timeline-editor/src/components/render/renderAudio.ts)
  mixes the audio tracks down through the same
  `AudioGraph` (clip gain, fades, speed, clip audio effects, mute/solo, DSP
  chain) driven by an `OfflineAudioContext`. A clip's `audioEffects` run
  between its gain and its track ([`preview/audioEffectNodes.ts`](../../../../packages/timeline-editor/src/components/preview/audioEffectNodes.ts)), and their
  echo and reverb tails ring past the clip's end. The server mix in
  `packages/video-nodes` builds the same chain from libav filters.
- [`useTimelineExport`](../../../../packages/timeline-editor/src/hooks/useTimelineExport.ts)
  resolves assets through the host, reports progress and downloads the file.
  The [web host](../../editor_host/timeline/exportServices.ts) can also save
  the file to the project and link it to the sequence.

The server's [browser renderer](../../../../packages/video-nodes/src/nodes/timeline/browserRender.ts)
loads the same exporter through the
[headless entry](../../editor_host/timeline/components/render/headless/renderPage.ts).
The [Node compositor](../../../../packages/video-nodes/src/nodes/timeline/compositeRender.ts)
uses the shared scene model and libav.

The renderer composites at the sequence's true `width × height` (clamped to even
dimensions for H.264). mediabunny and the WebGPU compositor are dynamically
imported only when an export runs, keeping the editor importable under jsdom.

### Compositor backend & Canvas2D fallback

Both the live preview and the offline renderer obtain their compositor through
`createCompositor` ([`preview/gpu/createCompositor.ts`](../../../../packages/timeline-editor/src/components/preview/gpu/createCompositor.ts)), which prefers WebGPU and
falls back to a `Canvas2DCompositor` ([`preview/gpu/canvas2dCompositor.ts`](../../../../packages/timeline-editor/src/components/preview/gpu/canvas2dCompositor.ts)) when
WebGPU is unavailable — older browsers, locked-down environments, and headless
CI where SwiftShader's WebGPU fails to initialise. The fallback reuses the exact
placement math: `buildTransformMatrix` produces the clip-space matrix and
`clipMatrixToCanvasAffine` converts it to the 2D affine handed to
`ctx.setTransform`, so layer position / scale / rotation / contain-fit, opacity,
blend modes, and border radius all match the GPU path. Color and blur effects
are approximated with `ctx.filter`; the GPU-only effects (chroma key, vignette,
sharpen) are skipped in the fallback. This keeps the timeline preview rendering
and documentation screenshots capturing real frames without a GPU. The heavier
WebGPU/typegpu bundle is dynamically imported only when `navigator.gpu` exists.

The live preview's **Preview quality** control selects Auto, Full, Half, or
Quarter backing resolution. Auto uses Half during playback when the sequence
is at least 3840 pixels wide or 2160 pixels high, then restores Full when
paused. Other sequences use Full. Layer placement remains in sequence pixels,
and browser and server exports render at the configured sequence resolution.

## AI Assistant (agent editing)

The web host adds the [Assistant panel](../../editor_host/timeline/components/TimelineAgentPanel.tsx)
beside the Inspector. It uses `ChatView` and the shared `GlobalChatStore`.
The [Timeline tools](../../lib/tools/builtin/timeline.ts) read and edit the
focused sequence through the [agent bridge](../../editor_host/timeline/timelineAgentBridge.ts).
The [web handler](../../editor_host/timeline/useTimelineAgentBridge.ts)
combines that editor instance's document, UI and playback stores with the
generation job runner.

### Tools

| Tool | What it does |
|------|--------------|
| `ui_timeline_get_state` | Read tracks, clips, selection, playhead, resolution, fps, duration. Call first. |
| `ui_timeline_add_track` | Add a video / audio / overlay / subtitle / midi track. |
| `ui_timeline_generate_clip` | Generate a clip from a prompt (text-to-video / -image / -audio) and start generation. |
| `ui_timeline_split_clip` | Cut a clip in two (razor) at a time or the playhead. |
| `ui_timeline_trim_clip` | Set on-timeline duration and/or source in/out points. |
| `ui_timeline_move_clip` | Move a clip to a start time and/or another track. |
| `ui_timeline_delete_clip` | Remove a clip. |
| `ui_timeline_duplicate_clip` | Duplicate a clip (keeps its generation binding for variations). |
| `ui_timeline_set_clip_params` | Change render/audio params (opacity, speed, volume, fades, blend, …). |
| `ui_timeline_set_clip_binding` | Edit a generated clip's prompt / provider / model / voice and optionally regenerate. |
| `ui_timeline_select_clip` | Select a clip (drives the inspector). |
| `ui_timeline_seek` | Move the playhead. |
| `ui_timeline_add_midi_clip` | Place a midi phrase on a midi track, notes in ticks. |
| `ui_timeline_set_notes` | Replace a midi clip's whole note list. |
| `ui_timeline_set_tempo` | Set the document tempo; rescales the midi clips. |
| `ui_timeline_set_track_instrument` | Set the synth a midi track plays, spelled out or as `{"preset": "soft-pad"}`. |
| `ui_timeline_transpose_clip` | Move every note in a midi clip by whole semitones. |
| `ui_timeline_quantize_notes` | Snap a midi clip's onsets (and optionally lengths) to a note grid. |
| `ui_timeline_scale_velocity` | Scale how hard every note in a midi clip is struck. |

Clips and tracks are addressed by id, by case-insensitive name, or — for the
selected clip — the literal `"selected"`. Times are milliseconds on the
sequence timeline. Generation reuses the last-used model for the media kind
when `provider`/`model` are omitted; the agent can discover valid models with
the model-search tool.
