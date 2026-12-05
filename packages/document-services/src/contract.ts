/**
 * The cases every host that saves documents must pass. The router runs them
 * now, and a host that calls `saveDocument` in another process can run the
 * same table. A host gives the operations, and the test gives `expect`.
 */
import { emptyStoryboardDocument } from "@nodetool-ai/models/documents";
import { REF_DOCUMENT_KINDS, type RefDocumentKind } from "@nodetool-ai/protocol";
import { emptyJsScriptDocument } from "@nodetool-ai/protocol/api-schemas/js-scripts.js";

/** A document as its database row holds it. */
export interface ContractRow {
  updatedAt: string;
  schemaVersion: number;
  projectId: string;
  /** The stored row as text, without the state of its file. */
  text: string;
}

/** The fields a contract save sends. Each kind sends some of them. */
export interface ContractBody {
  name?: string;
  graph?: object;
  document?: object;
}

export interface ContractSave {
  kind: RefDocumentKind;
  id: string;
  /** The body of the save. See {@link contractBody}. */
  body: ContractBody;
  baseUpdatedAt?: string;
  mutationId?: string;
}

/** The answer to a save that was accepted. */
export interface ContractReply {
  updatedAt: string;
  /** 0 for a kind that records no schema version. */
  schemaVersion: number;
  projectId: string;
  replayed: boolean;
}

/** The answer to a save that was refused. */
export interface ContractRefusal {
  code: string;
  /** Only on UNKNOWN_FIELDS. */
  unknownFields?: string[];
  currentUpdatedAt?: string;
}

export interface ContractHost {
  /** Create a document of `kind`, and return its first revision. */
  create(kind: RefDocumentKind): Promise<{ id: string; updatedAt: string }>;
  save(save: ContractSave): Promise<ContractReply | ContractRefusal>;
  /** Commit the save and lose everything after the commit. */
  saveAndCrash(save: ContractSave): Promise<void>;
  remove(kind: RefDocumentKind, id: string): Promise<void>;
  row(kind: RefDocumentKind, id: string): Promise<ContractRow | null>;
  /** The path and the text of the project file, null when there is none. */
  file(kind: RefDocumentKind, id: string): Promise<string | null>;
  /** The number of autosave snapshots. */
  snapshots(kind: RefDocumentKind, id: string): Promise<number>;
  /** The `updated` notifications of the document since the last call. */
  notifications(id: string): number;
}

/** `expect(actual, label).toEqual(expected)` of the test runner. */
export type ContractCheck = <T>(actual: T, expected: T, label: string) => void;

export interface DocumentSaveContractCase {
  name: string;
  kind: RefDocumentKind;
  run(host: ContractHost, check: ContractCheck): Promise<void>;
}

const MUTATION_A = "a".repeat(32);
const MUTATION_B = "b".repeat(32);

/** The kinds whose saves make snapshots. */
const SNAPSHOT_KINDS: readonly RefDocumentKind[] = ["timeline", "sketch"];

/** A save body of `kind` that stores `label` in the document or its name. */
export function contractBody(kind: RefDocumentKind, label: string): ContractBody {
  switch (kind) {
    case "timeline":
      return {
        document: {
          tracks: [],
          clips: [],
          markers: [{ id: "m1", timeMs: 0, label }]
        }
      };
    case "workflow":
      return {
        name: "Contract",
        graph: {
          nodes: [
            { id: "n1", type: "nodetool.constant.String", data: { value: label } }
          ],
          edges: []
        }
      };
    case "sketch":
      return {
        document: {
          sketch: {
            version: 3,
            canvas: { width: 8, height: 8, backgroundColor: "#ffffff" },
            layers: [],
            activeLayerId: label,
            maskLayerId: null
          },
          layerBindings: []
        }
      };
    case "storyboard":
      return { document: { ...emptyStoryboardDocument(), brief: label } };
    case "jsscript":
      return { document: { ...emptyJsScriptDocument(), description: label } };
    case "script":
    case "application":
      return { name: label };
  }
}

function replyOf(answer: ContractReply | ContractRefusal): ContractReply {
  if ("code" in answer) throw new Error(`The save was refused: ${answer.code}`);
  return answer;
}

/** What must hold after a save of `label`: the row and the file hold it. */
async function checkStored(
  host: ContractHost,
  check: ContractCheck,
  kind: RefDocumentKind,
  id: string,
  label: string
): Promise<void> {
  const row = await host.row(kind, id);
  check(row?.text.includes(label), true, `the row holds ${label}`);
  const file = await host.file(kind, id);
  check(file?.includes(label), true, `the file holds ${label}`);
}

type Run = (
  host: ContractHost,
  check: ContractCheck,
  kind: RefDocumentKind
) => Promise<void>;

const lostReply: Run = async (host, check, kind) => {
  const made = await host.create(kind);
  const save: ContractSave = {
    kind,
    id: made.id,
    body: contractBody(kind, "edit-a"),
    baseUpdatedAt: made.updatedAt,
    mutationId: MUTATION_A
  };
  const first = replyOf(await host.save(save));
  const row = await host.row(kind, made.id);
  const file = await host.file(kind, made.id);
  const snapshots = await host.snapshots(kind, made.id);
  check(
    first,
    {
      updatedAt: row?.updatedAt,
      schemaVersion: row?.schemaVersion,
      projectId: row?.projectId,
      replayed: false
    },
    "the first delivery answers with the stored revision and project"
  );
  const again = replyOf(await host.save(save));
  check(again, { ...first, replayed: true }, "the replay answers as the save did");
  check(await host.row(kind, made.id), row, "the row is as the save left it");
  check(await host.file(kind, made.id), file, "the file is as the save left it");
  check(await host.snapshots(kind, made.id), snapshots, "no second snapshot");
  if (SNAPSHOT_KINDS.includes(kind)) check(snapshots, 1, "one snapshot");
  await checkStored(host, check, kind, made.id, "edit-a");
};

const editBSurvives: Run = async (host, check, kind) => {
  const made = await host.create(kind);
  const a: ContractSave = {
    kind,
    id: made.id,
    body: contractBody(kind, "edit-a"),
    baseUpdatedAt: made.updatedAt,
    mutationId: MUTATION_A
  };
  await host.save(a);
  const replayed = replyOf(await host.save(a));
  const b = replyOf(
    await host.save({
      ...a,
      body: contractBody(kind, "edit-b"),
      baseUpdatedAt: replayed.updatedAt,
      mutationId: MUTATION_B
    })
  );
  check(b.replayed, false, "B is written");
  await checkStored(host, check, kind, made.id, "edit-b");
  if (SNAPSHOT_KINDS.includes(kind)) {
    check(await host.snapshots(kind, made.id), 1, "one snapshot per cadence");
  }
};

const replayAfterB: Run = async (host, check, kind) => {
  const made = await host.create(kind);
  const a: ContractSave = {
    kind,
    id: made.id,
    body: contractBody(kind, "edit-a"),
    baseUpdatedAt: made.updatedAt,
    mutationId: MUTATION_A
  };
  const first = replyOf(await host.save(a));
  await host.save({
    ...a,
    body: contractBody(kind, "edit-b"),
    baseUpdatedAt: first.updatedAt,
    mutationId: MUTATION_B
  });
  const row = await host.row(kind, made.id);
  const file = await host.file(kind, made.id);
  host.notifications(made.id);
  const again = replyOf(await host.save(a));
  check(again, { ...first, replayed: true }, "the replay answers with revision A");
  check(await host.row(kind, made.id), row, "the row is as B left it");
  check(await host.file(kind, made.id), file, "the file is as B left it");
  check(host.notifications(made.id), 0, "a replay past its revision is silent");
  await checkStored(host, check, kind, made.id, "edit-b");
};

const otherWriter: Run = async (host, check, kind) => {
  const made = await host.create(kind);
  const a: ContractSave = {
    kind,
    id: made.id,
    body: contractBody(kind, "edit-a"),
    baseUpdatedAt: made.updatedAt,
    mutationId: MUTATION_A
  };
  const first = replyOf(await host.save(a));
  const other = replyOf(
    await host.save({
      kind,
      id: made.id,
      body: contractBody(kind, "edit-other"),
      baseUpdatedAt: first.updatedAt
    })
  );
  const replayed = replyOf(await host.save(a));
  check(replayed.updatedAt, first.updatedAt, "the replay answers with revision A");
  const refused = await host.save({
    ...a,
    body: contractBody(kind, "edit-b"),
    baseUpdatedAt: replayed.updatedAt,
    mutationId: MUTATION_B
  });
  check(
    refused,
    { code: "ALREADY_EXISTS", currentUpdatedAt: other.updatedAt },
    "B conflicts with the other writer"
  );
  await checkStored(host, check, kind, made.id, "edit-other");
};

const neverCommitted: Run = async (host, check, kind) => {
  const made = await host.create(kind);
  const other = replyOf(
    await host.save({
      kind,
      id: made.id,
      body: contractBody(kind, "edit-other"),
      baseUpdatedAt: made.updatedAt
    })
  );
  const refused = await host.save({
    kind,
    id: made.id,
    body: contractBody(kind, "edit-a"),
    baseUpdatedAt: made.updatedAt,
    mutationId: MUTATION_A
  });
  check(
    refused,
    { code: "ALREADY_EXISTS", currentUpdatedAt: other.updatedAt },
    "a save that never committed conflicts"
  );
  await checkStored(host, check, kind, made.id, "edit-other");
};

const twiceAtOnce: Run = async (host, check, kind) => {
  const made = await host.create(kind);
  const save: ContractSave = {
    kind,
    id: made.id,
    body: contractBody(kind, "edit-a"),
    baseUpdatedAt: made.updatedAt,
    mutationId: MUTATION_A
  };
  const answers = (await Promise.all([host.save(save), host.save(save)])).map(replyOf);
  const row = await host.row(kind, made.id);
  check(
    answers.map((answer) => answer.replayed).sort(),
    [false, true],
    "one delivery writes and the other is a replay"
  );
  check(
    answers.map((answer) => answer.updatedAt),
    [row?.updatedAt, row?.updatedAt],
    "both answer with the one revision written"
  );
  if (SNAPSHOT_KINDS.includes(kind)) {
    check(await host.snapshots(kind, made.id), 1, "one snapshot");
  }
  await checkStored(host, check, kind, made.id, "edit-a");
};

const crashAfterCommit: Run = async (host, check, kind) => {
  const made = await host.create(kind);
  const save: ContractSave = {
    kind,
    id: made.id,
    body: contractBody(kind, "edit-a"),
    baseUpdatedAt: made.updatedAt,
    mutationId: MUTATION_A
  };
  const fileBefore = await host.file(kind, made.id);
  await host.saveAndCrash(save);
  const row = await host.row(kind, made.id);
  check(await host.file(kind, made.id), fileBefore, "the crash left the file behind");
  host.notifications(made.id);
  const answer = replyOf(await host.save(save));
  check(answer.replayed, true, "the second delivery is a replay");
  check(await host.row(kind, made.id), row, "the row is as the save left it");
  check(host.notifications(made.id), 1, "the replay announces the change");
  await checkStored(host, check, kind, made.id, "edit-a");
};

const removed: Run = async (host, check, kind) => {
  const made = await host.create(kind);
  const save: ContractSave = {
    kind,
    id: made.id,
    body: contractBody(kind, "edit-a"),
    baseUpdatedAt: made.updatedAt,
    mutationId: MUTATION_A
  };
  await host.save(save);
  await host.remove(kind, made.id);
  const code = kind === "workflow" ? "WORKFLOW_NOT_FOUND" : "NOT_FOUND";
  check(await host.save(save), { code }, "a replay of a removed document");
  check(
    await host.save({ ...save, mutationId: MUTATION_B }),
    { code },
    "a save of a removed document"
  );
  check(await host.row(kind, made.id), null, "the document stays removed");
  check(await host.file(kind, made.id), null, "no file comes back");
};

const invalidMutation: Run = async (host, check, kind) => {
  const made = await host.create(kind);
  const row = await host.row(kind, made.id);
  for (const mutationId of ["", "A".repeat(32), "a".repeat(31)]) {
    check(
      await host.save({
        kind,
        id: made.id,
        body: contractBody(kind, "edit-a"),
        baseUpdatedAt: made.updatedAt,
        mutationId
      }),
      { code: "INVALID_INPUT" },
      `the mutation id "${mutationId}" is refused`
    );
  }
  check(await host.row(kind, made.id), row, "nothing was written");
};

const unknownField: Run = async (host, check, kind) => {
  const made = await host.create(kind);
  const row = await host.row(kind, made.id);
  const body = contractBody(kind, "edit-a");
  const part = kind === "workflow" ? "graph" : "document";
  // SAFETY: contractBody of every kind but application, which this case skips,
  // carries an object under `part`.
  const sent = body[part] as object;
  check(
    await host.save({
      kind,
      id: made.id,
      body: { ...body, [part]: { ...sent, notAField: true } },
      baseUpdatedAt: made.updatedAt,
      mutationId: MUTATION_A
    }),
    { code: "UNKNOWN_FIELDS", unknownFields: [`${part}.notAField`] },
    "a key the schema does not declare is refused and named"
  );
  check(await host.row(kind, made.id), row, "nothing was written");
};

function forKinds(
  name: string,
  run: Run,
  kinds: readonly RefDocumentKind[] = REF_DOCUMENT_KINDS
): DocumentSaveContractCase[] {
  return kinds.map((kind) => ({
    name,
    kind,
    run: (host, check) => run(host, check, kind)
  }));
}

export const DOCUMENT_SAVE_CONTRACT: readonly DocumentSaveContractCase[] = [
  ...forKinds("a lost reply is answered by the committed save", lostReply),
  ...forKinds("an edit made after a lost reply survives", editBSurvives),
  ...forKinds("a replay of A after B leaves B", replayAfterB),
  ...forKinds("another writer's edit is a conflict", otherWriter),
  ...forKinds("a save that never committed is a conflict", neverCommitted),
  ...forKinds("one mutation delivered twice at once is one write", twiceAtOnce),
  ...forKinds("a replay repairs a crash after the commit", crashAfterCommit),
  ...forKinds("a removed document is not found", removed),
  ...forKinds("a mutation id that is no id is refused", invalidMutation),
  // The application body of the contract saves a name only, no document.
  ...forKinds(
    "a save with an unknown field is refused",
    unknownField,
    REF_DOCUMENT_KINDS.filter((kind) => kind !== "application")
  )
];
