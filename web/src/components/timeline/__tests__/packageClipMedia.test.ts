/**
 * A shipped example timeline names its stills as `package://` URIs. The
 * editor preview asked the AssetStore for them, got "Asset not found", and
 * showed "Preview media could not be loaded". They resolve to the server's
 * package-asset route instead; an ordinary asset id still takes the lookup.
 */
import { createElement, type ReactNode } from "react";
import { renderHook, waitFor } from "@testing-library/react";
import { EditorHostProvider } from "@nodetool-ai/editor-kit/host";
import { createServerHost } from "@nodetool-ai/editor-host-server";
import { createTimelineInstance, TimelineProvider } from "@nodetool-ai/timeline-editor/instance";
import { packageClipMediaUrl, readClipMedia } from "@nodetool-ai/timeline-editor/components/packageClipMedia";
import { useAssetUrl } from "@nodetool-ai/timeline-editor/components/Tracks/useAssetUrl";

import { createWebTimelineServices } from "../../../editor_host/timeline/webTimelineServices";
import { getWebEditorHost } from "../../../editor_host/webEditorHost";

jest.mock("../../../stores/BASE_URL", () => ({ BASE_URL: "http://server" }));

const still = "package://nodetool-base/timelines/voltra/hero.jpg";

describe("packageClipMediaUrl", () => {
  it("maps a package:// still through the web timeline's static resolver", () => {
    const services = createWebTimelineServices(getWebEditorHost());
    expect(packageClipMediaUrl(still, services.resolveStaticMediaUri)).toBe(
      "http://server/api/assets/packages/nodetool-base/timelines/voltra/hero.jpg"
    );
  });

  it("uses a standalone host's package route without querying for an asset row", async () => {
    const fetch = jest.fn();
    const host = createServerHost({ baseUrl: "https://standalone.example", fetch });
    const release = jest.fn();
    const media = { ...host.media, release };
    const instance = createTimelineInstance();
    const { result, unmount } = renderHook(() => useAssetUrl(still), {
      wrapper: (props: { children: ReactNode }) =>
        createElement(
          EditorHostProvider,
          { host: { ...host, media } },
          createElement(TimelineProvider, { ...props, instance })
        )
    });
    try {
      await waitFor(() => expect(result.current).toBe(
        "https://standalone.example/api/assets/packages/nodetool-base/timelines/voltra/hero.jpg"
      ));
      expect(fetch).not.toHaveBeenCalled();
      expect(release).not.toHaveBeenCalled();
    } finally {
      unmount();
      host.dispose();
    }
    expect(release).toHaveBeenCalledTimes(1);
    expect(release).toHaveBeenCalledWith(
      "https://standalone.example/api/assets/packages/nodetool-base/timelines/voltra/hero.jpg"
    );
  });

  it("releases a late package URL without falling back to an asset lookup", async () => {
    const controller = new AbortController();
    const host = createServerHost({ baseUrl: "https://standalone.example", fetch: jest.fn() });
    const get = jest.fn();
    const release = jest.fn();
    try {
      const request = readClipMedia(still, get, { ...host.media, release }, controller.signal);
      controller.abort();
      await expect(request).rejects.toMatchObject({ name: "AbortError" });
      expect(release).toHaveBeenCalledTimes(1);
      expect(get).not.toHaveBeenCalled();
    } finally {
      host.dispose();
    }
  });

  it("leaves asset ids and asset:// locators to the asset lookup", () => {
    const resolveStatic = jest.fn();
    expect(packageClipMediaUrl("0123456789abcdef0123456789abcdef", resolveStatic)).toBeNull();
    expect(packageClipMediaUrl("asset://0123456789abcdef", resolveStatic)).toBeNull();
    expect(packageClipMediaUrl(undefined, resolveStatic)).toBeNull();
    expect(resolveStatic).not.toHaveBeenCalled();
  });
});
