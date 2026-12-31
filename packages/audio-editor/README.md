# Audio sample editor

`AudioEditor` opens an audio asset by `documentId` and reads its bytes through
`host.media`. Each mounted editor owns its waveform, selection, sample history,
effects and Web Audio playback. It suspends playback while inactive and
disconnects and closes its audio context on unmount.

```tsx
import { AudioEditor } from "@nodetool-ai/audio-editor";

<AudioEditor host={host} documentId={asset.id} name={asset.name} />
```

The default save replaces the asset with a 16-bit PCM WAV. Pass
`onAssetReplaced` to refresh a host cache. A timeline can pass `onSaveSample`
instead to upload a copy and update the selected clip. Return `true` only
after the edit is stored. A failed save keeps the draft and undo history.

Mount the editor under the application's theme and i18next providers.
The editor inherits the host language or accepts a `language` prop. Locale
files load on demand with English as a fallback. Supply the document bar,
agent registration, workflow transforms and error reporting through `slots`
as needed.

The [browser fixture](../../scripts/fixtures/audio-editor.tsx) demonstrates a
memory host. Run `npm run test:editor:packed -- audio-editor` from the
repository root to verify the packed editor in Chromium.
