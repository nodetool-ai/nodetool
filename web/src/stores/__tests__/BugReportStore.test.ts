import { openBugReport, useBugReportStore } from "../BugReportStore";
import type { BugReportContext } from "../../utils/bugReportBundle";

beforeEach(() => useBugReportStore.setState({ context: null }));

describe("BugReportStore", () => {
  const context = { source: "test" } as unknown as BugReportContext;

  it("holds the context while the dialog is open", () => {
    useBugReportStore.getState().open(context);
    expect(useBugReportStore.getState().context).toBe(context);
  });

  it("clears the context on close", () => {
    useBugReportStore.getState().open(context);
    useBugReportStore.getState().close();
    expect(useBugReportStore.getState().context).toBeNull();
  });

  it("opens from outside React through openBugReport", () => {
    openBugReport(context);
    expect(useBugReportStore.getState().context).toBe(context);
  });
});
