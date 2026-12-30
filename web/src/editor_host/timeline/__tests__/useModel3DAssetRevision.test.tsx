import type { ReactNode } from "react";
import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { EditorHostProvider } from "@nodetool-ai/editor-kit/host";
import { useModel3DAssetRevision } from "../hooks/useModel3DAssetRevision";

import { useAssetStore } from "../../../stores/AssetStore";
import { getWebEditorHost } from "../../webEditorHost";

it("reads the same asset revision the model editor updates, skipping package media", async () => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } }
  });
  const id = "0123456789abcdef0123456789abcdef";
  const get = jest.spyOn(useAssetStore.getState(), "get").mockRejectedValue(new Error("Unexpected asset read"));
  const host = getWebEditorHost();
  const read = jest.spyOn(host.media, "get").mockRejectedValue(new Error("Unexpected host read"));
  const wrapper = ({ children }: { children: ReactNode }) => (
    <EditorHostProvider host={host}>
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    </EditorHostProvider>
  );
  client.setQueryData(["asset", id], { updated_at: "first" });
  const mounted = renderHook((assetId: string) => useModel3DAssetRevision(assetId), {
    initialProps: id, wrapper
  });
  try {
    expect(mounted.result.current).toBe("first");
    client.setQueryData(["asset", id], { updated_at: "second" });
    await waitFor(() => expect(mounted.result.current).toBe("second"));
    mounted.rerender("package://nodetool-base/sets/house.glb");
    expect(mounted.result.current).toBeUndefined();
    expect(get).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
  } finally {
    mounted.unmount();
    client.clear();
    read.mockRestore();
    get.mockRestore();
  }
});
