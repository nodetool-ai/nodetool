/** Job reads shared by the tRPC router and the read guest. */

import { Job } from "@nodetool-ai/models/reads";
import type {
  JobResponse,
  ListInput,
  ListOutput
} from "@nodetool-ai/protocol/api-schemas/jobs.js";
import { inIdOrder, underPersonal } from "./scope.js";

export function toJobResponse(job: Job, includeOutputs: boolean): JobResponse {
  return {
    id: job.id,
    user_id: job.user_id,
    project_id: job.project_id,
    job_type: "workflow" as const,
    status: job.status,
    name: job.name ?? null,
    workflow_id: job.workflow_id,
    started_at: job.started_at ?? null,
    finished_at: job.finished_at ?? null,
    error: job.error ?? null,
    cost: job.cost ?? null,
    outputs: includeOutputs ? job.runOutputs() : null
  };
}

/** One of the caller's jobs, with its outputs. */
export async function getJob(userId: string, id: string): Promise<JobResponse | null> {
  const job = await Job.get<Job>(id);
  return job && job.user_id === userId ? toJobResponse(underPersonal(job), true) : null;
}

/** The caller's jobs with these full ids, with their outputs. */
export async function getJobs(
  userId: string,
  ids: readonly string[]
): Promise<JobResponse[]> {
  const rows = (await Job.getMany<Job>(ids)).filter((job) => job.user_id === userId);
  return inIdOrder(ids, rows).map((job) => toJobResponse(underPersonal(job), true));
}

/** One page of the caller's jobs. A malformed cursor throws a RangeError. */
export async function listJobs(userId: string, input: ListInput): Promise<ListOutput> {
  const page: Parameters<typeof Job.paginate>[1] = {
    limit: input.limit,
    workflowId: input.workflow_id,
    startKey: input.start_key
  };
  if (input.project_id !== undefined) page.projectId = input.project_id;
  const [jobs, nextStartKey] = await Job.paginate(userId, page);
  return {
    jobs: jobs.map((job) => toJobResponse(underPersonal(job), input.include_outputs)),
    next_start_key: nextStartKey || null
  };
}
