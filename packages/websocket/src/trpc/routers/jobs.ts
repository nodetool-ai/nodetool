/**
 * Jobs router — migrated from REST `/api/jobs*`.
 *
 * User ownership is enforced on every procedure — a job whose `user_id`
 * doesn't match `ctx.userId` is indistinguishable from a missing one. The
 * same rule applies to the trigger-registration procedures below, which
 * replace the old `GET/POST /api/jobs/triggers/*` REST stubs.
 */

import { TRPCError } from "@trpc/server";
import { Job, RunEvent, TriggerRegistration } from "@nodetool-ai/models";
import type { Job as JobModel } from "@nodetool-ai/models";
import { ApiErrorCode } from "../../error-codes.js";
import { router } from "../index.js";
import { protectedProcedure } from "../middleware.js";
import { throwApiError } from "../error-formatter.js";
import { rearmTrigger } from "../../triggers/settle.js";
import {
  anchorCronSchedule,
  scheduleCronSettings
} from "../../triggers/schedule-timing.js";
import { cronScheduleError } from "@nodetool-ai/nodes-utils";
import { cancelLocalRuns } from "../../job-control.js";
import {
  LOCAL_DAEMON_OWNER_ID,
  callDaemonTriggersRpc,
  getDaemonTriggersClient
} from "../../lib/local-daemon-mode.js";
import { isRecord } from "../../lib/wire-values.js";
import { getJob, listJobs } from "@nodetool-ai/document-services/reads/jobs";
import {
  listInput,
  getInput,
  cancelInput,
  cancelOutput,
  snapshotInput,
  snapshotOutput,
  type SnapshotOutput,
  type BackgroundJobResponse
} from "@nodetool-ai/protocol/api-schemas/jobs.js";
import {
  listOutput,
  jobResponse
} from "@nodetool-ai/protocol/schema-checks/jobs.js";
import {
  runningTriggersOutput,
  triggerIdInput,
  triggerRegistrationResponse,
  type TriggerRegistrationResponse
} from "@nodetool-ai/protocol/api-schemas/triggers.js";

/**
 * Turn a stored run graph back into the editor's saved-graph shape. Run paths
 * store either the editor graph (`data`) or the kernel form (`properties`,
 * `edge_type`, plus hydrated fields such as `propertyTypes`); only the saved
 * fields come back. Each input node's value is set to the param the run
 * received, so the reopened graph shows the inputs it ran with.
 */
function toEditorGraph(
  raw: Record<string, unknown>,
  params: Record<string, unknown>
): NonNullable<SnapshotOutput["graph"]> | null {
  if (!Array.isArray(raw["nodes"]) || !Array.isArray(raw["edges"])) {
    return null;
  }
  const nodes = raw["nodes"].filter(isRecord).map((node) => {
    const type = String(node["type"] ?? "");
    const stored = node["properties"] ?? node["data"];
    const data: Record<string, unknown> = isRecord(stored)
      ? { ...stored }
      : {};
    const inputName = data["name"];
    if (
      type.startsWith("nodetool.input.") &&
      typeof inputName === "string" &&
      Object.hasOwn(params, inputName) &&
      params[inputName] !== undefined
    ) {
      data["value"] = params[inputName];
    }
    const editorNode: NonNullable<SnapshotOutput["graph"]>["nodes"][number] =
      { id: String(node["id"] ?? ""), type, data };
    for (const key of [
      "parent_id",
      "ui_properties",
      "dynamic_properties",
      "dynamic_inputs",
      "dynamic_outputs",
      "sync_mode"
    ]) {
      if (node[key] !== undefined) {
        editorNode[key] = node[key];
      }
    }
    return editorNode;
  });
  // A queued run's placeholder row holds an empty graph; nothing to reopen.
  if (nodes.length === 0) {
    return null;
  }
  const edges = raw["edges"].filter(isRecord).map((edge) => {
    const edgeType = edge["edge_type"] ?? edge["type"];
    const editorEdge: NonNullable<SnapshotOutput["graph"]>["edges"][number] = {
      source: String(edge["source"] ?? ""),
      sourceHandle: String(edge["sourceHandle"] ?? ""),
      target: String(edge["target"] ?? ""),
      targetHandle: String(edge["targetHandle"] ?? "")
    };
    if (typeof edge["id"] === "string") {
      editorEdge.id = edge["id"];
    }
    if (isRecord(edge["ui_properties"])) {
      editorEdge.ui_properties = edge["ui_properties"] as Record<
        string,
        string
      >;
    }
    if (typeof edgeType === "string") {
      editorEdge.edge_type = edgeType;
    }
    return editorEdge;
  });
  return { nodes, edges };
}

function toBackgroundJobResponse(job: JobModel): BackgroundJobResponse {
  return {
    job_id: job.id,
    project_id: job.project_id,
    status: job.status,
    workflow_id: job.workflow_id,
    created_at: job.started_at ?? null,
    is_running: job.status === "running" || job.status === "scheduled",
    is_completed:
      job.status === "completed" ||
      job.status === "failed" ||
      job.status === "cancelled"
  };
}

function toTriggerRegistrationResponse(
  registration: TriggerRegistration
): TriggerRegistrationResponse {
  return {
    id: registration.id,
    workflow_id: registration.workflow_id,
    node_id: registration.node_id,
    kind: registration.kind,
    enabled: registration.enabled === 1,
    last_fired_at: registration.last_fired_at,
    last_error: registration.last_error,
    disabled_reason: registration.disabled_reason,
    consecutive_failures: registration.consecutive_failures,
    run_count: registration.run_count,
    expires_at: registration.expires_at,
    max_runs: registration.max_runs
  };
}

async function requireOwnedRegistration(
  id: string,
  userId: string
): Promise<TriggerRegistration> {
  const registration = (await TriggerRegistration.get(
    id
  )) as TriggerRegistration | null;
  if (!registration || registration.user_id !== userId) {
    throwApiError(ApiErrorCode.NOT_FOUND, "Trigger registration not found");
  }
  return registration;
}

export const jobsRouter = router({
  list: protectedProcedure
    .input(listInput)
    .output(listOutput)
    .query(async ({ ctx, input }) => {
      try {
        return await listJobs(ctx.userId, input);
      } catch (error) {
        if (error instanceof RangeError) {
          throw new TRPCError({ code: "BAD_REQUEST", message: error.message });
        }
        throw error;
      }
    }),

  get: protectedProcedure
    .input(getInput)
    .output(jobResponse)
    .query(async ({ ctx, input }) => {
      const job = await getJob(ctx.userId, input.id);
      if (!job) {
        throwApiError(ApiErrorCode.NOT_FOUND, "Job not found");
      }
      return job;
    }),

  snapshot: protectedProcedure
    .input(snapshotInput)
    .output(snapshotOutput)
    .query(async ({ ctx, input }) => {
      const job = (await Job.get(input.id)) as JobModel | null;
      if (!job || job.user_id !== ctx.userId) {
        throwApiError(ApiErrorCode.NOT_FOUND, "Job not found");
      }
      const params = isRecord(job.params) ? job.params : {};
      return {
        id: job.id,
        workflow_id: job.workflow_id,
        name: job.name || null,
        started_at: job.started_at ?? null,
        graph: isRecord(job.graph) ? toEditorGraph(job.graph, params) : null,
        params: isRecord(job.params) ? job.params : null
      };
    }),

  cancel: protectedProcedure
    .input(cancelInput)
    .output(cancelOutput)
    .mutation(async ({ ctx, input }) => {
      const daemonTriggers =
        ctx.userId === LOCAL_DAEMON_OWNER_ID ? getDaemonTriggersClient() : null;
      if (daemonTriggers) {
        const result = await callDaemonTriggersRpc(
          daemonTriggers,
          "jobs.cancel",
          { id: input.id }
        );
        const cancelled = cancelOutput.parse(result);
        // Also cancel any in-process interactive run held by this server.
        cancelLocalRuns(ctx.userId, new Set([cancelled.job_id]));
        return cancelled;
      }
      const job = (await Job.get(input.id)) as JobModel | null;
      if (!job || job.user_id !== ctx.userId) {
        throwApiError(ApiErrorCode.NOT_FOUND, "Job not found");
      }
      // A conditional write: a run that finished between the read above and
      // this cancel keeps its terminal status, cost and timestamps.
      if (await Job.markCancelledIfActive(job.id, ctx.userId)) {
        // The row is the record; this stops the run itself, when this
        // process holds it. Another instance's poller picks up the row.
        cancelLocalRuns(ctx.userId, new Set([job.id]));
      }
      const current = (await Job.get(job.id)) as JobModel | null;
      return toBackgroundJobResponse(current ?? job);
    }),

  // ── triggersRunning (GET /api/jobs/triggers/running) ────────────────────
  // The caller's enabled trigger registrations — the set the host's ingestion
  // adapters (webhook route, scheduler, file watcher) are currently listening
  // for — plus the ones the dispatcher disarmed. A trigger that stopped on
  // its own is exactly what a workflow list has to surface, and dropping it
  // from this response made it vanish silently instead (PRD §8).
  // `enabled` distinguishes the two.
  triggersRunning: protectedProcedure
    .output(runningTriggersOutput)
    .query(async ({ ctx }) => {
      const daemonTriggers =
        ctx.userId === LOCAL_DAEMON_OWNER_ID ? getDaemonTriggersClient() : null;
      if (daemonTriggers) {
        const result = await callDaemonTriggersRpc(
          daemonTriggers,
          "triggers.running",
          {}
        );
        return runningTriggersOutput.parse(result);
      }
      const registrations = await TriggerRegistration.findByUser(ctx.userId);
      return {
        triggers: registrations
          .filter((r) => r.enabled === 1 || r.disabled_reason !== null)
          .map((r) => toTriggerRegistrationResponse(r))
      };
    }),

  // ── triggerStart (POST /api/jobs/triggers/:id/start) ────────────────────
  triggerStart: protectedProcedure
    .input(triggerIdInput)
    .output(triggerRegistrationResponse)
    .mutation(async ({ ctx, input }) => {
      const daemonTriggers =
        ctx.userId === LOCAL_DAEMON_OWNER_ID ? getDaemonTriggersClient() : null;
      if (daemonTriggers) {
        const result = await callDaemonTriggersRpc(
          daemonTriggers,
          "triggers.start",
          { id: input.id }
        );
        return triggerRegistrationResponse.parse(result);
      }
      const registration = await requireOwnedRegistration(input.id, ctx.userId);
      const wasEnabled = registration.enabled === 1;
      // A schedule that cannot compute a fire time would arm silently and
      // never fire. Say so now.
      const cron = scheduleCronSettings(registration);
      const scheduleError = cron
        ? cronScheduleError(cron.expr, cron.timezone)
        : null;
      if (scheduleError) {
        throw new TRPCError({ code: "BAD_REQUEST", message: scheduleError });
      }
      // Re-arming is a fresh start: a registration the dispatcher gave up on
      // would otherwise disable itself again one failure later.
      rearmTrigger(registration);
      if (!wasEnabled) {
        // A cron schedule counts from the moment it is switched on.
        anchorCronSchedule(registration, Date.now());
      }
      await registration.save();
      if (!wasEnabled) {
        await RunEvent.appendEvent(
          registration.workflow_id,
          "TriggerRegistered",
          {
            registration_id: registration.id,
            workflow_id: registration.workflow_id,
            kind: registration.kind
          },
          registration.node_id
        );
      }
      return toTriggerRegistrationResponse(registration);
    }),

  // ── triggerStop (POST /api/jobs/triggers/:id/stop) ──────────────────────
  triggerStop: protectedProcedure
    .input(triggerIdInput)
    .output(triggerRegistrationResponse)
    .mutation(async ({ ctx, input }) => {
      const daemonTriggers =
        ctx.userId === LOCAL_DAEMON_OWNER_ID ? getDaemonTriggersClient() : null;
      if (daemonTriggers) {
        const result = await callDaemonTriggersRpc(
          daemonTriggers,
          "triggers.stop",
          { id: input.id }
        );
        return triggerRegistrationResponse.parse(result);
      }
      const registration = await requireOwnedRegistration(input.id, ctx.userId);
      registration.enabled = 0;
      // A person switched it off; clear any dispatcher verdict so the UI does
      // not keep explaining a stop the user made themselves.
      registration.disabled_reason = null;
      await registration.save();
      return toTriggerRegistrationResponse(registration);
    })
});
