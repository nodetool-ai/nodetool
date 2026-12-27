/**
 * The document routers load a row by an exact 12-character prefix of its id,
 * the form agent-facing tools hand out. Every write after that load must use
 * the loaded row's full id: the conditional updates and the thread cleanup
 * match ids exactly, so a prefix would match nothing.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  Message,
  ModelObserver,
  Thread,
  WorkflowShare,
  initTestDb,
  recordSignIn
} from "@nodetool-ai/models";

import { appRouter } from "../src/trpc/router.js";
import { createCallerFactory } from "../src/trpc/index.js";
import type { Context } from "../src/trpc/context.js";
import { exportApplicationBundle } from "../src/lib/applications-service.js";

const USER_ID = "user-1";
const COLLABORATOR_ID = "user-2";

const createCaller = createCallerFactory(appRouter);
const caller = (userId = USER_ID) =>
  createCaller({
    userId,
    registry: {} as never,
    apiOptions: { metadataRoots: [], registry: {} as never } as never,
    pythonBridge: {} as never,
    getPythonBridgeReady: () => false
  } as Context);

const short = (id: string): string => id.slice(0, 12);

describe("document routers with short ids", () => {
  beforeEach(() => {
    initTestDb();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    ModelObserver.clear();
  });

  it("updates a sketch named by its short id", async () => {
    const doc = await caller().sketch.create({
      name: "Sketch",
      projectId: "default",
      width: 64,
      height: 64
    });
    const updated = await caller().sketch.update({
      id: short(doc.id),
      name: "Renamed"
    });
    expect(updated.name).toBe("Renamed");
  });

  it("updates a timeline named by its short id", async () => {
    const seq = await caller().timeline.create({
      name: "Cut",
      projectId: "default"
    });
    const updated = await caller().timeline.update({
      id: short(seq.id),
      name: "Final cut"
    });
    expect(updated.name).toBe("Final cut");
  });

  it("updates a storyboard named by its short id", async () => {
    const board = await caller().storyboards.create({ name: "Board" });
    const updated = await caller().storyboards.update({
      id: short(board.id),
      name: "Shots"
    });
    expect(updated.name).toBe("Shots");
  });

  it("deletes a thread's messages when the thread is named by its short id", async () => {
    const thread = (await Thread.create({
      user_id: USER_ID,
      title: "Chat"
    })) as Thread;
    await Message.create({
      thread_id: thread.id,
      user_id: USER_ID,
      role: "user",
      content: "hello"
    });

    await caller().threads.delete({ id: short(thread.id) });

    const [remaining] = await Message.paginate(thread.id, { limit: 10 });
    expect(remaining).toEqual([]);
  });

  it("resolves short ids across applications budget, invocations, releases, deployments, and workflow bindings", async () => {
    vi.stubEnv("NODETOOL_ENV", "production");

    const workflow = await caller().workflows.create({
      name: "App backing workflow",
      access: "private",
      graph: { nodes: [{ id: "n1", type: "nodetool.text.Concat" }], edges: [] }
    });

    // Creating from a short workflow id must store the full workflow id.
    const app = await caller().applications.create({
      name: "Short ID App",
      projectId: "default",
      fromWorkflowId: short(workflow.id)
    });
    expect(app.document.operations[0]?.workflowId).toBe(workflow.id);

    // Listing by a short workflow id must match the app.
    const listed = await caller().applications.list({
      workflowId: short(workflow.id)
    });
    expect(listed.map((item) => item.id)).toEqual([app.id]);

    const shortAppId = short(app.id);

    // Budget set on the full id must be read and enforced when invoked with a short id.
    await caller().applications.setBudget({
      id: shortAppId,
      period: "total",
      maxUsd: 1,
      maxInvocations: 1
    });
    const budget = await caller().applications.budget({ id: shortAppId });
    expect(budget).toMatchObject({
      applicationId: app.id,
      maxUsd: 1,
      maxInvocations: 1
    });

    const first = await caller().applications.beginInvocation({
      id: shortAppId,
      invocationId: "inv-1",
      operationId: "main",
      estimatedUsd: 0.25
    });
    expect(first.applicationId).toBe(app.id);

    // A second invocation using the short id must hit the budget ceiling, not bypass it.
    await expect(
      caller().applications.beginInvocation({
        id: shortAppId,
        invocationId: "inv-2",
        operationId: "main",
        estimatedUsd: 0.25
      })
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: /used 1 of its 1/i
    });

    const settled = await caller().applications.settleInvocation({
      id: shortAppId,
      invocationId: "inv-1",
      actualUsd: 0.4,
      status: "completed"
    });
    expect(settled).toMatchObject({
      applicationId: app.id,
      actualUsd: 0.4,
      status: "completed"
    });

    const usage = await caller().applications.usage({ id: shortAppId });
    expect(usage).toMatchObject({ invocations: 1, spentUsd: 0.4 });

    const invocations = await caller().applications.invocations({
      id: shortAppId
    });
    expect(invocations).toHaveLength(1);
    expect(invocations[0]?.applicationId).toBe(app.id);

    // Publish, list versions, read released version/document, export released bundle, deploy, rollback, undeploy.
    const v1 = await caller().applications.publish({ id: shortAppId });
    const v2 = await caller().applications.publish({ id: shortAppId });
    expect(v2.version).toBe(2);

    const versions = await caller().applications.versions({ id: shortAppId });
    expect(versions.map((v) => v.version)).toEqual([2, 1]);

    const released = await caller().applications.released({ id: shortAppId });
    expect(released?.version).toBe(2);

    const releasedDoc = await caller().applications.releasedDocument({
      id: shortAppId
    });
    expect(releasedDoc?.version).toBe(2);

    const bundle = await exportApplicationBundle(USER_ID, shortAppId, {
      released: true
    });
    expect(bundle.workflows).toHaveLength(1);

    const deployed = await caller().applications.deploy({ id: shortAppId });
    expect(deployed.applicationId).toBe(app.id);

    const fetchedDeployment = await caller().applications.deployment({
      id: shortAppId
    });
    expect(fetchedDeployment?.token).toBe(deployed.token);

    const rolledBack = await caller().applications.release({
      id: shortAppId,
      version: v1.version
    });
    expect(rolledBack.version).toBe(1);

    await caller().applications.undeploy({ id: shortAppId });
    expect(
      await caller().applications.deployment({ id: shortAppId })
    ).toBeNull();
  });

  it("resolves short workflow ids across versions and sharing procedures", async () => {
    await recordSignIn({
      userId: COLLABORATOR_ID,
      email: "collab@example.com",
      displayName: "Collaborator",
      authSource: "oidc"
    });

    const workflow = await caller().workflows.create({
      name: "Shared flow",
      access: "private",
      graph: { nodes: [{ id: "v1", type: "nodetool.text.Concat" }], edges: [] }
    });
    const shortWfId = short(workflow.id);

    // Versions: create, list, update graph, restore via short id.
    const createdVersion = await caller().workflows.versions.create({
      id: shortWfId,
      name: "Snapshot 1"
    });
    expect(createdVersion.workflow_id).toBe(workflow.id);
    expect(createdVersion.version).toBe(1);

    const listedVersions = await caller().workflows.versions.list({
      id: shortWfId
    });
    expect(listedVersions.versions).toHaveLength(1);
    expect(listedVersions.versions[0]?.workflow_id).toBe(workflow.id);

    await caller().workflows.update({
      id: shortWfId,
      name: "Shared flow",
      graph: { nodes: [{ id: "v2", type: "nodetool.text.Concat" }], edges: [] }
    });

    const restored = await caller().workflows.versions.restore({
      id: shortWfId,
      version: 1
    });
    expect(restored.id).toBe(workflow.id);
    expect(restored.graph?.nodes).toEqual([
      expect.objectContaining({ id: "v1" })
    ]);

    // Sharing links: createLink, get, setLinkOptions, dismissNotice, revokeLink via short id.
    const link = await caller().workflows.sharing.createLink({
      id: shortWfId,
      role: "viewer"
    });
    expect(link.workflow_id).toBe(workflow.id);

    const shareRow = (await WorkflowShare.get(link.id)) as WorkflowShare;
    shareRow.owner_notice = "Check access";
    await shareRow.save();

    const updatedLink = await caller().workflows.sharing.setLinkOptions({
      id: shortWfId,
      share_id: link.id,
      options: { allow_history: true }
    });
    expect(updatedLink.options.allow_history).toBe(true);

    await caller().workflows.sharing.dismissNotice({
      id: shortWfId,
      share_id: link.id
    });

    const sharingState = await caller().workflows.sharing.get({
      id: shortWfId
    });
    expect(sharingState.shares).toHaveLength(1);
    expect(sharingState.shares[0]?.owner_notice).toBeNull();

    await caller().workflows.sharing.revokeLink({
      id: shortWfId,
      share_id: link.id
    });
    const afterRevoke = await caller().workflows.sharing.get({ id: shortWfId });
    expect(afterRevoke.shares[0]?.revoked_at).not.toBeNull();

    // Invitations and collaborators: invite, setInvitationOptions, setRole, removeCollaborator (owner + self-leave) via short id.
    await caller().workflows.sharing.invite({
      id: shortWfId,
      user_id: COLLABORATOR_ID,
      role: "viewer"
    });
    const updatedInvite = await caller().workflows.sharing.setInvitationOptions(
      {
        id: shortWfId,
        user_id: COLLABORATOR_ID,
        options: { allow_download: true }
      }
    );
    expect(updatedInvite.options.allow_download).toBe(true);

    const promoted = await caller().workflows.sharing.setRole({
      id: shortWfId,
      user_id: COLLABORATOR_ID,
      role: "editor"
    });
    expect(promoted.role).toBe("editor");

    // Collaborator removes themself ("leave") using short workflow id.
    await caller(COLLABORATOR_ID).workflows.sharing.removeCollaborator({
      id: shortWfId,
      user_id: COLLABORATOR_ID
    });
    expect(
      (await caller().workflows.sharing.get({ id: shortWfId })).collaborators
    ).toEqual([]);

    // Re-invite and have the owner remove the collaborator via short workflow id.
    await caller().workflows.sharing.invite({
      id: shortWfId,
      user_id: COLLABORATOR_ID,
      role: "viewer"
    });
    await caller().workflows.sharing.removeCollaborator({
      id: shortWfId,
      user_id: COLLABORATOR_ID
    });
    expect(
      (await caller().workflows.sharing.get({ id: shortWfId })).collaborators
    ).toEqual([]);
  });
});
