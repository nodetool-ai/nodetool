/**
 * What the agent is doing, derived from the canvas thread: the steps of the
 * current turn, one live headline, and the board items each step touches.
 * Pure functions, so the dock and the on-board cursor always agree.
 */

import type { Message, ToolCall } from "../../stores/ApiTypes";
import type { ThreadRuntime } from "../../core/chat/threadRuntime";
import { mediaPredictionLabel } from "../../core/chat/mediaPrediction";
import { stripThoughtContent } from "../../core/chat/thoughtContent";
import { parseThoughtContent } from "../chat/utils/messageUtils";
import { toolCallPhrase } from "../chat/message/toolCallPhrase";
import { parseTag } from "./canvasRemarks";
import type { AgentTurn } from "./CreativeCanvasStore";
import type { CanvasItem } from "./types";

export interface AgentStep {
  id: string;
  label: string;
  status: "running" | "done" | "error";
  /** Board items the call read or made, for the cursor and click-to-find. */
  itemIds: string[];
}

export interface AgentActivity {
  thinkingText: string;
  isThinkingOpen: boolean;
  steps: AgentStep[];
  replyText: string;
}

const EMPTY_ACTIVITY: AgentActivity = {
  thinkingText: "",
  isThinkingOpen: false,
  steps: [],
  replyText: ""
};

type Args = Record<string, unknown>;

const isRecord = (value: unknown): value is Args =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const count = (value: unknown): number => (Array.isArray(value) ? value.length : 1);

const plural = (n: number, noun: string): string =>
  n === 1 ? `1 ${noun}` : `${n} ${noun}s`;

const quoted = (value: unknown): string =>
  typeof value === "string" && value.trim() ? ` “${value.trim()}”` : "";

/** MCP providers prefix tool names (`mcp__nodetool__ui_canvas_draw`). */
export const bareToolName = (name: string): string => name.split("__").pop() ?? name;

/** `[running, finished]` wording for the tools a canvas turn uses most. */
const PHRASES: Record<string, (args: Args) => [string, string]> = {
  ui_canvas_get_state: () => ["Reading the board", "Read the board"],
  ui_canvas_view_items: (a) => {
    if (!Array.isArray(a.item_ids)) {
      return ["Looking at the canvas", "Looked at the canvas"];
    }
    const what = plural(count(a.item_ids), "item");
    return [`Looking at ${what}`, `Looked at ${what}`];
  },
  ui_canvas_export_items: (a) => {
    const what = plural(count(a.item_ids), "image");
    return [`Preparing ${what}`, `Prepared ${what}`];
  },
  ui_canvas_add_images: (a) => {
    const what = `${plural(count(a.images), "image")}${quoted(a.title)}`;
    return [`Placing ${what}`, `Placed ${what}`];
  },
  ui_canvas_add_svg: (a) => [`Drawing diagram${quoted(a.title)}`, `Drew diagram${quoted(a.title)}`],
  ui_canvas_draw: () => ["Marking up the board", "Marked up the board"],
  ui_canvas_add_cards: (a) => {
    const what = `${plural(count(a.cards), "card")}${quoted(a.title)}`;
    return [`Adding ${what}`, `Added ${what}`];
  },
  ui_canvas_add_text: () => ["Writing a note", "Wrote a note"],
  ui_canvas_annotate: () => ["Commenting on an item", "Commented on an item"],
  ui_canvas_connect: () => ["Connecting items", "Connected items"],
  ui_canvas_set_decision: () => ["Recording your choice", "Recorded your choice"],
  ui_canvas_group: (a) => [`Grouping items${quoted(a.title)}`, `Grouped items${quoted(a.title)}`],
  ui_canvas_simulate: () => ["Laying out a preview", "Laid out a preview"],
  ui_canvas_focus: () => ["Pointing at items", "Pointed at items"],
  ui_canvas_remove_items: (a) => {
    const what = plural(count(a.item_ids), "item");
    return [`Removing ${what}`, `Removed ${what}`];
  },
  generate_image: () => ["Generating an image", "Generated an image"],
  create_image: () => ["Generating an image", "Generated an image"],
  edit_image: () => ["Editing an image", "Edited an image"],
  generate_video: () => ["Generating a video", "Generated a video"],
  view_image: () => ["Looking at an image", "Looked at an image"],
  todo_write: () => ["Updating the plan", "Updated the plan"]
};

export const canvasCallLabel = (name: string, args: unknown, running: boolean): string | null => {
  const phrase = PHRASES[bareToolName(name)];
  if (!phrase) {
    return null;
  }
  const [present, past] = phrase(isRecord(args) ? args : {});
  return running ? present : past;
};

const stepLabel = (call: ToolCall, running: boolean): string => {
  const known = canvasCallLabel(call.name ?? "", call.args, running);
  if (known) {
    return known;
  }
  if (typeof call.message === "string" && call.message.trim()) {
    return call.message.trim();
  }
  const { label, detail } = toolCallPhrase({ ...call, name: bareToolName(call.name ?? "") });
  return detail ? `${label} · ${detail}` : label;
};

const textOf = (content: Message["content"]): string => {
  if (typeof content === "string") {
    return content;
  }
  return Array.isArray(content)
    ? content.map((part) => (part.type === "text" ? part.text : "")).filter(Boolean).join("\n")
    : "";
};

const parseResult = (message: Message): unknown => {
  const raw = textOf(message.content).trim();
  if (!raw.startsWith("{")) {
    return null;
  }
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
};

const isErrorResult = (result: unknown): boolean =>
  isRecord(result) &&
  (result.ok === false || (typeof result.error === "string" && result.error.length > 0));

const MAX_STRINGS = 200;

/** Fields a person reads: a "3" in them is a word, not an item number. */
const PROSE_KEYS = new Set([
  "text", "content", "label", "title", "caption", "prompt", "reason", "role", "note"
]);

const collectStrings = (value: unknown, into: Set<string>): void => {
  if (into.size >= MAX_STRINGS) {
    return;
  }
  if (typeof value === "string") {
    // Ids and locators are short; prose, markup and data URIs are not ids.
    if (value.length <= 80) {
      into.add(value.replace(/^[a-z]+:\/\//i, "").replace(/\.[a-z0-9]+$/i, ""));
    }
  } else if (Array.isArray(value)) {
    value.forEach((entry) => collectStrings(entry, into));
  } else if (isRecord(value)) {
    for (const [key, entry] of Object.entries(value)) {
      if (!(PROSE_KEYS.has(key) && typeof entry === "string" && parseTag(entry) !== null)) {
        collectStrings(entry, into);
      }
    }
  }
};

const SHORT_ID_LENGTH = 12;

/** Every id by which a tool can name this item: its own, or what it links to. */
const identities = (item: CanvasItem): string[] => {
  switch (item.type) {
    case "image":
      return item.assetId ? [item.id, item.assetId] : [item.id];
    case "linked":
      return item.shotId ? [item.id, item.shotId] : [item.id, item.refId];
    case "storyboard-shot":
      return [item.id, item.shotId];
    case "take":
      return item.assetId ? [item.id, item.assetId] : [item.id];
    case "storyboard-strip":
      return item.sceneId ? [item.id, item.storyboardId, item.sceneId] : [item.id, item.storyboardId];
    default:
      return [item.id];
  }
};

/**
 * The board items a tool payload names, by item id or by the linked resource
 * it edits, so `edit_storyboard` points at the strip that shows that board.
 */
export const itemsNamedIn = (
  payload: unknown,
  items: CanvasItem[],
  tags: Record<string, number> = {}
): string[] => {
  const named = new Set<string>();
  collectStrings(payload, named);
  if (named.size === 0) {
    return [];
  }
  const numbers = new Set([...named].map(parseTag));
  const matches = items.filter(
    (item) =>
      (tags[item.id] !== undefined && numbers.has(tags[item.id])) ||
      identities(item).some(
        (id) => named.has(id) || (id.length === 32 && named.has(id.slice(0, SHORT_ID_LENGTH)))
      )
  );
  // A call that names a shot also names its board; the shot is where work happens.
  const shots = matches.filter((item) => item.type === "storyboard-shot");
  const kept =
    shots.length > 0 ? matches.filter((item) => item.type !== "storyboard-strip") : matches;
  return kept.map((item) => item.id);
};

/** The steps, thought and reply since the last user message. */
export const deriveActivity = (
  messages: Message[] | undefined,
  isRunning: boolean,
  items: CanvasItem[],
  tags: Record<string, number> = {}
): AgentActivity => {
  if (!messages || messages.length === 0) {
    return EMPTY_ACTIVITY;
  }
  let start = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === "user") {
      start = i + 1;
      break;
    }
  }
  const turn = messages.slice(start);

  const results = new Map<string, unknown>();
  for (const message of turn) {
    if (message.role === "tool" && message.tool_call_id) {
      results.set(String(message.tool_call_id), parseResult(message));
    }
  }

  const activity: AgentActivity = { ...EMPTY_ACTIVITY, steps: [] };
  turn.forEach((message, messageIndex) => {
    if (message.role !== "assistant") {
      return;
    }
    const raw = textOf(message.content);
    const thought = parseThoughtContent(raw);
    activity.isThinkingOpen = false;
    if (thought?.thoughtContent.trim()) {
      activity.thinkingText = thought.thoughtContent.trim();
      activity.isThinkingOpen = isRunning && !thought.hasClosingTag;
    }
    const reply = stripThoughtContent(raw).trim();
    if (reply) {
      activity.replyText = reply;
    }
    (message.tool_calls ?? []).forEach((call, callIndex) => {
      const id = call.id ? String(call.id) : `${messageIndex}-${callIndex}`;
      const finished = results.has(id) || !isRunning;
      const result = results.get(id);
      const status = isErrorResult(result) ? "error" : finished ? "done" : "running";
      // A call's result names what it made; its arguments name what it read.
      const made = itemsNamedIn(result, items, tags);
      activity.steps.push({
        id,
        label: stepLabel(call, status === "running"),
        status,
        itemIds: made.length > 0 ? made : itemsNamedIn(call.args, items, tags)
      });
    });
  });
  return activity;
};

/** `Executing ui_canvas_draw` is what the protocol says, not what a person reads. */
const readableStatus = (status: string | null): string | null => {
  if (!status) {
    return null;
  }
  const call = /^Executing (\S+)$/.exec(status);
  return call ? canvasCallLabel(call[1], null, true) : status;
};

export interface HeadlineInput {
  turn: AgentTurn | null;
  runtime: Pick<ThreadRuntime, "status" | "statusMessage" | "activePredictions">;
  activity: AgentActivity;
  needsInput: boolean;
}

/** The one line that says what is happening right now. */
export const agentHeadline = ({ turn, runtime, activity, needsInput }: HeadlineInput): string => {
  if (needsInput) {
    return "Waiting for you";
  }
  if (runtime.status === "stopping") {
    return "Stopping…";
  }
  if (turn?.phase === "sending") {
    return "Sending…";
  }
  const predictions = runtime.activePredictions ?? [];
  if (predictions.length > 0) {
    const label = mediaPredictionLabel(predictions[0].capability);
    return predictions.length > 1 ? `${label} · ${predictions.length} running` : label;
  }
  const running = [...activity.steps].reverse().find((step) => step.status === "running");
  if (running) {
    return running.label;
  }
  return readableStatus(runtime.statusMessage) ?? "Thinking…";
};

/** The newest line of the thought stream: enough to see it move. */
export const latestThought = (text: string): string => {
  const lines = text.split("\n").map((line) => line.replace(/^[#*\-\s]+|\*+$/g, "").trim());
  return lines.filter(Boolean).pop() ?? "";
};
