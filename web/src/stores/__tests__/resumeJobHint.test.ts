import { getPendingResumeJobId, setPendingResumeJobId } from "../resumeJobHint";

afterEach(() => setPendingResumeJobId(null));

describe("resumeJobHint", () => {
  it("has no hint by default", () => {
    expect(getPendingResumeJobId()).toBeNull();
  });

  it("parks a job id for the next handshake", () => {
    setPendingResumeJobId("job-1");
    expect(getPendingResumeJobId()).toBe("job-1");
  });

  it("clears the hint when set to null", () => {
    setPendingResumeJobId("job-1");
    setPendingResumeJobId(null);
    expect(getPendingResumeJobId()).toBeNull();
  });
});
