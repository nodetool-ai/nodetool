# Sidecar gap analysis: the media encoder and other server-only features

Branch `feat/host-native`, read on 2026-12-07. Read-only analysis. No build or run.
Paths are relative to `/Users/mg/workspace/nodetool-host`.

## Answer

"The media encoder" is the server's in-process codec layer, `@nodetool-ai/runtime/media`.
It runs on node-av, a native libav addon, and on `@mediabunny/server`, which also runs node-av.
The full server uses it for several features. The native timeline already does most of them in C++.

The sidecar loses two features that matter:

1. **The source window of a video edit or extension.** The full server cuts the clip's
   in-to-out range from the source and re-encodes it to H.264/AAC MP4. The sidecar
   refuses any window that is not the whole source. A trimmed clip cannot get a video
   edit or an extension in local mode. The refusal is visible and costs no money.
2. **The decode of music-mode takes.** Music-mode generation decodes each provider
   output to 48 kHz stereo float PCM through node-av. In the sidecar, node-av is a stub
   that throws. The throw comes after the provider call, so the user pays and gets no take.

The encoder is important for item 1. It is not important as a whole: export, posters,
waveforms, durations and preview decode are already native. The fix for item 1 belongs in
the native app, which already links an LGPL FFmpeg with an H.264 encoder. It does not
belong in the sidecar or the daemon. Item 2 is the more urgent bug, and TypeScript can fix it.

## 1. What "media encoder" refers to

No class has that name. The lead in the sidecar composition names the "native media module":

- `packages/sidecar/src/composition.ts:143-144`: `// No native media module: a video edit sends the whole source or nothing.` and `trimVideoWindow: wholeSourceWindow`.
- `packages/sidecar/src/video-window.ts:1-6`: "The full server cuts the window with a re-encode through the native media module, which the sidecar does not ship (sidecar.md rule R4)."

The module is `packages/runtime/src/media/`. Its header says "Node only: every function here loads a native addon" (`packages/runtime/src/media/index.ts:1-11`). It loads on demand through `loadMediaModule` (`packages/runtime/src/media-loader.ts:13-28`). node-av is the optional `media-codecs` runtime package.

### 1.1 What the server's encoder does, and who calls it

| Function | Server location | Implementation | Caller | Native local mode today |
|---|---|---|---|---|
| Source window of a video edit or extension | `packages/runtime/src/trim-video-window.ts:10-34`, default of `DirectGenerationHost.trimVideoWindow` (`packages/generation-services/src/handlers/direct-generation.ts:157-161`, used at `:1254-1269`) | `trimVideo` on Mediabunny `Conversion` with `forceTranscode: true` for H.264 and AAC, encoded by `@mediabunny/server` on node-av (`packages/runtime/src/media/convert.ts:63-97`) | `generate_media` with `mode: video_edit` or `video_extend` from `GenerationController::submitMediaEdit` and `submitExtension`; agent capability `timeline-media-edit.ts:86` | Refused unless the window is the whole source (F1) |
| Music take decode | `decodeMusicPcm`, `packages/generation-services/src/handlers/music.ts:104-135`, called at `:473` and `:567` | `probeMedia` (Mediabunny, pure JS) then `decodeAudioToPcm` (node-av filter graph, `packages/runtime/src/media/audio.ts:83-110`) | `generate_media` with `mode: music` and a `music` object, from `MusicJobs.cpp:783-788` and `:932-937` | Throws after the provider call, unless the output is already 48 kHz stereo float WAV (F2) |
| Video preview proxy | `packages/websocket/src/lib/video-proxy.ts:1-37`, `transcodeVideo` at `:333-339` | node-av all-intra H.264, or VP9 with an LGPL libav | `assets.ensureProxy` from `native/timeline/src/assets/AssetImport.cpp:26-28` and the web | Not made. The native player reads a proxy only when one exists (`native/app-host/src/app_host.cpp:996-1005`) (F6) |
| Thumbnails and posters | `packages/asset-services/src/thumbnail.ts:123`, `:216` | sharp plus node-av frame reader | Asset responses (`thumb_url`) | Native: `LocalAssetPreviews` makes picture, video and audio posters in C++ (`native/timeline/src/assets/librarypreview/LocalAssetPreviews.h:3-22`) |
| Audio peaks | `packages/websocket/src/lib/audio-peaks.ts:56`, `:153` | node-av | Web timeline waveforms | Native: the timeline player draws its own waveforms |
| Asset duration probe | `packages/asset-services/src/asset-duration.ts:15` | Mediabunny | Asset rows | Native: `withProbedTargetDuration` probes with FFmpeg (`native/timeline/src/server/GenerationTarget.cpp:160-164`) |
| Timeline render and export | `render_timeline` capability, video-nodes renderer | WebGPU plus node-av | Web, agents | Native: `ExportEngine` with a range (`native/timeline/src/export/ExportEngine.h:18-40`) and an H.264 encoder (`ExportCapabilities.cpp:7-21`) |
| Agent media edits | `packages/agents/src/media-edit.ts:372-383`, `:775` | node-av | `media_edit` capability | Server only. Not a tier 1 path |
| Transcription input size | `packages/runtime/src/speech-audio.ts` (new, untracked, moved during this read) | Mediabunny for PCM rewrite and track copy, node-av for Opus | Not wired into `runDirectTranscription` yet | In progress (F5) |

### 1.2 Native media that already exists

The native timeline links its own FFmpeg. `native/timeline/scripts/build-ffmpeg-lgpl.sh:1-6` builds it as LGPL shared libraries with LAME, OpenH264, Opus and libvpx (`:22-26`), and VideoToolbox on macOS. `h264Encoder()` picks `h264_videotoolbox`, then `libx264`, then any software H.264 encoder (`native/timeline/src/export/ExportCapabilities.cpp:7-21`). The preview decodes originals with hardware decode and a stall watchdog (`native/timeline/README.md:1227-1240`). The graph runner also has a native media host with encoder sessions (`native/graph-runner/src/host/media.cpp`, 1 693 lines).

## 2. F1: the video edit window in local mode

### 2.1 What the app sends

`mediaEditRequest` and `extensionRequest` always send `source_context` with `source_start_ms` = the clip's in point and `source_end_ms` = its out point (`native/timeline/src/ai/ClipRequests.cpp:27-60`, `:64-75`, `:86-108`). The app makes no local check of the window before it saves the pending job and sends `generate_media` (`native/timeline/src/ai/GenerationController.cpp:861-886`).

### 2.2 What the sidecar does

The shared handler reads the whole source asset into memory, then calls the host's trim (`direct-generation.ts:1254-1269`). The sidecar's trim is `wholeSourceWindow` (`video-window.ts:20-26`):

- It probes the duration with Mediabunny, which is pure JavaScript (`packages/runtime/src/media/probe.ts:6-12`).
- When the window starts within 50 ms of 0 and ends within 50 ms of the duration, it returns the input bytes unchanged.
- Otherwise it throws "Editing part of a clip needs a NodeTool server. Edit the whole clip, or connect a server." (`video-window.ts:12-13`).

The trim runs before `generate(...)` (`direct-generation.ts:1287`, `:1345`), so a refusal starts no provider call and costs nothing.

### 2.3 Result

| Case | Full server | Sidecar |
|---|---|---|
| Trimmed clip (in > 0 or out < duration) | Re-encodes the window to H.264/AAC MP4 and sends it | Refused with a visible error |
| Clip that shows the whole source | Re-encodes the whole source to H.264/AAC MP4 with `faststart` | Sends the original file unchanged: any codec, container and size |

The refusal is visible, not silent. No over-upload of a whole video in place of a window happens, because the sidecar refuses a partial window.

Two silent effects remain:

1. **No format normalization on the whole-source path.** The server always transcodes (`convert.ts:83-90`). The sidecar sends a ProRes, HEVC or 4K original as it is. A provider can refuse the codec or the size. Unverified: I did not check the input limits of each video-to-video model.
2. **A memory spike before the refusal.** The handler reads the whole source into a `Uint8Array` before the trim (`direct-generation.ts:1258`). A multi-gigabyte source is read only to be refused. The full server does the same read.

The plan does not record this gap. `docs/plans/native-apps/sidecar.md:33` lists "Generate toolbar, clip operations" as served by tier 1. The timeline's MCP tool already documents the limit for every target: "The clip must show its whole source at normal speed." (`native/timeline/src/mcp/TimelineMcpGenerate.cpp:1228-1232`).

### 2.4 Placement options

| | Option | Verdict |
|---|---|---|
| O1 | The native app renders the window. It cuts `[in, out)` to H.264/AAC MP4 with its FFmpeg, stages the file through the daemon (`assets.stage` and `assets.import`, as `native/timeline/src/mcp/TimelineMcpStore.cpp:1796-1831` already does), and sends the asset as `source_context.window_asset_id`. The shared handler uses that asset when present and checks its duration with the pure-JS probe. Else it calls `trimVideoWindow` as today. | Recommended. Section 1 of the learnings gives "editing, playback and rendering" to the native apps (`architecture-learnings.md:15`). One handler serves both hosts (P4). The sidecar stays free of addons (P5, R4). The daemon only stores bytes (P1). A remote native client can send the same field and save the server a re-encode. |
| O2 | Ship node-av in the sidecar | Rejected. It breaks R4. Native addons are most of the full backend's size (`sidecar.md:279`, learning L6). |
| O3 | Cut without a re-encode in pure JavaScript | Rejected. Node has no WebCodecs, so Mediabunny cannot decode H.264 there. A copy cut snaps to the previous keyframe and changes the window contract. Unverified: whether Mediabunny permits a trimmed copy at all. |
| O4 | Trim in the daemon | Rejected. It breaks P1, and the daemon links no FFmpeg (it takes `gr_sqlite` and libvips only, `native/AGENTS.md`). |
| O5 | A WASM H.264 codec | Rejected. None is in the tree. `ffmpeg.wasm` is large, slow, and needs a licence review. |

Effort of O1: M. It needs a native cut function (or `ExportEngine` with a one-clip snapshot and the range of `ExportEngine.h:28-29`), a daemon import, one protocol field, one handler branch, and tests on both stores. Decide whether the window asset stays as provenance or is deleted after the provider request is bound.

## 3. F2: music-mode decode in the sidecar

The sidecar bundle replaces node-av and `@mediabunny/server` with a module that throws at each use (`packages/sidecar/scripts/guard.mjs:24-36`, `packages/sidecar/scripts/bundle.mjs:21-35`). `loadMediaModule` therefore does not fail at load. The first node-av call fails with "not available in the sidecar: node-av".

`runMusicGeneration` calls `decodeMusicPcm(output.data)` on each provider output after the provider call (`music.ts:567`). `decodeMusicPcm` reads a 48 kHz stereo 32-bit float WAV directly (`music.ts:111-113`). Any other output goes to `decodeAudioToPcm`, which uses node-av (`music.ts:115-131`).

- The local ACE-Step provider asks for `wav32` (`packages/runtime/src/providers/acestep-provider.ts:349-353`), so it can pass.
- The cloud music providers return their own encoding. fal returns the endpoint's file (`fal-provider.ts:1450-1452`). ElevenLabs composes in its `audioFormat` (`elevenlabs-provider.ts:254`).
- The Music panel's text2music, repaint and lego jobs all send `mode: music` with a `music` object (`MusicJobs.cpp:783-788`). Repaint and lego are refused earlier, because their bounce upload needs a server (`MusicJobs.cpp:949-957`). Text2music reaches the sidecar.
- The generic text-to-music clip sends `mode: music` with no `music` object. It takes the plain path that stores the bytes as they are (`direct-generation.ts:1383-1414`), so it works.

Result: a Music-panel text2music job with a cloud model is billed, then fails. No sidecar test covers music (`packages/sidecar/tests/` has no music case). Unverified by a run. Unverified: whether recovery later keeps the raw output as an asset.

Placement: shared TypeScript in `generation-services`, with no addon.

1. Refuse before the provider call when the host has no codec layer and the output can need a decode. S.
2. Decode PCM WAV of any rate and depth in pure JavaScript with Mediabunny. `speech-audio.ts:9-14` states that Mediabunny resamples PCM in pure JavaScript. S.
3. Ask each provider for WAV or PCM where its API has the option. S to M. Unverified per provider.
4. Add a WASM decoder for MP3 and AAC for the rest. M. Needs a licence check. The tree has WASM encoders only (`node_modules/@mediabunny/{aac,mp3,flac}-encoder`).

## 4. Is `runtime/media` pure JavaScript?

Partly.

| Part | Runs in the sidecar | Evidence |
|---|---|---|
| Probes (`probeMedia`, `probeDurationSec`, `probeVideoStream`, `packetTimes`) | Yes. Mediabunny only. | `probe.ts:6-12`. `video-window.ts:7` uses it. |
| `trimVideo`, `convertAudioToWav` | No. Mediabunny encodes through `@mediabunny/server`, which runs node-av. | `convert.ts:1-4`, `:18`, `:30-34` |
| Filter graphs, PCM decode, RGBA frames, mux, concat, frames, transcode, audio encoder, codec checks | No. They import node-av directly. | Imports of `audio-encoder.ts`, `av.ts`, `codecs.ts`, `concat.ts`, `decode.ts`, `filter-graph.ts`, `frames.ts`, `mux.ts`, `rgba.ts` |
| Speech compaction: PCM rewrite and audio track copy | Yes, per its header. Opus re-encode: no. | `packages/runtime/src/speech-audio.ts:9-14` |

Mediabunny in Node handles containers and PCM. It cannot decode or encode compressed video or audio without WebCodecs or node-av. A re-encoded trim therefore cannot run in the sidecar.

## 5. Inventory of server-only features that native apps call

Sources: grep of `native/` for tRPC procedure names, `/ws` commands, "needs a NodeTool server", `UNSUPPORTED` and local branches. The sidecar serves the tier 1 commands of `packages/sidecar/src/commands.ts:28-35` and the model and provider routes of `packages/sidecar/src/routes/models.ts:113-276`. Any other command answers "This needs a NodeTool server." (`commands.ts:24-25`, `:93-104`). `TargetClient` serves `assets.get`, `scripts.get`, `storyboards.get`, `scripts.update` and `storyboards.update` locally and refuses the rest with `UNSUPPORTED` (`GenerationTarget.cpp:30-32`, `:85-96`).

| Code | Feature | Server location | Sidecar or daemon status | Impact | Placement | Effort |
|---|---|---|---|---|---|---|
| F1 | Video edit and extension source window | `trim-video-window.ts:10-34`, `direct-generation.ts:1254-1269` | Sidecar refuses a partial window (`video-window.ts:20-26`) | Visible. No edit or extension of a trimmed clip. Whole-source path skips the H.264/AAC normalization, which is silent. | Native render plus a shared handler branch (O1) | M |
| F2 | Music-mode take decode | `music.ts:104-135` | Sidecar throws at the node-av stub after the provider call | Silent until it fails. A billed call with no take. | Shared TypeScript: guard, pure-JS PCM, WAV requests, WASM decoder | S guard, M full |
| F3 | Library writes and uploads: import, update, folders, delete, tags, relink, music bounce, shot frames | REST upload and `assets.*` tRPC | Daemon serves `assets.stage`, `assets.import`, `assets.updateMetadata` (`native/daemon/server/gap_store.cpp:797-798`). The native Library calls only a server: "Import requires a connected server." (`AssetBrowser.cpp:743`, also `:976`, `:998`, `:1019`, `:1040`, `:307`). Music bounce (`MusicJobs.cpp:954-957`) and shot derive (`ShotWorkflow.cpp:428`) refuse too. | Visible. No Library import or edit in a local project. Blocks music repaint and lego, and shot derive. | Native to daemon. The import code exists in `TimelineMcpStore.cpp:1796-1831`. | S to M |
| F4 | Timeline generation guard: stale source check and storyboard production policy | `assertTimelineGenerationAllowed`, `packages/websocket/src/session/inference.ts:359-394`, set on the host at `:162` | The sidecar host does not set it (`composition.ts:128-146`) | Silent. A local edit runs where the server refuses: a protected storyboard shot, or a source that changed. | Shared handler on the store port. The daemon serves the documents. | M |
| F5 | Transcription input size | `runDirectTranscription` sends the whole asset (`direct-generation.ts:1743-1754`) | Same in both hosts. `TranscriptRequest.cpp:75` sends the clip's asset, which can be a video. Compaction is in progress and partial in the sidecar. | Visible. A provider with a 25 MB cap refuses long media in both modes. | Shared TypeScript (`speech-audio.ts`). For long compressed audio in the sidecar: the native app extracts speech audio with its Opus encoder, or a WASM decoder. | S wire, M rest |
| F6 | Video preview proxies | `video-proxy.ts`, `assets.ensureProxy` | Not served. "Local proxy encoding is not planned." (`docs/plans/native-apps/host-interface-native.md:1092`) | Possible slow scrubs on long-GOP 4K sources. Unmeasured for daily use. | Native background job, app-owned cache | M |
| F7 | Timeline assistant (`chat_message`) | `chat-turn.ts` | Not served. "Open a server timeline to use the assistant." (`AssistantSession.cpp:155-158`) | Visible | Sidecar tier 2 (T8, T9) | M, planned |
| F8 | Asset search (`assets.search`) | `trpc/routers/assets.ts` | Daemon gap C11. Callers: `EntityReferenceController.cpp:66-71`, `ProductionReview.cpp:102`, `ShotWorkflow.cpp:171`, `MusicCleanup.cpp:146` | Visible. No entity chooser or production review. | Daemon (name and tag search first, `sidecar.md:291`) | L, planned |
| F9 | Workflow clips (`run_job`, `jobs.get`, `jobs.cancel`, `workflows.get`) | Workflow runner | Refused: "Workflow clips need a NodeTool server." (`GenerationController.cpp:230`, `:560`) | Visible | Graph runner, not the sidecar | L |
| F10 | Storyboard renders and director ops on the timeline's MCP; LoRA and palette refs | Storyboard capabilities | Refused (`TimelineMcpStore.cpp:63-68`, `:2080-2082`, `:833-841`) | Visible to agents | Sidecar after tier 2 capabilities (T10) | L |
| F11 | Image helpers on sharp, and frame sampling for vision models | `openai-provider.ts:64-67`, `:2148-2160`, `:2611-2617`; `image-ref.ts:68-98`; `video-frame-fallback.ts:1-15` | OpenAI inpaint masks and Sora resizes throw before the call. AtlasCloud downscale is skipped, silently. Video parts to a text model fail. | Mostly visible, low reach in the timeline | Shared TypeScript on WASM image code, if a native caller needs it | S to M |
| F12 | Spend and quota gates, project ownership, webhooks | `inference.ts:151-163` | Not set in the sidecar. Recovery uses lease and poll by design (`composition.ts:4-7`, `sidecar.md:131`). | One local user. Low. Unverified: whether the managed provider enforces its balance in the cloud. | None for now | S |
| F13 | ACE-Step setup, Premiere transfer, activity panel, cloud transfer | Server commands and routers | Refused (`sidecar.md:42`, `PremiereTransfer.cpp:110`, `ActivityController.cpp:38`) | Visible | Decided (Q3) or out of scope | n/a |

Covered by native C++, so no gap: export and render, posters and thumbnails, waveforms, duration probes, preview decode.

## 6. Ranking

1. **F1, the video edit window.** Widest reach among the encoder gaps. Video edit and extension are the timeline's main AI clip operations, and editors trim most clips. The plan lists these operations as served (`sidecar.md:33`), so the S10 test of "each tier 1 operation" can pass on an untrimmed clip and miss the gap.
2. **F2, the music decode.** Most harmful. It bills the user and then fails. The guard is small, so do it first.
3. **F3, Library writes.** Not an encoder gap, but it may block local mode more than F1. The daemon already has the methods, and the native code exists in the MCP store. Unverified: whether another local import path exists in the UI. If none exists, F3 is first.
4. **F4, the generation guard.** A rule that lives only in the server host (P3, P4 drift). Silent.
5. **F5, transcription size.** It fails in both modes today, and work is in progress.
6. **F7, F8.** Planned (T8, T9, C11).
7. **F6, F9 to F13.** Low, or decided.

The user's view: the encoder matters for F1, and F2 shows a second encoder gap that nobody listed. Most other server encoder work is not needed by the native app, because it does it in C++.

## 7. Recommendations

| | Action | Size |
|---|---|---|
| A1 | Guard F2 now. Refuse a music-mode job in the sidecar before the provider call unless its output can be decoded without node-av. Then add the pure-JS PCM path and ask providers for WAV. | S, then M |
| A2 | Fix F1 with O1. The app cuts and normalizes the window with its FFmpeg, stages it through the daemon, and sends `window_asset_id`. The shared handler uses it on both hosts. Update `sidecar.md` section 2 and the MCP `edit_video` text. | M |
| A3 | Make codec use explicit. Give `DirectGenerationHost` a codec flag that the sidecar sets to false, so each node-av path refuses before it spends. Add a smoke test that runs each tier 1 mode through the built `dist/sidecar.mjs` with a fake provider and fails on any "not available in the sidecar" stub. The throwing stubs hide these paths until run time. | S |
| A4 | Wire the native Library, the music bounce and the shot frames to `assets.stage` and `assets.import` (F3). | S to M |
| A5 | Move `assertTimelineGenerationAllowed` into `generation-services` on the store port (F4). | M |

Do not put node-av in the sidecar, and do not add a trim method to the daemon.

## 8. Not verified

- No run of the sidecar, the bundle or a provider. F1 and F2 behavior comes from code reading.
- F2: whether a fal music attempt is durable, and whether recovery keeps the raw output.
- F1: the codec and size limits of each video-to-video model for an unnormalized original.
- F3: whether a local project has another UI path that imports media.
- O3: whether Mediabunny can make a trimmed copy without a decode.
- `packages/runtime/src/speech-audio.ts` moved from `src/media/` to `src/` during this read. Another agent is working on it, and no handler calls it yet.
