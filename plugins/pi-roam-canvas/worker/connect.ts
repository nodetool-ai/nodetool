import { arr, int, nullable, obj, opt, str } from "@earendil-works/pi-roam/v1";
import { chord } from "@earendil-works/pi-roam/v1/worker";
import { answered, defineTool, getThingWith } from "@earendil-works/pi-roam/v1/worker/harness";
import {
	ConnectProposalResultSchema,
	type ConnectRun,
	ConnectRunSchema,
	ConnectWorkflowSummarySchema,
} from "@nodetool-ai/pi-roam-shared/connect.ts";
import { BoardGenerationInput, BoardWorkflowRunInput, CanvasId, CanvasKind } from "../contract.ts";
import { BOARD_FROM } from "./read.ts";

export function formatRunSummary(runs: readonly ConnectRun[]): string {
	if (runs.length === 0) {
		return "";
	}
	const lines = runs.map((run) => {
		const target = run.kind === "workflow" ? (run.workflowId ?? "workflow") : (run.model ?? "media");
		const outputs = run.outputMediaIds.length > 0 ? ` outputs=[${run.outputMediaIds.join(",")}]` : "";
		const cost = run.finalUsd !== null ? ` $${run.finalUsd.toFixed(4)}` : ` ~$${run.estimatedUsd.toFixed(4)}`;
		const err = run.error ? ` error=${run.error}` : "";
		return `run ${run.runId} [${run.state}] ${run.kind}:${target}${cost}${outputs}${err}`;
	});
	return `Recent runs:\n${lines.join("\n")}`;
}

export function listWorkflowsTool() {
	return defineTool({
		name: "list-workflows",
		description: `Lists saved NodeTool workflows available to run on a canvas board. ${BOARD_FROM}`,
		parameters: obj({
			board: CanvasId,
			limit: opt(int({ min: 1, max: 200 })),
			cursor: opt(str({ min: 1, max: 256 })),
		}),
		structuredOutputSchema: obj({
			workflows: arr(ConnectWorkflowSummarySchema),
			next: nullable(str()),
		}),
		replay: "safe",
		execute: async ({ board, limit, cursor }, _api, context) =>
			answered(
				await chord(async (ctx) => {
					const editor = await getThingWith(CanvasKind, board, "edit", ctx);
					return editor.listWorkflows(
						{ ...(limit !== undefined && { limit }), ...(cursor !== undefined && { cursor }) },
						ctx,
					);
				}, context),
			),
	});
}

export function generateTool() {
	return defineTool({
		name: "generate",
		description: `Starts a NodeTool media generation directly onto a canvas board (requires direct run permission). ${BOARD_FROM}`,
		parameters: obj({
			board: CanvasId,
			input: BoardGenerationInput,
		}),
		structuredOutputSchema: ConnectRunSchema,
		execute: async ({ board, input }, _api, context) =>
			answered(
				await chord(async (ctx) => {
					const editor = await getThingWith(CanvasKind, board, "edit", ctx);
					return editor.startGeneration(input, ctx);
				}, context),
			),
	});
}

export function proposeGenerateTool() {
	return defineTool({
		name: "propose-generate",
		description: `Proposes a NodeTool media generation run via Pi Request (or auto-approves under the connection cap). ${BOARD_FROM}`,
		parameters: obj({
			board: CanvasId,
			summary: str({ min: 1, max: 500 }),
			input: BoardGenerationInput,
		}),
		structuredOutputSchema: ConnectProposalResultSchema,
		execute: async ({ board, summary, input }, _api, context) =>
			answered(
				await chord(async (ctx) => {
					const editor = await getThingWith(CanvasKind, board, "edit", ctx);
					return editor.proposeRun({ kind: "generation", summary, generation: input }, ctx);
				}, context),
			),
	});
}

export function runWorkflowTool() {
	return defineTool({
		name: "run-workflow",
		description: `Starts a saved NodeTool workflow directly onto a canvas board (requires direct run permission). ${BOARD_FROM}`,
		parameters: obj({
			board: CanvasId,
			input: BoardWorkflowRunInput,
		}),
		structuredOutputSchema: ConnectRunSchema,
		execute: async ({ board, input }, _api, context) =>
			answered(
				await chord(async (ctx) => {
					const editor = await getThingWith(CanvasKind, board, "edit", ctx);
					return editor.startWorkflowRun(input, ctx);
				}, context),
			),
	});
}

export function proposeWorkflowTool() {
	return defineTool({
		name: "propose-workflow",
		description: `Proposes a saved NodeTool workflow run via Pi Request (or auto-approves under the connection cap). ${BOARD_FROM}`,
		parameters: obj({
			board: CanvasId,
			summary: str({ min: 1, max: 500 }),
			input: BoardWorkflowRunInput,
		}),
		structuredOutputSchema: ConnectProposalResultSchema,
		execute: async ({ board, summary, input }, _api, context) =>
			answered(
				await chord(async (ctx) => {
					const editor = await getThingWith(CanvasKind, board, "edit", ctx);
					return editor.proposeRun({ kind: "workflow", summary, workflow: input }, ctx);
				}, context),
			),
	});
}

export function readRunsTool() {
	return defineTool({
		name: "read-runs",
		description: `Reads recent NodeTool generation and workflow runs associated with a canvas board. ${BOARD_FROM}`,
		parameters: obj({
			board: CanvasId,
			limit: opt(int({ min: 1, max: 50 })),
		}),
		structuredOutputSchema: obj({ runs: arr(ConnectRunSchema) }),
		replay: "safe",
		execute: async ({ board, limit }, _api, context) =>
			answered(
				await chord(async (ctx) => {
					const reader = await getThingWith(CanvasKind, board, "read", ctx);
					return reader.listRuns(limit !== undefined ? { limit } : {}, ctx);
				}, context),
			),
	});
}
