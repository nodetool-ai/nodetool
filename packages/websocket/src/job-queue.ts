/**
 * FIFO queue for run requests waiting on a concurrency slot.
 *
 * Each WebSocket connection owns its pending requests. The job execution
 * manager coordinates the user's concurrency slots across connections.
 *
 * It is generic over the request type (only `job_id`/`workflow_id` are needed)
 * so it stays decoupled from any particular `RunJobRequest` definition, and so
 * it can be unit-tested in isolation.
 */

/** Minimal shape the queue needs from a queued run request. */
export interface QueueableJob {
  job_id?: string | null;
  workflow_id?: string | null;
  /** When true, the run may start even if its workflow already has a run in flight. */
  concurrent?: boolean;
}

export interface QueuedPosition {
  jobId: string;
  workflowId: string | null;
  /** 1-based position in the pending queue (1 = starts next). */
  position: number;
  concurrent: boolean;
}

export class JobConcurrencyQueue<T extends QueueableJob = QueueableJob> {
  private pending: T[] = [];

  /** Number of runs waiting to start. */
  get size(): number {
    return this.pending.length;
  }

  /** Append a request and return its 1-based position in the queue. */
  enqueue(req: T): number {
    this.pending.push(req);
    return this.pending.length;
  }

  /** Current 1-based position, or zero once this request has left the queue. */
  positionOf(req: T, previousPosition: number): number {
    if (this.pending[previousPosition - 1] === req) return previousPosition;
    return this.pending.indexOf(req) + 1;
  }

  /** Remove and return the next request to run (FIFO), or undefined if empty. */
  dequeue(): T | undefined {
    return this.pending.shift();
  }

  /**
   * Remove a still-queued request by job id (e.g. the user cancelled it before
   * it started). Returns the removed request, or undefined if it was not
   * queued (already running or unknown).
   */
  remove(jobId: string): T | undefined {
    const index = this.pending.findIndex((r) => r.job_id === jobId);
    if (index === -1) return undefined;
    return this.pending.splice(index, 1)[0];
  }

  /** Current queued jobs with their (recomputed) 1-based positions. */
  positions(): QueuedPosition[] {
    return this.pending.map((req, index) => ({
      jobId: req.job_id ?? "",
      workflowId: req.workflow_id ?? null,
      position: index + 1,
      concurrent: req.concurrent ?? false
    }));
  }
}
