/**
 * Contract guard tests for `run_job` (PRD §7 R1 & R2):
 * - R1: Duplicate `job_id` for an already-running or terminal job is refused
 *   with `ApiErrorCode.ALREADY_EXISTS` without re-executing (while `cancelled`
 *   keeps its existing `cancelled` response and `queued` still promotes).
 * - R2: Optional `workflow_etag` fails fast on mismatch before execution, and
 *   admission cost estimation sees the same graph whether `run_job` passes an
 *   inline `graph` or a saved `workflow_id`.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { unpack } from "msgpackr";
import {
  WebSocketClientSession,
  type WebSocketConnection,
  type WebSocketReceiveFrame
} from "../src/websocket-client-session.js";
import { initTestDb, Job, Workflow } from "@nodetool-ai/models";
import falUnitPricingCatalog from "@nodetool-ai/model-pricing/fal-unit-pricing-catalog";
import { ApiErrorCode } from "../src/error-codes.js";
import type { RunJobRequest } from "../src/session/job-execution.js";

class MockWebSocket implements WebSocketConnection {
  clientState: "connected" | "disconnected" = "connected";
  applicationState: "connected" | "disconnected" = "connected";
  sentBytes: Uint8Array[] = [];
  sentText: string[] = [];

  async accept(): Promise<void> {
    return;
  }
  async receive(): Promise<WebSocketReceiveFrame> {
    return { type: "websocket.disconnect" };
  }
  async sendBytes(data: Uint8Array): Promise<void> {
    this.sentBytes.push(data);
  }
  async sendText(data: string): Promise<void> {
    this.sentText.push(data);
  }
  async close(): Promise<void> {
    this.clientState = "disconnected";
    this.applicationState = "disconnected";
  }
}

function decodeAll(ws: MockWebSocket): Record<string, unknown>[] {
  return [
    ...ws.sentBytes.map((b) => unpack(b) as Record<string, unknown>),
    ...ws.sentText.map((t) => JSON.parse(t) as Record<string, unknown>)
  ];
}

const asAny = (s: WebSocketClientSession) =>
  s as unknown as Record<string, any>;

const EMPTY_GRAPH = { nodes: [], edges: [] };

describe("run_job contract guards (R1 & R2)", () => {
  beforeEach(async () => {
    await initTestDb();
  });

  describe("R1: job_id idempotency", () => {
    for (const status of ["running", "completed", "failed"] as const) {
      it(`refuses repeated job_id when existing job is ${status}`, async () => {
        const userId = "user-r1";
        const jobId = `job-dup-${status}`;
        await Job.create({
          id: jobId,
          workflow_id: "wf-1",
          user_id: userId,
          status,
          name: "Existing job",
          params: {},
          graph: EMPTY_GRAPH,
          project_id: "default"
        });

        const ws = new MockWebSocket();
        const processSpy = vi.fn(async () => ({}));
        const session = new WebSocketClientSession({
          resolveExecutor: () => ({ process: processSpy })
        });
        await session.connect(ws, userId);

        await asAny(session).jobs.runJob({
          job_id: jobId,
          workflow_id: "wf-1",
          graph: EMPTY_GRAPH
        });

        const frames = decodeAll(ws);
        const failed = frames.find(
          (f) => f.type === "job_update" && f.job_id === jobId
        );
        expect(failed).toBeDefined();
        expect(failed?.status).toBe("failed");
        expect(failed?.error_code).toBe(ApiErrorCode.ALREADY_EXISTS);
        expect(processSpy).not.toHaveBeenCalled();

        // Persisted row must retain its original status (not flipped to running).
        const reloaded = await Job.get(jobId);
        expect(reloaded?.status).toBe(status);
      });
    }

    it("keeps cancelled response when existing job is cancelled", async () => {
      const userId = "user-r1-cancel";
      const jobId = "job-dup-cancelled";
      await Job.create({
        id: jobId,
        workflow_id: "wf-1",
        user_id: userId,
        status: "cancelled",
        name: "Cancelled job",
        params: {},
        graph: EMPTY_GRAPH,
        project_id: "default"
      });

      const ws = new MockWebSocket();
      const processSpy = vi.fn(async () => ({}));
      const session = new WebSocketClientSession({
        resolveExecutor: () => ({ process: processSpy })
      });
      await session.connect(ws, userId);

      await asAny(session).jobs.runJob({
        job_id: jobId,
        workflow_id: "wf-1",
        graph: EMPTY_GRAPH
      });

      const frames = decodeAll(ws);
      const update = frames.find(
        (f) => f.type === "job_update" && f.job_id === jobId
      );
      expect(update?.status).toBe("cancelled");
      expect(processSpy).not.toHaveBeenCalled();
    });
  });

  describe("R2: workflow_etag and admission cost parity", () => {
    it("fails fast with ALREADY_EXISTS on workflow_etag mismatch", async () => {
      const userId = "user-r2-mismatch";
      const workflow = await Workflow.create({
        user_id: userId,
        name: "Saved Workflow",
        description: "",
        graph: EMPTY_GRAPH
      });

      const ws = new MockWebSocket();
      const processSpy = vi.fn(async () => ({}));
      const session = new WebSocketClientSession({
        resolveExecutor: () => ({ process: processSpy })
      });
      await session.connect(ws, userId);

      await asAny(session).jobs.runJob({
        job_id: "job-etag-mismatch",
        workflow_id: workflow.id,
        workflow_etag: "stale-etag-value"
      });

      const frames = decodeAll(ws);
      const failed = frames.find(
        (f) => f.type === "job_update" && f.job_id === "job-etag-mismatch"
      );
      expect(failed).toBeDefined();
      expect(failed?.status).toBe("failed");
      expect(failed?.error_code).toBe(ApiErrorCode.ALREADY_EXISTS);
      expect(String(failed?.error ?? "")).toContain("etag mismatch");
      expect(processSpy).not.toHaveBeenCalled();
      expect(await Job.get("job-etag-mismatch")).toBeNull();
    });

    it("fails fast with WORKFLOW_NOT_FOUND when workflow_etag is set for a missing workflow", async () => {
      const userId = "user-r2-missing";
      const ws = new MockWebSocket();
      const session = new WebSocketClientSession({
        resolveExecutor: () => ({ process: async () => ({}) })
      });
      await session.connect(ws, userId);

      await asAny(session).jobs.runJob({
        job_id: "job-etag-missing",
        workflow_id: "does-not-exist",
        workflow_etag: "some-etag"
      });

      const frames = decodeAll(ws);
      const failed = frames.find(
        (f) => f.type === "job_update" && f.job_id === "job-etag-missing"
      );
      expect(failed?.status).toBe("failed");
      expect(failed?.error_code).toBe(ApiErrorCode.WORKFLOW_NOT_FOUND);
    });

    it("allows execution when workflow_etag matches the saved workflow", async () => {
      const userId = "user-r2-match";
      const workflow = await Workflow.create({
        user_id: userId,
        name: "Matching Workflow",
        description: "",
        graph: EMPTY_GRAPH
      });
      const currentEtag = workflow.getEtag();
      expect(currentEtag).toBeTruthy();

      const ws = new MockWebSocket();
      const session = new WebSocketClientSession({
        resolveExecutor: () => ({ process: async () => ({}) })
      });
      await session.connect(ws, userId);

      await asAny(session).jobs.runJob({
        job_id: "job-etag-match",
        workflow_id: workflow.id,
        workflow_etag: currentEtag
      });

      const frames = decodeAll(ws);
      const etagFailure = frames.find(
        (f) =>
          f.type === "job_update" &&
          f.job_id === "job-etag-match" &&
          f.error_code === ApiErrorCode.ALREADY_EXISTS
      );
      expect(etagFailure).toBeUndefined();
    });

    it("computes identical admission cost for inline graph and workflow_id runs", async () => {
      const userId = "user-r2-cost";
      const pricedEntry = Object.entries(
        (falUnitPricingCatalog as { prices?: Record<string, unknown> }).prices ?? {}
      ).find(([, entry]) => {
        const e = entry as { unit_price?: unknown; billing_unit?: unknown };
        return (
          typeof e?.unit_price === "number" &&
          e.unit_price > 0 &&
          !(typeof e.billing_unit === "string" && /\bunits?\b|\bcredits?\b/i.test(e.billing_unit))
        );
      });
      expect(pricedEntry).toBeDefined();
      const modelId = pricedEntry![0];
      const unitPrice = (pricedEntry![1] as { unit_price: number }).unit_price;

      const pricedGraph = {
        nodes: [
          {
            id: "node-1",
            type: "nodetool.image.TextToImage",
            data: { model: { id: modelId, provider: "fal_ai" } }
          }
        ],
        edges: []
      };
      const workflow = await Workflow.create({
        user_id: userId,
        name: "Priced Workflow",
        description: "",
        graph: pricedGraph
      });

      const ws = new MockWebSocket();
      const session = new WebSocketClientSession({
        resolveExecutor: () => ({ process: async () => ({}) }),
        getNodeMetadata: () =>
          ({
            properties: [{ name: "model", type: { type: "image_model" } }]
          }) as never
      });

      const jobs = asAny(session).jobs;
      await session.connect(ws, userId);
      const inlineReq: RunJobRequest = {
        job_id: "job-inline-cost",
        graph: pricedGraph
      };
      const byIdReq: RunJobRequest = {
        job_id: "job-wfid-cost",
        workflow_id: workflow.id,
        workflow_etag: workflow.getEtag()
      };

      expect(await jobs.prepareWorkflowForAdmission(inlineReq)).toBe(true);
      expect(await jobs.prepareWorkflowForAdmission(byIdReq)).toBe(true);

      const inlineCost = jobs.estimateRunCost(inlineReq);
      const byIdCost = jobs.estimateRunCost(byIdReq);

      expect(inlineCost).toBeCloseTo(unitPrice);
      expect(byIdCost).toBe(inlineCost);
    });
  });
});
