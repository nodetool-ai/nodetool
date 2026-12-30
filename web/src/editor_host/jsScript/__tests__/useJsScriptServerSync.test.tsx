import { renderHook, waitFor } from "@testing-library/react";
import type { DocumentLoadState } from "../../../stores/documentSync";
import { handleDocumentResourceChange } from "../../../stores/documentSync";
import { act } from "react";
import { trpc, trpcClient } from "../../../trpc/client";
import {
  emptyJsScriptDocument,
  createJsScriptInstance,
  type JsScriptDocument
} from "@nodetool-ai/jsscript-editor/store";
import { useConflictStore } from "../../../stores/ConflictStore";
import { useJsScriptConnection } from "@nodetool-ai/jsscript-editor";
import { useJsScriptBindings } from "../useJsScriptBindings";

jest.mock("../../../trpc/client", () => ({
  trpc: { useUtils: jest.fn() },
  trpcClient: {
    jsScripts: {
      get: { query: jest.fn() },
      create: { mutate: jest.fn() },
      update: { mutate: jest.fn() }
    }
  }
}));

const instance = createJsScriptInstance({ conflicts: useConflictStore });
const useJsScriptStore = instance.store;

function useJsScriptServerSync(documentId: string, owner = instance) {
  const bindings = useJsScriptBindings(documentId, owner);
  return useJsScriptConnection({ ...bindings, documentId, instance: owner });
}

const getQuery = trpcClient.jsScripts.get.query as jest.Mock;
const createMutate = trpcClient.jsScripts.create.mutate as jest.Mock;
const updateMutate = trpcClient.jsScripts.update.mutate as jest.Mock;

const serverScript = (updatedAt: string) => ({
  id: "js-1",
  projectId: "default",
  name: "Saved script",
  document: emptyJsScriptDocument(),
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt
});

beforeEach(() => {
  jest.clearAllMocks();
  useJsScriptStore.setState({
    scripts: {},
    serverRevisions: {},
    saveStatus: {},
    lastRun: {},
    lastTest: {},
    running: {},
    history: {}
  });
  (trpc.useUtils as jest.Mock).mockReturnValue({
    jsScripts: { list: { invalidate: jest.fn() } }
  });
  getQuery.mockResolvedValue(serverScript("rev-1"));
  createMutate.mockResolvedValue(serverScript("rev-1"));
  updateMutate.mockResolvedValue(serverScript("rev-2"));
});

const loaded = async (): Promise<void> => {
  await waitFor(() =>
    expect(useJsScriptStore.getState().serverRevisions["js-1"]).toBe("rev-1")
  );
};

/** Mount the hook and wait for the initial load to record a server revision. */
const mountLoaded = async (): Promise<
  ReturnType<typeof renderHook<DocumentLoadState, unknown>>
> => {
  const rendered = renderHook(() => useJsScriptServerSync("js-1"));
  await loaded();
  return rendered;
};

describe("useJsScriptServerSync", () => {
  it("loads the server document into the store on mount", async () => {
    renderHook(() => useJsScriptServerSync("js-1"));
    await loaded();
    expect(useJsScriptStore.getState().scripts["js-1"]?.name).toBe(
      "Saved script"
    );
  });

  it("creates the script when the server does not know it yet", async () => {
    getQuery.mockRejectedValueOnce(new Error("JS script not found"));
    renderHook(() => useJsScriptServerSync("js-1"));
    await waitFor(() => expect(createMutate).toHaveBeenCalledTimes(1));
    expect(createMutate).toHaveBeenCalledWith(
      expect.objectContaining({ id: "js-1" })
    );
  });

  it("flags 'unsaved' immediately on edit, before the debounced save fires", async () => {
    renderHook(() => useJsScriptServerSync("js-1"));
    await loaded();
    act(() => useJsScriptStore.getState().setCode("js-1", "emit('a', 1)"));

    expect(useJsScriptStore.getState().saveStatus["js-1"]).toBe("unsaved");
    expect(updateMutate).not.toHaveBeenCalled();
  });

  it("autosaves with the CAS token and advances the revision", async () => {
    renderHook(() => useJsScriptServerSync("js-1"));
    await loaded();
    act(() => useJsScriptStore.getState().setCode("js-1", "emit('a', 1)"));

    // The debounce rides the 750ms timer, so give waitFor headroom over its
    // 1000ms default to stay stable under CI load.
    await waitFor(
      () => {
        expect(updateMutate).toHaveBeenCalledTimes(1);
        expect(useJsScriptStore.getState().serverRevisions["js-1"]).toBe(
          "rev-2"
        );
      },
      { timeout: 3000 }
    );
    expect(updateMutate).toHaveBeenCalledWith(
      expect.objectContaining({ id: "js-1", baseUpdatedAt: "rev-1" })
    );
    expect(useJsScriptStore.getState().saveStatus["js-1"]).toBe("saved");
  });

  it("flushes a dirty script when its tab unmounts before the debounce fires", async () => {
    const { unmount } = renderHook(() => useJsScriptServerSync("js-1"));
    await loaded();
    act(() => useJsScriptStore.getState().setName("js-1", "Renamed"));
    unmount();

    await waitFor(() => expect(updateMutate).toHaveBeenCalledTimes(1));
    expect(updateMutate).toHaveBeenCalledWith(
      expect.objectContaining({ name: "Renamed" })
    );
  });

  it("re-reads and retries the draft when the save loses a CAS conflict", async () => {
    updateMutate.mockRejectedValueOnce(
      new Error("JS script was modified since last read")
    );
    getQuery
      .mockResolvedValueOnce(serverScript("rev-1"))
      .mockResolvedValueOnce({
        ...serverScript("rev-9"),
        name: "Won the race"
      });

    renderHook(() => useJsScriptServerSync("js-1"));
    await loaded();
    act(() => useJsScriptStore.getState().setCode("js-1", "emit('a', 1)"));

    await waitFor(
      () => expect(updateMutate).toHaveBeenCalledTimes(2),
      { timeout: 3000 }
    );
    expect(useJsScriptStore.getState().scripts["js-1"]?.name).toBe(
      "Saved script"
    );
    expect(updateMutate).toHaveBeenLastCalledWith(
      expect.objectContaining({ baseUpdatedAt: "rev-9", name: "Saved script" })
    );
  });

  it("flags an error status when an autosave fails for another reason", async () => {
    updateMutate.mockRejectedValueOnce(new Error("network down"));
    renderHook(() => useJsScriptServerSync("js-1"));
    await loaded();
    act(() => useJsScriptStore.getState().setCode("js-1", "emit('a', 1)"));

    await waitFor(
      () => expect(useJsScriptStore.getState().saveStatus["js-1"]).toBe("error"),
      { timeout: 3000 }
    );
  });
});

describe("instance.flush", () => {
  it("rejects a flush when no saver is registered", async () => {
    await expect(instance.flush()).resolves.toMatchObject({ ok: false });
  });

  it("saves a pending edit immediately and reports the new revision", async () => {
    const rendered = await mountLoaded();

    act(() =>
      useJsScriptStore.getState().setCode("js-1", "await output('n', 1)")
    );
    expect(updateMutate).not.toHaveBeenCalled();

    const result = await instance.flush();
    expect(result).toEqual({ ok: true, updatedAt: "rev-2" });
    expect(updateMutate).toHaveBeenCalledTimes(1);
    expect(updateMutate).toHaveBeenCalledWith(
      expect.objectContaining({ id: "js-1", baseUpdatedAt: "rev-1" })
    );
    rendered.unmount();
  });

  it("reports the current revision when nothing is dirty", async () => {
    const rendered = await mountLoaded();

    await expect(instance.flush()).resolves.toEqual({
      ok: true,
      updatedAt: "rev-1"
    });
    expect(updateMutate).not.toHaveBeenCalled();
    rendered.unmount();
  });

  it("resolves not-ok with the message when the save is rejected", async () => {
    updateMutate.mockRejectedValue(
      new Error("Invalid input: document.code is required")
    );
    const rendered = await mountLoaded();

    act(() => useJsScriptStore.getState().setCode("js-1", "bad"));
    const result = await instance.flush();

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toMatch(/document\.code/);
    }
    rendered.unmount();
  });

  it("does not launch overlapping saves for concurrent flushes", async () => {
    const rendered = await mountLoaded();

    let resolveSave: (value: { updatedAt: string }) => void = () => {};
    updateMutate.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveSave = resolve as (value: { updatedAt: string }) => void;
        })
    );

    act(() =>
      useJsScriptStore.getState().setCode("js-1", "await output('n', 1)")
    );
    const first = instance.flush();
    const second = instance.flush();
    await act(async () => {
      await Promise.resolve();
      resolveSave(serverScript("rev-2"));
      await Promise.resolve();
    });

    await expect(first).resolves.toEqual({ ok: true, updatedAt: "rev-2" });
    await expect(second).resolves.toEqual({ ok: true, updatedAt: "rev-2" });
    expect(updateMutate).toHaveBeenCalledTimes(1);
    rendered.unmount();
  });

  it("stops answering for a script whose hook unmounted", async () => {
    const rendered = await mountLoaded();
    rendered.unmount();

    await expect(instance.flush()).resolves.toMatchObject({ ok: false });
  });
});

describe("useJsScriptServerSync merge", () => {
  const withCodeAndTests = (
    code: string,
    tests: { name: string }[]
  ): JsScriptDocument => {
    const doc = emptyJsScriptDocument();
    doc.code = code;
    doc.tests = tests as never;
    return { ...doc };
  };

  beforeEach(() => {
    useConflictStore.setState({ byKey: {} });
  });

  afterEach(() => {
    useConflictStore.getState().clear("jsscript:js-1");
  });

  it("merges external set_tests into a dirty body — code kept, no conflict", async () => {
    getQuery.mockResolvedValue({
      ...serverScript("rev-1"),
      document: withCodeAndTests("return 1;", [])
    });
    renderHook(() => useJsScriptServerSync("js-1"));
    await loaded();

    // The user edits the body; the draft is dirty.
    act(() => useJsScriptStore.getState().setCode("js-1", "return 2; // draft"));

    // An agent saved new tests alongside the old code.
    getQuery.mockResolvedValue({
      ...serverScript("rev-9"),
      document: withCodeAndTests("return 1;", [
        { name: "adds-one" }
      ] as never)
    });

    await act(async () => {
      handleDocumentResourceChange("jsscript", {
        event: "updated",
        id: "js-1",
        updatedAt: "rev-9",
        ops: [{ tool: "set_tests", input: {} }]
      });
      await Promise.resolve();
      await Promise.resolve();
    });

    const entry = useJsScriptStore.getState().scripts["js-1"];
    expect(entry?.name).toBe("Saved script");
    expect(entry?.document.code).toBe("return 2; // draft");
    expect(entry?.document.tests).toHaveLength(1);
    expect(entry?.document.tests[0]?.name).toBe("adds-one");
    expect(
      useConflictStore.getState().byKey["jsscript:js-1"]
    ).toBeUndefined();
    // The revision rolled so autosave persists the merged document.
    expect(useJsScriptStore.getState().serverRevisions["js-1"]).toBe("rev-9");
  });

  it("keeps the dirty code and lists one conflict when the body was rewritten", async () => {
    getQuery.mockResolvedValue({
      ...serverScript("rev-1"),
      document: withCodeAndTests("return 1;", [])
    });
    renderHook(() => useJsScriptServerSync("js-1"));
    await loaded();

    act(() => useJsScriptStore.getState().setCode("js-1", "return 2; // draft"));

    getQuery.mockResolvedValue({
      ...serverScript("rev-9"),
      document: withCodeAndTests("return 'agent';", [])
    });

    await act(async () => {
      handleDocumentResourceChange("jsscript", {
        event: "updated",
        id: "js-1",
        updatedAt: "rev-9",
        ops: [{ tool: "set_code", input: {} }]
      });
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(
      useJsScriptStore.getState().scripts["js-1"]?.document.code
    ).toBe("return 2; // draft");
    const conflicts =
      useConflictStore.getState().byKey["jsscript:js-1"]?.conflicts ?? [];
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]).toMatchObject({
      reason: "edited",
      unit: { kind: "field", id: "code" },
      external: "return 'agent';",
      draft: "return 2; // draft"
    });
  });

  it("accepts a whole-document replacement with the server's own name", async () => {
    getQuery.mockResolvedValue({
      ...serverScript("rev-1"),
      document: withCodeAndTests("return 1;", [])
    });
    renderHook(() => useJsScriptServerSync("js-1"));
    await loaded();

    act(() => useJsScriptStore.getState().setCode("js-1", "return 2; // draft"));

    // Another tab saved a rename and a new body, attaching no ops.
    getQuery.mockResolvedValue({
      ...serverScript("rev-9"),
      name: "Renamed elsewhere",
      document: withCodeAndTests("return 'other tab';", [])
    });

    await act(async () => {
      handleDocumentResourceChange("jsscript", {
        event: "updated",
        id: "js-1",
        updatedAt: "rev-9"
      });
      await Promise.resolve();
      await Promise.resolve();
    });

    const conflicts =
      useConflictStore.getState().byKey["jsscript:js-1"]?.conflicts ?? [];
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]?.reason).toBe("replaced");

    act(() =>
      useConflictStore
        .getState()
        .accept("jsscript:js-1", conflicts[0].unit.id)
    );

    const entry = useJsScriptStore.getState().scripts["js-1"];
    // Accept takes the server ENTRY: its rename came with its body.
    expect(entry?.name).toBe("Renamed elsewhere");
    expect(entry?.document.code).toBe("return 'other tab';");
  });

  it.each(["input", "output", "test"] as const)(
    "accepts an external deletion of a locally edited %s as an undoable deletion",
    async (kind) => {
      const document = emptyJsScriptDocument();
      document.inputs = [
        { name: "source", type: "str" },
        { name: "keep", type: "int" }
      ];
      document.outputs = [
        { name: "result", type: "str" },
        { name: "keep", type: "int" }
      ];
      document.tests = [
        { name: "case", inputs: {} },
        { name: "keep", inputs: {} }
      ];
      const response = { ...serverScript("rev-1"), document };
      getQuery.mockResolvedValue(response);
      const rendered = renderHook(() => {
        useJsScriptServerSync("js-1");
        return useConflictStore((state) => state.byKey["jsscript:js-1"]);
      });
      await loaded();

      act(() => {
        const store = useJsScriptStore.getState();
        if (kind === "input") {
          store.setPorts("js-1", {
            inputs: [
              { name: "source", type: "int" },
              { name: "keep", type: "int" }
            ]
          });
        } else if (kind === "output") {
          store.setPorts("js-1", {
            outputs: [
              { name: "result", type: "int" },
              { name: "keep", type: "int" }
            ]
          });
        } else {
          store.setTests("js-1", [
            { name: "case", inputs: { value: 1 } },
            { name: "keep", inputs: {} }
          ]);
        }
      });
      const changed = structuredClone(document);
      if (kind === "input") changed.inputs = [changed.inputs[1]];
      if (kind === "output") changed.outputs = [changed.outputs[1]];
      if (kind === "test") changed.tests = [changed.tests[1]];
      getQuery.mockResolvedValue({ ...response, document: changed, updatedAt: "rev-2" });
      await act(async () => {
        handleDocumentResourceChange("jsscript", {
          event: "updated", id: "js-1", updatedAt: "rev-2",
          ops: [{ tool: kind === "test" ? "set_tests" : "set_ports", input: {} }]
        });
        await Promise.resolve();
        await Promise.resolve();
      });
      await waitFor(() =>
        expect(rendered.result.current?.conflicts).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              unit: expect.objectContaining({
                kind,
                id: kind === "test" ? "case" : kind === "input" ? "source" : "result"
              }),
              external: null
            })
          ])
        )
      );
      const conflict = rendered.result.current?.conflicts.find((item) => item.unit.kind === kind);
      expect(conflict).toBeDefined();
      act(() => useConflictStore.getState().accept("jsscript:js-1", conflict!.unit.id));
      const current = useJsScriptStore.getState().scripts["js-1"]!.document;
      const currentUnits = kind === "input" ? current.inputs : kind === "output" ? current.outputs : current.tests;
      expect(currentUnits.map((unit) => unit.name)).toEqual(["keep"]);
      act(() => useJsScriptStore.getState().undo("js-1"));
      const restored = useJsScriptStore.getState().scripts["js-1"]!.document;
      const restoredUnits = kind === "input" ? restored.inputs : kind === "output" ? restored.outputs : restored.tests;
      expect(restoredUnits.map((unit) => unit.name)).toEqual([kind === "input" ? "source" : kind === "output" ? "result" : "case", "keep"]);
      if (kind === "input") expect(restored.inputs[0]?.type).toBe("int");
      if (kind === "output") expect(restored.outputs[0]?.type).toBe("int");
      if (kind === "test") expect(restored.tests[0]?.inputs).toEqual({ value: 1 });
      rendered.unmount();
    }
  );

  it("rolls the store's CAS token when an unattributed write lands mid-save", async () => {
    let resolveSave: (value: { updatedAt: string }) => void = () => {};
    updateMutate.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveSave = resolve as (value: { updatedAt: string }) => void;
        })
    );

    renderHook(() => useJsScriptServerSync("js-1"));
    await loaded();
    act(() => useJsScriptStore.getState().setCode("js-1", "return 2;"));

    await waitFor(() => expect(updateMutate).toHaveBeenCalledTimes(1), {
      timeout: 3000
    });

    // A no-ops notice arrives while that save is still in flight.
    getQuery.mockResolvedValueOnce(serverScript("rev-42"));
    await act(async () => {
      handleDocumentResourceChange("jsscript", {
        event: "updated",
        id: "js-1",
        updatedAt: "rev-42"
      });
      await Promise.resolve();
    });

    await act(async () => {
      resolveSave(serverScript("rev-2"));
      await Promise.resolve();
    });
    // The foreign notice is drained after the in-flight write settles.
    expect(await instance.flush()).toEqual({ ok: true, updatedAt: "rev-42" });
    expect(updateMutate).toHaveBeenCalledTimes(1);
    expect(useJsScriptStore.getState().scripts["js-1"].document.code).toBe("");
    expect(useConflictStore.getState().byKey["jsscript:js-1"]).toBeUndefined();
  });

  it("saves the merged document with the rolled token after a merge", async () => {
    getQuery.mockResolvedValue({
      ...serverScript("rev-1"),
      document: withCodeAndTests("return 1;", [])
    });
    renderHook(() => useJsScriptServerSync("js-1"));
    await loaded();

    act(() => useJsScriptStore.getState().setCode("js-1", "return 2; // draft"));

    getQuery.mockResolvedValue({
      ...serverScript("rev-9"),
      name: "Renamed elsewhere",
      document: withCodeAndTests("return 1;", [{ name: "adds-one" }] as never)
    });

    await act(async () => {
      handleDocumentResourceChange("jsscript", {
        event: "updated",
        id: "js-1",
        updatedAt: "rev-9",
        ops: [{ tool: "set_tests", input: {} }]
      });
      await Promise.resolve();
      await Promise.resolve();
    });

    await act(async () => {
      await instance.flush();
    });

    expect(updateMutate).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "js-1",
        baseUpdatedAt: "rev-9",
        name: "Renamed elsewhere",
        document: expect.objectContaining({ code: "return 2; // draft" })
      })
    );
  });

  it("ASTRA-WEB-ST-6: routes a background reload through mergeExternal when the user edits while the fetch is in flight", async () => {
    getQuery.mockResolvedValueOnce({
      ...serverScript("rev-1"),
      document: withCodeAndTests("return 1;", [])
    });
    const rendered = renderHook(() => useJsScriptServerSync("js-1"));
    await loaded();

    let resolveReload: (value: ReturnType<typeof serverScript>) => void =
      () => undefined;
    getQuery.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveReload = resolve;
        })
    );

    // Editor is clean when resource_change triggers background reload.
    act(() => {
      handleDocumentResourceChange("jsscript", {
        event: "updated",
        id: "js-1",
        updatedAt: "rev-2"
      });
    });

    // User types while the reload request is still in flight.
    act(() => {
      useJsScriptStore.getState().setCode("js-1", "return 99; // user edit");
    });
    expect(useJsScriptStore.getState().saveStatus["js-1"]).toBe("unsaved");

    // Earlier reload request finishes with server's version.
    await act(async () => {
      resolveReload({
        ...serverScript("rev-2"),
        document: withCodeAndTests("return 1;", [{ name: "remote-test" }] as never)
      });
      await Promise.resolve();
      await Promise.resolve();
    });

    // User's edit must NOT be overwritten; revision rolls and flush persists it.
    expect(useJsScriptStore.getState().scripts["js-1"]?.document.code).toBe(
      "return 99; // user edit"
    );
    expect(useJsScriptStore.getState().serverRevisions["js-1"]).toBe("rev-2");

    await act(async () => {
      await instance.flush();
    });
    expect(updateMutate).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "js-1",
        baseUpdatedAt: "rev-2",
        document: expect.objectContaining({ code: "return 99; // user edit" })
      })
    );
    rendered.unmount();
  });

  it("ASTRA-WEB-ST-6: ignores an earlier reload response superseded by a newer reload", async () => {
    getQuery.mockResolvedValueOnce({
      ...serverScript("rev-1"),
      document: withCodeAndTests("v1", [])
    });
    const rendered = renderHook(() => useJsScriptServerSync("js-1"));
    await loaded();

    let resolveFirst: (value: ReturnType<typeof serverScript>) => void =
      () => undefined;
    let resolveSecond: (value: ReturnType<typeof serverScript>) => void =
      () => undefined;
    getQuery
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFirst = resolve;
          })
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveSecond = resolve;
          })
      );

    act(() => {
      handleDocumentResourceChange("jsscript", {
        event: "updated",
        id: "js-1",
        updatedAt: "rev-2"
      });
      handleDocumentResourceChange("jsscript", {
        event: "updated",
        id: "js-1",
        updatedAt: "rev-3"
      });
    });

    // Newer reload resolves first.
    await act(async () => {
      resolveSecond({
        ...serverScript("rev-3"),
        document: withCodeAndTests("v3", [])
      });
      await Promise.resolve();
    });
    expect(useJsScriptStore.getState().scripts["js-1"]?.document.code).toBe("v3");

    // Older reload resolves late and must be ignored.
    await act(async () => {
      resolveFirst({
        ...serverScript("rev-2"),
        document: withCodeAndTests("v2-stale", [])
      });
      await Promise.resolve();
    });
    expect(useJsScriptStore.getState().scripts["js-1"]?.document.code).toBe("v3");
    expect(useJsScriptStore.getState().serverRevisions["js-1"]).toBe("rev-3");
    rendered.unmount();
  });

  it("ASTRA-R2-WEB-10: ignores an earlier dirty-document mergeExternal response superseded by a newer merge", async () => {
    getQuery.mockResolvedValueOnce({
      ...serverScript("rev-1"),
      name: "Initial",
      document: withCodeAndTests("return 1;", [])
    });
    const rendered = renderHook(() => useJsScriptServerSync("js-1"));
    await loaded();

    // Local dirty edit on code so incoming resource changes route through mergeExternal.
    act(() => {
      useJsScriptStore.getState().setCode("js-1", "return 99; // local");
    });

    let resolveOlderB: (value: ReturnType<typeof serverScript>) => void =
      () => undefined;
    let resolveNewerC: (value: ReturnType<typeof serverScript>) => void =
      () => undefined;
    getQuery
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveOlderB = resolve;
          })
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveNewerC = resolve;
          })
      );

    // Two overlapping external revisions B and C arrive while dirty.
    act(() => {
      handleDocumentResourceChange("jsscript", {
        event: "updated",
        id: "js-1",
        updatedAt: "rev-B",
        ops: [{ tool: "set_name", input: {} }]
      });
      handleDocumentResourceChange("jsscript", {
        event: "updated",
        id: "js-1",
        updatedAt: "rev-C",
        ops: [{ tool: "set_name", input: {} }]
      });
    });

    // Newer revision C resolves first and advances merged name + server revision.
    await act(async () => {
      resolveNewerC({
        ...serverScript("rev-C"),
        name: "Name C",
        document: withCodeAndTests("return 1;", [])
      });
      await Promise.resolve();
    });
    expect(useJsScriptStore.getState().scripts["js-1"]?.name).toBe("Name C");
    expect(useJsScriptStore.getState().serverRevisions["js-1"]).toBe("rev-C");

    // Older revision B resolves late and must NOT regress document or server revision.
    await act(async () => {
      resolveOlderB({
        ...serverScript("rev-B"),
        name: "Stale Name B",
        document: withCodeAndTests("return 1;", [])
      });
      await Promise.resolve();
    });
    expect(useJsScriptStore.getState().scripts["js-1"]?.name).toBe("Name C");
    expect(useJsScriptStore.getState().scripts["js-1"]?.document.code).toBe(
      "return 99; // local"
    );
    expect(useJsScriptStore.getState().serverRevisions["js-1"]).toBe("rev-C");
    rendered.unmount();
  });
});
