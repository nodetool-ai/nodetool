/**
 * The `jobs` capability module.
 *
 * `list_jobs`, `get_job` and `get_job_logs` used to be `Tool` subclasses in
 * `../tools/mcp-tools.ts`; `cancel_job` joined them there as a name.
 * `start_background_job` reads the same table but starts a run, so it stays
 * with the run capabilities in `./workflows.ts`.
 *
 * Wire names, descriptions and schemas are unchanged: `getAllMcpTools` builds
 * these through `toolFromCapability`, so every consumer sees the surface it saw
 * before. `@nodetool-ai/models` is imported inside each implementation, so
 * loading this module costs nothing.
 */

import type { JobRow } from "@nodetool-ai/protocol/api-schemas/host.js";
import { userIdOf } from "../tools/mcp-tool-support.js";
import type { CapabilityExport, CapabilityModule } from "./types.js";
import { requireCapabilityMethod } from "./store-port.js";
import {
  listJobsSpec,
  getJobSpec,
  getJobLogsSpec,
  cancelJobSpec
} from "./jobs.specs.js";
import { isString } from "../utils/type-guards.js";

function jobRowSummary(job: JobRow): Record<string, unknown> {
  const outputs =
    job.outputs && typeof job.outputs === "object" ? job.outputs : null;
  return {
    id: job.id,
    user_id: job.user_id,
    job_type: "workflow",
    workflow_id: job.workflow_id,
    status: job.status,
    started_at: job.started_at,
    finished_at: job.finished_at,
    error: job.error,
    cost: job.cost,
    output_names: outputs === null ? null : Object.keys(outputs)
  };
}

const listJobs: CapabilityExport = {
  spec: listJobsSpec,
  impl: async (run, params) => {
    const listJobsFn = await requireCapabilityMethod(run, "listJobs");
    const workflowId = params["workflow_id"];
    const listQuery: NonNullable<Parameters<typeof listJobsFn>[0]["query"]> = {
      limit: Number(params["limit"] ?? 100),
      include_outputs: true
    };
    if (isString(workflowId) && workflowId) {
      listQuery.workflow_id = workflowId;
    }
    const { rows, next } = await listJobsFn({
      userId: userIdOf(run.context),
      query: listQuery
    });
    // Summaries, not full records: a listing reports which jobs exist and how
    // they settled. `get_job` reads one job's outputs.
    return { jobs: rows.map(jobRowSummary), next: next || null };
  }
};

// ---------------------------------------------------------------------------
// get_job
// ---------------------------------------------------------------------------

const getJob: CapabilityExport = {
  spec: getJobSpec,
  impl: async (run, params) => {
    const getHostJobFn = await requireCapabilityMethod(run, "getHostJob");
    const jobId = String(params["job_id"]);
    const job = await getHostJobFn({ userId: userIdOf(run.context), id: jobId });
    if (!job) return { error: `Job ${jobId} was not found.` };
    const extra = job as JobRow & {
      params?: Record<string, unknown> | null;
      progress?: unknown;
    };
    // The job's own failure message is payload, not a tool failure — a bare
    // `error` string at the result root makes the CodeAct bridge throw and
    // discard everything else on a failed job.
    const { error, ...rest } = job;
    return {
      ...rest,
      job_error: error ?? null,
      params: extra.params ?? null,
      progress: extra.progress ?? null
    };
  }
};

const getJobLogs: CapabilityExport = {
  spec: getJobLogsSpec,
  impl: async (run, params) => {
    const jobId = String(params["job_id"]);
    const userId = userIdOf(run.context);
    if (run.store !== undefined) {
      const getHostJobFn = await requireCapabilityMethod(run, "getHostJob");
      const job = await getHostJobFn({ userId, id: jobId });
      if (!job) return { error: `Job ${jobId} was not found.` };
      return {
        job_id: job.id,
        status: job.status,
        job_error: job.error ?? null,
        total_logs: 0,
        logs: []
      };
    }
    const { Job } = await import("@nodetool-ai/models");
    const job = await Job.find(userId, jobId);
    if (!job) return { error: `Job ${jobId} was not found.` };
    const { findRunForSource, getRun, getRunLogs } = await import("@nodetool-ai/execution");
    const trace = await findRunForSource(userId, "workflow", job.id);
    if (trace) {
      const tail = await getRunLogs(userId, trace.id, {
        limit: Math.max(1, Math.min(500, Number(params["limit"] ?? 200))),
        newest: true,
        include_content: true
      });
      const { summary } = await getRun(userId, trace.id);
      return {
        job_id: job.id,
        run_id: tail.run.id,
        status: tail.run.status,
        job_error: tail.run.error,
        total_logs: summary.event_count,
        logs: tail.logs,
        content_state: tail.content_state,
        content_expired: tail.content_expired,
        truncated: tail.truncated,
        incomplete: tail.incomplete,
        limited: tail.limited
      };
    }
    // Deletion can mark an older traced job after the first read, then remove
    // its directory before the lookup above. Re-read before allowing fallback.
    const historyJob = await Job.find(userId, job.id);
    if (!historyJob) { return { error: `Job ${jobId} was not found.` }; }
    if (historyJob.has_run_trace !== 0) {
      return {
        job_id: job.id,
        status: historyJob.status,
        job_error: null,
        total_logs: 0,
        logs: [],
        content_state: "expired",
        content_expired: true,
        truncated: false,
        incomplete: false,
        limited: false
      };
    }
    // `limit` keeps the most recent entries — the tail is what explains a
    // failure. Previously it was forwarded to an endpoint that ignored it.
    const limit = Number(params["limit"] ?? 200);
    const logs = historyJob.logs ?? [];
    // `job_error`, not `error`: the call succeeded even when the job did not,
    // and a root-level `error` string reads as a tool failure downstream.
    return {
      job_id: job.id,
      status: historyJob.status,
      job_error: historyJob.error_message ?? historyJob.error ?? null,
      total_logs: logs.length,
      logs: logs.slice(Math.max(0, logs.length - limit))
    };
  }
};

// ---------------------------------------------------------------------------
// cancel_job
// ---------------------------------------------------------------------------

/**
 * Cancel one of the caller's own runs.
 *
 * The terminal-status guard (`unlessStatus`) ensures a job that belongs to
 * someone else or already finished cannot be overwritten.
 *
 * The row is only the record. A background run executing in this process
 * (`start_background_job`, `render_timeline`) is stopped through
 * `cancelActiveRuns`, which aborts its context and with it every node's
 * signal; it then finds the row cancelled and leaves it so.
 */
const cancelJob: CapabilityExport = {
  spec: cancelJobSpec,
  impl: async (run, params) => {
    const updateJobFn = await requireCapabilityMethod(run, "updateJob");
    const jobId = String(params["job_id"]);
    const userId = userIdOf(run.context);
    const result = await updateJobFn({
      userId,
      id: jobId,
      set: {
        status: "cancelled",
        finished_at: new Date().toISOString()
      },
      unlessStatus: ["completed", "failed", "cancelled"]
    });
    const cancelled = result.ok;
    if (cancelled) {
      const { cancelActiveRuns } = await import("@nodetool-ai/execution/service");
      cancelActiveRuns(userId, [jobId]);
    }
    return cancelled
      ? { job_id: jobId, status: "cancelled" }
      : {
          job_id: jobId,
          cancelled: false,
          error: `Job ${jobId} is not running — it already finished, or it is not yours.`
        };
  }
};

/** Every job capability, in the order `getAllMcpTools` offered them. */
export const JOB_CAPABILITIES: readonly CapabilityExport[] = [
  listJobs,
  getJob,
  getJobLogs,
  cancelJob
];

export const module: CapabilityModule = {
  module: "jobs",
  exports: JOB_CAPABILITIES
};

export { listJobs, getJob, getJobLogs, cancelJob };
