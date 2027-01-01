import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createNodeToolClient, decodeMsgPack, encodeMsgPack, type NodeToolWebSocketLike } from "../nodetool/index.ts";
import { isLoopbackHostname, parseNodeToolOrigin, utcDayKey } from "../server/origin.ts";

describe("origin validation", () => {
	it("accepts loopback http/https and remote https origins", () => {
		assert.equal(parseNodeToolOrigin("http://127.0.0.1:7777"), "http://127.0.0.1:7777");
		assert.equal(parseNodeToolOrigin("http://localhost:7777/"), "http://localhost:7777");
		assert.equal(parseNodeToolOrigin("https://nodetool.example.com"), "https://nodetool.example.com");
		assert.equal(isLoopbackHostname("127.0.0.1"), true);
		assert.equal(isLoopbackHostname("localhost"), true);
		assert.equal(isLoopbackHostname("nodetool.example.com"), false);
	});

	it("rejects remote http, credentials, paths, and query strings", () => {
		assert.throws(() => parseNodeToolOrigin("http://nodetool.example.com"), /must use https/);
		assert.throws(() => parseNodeToolOrigin("https://user:pass@nodetool.example.com"), /invalid origin|credentials/);
		assert.throws(() => parseNodeToolOrigin("https://nodetool.example.com/api"), /path/);
		assert.throws(() => parseNodeToolOrigin("http://127.0.0.1:7777?foo=1"), /invalid origin|query/);
	});

	it("formats UTC day keys", () => {
		assert.equal(utcDayKey(Date.UTC(2027, 0, 5, 23, 59, 59)), "2027-01-05");
	});
});

describe("portable nodetool client SDK v1 & WS extensions", () => {
	it("calls GET /api/sdk/v1/workflows, /interface, POST /preflight, tRPC jobs.get and timeline.create", async () => {
		const calls: Array<{ url: string; method: string; auth: string | null; body?: string }> = [];
		const mockFetch: typeof globalThis.fetch = async (input, init) => {
			const url = String(input);
			const headers = new Headers(init?.headers);
			calls.push({
				url,
				method: init?.method ?? "GET",
				auth: headers.get("authorization"),
				...(typeof init?.body === "string" ? { body: init.body } : {}),
			});
			if (url.includes("/api/sdk/v1/workflows/wf-1/interface")) {
				return Response.json({
					workflow_id: "wf-1",
					name: "Product Teaser",
					etag: "etag-1",
					inputs: [{ name: "prompt", type: "str", required: true }],
					outputs: [{ name: "video", type: "video" }],
				});
			}
			if (url.includes("/api/sdk/v1/workflows")) {
				return Response.json({
					workflows: [{ id: "wf-1", name: "Product Teaser", etag: "etag-1" }],
					next: null,
				});
			}
			if (url.includes("/api/sdk/v1/preflight")) {
				return Response.json({
					ok: true,
					estimated_usd: 0.42,
					currency: "USD",
					warnings: [],
					errors: [],
					etag: "etag-1",
				});
			}
			if (url.includes("/trpc/jobs.get")) {
				return Response.json({
					result: { data: { id: "job-1", status: "completed", cost: 0.4, asset_ids: ["a-1"] } },
				});
			}
			if (url.includes("/trpc/timeline.create")) {
				return Response.json({
					result: { data: { id: "tl-1", name: "Rough Cut" } },
				});
			}
			return new Response("Not found", { status: 404 });
		};

		const client = createNodeToolClient({
			baseUrl: "http://127.0.0.1:7777",
			token: "ntk_test_token",
			fetch: mockFetch,
		});

		const list = await client.listWorkflows({ limit: 10 });
		assert.equal(list.workflows.length, 1);
		assert.equal(list.workflows[0]?.id, "wf-1");

		const iface = await client.getWorkflowInterface("wf-1");
		assert.equal(iface.inputs[0]?.name, "prompt");

		const preflight = await client.preflightWorkflow({ workflow_id: "wf-1", params: { prompt: "shoe" } });
		assert.equal(preflight.ok, true);
		assert.equal(preflight.estimated_usd, 0.42);

		const job = await client.getJob("job-1");
		assert.equal(job.status, "completed");
		assert.deepEqual(job.asset_ids, ["a-1"]);

		const tl = await client.createTimeline({ name: "Rough Cut", fps: 24 });
		assert.equal(tl.id, "tl-1");

		assert.equal(
			calls.every((c) => c.auth === "Bearer ntk_test_token"),
			true,
		);
	});

	it("sends MsgPack run_job, reconnect_job with last_seq, and cancel_job over /ws", async () => {
		const sentCommands: Array<{ command: string; data: Record<string, unknown> }> = [];
		const createWebSocket = (): NodeToolWebSocketLike => {
			const ws: NodeToolWebSocketLike = {
				binaryType: "arraybuffer",
				readyState: 0,
				onopen: null,
				onmessage: null,
				onerror: null,
				onclose: null,
				send(raw) {
					const decoded = decodeMsgPack(raw as Uint8Array) as {
						command: string;
						request_id: string;
						data: Record<string, unknown>;
					};
					sentCommands.push({ command: decoded.command, data: decoded.data });
					const reply = encodeMsgPack({
						type: "rpc_response",
						request_id: decoded.request_id,
						command: decoded.command,
						result: { message: "ok", job_id: decoded.data.job_id },
					});
					queueMicrotask(() => ws.onmessage?.({ data: reply }));
				},
				close() {
					(ws as { readyState: number }).readyState = 3;
					ws.onclose?.({ code: 1000, reason: "closed" });
				},
			};
			queueMicrotask(() => {
				(ws as { readyState: number }).readyState = 1;
				ws.onopen?.({});
			});
			return ws;
		};

		const client = createNodeToolClient({
			baseUrl: "http://127.0.0.1:7777",
			createWebSocket,
		});

		const runRes = await client.runJob({ job_id: "job-9", workflow_id: "wf-1", params: { prompt: "hi" } });
		assert.equal(runRes.job_id, "job-9");

		const reconRes = await client.reconnectJob({ job_id: "job-9", last_seq: 12 });
		assert.equal(reconRes.job_id, "job-9");

		const cancelRes = await client.cancelJob({ job_id: "job-9" });
		assert.equal(cancelRes.job_id, "job-9");

		assert.deepEqual(
			sentCommands.map((c) => c.command),
			["run_job", "reconnect_job", "cancel_job"],
		);
		assert.equal(sentCommands[1]?.data.last_seq, 12);
	});
});
