import {
  noteWorkflowCreatedHere,
  wasWorkflowCreatedHere
} from "../workflowsCreatedHere";

describe("workflowsCreatedHere", () => {
  it("recognizes only ids this page noted", () => {
    expect(wasWorkflowCreatedHere("wf-unknown")).toBe(false);
    noteWorkflowCreatedHere("wf-1");
    expect(wasWorkflowCreatedHere("wf-1")).toBe(true);
    expect(wasWorkflowCreatedHere("wf-2")).toBe(false);
  });
});
