import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { runTimelineRender } from "../timeline-render.js";
it.each([0, -1, 1.5, 2, 3, "2", null])("refuses version %j without rewriting the saved bytes", async (workingColorSpaceVersion) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "a106-"));
  try {
    const input = path.join(directory, "timeline.json");
    const saved = JSON.stringify({ tracks: [], clips: [], markers: [], workingColorSpaceVersion });
    await writeFile(input, saved);
    const render = vi.fn();
    await expect(runTimelineRender(input, { out: path.join(directory, "out.mp4") }, async () => null, render)).rejects.toThrow(`Document workingColorSpaceVersion is ${JSON.stringify(workingColorSpaceVersion)}. This build supports versions up to 1. Open it with a build that supports this value.`);
    expect(render).not.toHaveBeenCalled();
    expect(await readFile(input, "utf8")).toBe(saved);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it("forwards master and music audio fields to the render sequence", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "timeline-master-music-"));
  try {
    const master = { volumeDb: -6, pan: 0, effects: [] };
    const music = { autoCrossfadeMs: 12 };
    const input = path.join(directory, "timeline.json");
    await writeFile(
      input,
      JSON.stringify({
        name: "Music Mix",
        fps: 30,
        width: 32,
        height: 32,
        durationMs: 1000,
        document: { tracks: [], clips: [], markers: [], master, music }
      })
    );
    let capturedSequence: { master?: unknown; music?: unknown } | undefined;
    await runTimelineRender(
      input,
      { out: path.join(directory, "stills"), stills: true, frames: "0" },
      async () => null,
      async ({ sequence }) => {
        capturedSequence = sequence;
        return { totalFrames: 1, skippedClips: [], fontsUnavailable: [], complete: true, diagnostics: [] };
      }
    );
    expect(capturedSequence?.master).toEqual(master);
    expect(capturedSequence?.music).toEqual(music);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
