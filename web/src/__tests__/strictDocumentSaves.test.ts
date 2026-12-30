/**
 * Every web sender of a document save builds the payload from its store with
 * the sender's own builder, and the server's strict save check accepts it.
 * The server refuses a key its schema does not declare (UNKNOWN_FIELDS), so a
 * UI-only field that reaches the payload fails the save.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "@jest/globals";
import { makeClip } from "@nodetool-ai/timeline";
import type { TimelineSequence } from "@nodetool-ai/timeline";
import * as timelineChecks from "@nodetool-ai/protocol/schema-checks/timeline.js";
import * as sketchChecks from "@nodetool-ai/protocol/schema-checks/sketch.js";
import * as storyboardChecks from "@nodetool-ai/protocol/schema-checks/storyboards.js";
import * as scriptChecks from "@nodetool-ai/protocol/schema-checks/scripts.js";
import * as workflowChecks from "@nodetool-ai/protocol/schema-checks/workflows.js";
import { patchJsScriptInput } from "@nodetool-ai/protocol/api-schemas/js-scripts.js";
import { patchApplicationInput } from "@nodetool-ai/protocol/api-schemas/applications.js";
import { createTimelineStore } from "../editor_host/timeline/TimelineStore";
import { buildTimelineDocumentPayload } from "@nodetool-ai/timeline-editor/hooks/timelineDocumentPayload";
import { createSketchStore } from "../editor_host/sketch/stores/SketchInstance";
import {
  stripHistoryCanvasSnapshots,
  toPersistedSketchEditorState
} from "@nodetool-ai/sketch-editor/session";
import {
  boardToDocument,
  responseToBoard
} from "../editor_host/storyboard/useStoryboardServerSync";
import { buildTimelineDocument } from "../editor_host/storyboard/assembleTimeline";
import { mergeIntoSequence, stampBoardProvenance } from "../lib/assembledSequenceMerge";
import { scriptToDocument } from "../editor_host/script/useScriptServerSync";
import { useScriptStore } from "../editor_host/script/ScriptStore";
import { parseApplicationDocument } from "../components/appbuilder/appData";
import { reactFlowNodeToGraphNode } from "../stores/reactFlowNodeToGraphNode";
import { reactFlowEdgeToGraphEdge } from "../stores/reactFlowEdgeToGraphEdge";

const EXAMPLES = join(__dirname, "../../../packages/base-nodes/nodetool/examples");

function examples(kind: string): Array<[string, Record<string, unknown>]> {
  const dir = join(EXAMPLES, kind);
  return readdirSync(dir)
    .filter((name) => name.endsWith(".json"))
    .map((name) => [name, JSON.parse(readFileSync(join(dir, name), "utf8"))]);
}

/** The paths of the issues, so a failure names the refused fields. */
function issuesOf(result: { success: boolean; error?: { issues: unknown[] } }): unknown[] {
  return result.success ? [] : (result.error?.issues ?? []);
}

describe("strict document saves from the web senders", () => {
  it.each(examples("timelines"))("timeline autosave of %s after edits", (_name, example) => {
    const store = createTimelineStore();
    const document = example.document as Record<string, unknown>;
    store.getState().loadSequence({
      id: "seq",
      projectId: "project",
      name: String(example.name),
      fps: Number(example.fps),
      width: Number(example.width),
      height: Number(example.height),
      durationMs: Number(example.durationMs),
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      ...document
    } as unknown as TimelineSequence);
    const state = store.getState();
    state.addTrack("video", "Added");
    const track = store.getState().tracks.at(-1);
    if (!track) throw new Error("no track");
    state.addClip(makeClip({ trackId: track.id, name: "added", startMs: 0, durationMs: 1000 }));
    state.addMarker({ timeMs: 500, label: "m" });
    const first = store.getState().clips[0];
    if (first) store.getState().splitClipAtTime(first.id, first.startMs + first.durationMs / 2);
    const payload = buildTimelineDocumentPayload(store.getState());
    const result = timelineChecks.timelineUpdateInput.safeParse({ id: "seq", document: payload });
    expect(issuesOf(result)).toEqual([]);
  });

  it("sketch autosave after layer, guide and history edits", () => {
    const editor = createSketchStore();
    const s = editor.getState();
    s.addLayer("Paint");
    s.addGuide("horizontal", 120);
    s.pushHistory("guide");
    s.addLayer("Mask", "mask");
    s.pushHistory("layer");
    const state = editor.getState();
    const sketch = toPersistedSketchEditorState({
      document: { ...state.document, toolSettings: state.toolSettings },
      activeTool: state.activeTool ?? "brush",
      zoom: state.zoom,
      pan: state.pan,
      history: stripHistoryCanvasSnapshots(state.history),
      historyIndex: state.historyIndex
    });
    expect(state.history.length).toBeGreaterThan(0);
    const result = sketchChecks.imageDocumentUpdateInput.safeParse({
      id: "sketch",
      document: {
        sketch,
        layerBindings: [
          {
            layerId: state.document.layers[0]?.id ?? "layer",
            kind: "text-to-image",
            prompt: "a fox",
            status: "generated",
            versions: [
              {
                id: "v1",
                createdAt: "2026-01-01T00:00:00.000Z",
                jobId: "job",
                assetId: "asset",
                workflowUpdatedAt: "",
                dependencyHash: "h",
                paramOverridesSnapshot: {},
                status: "success"
              }
            ]
          }
        ]
      }
    });
    expect(issuesOf(result)).toEqual([]);
  });

  it.each(examples("storyboards"))("storyboard autosave of %s", (_name, example) => {
    const read = storyboardChecks.storyboardDocument.parse(example.document);
    const board = responseToBoard({ name: String(example.name), document: read });
    const result = storyboardChecks.storyboardUpdateInput.safeParse({
      id: "board",
      document: boardToDocument({ ...board, id: "board", updatedAt: null } as never)
    });
    expect(issuesOf(result)).toEqual([]);
  });

  it.each(examples("storyboards"))("storyboard assembly into a timeline of %s", (_name, example) => {
    const read = storyboardChecks.storyboardDocument.parse(example.document);
    const board = { ...responseToBoard({ name: "b", document: read }), id: "board", updatedAt: null } as never;
    const doc = buildTimelineDocument(board, null);
    const clips = stampBoardProvenance(doc.clips, "board");
    const created = timelineChecks.timelineUpdateInput.safeParse({
      id: "seq",
      document: { tracks: doc.tracks, clips, markers: [] }
    });
    expect(issuesOf(created)).toEqual([]);
    const merged = mergeIntoSequence(
      { tracks: doc.tracks, clips },
      { tracks: doc.tracks, clips, storyboardMaterializations: undefined },
      { boardId: "board", scriptId: null }
    );
    const reassembled = timelineChecks.timelineUpdateInput.safeParse({
      id: "seq",
      document: { ...merged, markers: [] }
    });
    expect(issuesOf(reassembled)).toEqual([]);
  });

  it("script autosave after cast, section and line edits", () => {
    const store = useScriptStore.getState();
    store.ensureScript("script");
    store.addSpeaker("script", { id: "s1", name: "Ava" } as never);
    const sectionId = store.addSection("script");
    const lineId = store.addLine("script", sectionId);
    store.patchLine("script", lineId, { text: "Hello there." } as never);
    store.setSetup("script", { stage: "done" } as never);
    const script = useScriptStore.getState().getScript("script");
    if (!script) throw new Error("no script");
    const result = scriptChecks.scriptUpdateInput.safeParse({
      id: "script",
      document: scriptToDocument(script)
    });
    expect(issuesOf(result)).toEqual([]);
  });

  it.each(
    ["js-script-sum.json", "js-script-running-total.json", "js-script-timeline-pack.json"]
  )("JS script save of %s", (name) => {
    const stored = JSON.parse(
      readFileSync(join(__dirname, "../../../packages/cli-script/tests/fixtures", name), "utf8")
    );
    const result = patchJsScriptInput.safeParse({ document: stored.document ?? stored });
    expect(issuesOf(result)).toEqual([]);
  });

  it.each(examples("apps"))("mini app save of %s", (_name, example) => {
    const next = parseApplicationDocument(example.app as never);
    if (!next) throw new Error("the example app does not parse");
    const result = patchApplicationInput.safeParse({
      document: { ...next, ui: { ...next.ui } }
    });
    expect(issuesOf(result)).toEqual([]);
  });

  it("workflow autosave of an editor graph", () => {
    const node = reactFlowNodeToGraphNode({
      id: "n1",
      type: "nodetool.text.Concat",
      position: { x: 10, y: 20 },
      selected: true,
      dragging: false,
      measured: { width: 200, height: 100 },
      data: {
        properties: { a: "x" },
        dynamic_properties: {},
        selectable: true,
        workflow_id: "wf",
        collapsed: false,
        bypassed: false,
        title: "Concat"
      }
    } as never);
    const edge = reactFlowEdgeToGraphEdge({
      id: "e1",
      source: "n1",
      sourceHandle: "output",
      target: "n2",
      targetHandle: "a",
      selected: true
    } as never);
    const result = workflowChecks.autosaveInput.safeParse({
      id: "wf",
      graph: { nodes: [node], edges: [edge] }
    });
    expect(issuesOf(result)).toEqual([]);
  });
});
