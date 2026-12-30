import { createMemoryHost } from "@nodetool-ai/editor-host-memory";

const id = "0123456789abcdef0123456789abcdef";
const host = createMemoryHost({
  documents: [{
    kind: "workflow",
    id,
    document: { id, name: "Original", graph: { nodes: [], edges: [] } }
  }]
});
const workflow = { kind: "workflow" as const, id, userId: host.userId };
const revisions: number[] = [];
const unsubscribe = host.documents.subscribe(workflow.kind, id, (event) => {
  if (event) {
    revisions.push(event.revision);
  }
});
try {
  await host.documents.applyOp({
    ...workflow,
    op: { op: "setWorkflowMeta", name: "Edited" },
    mutationId: "a".repeat(32),
    expectedRevision: 0
  });
  await host.documents.undo({
    ...workflow,
    mutationId: "b".repeat(32),
    expectedRevision: 1
  });
  const snapshot = await host.documents.getSnapshot<{ name: string }>(workflow);
  if (snapshot.document.name !== "Original" || revisions.join() !== "1,2") {
    throw new Error("Workflow undo or subscription failed");
  }
  const script = await host.jsScripts.create({ name: "Packed script", projectId: host.projectId });
  const ref = { kind: "jsscript" as const, id: script.id, userId: host.userId };
  await host.documents.applyBatch({
    ...ref,
    ops: [{ op: "setCode", code: "return 42" }, { op: "upsertInputPort", port: { name: "n", type: "int" } }],
    mutationId: "c".repeat(32),
    expectedRevision: 0
  });
  await host.documents.checkpoint({ ...ref, expectedRevision: 1 });
  const { document: saved } = await host.jsScripts.get(script.id);
  if (saved.code !== "return 42" || saved.inputs[0]?.name !== "n") {
    throw new Error("JS Script checkpoint failed");
  }
} finally {
  unsubscribe();
  host.dispose();
}
document.body.dataset.ready = "true";
