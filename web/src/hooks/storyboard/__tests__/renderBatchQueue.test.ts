import {
  __resetRenderBatchQueueForTests,
  runRenderBatch
} from "../../../editor_host/storyboard/renderBatchQueue";
import {
  useStoryboardGenerationStore,
  type ShotJobState
} from "../../../editor_host/storyboard/StoryboardGenerationStore";

const setJob = (shotId: string, status: ShotJobState["status"]): void => {
  useStoryboardGenerationStore.setState((state) => ({
    shotJobs: {
      ...state.shotJobs,
      [shotId]: { shotId, boardId: "b1", jobId: `job-${shotId}`, kind: "clip", status }
    }
  }));
};

const flush = async (): Promise<void> => {
  await new Promise((resolve) => setTimeout(resolve, 0));
};

beforeEach(() => {
  __resetRenderBatchQueueForTests();
  useStoryboardGenerationStore.setState({ shotJobs: {}, productionJobs: {} });
});

describe("runRenderBatch", () => {
  it("starts the next shot only when a running one settles", async () => {
    const started: string[] = [];
    const start = async (shotId: string): Promise<void> => {
      started.push(shotId);
      setJob(shotId, "running");
    };

    const batch = runRenderBatch("clip", ["s1", "s2", "s3"], start, 2);
    await flush();
    expect(started).toEqual(["s1", "s2"]);

    setJob("s1", "completed");
    await flush();
    expect(started).toEqual(["s1", "s2", "s3"]);

    setJob("s2", "failed");
    setJob("s3", "completed");
    await batch;
  });

  it("moves on when a shot cannot start", async () => {
    const started: string[] = [];
    const start = async (shotId: string): Promise<void> => {
      started.push(shotId);
      if (shotId === "s1") {
        throw new Error("no model");
      }
    };

    await runRenderBatch("clip", ["s1", "s2"], start, 1);

    expect(started).toEqual(["s1", "s2"]);
  });

  it("does not start a shot that an earlier batch still holds", async () => {
    const started: string[] = [];
    const start = async (shotId: string): Promise<void> => {
      started.push(shotId);
      setJob(shotId, "running");
    };

    const first = runRenderBatch("clip", ["s1", "s2"], start, 1);
    await flush();
    const second = runRenderBatch("clip", ["s1", "s2"], start, 1);
    await flush();
    expect(started).toEqual(["s1"]);

    setJob("s1", "completed");
    await flush();
    setJob("s2", "completed");
    await Promise.all([first, second]);
    expect(started).toEqual(["s1", "s2"]);
  });

  it("assigns a shared batchId only when more than one shot remains after deduplication (F16)", async () => {
    const calls: Array<{ shotId: string; batchId: string | undefined }> = [];
    const start = async (shotId: string, batchId?: string): Promise<void> => {
      calls.push({ shotId, batchId });
      setJob(shotId, "running");
    };

    // Batch 1 reserves s1 and s2 (concurrency 1: s1 starts, s2 waits in queue).
    const first = runRenderBatch("keyframe", ["s1", "s2"], start, 1, "b1");
    await flush();
    expect(calls).toHaveLength(1);
    expect(calls[0].shotId).toBe("s1");
    expect(typeof calls[0].batchId).toBe("string");
    const firstBatchId = calls[0].batchId;

    // Overlapping Batch 2 targets s2 (already reserved) and s3 -> only s3 remains -> undefined batchId!
    const second = runRenderBatch("keyframe", ["s2", "s3"], start, 4, "b1");
    await flush();
    const s3Call = calls.find((c) => c.shotId === "s3");
    expect(s3Call).toEqual({ shotId: "s3", batchId: undefined });

    // Overlapping Batch 3 targets s2 (reserved) plus s4 and s5 -> 2 shots remain -> fresh shared batchId!
    const third = runRenderBatch("keyframe", ["s2", "s4", "s5"], start, 4, "b1");
    await flush();
    const s4Call = calls.find((c) => c.shotId === "s4");
    const s5Call = calls.find((c) => c.shotId === "s5");
    expect(typeof s4Call?.batchId).toBe("string");
    expect(s4Call?.batchId).toBe(s5Call?.batchId);
    expect(s4Call?.batchId).not.toBe(firstBatchId);

    // Duplicate ids collapse to a singleton -> undefined batchId.
    const dup = runRenderBatch("keyframe", ["s6", "s6"], start, 4, "b1");
    await flush();
    const s6Call = calls.find((c) => c.shotId === "s6");
    expect(s6Call).toEqual({ shotId: "s6", batchId: undefined });

    setJob("s1", "completed");
    await flush();
    const s2Call = calls.find((c) => c.shotId === "s2");
    expect(s2Call).toEqual({ shotId: "s2", batchId: firstBatchId });

    for (const id of ["s2", "s3", "s4", "s5", "s6"]) {
      setJob(id, "completed");
    }
    await Promise.all([first, second, third, dup]);
  });
});
