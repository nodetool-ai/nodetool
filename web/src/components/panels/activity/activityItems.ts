import type { Job } from "../../../stores/ApiTypes";
import type { GenerationActivity } from "../../../stores/GenerationActivityStore";

/** Job statuses that mean the run is still going or waiting to start. */
const ACTIVE_JOB_STATUSES = new Set([
  "running",
  "queued",
  "scheduled",
  "starting"
]);

export const isJobActive = (job: Job): boolean =>
  ACTIVE_JOB_STATUSES.has(job.status ?? "");

export const isJobFailed = (job: Job): boolean =>
  job.status === "failed" || job.status === "timed_out" || !!job.error;

export const isGenerationActive = (generation: GenerationActivity): boolean =>
  generation.status === "generating";

export const isGenerationFailed = (generation: GenerationActivity): boolean =>
  generation.status === "failed";

export type ActivityFilter = "all" | "running" | "failed";

export interface ActivityCounts {
  all: number;
  running: number;
  failed: number;
}

/** Counts across workflow runs and media generations together. */
export const countActivity = (
  jobs: readonly Job[],
  generations: readonly GenerationActivity[]
): ActivityCounts => {
  const counts: ActivityCounts = {
    all: jobs.length + generations.length,
    running: 0,
    failed: 0
  };
  for (const job of jobs) {
    if (isJobActive(job)) {
      counts.running += 1;
    } else if (isJobFailed(job)) {
      counts.failed += 1;
    }
  }
  for (const generation of generations) {
    if (isGenerationActive(generation)) {
      counts.running += 1;
    } else if (isGenerationFailed(generation)) {
      counts.failed += 1;
    }
  }
  return counts;
};

const jobTime = (job: Job): number => {
  const iso = job.finished_at || job.started_at;
  const time = iso ? new Date(iso).getTime() : NaN;
  return isNaN(time) ? 0 : time;
};

/** Running and queued runs first, then the rest, newest first. */
export const orderJobs = (jobs: readonly Job[]): Job[] =>
  [...jobs].sort((a, b) => {
    const activeA = isJobActive(a) ? 1 : 0;
    const activeB = isJobActive(b) ? 1 : 0;
    if (activeA !== activeB) {
      return activeB - activeA;
    }
    return jobTime(b) - jobTime(a);
  });

export const filterJobs = (jobs: readonly Job[], filter: ActivityFilter): Job[] =>
  filter === "all"
    ? [...jobs]
    : jobs.filter((job) =>
        filter === "running" ? isJobActive(job) : !isJobActive(job) && isJobFailed(job)
      );

export const filterGenerations = (
  generations: readonly GenerationActivity[],
  filter: ActivityFilter
): GenerationActivity[] =>
  filter === "all"
    ? [...generations]
    : generations.filter((generation) =>
        filter === "running"
          ? isGenerationActive(generation)
          : isGenerationFailed(generation)
      );
