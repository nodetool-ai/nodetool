// @vitest-environment jsdom
import { it, expect, vi, afterEach } from "vitest";
import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { EditorHostProvider } from "@nodetool-ai/editor-kit/host";
import { asResolvedMediaUrl, type CoreHost } from "@nodetool-ai/editor-kit/ports";
import { DEFAULT_MODEL3D_STYLE, makeClip, type TimelineClip } from "@nodetool-ai/timeline";
import { createTimelineInstance, TimelineProvider } from "../../src/stores/TimelineInstance.js";
import { stub } from "./_helpers.js";
import { extractModel3DThumbnails } from "../../src/components/Tracks/model3dClipFrames.js";
import { useAssetUrl } from "../../src/components/Tracks/useAssetUrl.js";
import { useModel3DClipThumbnails } from "../../src/components/Tracks/useModel3DClipThumbnails.js";

vi.mock("../../src/components/Tracks/model3dClipFrames.js", () => ({
  extractModel3DThumbnails: vi.fn()
}));

function PackageImage() {
  const uri = useAssetUrl("package://nodetool-base/timelines/voltra/hero.jpg");
  return <output>{uri}</output>;
}

function Filmstrip({ clip }: { clip: TimelineClip }) {
  const cells = useModel3DClipThumbnails(clip, 1920, 1080);
  return <output>{cells?.[0]?.dataUrl}</output>;
}

it("resolves the same package asset again when switching timeline services", () => {
  const host = stub<CoreHost>({ media: { get: vi.fn() } });
  const first = createTimelineInstance({ resolveStaticMediaUri: () => asResolvedMediaUrl("/first.jpg") });
  const second = createTimelineInstance({ resolveStaticMediaUri: () => asResolvedMediaUrl("/second.jpg") });
  const view = (instance: typeof first) => (
    <EditorHostProvider host={host}>
      <TimelineProvider instance={instance}><PackageImage /></TimelineProvider>
    </EditorHostProvider>
  );
  const { rerender } = render(view(first));
  expect(screen.getByText("/first.jpg")).toBeTruthy();
  rerender(view(second));
  expect(screen.getByText("/second.jpg")).toBeTruthy();
  expect(host.media.get).not.toHaveBeenCalled();
});

it("reuses a 3D strip on a drag but keeps identical asset IDs on separate hosts isolated", async () => {
  const extract = vi.mocked(extractModel3DThumbnails)
    .mockResolvedValueOnce([{ time: 0, dataUrl: "first" }])
    .mockResolvedValueOnce([{ time: 0, dataUrl: "second" }]);
  const first = stub<CoreHost>({ media: { get: vi.fn() } });
  const second = stub<CoreHost>({ media: { get: vi.fn() } });
  const instance = createTimelineInstance();
  const clip = makeClip({
    id: "shape", trackId: "track", name: "Shape", mediaType: "model3d",
    sourceType: "imported", status: "generated", currentAssetId: "glb-1",
    startMs: 1000, durationMs: 4000, model3dStyle: DEFAULT_MODEL3D_STYLE
  });
  const view = (host: CoreHost, startMs: number) => (
    <EditorHostProvider host={host}>
      <TimelineProvider instance={instance}>
        <Filmstrip clip={{ ...clip, startMs }} />
      </TimelineProvider>
    </EditorHostProvider>
  );
  const { rerender } = render(view(first, 1000));
  expect(await screen.findByText("first")).toBeTruthy();
  rerender(view(first, 1500));
  expect(extract).toHaveBeenCalledTimes(1);
  rerender(view(second, 1500));
  expect(screen.queryByText("first")).toBeNull();
  expect(await screen.findByText("second")).toBeTruthy();
  expect(extract).toHaveBeenCalledTimes(2);
  expect(extract.mock.calls[1][2]?.media).toBe(second.media);
  rerender(view(first, 2000));
  expect(screen.getByText("first")).toBeTruthy();
  expect(extract).toHaveBeenCalledTimes(2);
});

afterEach(cleanup);
