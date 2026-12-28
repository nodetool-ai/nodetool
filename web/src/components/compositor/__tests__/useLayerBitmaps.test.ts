import { act, renderHook, waitFor } from "@testing-library/react";
import { installGlobal } from "../../../test-utils/doubles";
import { useLayerBitmaps } from "../useLayerBitmaps";

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
}

const createDeferred = <T,>(): Deferred<T> => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
};

const makeBitmap = (label: string, width = 100, height = 80) => {
  const close = jest.fn();
  return {
    label,
    width,
    height,
    close
  } as unknown as ImageBitmap & { label: string; close: jest.Mock };
};

describe("useLayerBitmaps (ASTRA-WEB-UI-13)", () => {
  it("does not poison the loaded URL cache when an unrelated layer changes mid-decode", async () => {
    const deferredByUrl = new Map<string, Deferred<ImageBitmap>>();
    const bitmapsByUrl = new Map<string, ImageBitmap & { close: jest.Mock }>();

    installGlobal(
      "fetch",
      jest.fn(async (url: string) => ({
        blob: async () => url
      }))
    );
    installGlobal(
      "createImageBitmap",
      jest.fn((blob: unknown) => {
        const url = String(blob);
        const deferred = createDeferred<ImageBitmap>();
        deferredByUrl.set(url, deferred);
        return deferred.promise;
      })
    );

    const { result, rerender, unmount } = renderHook(
      ({ urls }: { urls: Record<string, string | undefined> }) =>
        useLayerBitmaps(urls),
      { initialProps: { urls: { a: "url-a", b: "url-b1" } } }
    );

    // Wait for both fetches to reach createImageBitmap.
    await waitFor(() => {
      expect(deferredByUrl.has("url-a")).toBe(true);
      expect(deferredByUrl.has("url-b1")).toBe(true);
    });

    // Layer A finishes first while layer B is still decoding.
    const bmpA = makeBitmap("A");
    bitmapsByUrl.set("url-a", bmpA);
    await act(async () => {
      deferredByUrl.get("url-a")!.resolve(bmpA);
      await Promise.resolve();
    });

    // Layer B's URL changes before url-b1 resolves.
    rerender({ urls: { a: "url-a", b: "url-b2" } });

    await waitFor(() => {
      expect(deferredByUrl.has("url-b2")).toBe(true);
    });

    // Cancelled url-b1 resolves late: its bitmap must be closed without committing.
    const bmpB1 = makeBitmap("B1");
    await act(async () => {
      deferredByUrl.get("url-b1")!.resolve(bmpB1);
      await Promise.resolve();
    });
    expect(bmpB1.close).toHaveBeenCalledTimes(1);

    // Current url-b2 resolves and commits.
    const bmpB2 = makeBitmap("B2");
    await act(async () => {
      deferredByUrl.get("url-b2")!.resolve(bmpB2);
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(result.current.a?.bitmap).toBe(bmpA);
      expect(result.current.b?.bitmap).toBe(bmpB2);
    });
    expect(bmpA.close).not.toHaveBeenCalled();
    expect(bmpB2.close).not.toHaveBeenCalled();

    unmount();
    expect(bmpA.close).toHaveBeenCalledTimes(1);
    expect(bmpB2.close).toHaveBeenCalledTimes(1);
  });

  it("closes uncommitted bitmaps when a layer URL is superseded and re-decodes cleanly if reverted", async () => {
    const queue: Array<{ url: string; deferred: Deferred<ImageBitmap> }> = [];
    installGlobal(
      "fetch",
      jest.fn(async (url: string) => ({
        blob: async () => url
      }))
    );
    installGlobal(
      "createImageBitmap",
      jest.fn((blob: unknown) => {
        const deferred = createDeferred<ImageBitmap>();
        queue.push({ url: String(blob), deferred });
        return deferred.promise;
      })
    );

    const { result, rerender } = renderHook(
      ({ urls }: { urls: Record<string, string | undefined> }) =>
        useLayerBitmaps(urls),
      { initialProps: { urls: { a: "url-a1" } } }
    );

    await waitFor(() => expect(queue).toHaveLength(1));

    // Change A to url-a2 before url-a1 finishes, then revert to url-a1.
    rerender({ urls: { a: "url-a2" } });
    await waitFor(() => expect(queue).toHaveLength(2));

    rerender({ urls: { a: "url-a1" } });
    await waitFor(() => expect(queue).toHaveLength(3));

    const staleA1 = makeBitmap("stale-a1");
    const staleA2 = makeBitmap("stale-a2");
    const freshA1 = makeBitmap("fresh-a1");

    await act(async () => {
      queue[0].deferred.resolve(staleA1);
      queue[1].deferred.resolve(staleA2);
      await Promise.resolve();
    });

    expect(staleA1.close).toHaveBeenCalledTimes(1);
    expect(staleA2.close).toHaveBeenCalledTimes(1);
    expect(result.current.a).toBeUndefined();

    await act(async () => {
      queue[2].deferred.resolve(freshA1);
      await Promise.resolve();
    });

    await waitFor(() => expect(result.current.a?.bitmap).toBe(freshA1));
    expect(freshA1.close).not.toHaveBeenCalled();
  });
});
