/**
 * renderBatchQueue
 *
 * Runs a board's batch render a few shots at a time. The batch buttons used to
 * send one provider request per pending shot in a single loop, so a long board
 * put every request in flight together. A shot here is started, then awaited
 * until its job leaves the generation store's active set, before the next one
 * takes its place.
 */

import {
  useStoryboardGenerationStore,
  type ShotJobKind
} from "../../stores/storyboard/StoryboardGenerationStore";

/** Shots a batch keeps rendering at once. */
export const RENDER_BATCH_CONCURRENCY = 4;

/** Maximum shots Google Flow's native Creative Agent handles in one batch turn. */
export const GOOGLE_FLOW_BATCH_CONCURRENCY = 24;

/** Concurrency limit for a storyboard batch render given the target provider. */
export const renderBatchConcurrencyForProvider = (
  provider?: string | null
): number =>
  provider === "google_flow"
    ? GOOGLE_FLOW_BATCH_CONCURRENCY
    : RENDER_BATCH_CONCURRENCY;

/**
 * Shots waiting for a slot or rendering in a batch, as `kind:shotId`. A second
 * click on the batch button while the first batch is still working through its
 * queue must not start the waiting shots twice.
 */
const batchedShots = new Set<string>();

const isShotRendering = (shotId: string): boolean => {
  const { shotJobs, productionJobs } = useStoryboardGenerationStore.getState();
  return [shotJobs[shotId], ...Object.values(productionJobs)].some(
    (job) =>
      job?.shotId === shotId &&
      (job.status === "queued" || job.status === "running")
  );
};

/** Resolves once the shot has no queued or running job. */
const shotSettled = (shotId: string): Promise<void> =>
  new Promise((resolve) => {
    if (!isShotRendering(shotId)) {
      resolve();
      return;
    }
    const unsubscribe = useStoryboardGenerationStore.subscribe(() => {
      if (!isShotRendering(shotId)) {
        unsubscribe();
        resolve();
      }
    });
  });

/**
 * Start `start` for each shot id, at most `limit` rendering at once. A shot
 * already in a batch of the same kind is left to that batch. A start that
 * throws has recorded its own failure, so the batch moves on. Passing `boardId`
 * lets `cancelBoardGenerations(boardId)` stop remaining queued shots before
 * they dispatch.
 */
export async function runRenderBatch(
  kind: ShotJobKind,
  shotIds: readonly string[],
  start: (shotId: string, batchId?: string) => Promise<void>,
  limit: number = RENDER_BATCH_CONCURRENCY,
  boardId?: string
): Promise<void> {
  const seen = new Set<string>();
  const queue = shotIds.filter((shotId) => {
    if (seen.has(shotId) || batchedShots.has(`${kind}:${shotId}`)) {
      return false;
    }
    seen.add(shotId);
    return true;
  });
  for (const shotId of queue) {
    batchedShots.add(`${kind}:${shotId}`);
  }
  const batchId = queue.length > 1 ? crypto.randomUUID() : undefined;
  const initialState = useStoryboardGenerationStore.getState();
  const startBoardEpoch = boardId
    ? (initialState.cancelEpochByBoard[boardId] ?? 0)
    : 0;
  const startShotEpochs = new Map<string, number>(
    queue.map((shotId) => [shotId, initialState.cancelEpochByShot[shotId] ?? 0])
  );
  const isBoardCancelled = (): boolean =>
    boardId !== undefined &&
    (useStoryboardGenerationStore.getState().cancelEpochByBoard[boardId] ?? 0) !==
      startBoardEpoch;
  const isShotCancelled = (shotId: string): boolean =>
    (useStoryboardGenerationStore.getState().cancelEpochByShot[shotId] ?? 0) !==
    (startShotEpochs.get(shotId) ?? 0);

  let next = 0;
  const workers = Array.from(
    { length: Math.max(1, Math.min(limit, queue.length)) },
    async () => {
      for (;;) {
        const shotId = queue[next++];
        if (shotId === undefined) {
          return;
        }
        try {
          if (isBoardCancelled() || isShotCancelled(shotId)) {
            continue;
          }
          await start(shotId, batchId);
          await shotSettled(shotId);
        } catch {
          // Recorded on the shot by the start itself.
        } finally {
          batchedShots.delete(`${kind}:${shotId}`);
        }
      }
    }
  );
  await Promise.all(workers);
}

export const __resetRenderBatchQueueForTests = (): void => {
  batchedShots.clear();
};
