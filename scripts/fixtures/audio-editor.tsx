import { createRoot } from "react-dom/client";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { AudioEditor, type AudioAgentHandler } from "@nodetool-ai/audio-editor";
import { createMemoryHost } from "@nodetool-ai/editor-host-memory";
import {
  encodeWav,
  makeAudioSample
} from "@nodetool-ai/editor-kit/audioSample";
import { ThemeRoot } from "@nodetool-ai/ui";
import { ThemeNodetool } from "@nodetool-ai/ui/themes";

const language = createInstance();
await language.init({ lng: "en", fallbackLng: "en", resources: {} });
const id = "0123456789abcdef0123456789abcdef";
const samples = new Float32Array(4800);
samples.fill(0.5, samples.length / 2);
const file = new Blob([encodeWav(makeAudioSample(48000, [samples]))], {
  type: "audio/wav"
});
const host = createMemoryHost({ media: [{ id, file, name: "test.wav" }] });
const root = createRoot(
  document.body.appendChild(document.createElement("main"))
);
try {
  const handler = await new Promise<AudioAgentHandler>((resolve, reject) => {
    root.render(
      <I18nextProvider i18n={language}>
        <ThemeRoot theme={ThemeNodetool}>
          <AudioEditor
            host={host}
            documentId={id}
            slots={{
              registerAgent(_assetId, editor) {
                resolve(editor);
                return () => {};
              },
              report(_summary, message) {
                reject(new Error(message));
                return null;
              }
            }}
          />
        </ThemeRoot>
      </I18nextProvider>
    );
  });
  if (!handler.edit("reverse").dirty || (await handler.save()).dirty) {
    throw new Error("Audio save did not clear the edited state");
  }
  const bytes = new DataView(await host.media.readBytes({ asset_id: id }));
  if (
    bytes.getInt16(200, true) < 10000 ||
    bytes.getInt16(bytes.byteLength - 200, true) !== 0
  ) {
    throw new Error("Saving did not reverse the WAV samples");
  }
  const { updated_at: expectedUpdatedAt } = await host.media.get(id);
  if (!expectedUpdatedAt) {
    throw new Error("The audio save omitted its revision.");
  }
  const remote = await host.media.replace(id, file, { expectedUpdatedAt });
  handler.edit("reverse");
  const rejected = await handler.save().then(
    () => false,
    () => true
  );
  if (
    !rejected ||
    !handler.getSnapshot().dirty ||
    (await host.media.get(id)).updated_at !== remote.updated_at
  ) {
    throw new Error(
      "A stale audio save lost the draft or replaced newer audio."
    );
  }
} finally {
  root.unmount();
  host.dispose();
}
document.body.dataset.ready = "true";
