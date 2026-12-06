import useOnboardingStore from "../../stores/OnboardingStore";
import { noteFirstResult } from "../firstResult";
import { recordFirstResult } from "../analytics";

jest.mock("../analytics", () => ({ recordFirstResult: jest.fn() }));

const mockRecord = jest.mocked(recordFirstResult);

beforeEach(() => {
  mockRecord.mockReset();
  useOnboardingStore.setState({ firstResult: false });
});

describe("noteFirstResult", () => {
  it("retires the starters and records the result once", () => {
    noteFirstResult("chat");
    noteFirstResult("workflow");
    expect(useOnboardingStore.getState().firstResult).toBe(true);
    expect(mockRecord).toHaveBeenCalledTimes(1);
    expect(mockRecord).toHaveBeenCalledWith("chat");
  });

  // Audit F13: the store write sat inside the analytics error guard.
  it("retires the starters before it reaches analytics", () => {
    let retiredWhenRecorded = false;
    mockRecord.mockImplementation(() => {
      retiredWhenRecorded = useOnboardingStore.getState().firstResult;
    });
    noteFirstResult("chat");
    expect(retiredWhenRecorded).toBe(true);
  });
});
