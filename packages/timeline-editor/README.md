# Timeline editor

Mount `TimelineEditor` in a container with a height. The default layout shows
the preview, playhead and tracks. A host supplies the timeline document,
media and notifications. Use the same host object for the lifetime of a view.

```tsx
import { TimelineEditor } from "@nodetool-ai/timeline-editor";

<TimelineEditor host={host} documentId={sequenceId} language="de" />
```

The editor reads the sequence from `host.documents` and starts a live
session. To use a host query, pass its result as `sequence` and pass `null`
while it loads. Set `host.readOnly` for a live viewer. Set `active={false}` for
hidden tabs. Each view has its own document store, selection and playback
position.

Pass `sequence={null}` to close the current draft and clear its history
while a replacement loads. Omitting `sequence` starts a host read. A
background refetch for the same ID leaves local edits in place. To switch
documents, change `documentId` along with the supplied sequence.

Use `TimelineViewer` from `@nodetool-ai/timeline-editor/viewer` to show a
read-only snapshot. It loads the document once and follows a supplied
`sequence` when it changes. Pass a read-only instance if you supply one.
For live updates or translation, use `TimelineEditor` with a read-only host.

## Customize a view

Pass `services` for host operations such as loading fonts, saving drafts or
opening a bug report. Keep this object stable across renders. If the host
needs the stores before mounting, call `createTimelineInstance(services)`
once per view and pass that `instance` to the editor. Its services take
precedence over the `services` prop. On mount the editor reads the supplied
sequence or host snapshot and releases any previous live session on the
instance. Mount a separate instance for each simultaneous view.

Each instance has a private clip clipboard. To copy clips between views,
create one clipboard with `createClipClipboard()` from `/services` and pass
it as `services.clipClipboard` to those views. Share it only where both
views can resolve the same media.

Use `slots` for app controls such as a script lane or a clip menu.
`slots.layout` replaces the default layout. It receives the instance, sequence
and load error. Render a component there to use timeline hooks under the
editor's providers.

The standalone package runs without React Query. The web adapter supplies
the 3D asset inspector and loads the desktop plug-in controls on demand.
Hosts that support VST instruments provide both the `vst` bridge and a
`VstDevice` component. The component receives the bridge and track ID.

## Export

Import `useTimelineExport` from
`@nodetool-ai/timeline-editor/hooks/useTimelineExport` inside a layout
component. Call `exportVideo(name, options)` to download or
`saveAsAsset(folderId, name, options)` to save a new asset. The default format
is MP4. Other formats are `webm`, `png_sequence`, `wav` and `mp3`. Use the
hook's `progress`, `isExporting`, `error` and `cancel` for the export controls.

Saving uses `host.media.upload` unless the host supplies
`services.saveExport(file, parentId, sequenceId, context)`. The hook captures
the source sequence and project when the user starts the export. It uses
the sequence's project if the host omits one. Pass `context.projectId` to
the destination and `context.signal` to the uploader. Cancelling or closing
the view aborts the signal. A service that has already stored the file must
finish any required metadata updates. A read-only view can download a file
but cannot create an asset.

## Entry points

Use these subpaths of `@nodetool-ai/timeline-editor` for narrower imports.

| Subpath | Purpose |
| --- | --- |
| `/viewer` | `TimelineViewer` uses English labels and omits the editing core, draft writers and optional FableSynth instruments. |
| `/instruments` | Pass `fablesynthDevices` as `services.liveDevices` for a viewer that plays FableSynth tracks. The full editor supplies these factories by default. |
| `/instance`, `/store` | Create an instance and read its document, UI and playback stores. |
| `/live`, `/readTimeline` | Open a live session or read a sequence snapshot. |
| `/hooks/useLoadTimelineIntoStore` | Load a host-provided sequence into a view. |
| `/bindings`, `/services` | Define slots and host operations. |
| `/operations` | Apply an edit through `useTimelineOp`. |
| `/probeMediaDuration` | Read media duration with `probeMediaDurationMs`. |
| `/hooks/useTimelineExport` | Render and download or save from a mounted view. |
| `/components/render/TimelineRenderer` | Render video or PNG frames with `renderTimeline`. |
| `/components/render/encodeAudio` | Mix to an `AudioBuffer` with `renderTimelineAudio`, export a file with `renderTimelineAudioFile` or encode a buffer with `encodeAudioBuffer`. |
| `/harmony.css` | Load styles for the harmony controls. |

## Browser dependencies

Use the peers in [the manifest](package.json) and a bundler that handles
workers, audio worklets, fonts and WebAssembly. Share React and the other
peers with the surrounding app. The initial entry includes the timeline
store, instrument presets and English strings. The editor loads other
locales and the default layout on demand. Live editing loads the timeline
WebAssembly core. A DR-1 instrument loads its sample bank when opened or
rendered. A 3D layer loads the model renderer when needed.

The export code loads Mediabunny for encoding, the MP3 encoder for MP3
output and fflate for zipped PNG frames. Serve the emitted chunks and
assets alongside the entry module, including when hosting under a subpath.

The [browser fixture](../../scripts/fixtures/timeline-editor.tsx) opens a
memory-backed sequence, trims a clip, undoes and redoes the edit, reopens
the saved timeline and checks PNG, WAV and MP3 output. Run
`npm run test:editor:packed -- timeline-editor` from the repository root.
