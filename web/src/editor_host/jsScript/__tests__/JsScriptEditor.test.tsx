import { useLayoutEffect } from "react";
import {
  act,
  fireEvent,
  render,
  renderHook,
  waitFor
} from "@testing-library/react";
import { createMemoryHost } from "@nodetool-ai/editor-host-memory";
import { useHost } from "@nodetool-ai/editor-kit/host";
import { connectOwnedDraft } from "@nodetool-ai/editor-kit/documentSync";
import {
  createJsScriptInstance,
  emptyJsScriptDocument,
  JsScriptEditor,
  useJsScriptConnection,
  useJsScriptStore,
  type JsScriptSaveResult,
  type JsScriptViewProps
} from "@nodetool-ai/jsscript-editor";

jest.mock("@nodetool-ai/jsscript-editor/JsScriptEditorPane", () => () => null);
jest.mock(
  "@nodetool-ai/jsscript-editor/JsScriptSettingsPanel",
  () => () => null
);

const id = "39d9fa41c7c24b88a85cafa559a8ec9e";
const makeHost = (code: string) =>
  createMemoryHost({
    documents: [
      { id, kind: "jsscript", document: { ...emptyJsScriptDocument(), code } }
    ]
  });

it.each(["saved", "failed"])(
  "does not apply an old %s manual save to a new host",
  async (outcome) => {
    const first = makeHost("first()");
    const second = makeHost("second()");
    const instance = createJsScriptInstance();
    const gate = Promise.withResolvers<JsScriptSaveResult>();
    const props = {
      documentId: id,
      instance,
      sync: { live: false },
      language: "en"
    };
    const page = render(<JsScriptEditor {...props} host={first} />);
    try {
      const save = await page.findByRole("button", { name: "Save" });
      const flush = jest
        .spyOn(instance, "flush")
        .mockReturnValueOnce(gate.promise);
      const checkpoint = jest.spyOn(instance.store.getState(), "checkpoint");
      fireEvent.click(save);
      expect(flush).toHaveBeenCalledTimes(1);
      page.rerender(<JsScriptEditor {...props} host={second} />);
      await waitFor(() =>
        expect(instance.store.getState().scripts[id]?.document.code).toBe(
          "second()"
        )
      );
      await act(async () => {
        gate.resolve(
          outcome === "saved"
            ? { ok: true, updatedAt: "first" }
            : { ok: false, error: "first" }
        );
        await gate.promise;
      });
      expect(checkpoint).not.toHaveBeenCalled();
      expect(instance.store.getState().saveStatus[id]).toBe("saved");
    } finally {
      page.unmount();
      first.dispose();
      second.dispose();
    }
  }
);

it("keeps the previous draft hidden from a custom layout if cleanup fails", async () => {
  const first = makeHost("first()");
  const second = makeHost("second()");
  const instance = createJsScriptInstance();
  instance.store
    .getState()
    .loadScript(id, { name: "First", document: emptyJsScriptDocument() });
  const prior = connectOwnedDraft({
    store: instance.store,
    id,
    host: first,
    drafts: first.jsScripts,
    reset: jest.fn(),
    open: () => ({
      ready: Promise.resolve("ready"),
      handover: jest.fn(),
      dispose: async () => {
        throw new Error("Cannot stop feed");
      }
    })
  });
  await prior.ready;
  const layout = jest.fn(() => (
    <span>{instance.store.getState().scripts[id]?.name}</span>
  ));
  const page = render(
    <JsScriptEditor
      documentId={id}
      instance={instance}
      host={second}
      language="en"
      slots={{ layout }}
    />
  );
  try {
    await expect(prior.dispose()).rejects.toThrow("Cannot stop feed");
    await waitFor(() => expect(page.getByRole("alert")).toBeTruthy());
    expect(layout).not.toHaveBeenCalled();
  } finally {
    page.unmount();
    first.dispose();
    second.dispose();
  }
});

it("reports loading on the first commit with a new host when using the connection hook directly", async () => {
  const first = makeHost("first()");
  const second = makeHost("second()");
  const instance = createJsScriptInstance();
  const sync = { live: false };
  const seen: string[] = [];
  const page = renderHook(
    (host) => {
      const state = useJsScriptConnection({
        host,
        documentId: id,
        instance,
        sync
      });
      useLayoutEffect(() => {
        if (host === second) {
          seen.push(state);
        }
      }, [host, state]);
      return state;
    },
    { initialProps: first }
  );
  try {
    await waitFor(() => expect(page.result.current).toBe("ready"));
    page.rerender(second);
    await waitFor(() => expect(page.result.current).toBe("ready"));
    expect(seen).toEqual(["loading", "ready"]);
  } finally {
    page.unmount();
    first.dispose();
    second.dispose();
  }
});

it("reconnects a direct hook when the current host switches projects", async () => {
  const first = makeHost("first()");
  const second = makeHost("second()");
  const instance = createJsScriptInstance();
  const sync = { live: false };
  const host = { ...first, projectId: "a" };
  const page = renderHook(() =>
    useJsScriptConnection({ host, documentId: id, instance, sync })
  );
  try {
    await waitFor(() => expect(page.result.current).toBe("ready"));
    expect(instance.store.getState().scripts[id].document.code).toBe("first()");
    Object.assign(host, second, { projectId: "b" });
    page.rerender();
    expect(page.result.current).toBe("loading");
    await waitFor(() => expect(page.result.current).toBe("ready"));
    expect(instance.store.getState().scripts[id].document.code).toBe(
      "second()"
    );
  } finally {
    page.unmount();
    first.dispose();
    second.dispose();
  }
});

it.each([true, false])(
  "never commits the previous host's script when switching views (supplied=%s)",
  async (supplied) => {
    const first = makeHost("first()");
    const second = makeHost("second()");
    const instance = supplied ? createJsScriptInstance() : undefined;
    const seen: string[] = [];
    function Layout({ documentId }: JsScriptViewProps) {
      const host = useHost();
      // A custom layout can read the current name or code even while loading.
      const code = useJsScriptStore(
        (state) => state.scripts[documentId]?.document.code
      );
      useLayoutEffect(() => {
        if (host === second && code) {
          seen.push(code);
        }
      }, [host, code]);
      return <span>{code}</span>;
    }
    const props = {
      documentId: id,
      instance,
      sync: { live: false },
      slots: { layout: Layout }
    };
    const page = render(<JsScriptEditor {...props} host={first} />);
    try {
      await page.findByText("first()");
      page.rerender(<JsScriptEditor {...props} host={second} />);
      await waitFor(() => expect(page.getByText("second()")).toBeTruthy());
      expect(seen).toEqual(["second()"]);
    } finally {
      page.unmount();
      first.dispose();
      second.dispose();
    }
  }
);
