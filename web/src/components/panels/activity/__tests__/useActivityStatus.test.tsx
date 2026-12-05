import { act, renderHook } from "@testing-library/react";
import { useActivityStatus } from "../useActivityStatus";
import { useActivitySessionStore } from "../../../../stores/ActivitySessionStore";
import { useGenerationActivityStore } from "../../../../stores/GenerationActivityStore";
import type { Job } from "../../../../stores/ApiTypes";

let mockJobs: Job[] = [];
jest.mock("../../../../hooks/useRunningJobs", () => ({
  useRunningJobs: () => ({ data: mockJobs })
}));

const job = (id: string, status: string, extra: Partial<Job> = {}): Job =>
  ({ id, user_id: "u", job_type: "workflow", workflow_id: "wf", status, ...extra }) as Job;

describe("useActivityStatus", () => {
  beforeEach(() => {
    mockJobs = [];
    useActivitySessionStore.getState().reset();
    useGenerationActivityStore.setState({ generations: {} });
  });

  it("stays hidden for someone who has run nothing this session", () => {
    mockJobs = [job("old", "completed")];
    const { result } = renderHook(() => useActivityStatus(false));
    expect(result.current.visible).toBe(false);
  });

  it("appears while something runs and counts it", () => {
    mockJobs = [job("a", "running"), job("b", "queued")];
    const { result } = renderHook(() => useActivityStatus(false));
    expect(result.current).toMatchObject({ visible: true, state: "running", running: 2 });
  });

  it("reports a failure that finished this session until the panel is seen", () => {
    mockJobs = [job("a", "running")];
    const { result, rerender } = renderHook(
      ({ open }: { open: boolean }) => useActivityStatus(open),
      { initialProps: { open: false } }
    );
    mockJobs = [job("a", "failed", { error: "Boom" })];
    act(() => rerender({ open: false }));
    expect(result.current).toMatchObject({ visible: true, state: "failed", failed: 1 });
    act(() => rerender({ open: true }));
    expect(result.current.state).toBe("idle");
    expect(result.current.visible).toBe(true);
  });

  it("says done once a run finished", () => {
    mockJobs = [job("a", "running")];
    const { result, rerender } = renderHook(() => useActivityStatus(false));
    mockJobs = [job("a", "completed")];
    act(() => rerender());
    expect(result.current.state).toBe("done");
  });

  it("counts a run that started and finished between two looks", () => {
    mockJobs = [job("old", "completed")];
    const { result, rerender } = renderHook(() => useActivityStatus(false));
    expect(result.current.visible).toBe(false);
    mockJobs = [job("fast", "completed"), job("old", "completed")];
    act(() => rerender());
    expect(result.current).toMatchObject({ visible: true, state: "done" });
  });
});
