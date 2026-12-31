// @vitest-environment jsdom
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { createElement, type ReactNode } from "react";
import {
  act,
  cleanup,
  render,
  renderHook,
  waitFor
} from "@testing-library/react";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi
} from "vitest";
import {
  $getRoot,
  $getSelection,
  $isRangeSelection,
  $isTextNode,
  $isElementNode,
  $createTextNode,
  createEditor,
  HISTORIC_TAG,
  type LexicalEditor
} from "lexical";
import {
  createMemoryHost,
  type MemoryHost
} from "@nodetool-ai/editor-host-memory";
import { createEditingInstance } from "@nodetool-ai/editor-kit/liveSession";
import { ThemeNodetool, ThemeRoot } from "@nodetool-ai/ui";
import { DocumentEditor } from "../src/DocumentEditor.js";
import type { DocumentWorkspace } from "../src/useDocumentWorkspace.js";
import {
  DOCUMENT_NODES,
  MarkdownDocumentBinding
} from "../src/markdownBlockCodec.js";
import {
  useMarkdownDocumentSync,
  type MarkdownSourceView
} from "../src/useMarkdownDocumentSync.js";

const id = "0123456789abcdef0123456789abcdef";
// Vite gives jsdom an HTTP asset URL. Serve the published WASM locally.
beforeAll(async () => {
  const manifest = createRequire(resolve("package.json")).resolve(
    "@nodetool-ai/document-cores-wasm/package.json"
  );
  const bytes = await readFile(join(dirname(manifest), "wasm", "extras.wasm"));
  vi.stubGlobal("fetch", async (url: URL) => {
    if (!String(url).includes("extras.wasm")) {
      throw new Error("Unexpected request " + String(url));
    }
    return new Response(bytes);
  });
});
afterAll(() => vi.unstubAllGlobals());
let host: MemoryHost;
function makeHost(text: string) {
  return createMemoryHost({
    documents: [
      {
        id,
        kind: "text-document",
        document: {
          id,
          text,
          name: "notes.md",
          content_type: "text/markdown",
          metadata: { keep: "me" }
        }
      }
    ]
  });
}
afterEach(() => {
  cleanup();
  host?.dispose();
});
function saved() {
  return host.documents.getSnapshot<{
    text: string;
    metadata: { keep: string; document_blocks: { blocks: { id: string }[] } };
  }>({ kind: "text-document", id, userId: host.userId });
}
async function writeOutside(text: string) {
  await act(async () => {
    await host.documents.applyOp({
      kind: "text-document",
      id,
      userId: host.userId,
      expectedRevision: (await saved()).revision,
      op: { op: "replaceText", text },
      mutationId: createEditingInstance(),
      editingInstance: createEditingInstance()
    });
  });
}
let nextId = 0;
const newEditor = () =>
  createEditor({
    namespace: "test",
    nodes: [...DOCUMENT_NODES],
    onError: (error) => {
      throw error;
    }
  });

const setText = (editor: LexicalEditor, index: number, text: string) => {
  act(() =>
    editor.update(
      () => {
        const node = $getRoot().getChildren()[index];
        if ($isElementNode(node)) {
          node.clear();
          node.append($createTextNode(text));
        }
      },
      { discrete: true }
    )
  );
};

async function mount(
  text: string,
  options: { reopen?: boolean; disconnected?: boolean } = {}
) {
  if (!options.reopen) {
    host = makeHost(text);
  }
  const editor = newEditor();
  const binding = new MarkdownDocumentBinding(createEditingInstance);
  const sourceView = { current: null };
  const root = options.disconnected
    ? {
        ...host,
        documents: { ...host.documents, subscribe: () => () => {} }
      }
    : host;
  const rendered = renderHook(() =>
    useMarkdownDocumentSync(root, id, editor, binding, sourceView)
  );
  await waitFor(() => {
    if (host.errors.length) {
      throw host.errors[0].error;
    }
    expect(rendered.result.current.loadState).toBe("ready");
  });
  return { editor, binding, rendered };
}

it("drains the prior host's queued Markdown draft without reading a new host's document", async () => {
  host = makeHost("First host");
  const second = makeHost("Second host");
  const confirmed = vi.fn();
  const renderedBySecond: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const write = host.documents.applyOp;
  const delayed = vi
    .spyOn(host.documents, "applyOp")
    .mockImplementationOnce(async (request) => {
      await gate;
      return write(request);
    });
  let workspace!: DocumentWorkspace;
  const page = (owner: MemoryHost) =>
    createElement(DocumentEditor, {
      host: owner,
      documentId: id,
      onConfirmed: owner === second ? confirmed : undefined,
      slots: {
        layout(current) {
          workspace = current;
          if (owner === second) {
            renderedBySecond.push(current.sync.getSource());
          }
          return null;
        }
      }
    });
  const view = render(page(host), {
    wrapper: ({ children }: { children: ReactNode }) =>
      createElement(ThemeRoot, { theme: ThemeNodetool }, children)
  });
  try {
    await waitFor(() => expect(workspace.sync.loadState).toBe("ready"));
    act(() => workspace.sync.applySource("First draft"));
    let writing!: Promise<void>;
    act(() => {
      writing = workspace.flushDraft();
    });
    await waitFor(() => expect(delayed).toHaveBeenCalledOnce());
    act(() => workspace.sync.applySource("Final draft"));
    view.rerender(page(second));
    await waitFor(() => expect(workspace.sync.getSource()).toBe("Second host"));
    await act(async () => {
      release();
      await writing;
    });
    await waitFor(async () =>
      expect((await saved()).document.text).toBe("Final draft")
    );
    expect(
      renderedBySecond.every((source) => !source || source === "Second host")
    ).toBe(true);
    expect(confirmed).toHaveBeenCalledOnce();
    expect(confirmed.mock.calls[0][0].document.text).toBe("Second host");
  } finally {
    release();
    view.unmount();
    second.dispose();
  }
});

describe("useMarkdownDocumentSync", () => {
  it("writes only the edited block against the loaded revision", async () => {
    const source =
      "# Title\n\nFirst  paragraph with *odd*   spacing.\n\nSecond.\n";
    const { editor, rendered } = await mount(source);
    setText(editor, 2, "Second, edited.");
    await act(() => rendered.result.current.flush());
    const snapshot = await saved();
    expect(snapshot.revision).toBe(1);
    expect(snapshot.document.text).toBe(
      source.replace("Second.", "Second, edited.")
    );
    expect(snapshot.document.metadata.keep).toBe("me");
    expect(snapshot.document.metadata.document_blocks.blocks).toHaveLength(3);
  });

  it("does not write a document nobody edited", async () => {
    const { rendered } = await mount("Untouched *text*\n");
    await act(() => rendered.result.current.flush());
    rendered.unmount();
    expect((await saved()).revision).toBe(0);
  });

  it("retains a cursor in a surviving block after an outside change", async () => {
    const { editor, rendered } = await mount("alpha\n\nbeta\n");
    act(() =>
      editor.update(
        () => {
          const first = $getRoot().getFirstDescendant();
          if ($isTextNode(first)) {
            first.select(2, 2);
          }
        },
        { discrete: true }
      )
    );
    await writeOutside("alpha\n\nbeta by agent\n");
    await waitFor(() =>
      expect(rendered.result.current.status).toBe("reloaded")
    );
    editor.getEditorState().read(() => {
      const selection = $getSelection();
      expect($isRangeSelection(selection) && selection.anchor.offset).toBe(2);
    });
  });

  it("keeps block ids across sessions through the asset metadata", async () => {
    const first = await mount("one\n\ntwo\n");
    setText(first.editor, 1, "TWO");
    await act(() => first.rendered.result.current.flush());
    const savedIds = (
      await saved()
    ).document.metadata.document_blocks.blocks.map((block) => block.id);
    first.rendered.unmount();

    const second = await mount("", { reopen: true });
    const ids = second.binding
      .serialize(second.editor.getEditorState())
      .blocks.map((block) => block.id);
    expect(ids).toEqual(savedIds);
    second.rendered.unmount();
  });

  it("reloads an outside write into a clean editor, keeping unchanged ids", async () => {
    const { editor, binding, rendered } = await mount("alpha\n\nbeta\n");
    const before = binding
      .serialize(editor.getEditorState())
      .blocks.map((block) => block.id);

    await writeOutside("alpha\n\nbeta changed\n\ngamma\n");

    await waitFor(() =>
      expect(rendered.result.current.status).toBe("reloaded")
    );

    const after = binding.serialize(editor.getEditorState());
    expect(after.blocks.map((block) => block.text)).toEqual([
      "alpha",
      "beta changed",
      "gamma"
    ]);
    expect(after.blocks[0].id).toBe(before[0]);
    expect(after.blocks[1].id).toBe(before[1]);
    rendered.unmount();
  });

  it("merges an outside write into a dirty draft and lists a refused block", async () => {
    const { editor, rendered } = await mount("alpha\n\nbeta\n\ngamma\n");
    setText(editor, 0, "alpha by me");
    setText(editor, 1, "beta by me");

    await writeOutside("alpha\n\nbeta by agent\n\ngamma by agent\n");

    await waitFor(() =>
      expect(rendered.result.current.conflicts.conflicts).toHaveLength(1)
    );

    await act(() => rendered.result.current.flush());
    const winner = await saved();
    // The draft wins the block both changed; the agent's other edit lands.
    expect(winner.document.text).toBe(
      "alpha by me\n\nbeta by me\n\ngamma by agent\n"
    );
    expect(winner.revision).toBe(2);
    const conflict = rendered.result.current.conflicts.conflicts[0];
    act(() => rendered.result.current.conflicts.onAccept(conflict.unitId));
    await act(() => rendered.result.current.flush());
    expect((await saved()).document.text).toContain("beta by agent");
    rendered.unmount();
  });

  it("recovers from a stale revision by merging before it saves", async () => {
    const { editor, rendered } = await mount("alpha\n\nbeta\n", {
      disconnected: true
    });
    setText(editor, 0, "alpha by me");
    // The outside write lands without a notice reaching this tab.
    await writeOutside("alpha\n\nbeta by agent\n");

    await act(() => rendered.result.current.flush());
    expect((await saved()).document.text).toBe(
      "alpha by me\n\nbeta by agent\n"
    );
    rendered.unmount();
  });

  it("marks the blocks an outside write changed and reverts one as a user edit", async () => {
    const { editor, binding, rendered } = await mount("alpha\n\nbeta\n");
    await writeOutside("alpha\n\nbeta by agent\n\nnew block\n");

    await waitFor(() =>
      expect(rendered.result.current.changes).toHaveLength(2)
    );
    const kinds = rendered.result.current.changes
      .map((change) => change.kind)
      .sort();
    expect(kinds).toEqual(["inserted", "modified"]);

    const modified = rendered.result.current.changes.find(
      (change) => change.kind === "modified"
    );
    act(() => rendered.result.current.revertChange(modified!.blockId));
    expect(
      binding
        .serialize(editor.getEditorState())
        .blocks.map((block) => block.text)
    ).toEqual(["alpha", "beta", "new block"]);
    expect(rendered.result.current.changes).toHaveLength(1);
    await act(() => rendered.result.current.flush());
    expect((await saved()).document.text).toBe("alpha\n\nbeta\n\nnew block\n");
    rendered.unmount();
  });

  it("takes a version restore without marks", async () => {
    const { rendered } = await mount("alpha\n");
    act(() => rendered.result.current.expectOwnWrite());
    await writeOutside("restored\n");

    await waitFor(() =>
      expect(rendered.result.current.status).toBe("reloaded")
    );
    expect(rendered.result.current.changes).toEqual([]);
    rendered.unmount();
  });

  it("marks the next outside write when a pending own write is cancelled", async () => {
    const { rendered } = await mount("alpha\n\nbeta\n");
    act(() => {
      rendered.result.current.expectOwnWrite();
      rendered.result.current.cancelOwnWrite();
    });
    await writeOutside("alpha\n\nbeta changed outside\n");

    await waitFor(() =>
      expect(rendered.result.current.status).toBe("reloaded")
    );
    expect(rendered.result.current.changes).toHaveLength(1);
    expect(rendered.result.current.changes[0].kind).toBe("modified");
    rendered.unmount();
  });

  it("keeps the identity of its functions across renders", async () => {
    const { rendered } = await mount("alpha\n");
    const first = rendered.result.current;
    rendered.rerender();
    const second = rendered.result.current;
    expect(second.flush).toBe(first.flush);
    expect(second.applySource).toBe(first.applySource);
    expect(second.getSource).toBe(first.getSource);
    expect(second.revertChange).toBe(first.revertChange);
    expect(second.dismissChanges).toBe(first.dismissChanges);
    rendered.unmount();
  });

  /** Mount with a source view that holds its own copy of the text, as Monaco does. */
  const mountWithSourceView = async (text: string) => {
    host = makeHost(text);
    const editor = newEditor();
    const binding = new MarkdownDocumentBinding(() => `new-${++nextId}`);
    const view = { shown: "", pending: null as string | null };
    const sourceView: { current: MarkdownSourceView | null } = {
      current: null
    };
    const rendered = renderHook(() =>
      useMarkdownDocumentSync(host, id, editor, binding, sourceView)
    );
    sourceView.current = {
      flushPending: () => {
        if (view.pending !== null) {
          rendered.result.current.applySource(view.pending);
          view.pending = null;
        }
      },
      refresh: () => {
        view.shown = rendered.result.current.getSource();
      }
    };
    await waitFor(() =>
      expect(rendered.result.current.loadState).toBe("ready")
    );
    view.shown = rendered.result.current.getSource();
    /** Type in the source view; the text is applied on the next flush. */
    const type = (next: string) => {
      view.shown = next;
      view.pending = next;
    };
    return { editor, rendered, view, type, sourceView };
  };

  it("shows an outside write in the source view, so typing there keeps it", async () => {
    const { rendered, view, type, sourceView } =
      await mountWithSourceView("alpha\n\nbeta\n");
    await writeOutside("alpha\n\nbeta by agent\n");

    await waitFor(() =>
      expect(rendered.result.current.status).toBe("reloaded")
    );
    expect(view.shown).toBe("alpha\n\nbeta by agent\n");

    // One keystroke in the source view applies the whole buffer it shows.
    type(view.shown.replace("alpha", "alpha by me"));
    act(() => sourceView.current?.flushPending());
    await act(() => rendered.result.current.flush());
    expect((await saved()).document.text).toBe(
      "alpha by me\n\nbeta by agent\n"
    );
    rendered.unmount();
  });

  it("merges text still pending in the source view with an outside write", async () => {
    const { rendered, view, type } =
      await mountWithSourceView("alpha\n\nbeta\n");
    type("alpha by me\n\nbeta\n");
    await writeOutside("alpha\n\nbeta by agent\n");

    await waitFor(() =>
      expect(view.shown).toBe("alpha by me\n\nbeta by agent\n")
    );
    await act(() => rendered.result.current.flush());
    expect((await saved()).document.text).toBe(
      "alpha by me\n\nbeta by agent\n"
    );
    rendered.unmount();
  });

  it("saves text still pending in the source view when the tab closes", async () => {
    const { rendered, type } = await mountWithSourceView("alpha\n");
    type("alpha by me\n");
    rendered.unmount();
    await waitFor(async () =>
      expect((await saved()).document.text).toBe("alpha by me\n")
    );
  });

  it("merges the last draft when the save on close meets an outside write", async () => {
    const { editor, rendered } = await mount("alpha\n\nbeta\n", {
      disconnected: true
    });
    setText(editor, 0, "alpha by me");
    // The outside write lands without a notice reaching this tab.
    await writeOutside("alpha\n\nbeta by agent\n");
    rendered.unmount();
    await waitFor(async () =>
      expect((await saved()).document.text).toBe(
        "alpha by me\n\nbeta by agent\n"
      )
    );
  });

  it("keeps untouched blocks byte for byte when a revert is undone", async () => {
    const source =
      "* star item\n* other\n\nbeta\n\n- [X] done\n\n1. one\n1. two\n";
    const { editor, rendered } = await mount(source);
    const agent = source.replace("beta", "beta by agent");
    await writeOutside(agent);

    await waitFor(() =>
      expect(rendered.result.current.changes).toHaveLength(1)
    );

    const before = editor.getEditorState();
    act(() =>
      rendered.result.current.revertChange(
        rendered.result.current.changes[0].blockId
      )
    );
    await act(() => rendered.result.current.flush());
    expect((await saved()).document.text).toBe(source);

    // Undo puts the agent's block back; nothing else may change.
    act(() => editor.setEditorState(before, { tag: HISTORIC_TAG }));
    await act(() => rendered.result.current.flush());
    expect((await saved()).document.text).toBe(agent);
    rendered.unmount();
  });
});
