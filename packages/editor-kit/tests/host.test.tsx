// @vitest-environment jsdom
import { useLayoutEffect } from "react";
import {
  cleanup,
  render,
  screen,
  fireEvent,
  act
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ThemeProvider } from "@mui/material/styles";
import { ThemeNodetool } from "@nodetool-ai/ui";
import {
  editorHostKey,
  EditorHostProvider,
  useHost,
  usePort
} from "../src/host.js";
import { EditorFrame, useEditorDock, useManualSave } from "../src/frame.js";
import {
  asResolvedMediaUrl,
  type CoreHost,
  type ResolvedMediaUrl
} from "../src/ports.js";
import { useResolvedMediaUri } from "../src/media.js";

afterEach(cleanup);

async function unavailable(): Promise<never> {
  throw new Error("Unexpected backend call");
}

function makeHost(userId: string): CoreHost {
  return {
    userId,
    documents: {
      subscribe: () => () => {},
      getSnapshot: unavailable,
      getDeltasSince: unavailable,
      applyOp: unavailable,
      applyBatch: unavailable,
      commitPatch: unavailable,
      checkpoint: unavailable,
      undo: unavailable,
      redo: unavailable,
      emitUiHint: unavailable
    },
    notify: { notify: vi.fn(), reportError: vi.fn() },
    media: {
      get: unavailable,
      readBytes: unavailable,
      search: unavailable,
      upload: unavailable,
      replace: unavailable,
      resolve: vi.fn(),
      release: vi.fn()
    }
  };
}

it("preserves the mounted view only for the same host, document, grant and instance", () => {
  const host = { ...makeHost("user"), projectId: "p", readOnly: false };
  const instance = "view-a";
  const initial = editorHostKey(host, "doc", instance);
  expect(editorHostKey(host, "doc", instance)).toBe(initial);
  expect(editorHostKey({ ...host }, "doc", instance)).not.toBe(initial);
  expect(editorHostKey(host, "other", instance)).not.toBe(initial);
  expect(editorHostKey(host, "doc", "view-b")).not.toBe(initial);
  expect(editorHostKey(host, "doc")).not.toBe(initial);
  host.readOnly = true;
  expect(editorHostKey(host, "doc", instance)).not.toBe(initial);
  host.readOnly = false;
  host.projectId = "other-project";
  expect(editorHostKey(host, "doc", instance)).not.toBe(initial);
  host.projectId = "p";
  host.userId = "other-user";
  expect(editorHostKey(host, "doc", instance)).not.toBe(initial);
});

function View() {
  const { userId } = useHost();
  const notify = usePort("notify");
  const generation = usePort("generation");
  const { active, toggle } = useEditorDock("inspector");
  return (
    <EditorFrame
      shortcuts={{
        undo: () => notify.notify({ severity: "info", message: "undo" }),
        redo: () => notify.notify({ severity: "info", message: "redo" }),
        save: () => notify.notify({ severity: "info", message: "save" })
      }}
    >
      <button onClick={() => toggle("inspector")}>
        {userId} {active ?? "closed"}
      </button>
      <input aria-label={userId} />
      {generation && <button>Generate</button>}
    </EditorFrame>
  );
}

it("isolates sibling host ports, dock toggles and keyboard scope, preserving field undo", () => {
  const left = makeHost("left");
  const right = makeHost("right");
  render(
    <ThemeProvider theme={ThemeNodetool}>
      <EditorHostProvider host={left}>
        <View />
      </EditorHostProvider>
      <EditorHostProvider host={right}>
        <View />
      </EditorHostProvider>
    </ThemeProvider>
  );
  expect(screen.queryByText("Generate")).toBeNull();
  fireEvent.click(screen.getByText("right inspector"));
  fireEvent.keyDown(screen.getByText("left inspector"), {
    key: "z",
    metaKey: true
  });
  fireEvent.keyDown(screen.getByText("right closed"), {
    key: "z",
    ctrlKey: true,
    shiftKey: true
  });
  fireEvent.keyDown(screen.getByLabelText("left"), { key: "z", ctrlKey: true });
  fireEvent.keyDown(screen.getByLabelText("right"), {
    key: "s",
    ctrlKey: true
  });
  expect(
    vi.mocked(left.notify.notify).mock.calls.map(([n]) => n.message)
  ).toEqual(["undo"]);
  expect(
    vi.mocked(right.notify.notify).mock.calls.map(([n]) => n.message)
  ).toEqual(["redo", "save"]);
});

it("checkpoints a saved draft and surfaces a rejected save in the active view", async () => {
  const flush = vi
    .fn<() => Promise<{ ok: true } | { ok: false; error: string }>>()
    .mockResolvedValueOnce({ ok: false, error: "conflict" })
    .mockResolvedValueOnce({ ok: true });
  const checkpoint = vi.fn(async () => null);
  const onError = vi.fn();
  const target = { flush, store: { getState: () => ({ checkpoint }) } };
  function SaveButton() {
    const save = useManualSave(target, "doc", onError);
    return <button onClick={save}>Save</button>;
  }
  render(<SaveButton />);
  const save = screen.getByRole("button", { name: "Save" });
  await act(async () => {
    fireEvent.click(save);
  });
  expect(onError).toHaveBeenCalledWith(new Error("conflict"));
  expect(checkpoint).not.toHaveBeenCalled();
  await act(async () => {
    fireEvent.click(save);
  });
  expect(checkpoint).toHaveBeenCalledExactlyOnceWith("doc", {
    saveType: "manual"
  });
});

function Source({ id }: { id: string }) {
  const uri = useResolvedMediaUri({ asset_id: id }, true);
  return <div data-testid="source">{uri ?? "missing"}</div>;
}

it.each([false, true])(
  "never commits a released URL when returning to a pending locator (StrictMode %s)",
  async (reactStrictMode) => {
    const host = makeHost("user");
    const second = Promise.withResolvers<ResolvedMediaUrl | null>();
    const back = Promise.withResolvers<ResolvedMediaUrl | null>();
    const commits: (ResolvedMediaUrl | null)[] = [];
    let first = true;
    vi.mocked(host.media.resolve).mockImplementation(async (locator, options) => {
      if (locator === "b") {
        return second.promise;
      }
      if (!first) {
        return back.promise;
      }
      // StrictMode cancels its throwaway mount before the resolver finishes.
      await Promise.resolve();
      return options?.signal?.aborted ? null : asResolvedMediaUrl("blob:first");
    });
    function Probe({ id }: { id: string }) {
      const url = useResolvedMediaUri(id);
      useLayoutEffect(() => {
        commits.push(url);
      });
      return <output>{url ?? "pending"}</output>;
    }
    const view = (id: string) => (
      <EditorHostProvider host={host}>
        <Probe id={id} />
      </EditorHostProvider>
    );
    const mounted = render(view("a"), { reactStrictMode });
    await screen.findByText("blob:first");
    first = false;
    mounted.rerender(view("b"));
    expect(host.media.release).toHaveBeenCalledExactlyOnceWith("blob:first");
    commits.length = 0;
    mounted.rerender(view("a"));
    expect(commits[0]).toBeNull();
    await act(async () => second.resolve(asResolvedMediaUrl("blob:late")));
    expect(screen.getByText("pending")).toBeTruthy();
    await act(async () => back.resolve(asResolvedMediaUrl("blob:fresh")));
    expect(screen.getByText("blob:fresh")).toBeTruthy();
    expect(commits).not.toContain("blob:first");
    mounted.unmount();
    expect(host.media.release).toHaveBeenCalledTimes(3);
    expect(host.media.release).toHaveBeenNthCalledWith(2, "blob:late");
    expect(host.media.release).toHaveBeenNthCalledWith(3, "blob:fresh");
  }
);

it("releases a locator through its original media port when a host swaps ports", async () => {
  const first = makeHost("user").media;
  const next = makeHost("user").media;
  const host = { ...makeHost("user"), media: first };
  vi.mocked(first.resolve).mockResolvedValue(asResolvedMediaUrl("blob:first"));
  vi.mocked(next.resolve).mockResolvedValue(asResolvedMediaUrl("blob:next"));
  const view = () => (
    <EditorHostProvider host={host}>
      <Source id="a" />
    </EditorHostProvider>
  );
  const mounted = render(view());
  await screen.findByText("blob:first");
  host.media = next;
  mounted.rerender(view());
  expect(first.release).toHaveBeenCalledExactlyOnceWith("blob:first");
  await screen.findByText("blob:next");
  mounted.unmount();
  expect(next.release).toHaveBeenCalledExactlyOnceWith("blob:next");
});

it("cancels old hosts and releases late and replaced URL leases exactly once", async () => {
  const one = makeHost("left");
  const two = makeHost("right");
  const result = Promise.withResolvers<ResolvedMediaUrl | null>();
  vi.mocked(one.media.resolve).mockReturnValueOnce(result.promise);
  vi.mocked(two.media.resolve)
    .mockResolvedValueOnce(asResolvedMediaUrl("blob:new"))
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce(asResolvedMediaUrl("blob:last"));
  const view = (host: CoreHost, id: string) => (
    <EditorHostProvider host={host}>
      <Source id={id} />
    </EditorHostProvider>
  );
  const mounted = render(view(one, "a"));
  const [, options] = vi.mocked(one.media.resolve).mock.calls[0];
  expect(options?.thumbnail).toBe(true);
  mounted.rerender(view(two, "a"));
  expect(options?.signal?.aborted).toBe(true);
  await screen.findByText("blob:new");
  await act(async () => {
    result.resolve(asResolvedMediaUrl("blob:late"));
  });
  expect(one.media.release).toHaveBeenCalledExactlyOnceWith("blob:late");
  expect(screen.getByTestId("source").textContent).toBe("blob:new");
  mounted.rerender(view(two, "b"));
  expect(screen.getByTestId("source").textContent).toBe("missing");
  await screen.findByText("missing");
  expect(two.media.release).toHaveBeenCalledExactlyOnceWith("blob:new");
  mounted.rerender(view(two, "c"));
  await screen.findByText("blob:last");
  mounted.unmount();
  expect(two.media.release).toHaveBeenCalledTimes(2);
  expect(two.media.release).toHaveBeenLastCalledWith("blob:last");
  expect(one.notify.reportError).not.toHaveBeenCalled();
});
