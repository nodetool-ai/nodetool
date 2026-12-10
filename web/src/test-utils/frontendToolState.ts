/**
 * A tool test reads two or three members of `FrontendToolState` and has to
 * supply every one of them, so a new member on the interface would otherwise
 * break each test that stands the state up.
 */
import {
  FrontendToolRegistry,
  type FrontendToolState
} from "../lib/tools/frontendTools";

export const makeFrontendToolState = (
  overrides: Partial<FrontendToolState> = {}
): FrontendToolState => ({
  nodeMetadata: {},
  currentWorkflowId: "wf-1",
  getWorkflow: jest.fn(),
  addWorkflow: jest.fn(),
  removeWorkflow: jest.fn(),
  getNodeStore: jest.fn(),
  updateWorkflow: jest.fn(),
  saveWorkflow: jest.fn(),
  getCurrentWorkflow: jest.fn(),
  setCurrentWorkflowId: jest.fn(),
  fetchWorkflow: jest.fn(),
  newWorkflow: jest.fn(),
  createNew: jest.fn(),
  searchTemplates: jest.fn(),
  copy: jest.fn(),
  ...overrides
});

/** Runs a registered frontend tool the way the agent does, with an empty tool state. */
export const runFrontendTool = async (
  name: string,
  args: Record<string, unknown>
): Promise<Record<string, unknown>> => {
  const tool = FrontendToolRegistry.get(name);
  if (!tool) {
    throw new Error(`Tool not registered: ${name}`);
  }
  return (await tool.execute(args as never, {
    getState: () => ({}) as FrontendToolState,
    abortSignal: new AbortController().signal
  })) as Record<string, unknown>;
};
