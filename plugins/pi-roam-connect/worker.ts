// Worker facet for `nodetool.connect`:
// Exposes session agent tools that read non-secret connection status, list models/workflows,
// and propose paid runs through Pi Requests.

import { contribute, defineFacet, obj, opt, type Reference, str } from "@earendil-works/pi-roam/v1";
import { chord } from "@earendil-works/pi-roam/v1/worker";
import { answered, defineTool, thingTools } from "@earendil-works/pi-roam/v1/worker/harness";
import { ConnectGeneratorMode, ConnectRunKind, ConnectService } from "@nodetool-ai/pi-roam-shared/connect.ts";
import { ConnectionKind } from "./contract.ts";
import { connectPlugin } from "./plugin.ts";

export default defineFacet((host, self) => {
	let serviceRef: Reference<typeof ConnectService> | null = null;
	contribute(host, connectPlugin.id("worker-client"), (refSelf) => {
		serviceRef = refSelf.get(ConnectService, {});
	});

	thingTools(self, ConnectionKind, {
		description: "Inspect non-secret NodeTool connection status, list models and workflows, and propose paid runs.",
		instructions:
			"Never ask for or expose NodeTool URLs or tokens. Use propose-run to request human approval for paid generations or workflow runs.",
		tools: ({ here }) => {
			const getService = () => {
				if (!serviceRef) throw new Error("nodetool.connect service reference is not initialized");
				return serviceRef;
			};
			return [
				defineTool({
					name: "status",
					description: "Check non-secret NodeTool connection status and remaining daily USD budget.",
					parameters: obj({}),
					structuredOutputSchema: obj({ summary: str() }),
					execute: async (_args, _api, context) => {
						const workspace = here.info.value.workspace;
						const res = await chord((ctx) => getService().status({ workspace }, ctx), context);
						return answered({ summary: JSON.stringify(res) });
					},
				}),
				defineTool({
					name: "list-models",
					description: "List available NodeTool models for a media generation mode.",
					parameters: obj({ mode: ConnectGeneratorMode }),
					structuredOutputSchema: obj({ summary: str() }),
					execute: async ({ mode }, _api, context) => {
						const workspace = here.info.value.workspace;
						const res = await chord((ctx) => getService().listModels({ workspace, mode }, ctx), context);
						return answered({ summary: JSON.stringify(res) });
					},
				}),
				defineTool({
					name: "list-workflows",
					description: "List saved NodeTool workflows available to run.",
					parameters: obj({}),
					structuredOutputSchema: obj({ summary: str() }),
					execute: async (_args, _api, context) => {
						const workspace = here.info.value.workspace;
						const res = await chord((ctx) => getService().listWorkflows({ workspace }, ctx), context);
						return answered({ summary: JSON.stringify(res) });
					},
				}),
				defineTool({
					name: "list-runs",
					description: "List recent NodeTool generation and workflow runs in this workspace.",
					parameters: obj({ thing: opt(str()) }),
					structuredOutputSchema: obj({ summary: str() }),
					execute: async ({ thing }, _api, context) => {
						const workspace = here.info.value.workspace;
						const res = await chord(
							(ctx) => getService().listRuns({ workspace, ...(thing ? { thing } : {}) }, ctx),
							context,
						);
						return answered({ summary: JSON.stringify(res) });
					},
				}),
				defineTool({
					name: "propose-run",
					description:
						"Propose a paid NodeTool generation or workflow run. Raises a Pi Request for human approval unless under the auto-approve cap.",
					parameters: obj({
						thing: str({ min: 1, max: 128 }),
						kind: ConnectRunKind,
						summary: str({ min: 1, max: 500 }),
						mode: opt(ConnectGeneratorMode),
						provider: opt(str()),
						model: opt(str()),
						prompt: opt(str()),
						workflowId: opt(str()),
					}),
					structuredOutputSchema: obj({ summary: str() }),
					execute: async (args, _api, context) => {
						const workspace = here.info.value.workspace;
						const res = await chord(
							(ctx) =>
								getService().proposeRun(
									{
										workspace,
										thing: args.thing,
										kind: args.kind,
										summary: args.summary,
										...(args.kind === "generation" && args.mode && args.provider && args.model
											? {
													generation: {
														workspace,
														thing: args.thing,
														mode: args.mode,
														provider: args.provider,
														model: args.model,
														...(args.prompt ? { prompt: args.prompt } : {}),
													},
												}
											: {}),
										...(args.kind === "workflow" && args.workflowId
											? {
													workflow: {
														workspace,
														thing: args.thing,
														workflowId: args.workflowId,
													},
												}
											: {}),
									},
									ctx,
								),
							context,
						);
						return answered({ summary: JSON.stringify(res) });
					},
				}),
			];
		},
	});
});
