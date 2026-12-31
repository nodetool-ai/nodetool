# @nodetool-ai/timeline

Timeline editing, animation and rendering for [NodeTool](https://nodetool.ai).
This package re-exports the document types, defaults and CPU helpers from
[`@nodetool-ai/timeline-core`](../timeline-core/README.md). Use the core
directly for storyboard assembly, subtitles or audio peak sampling.
Both packages take blend mode names from `@nodetool-ai/protocol/blend-modes`,
which also supplies the GPU compositor.

## Install

```bash
npm install @nodetool-ai/timeline
```

## Exported symbols

| Symbol | Kind | Description |
| --- | --- | --- |
| `TimelineSequence` | interface | Top-level sequence (tracks, clips, markers, transcript) |
| `TimelineTrack` | interface | A track within a sequence |
| `TimelineClip` | interface | A clip placed on a track |
| `TimelineMarker` | interface | A timeline marker |
| `ClipStatus` | type | `draft`, `queued`, `generating`, `generated`, `stale`, … |
| `BlendMode` | type | Shared blend mode name from the protocol |
| `makeSequence` / `makeTrack` / `makeClip` / `makeMarker` | function | Factories for default sequence, track, clip, and marker |
| `makeClipVersion` / `makeTrackEffect` | function | Factories for a clip version and a track effect |
| `makeClipAudioEffect` / `clipAudioTailSec` | function | Factory for a clip's real-time audio effect, and how long a clip's effects ring after its sound stops |
| `createTimeOrderedUuid` | function | Time-ordered UUID for stable ids |
| `splitClip` | function | Split a clip at a time into two clips |
| `trimClip` | function | Trim a clip's in/out points |
| `snap` | function | Snap a time value to nearby points |
| `ClipFadeShape` | type | `linear`, `sCurve`, `plus3dB`, `minus3dB` |
| `fadeShapeGain` / `sampleFadeShape` | function | A fade curve's gain at a point, or sampled across a span |
| `resolveClipFades` / `clipFadeGain` | function | A clip's fade lengths clamped to it, and its envelope gain |
| `ffmpegFadeCurve` | function | The `afade` curve matching a shape |
| `canClipFade` | function | Whether a media type has sound to fade |
| `sourceRate` | function | Compute a clip's source playback rate |
| `resolveSnap` / `buildSnapPoints` | function | Snapping resolution and snap-point construction |
| `resolveTrackPlacement` | function | Resolve where a clip lands across tracks |
| `computeStaleSet` | function | Determine which clips are stale |

The Node-only `computeDependencyHash` lives at the `@nodetool-ai/timeline/dependencyHash` subpath (it depends on `node:crypto`).

## Usage

```ts
import { makeSequence, makeClip, splitClip } from "@nodetool-ai/timeline";

const sequence = makeSequence({ name: "Intro", fps: 30 });
const clip = makeClip({ startMs: 0, durationMs: 5000 });

const [head, tail] = splitClip(clip, 2000);
```

## Links

- [NodeTool](https://nodetool.ai)
- [GitHub](https://github.com/nodetool-ai/nodetool)
