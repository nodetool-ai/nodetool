# Timeline core

Use `@nodetool-ai/timeline-core` for timeline records, sequence and clip
defaults, storyboard assembly, subtitles, audio peak sampling and fades.
The package depends only on `@nodetool-ai/protocol`.

```ts
import { assembleSubtitleCues, formatSubtitles } from "@nodetool-ai/timeline-core";

const cues = assembleSubtitleCues([
  { text: "Welcome.", durationMs: 1200, pauseAfterMs: 300 },
  { text: "Take a seat.", durationMs: 800 }
]);
const subtitles = formatSubtitles(cues, "vtt");
```

`buildStoryboardPreviewTimeline` assembles an unfinished board and reports
which shots use still images or lack a picture. Pass its tracks, clips and
duration to `makeSequence` to create a playable document.

`@nodetool-ai/timeline` re-exports these helpers and provides rendering,
playback, editing and animation engines. Consumers that only need data
and CPU transforms can use the core directly.
