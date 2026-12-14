import { buildUiContext, resolveUiContext } from "../uiContext";
import { useWorkspaceTabsStore } from "../../../stores/WorkspaceTabsStore";

describe("buildUiContext", () => {
  beforeEach(() => {
    useWorkspaceTabsStore.setState({
      tabs: [],
      activeTabId: null
    } as Partial<ReturnType<typeof useWorkspaceTabsStore.getState>>);
  });

  it("returns null when nothing is open and no source is given", () => {
    expect(buildUiContext()).toBeNull();
  });

  it("keeps a typed run reference even when no document is open", () => {
    const run = { run_id: "a".repeat(32), span_id: "b".repeat(16) };
    expect(buildUiContext({ run })).toMatchObject({ run, open: [], focused: null });
  });

  it("still emits a source when no document is open", () => {
    expect(buildUiContext({ source: "model3d_assistant" })).toEqual({
      focused: null,
      open: [],
      selection: null,
      source: "model3d_assistant"
    });
  });

  it("uses an explicit focused document and selection", () => {
    const ctx = buildUiContext({
      source: "sketch_assistant",
      focused: { type: "sketch", id: "sk-1", title: "Fox" },
      selection: { layer_ids: ["layer-2"] }
    });
    expect(ctx?.focused).toEqual({
      type: "sketch",
      id: "sk-1",
      title: "Fox"
    });
    expect(ctx?.open).toContainEqual({
      type: "sketch",
      id: "sk-1",
      title: "Fox"
    });
    expect(ctx?.selection?.layer_ids).toEqual(["layer-2"]);
    expect(ctx?.source).toBe("sketch_assistant");
  });

  it("forwards documentEditMode as document_edit_mode when set", () => {
    expect(
      buildUiContext({
        focused: { type: "document", id: "doc-1" },
        documentEditMode: "staged"
      })?.document_edit_mode
    ).toBe("staged");

    expect(
      buildUiContext({
        focused: { type: "document", id: "doc-1" },
        documentEditMode: "direct"
      })?.document_edit_mode
    ).toBe("direct");

    const omitted = buildUiContext({
      focused: { type: "document", id: "doc-1" },
      documentEditMode: null
    });
    expect(omitted?.document_edit_mode).toBeUndefined();
  });

  it("includes open entity workspace tabs in ui_context", () => {
    useWorkspaceTabsStore.setState({
      tabs: [
        {
          id: "entity:ent-1",
          type: "entity",
          ref: "ent-1",
          mode: "edit",
          title: "Marta"
        }
      ],
      activeTabId: "entity:ent-1"
    } as Partial<ReturnType<typeof useWorkspaceTabsStore.getState>>);

    const ctx = buildUiContext({ source: "entity_assistant" });
    expect(ctx?.focused).toEqual({
      type: "entity",
      id: "ent-1",
      title: "Marta"
    });
    expect(ctx?.open).toContainEqual({
      type: "entity",
      id: "ent-1",
      title: "Marta"
    });
  });
});

describe("resolveUiContext", () => {
  beforeEach(() => {
    useWorkspaceTabsStore.setState({
      tabs: [],
      activeTabId: null
    } as Partial<ReturnType<typeof useWorkspaceTabsStore.getState>>);
  });

  it("reads a getter at call time and applies chatSource", () => {
    const ctx = resolveUiContext(
      () => ({
        focused: { type: "timeline", id: "tl-1" },
        selection: { clip_ids: ["c1"] }
      }),
      "timeline_assistant"
    );
    expect(ctx?.source).toBe("timeline_assistant");
    expect(ctx?.focused?.id).toBe("tl-1");
    expect(ctx?.selection?.clip_ids).toEqual(["c1"]);
  });
});
