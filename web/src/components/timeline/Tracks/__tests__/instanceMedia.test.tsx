import React from "react";
import { render, screen } from "@testing-library/react";
import { EditorHostProvider } from "@nodetool-ai/editor-kit/host";
import { asResolvedMediaUrl, type CoreHost } from "@nodetool-ai/editor-kit/ports";
import { DEFAULT_MODEL3D_STYLE, makeClip, type TimelineClip } from "@nodetool-ai/timeline";
import { createTimelineInstance, TimelineProvider } from "@nodetool-ai/timeline-editor/instance";
import { stub } from "../../../../test-utils/doubles";
import { extractModel3DThumbnails } from "@nodetool-ai/timeline-editor/components/Tracks/model3dClipFrames";
import { useAssetUrl } from "@nodetool-ai/timeline-editor/components/Tracks/useAssetUrl";
import { useModel3DClipThumbnails } from "@nodetool-ai/timeline-editor/components/Tracks/useModel3DClipThumbnails";

jest.mock("@nodetool-ai/timeline-editor/components/Tracks/model3dClipFrames", () => ({
  extractModel3DThumbnails: jest.fn()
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
  const host = stub<CoreHost>({ media: { get: jest.fn() } });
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
  const extract = jest.mocked(extractModel3DThumbnails)
    .mockResolvedValueOnce([{ time: 0, dataUrl: "first" }])
    .mockResolvedValueOnce([{ time: 0, dataUrl: "second" }]);
  const first = stub<CoreHost>({ media: { get: jest.fn() } });
  const second = stub<CoreHost>({ media: { get: jest.fn() } });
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
