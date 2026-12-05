import {
  __resetRenderBatchQueueForTests,
  runRenderBatch
} from "../renderBatchQueue";
import {
  useStoryboardGenerationStore,
  type ShotJobState
} from "../../../stores/storyboard/StoryboardGenerationStore";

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
});
