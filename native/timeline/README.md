# nodetool-timeline

A native desktop prototype of the NodeTool timeline editor: C++20, Qt 6
Quick (QML), QRhi for the GPU preview, and FFmpeg. The design and the
milestones are in [docs/DESIGN.md](docs/DESIGN.md) and [docs/PLAN.md](docs/PLAN.md).

The app opens a timeline JSON file or a server timeline and composites its
video layers on the GPU at the playhead time. A clip with a `mediaPath` decodes
with FFmpeg on a worker thread (software decode, YUV planes converted in the
shader). A clip without media shows a synthetic test pattern. With `--decode hw`
or `auto`, video decodes through the platform's hardware path (see
[Platforms and packaging](#platforms-and-packaging-m6)). The editing commands
that follow Premiere are in [Premiere editing](#premiere-editing).

**Sections:** [Targets and dependencies](#targets-and-dependencies) · [Assistant and story documents](#assistant-and-story-documents) · [Build and test](#build-and-test) · [Run](#run) · [Tracks UI](#tracks-ui-m2) · [Editing](#editing-m4) · [Premiere editing](#premiere-editing) · [Bench](#bench) · [Media checks](#media-checks) · [Hardware decode](#hardware-decode) · [Scrub and seek](#scrub-and-seek-m1d) · [Audio](#audio-m3) · [Platforms and packaging](#platforms-and-packaging-m6) · [Plan check](#plan-check) · [Golden import](#golden-import) · [Server open](#server-open) · [Cloud timelines](#cloud-timelines) · [Project folders](#project-folders) · [Fixtures](#fixtures) · [Modelled fields](#modelled-fields) · [Layout](#layout)

## Targets and dependencies

| Target | Type | Key dependencies | Role |
|---|---|---|---|
| `nodetool-timeline` | Executable | `timeline_core`, `timeline_decode`, `timeline_audio`, `timeline_qml`, `timeline_server`, [`nodetool_chat`](../chat/README.md) | Desktop editor app and headless CLI modes (`--stills`, `--bench`, `--export`, `--dump-plan`, `--frame-server`) |
| `timeline-ops` | Executable | `timeline_core` | Core-only headless CLI for `scripts/op-conformance.mjs` |
| `timeline_core` | Static lib | [`nodetool_timeline_scene`](../timeline-player/README.md), [`nodetool_timeline_media_io`](../timeline-player/README.md), `immer`, [`nodetool_script_authoring`](../script/README.md), Qt Core | Document edits, keymap, undo actions, and core models shared by the app, `timeline-ops`, and tests |
| `timeline_decode` | Static lib | `timeline_core`, [`nodetool_timeline_decode`](../timeline-player/README.md), Qt Gui/GuiPrivate, FFmpeg | Export capabilities and shot-detection media scanning over the shared decoder layer |
| `timeline_audio` | Static lib | `timeline_core`, [`nodetool_timeline_audio`](../timeline-player/README.md), [`nt_juce_bridge`](../juce-bridge/README.md), [`vst-host`](../vst-host/README.md) | App audio controller, MIDI/synth tracks, VST hosting, remix DSP, and mixer automation |
| `timeline_qml` | Static QML lib | [`nodetool_timeline_player`](../timeline-player/README.md), [`nodetool_ui_primitives`](../ui_primitives/README.md), [`nodetool_account_qt`](../account/README.md), [`nodetool_chat`](../chat/README.md), [`nodetool_media`](../media/README.md), [`nodetool_files`](../files/README.md), [`nodetool_entities`](../entities/README.md), [`nodetool_storyboard`](../storyboard/README.md), [`nodetool_model_picker`](../model-picker/README.md), `timeline_server` | `NodeTool.Timeline` QML module linked once with `WHOLE_ARCHIVE` by the editor and UI test hosts |
| `timeline_server` | Static lib | `timeline_core`, `timeline_decode`, [`nodetool_timeline_player_server`](../timeline-player/README.md), [`nodetool_net`](../net/README.md), [`nodetool_server_session`](../server-session/README.md), [`nodetool_datastore`](../datastore/README.md), [`nodetool_documents`](../documents/README.md), [`nodetool_rows`](../rows/README.md), [`nodetool_protocol`](../protocol/README.md), [`nodetool_media_store`](../media-store/README.md), [`nodetool_settings`](../settings/README.md), [`nodetool_secrets`](../secrets/README.md) | `TimelineHost` (local datastore and remote `ServerSession` modes), `SessionRpcClient`, `AutosaveController`, sync, and bundled server lifecycle |
| `bench_scene` | Executable | `timeline_core` | Manual per-frame scene-evaluation benchmark |
| `conformance-helpers` | Custom target | `nodetool-timeline`, `timeline-ops`, and the oracle binaries | Builds the binaries required by `scripts/op-conformance.mjs` and `scripts/plan-conformance.mjs` |

Key CMake options in `CMakeLists.txt`:

- `NT_PORTABLE=ON`: macOS build without VideoToolbox, using `src/platform/PlatformStubs.cpp`.
- `NT_MACOS_BUNDLE=ON`: package `nodetool-timeline` as a macOS `.app` bundle (used by `scripts/package-macos.sh`).
- `NT_TIMELINE_SERVER_TESTS_ONLY=ON`: configure only the headless `TimelineHost`, autosave, sync, and server-loader tests.
- `NT_SANITIZE=address,undefined` or `thread` (`CMakePresets.json`: `sanitize`, `tsan`), `NT_FUZZ=ON` (`fuzz`).

## Assistant and story documents

The right dock's Assistant uses the [native chat component](../chat/README.md).
The Chat button reveals that panel, and `--chat` reveals it at startup without
changing a saved layout when the flag is absent. A server timeline supplies
the same server address and in-memory bearer token used to open that document.
The connection form remains available for a local timeline; development
fixtures may also set `NODETOOL_CHAT_SERVER` and `NODETOOL_TOKEN`. Provider
credentials remain on the server. Closing or moving the panel keeps its chat
session and draft alive. `--chat --screenshot PATH` captures the editor with
the Assistant open; run it offscreen or under Xvfb.

Scripts and storyboards are separate left dock panels, each with its own
document controller and unsaved draft. A linked document opens in the other
panel while preserving the current one. The Assistant advertises the existing
undoable timeline edit and reviewed generation tools along with seek and
marker actions. The chat connection owns their tool results and server history.

The host also advertises `ui_timeline_list_commands`, `ui_timeline_run_command`,
`ui_timeline_read_scopes` and `ui_timeline_capture_frame`, implemented in
`src/aiassist/AssistantCommands.cpp`. `src/aiassist/AssistantCommandTable.cpp`
holds the allow and deny tables, and each denial states its reason. A new
`registerKeyAction`, `registerShellMenuItem`, `registerMenuItem` or
`registerEdit` must be added to one of them, or `tst_assistantcommands` and
`assistant_commands_audit` (`nodetool-timeline --audit-assistant-commands`) fail.
Parameters are typed and accept a full or 12-character short ID. One call is one
undo entry, and a disabled or refused call returns an error and changes nothing.
A call is refused during a drag, in trim mode and while recording take switches.
A command with a required selection may be given `clip_ids` instead. Effect value
changes are denied until C++ holds a table of parameter ranges.

The Assistant's edits wait for review by default (`src/aiassist/AssistantReview.h`,
issue #8146). While `ui_timeline_run_command`, `ui_timeline_move_clip`,
`ui_timeline_delete_clip` or `ui_timeline_split_clip` runs, the model hands each
document commit to the review queue instead of the undo stack
(`TimelineModel::StagingScope`), so the document does not change. The tool
result carries `review` with the staged group. Filler removal waits for its
audio analysis, and the edit it applies later is staged too. Each call is one
group, and filler removal splits into one edit per cut. The Assistant Review panel
(right dock) lists the edits the model flagged with `needs_review` and those
that no longer apply first, then the groups. Keep, Keep all and Reject decide;
each Keep is one undo entry. Cuts kept in separate steps are moved by the
earlier ones. A later change to the timeline that overlaps an open edit, in time
or by clip, marks it stale, and a stale edit is not applied. The focused card
loops its range with 2 s handles in an isolated `CandidatePreview` document;
hold B to hear the version before it, and Left and Right step through the
edits. Send back puts a note and the edit into the chat, and the reply's edit
replaces the card as the next attempt. Review first off (`assistant/editMode`
= `direct`) applies the Assistant's edits at once, as before. Check with me
(`assistant/checkLevel`) changes only the sentence of the `run_command`
description that says when to set `needs_review`.

In a music project the host also advertises `ui_timeline_music_generate`,
`ui_timeline_music_regenerate` and `ui_timeline_music_add_instrument`
(`src/music/MusicAssistant.cpp`). Each takes a track, a 1-based bar range with
the last bar included, and a prompt. It refuses with the planner's message when
the operation does not fit the range, and otherwise submits through the
timeline's shared `MusicJobs` and returns the job id. Edit > Clean Up Unused
Music Takes removes inactive music takes and unused context bounces after
confirmation, and deletes their audio only once the autosave holds the edit
(`src/music/MusicCleanup.h`).

The Entities left dock panel lists the project's characters, locations, styles
and props. A card edits or removes its entity, and a removal offers Undo. New
entity picks an image first, then asks for a kind, name and descriptor. The
picker uploads images, and the editor creates a new picture with an image model
or rewrites the descriptor with the writing assistant. The Library menu
offers Use as entity for an image, or Edit entity when it already is one, and
the Library reloads after an entity is saved or removed. The writing assistant
opens beside the editor when the window has room and closes with the editor. The
panel reads the project of the open server timeline and loads when first shown.

A dock group lists tabs that do not fit in its strip at the top of the group
menu, and it scrolls the active tab into view. The menu opens under the group's
options button or the tab that was right-clicked.

From `native/timeline/`, `ctest --test-dir build -R tst_chathost --output-on-failure` checks that a host
tool edit is undoable, survives save/reload and preserves unknown document
fields.
`node scripts/chat-integration.mjs --bin build/nodetool-timeline` starts an
isolated HTTP/WebSocket mock and drives a real native host edit and the command
tools under Xvfb. It checks the tool result, replay protection, local persistence
and a full editor screenshot. It does not call a model provider.

## Build and test

Requires Qt 6.12 (the build rejects other minor versions, because QRhi is a
private API), Ninja, CMake 3.28 or newer, and FFmpeg with pkg-config files. On
macOS:

```bash
brew install qt ninja ffmpeg ffmpeg-full harfbuzz freetype lame opus libvpx
export PATH="$(brew --prefix ffmpeg-full)/bin:$PATH"
npm run build:packages
node native/timeline/scripts/check-ci-prerequisites.mjs
native/timeline/scripts/make-fixtures.sh
cmake -S native/timeline -B native/timeline/build -G Ninja -DCMAKE_PREFIX_PATH=$(brew --prefix qt)
nice -n 10 cmake --build native/timeline/build -j 2
ctest --test-dir native/timeline/build
```

The checks need FFmpeg's `drawtext` filter and the encoders verified by
[`check-ci-prerequisites.mjs`](scripts/check-ci-prerequisites.mjs). Homebrew's
`ffmpeg-full` supplies that command-line tool. The packaged LGPL libraries are
built separately by [`build-ffmpeg-lgpl.sh`](scripts/build-ffmpeg-lgpl.sh), which
needs LAME, Opus and libvpx development files for MP3 and WebM export
(`libmp3lame-dev libopus-dev libvpx-dev` on Debian/Ubuntu). MP4 export uses
VideoToolbox on macOS or a system H.264 encoder when available.
The editor and its UI test hosts link one shared static QML module. CI caches
compiler output before running tests, so a test failure does not discard it.

### Linux

Tested on Arch Linux with GCC 16, CMake 4, Qt 6.12.0 from `aqtinstall`
(`linux_gcc_64` with `qtshadertools`), the distribution's FFmpeg 9.0
(`libavcodec` 63) with its headers, libva 2.24, the Vulkan loader and
headers, and an NVIDIA RTX 3060 with `nvidia-vaapi-driver` 0.0.18 (direct
backend) for VAAPI. A system FFmpeg of 7.1 or later builds as is (the export
code calls `avcodec_get_supported_config`, which 7.1 added, so Ubuntu 24.04's
6.1 does not). The LGPL build of `scripts/build-ffmpeg-lgpl.sh` is the
packaging and CI choice and works on any distribution: point `PKG_CONFIG_PATH`
and `LD_LIBRARY_PATH` at `build-ffmpeg-lgpl/install/lib` before configuring.
Run from `native/timeline/`:

```bash
cmake -S . -B build -G Ninja -DCMAKE_BUILD_TYPE=Release -DCMAKE_PREFIX_PATH=$HOME/qt/6.12.0/gcc_64
nice -n 10 cmake --build build -j 2
scripts/make-fixtures.sh
QT_QPA_PLATFORM=xcb QSG_RHI_BACKEND=vulkan xvfb-run -a -s "-screen 0 1920x1080x24" \
    ctest --test-dir build -j 2 --output-on-failure
node scripts/plan-conformance.mjs --bin build/nodetool-timeline
node scripts/op-conformance.mjs --bin build/timeline-ops
QT_QPA_PLATFORM=xcb QSG_RHI_BACKEND=vulkan xvfb-run -a -s "-screen 0 1920x1080x24" \
    node scripts/check-group-surfaces.mjs --bin build/nodetool-timeline
```

The build runs at low priority with two jobs, so concurrent builds do not
overload the machine. Every GUI run goes through Xvfb (`xvfb-run`) or the offscreen platform, so
no window reaches the desktop. The render tests need a Vulkan device:
`vulkaninfo --summary` must name the GPU, not `llvmpipe`. Hardware decode
needs a VAAPI driver that exports DMA-BUF: `vainfo --display drm --device
/dev/dri/renderD128` lists its profiles. Check a run with
`QSG_INFO=1 QT_LOGGING_RULES="qt.rhi.general=true"`: the log names the
physical device. The loader report says `ok (vaapi)` for a clip on the
hardware path, and the bench reports `cpuCopies` 0 and
`hardwareLayerFrames` equal to frames times layers.

Without `QSG_RHI_BACKEND`, Qt Quick on xcb uses OpenGL, which under Xvfb is
Mesa llvmpipe. `--decode hw` and `auto` select Vulkan
(`hw::selectGraphicsApi`). Stills and screenshots are correct on both
backends: an OpenGL readback, bottom row first, is flipped before it is
saved.

Behaviour on the machine above:

- The hardware tests (`tst_ffmpegsource`, `tst_sourcepool`) run on VAAPI under
  Xvfb on the NVIDIA Vulkan device. `tst_editpreview`
  `liveEditCostOnALargeDocument` skips on every platform until
  `node scripts/make-ui-fixture.mjs` has written its fixture. `macho_deps` is
  registered on macOS only.
- `--decode hw` stills equal `--decode sw` stills on the same backend
  (PSNR infinite) for `video-4tracks`, `video-8tracks`, `video-4k-hevc`,
  `video-cuts`, `media-tracks`, `video-scrub-intra`, `video-scrub-gop`,
  `video-scrub-4k-hevc` and `av-sync`.
- NVDEC has no lossless or 4:4:4 H.264 profile: the colour-bar fixtures
  (High 4:4:4 Predictive, `-qp 0`) and the GBRP files show the placeholder
  with `--decode hw` and fall back to software with `auto`.
- With `VK_LOADER_LAYERS_ENABLE='*validation*'`, the only message is Qt's
  own: `vkCreateImage(): pCreateInfo->initialLayout is
  VK_IMAGE_LAYOUT_PREINITIALIZED but tiling is VK_IMAGE_TILING_OPTIMAL`
  (VUID-VkImageCreateInfo-initialLayout-12478), once per `QRhiTexture`,
  also with software decode.
- Audio: `--audio-devices` lists the PulseAudio devices (PipeWire) and
  opens none. The offline mix and the null-device A/V sync run in ctest. The
  real-time checks of `scripts/window-checks.sh` play sound.

Two driver limits shape the Linux hardware path. nvidia-vaapi-driver
numbers every surface a decode context uses and allows 32: past that,
`vaBeginPicture` fails with `VA_STATUS_ERROR_MAX_NUM_EXCEEDED` and a later
`vaSyncSurface` on that surface never returns. The scrub cache therefore
keeps a system-memory NV12 copy of each VAAPI frame instead of its surface
(`hw::cacheCopy`): 2.5 ms per 1080p frame and 8.7 ms per 4K frame on the
decoder thread. And a surface whose first `vaSyncSurface` comes from the
render thread, while the decoder decodes into the same context, can wait
forever, so the decoder thread syncs every frame first (`hw::syncFrame`).

On the development machine, the loaded NVIDIA kernel module (610.57) did
not match the installed userspace (615.78); a matching 610.57 userspace
unpacked in `~/.local/nvidia-610`, sourced before each GPU run, worked
around that. Without it, Vulkan silently fell back to llvmpipe. This is a
note about that machine, not a requirement.

`scripts/make-fixtures.sh` keeps files that exist. After pulling a change
to how it writes a file, delete that file or pass `--force`.

## Run

Run from `native/timeline/`:

```bash
./build/nodetool-timeline fixtures/video-4tracks.json           # open the editor
./build/nodetool-timeline fixtures/video-4tracks.json --play    # start playing
./build/nodetool-timeline fixtures/video-4tracks.json --seek 5500 --screenshot /tmp/m1b.png
./build/nodetool-timeline fixtures/video-cuts.json --stills /tmp/stills --still-frames 0,59,60
./build/nodetool-timeline fixtures/video-cuts.json --play-stills /tmp/play --still-frames 59,60,61
./build/nodetool-timeline fixtures/video-rejections.json --probe-media
```

`--screenshot` and `--stills` render with no window: a `QQuickRenderControl`
on the QRhi (Metal on macOS) draws into an offscreen texture. A still waits
until every layer shows its exact frame for that time, then reads the
compositor canvas back at sequence size, so it compares with `nodetool
timeline render --stills`. `--play-stills` plays the clock in real time
(after the first frames are ready, D22) and keeps the first picture shown at
each frame, as a viewer sees a cut; it writes `play-report.json` with the
frames shown and the frames playback passed without showing. `--probe-media` opens every media clip without
decoding and prints the loader report as JSON: per clip, the facts and why a
clip is not used. The app logs the same report to stderr as clips open.

A run that is not interactive never takes the keyboard focus or comes to the
front: `--bench`, `--screenshot`, `--stills` and `--background` set
`QT_MAC_DISABLE_FOREGROUND_APPLICATION_TRANSFORM=1` and
`QT_MAC_SET_RAISE_PROCESS=0` before the application starts, and the bench
window has `Qt::WindowDoesNotAcceptFocus`.

Print the frame plan (the layers, opacities and matrices SceneEval resolves)
without a window:

```bash
./build/nodetool-timeline fixtures/three-tracks.json --dump-plan --times 0,8500,12000
```

Space toggles play. Click or drag the ruler to seek. Other options:
`--size WxH` sets the window size, `--background` keeps an interactive run
in the background.

Only a plain interactive launch plays sound on the default output device
(`--audio system`): no options, or only `--size`, `--seek`, `--play`,
`--decode`/`--decoder` and `--on-top`. Any other option, in either spelling
(`--play-stills DIR` or `--play-stills=DIR`), defaults to `--audio none`.
`--audio-dry-run` prints the mode a command line selects and exits without
opening a device. See [Audio](#audio-m3).

### Headless UI control

`scripts/ui-drive.mjs` runs the app in the local setup of `scripts/run.mjs`
on the offscreen platform and drives its panels through the app's MCP
server. It does not build: build the `nodetool-timeline` target first.

```bash
node scripts/ui-drive.mjs start --data-dir /tmp/nt-scratch [--timeline ID]
node scripts/ui-drive.mjs call ui_tree '{"match": "Library"}'
node scripts/ui-drive.mjs call ui_click '{"target": {"text": "New timeline"}}'
node scripts/ui-drive.mjs call ui_screenshot '{}'   # prints the PNG path
node scripts/ui-drive.mjs stop
```

`start` sets `NT_UI_CONTROL=1`, `QT_QPA_PLATFORM=offscreen` and
`--audio null`, writes the log and the PID to `build/ui-drive/`
(`NT_UI_DRIVE_DIR`), and waits until the MCP endpoint answers. `--data-dir`
sets `XDG_DATA_HOME`, so the app, the daemon and the sidecar use
`DIR/nodetool` and a master key of that folder. Without it they use the real
data folder. The preferences are always `build/ui-drive/preferences.ini`.
`call` spawns `nodetool-mcp-relay --app timelineui` for one `tools/call`.
`stop` ends only the PID that `start` wrote, with SIGTERM, which the app takes
as a quit. It then checks the processes the app started, such as the provider
sidecar, and exits with 1 and names each one that still runs.

With `NT_UI_CONTROL=1` (`src/mcp/TimelineMcpUi.h`), the MCP server also lists
`ui_tree`, `ui_screenshot`, `ui_click`, `ui_type`, `ui_key`, `ui_scroll`,
`ui_get`, `ui_set`, `ui_invoke` and `ui_wait`, and serves the MCP app name
`timelineui`, so the relay of the normal app never reaches the process. The
ui_* tools answer from the start, while the startup Timelines window shows,
and the editor's MCP host takes the endpoint over when the editor opens.
The offscreen platform has no QRhi, so Qt Quick draws with the software
renderer and every `QQuickRhiItem` stays empty: the Program monitor shows no
frame. Test: `tst_timeline_mcp_ui`.

## Tracks UI (M2)

The tracks region uses the native [UI primitives](../ui_primitives/README.md)
for shared typography, colors, controls, and icons. Timeline geometry and
visual data remain in `TimelineMetrics.qml` and `TimelineVisuals.qml`.

- Zoom and pan (D29): `src/ui/TimelineWheel` holds the wheel, pinch, scroll
  bar and anchored-zoom math of `timelineWheel.ts`, `TimelineScrollbar.tsx`
  and `TracksRegion.tsx`. `TimelineViewState` holds msPerPx, the scroll and
  the viewport; `TimelineGestureArea` turns Qt wheel and `ZoomNativeGesture`
  events into DOM deltas (a trackpad pixel delta negated, a mouse notch as
  Chromium's 100 px, a pinch as `-100 * ln(1 + value)`), and the zoom of one
  frame applies once, in the item's polish step.
- Virtualization (D27, D28): `TrackWindowModel` exposes the rows of
  `visibleTrackWindow` (3 rows of overscan); each lane's `LaneClipModel`
  holds the clips inside the viewport plus 320 px on each side, and the clip
  under a drag (pinned until the drop).
- The playhead is the only item bound to the clock (D30).
- Clip drags, trims and the editing keys are M4 (below).

```bash
./build/tst_tracksui        # offscreen: QT_QPA_PLATFORM=offscreen, software scene graph
./build/tst_timelinewheel   # the pure math, with the web test cases
node scripts/make-ui-fixture.mjs   # fixtures/generated/ui-200tracks.json: 200 tracks, 2000 clips
node scripts/make-ui-fixture.mjs --audio-media   # the same with a waveform on each audio clip
./build/nodetool-timeline fixtures/generated/ui-200tracks.json --ui-bench --size 1920x1080 --ui-gui-p95 8
```

`tst_tracksui` loads `TracksRegion` into a `QQuickView` on the offscreen
platform (no window appears) and sends synthetic wheel, native-gesture and
mouse events. It checks the anchored zoom, the per-frame zoom batching,
pinch, pan, vertical scroll, the scroll bar, the ruler seek, the row and
clip windows on 50 x 200 and 200 x 10 clip timelines, a drag past the
overscan (the delegate and the grab survive, the drop lands at the pointer),
and that 60 frames of playback change no model, no delegate and no ruler
paint.

`--ui-bench` plays the preview and zooms and pans the tracks on a script
(pinch in, swipe, pinch out, scroll, Ctrl-wheel, swipe back; 2 events per
frame), then prints one `uiBench` JSON line. Offscreen (the default) it
renders through `QQuickRenderControl` with no window and reports each stage
of the GUI thread: `inputMs` (the clock tick and the synthetic events),
`polishMs`, `syncMs`, `renderMs`; `guiMs` is input + polish + sync, the GUI
thread's share of a frame in a threaded render loop. This mode (`mode:
offscreen-throughput`) has no vsync and does not measure the presentation
rate. Sampling starts once the newest frame draws every media layer (at
least 4) within one frame of its expected frame, the same rule the run
counts, and the run fails (exit 1) unless 95% of the measured frames drew
them and the shown time moved (`preview`). A hardware decoder that opens
mid-GOP shows the keyframe before its in-point while it catches up, so the
measured range waits for that. `NT_UIBENCH_MISSES=1` prints each measured
frame that missed, with its layer counts and frame error. `--ui-gui-p95 MS` fails the run at or over the limit.
`--ui-window` runs the same script in a window, adds `frameIntervalMs`, and
is run only by `scripts/window-checks.sh`.

### Toolbar, clip pictures, markers, save state (M2b)

- Toolbar (`qml/Tracks/ToolToggle.qml`, `TimelineAddButton.qml`,
  `TimelineOptionsButton.qml`): `ToolToggle.qml` shows `Select`, `Cut`, a
  grouped specialist-tools popover (`Trim & edit`: Ripple edit, Rolling edit,
  Rate stretch, Slip, Slide; `Track select`: forward and backward; `Navigate`:
  Hand, Zoom), the drop-mode picker (`Overwrite`, `Insert`, `Overlap`), `Snap`,
  and the `toolbar` extension slot. Next to it sit `Add` (Text clip, Generate
  media), `Options` (Ripple edit mode, Linked selection, Follow playhead, Show
  automation, Mixer, Zoom to selection, Keyboard shortcuts), and zoom controls.
  Tooltips show the shortcut of the active keyboard layout. The row drops its
  labels when it overflows and takes them back only when the bar is as wide as
  the labelled row was (`toolbarFit.ts`). The tools act as on the web: Cut
  splits at the pointer, Slip moves the source (`planSlip`), Slide trims the
  neighbours (`slideClip`), Track select selects from the pointer on (Shift:
  that track), Rate stretch turns an edge drag into a speed change
  (`rateStretchClip`), Hand drags the lanes, Zoom zooms x0.5 at the click
  (Alt: x2). `op-conformance.mjs` runs the package's `rateStretch` and
  `slideEdit` tests against the native ops, and the store differential covers
  `rateStretchClip`, `slideClip` and `planSlip`.
- Keyboard shortcuts (`?` or Options > Keyboard shortcuts…) opens the shortcut
  sheet of `TimelineShortcutsDialog.tsx`. `scripts/extract-keymap.mjs` reads its
  groups and the English strings into `KeymapData.h`, next to the keymap.
  A row the native editor does not run yet is dimmed and says so
  (`ClipGestureController::availableActions`). Actions registered with a key
  appear in the sheet under their group.
- Clip pictures (`src/ui/MediaPreviews`): the waveform of an audio clip and
  the filmstrip of a video clip (the picture of an image clip). The peaks are
  the server's (`audio-peaks.ts`: channel 0, block maxima, 2000 peaks rounded
  to 1/10000). The thumbnails are `clipThumbnails.ts`'s (24 frames at
  i / 23 of the length, 160 px wide, in one atlas built on the worker). Both
  decode off the GUI thread, two files at a time, into a process cache keyed
  by file version (path, size, modification time), so a file replaced in
  place decodes again and a completion for an old version is dropped. Each
  request names its item. A job whose items are all gone is dropped, or
  interrupted when it runs. The cache keeps the thumbnails of the 32 most
  recent files, and a failure retries after 30 s. The waveform is one
  geometry node and the filmstrip texture nodes over one shared texture per
  atlas and window. Unused textures are freed beyond a 64 MiB budget. Both
  draw only the part of the clip within one viewport of the view, so a long
  clip at the finest zoom costs no more than a short one. Playback repaints
  nothing (D30).
  `node scripts/peaks-check.mjs SERVER TIMELINE_ID` compares the native
  peaks with the server's route for every audio asset of a timeline opened
  once with `--server` (`--peaks FILE` prints the native ones).
- Markers and the in/out range: `M` adds a marker at the playhead (an undo
  entry on the raw `markers` array), Shift+M and Ctrl+Shift+M go to the next
  and previous one, a flag's label seeks and its x deletes it. See
  [Markers](#markers) for review notes and ranges. I and O set
  the range (view state, as the web's playback store), X marks the selection
  or the clip under the playhead, Shift+I and Shift+O go to it, Ctrl+Shift+X
  clears it. The ruler draws the band and the marker
  lines.
- Save state of a server timeline (`autosave`, M5b): the document bar shows
  the name, the save state (Saved, Unsaved changes, Saving..., Not saved)
  and Undo and Redo. A conflict shows a warning banner with `lastError`. A
  save refused with `UNKNOWN_FIELDS` shows a banner that lists the fields and
  suggests an update of the app or the server. A banner
  names a recovery copy only through the controller's `keptCopy` and
  `recoveryError`.

A merge that refuses some of the server's changes lists each one with Accept
and Discard in `ExternalConflictsBanner` (D34), as the web's ConflictBanner
does. Transient save failures retry automatically with doubling backoff up to
30 s; `saveErrorBanner` has no manual Retry button yet (explicit saves go
through `AutosaveController::saveDocument()`).

## Editing (M4)

The clip edits copy the web: the operations of `packages/timeline`
(`trimClip`, `splitClip`, `rippleEdit`, `dropResolve`, snapping) in
`src/edit/ClipOps`, the store actions that wrap them with the lock and link
rules (`TimelineStore.ts`) in `src/edit/EditActions`, the gestures of
`useClipDrag.ts` and `useClipTrim.ts` (`trimModeFor`) in
`src/edit/ClipGestureController`, and the keys of `timelineKeymap.ts` in
`src/edit/Keymap` (the table is generated: `node scripts/extract-keymap.mjs`,
`--check` for drift). `src/edit/KeymapOverlay.h` changes a preset natively
without editing `web/`: `resolveTimelineAction` applies it and
`resolveWebTimelineAction` does not, and `keymap-differential` compares the web
table only. Every edit works on the raw clip JSON and keeps the fields it does
not own (D4).

- Move (body drag): snaps both edges within 8 px, Alt moves freely, follows
  the pointer onto a lane whose type takes the clip, moves a multi-selection
  together, and settles the drop with the drop mode (Overwrite; Ctrl/Cmd on
  release inserts). A click selects; Shift adds, Ctrl/Cmd toggles.
- Trim (the 8 px grips): plain, ripple (Options > Ripple edit mode, or
  the B tool) or roll (Ctrl/Cmd, or the N tool).
- Keys (Premiere preset, the default): Ctrl+K split at the playhead, Delete,
  Shift+Delete ripple delete, Ctrl+A / Ctrl+Shift+A, Alt+arrows nudge a frame
  (Shift: a second), Ctrl+Z / Ctrl+Shift+Z, S snap, V/B/N tools, the zoom keys.
- Undo: a `QUndoStack` on `TimelineModel`. A gesture is one entry, a held
  nudge key one entry.
- Escape cancels a gesture and puts back the state at the press; any other
  editing key cancels the gesture first. A new document ends a gesture with
  no write (gestures are bound to the document generation).
- Trims, ripples and rolls stop at the source's end: the probed length of
  the media file (probed off the GUI thread), or until that is known the
  furthest out-point seen on the asset; a head roll uses the neighbour's.
- An edited clip keeps the media its load resolved (a relative path or a
  server cache path), so a split or an undone delete plays the same file.

Refused rather than half done: a split or trim of a clip with a time-remap
curve (a link unit with such a member does not split at all, and a
[frame hold](#export-frame-and-frame-hold) is allowed), group clips as edit
targets (a ripple still moves a group with its children), and a split or drop
that would split or remove a clip owning a media track.

```bash
cmake --build build --target conformance-helpers  # timeline-ops and every suite's oracle
node native/timeline/scripts/op-conformance.mjs   # defaults to build/timeline-ops
./build/tst_tracksui                               # gestures, keys, undo (offscreen)
./build/tst_editpreview                            # the preview draws an edit on the next frame
```

The full build makes every helper the run needs. After a partial build,
`conformance-helpers` builds just the app, `timeline-ops` and the oracle each
suite in `scripts/conformance/suites/` calls. A missing helper stops the run
before vitest starts and names the binary.

`op-conformance.mjs` checks the native code against the TypeScript in four
ways, through `timeline-ops` (one call per process, JSON in and out):
the package's own tests for the operations run unchanged with their imports
answered by the native code; a randomized differential of the operations;
a randomized differential of the web store's actions (`TimelineStore.ts`,
run in jsdom) against the native actions; and every key with every
modifier in each keymap preset.
The package tests the native code does not pass are skipped by name and
replaced in `conformance/known-differences.test.ts`: the `toBe` identity
case with deep equality, and each unported-curve case with the exact
refusal error. The run fails when vitest fails, a requested suite is
missing, does not load or compares nothing, or a skipped test no longer
exists. Ids are compared strictly: every input id must come back unchanged,
only fresh 32-hex ids are renamed, clip ids must be unique and every
`parentId` must name a clip.

## Premiere editing

These features follow Premiere's commands. Ported algorithms keep their notice in
`licenses/FilmCraft-MIT.txt`. Panels, menu items, key actions, edits and monitor
views register through [src/wiring/README.md](src/wiring/README.md).

Each part ends with its tests. Run them from `native/timeline/` under Xvfb, as in
[Linux](#linux), with `ctest --test-dir build -R '^(name|name)$' --output-on-failure`.
`ctest` gives every test a private preferences file (`cmake/TestPreferences.cmake`).
To run a test binary directly, set `NODETOOL_TIMELINE_PREFERENCES` to a scratch
file, or the test writes to your real `Timeline.conf`.

### Menus

The menu bar has File, Edit, Clip, Sequence, Markers, View, Playback, Window and
Help, with Premiere's groups. `src/app/Menus/StandardMenus.cpp` holds the standard
items as one table, and a module registers its own. An item shows the active
preset's key and a checkmark when it is a toggle. An item that is off carries a
reason, which context menus show under the label. The native bar only greys the
item, because `QPlatformMenuItem` has no tooltip API. Linux has no in-window menu
bar, so the bar is visible only with a D-Bus global menu registrar.

Every command is in a menu unless `tst_menus` lists it as key only, with the
reason. Key-only commands are the repeat steps (nudge, slide, one-frame trim, clip
volume), pointer gesture modifiers, Escape, the take number keys, `toggleDawMode`
and `closeGapAt`.

Right-clicking opens a menu at the pointer on a clip, gap, ruler, edit point or
marker. A clip row that can never work on the clip's type is left out instead of
greyed. A clip's Label submenu sets `labelColor`. A gap offers Ripple delete. An
edit point offers the five trim types and the default transition.

`node scripts/menu-parity.mjs build/nodetool-timeline` regenerates
`docs/menu-parity.md` from `docs/premiere-menus.txt` and `--dump-menus`. Without a
display, run it under `xvfb-run`. `--check` compares against the checked-in report.
It reports gaps and is not a gate.

Tests: `tst_menus`, `tst_appshell_menus`, `menu_parity_report`.

### Keyboard presets

The Premiere keys come from the web table, which binds Ctrl+Shift+L for loop,
Shift+2 to Shift+0 for panels and Shift+= and Shift+- to expand and minimize
tracks. `src/edit/KeymapOverlay.h` holds the keys only the native editor binds:
Ctrl+K to split, Ctrl+Shift+E to export a frame, Alt+M to clear a marker, and
Shift+1, Shift+6 and Shift+7 for the Library, Mixer and Effects panels. A key the preset binds means that action alone, even
when it refuses, and a registered default key gives way to the preset.

The first interactive launch shows a keyboard layout prompt, which does not block
the document or take focus. Only `main` sets `nativeInteractiveRun`, so other runs
never see it.

Tests: `tst_keyboardpresets` fails on a binding with no handler and on a key bound
twice.

### Workspaces

Window > Workspaces lists the ported workspaces and two native ones: Color
(Alt+Shift+5, with the Color and Scopes panels) and Audio (Alt+Shift+6, with the
Audio panel on the right). Review hides the Color, Audio and Effect Controls panels
so its right side stays empty. Default layouts always include the Source tab, so
Program does not take the whole viewport. The Text tab is the active left tab in
Editing.

Tests: `tst_dockstore`, `tst_dockui`, `dock_conformance`.

### Frame capture

`FrameCapture` returns a composited or source frame as a `QImage` through a helper
process, the hidden `--frame-server` mode of the same executable. Scopes, Reference
and Match use it. See [src/wiring/README.md](src/wiring/README.md).

Tests: `tst_framecapture`.

### Source monitor

Selecting an asset loads it while the Source panel shows. Source has its own clock
and audio engine, and its audio mode follows `--audio`. Starting Source stops
Program, and starting or scrubbing Program stops Source. Sound plays only at rate
exactly 1. Images show the picture, and audio shows a clickable waveform.

A press inside the panel gives it the keys, and a press elsewhere hands them back.
Source keys are Space, J, K, L, Left/Right and Shift+Left/Right. Marks are I and O,
go-to In/Out and clear marks follow the keyboard preset, and edit keys still reach
the editor. Marks are saved per asset in preferences under `source/marks`, most
recently used last, capped at 500. They are not in the document or in undo.

The `source.place` edit is the one placement path, and places linked clips in one
undo entry. Dragging the video, audio or both icons, or the picture, places the
range captured at lift, and the drop mode comes from the toolbar. V and A patch
chips in the track header drive Insert, Overwrite and Append. With no chip lit,
today's targeting applies. Once any chip is lit, only lit streams place.

Tests: `tst_sourceviewer`, `tst_sourcerange`, `tst_sourceplacement`,
`tst_sourcemonitor`, `tst_sourcepanel`, `sourceedit_oracle`.

### Program monitor

Wheel or pinch zooms about the pointer from 10% to 1600%. Middle-drag or the Hand
tool pans, and Fit resets both. The wrench menu holds Display mode, Playback and
Paused resolution, Show controls, Safe margins, Transparency grid, Rulers, Guides,
Lock guides and Clear guides. The transport has a zoom dropdown, and View repeats
the same items. All of this is view state: it is not saved and not undoable.

Reduced resolution never affects `--stills` or export. A scene with a group effect
or a backdrop treatment composites at full size, because those stages take sizes in
document pixels.

The timecode field in Program and Source accepts `1015` (right-aligned HHMMSSFF),
`00:00:10:15`, `+10` and `-5` (frames) and `-1.00` (one second). Drag scrubs one
frame per pixel, and Shift makes it 10. Enter commits, Escape restores, and invalid
text never seeks. Source counts at the rate an asset reports, otherwise at the
sequence rate, and says so beside the field. View > Timecode Ruler and the ruler's
context menu switch the ruler to HH:MM:SS:FF.

`--preview-resolution full|half|quarter|eighth` applies to `--bench` and
`--ui-bench`. `--monitor-state JSON` applies to `--screenshot`, which then waits for
pending captures.

Tests: `tst_monitorui`, `tst_monitorview`, `tst_monitorcompositor`, `tst_timecode`.

### Trim mode

Clicking an edit point with the Ripple or Rolling tool enters trim mode, and so do
Sequence > Trim Edit and Shift+T where the preset leaves that key free. Ripple
points are red, and roll or regular points are yellow. Shift-click toggles a point,
and Linked selection adds partner edges. Ctrl+T cycles ripple, roll and regular
while in trim mode.

The preset trim keys (`trimEditLeft`, `trimEditRight` and their Large forms) move 1
and 5 frames, and E extends to the playhead. The Program monitor switches to the
Trim view. Dragging in a picture trims that side, and dragging between the pictures
rolls. L and J run a dynamic trim, doubling to 8x. K commits one undo entry. Escape
cancels the trim, and a second Escape leaves. Space loops around the edit using
Preferences > Preroll and Postroll (`playback/prerollMs`, `playback/postrollMs`),
which also drive the play-around keys. A click on a clip body or empty lane leaves.
Ruler and transport clicks do not, so the playhead can move before E.

Tests: `tst_trimmodel`, `tst_trimmode`, `tst_trimmode_frames`.

### Takes

Keys 1 to 9 switch the take of the selected clips or of the top clip at the playhead
on a targeted track. Ctrl+1 to Ctrl+9 split at the playhead and switch the part after
it. Key 0 toggles recording. During playback with recording on, a number cuts at the
nearest frame edge, and the pass is one undo entry that ends when playback stops or
recording is toggled off. Numbers count finished takes in `versions[]` order, and
while the Takes view is open they pick from the shown page. A clip with more than one
take shows a badge such as 2/4.

The Takes view is under View > Monitor Display, the wrench menu and Clip > Takes.
Click switches, Ctrl+click cuts, and right-click opens a menu. Refusals appear in the
document bar for 6 seconds and change nothing.

Tests: `tst_takeswitch`, `tst_takeswitchui`.

### Inspector, Motion and AI panels

The Inspector answers what the selected item is. Every clip shows its identity card, Media and
Timing. Text shows for a text clip, Shape for a shape and Caption for a caption. Transition shows only
when a transition is selected, which means its clip's start edit point: click the hatched wedge of an
incoming transition, or the clip's start edge to set one up. Any other click on the clip clears it.

The Motion panel owns how a clip moves over time: Animate and Advanced motion. The AI panel owns
generation for the selected clip and the tools that run a tracking model, Follow object and Smart
reframe, as on the web. It is the tab next to the Assistant, which stays a chat surface. Open them from Window > Motion and Window > AI. No Premiere key applies.
Export Frame's Use as start frame opens the AI panel on image to video. A group clip's Inspector shows
the Group section and Timing, and its animation is in the Motion panel.

Tests: `tst_dockui`, `tst_inspectorsections`, `tst_transitions`.

### Effects panel

The Effects panel is a tab beside the Library, and Window > Effects or Shift+7 in the Premiere preset
opens it. It lists every effect that is not a grade, in Video and Audio groups, with a search field.
Double-click an effect to add it to the selection, in one undo step. A video effect skips sound clips
and an audio effect skips everything else, and locked clips are skipped. With nothing to act on, the
row is dimmed, its tooltip says why, and a double-click puts the same reason in the panel's status
line. Dragging an effect onto a clip adds it to that clip, with or without a selection. Transitions
keep their own route through the clip menu and the edit point menu. Scripts moved to Shift+0, because
Premiere's preset uses Shift+7 for Effects.

Tests: `tst_dockui`, `tst_clipeffects`, `tst_clipaudio`.

### Effect Controls

Effect Controls owns what a selected clip does on screen and on the speakers. It is the tab right
after the Inspector, so Transform is one click away. Open it from its tab, Window > Effect
Controls or Shift+5 in the Premiere preset, where the Inspector moved to Shift+9.

The groups follow Premiere's fixed effects. Motion holds Position, Scale, Rotation, Anchor, Rotation
X, Rotation Y, Perspective and Depth, each keyed, and Camera follows it on 3D clips. Then come Opacity, Time
Remapping, Crop, Corners, Motion blur and the clip's effects. Under audio come Volume, with its keyed
Level row and the fades, and the audio effects. Each effect has its chain order and Remove in its heading, and a
grade also has an action that opens the Color panel. A group clip lists Motion, Opacity, Corners,
Motion blur and its effects. Crop, Corners and the numeric parameters of effects from the Effects panel are keyed rows. A control that cannot be keyframed is a row in the
same list over an empty lane, so the panel has one shape. Groups collapse, and fixed groups and
sections remember that across clips. All but Camera and the sections without one have an enable
switch, and Time Remapping's switch is in its heading.

The Program monitor's transform handles edit the same document, so a drag shows in the Motion row
at once.

The Inspector answers what the item is, and this differs from the web editor, whose Inspector still
holds Render, Transform and the rest. No schema or protocol field differs between them. Native keys
some parameters web does not, in a clip's `paramCurves` field, which web keeps and draws at the static
value. See [web-followups.md](docs/web-followups.md).
Sections are separate components registered with `registerInspectorSection`, and its `panel`
argument says which panel hosts one, so a quick section can return to the Inspector with one word.

In the lanes, a click selects and leaves the playhead alone, Ctrl or Shift adds to the
selection, a drag on an empty lane is a marquee, and a drag moves the selection as a
group. Delete removes the selection, and Escape cancels a drag or clears the selection.
Ctrl+wheel zooms and Shift+wheel scrolls. Rows open value and velocity graphs, and
Bezier handles on the value graph write `cubic-bezier` easings. Alt+K and the keyframe
navigation keys act on the panel's active row only while the panel is visible. Otherwise
navigation covers every row.

A new Editing layout puts the tab right after the Inspector. A saved layout that already places it
keeps its place until Reset to Saved Layout, and a layout with no place for it gets the same one.

Tests: `tst_keyframes`, `tst_dockui`, `tst_keyedrender`, which compares keyed frames between the preview compositor and the export's offscreen frames, and `tst_keyframesui`, which runs `src/edit/keyframes/qmltests/tst_effectcontrols.qml`. `tst_keyframes` compares what the edits write with `src/edit/keyframes/fixtures/param-curves.json`, and `packages/execution/tests/timeline-param-curves.test.ts` parses that file with the schema, so a saved document's curves are checked on both sides.

### Color and scopes

The Scopes panel shows the luma waveform, RGB parade, vectorscope and histogram of the
graded frame, in Rec. 709 at 8 bits. It computes only while shown, on its own worker
thread, with one capture in flight. `ScopesController::readNumbers` needs only `capture`
set.

The Color panel maps onto existing effects: Basic Correction is the `color`
effect plus the first `exposure` effect (Exposure, Whites and Blacks), Wheels the first
`liftGammaGain`, Curves the first `curves`, Hue Saturation Curves the first `hueSatCurves`
and Vignette the first `vignette`. A section switch is its effect's `enabled` field, and Reset
removes the effect. The header names the clip, because a grade applies to one clip instance.
Its fx button turns every one of these effects off, or on again, in one undo entry.
The Color panel owns these grades, so the Inspector has no Color section and the add-effect list
leaves out `color`, `curves`, `liftGammaGain`, `hueSatCurves` and `vignette`. Effect Controls still lists them to
see, enable and key them, and each has an action that opens this panel.
Basic Correction is listed first but renders last, because the renderer runs color effects
after the rest of the chain. Drag a wheel's puck or use the arrow keys. A held key is one
undo entry, Escape cancels, and double click or Delete resets it.

For Match, choose Use playhead frame or Use selected clip, select the shot to change and
press Match. It writes `liftGammaGain` and saturation as one undo entry, and enables the
color effect if it was off. It refuses a `lut`, `posterize`, `stylize`, generator, `chromaKey`
, `glow`, `exposure`, `secondaryColor` or `hueSatCurves` effect after the wheels, and refuses if the clip or track changed or locked while
it ran. Protect skin tones is on by default and limits the skin hue shift to 8 degrees.

Tests: `tst_scopemath`, `tst_colormatch`, `tst_colorpanel`, `colorpanel_wheelmath`. The fixture
is `src/preview/effects/fixtures/clip-color-panel.json`.

### Audio roles, loudness and ducking

[src/edit/audioroles/README.md](src/edit/audioroles/README.md) describes the data, the
measurement and the live meter. Roles are the optional clip field `audioRole`, matches write
clip `volumeDb`, and ducking writes the track's mixer `volumeDb` lane, so the mixer, the
exporter and the web editor need no special case. Ducking lowers the whole track, so keep
Music and Ambience on tracks of their own.

The Audio panel (id `audio`) has the LUFS meter, role buttons, per-role targets and Match and
Duck controls. It is registered in the bottom slot, the Audio workspace places it on the right,
and Review hides it. The gain dialog adds Normalize loudness to and Normalize peak to. Headless:
`nodetool-timeline fixture.json --audio-roles match|normalize|duck`, then `--render-audio` on the
output.

Tests: `tst_loudness`, `tst_ducking`, `tst_liveloudness`, `tst_loudnessengine`, `tst_audioroles`,
`tst_audiorolesui`, `audio_roles_cli`. For the data race check, build `tst_liveloudness` and
`tst_loudnessengine` with `NT_SANITIZE=thread`.

### Playback audio

Dragging the playhead or ruler plays a 70 ms burst. "Play audio while scrubbing" is on by default
and is toggled by Shift+S (`toggleScrubAudio`), Playback > Play Audio While Scrubbing, the speaker
button on the transport bar and Settings. It is stored as `playback/scrubAudio`. Off means a drag
still seeks, silently.

"Keep pitch while shuttling" (`toggleShuttleKeepsPitch`, `playback/shuttleKeepsPitch`) is on by
default. It applies to forward rates from 0.1x to 8x except 1x. Rate 1, reverse (silent) and the
setting off use the `mixBlock` path, where speed shifts pitch as WebAudio `playbackRate` does. Clip
speed always shifts pitch, because the offline mix must match the web.

When an anchor sets `keepPitch`, the audio worker mixes the 1x signal, stretches it with
`ShuttleStretcher` (WSOLA) and writes into a lock-free ring indexed by output frame and stamped with
the command sequence. The device callback only copies from the ring. A late producer skips ahead,
counted in `stats.shuttleSkipped`, and frames copied count in `stats.shuttleFrames`. A rate change
involving a pitch-kept rate sends a seek command, so the engine builds a fresh session.

Tests: `tst_shuttlestretch`, `tst_shuttleaudio`, `tst_audioengine`, `tst_audioclock`.

### Markers

A double-click on a flag, or the marker context menu, opens Edit Marker with name, notes, colour,
duration and author. A range marker shades its duration on the ruler, and a grip at its end resizes
it. The Markers panel (left slot, id `markers`) has search, a colour filter, click to seek, Ctrl and
Shift select, and multi-select delete. The `MarkerSession` QML singleton holds selection and the
edit and export requests, and changes no model.

Edits are `markers.add`, `markers.update` (`{ids, patch}`: an empty note, colour or author or a zero
duration removes the field, a time or duration needs a single ID, and an unknown ID refuses the whole
edit) and `markers.remove` (`{ids}`). Each is one undo entry. The `markerEditor` overlay panel is
registered in C++ (`MarkerPanels.cpp`), because an `nt-panel` marker would add an overlay panel to
the QML executables that `tst_appshell_isolation` expects to have none.

In the Premiere preset, Ctrl+M adds a marker from In to Out and Alt+Shift+M adds a range marker.
Ctrl+Shift+M stays Previous Marker. Other presets reach both commands through the Markers menu.
`ui_timeline_add_marker` on the native editor accepts `note`, `color` and `durationMs`, and sets
author to `Assistant`.

CSV export has the columns Time, Duration, Name, Notes, Author and Colour, with every field quoted,
CRLF row ends, and a leading apostrophe on text that starts with `=`, `+`, `-` or `@`.

Tests: `tst_markerops`, `tst_markers`, `wiring_markers`.

### Text panel

The Text panel (Window > Text, `panelText`, panel ID `transcript`) has Transcript and Captions tabs.
Words come from `clip.caption.words`, local to the clip. Click selects, Shift+click extends, and Left
and Right move the selection. The selection sets In and Out. Delete lifts it, and Shift+Delete or
Backspace extracts it, through `removeRange` and its sync locks. When the words have sound, the cut
first waits for an `AudioRoles` job that moves each edge onto the quiet beside the words, as Remove
Filler Words does (`src/edit/audioroles/README.md`). Words that run straight into speech are not cut,
and the status line says so. Disabled, reversed and time-remapped clips give no transcript words,
because their clip-local times do not match the picture.

The Captions tab lists the cues the renderers show. Edits are `captions.setText`, `captions.setTimes`,
`captions.split`, `captions.merge`, `captions.delete` and `captions.add`.

`nt::render2d::loadTimelineFonts()` must run before any QML loads, because a font added after the
interface has text garbles that text.

Tests: `tst_transcript`, `tst_textpanel`, `transcript_oracle`
(`scripts/conformance/suites/transcript.mjs`).

### Reference and comparison

The Reference panel (ID `reference`, bottom slot) is parked or ganged to the playhead, with step
buttons, Match playhead, an editable timecode, Picture or Scopes display, and a take selector for the
selected clip. The Comparison monitor view (ID `comparison`) shows the reference left and the current
frame right, with shared zoom and pan.

Set a reference from the panel, the wrench menu, View > Set Reference Frame, the clip menu (first frame,
last frame, Compare another take) or the marker menu. The key actions have no default keys:
`setReferenceFrame`, `referenceClipFirstFrame`, `referenceClipLastFrame`, `referenceClipTake` and
`referenceMarker`.

A reference is a `FrameCapture` still and view state only, with no document field and no undo entry. An
edit marks a parked frame stale until Refresh. A ganged frame recaptures at most about 5 times per
second while playing.

Tests: `tst_reference`.

### Remix

Clip > Remix… (shell menu, clip context menu, key action `remixClip`) opens a dialog for the selected
audio clip. Analysis, preview and bake run off the GUI thread, at 24 kHz mono for analysis and 48 kHz
stereo for output. Code is in `src/remix/`: `RemixDsp`, `RemixFile`, `clip/RemixEdit`,
`clip/RemixController` and `clip/RemixBackend`.

`clip.remix` appends a source take when the current asset is not already a take, then a remix take, and
sets `currentAssetId`, `activeTakeId`, `durationMs`, `inPointMs` and `outPointMs`. The remix metadata is in
`versions[].paramOverridesSnapshot.remix`, so there are no new document fields. `clip.remix.revert` puts the
original back. A new target remixes the original source again, not the previous remix.

A clip with a speed change or time remap, a locked clip or track, and a result longer than the clip that
overlaps the next clip are refused. The planner picks a beat-quantized plan and the renderer resamples it to
the exact target frame count, and the dialog shows the tempo change this causes.

Tests: `tst_remix`, `tst_remixedit`, `tst_remixui`, `remix_oracle`, `remix_server`.

### Scene Edit Detection

Clip > Scene Edit Detection… analyses the selected video clips with a port of FilmCraft's hard-cut
detector, with no dissolve or fade detection. The scan runs on a worker thread at 256 px, keeps memory flat
and can be stopped. Sensitivity and Shortest shot update the cut count from stored differences with no rescan.
Apply Cuts also cuts linked audio, and Create Markers adds "Scene cut" markers, each one undo entry. Locked
clips are left out. Clips with a time remap are analysed but only get markers.

`scripts/make-fixtures.sh` writes the `scene-cuts`, `scene-motion` and `scene-lighting` fixtures. For long
runs set `NT_SCENE_LONG=1`. `tst_shotscan` generates its own 10-minute file, and `tst_sceneedit` also needs
`NT_SCENE_LONG_FILE`.

Tests: `tst_scenedetect`, `tst_shotscan`, `tst_sceneeditplan`, `tst_sceneedit`.

### Export

The export dialog has a range (Entire timeline, In to Out by default when marks exist, Custom in seconds),
output size, frame rate and bit rate, a fit or fill rule, and built-in and user presets stored in preferences
(`export/userPresets`, `export/lastPreset`, `export/lastSettings`). The Export button queues a job with
`ExportQueue`, which captures the snapshot and media leases at queue time and runs one job at a time through
`ExportController::startSnapshot`. A failed job keeps its reason and the queue continues.

Quick Export (document bar and File menu) re-uses the last settings over the marked range. Ctrl+M (key action
`exportVideo`) opens the dialog, except in the Premiere preset, where Ctrl+M adds a marker from In to Out and
Export has no key.

`--export` also takes `--start-ms`, `--end-ms`, `--width`, `--height`, `--fps`, `--video-bitrate` and
`--scale-mode`. A cancelled export process exits within `kCancelStopBudgetMs`, enforced by a watchdog in
`ExportCli.cpp`. The editor waits at most `kShutdownGraceMs` plus 1 s on close.

Tests: `tst_exportdialog`, `tst_exportqueue`, `tst_exportsnapshot`, `export_range`, `export_range_bitrate`, `export_cancel`,
`export_controller_cancel`, `export_golden_1` to `export_golden_4`.

### Export Frame and Frame Hold

Export Frame opens from a camera button in Program and Source, File > Export Frame…, Ctrl+Shift+E in the
Premiere preset and Ctrl+Alt+E in the others. In the Premiere preset `sourceAppend` moved to Ctrl+Alt+E. Keyboard
focus picks the monitor. The frame and its time are captured when the dialog opens, and it renders from the
original media at full resolution, whatever the preview resolution or proxy. It writes PNG or JPEG (quality 95)
to a file or the Library. After a Library save, Use as start frame places the still at the end of the sequence and
opens image to video, and Use as reference opens Generate with the frame attached. Headless:
`nodetool-timeline --export-frame <doc> --time-ms N --out path`, or `--library --name X --server URL`, or
`--source file|asset://id`.

Frame Hold is in Clip > Video Options and the clip context menu. A hold is a `timeRemap` with two keyframes at
the same `sourceMs`, with no new document field. Hold on Playhead on an existing hold uses the clip's rate mapping
and is clamped inside its source window. Split and trim accept a constant remap in native and web (`isHoldRemap`).
They leave in and out points unchanged, and a trim has no source limit, so a hold can run past the media. Disabling
a hold that ran past its source window shortens the clip to that window and leaves a gap. On Add Frame Hold, linked
audio splits with the video and keeps playing. On Insert Frame Hold Segment, linked audio splits with a gap the
length of the hold, and later clips ripple under the same rules as Source Insert. Audio inside an unlinked video
clip is silent during a hold. Premiere export reports a hold as a time remap that needs baking.

Tests: `tst_frameexport`, `frameexport_stills`, `frameexport_server`, `tst_frameexportui`, `tst_framehold`,
`framehold_export`.

### Premiere XML

File > Export to Premiere Pro… and Import Premiere XML… (`src/interchange`, `qml/interchange/PremierePanel.qml`)
need a server timeline, and a file timeline gets a dialog with the reason and no upload-first. Export streams
`/api/timelines/<id>/export-premiere` into a `QSaveFile`, reads the report from the `x-nodetool-export-report`
header and can be cancelled. Import accepts a zip, or an XML that the app packs with the media its pathurls name
(`media/<n>-<name>`, pathurls rewritten), and posts to `/api/timelines/import-zip` with a `json` part.

Export carries Basic Motion, opacity, constant speed, reverse (a two-keyframe time remap), clip volume, fades, track
fader and pan, with keyframes and `pproTicks`. The report dialog lists what was left out or needs baking.

Tests: `tst_premiere`, `premiere_server` (uses `scripts/scratch-server.mjs`), and the TypeScript interchange tests in
`packages/timeline/tests/` and `packages/websocket/tests/`.

### Library hover scrub

Moving across a video tile in the Library shows the frame at that position, using the `LibraryScrub` QML singleton in
`src/assets/libraryscrub/` and `LibraryScrubFrame`, which draws one atlas crop per hovered tile. The frame is the
nearest of the 24 atlas thumbnails. The mark and cue time is the pointer fraction times the asset's duration, or the
thumbnail time when the duration is unknown. After a 150 ms dwell the scrub acquires the clip's picture (proxy, else
original) from the Host media store and decodes the atlas from that lease. A failed acquire is retried after 30 s.

I and O mark the hovered clip through `SourceViewerState.markAsset` without opening it, and a left press cues Source at
the hovered time. The key filter steps aside for a focused text input, for focus inside the Source panel, and when the
scrub is off. `library/hoverScrub` is on by default. Shift+H (`toggleLibraryScrub`), View > Scrub Clips in the Library
and Preferences toggle it.

Tests: `tst_libraryscrub`.

## Bench

```bash
./build/nodetool-timeline fixtures/synthetic-8.json --bench --frames 600 --size 1920x1080 --budget budgets/m1a.json
```

The bench needs a display. It renders `--warmup` frames (default 30) at t=0,
and keeps holding (at most 4 s) until every layer shows its exact frame, as
play start waits for its sources (D22); `scheduling.warmupReady` says
whether they were ready. Then it moves the playhead one sequence frame per rendered frame for `--frames`
frames, so 600 frames cover 20 s of a 30 fps timeline. Warm-up frames are left
out of every measurement. The `warmup` object reports the largest render
interval and CPU time among them, and the frame where each happened: window
show, source creation and pipeline setup land there. Vsync is on unless
`--no-vsync` is given.

It prints one JSON line to stdout. Each measurement has `p50`, `p95`, `max`
and `count`, or is `null` with no samples. The measurements are separate and
never added. Only intervals with both ends in the measured range count:

| Field | Meaning |
|---|---|
| `cpuMs` | The `render()` body: source uploads and command recording |
| `gpuMs` | Information only, with no budget. `QRhiCommandBuffer::lastCompletedGpuTime()` polled once per frame: the whole window's GPU time (QML included, at the physical size in `window`) for a frame up to `QRhi::FramesInFlight` earlier. The first measured frames are left out for that reason. `null` when under 90% of the frames saw a value |
| `submitIntervalMs` | Time between `QQuickWindow::frameSwapped` signals on the render thread. Qt emits it when a frame is queued for presentation, not when it is shown |
| `renderIntervalMs` | Time between `render()` starts |
| `screenRefreshHz`, `measuredCadenceHz` | Information only: the rate `QScreen` reports, and the rate the window ran at (the p50 submission interval snapped to 120, 60 or 30 Hz) |
| `targetHz`, `skippedSubmits`, `skippedSubmitsFraction` | Missed slots of an explicit target rate (`targetHz` in the budget, default 60): each submission interval over 1.5 target periods counts `round(interval / period) - 1`. A steady 30 Hz run therefore fails a 60 Hz target. `null` without vsync. The fraction is over the measured frames |
| `window` | Logical size, device pixel ratio, and physical size of the window |

**Not met yet:** the DESIGN presentation criterion (`presentIntervalMs` from the
drawable's presented time). The app does not read Metal drawable present
times, so the bench reports submission timing only.

`--budget` takes a JSON file (`budgets/m1a.json`) or the inline form
`targetHz=60,cpuMs.p95=2`. `submitIntervalMs` is a diagnostic: the budgets
no longer gate on it, because a millisecond of submission jitter is not a
missed slot. Keys are
`<cpuMs|submitIntervalMs|renderIntervalMs>.<p50|p95|max|count>` (`count` is a
minimum, the rest are maxima) or `skippedSubmitsFraction`. `gpuMs` takes no
limit. The run exits 1 when an entry is over its limit or has no samples, and
the `budget` object lists each result. Without `--budget` it exits 0. A bench
whose window closes before the report exits 3. Per-frame statistics are
collected only in bench mode.

`SyntheticSource` uploads its full pattern once. Later frames upload only the
moving block and, once a second, the timecode, so the measured CPU time is
mostly the compositor's.

### Media bench

```bash
./build/nodetool-timeline fixtures/video-4tracks.json --bench --realtime 15 --size 1920x1080 --budget budgets/m1b.json
```

`--realtime SECONDS` plays the clock in real time instead of stepping it,
then closes the timeline and times how long the decoders take to close. It
adds these fields:

| Field | Meaning |
|---|---|
| `frameError` | Per frame, the largest difference in source frames between the frame a drawn media layer shows and the D17 pick for the clock time. For a constant-rate source it is the index difference. For a variable-rate source it is 0 when the decoder reports the exact pick, else 1 (a lower bound) |
| `frameErrorZeroFraction` | Frames where every media layer drew at frame error 0, over all frames with a media layer |
| `heldFrames` | Frames that kept the last picture because no layer had a frame (D12) |
| `cutMisses` | Media layers on their first frame with no picture: a cut that was not pre-rolled |
| `missingLayerFrames` | Layer-frames without a picture |
| `mediaFrames`, `missingMediaFrames` | Frames with a media layer, and those where a media layer had no picture. A missing picture counts against `frameErrorZeroFraction` |
| `openDecodersMax`, `decoderCloseMs` | Most decoders open at once, and the time from closing the timeline to 0 open decoders (`null` after 3 s) |

`budgets/m1b.json` holds the M1b exit limits: `submitIntervalMs.p95` 17.5,
`cpuMs.p95` 8, `frameError.max` 1, `frameErrorZeroFraction` 0.95,
`missingMediaFrames` 0, `cutMisses` 0, `decoderCloseMs` 1000, `skippedSubmitsFraction` 0.01. A key
with no samples fails, so the media budget fails on a fixture without media.

## Media checks

```bash
node native/timeline/scripts/check-frame-numbers.mjs      # fixtures/video-cuts.json
node native/timeline/scripts/compare-golden.mjs native/timeline/fixtures/video-colorbars-bt709-limited.json --frames 0,45 --min-psnr 40
```

- `check-frame-numbers.mjs` reads the burnt-in 16-bit barcode back at every
  cut frame and the frames around it, and compares it with the source frame
  the D17 rule picks. It runs twice: settled stills (a paused seek to each
  frame: the seek check) and play captures (the first picture during
  real-time playback: the cut check). Both must pass. A black picture fails,
  because it would read as frame 0, and so does a frame playback never
  showed.
- `compare-golden.mjs` renders the same frames through `golden-import.mjs`
  and the native `--stills`, and fails when any PSNR (RGB, ffmpeg `psnr`) is
  under `--min-psnr`. The threshold is 40 dB, the PLAN value for colour.
  Measured: 48.8 dB on each of the four colour-bar files, 48.1–48.9 dB on
  `video-4tracks.json` (scaled layers over a full-frame layer). The RGB
  fixtures (`video-rgb-gbrp.json`, `video-rgb-png.json`) check the
  conversion of RGB input: the worker converts it to BT.709 limited range
  with swscale configured explicitly, and labels the planes so.
- `media-tracks.json` measures 43.8–46.4 dB on both decoders. Its files are
  tagged BT.601 (what the conversion wrote), so no golden check depends on
  the untagged guess.
- Untagged media keeps the D10 guess by height (R6, resolved in DESIGN.md):
  BT.709 at 720 lines or more, else BT.601. `timeline render` reads untagged
  media as BT.601 (the swscale default); aligning it is a follow-up for the
  export path. `untagged-hd-720p.mp4` and `untagged-sd-480p.mp4` and a ctest
  hold the guess.
- `ctest` runs the decoder tests (`tst_ffmpegsource`) on the files from
  `make-fixtures.sh`: a target between two frames, every frame in sequence
  with one seek, a seek forward past 1 s and back, a variable frame rate, a
  superseded seek, the last frame at end of stream, the queue size and decode
  horizon, a raw Annex-B stream with no timestamps (open, frame 0 at 0, a
  seek that recovers by reopening), RGB conversion colour, the queue snapshot
  that keeps a stale frame from reading as exact, and the four D10a
  rejections. `tst_sourcepool` checks that closing a clip never blocks the
  render thread and that the FFmpeg interrupt callback ends a blocked read.

## Hardware decode

```bash
./build/nodetool-timeline fixtures/video-8tracks.json --bench --realtime 15 --size 1920x1080 --decode hw --budget budgets/m1c.json
native/timeline/scripts/check-metal-validation.sh
node native/timeline/scripts/check-frame-numbers.mjs --decode hw
node native/timeline/scripts/compare-golden.mjs native/timeline/fixtures/video-colorbars-bt709-limited.json --frames 0,15 --min-psnr 40 --decode hw
```

`--decode` picks the decoder for every media clip (`--decoder sw|vt|auto` is
the PLAN spelling):

- `sw`: FFmpeg software decode, CPU planes uploaded each frame (M1b, the default).
- `hw`: FFmpeg with VideoToolbox. A clip VideoToolbox cannot decode fails
  and shows a placeholder, so a test knows the hardware path ran.
- `auto`: VideoToolbox, and software when it fails before the first frame.
  The loader report names the decoder and the reason
  (`media X: ok (software), VideoToolbox fallback: ...`).

A VideoToolbox frame keeps its IOSurface-backed NV12 `CVPixelBuffer`. On the
render thread, `../timeline-player/src/preview/hw/VideoToolboxInterop.mm` turns each plane into
an `MTLTexture` through a `CVMetalTextureCache` on the QRhi's `MTLDevice`, and
`QRhiTexture::createFrom()` wraps it. A `FrameRef` holds the pixel buffer, the
Metal textures and the wrappers. When a newer frame replaces it, it goes to
`RetireQueue` with the frame number of its last use, and is released once
`QRhi::FramesInFlight` later frames have begun (D11). Only 8-bit NV12 is
wrapped; 10-bit output falls back (P010 waits, D10).

The bench adds `decode`, `cpuCopies` (planes uploaded from CPU memory; 0 on
the hardware path), `hardwareLayerFrames`, `frameRefCloseMs` (timeline close
to 0 live `FrameRef`s), and `cpu`: the process, GUI thread and render thread
CPU in percent of one core over the measured window, and the rest
(`decodeAndOtherPercent`: decode workers, FFmpeg and VideoToolbox threads, Qt).
With the basic render loop the GUI thread renders too
(`guiAndRenderShareThread`), and its time is subtracted once. A failed CPU
query reports `null`, not 0.
`budgets/m1c.json` holds the M1c limits, with `cpuCopies` 0 and
`frameRefCloseMs` 1000.

`check-metal-validation.sh` renders stills and play captures of
`video-4tracks.json` with `MTL_DEBUG_LAYER=1` on both decoders. It fails on a
non-zero exit, a validation failure in the log, or a log that does not show
validation enabled.

A bench run and a play-capture run hold an `NSProcessInfo` activity
(user-initiated, latency-critical). It keeps the run out of App Nap; it is
not what caused the stalls below.

### Stalls and window exposure

Qt stops rendering a window that is not exposed, and macOS takes exposure
away when another window, a Space switch or a full-screen app covers the
bench window. The playback clock runs on, so a covered run shows a long
render interval (or no frames at all). The bench therefore:

- logs every expose and AppKit occlusion change to stderr with a steady-clock
  time (`diag: ... expose not exposed`, `diag: ... occlusion occluded`);
- reports `exposureLosses` and fails the budget when the window lost
  exposure during the measured window;
- ends with exit 4 and `{"invalid": ...}` when no frame rendered for 3 s;
- lists render stalls over 50 ms in `stalls` (offset, render interval and
  `render()` time), and records `scheduling`: the process nice value and the
  QoS of the GUI, render and decode threads.

`--on-top` keeps the window above other windows without taking focus, which
stops ordinary windows from covering it (a Space switch or a full-screen app
still can). `NT_DIAG_FRAME_ERROR=1` logs each layer with a frame error over
2, with its source time and the shown frame. `--test-hide-after MS` hides the
window mid-run, to check the watchdog.

A note on niceness: zsh starts background jobs (`cmd &`) at nice 5
(`BG_NICE`), which `ps` shows as `SN`. Run a bench in the foreground to
measure at nice 0.

### Teardown and GPU errors

`--teardown-test` plays in a real window, deletes the preview item while
frames are in flight, and renders on. The renderer's destructor retires every
source's last frame, waits for the GPU (`QRhi::finish()`), and only then
releases the retire queue: Qt's Metal command buffers do not retain the
textures they sample. A completed handler on each frame's Metal command
buffer records the GPU's progress, and a `FrameRef` released before the GPU
finished with it is counted (`releasedInFlight`, which must stay 0).
`scripts/window-checks.sh` runs this case with the debug layer. Offscreen
frames cannot show the hazard: an offscreen QRhi frame waits for the GPU
before it returns.

### Window checks

```bash
native/timeline/scripts/window-checks.sh   # writes build/window-checks/summary.json
```

Every check that needs a real window runs from this one script: the M1b and
M1c budgeted benches, the teardown case, six stall measurements (F7) with
the process nice values, the expose and occlusion log, and the stall lists,
and the M2 tracks UI bench in a window (`--ui-bench --ui-window`), and the
M3 checks that need the system output: the live A/V sync on a loopback
device (`--av-sync-live`) and a 600 s soak with 4 video tracks and 8 audio
clips that counts underruns in the device callback. The M3 checks play
sound. The bench window never takes focus, but it is visible, so run the
script when nobody is using the machine. Everything else (ctest, stills, play captures,
the plan, frame-number, golden and Metal-validation checks) runs offscreen.

A frame VideoToolbox decoded but the GPU cannot import is part of the
source's state: before a hardware frame is shown, `auto` reopens in software
with the reason; otherwise, and in `hw`, the clip fails with the reason. A
decode error (from sending a packet or receiving a frame) before the first
VideoToolbox frame takes the same fallback; later, it fails the clip with
the reason instead of freezing on the last frame. The first open and every
reopen apply the same hardware policy.

## Scrub and seek (M1d)

```bash
node native/timeline/scripts/check-scrub.mjs native/timeline/fixtures/video-scrub-gop.json --max-p95-ms 100 --decode hw
node native/timeline/scripts/check-scrub.mjs native/timeline/fixtures/video-scrub-intra.json --max-p95-ms 30 --decode hw
./build/nodetool-timeline fixtures/video-scrub-gop.json --scrub-script scrub/m1d.json --json
```

`--scrub-script FILE` runs a scripted scrub offscreen (no window) and prints
one JSON report. `scrub/m1d.json` has three parts:

- `exactSeeks`: paused seeks to random frames, one at a time, with the scrub
  cache emptied before each (`coldCache`). Each is timed from the request to
  the first frame where every layer shows its exact frame: `latencyMs` and
  `framesToExact` percentiles.
- `cacheSeeks`: show a frame, seek away, seek back. The report has the
  trials attempted, the trials whose setup seeks timed out, `returnHits`
  (seeks back answered by the cache) and `sameFrame` (seeks back exact on the
  first frame after the request).
- `scrubs`: random-walk seeks at `rateHz` for `seconds` (mostly drag steps,
  one in twenty a jump), then stop. Each run records the requests, renders and
  wall time it delivered, whether the last request settled on its exact
  frame, how long that took, and a still for the barcode check.

The report also has the cache memory: resident bytes and their peak (after
eviction, and before eviction), the bytes the cache evicted while another
owner still holds them (`pinnedElsewhereBytes`), and the budget. It lists the
loader report per clip (`media`, with any fallback) and the hardware frames
still wrapped for the GPU (`liveFrameRefs`).

`check-scrub.mjs` runs it with a time limit (`--timeout-s`, default 300; the
child is killed and the verdict fails) and fails on:

- a seek p95 over `--max-p95-ms`, or a seek that never became exact;
- a scrub whose still does not carry the barcode of its last request;
- a run that did not deliver the script: fewer runs or seeks than scripted,
  a request rate under 90 % of `rateHz`, or a run shorter than `seconds`;
- a cache trial that timed out, missed the cache, or was not exact on its
  first frame;
- a missing or non-finite measurement, a budget other than 256 MB, or a peak
  over it.

`node --test scripts/check-scrub.test.mjs` checks the verdict against broken
reports and a run that never finishes.

The scrub cache (`../timeline-player/src/preview/FrameCache`, D19) keeps decoded frames after
they leave a decoder's queue, keyed by media and pts, least recently used out
first, within a shared 256 MB of real allocations. A paused seek checks it
before it seeks. A cached frame is shown only when the frame decoded right
after it in the same run is cached and starts after the target. A header
frame rate proves nothing. While a decoder catches up to a seek target it
skips a non-reference frame only when a packet read earlier starts after it
and by the target, so a frame before a long presentation gap still decodes.

**Open GOP:** x265 writes open GOPs by default. The frames just before a
random access point are decoded after it and reference the GOP before it. A
seek to such a frame can land on the random access point, where those frames
are dropped, so the first frame out starts after the target. The decoder then
seeks further back (1 s, then double) in the same run. Before this, the
render thread restarted the seek at the same place on every frame (about 50
seeks a second), which was the "VideoToolbox hang" that M1d first reported
on `video-scrub-4k-hevc.json`. Software decode had the same loop
(`openGopFramesBeforeRandomAccessPoint`).

**Watchdog (hardware decode):** a hardware decoder can stop returning
frames: it blocks inside `VTDecompressionSessionDecodeFrame`, or accepts
packets and returns nothing. A hardware decoder with a pending target that
decodes no frame for 1 s is stalled. The pool retires it off the render
thread (a worker that does not end within 100 ms is abandoned), reopens the
clip in software for the rest of the session, and the loader report says
"hw decoder stalled, fell back to sw". `tst_sourcepool` proves both stall
forms with test seams. After the open-GOP fix, the 24-scrub 4K stress run did
not trigger it.

Fixtures: `video-scrub-gop.json` (1080p H.264, 2 s GOP),
`video-scrub-intra.json` (the all-intra 960 px proxy that `make-fixtures.sh`
writes, like the server's F4 proxy), and `video-scrub-4k-hevc.json` (4K HEVC,
2 s GOP, no proxy: the PLAN risk).

## Audio (M3)

```bash
ctest --test-dir build -R 'fade|mixer|audioclock|mix_reference|av_sync'
node scripts/check-av-sync.mjs --json
node scripts/check-mix.mjs
./build/nodetool-timeline fixtures/audio-mix.json --render-audio /tmp/mix.f32
./build/nodetool-timeline fixtures/av-sync.json --av-sync
./build/nodetool-timeline fixtures/av-sync.json --play-stills /tmp/play --still-frames 15,45 --audio null --audio-report /tmp/audio.json
./build/nodetool-timeline --audio-devices
```

No automated check makes a sound. The offline render reads the sources
directly, and every real-time check runs on miniaudio's null backend, which
renders at the device rate to no device.

- `--audio none|null|system` picks the output. With an engine, the device is
  the master clock (DESIGN.md D21): the playhead is the audible position.
  `--audio-latency-ms` sets the latency the null device reports, and
  `--audio-report FILE` writes the engine counters at exit: underruns
  (counted in the device callback), late starts, play start, the played
  length, source open failures (with the clip and reason) and decode
  errors, decoders opened and closed, output latency (on CoreAudio also the
  device, safety offset, stream and buffer frames). A decoder closes once
  its clip has played out or leaves the 3 s lookahead.
- `--render-audio OUT.f32` writes the offline mix as raw float32 stereo at
  48 kHz (`--from`, `--to`, `--rate`).
- `--av-sync` runs M3 exit 1 on a fixture whose sources click every second:
  each click of the offline mix within 1 ms of the time the clip placement
  gives it, and on the null device the clock reading that time within 1 ms
  when the click is audible, across a device change with a new latency. It
  also fails on an underrun, a late start, or a play start of 300 ms or more.
- `scripts/check-av-sync.mjs` adds the picture: at each click frame the
  settled still and the first picture of a real-time play on the audio
  clock (`--play-stills --audio null`) are the white flash with the expected
  barcode.
- `scripts/check-mix.mjs` diffs the offline mix with a reference that
  decodes the sources with the ffmpeg CLI and takes every rule from the
  TypeScript (`videoClipsWithOwnAudio`, `soundTrackSoloed`,
  `effectiveAssetId`, `resolveClipFades`, `clipFadeGain`, `sourceRate`, and
  the solo group and gain chain of `renderAudio.ts` and `AudioGraph.ts`), on
  the fixture and on solo, mute and master variants. Tolerance 1e-6.
- `scripts/fade-vectors.mjs` samples the TypeScript fade functions for
  `tst_fadecurves` (tolerance 1e-6). ctest runs it before the test.
- `tst_audioclock` drives `PlaybackClock` with a fake device that runs the
  real callback half of the clock on simulated time: play, seek, rate
  change, device change, fallback to the monotonic clock and back, the
  300 ms start deadline, and an hour on a device 100 ppm fast.
- `--av-sync-live` (window checks only) plays on the system output and
  records a loopback capture device, and compares each click's arrival with
  the audio-master clock. It fails, before any sound, when no loopback
  device is present. It is not M3 exit 3, which needs the presentation time
  of the flash frame on the drawable; no test runner records that yet, so the
  window checks report exit 3 as not met. `--audio-devices` lists the devices and opens
  none.

The mix copies the web rules: clip `volumeDb` and fades, then the track
fader and pan for audio and midi tracks (a video track's own audio keeps
unity gain and centre pan, as `AudioGraph` never sets that chain), then
`master.volumeDb`. Mute, solo, the clip status, and the extracted-audio link
decide which clips sound. A clip speed reads the source at `sourceRate`,
resampled linearly (the pitch shifts, as with WebAudio `playbackRate`). A
cross-fade is two overlapping clips with fades, as `applyAudioCrossfades`
writes them. Clip and track effects (`src/audio/effects`) and automation lanes
(`src/audio/automation`) run through the mixer's hooks. Not mixed yet: midi clips
and time remaps. A rate of 0 or less runs the monotonic clock in silence. An edit
reaches the engine as a new mix snapshot, and unchanged clips keep their PCM rings.

Play and seek send a seek command to the device. The decode worker fills a
PCM ring per clip near the position, and the callback starts the new
position once every clip within 250 ms holds 250 ms of PCM, or at the 300 ms
deadline (counted as a late start). The playhead holds at the target until
that position is audible. A rate change continues the timeline in the
callback without a refill, unless it involves a
[pitch-kept shuttle rate](#playback-audio).

`make-fixtures.sh` writes the audio media: float WAV tones
(`tone-440-48k-mono.wav`, `tone-220-48k-mono.wav`, `tone-lr-48k-stereo.wav`,
`tone-660-44k-mono.wav`), a click track (`clicks-48k.wav`: a 10 ms 1 kHz
cosine burst at each second), and `flash-beep-720p30.mov` (H.264 with a
white flash on frame 30 n, the barcode on top, and the click track as PCM
audio). `scripts/make-audio-soak.mjs` writes the soak fixture (4 video
tracks and 8 audio clips at every moment) and, with `--kind av-sync`, a
long flash-and-beep fixture.

## Platforms and packaging (M6)

```bash
scripts/package-macos.sh          # build-package/NodeTool Timeline.app
scripts/check-package-macos.sh    # verifies a copy of it in a temp folder
scripts/check-portable.sh         # the non-Apple code, as far as macOS can build it
scripts/build-ffmpeg-lgpl.sh      # FFmpeg 8.0 as LGPL shared libraries
```

### Releases

The [native release workflow](../../.github/workflows/release-native.yml),
on a `native-v<version>` tag, calls the
[timeline release workflow](../../.github/workflows/native-timeline-release.yml)
and publishes a separate GitHub release once every Timeline package has passed
its checks. The desktop `v*` releases do not carry the Timeline. To recover a
failed native release, dispatch the native release workflow on the same tag: it
rebuilds that tag and uploads only the missing downloads. A fix to the release
itself needs a new tag, because the timeline release builds only its own
commit. The version in the tag names the downloads. `--version` reports `PROJECT_VERSION` from
`CMakeLists.txt`.

Each platform has one download, `nodetool-timeline-<version>-<platform>`,
with its own NodeTool server inside. The platforms are `macos-arm64` and
`windows-x64` (ZIP) and `linux-x64` (AppImage). With `NODETOOL_SERVER_URL`
set, the app uses that server and does not start its own.

The macOS build is signed and notarized by
[scripts/sign-macos.sh](scripts/sign-macos.sh), with the Developer ID
certificate and notarization login of the Electron release. The Windows and
Linux builds are unsigned.

The release packages come from
[scripts/package-macos-with-server.sh](scripts/package-macos-with-server.sh),
[scripts/package-windows-with-server.sh](scripts/package-windows-with-server.sh)
and [scripts/package-linux-with-server.sh](scripts/package-linux-with-server.sh).
Each runs [scripts/stage-server.sh](scripts/stage-server.sh), which stages
the backend bundle (`scripts/bundle-backend.mjs --profile timeline`) and the
Node runtime that Electron ships. The backend sits in
`Contents/Resources/backend` on macOS, in `backend` next to
`nodetool-timeline.exe` on Windows, and in
`usr/share/nodetool-timeline/backend` in the AppImage. The release boots
each extracted backend with
[scripts/smoke-backend-bundle.mjs](../../scripts/smoke-backend-bundle.mjs).
Opened without a file, the app starts that server on a free loopback port and
lists its timelines ([src/server/BundledServer.h](src/server/BundledServer.h)).
Windows opened from that window, through Open timeline, Recent or a Premiere
import, use the same server. The server stops after the last of these windows
quits, and logs to `server.log` in the app's data folder.

The workflow builds only the app, checks the extracted packages with
[scripts/smoke-package.py](scripts/smoke-package.py), and retains the existing
macOS bundle audit on the app before the backend is added. Windows and Linux
release packaging still need a release run to establish platform
verification.

Hardware decode sits behind one compile-time seam,
`../timeline-player/src/preview/hw/HwInterop.h`: VideoToolbox on macOS, D3D11VA on Windows
(`D3D11Interop`: a GPU copy of each slice of the decoder's texture array
into one NV12 texture, wrapped as R8 and RG8), VAAPI on Linux
(`VulkanInterop`: DMA-BUF planes imported into the QRhi's Vulkan device),
or none. `HwWindow` picks the graphics API and the shared device. Any
hardware failure before the first frame falls back to software (D15).

- **macOS package.** `package-macos.sh` uses `QT_PREFIX` when set, otherwise
  Homebrew's Qt. It selects the LGPL FFmpeg through pkg-config and runs
  `macdeployqt` with the QML imports,
  rewrites the absolute paths that Homebrew's split Qt kegs leave, drops
  every rpath that leaves the bundle and every plug-in or QML module whose
  libraries the bundle does not have (`scripts/macho-deps.py prune`: QtPdf,
  the virtual keyboard, Qt 3D), adds the full licence texts (`licenses/`,
  the FFmpeg source's, miniaudio's, the fonts', FilmCraft's) and
  `Contents/Resources/source/` (the FFmpeg source tarball and
  `SOURCES.txt`: FFmpeg's configuration, then each Homebrew keg the bundle
  holds a file of, with its source archive, patches and recipe checksum),
  and renews the ad-hoc signatures. `macho-deps.py notices` builds that
  list from the bundle's Mach-O files, not from a fixed list, so OpenSSL,
  GLib, PCRE2, ICU, FreeType and every other library that `macdeployqt`
  copies get their licence texts (`licenses/third-party/<formula>/`) and
  their source. Each keg's source comes from its install record
  (`sbom.spdx.json`, `.brew/<formula>.rb`), not from the current Homebrew
  metadata, which can name a newer Qt than the one installed. For an official
  SDK selected through `QT_PREFIX`, notices identify only frameworks and
  plug-ins present in that SDK. They record its version and the matching
  official Qt source archive URL and SHA-256. Framework version checks apply
  to both SDK and Homebrew builds. The bundle has no identity signature and no notarization:
  that is a release step for the owner of a Developer ID.
  `check-package-macos.sh` copies the bundle to a temp folder and fails on
  any library path or rpath outside the bundle and the system, any
  `@rpath`, `@loader_path` or `@executable_path` reference that does not
  resolve to a file inside the bundle (`macho-deps.py check`), a dangling
  link, a missing licence text or source, a bundled library with no
  component in `components.json` (`macho-deps.py notices-check`), a Qt
  framework whose version is not the version of its named source, an
  FFmpeg that is not LGPL or
  carries `--enable-gpl`, an identity signature or a stapled ticket, and checks
  that the copy runs headless (`--audio-dry-run`, `--dump-plan`,
  `--probe-media`, `--screenshot` of the QML editor, `--stills` with
  `DYLD_PRINT_LIBRARIES`) with stills equal
  to the development build's. Do not open the bundle with `open` or Finder
  in an automated run: the editor would play sound.
- **Portable code on macOS.** `-DNT_PORTABLE=ON` builds without VideoToolbox
  and with the portable platform code (`src/platform/PlatformStubs.cpp`, the
  non-mach CPU counters). Its ctest runs; the hardware tests skip, as they
  do anywhere with `NT_NO_HW_DECODE=1`. `-DNT_CHECK_VULKAN_HEADERS=DIR`
  compiles the Linux hardware path against Qt's Vulkan API (objects only).
- **CI.** `.github/workflows/native-timeline.yml`
  builds and runs the headless ctest on macOS, Linux and Windows. The
  offscreen platform has no QRhi, so only the window-event tests set it
  (ctest `ENVIRONMENT`). The render tests (ctest label `render`) run on
  Metal on the Cocoa platform, on Vulkan on Mesa lavapipe through xcb under
  Xvfb (a `QVulkanInstance` attached by `hw::prepareWindow`), and on D3D11 on
  the WARP adapter through the Windows platform, and the step checks the
  backend and the adapter in their log. It packages the macOS app. It also
  holds a Windows `windeployqt` package, whose smoke runs use a copy with
  PATH cut to the system folders (`--screenshot`, `--stills`), and a Linux
  AppImage step, both unverified.
- **Budgets.** `bench/budgets-<platform>-m1b.json` and `-m1c.json` carry the
  macOS measurements and a `_machine` record to fill in on the reference
  Windows and Linux machines. Keys that start with `_` are not budgets.

## Plan check

```bash
npm run build:packages   # once, for the @nodetool-ai/timeline dist
node native/timeline/scripts/plan-conformance.mjs [--json]
```

```bash
node native/timeline/scripts/plan-conformance.mjs --examples   # the shipped example timelines
node native/timeline/scripts/make-scene-fixtures.mjs           # rewrites fixtures/scene-*.json
```

The script runs `--dump-plan` on every fixture at a 100 ms grid plus each clip
edge (±1 ms) and transition midpoint. It compares the result with the web
scene model from `@nodetool-ai/timeline/scene`, built the way the browser
compositors build a frame: `computeActiveLayersWithHorizon` with the sequence
canvas and camera, `resolveAnimatedLayerProps`, `transitionTransform` and
`buildTransformMatrix` with the group's matrix. It compares the active set, the
draw order, and per layer z, kind, opacity, blend mode, stack order,
precompose surface, the animated transform, the cut geometry and the matrix,
with a tolerance of 1e-6, and the precomposite surfaces and the dropped layers.
Each fixture must first pass the protocol's `timelineSequenceResponse` Zod
schema. It exits non-zero on a schema error or a mismatch, and when it compared
0 layers. It checks that every native layer has finite numbers and a 16-element
matrix before it compares, and counts a layer only when every value matches.
`--json` prints one object with the verdict and the result per fixture.
Without `--bin` it runs the most recently built `build*/nodetool-timeline`.
It refuses (exit 2) a binary older than any source of the plan (`src/preview`,
`src/model`, `src/server`, `src/main.cpp`, and `src` and `third_party/yoga` in
`native/timeline-player`), and names the newest such file.

The excluded clips and their reasons must equal `fixtures/plan/exclusions.json`
(rewrite it with `--update-exclusions` after a deliberate change). A flex
reason fails the run, since flex is ported. The script audits every excluded
clip: it compares the clip's own layers and surfaces and those of its
descendants (so a group is judged by what it places), and an excluded clip
whose evidence all matches fails the run as a stale exclusion. An excluded
clip with nothing drawn at the sampled times is listed as having no coverage.
A clip excluded only for a `line` stagger is compared as usual: the oracle
has no text measurer, so both sides count explicit line breaks, and the
result lists the measured wrapping as unverified. Each layer a flex group
resized also carries `flexShapeBox` or `flexTextMaxWidthFrac`, compared with
the web's resized shape or text style. The times
are a 100 ms grid plus ±1 ms around every clip edge, cut end, animation window
edge, keyframe and loop seam. `tests/tst_easing.cpp` compares every easing
with the web's values from `scripts/ease-vectors.mjs`, inside and outside
[0, 1].

Clips with a plan-level unsupported field (`planUnsupported` in the dump:
animation links, the `followPath` preset, `line` staggers, beats,
track automation, track bindings, own or inherited from a group) are left out
on both sides; the result says how many. The `scene-*` fixtures cover nested
groups, precomposites, a parent cycle, the scene camera, 2.5D transforms, a
matte, a caption, every easing and ported preset, repeaters, echoes, stepped
time, a source-time curve, staggers, every transition type, and flex groups
(`scene-flex.json`: wrap, justify and align values, percent and min/max sizes,
absolute children, nested and rotated containers, path leaves, animated text).

The flex layout (`../timeline-player/src/scene/FlexLayout`) runs the web's algorithm on Yoga
3.2.1, the C++ source of the `yoga-layout` npm package, built without fused
multiply-add so its float rounding matches the WebAssembly build. Text leaves
measure with the scene model's fallback rule (`text.length * fontSizePx *
0.6`), the rule the oracle uses; the browser measures with its fonts, so a
flex tree with text can sit differently in the web editor than in this
prototype.

The layout is cached (`flexLayoutFor` in SceneEval) by document revision,
canvas size and the animated text styles, as `layout.ts` caches it by the clips
array. `TimelineModel` gives every new snapshot a new `Timeline::revision`; a
revision of 0 (a document no model owns) is never cached.

## Golden import

```bash
native/timeline/scripts/make-fixtures.sh            # once, for fixtures/media/
node native/timeline/scripts/golden-import.mjs      # fixtures/media-tracks.json
```

`nodetool timeline render` reads clip media only from the local asset store.
The script imports each clip's `mediaPath` file into a scratch store under
`build/golden/store/` (its own SQLite file and asset folder, never the user's
NodeTool data), writes a copy of the fixture with the asset ids as
`currentAssetId`, and renders frames 0, 255 and 390 as PNG stills into
`build/golden/media-tracks/stills/`. It deletes only folders it created
(each holds a `.golden-import-owned` marker). It refuses an `--out` that
overlaps the NodeTool data, asset or database folder, the fixture folder, the
sources outside `build/`, or the repository. It exits 1 when the fixture fails the
Zod check, a media file is missing, a clip was skipped, or a still is missing.
`--frames` and `--out` change the selection and the output folder.

Group surfaces (DESIGN.md D35) against the export:

```bash
node native/timeline/scripts/check-group-surfaces.mjs [--decode auto] [--json]
```

For each fixture it runs `compare-golden.mjs` (PSNR at least 40 dB) and checks
how many surfaces the frame drew (the scrub runner's `frames` report). Then it
injects a surface allocation failure (`NT_TEST_FAIL_SURFACES=1`): the frame
must not be exact, must report the failure, and a still run must exit 1.

- `video-group-opacity.json`: two overlapping opaque children in a group at
  opacity 0.5. The overlap covers 0.5, not the 0.75 that drawing each child
  at half opacity gives.
- `video-group-stacking.json`: the group's surface stacks at the group's
  track, below an unrelated clip that sits between its children's tracks.
- `video-group-cut-push.json`, `video-group-cut-zoom.json`: the group's cut
  moves and scales the composed group.
- `video-group-nested.json`: a group at 0.7 holds a group at 0.6 with two
  children at 0.5, over colour bars (2 surfaces).
- `video-group-tie.json`, `video-group-tie-below.json`: a group and a clip at
  the same track and start; the stack order sets which one is on top.
- `video-group-empty.json`: a group with no active child draws no surface.

Their children use RGB H.264 (`rgb-solid-720p.mp4`), which VideoToolbox does
not decode, so `--decode hw` shows placeholders by design. Use `auto`.
`check-metal-validation.sh <fixture> <frames>` runs the Metal layer on any
fixture, and the scrub report's `surfaces` field gives the surfaces drawn per
frame and the render targets the pool created and holds.

## Server open

```bash
./build/nodetool-timeline --server http://127.0.0.1:7777 --timeline <id>
./build/nodetool-timeline --server http://127.0.0.1:7777 --timeline <id> --dump-plan --times 0,500
./build/nodetool-timeline --server http://127.0.0.1:7777 --list-timelines
./build/nodetool-timeline --local-datastore --data-dir /path/to/data   # local SQLite datastore, no Node.js server
node native/timeline/scripts/server-check.mjs       # M5a exit checks on scratch servers (defaults to build-m5/)
```

`TimelineHost` (`src/server/TimelineHost.h`) provides one interface for
persistence, row reads, media leases, and change notifications in two modes:

- **Remote mode:** shares one [`ServerSession`](../server-session/README.md)
  over [`nodetool_net`](../net/README.md) across
  [`nodetool_documents_server`](../documents/README.md),
  [`nodetool_rows_server`](../rows/README.md),
  [`nodetool_media_store`](../media-store/README.md), `SessionRpcClient`
  (`src/server/SessionRpc.h`), and `ResourceChangeClient`. Read and autosave
  paths use typed decoders from [`native/protocol`](../protocol/README.md).
- **Local datastore mode:** `--local-datastore` (or `--local-db`,
  `--data-dir`, or `NODETOOL_LOCAL_DATASTORE=1`, parsed by
  `src/app/startup/LocalDatastoreStartup.h`) opens
  [`nodetool_datastore`](../datastore/README.md),
  [`nodetool_documents_local`](../documents/README.md),
  [`nodetool_rows_local`](../rows/README.md), and local media directly with
  fail-fast single-app `writer.lock` exclusion and no bundled Node.js server.

`--server URL --timeline ID` takes the place of the fixture file in every
mode (`--stills`, `--dump-plan`, `--probe-media`, `--bench`). The client
(`src/server/`) reads with `timeline.get`, `timeline.list` and `assets.get`
over tRPC GET, `HEAD` for `package://` files, and `GET` with `Range` for
bytes. It sends no `Origin` header, so a loopback server runs it as user `1`.
`--token` (or `NODETOOL_API_TOKEN`) sends a bearer token instead.

Asset bytes go to a disk cache before decode: `--cache-dir`, else
`NODETOOL_TIMELINE_CACHE_DIR`, else the user cache folder. The path is
`<server>/<user>/<assetId>/<variant>/<version>.<ext>` (DESIGN.md D33). The
picture reads the proxy only when `proxy_status` is `ready`. Audio always
reads the original. A partial download resumes with `Range` after a
re-check of the version, and restarts from 0 on any mismatch. The raw
document of the last load stays in `<server>/<user>/timelines/<id>.json`.

The app owns one cache root for its lifetime. Downloads, document readers,
frame capture and queued exports use that root's in-memory lease registry.
The host installs it on each QML engine through
`TimelineAssetCacheContext::install` before loading editor components.
C++ consumers receive the cache in their constructors or function calls.
Acquiring and releasing a lease never writes a file beside the media. The
download folder lock still serializes fetches and eviction.

The loader report (`--loader-report FILE`, else `<id>.report.json` next to
the raw document) lists each field with a value the model does not apply, per
sequence, track and clip, with its effect (`plan`, `pixels`, `audio`, or
`unknown` for a field not in the schema). It also lists the missing assets and
the rejected media (D10a) per clip, and the time of each load step. A load
fails only when `timeline.get` or the parse fails.

A server timeline saves itself (M5b): after 5 s idle or 30 s of continued edits, while the
undo stack is not clean, the app sends `timeline.update` with
`baseUpdatedAt` from the load and the raw document (D4). On a conflict
(`apiCode` ALREADY_EXISTS) it keeps the local document, writes it to
`<server>/<user>/timelines/<id>.local.json`, fetches and merges the newer
server copy without ops, and retries on the debounce (D34), stopping only if
recovery fails, the revision does not advance, or five recoveries in one chain
do not settle the conflict (`autosave.conflict` for QML). The server refuses a document with
keys its schema does not declare (`apiCode` UNKNOWN_FIELDS, the paths in
`unknownFields`) and stores nothing. The app clears the pending save, keeps the
edits and the recovery copy, and does not send the same document again. It
never saves without a base. The CLI save runner:

```bash
./build/nodetool-timeline --server URL --timeline ID --save [--move-clip CLIP:MS] \
    [--set-clip-field CLIP:KEY=JSON] [--wait-before-save FILE] [--autosave]
```

prints one JSON line (ok, conflict, updatedAt, unknownFields, dirty before and
after, the document it holds) and exits 0, 3 on a conflict, or 1.

`server-check.mjs` defaults to `build-m5/nodetool-timeline` (pass `--bin` for
another build) and starts its own servers from this checkout on port 7799,
never 7777. Each server gets a fresh folder under `build-m5/` with its
own `HOME`, `XDG_*`, `DB_PATH`, `ASSET_FOLDER`, `STORAGE_PATH` and
`SECRETS_MASTER_KEY`. The script seeds the shipped example timelines, two media
fixtures, and one timeline with a ready, pending (held encode), failed and
absent proxy. A second server whose `ffmpeg` hides libx264 makes a VP9 proxy
(`scripts/fake-ffmpeg.sh`). The script writes only to these servers.

## Cloud timelines

```bash
./build/nodetool-timeline --cloud-server https://api.nodetool.ai --cloud-timeline <id> [--cloud-role editor]
```

The Open timeline list shows the Cloud and Shared with me groups of the
account signed in to the current server. A chosen timeline opens in a new
window with these options. The window reads the timeline and its media from
the cloud server with the account signed in at start
(`AccountController::readSession`). Each of those requests asks the account
for its credential (`SessionRpcClient::setAuthorizer` via
`ServerSource::setCloudToken`), so a sign-out in either
app leaves the next request without the token and stops a running one. It refuses an address that is not HTTPS
and a `--token`, so the local server's token never goes to the cloud.

A cloud timeline has no server save target. `CloudTimelineSaver`
(`src/account/`) hands each committed edit to `CloudDocument`, which writes it
to the local drafts of the window's local server (`NODETOOL_SERVER_URL`) and
then sends it with `timeline.update`. The draft carries the frame rate and
size beside the document, and the save sends them as the sequence's
columns. The document bar shows the cloud status in place of the save
status. A draft this account left on this computer is applied as one
`restoreDocument` edit after its media is resolved, and its frame rate and
size as one `setProjectSettings` edit. The window is read-only until then,
so no edit replaces the kept draft. A draft that can't be opened or applied
leaves the window read-only and the draft kept. When the local drafts can't
be read at all, the window opens read-only too.

Closing the window writes the last edit to the local drafts first. When that
fails, the window stays open and asks whether to try again, keep it open or
close without the last changes.

A viewer's window, and one whose access was removed, is read-only:
`TimelineModel::readOnly` refuses every edit and clears the undo history,
and the document bar says why.

The owner of a cloud timeline sees Share in the document bar. It opens the
share dialog of the account library (`ShareDialog.qml`) with the account the
window was opened with (`nativeCloudAccount`). The dialog lists the scripts
and storyboards the clips link to, because a link to the timeline does not
open them.

Take switching and the generated-matte resolver read their files from the
cloud server too. Both get their server from `mediaSource()`
(`src/server/ServerSource.h`), which names the cloud server and the account's
authorizer for a cloud timeline, and the local server for a server timeline.
Features that write to the server, such as generation, the Library and
frame export, use `serverSaveTarget()` and stay off for a cloud timeline.
File > Open Recent lists a cloud timeline with its HTTPS origin, id and the
role the Open list gave it, never a token. Opening it starts the window with
the same `--cloud-*` options, and its drafts on the bundled server when one
runs. The server checks the role again on every save.

## Project folders

Every project has a folder ([PRD](../../docs/project-folders/prd.md)). The
socket of an open server timeline (`src/server/sync/ResourceChangeClient`)
sends `set_open_project` after `set_mode` on every connection, and again when
the timeline moves to another project. Personal and a loose timeline send
`"default"`. The server then watches that folder and pushes two events:

- `workspacefile`: files in the folder changed. The Library lists its rows
  again, so an outside rename shows the new name and an outside delete shows
  the asset as offline. A push for another folder is ignored once the
  project's `folder.workspace_id` is known.
- `documentfile`: a timeline's file became invalid, went missing or is fine
  again. The file banner asks `projects.documents` again for the open
  timeline, and the timeline list refreshes while it is shown. The startup
  timeline list has no socket, so it hears of no push.

`ProjectFolderState` (`src/server/projectfolder/`) reads the folder from
`projects.list` and the timeline's file from `projects.documents`. The
timeline binds it to the shared `ProjectFolderNotice` and `DocumentFileBanner`
of [`native/project-folder`](../project-folder/README.md):

- The Library header shows the folder's path, with Show in file manager when
  the folder exists on this machine. A folder the server cannot reach shows
  Folder not found with Locate, which sends the picked folder to
  `projects.relocate` and shows the server's error when it refuses.
- Under the save banners, an `invalid` file shows the server's error, and a
  `missing` file offers Restore (`projects.restoreDocumentFile`).
- The selected Library asset shows Missing (`offline`) with Relink, which
  sends the picked file to `assets.relinkExternal`, or Linked (`linked`).

A local `Timelines/<name>.timeline.json` opens as a timeline document. The
loader reads the sequence settings and `document` of the envelope, and takes
the name from the file name. Saving keeps `format`, `version` and `id`,
writes the settings and `document` back, and writes no `name`. A file of
another version does not open.

## Fixtures

- `fixtures/synthetic-8.json`: eight video tracks with one 1920×1080 clip
  each, all active for the whole 20 s. The bench budget runs on it.
- `fixtures/three-tracks.json`: three tracks, six overlapping clips with
  position, scale, rotation and opacity, 1920×1080 at 30 fps, 20 s.
- `fixtures/overlaps.json`: same-track overlaps (auto dissolve, a 400 ms
  crossfade, a dip to colour, a hard cut, a triple overlap), a corner anchor,
  a hidden clip, a hidden track, and an audio track.
- `fixtures/media-tracks.json`: the M1a layout with local video files
  (tagged BT.601).
- `fixtures/video-4tracks.json`: four 1080p30 H.264 tracks over 15 s, with
  hard cuts on the top track (one into a seek).
- `fixtures/video-8tracks.json`: eight 1080p30 H.264 tracks over 15 s (M1c exit 1).
- `fixtures/video-4k-hevc.json`: two 4K30 HEVC tracks, 8-bit 4:2:0 BT.709
  (M1c exit 2).
- `fixtures/video-cuts.json`: one full-frame track of hard cuts between
  numbered files, for the barcode check.
- `fixtures/video-colorbars-*.json`: SMPTE HD bars in BT.709 and BT.601,
  limited and full range.
- `fixtures/video-rgb-gbrp.json`, `fixtures/video-rgb-png.json`: SMPTE HD
  bars as GBRP H.264 and RGB24 PNG.
- `fixtures/video-rejections.json`: one file for each D10a rejection
  (rotation, pixel aspect, alpha, HDR) and one usable file.
- `fixtures/audio-mix.json`: the mix rules (M3): fades on all four curves, a
  plus3dB cross-fade, an in-point, a 1.5x clip, track gain and pan, a muted
  track, a failed clip, a video clip's own audio, and a master fader.
- `fixtures/av-sync.json`, `fixtures/av-sync-fractional.json`: the
  flash-and-beep video at an in-point on the sample grid, and 0.05 frame off
  it.

`scripts/make-fixtures.sh` writes the media to `fixtures/media/` (not checked
in), also `annexb-360p30.h264` (raw H.264, no timestamps) and three RGB
files (`rgb-solid-720p.mp4`, `rgb-bars-gbrp.mp4`, `rgb-bars-png.mov`). It keeps files that exist; `--force` rebuilds them. The numbered files
carry the frame number as text and as a 16-bit barcode in the top 40 rows (bit
k is the 80 px cell at x = 80k). It also writes the seek-test files
`seek-360p30.mp4` and `vfr-360p.mp4` (frame n at n/30 s for n < 30, then at
(2n − 30)/30 s).

All fixtures parse with `timelineSequenceResponse` from
`packages/protocol/src/api-schemas/timeline.ts`.

## Modelled fields

The model in `../timeline-player/src/model/TimelineTypes.h` uses the schema's field names:

- Sequence: `id`, `name`, `fps`, `width`, `height`, `durationMs`, `tracks`,
  `clips`, `master.volumeDb`, and the scene camera `camera2d`.
- Track: `id`, `name`, `type`, `index`, `visible`, `locked`, `muted`, `solo`,
  `volumeDb`, `pan`.
- Clip: `id`, `trackId`, `name`, `startMs`, `durationMs`, `inPointMs`,
  `mediaType`, `width`, `height`, `hidden`, `muted`, `opacity`, `volumeDb`,
  `status`, `linkId`, `fadeInMs`, `fadeOutMs`, `fadeInShape`, `fadeOutShape`,
  `speedMultiplier`, `speedBaked`, `transform` (all eight fields) and
  `transitionIn` (every type, with easing, direction, color and softness).
- Scene fields, parsed once into `../timeline-player/src/scene/ClipScene.h`: `parentId`,
  `animations` (presets and custom curves, `../timeline-player/src/scene/Animation.h`),
  `repeater`, `temporalEcho`, `steppedTime`, `caption` words, `matte`,
  `generatedMatte`, `blendMode`, whether `effects` has an enabled entry, and
  whether a text, shape or 3D style is present.
- `mediaPath` on a clip is a prototype-only field, not in the schema. A real
  document references `currentAssetId`, and a server open sets `mediaPath` and
  `audioPath` from the asset cache.

Optional fields the native editor added to the schema, read from the raw document:

| Object | Field | Meaning |
|---|---|---|
| Sequence | `dropFrame` | Shows `HH;MM;SS;FF` at 29.97, 59.94 and 119.88. No UI sets it |
| Marker | `durationMs` | Absent or 0 is a point marker |
| Marker | `author` | Set to `Assistant` on a marker the Assistant adds |
| Clip | `audioRole` | `dialogue`, `music`, `sfx` or `ambience` |
| Clip | `labelColor` | The label tint on the clip body |
| Clip | `bypassedFixedEffects` | What a switched-off Motion, Opacity or Volume set aside. The clip's own fields stay at identity, so renderers need no change |
| Caption word | `cue` | `start` or `continue` pins a cue boundary against the 700 ms and 10-word rules |

`../timeline-player/src/preview/SceneEval` resolves a frame from these fields the way
`sceneModel.ts` does (see the table in DESIGN.md § Scene evaluation). Each
sequence, track, and clip also keeps its raw `QJsonObject`, so a later save
can write back the fields the model does not own.

## Layout

Editor-specific modules live in `native/timeline/`; the shared preview, decode,
compositor, shaders, and Yoga layout engine live in
[`native/timeline-player`](../timeline-player/README.md), and `AudioClockFeed`
lives in [`native/audio-io`](../audio-io/README.md).

| Path | Contents |
|---|---|
| `src/model/` | `TimelineModel`, `TrackListModel`, `TrackWindowModel` (visible rows), `LaneClipModel` (visible clips), document diff/index, and QML snapshot cache |
| `src/ui/` | Tracks UI: `TimelineWheel` and `TimelineFormat` (pure math and labels), `TimelineViewState`, `TimelineGestureArea`, `RulerCanvas`, `UiBench` |
| `src/audio/` | `AppAudio`, the audio CLI modes, mixer automation, VST/JUCE integration, and `loudness/` readout. The engine, mixer, loudness processing and miniaudio live in the [shared player](../timeline-player/README.md#audio) |
| `src/platform/` | `ProcessActivity` (no App Nap during measured runs), `SchedulingDiagnostics`, and `PlatformStubs.cpp` (Linux and Windows no-op hooks) |
| `src/server/` | `TimelineHost` (local datastore and remote `ServerSession` modes), `SessionRpc.h`, `ServerSource`, `AutosaveController`, `BundledServer`, `projectfolder/`, `sync/`, and the FFmpeg probe passed to the [shared server loader](../timeline-player/README.md#server-loader) |
| `src/app/` | Application startup (`startup/LocalDatastoreStartup`), `Menus/StandardMenus.cpp`, `Preferences/` |
| `qml/` | `TimelineEditor`, `preview/PreviewArea`, `Tracks/*`, `dock/`, `menus/`, named after the React components in `web/src/components/timeline/` |
| `src/edit/keys/`, `src/edit/KeymapOverlay.h` | Key action handlers and the native preset changes |
| `src/edit/sourceEdit/`, `src/edit/trim/`, `src/edit/framehold/`, `src/edit/audioroles/` | Source monitor and placement, trim mode, frame holds, audio roles |
| `src/assets/libraryscrub/` | Library hover scrub |
| `src/color/`, `src/colorpanel/` | Scope maths and Match, and their controllers |
| `src/markers/`, `src/takes/`, `src/transcript/`, `src/reference/`, `src/remix/`, `src/scenedetect/` | Markers, take switching, the Text panel, the Reference panel, Remix, Scene Edit Detection |
| `src/interchange/` | Premiere XML export and import transfers |
| `src/export/` | Export engine, queue, frame export and `FrameCapture` |
| `src/aiassist/AssistantCommands.cpp`, `AssistantCommandTable.cpp` | The Assistant's command tools and allow and deny tables |
| `src/aiassist/AssistantReview.cpp`, `qml/aiassist/AssistantReviewPanel.qml` | The review queue of staged Assistant edits and its panel |
| `src/bench/BenchReport` | Bench measurements, the budget parser, and the verdict. Pure |
| `licenses/FilmCraft-MIT.txt` | FilmCraft (MIT), the source of the ported algorithms. The macOS package copies it by name |
| `budgets/m1a.json`, `budgets/m1b.json`, `budgets/m1c.json` | The M1a, M1b and M1c exit budgets |
| `tests/` | Qt Test suites (`tst_tracksui`, `tst_autosave`, `tst_audioclock`, `tst_timeline_perf`, etc.) and perf budget checkers (`tests/measure/`) |
| `../timeline-player/src/model/`, `../timeline-player/src/scene/` | Plain document types (`TimelineTypes.h`), JSON parsing, `ClipScene.h`, `Animation.h`, `FlexLayout`, `TextBlock`, `TextAnimation`, `SvgPath` |
| `../timeline-player/src/preview/` | `SceneEval`, `PreviewCompositor`, `LayerSource.h`, `FfmpegSource`, `FrameRing`, `FrameCache`, `YuvFormat`, `RetireQueue.h`, `SourcePool`, and `hw/` (`HwInterop`, `HwWindow`, `VideoToolboxInterop`, `D3D11Interop`, `VulkanInterop`) |
| `../timeline-player/src/playback/PlaybackClock` | Play, pause, seek, rate (clock driven by the audio device when running, else monotonic) |
| `../timeline-player/src/platform/CpuUsage` | Process and thread CPU time |
| `../timeline-player/shaders/` | Compositor, effect, and 3D shaders |
| `../timeline-player/third_party/yoga/` | Yoga 3.2.1, the flex layout engine (MIT, `LICENSE`), unchanged |
| `../audio-io/src/playback/AudioClockFeed` | Seqlocked state between the clock and the device callback, and `CallbackClockDriver` |
