import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";

import type { Message } from "../../../stores/ApiTypes";
import { DEFAULT_THREAD_RUNTIME } from "../../../core/chat/threadRuntime";
import { agentHeadline, deriveActivity, itemsNamedIn } from "../agentActivity";
import { FRESH_MS, withAgentPresence } from "../agentPresence";
import { createCanvasAgentHandler } from "../canvasAgentBridge";
import { createCreativeCanvasStore, emptyDocument } from "../CreativeCanvasStore";
import type { CanvasItem, NoteItem } from "../types";

const hex = (seed: string): string => seed.repeat(32).slice(0, 32);

const note = (id: string, x = 0): NoteItem => ({
  id, type: "note", x, y: 0, width: 200, height: 120, content: "n", createdBy: "user"
});

const shotItem: CanvasItem = {
  id: hex("c"), type: "storyboard-shot", storyboardId: hex("d"), shotId: "shot-3", stripId: hex("e"),
  x: 0, y: 0, width: 10, height: 10, createdBy: "user"
};
const stripItem: CanvasItem = {
  id: hex("e"), type: "storyboard-strip", storyboardId: hex("d"),
  x: 0, y: 0, width: 10, height: 10, createdBy: "user"
};

const makeStore = (items: CanvasItem[] = []) =>
  createCreativeCanvasStore({ ...emptyDocument("canvas"), items });

const makeAgent = (store: ReturnType<typeof makeStore>, fitToItems = jest.fn()) =>
  withAgentPresence(
    store,
    createCanvasAgentHandler(store, { fitToItems, viewportCenter: () => ({ x: 0, y: 0 }) })
  );

const messages = (...list: Partial<Message>[]): Message[] => list as Message[];

describe("agent turns", () => {
  it("starts at the selection in the same tick as the send", () => {
    const store = makeStore([note("a")]);
    store.getState().setSelection(["a"]);
    store.getState().sendToAgent("full prompt", "typed");
    expect(store.getState().agentTurn).toMatchObject({ phase: "sending", display: "typed" });
    expect(store.getState().agentTargetIds).toEqual(["a"]);
  });

  it("queues later requests and runs them in order, losing none", () => {
    const store = makeStore();
    for (const text of ["one", "two", "three"]) {
      store.getState().sendToAgent(text);
    }
    expect(store.getState().agentTurn?.prompt).toBe("one");
    store.getState().finishAgentTurn();
    expect(store.getState().agentTurn).toMatchObject({ prompt: "two", phase: "sending" });
    store.getState().finishAgentTurn();
    expect(store.getState().agentTurn?.prompt).toBe("three");
    store.getState().finishAgentTurn();
    expect(store.getState().agentTurn).toBeNull();
  });

  it("gives every unsent text back when the send fails", () => {
    const store = makeStore();
    store.getState().sendToAgent("one + ids", "one");
    store.getState().sendToAgent("two");
    store.getState().setAgentDraft("half typed");
    store.getState().failAgentTurn(store.getState().agentTurn!.id, "offline");
    expect(store.getState()).toMatchObject({
      agentTurn: null,
      agentQueue: [],
      agentSendError: "offline",
      agentDraft: "one\ntwo\nhalf typed"
    });
  });
});

describe("agent presence", () => {
  beforeEach(() => { jest.useFakeTimers(); });
  afterEach(() => { jest.useRealTimers(); });

  it("marks and points at the items a call creates, then lets them settle", () => {
    const store = makeStore([note("a")]);
    const { item_ids } = makeAgent(store).addCards({
      cards: [{ content: "1" }, { content: "2" }],
      placement: { beside: ["a"] }
    });
    expect(store.getState().freshItems).toEqual({ [item_ids[0]]: 0, [item_ids[1]]: 1 });
    expect(store.getState().agentTargetIds).toEqual(item_ids);
    jest.advanceTimersByTime(FRESH_MS);
    expect(store.getState().freshItems).toEqual({});
  });

  it("keeps the person's selection and open composer when it focuses or groups", () => {
    const store = makeStore([note("a"), note("b", 400), note("c", 800)]);
    store.getState().setSelection(["a"]);
    store.getState().setComposerOpen(true);
    const agent = makeAgent(store);
    agent.focus(["b"]);
    const frameId = agent.group({ itemIds: ["b", "c"], title: "G" });
    expect(store.getState().items.find((item) => item.id === frameId)?.type).toBe("frame");
    expect(store.getState().selectedIds).toEqual(["a"]);
    expect(store.getState().composerOpen).toBe(true);
  });

  it("moves the view on focus only while the person lets it follow", () => {
    const store = makeStore([note("a")]);
    const fit = jest.fn();
    const agent = makeAgent(store, fit);
    agent.focus(["a"]);
    store.getState().setFollowAgent(false);
    agent.focus(["a"]);
    expect(fit).toHaveBeenCalledTimes(1);
    expect(store.getState().agentTargetIds).toEqual(["a"]);
  });
});

describe("itemsNamedIn", () => {
  const items = [note(hex("a")), shotItem, stripItem];

  it("matches full ids, exact 12-character prefixes, and nothing looser", () => {
    expect(itemsNamedIn({ item_ids: [hex("a")] }, items)).toEqual([hex("a")]);
    expect(itemsNamedIn({ target: hex("a").slice(0, 12) }, items)).toEqual([hex("a")]);
    expect(itemsNamedIn({ target: hex("a").slice(0, 11) }, items)).toEqual([]);
  });

  it("finds a storyboard by board id, and the shot over its strip", () => {
    expect(itemsNamedIn({ storyboard_id: hex("d") }, [stripItem])).toEqual([stripItem.id]);
    expect(itemsNamedIn({ storyboard_id: hex("d"), shot_id: "shot-3" }, items)).toEqual([shotItem.id]);
  });
});

describe("activity", () => {
  const call = (id: string, name: string, args: Record<string, unknown> = {}) => ({ id, name, args });

  it("reads only the current turn and links steps to what they made", () => {
    const items = [note(hex("a"))];
    const activity = deriveActivity(
      messages(
        { role: "user", content: "old" },
        { role: "assistant", content: "old reply" },
        { role: "user", content: "new" },
        {
          role: "assistant",
          content: "",
          tool_calls: [
            call("1", "mcp__nodetool__ui_canvas_add_cards", { cards: [1, 2, 3], title: "Beats" }),
            call("2", "ui_canvas_draw")
          ] as Message["tool_calls"]
        },
        { role: "tool", tool_call_id: "1", content: JSON.stringify({ ok: true, item_ids: [hex("a").slice(0, 12)] }) }
      ),
      true,
      items
    );
    expect(activity.replyText).toBe("");
    expect(activity.steps).toEqual([
      { id: "1", label: "Added 3 cards “Beats”", status: "done", itemIds: [hex("a")] },
      { id: "2", label: "Marking up the board", status: "running", itemIds: [] }
    ]);
  });

  it("never shows a raw tool name in the headline", () => {
    const base = { turn: null, needsInput: false, activity: deriveActivity(undefined, true, []) };
    const runtime = { ...DEFAULT_THREAD_RUNTIME, status: "streaming" as const };
    expect(agentHeadline({ ...base, runtime })).toBe("Thinking…");
    expect(
      agentHeadline({ ...base, runtime: { ...runtime, statusMessage: "Executing ui_canvas_draw" } })
    ).toBe("Marking up the board");
    expect(
      agentHeadline({ ...base, needsInput: true, runtime: { ...runtime, statusMessage: "x" } })
    ).toBe("Waiting for you");
  });
});
