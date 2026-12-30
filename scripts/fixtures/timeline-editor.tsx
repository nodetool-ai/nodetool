import { useEffect } from "react";
import { createRoot } from "react-dom/client";
import { createMemoryHost } from "@nodetool-ai/editor-host-memory";
import {
  TimelineEditor,
  createTimelineInstance,
  readTimeline
} from "@nodetool-ai/timeline-editor";
import {
  makeClip,
  makeTrack,
  type TimelineSequence
} from "@nodetool-ai/timeline";
import { renderTimeline } from "@nodetool-ai/timeline-editor/components/render/TimelineRenderer";
import {
  useTimelineExport,
  type UseTimelineExportResult
} from "@nodetool-ai/timeline-editor/hooks/useTimelineExport";
import {
  encodeAudioBuffer,
  renderTimelineAudioFile
} from "@nodetool-ai/timeline-editor/components/render/encodeAudio";

const sequence: TimelineSequence = {
  id: "f".repeat(32),
  projectId: "guard",
  name: "Guard",
  fps: 30,
  width: 1920,
  height: 1080,
  durationMs: 4000,
  tracks: [
    {
      id: "v1",
      name: "V1",
      type: "video",
      index: 0,
      visible: true,
      locked: false
    }
  ],
  clips: [
    {
      id: "c1",
      trackId: "v1",
      name: "Title",
      startMs: 0,
      durationMs: 2000,
      mediaType: "text",
      sourceType: "imported",
      status: "generated",
      locked: false,
      versions: []
    }
  ],
  markers: [],
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z"
};

const host = createMemoryHost({
  projectId: sequence.projectId,
  documents: [{ id: sequence.id, kind: "timeline", document: sequence }]
});

/** A host's custom layout should be able to render a file through the public hook. */
async function exportWav(
  { tracks, clips, durationMs }: Pick<TimelineSequence, "tracks" | "clips" | "durationMs">
): Promise<File> {
  const root = createRoot(mount);
  let action: UseTimelineExportResult | undefined;
  let exported: File | undefined;
  const instance = createTimelineInstance({
    async saveExport(file, parentId, sequenceId, { projectId, signal }) {
      if (
        parentId !== "folder" ||
        sequenceId !== sequence.id ||
        projectId !== sequence.projectId ||
        signal.aborted
      ) {
        throw new Error("Export lost its source or destination");
      }
      exported = file;
    }
  });
  function ExportControl() {
    const controls = useTimelineExport();
    useEffect(() => {
      action = controls;
    }, [controls]);
    return null;
  }
  try {
    root.render(
      <TimelineEditor
        instance={instance}
        host={host}
        sequence={{ ...sequence, tracks, clips, durationMs }}
        documentId={sequence.id}
        live={false}
        slots={{ layout: () => <ExportControl /> }}
      />
    );
    await waitFor(
      () => Boolean(action && instance.doc.getState().sequenceId === sequence.id),
      "The export controls did not load"
    );
    await action?.saveAsAsset("folder", "Mix", { format: "wav" });
    if (!exported || exported.name !== "Mix.wav") {
      throw new Error(action?.error ?? "A WAV file did not reach the host");
    }
    return exported;
  } finally {
    root.unmount();
  }
}

async function checkOfflineExports(): Promise<void> {
  const { media } = host;
  const image = document.createElement("canvas");
  image.width = image.height = 48;
  const context = image.getContext("2d");
  if (!context) {
    throw new Error("Missing browser canvas");
  }
  context.fillStyle = "red";
  context.fillRect(0, 0, image.width, image.height);
  const png = await new Promise<Blob>((resolve, reject) => {
    image.toBlob((blob) =>
      blob ? resolve(blob) : reject(new Error("Missing PNG"))
    );
  });
  const picture = await media.upload(
    new File([png], "picture.png", { type: "image/png" })
  );
  const sample = new AudioBuffer({
    length: 4800,
    numberOfChannels: 1,
    sampleRate: 48000
  });
  sample.getChannelData(0).fill(0.25);
  const wav = await encodeAudioBuffer(sample, "wav", 0);
  const recording = await media.upload(
    new File([Uint8Array.from(wav)], "sample.wav", { type: "audio/wav" })
  );
  const imageUrl = await media.resolve({ asset_id: picture.id });
  const audioUrl = await media.resolve({ asset_id: recording.id });
  if (!imageUrl || !audioUrl) {
    throw new Error("Memory host failed to resolve inputs");
  }
  const resolveUrl = async (id: string) => {
    if (id === picture.id) {
      return imageUrl;
    }
    if (id === recording.id) {
      return audioUrl;
    }
    return undefined;
  };
  try {
    const video = makeTrack({ type: "video" });
    const audio = makeTrack({ type: "audio" });
    const inputs = {
      tracks: [video, audio],
      clips: [
        makeClip({
          trackId: video.id,
          sourceType: "imported",
          status: "generated",
          durationMs: 100,
          currentAssetId: picture.id,
          mediaType: "image"
        }),
        makeClip({
          trackId: audio.id,
          sourceType: "imported",
          status: "generated",
          durationMs: 100,
          currentAssetId: recording.id,
          mediaType: "audio"
        })
      ],
      durationMs: 100,
      resolveUrl,
      media
    };
    let frames = 0;
    await renderTimeline({
      ...inputs,
      width: 48,
      height: 48,
      fps: 10,
      format: "png_sequence",
      webgpu: false,
      sink: {
        async write() {
          throw new Error("Unexpected video output");
        },
        async frame(_, bytes) {
          const bitmap = await createImageBitmap(
            new Blob([Uint8Array.from(bytes)], { type: "image/png" })
          );
          context.clearRect(0, 0, image.width, image.height);
          context.drawImage(bitmap, 0, 0);
          bitmap.close();
          const [red, green, blue] = context.getImageData(24, 24, 1, 1).data;
          if (red < 200 || green > 30 || blue > 30) {
            throw new Error(`PNG export lost the clip (RGB ${red}, ${green}, ${blue})`);
          }
          frames += 1;
        }
      }
    });
    if (frames !== 1) {
      throw new Error("Unexpected frame count");
    }
    const mix = await exportWav(inputs);
    const offline = new OfflineAudioContext(2, 4800, 48000);
    const decoded = await offline.decodeAudioData(await mix.arrayBuffer());
    if (
      decoded.length !== 4800 ||
      decoded.numberOfChannels !== 2 ||
      decoded.getChannelData(0)[2400] < 0.1
    ) {
      throw new Error("The audio export lost the source sample");
    }
    const mp3 = await renderTimelineAudioFile({ ...inputs, format: "mp3" });
    const compressed = await offline.decodeAudioData(Uint8Array.from(mp3.bytes).buffer);
    if (
      compressed.numberOfChannels !== 2 ||
      compressed.length < 4800 ||
      !compressed.getChannelData(0).some(sample => Math.abs(sample) > 0.02)
    ) {
      throw new Error("The browser could not round-trip an MP3 mix");
    }
  } finally {
    media.release?.(imageUrl);
    media.release?.(audioUrl);
  }
}
const mount = document.createElement("div");
mount.style.cssText = "width:100vw;height:100vh";
document.body.append(mount);

async function waitFor(test: () => boolean, reason: string): Promise<void> {
  const started = performance.now();
  while (!test()) {
    if (performance.now() - started > 20000) {
      throw new Error(reason + " " + mount.innerText.slice(0, 400));
    }
    await new Promise<void>((done) => requestAnimationFrame(() => done()));
  }
}

async function open(language: string) {
  const root = createRoot(mount);
  const instance = createTimelineInstance({ notify: host.notify });
  root.render(
    <TimelineEditor
      instance={instance}
      host={host}
      documentId={sequence.id}
      language={language}
    />
  );
  await waitFor(
    () =>
      Boolean(
        instance.doc.getState().liveSession &&
        mount.querySelector('[data-testid="time-ruler"]')
      ),
    "Timeline failed to load"
  );
  const session = instance.doc.getState().liveSession;
  if (!session) {
    throw new Error("Missing session");
  }
  return { instance, session, root };
}

const first = await open("en");
await waitFor(
  () => Boolean(mount.querySelector('[data-testid="clip-c1"]')),
  "Timeline clip missing"
);
first.instance.playback.getState().seek(400);
first.instance.doc.getState().trimClipEnd("c1", -500);
await first.session.flush();
if ((await readTimeline(host, sequence.id)).clips[0]?.durationMs !== 1500) {
  throw new Error("The trim did not persist.");
}
first.instance.doc.getState().undo();
await first.session.flush();
if (first.instance.doc.getState().clips[0]?.durationMs !== 2000) {
  throw new Error("The previous clip duration was lost.");
}
first.instance.doc.getState().redo();
await first.session.flush();
await first.session.checkpoint({ saveType: "manual" });
first.root.unmount();
const next = await open("de");
if (next.instance.doc.getState().clips[0]?.durationMs !== 1500) {
  throw new Error("Reopened timeline lost its edit.");
}
next.root.unmount();
await checkOfflineExports();
host.dispose();
document.body.dataset.ready = "true";
