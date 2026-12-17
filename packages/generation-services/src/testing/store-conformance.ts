/**
 * One conformance suite for the generation methods of the store port
 * (`ProcessingContextModelInterfaces`, whose TSDoc in
 * `@nodetool-ai/runtime-core` is the contract). The Drizzle store, the daemon
 * store and the memory store each implement the lease and output rules, so
 * each runs these same cases. Every expectation comes from the TSDoc of a
 * port method. A case whose method a store leaves unset is skipped, and the
 * skip names the method.
 *
 * Call the factory at the top level of a vitest file:
 *
 *     await describeGenerationStoreConformance("the memory store", async () => ({
 *       port: createStore(),
 *       ownerId: "user-1",
 *       otherUserId: "user-2"
 *     }));
 *
 * The module loads `vitest` only when the factory runs, so `vitest` stays a
 * dev dependency of the callers.
 */
import type {
  ConditionalRowWrite,
  ConditionalWrite,
  GenerationAcceptance,
  GenerationAcceptInput,
  GenerationAttachmentRecord,
  GenerationAttemptTransition,
  GenerationLeaseFence,
  GenerationOutputRecord,
  ProcessingContextModelInterfaces
} from "@nodetool-ai/runtime";

type Port = ProcessingContextModelInterfaces;

/** The store of one case. `makeStore` gives a fresh one for each case. */
export interface GenerationStoreUnderTest {
  /** A store that holds no generation rows yet. */
  readonly port: Port;
  /** The user whose rows the cases write. */
  readonly ownerId: string;
  /** A second user of the same store. Leave it unset for a store that serves one owner. */
  readonly otherUserId?: string;
  /** Runs after the case, also when the case fails. */
  readonly teardown?: () => Promise<void>;
}

/** The port methods of `K`, each one set. */
type Methods<K extends keyof Port> = { readonly [P in K]-?: NonNullable<Port[P]> };

/** The lease columns that a generation row and an attempt row share. */
interface LeaseRow {
  lease_owner: string | null;
  lease_expires_at: string | null;
  lease_version: number;
  provider_request_id: string | null;
  submission_status: string;
  provider_status: string;
  next_check_at: string | null;
}

/** The columns a lease case sets, valid on a generation and on an attempt. */
type LeaseSet = Pick<GenerationAttemptTransition, "provider_status" | "next_check_at">;

const T0 = Date.parse("2030-01-01T00:00:00.000Z");
/** The instant `seconds` after 2030-01-01T00:00:00Z, as ISO text. */
const at = (seconds: number): string => new Date(T0 + seconds * 1000).toISOString();
/** The instant one millisecond before `iso`. */
const justBefore = (iso: string): string => new Date(Date.parse(iso) - 1).toISOString();

/** An id that no store holds. */
const UNKNOWN_ID = "0123456789abcdef0123456789abcdef";
const WORKER = "worker-1";
const OTHER_WORKER = "worker-2";
const STAGED = { handle: "handle-1", assetId: "asset-1" };
const CONFLICT = { ok: false, error: "conflict" };
const NOT_FOUND = { ok: false, error: "not_found" };

function acceptInput(key: string): GenerationAcceptInput {
  return {
    provider: "fal_ai",
    model: "fal-ai/flux/dev",
    idempotency_key: `fal_ai:${key}`,
    input_fingerprint: `fp-${key}`,
    node_id: "node-1",
    node_type: "fal.Flux",
    request_id: key,
    parameters: { prompt: "a fox" },
    endpoint: "fal-ai/flux/dev",
    request_payload: { prompt: "a fox" }
  };
}

/** The row of a setup write that must apply. Throws with the refusal otherwise. */
function applied<T>(write: ConditionalRowWrite<T>, what: string): T {
  if (!write.ok) throw new Error(`${what} was refused with ${write.error}`);
  return write.row;
}

function present<T>(value: T | null | undefined, what: string): T {
  if (value === null || value === undefined) throw new Error(`${what} is missing`);
  return value;
}

/** A port method that the case checked before it ran. */
function method<K extends keyof Port>(port: Port, key: K): NonNullable<Port[K]> {
  const found = port[key];
  if (found === undefined) throw new Error(`The port method ${key} is unset`);
  return found;
}

/** The port, typed with the methods of `keys` set. Throws when one is unset. */
function methodsOf<K extends keyof Port>(port: Port, keys: readonly K[]): Methods<K> {
  for (const key of keys) method(port, key);
  // SAFETY: the loop above throws unless every method of `keys` is set.
  return port as Methods<K>;
}

/** The generation lease and the attempt lease follow the same rules. */
interface LeaseKind {
  readonly label: string;
  readonly keys: readonly (keyof Port)[];
  id(accepted: GenerationAcceptance): string;
  claim(
    port: Port,
    args: { userId: string; id: string; workerId: string; now: string; expiresAt: string }
  ): Promise<ConditionalRowWrite<LeaseRow>>;
  renew(
    port: Port,
    args: { userId: string; id: string; workerId: string; leaseVersion: number; expiresAt: string }
  ): Promise<ConditionalWrite>;
  bind(
    port: Port,
    args: { userId: string; id: string; workerId: string; leaseVersion: number; providerRequestId: string }
  ): Promise<ConditionalWrite>;
  transition(
    port: Port,
    args: { userId: string; id: string; workerId: string; leaseVersion: number; set: LeaseSet }
  ): Promise<ConditionalRowWrite<LeaseRow>>;
  read(port: Port, userId: string, id: string): Promise<LeaseRow | null>;
}

const LEASE_KINDS: readonly LeaseKind[] = [
  {
    label: "the generation lease",
    keys: [
      "acceptGeneration",
      "getGeneration",
      "claimGenerationLease",
      "renewGenerationLease",
      "bindGenerationRequest",
      "transitionGeneration"
    ],
    id: (accepted) => accepted.generation.id,
    claim: (port, args) => method(port, "claimGenerationLease")(args),
    renew: (port, args) => method(port, "renewGenerationLease")(args),
    bind: (port, args) => method(port, "bindGenerationRequest")(args),
    transition: (port, args) => method(port, "transitionGeneration")(args),
    read: (port, userId, id) => method(port, "getGeneration")({ userId, id })
  },
  {
    label: "the attempt lease",
    keys: [
      "acceptGeneration",
      "getGenerationAttempt",
      "claimAttemptLease",
      "renewAttemptLease",
      "bindAttemptRequest",
      "transitionAttempt"
    ],
    id: (accepted) => accepted.attempt.id,
    claim: (port, args) => method(port, "claimAttemptLease")(args),
    renew: (port, args) => method(port, "renewAttemptLease")(args),
    bind: (port, args) => method(port, "bindAttemptRequest")(args),
    transition: (port, args) => method(port, "transitionAttempt")(args),
    read: (port, userId, id) => method(port, "getGenerationAttempt")({ userId, id })
  }
];

function accept(
  m: Methods<"acceptGeneration">,
  userId: string,
  key: string
): Promise<GenerationAcceptance> {
  return m.acceptGeneration({ userId, input: acceptInput(key) });
}

/** Claim the attempt's lease for {@link WORKER} from T0 to 60 s, and answer its fence. */
async function attemptFence(
  m: Methods<"claimAttemptLease">,
  userId: string,
  attemptId: string
): Promise<GenerationLeaseFence> {
  const lease = applied(
    await m.claimAttemptLease({ userId, id: attemptId, workerId: WORKER, now: at(0), expiresAt: at(60) }),
    "The attempt lease claim"
  );
  return { attemptId, workerId: WORKER, leaseVersion: lease.lease_version };
}

/**
 * {@link OTHER_WORKER} takes the attempt lease once the lease of
 * {@link attemptFence} expired, so that fence is stale. Answers the new lease
 * version.
 */
async function takeAttemptLease(
  m: Methods<"claimAttemptLease">,
  userId: string,
  attemptId: string
): Promise<number> {
  const lease = applied(
    await m.claimAttemptLease({ userId, id: attemptId, workerId: OTHER_WORKER, now: at(60), expiresAt: at(120) }),
    "The second attempt lease claim"
  );
  return lease.lease_version;
}

interface OutputUnderLease {
  accepted: GenerationAcceptance;
  fence: GenerationLeaseFence;
  output: GenerationOutputRecord;
}

/** A generation, the lease of its attempt and one recorded output. */
async function outputUnderLease(
  m: Methods<"acceptGeneration" | "claimAttemptLease" | "recordGenerationOutput">,
  userId: string,
  key: string
): Promise<OutputUnderLease> {
  const accepted = await accept(m, userId, key);
  const fence = await attemptFence(m, userId, accepted.attempt.id);
  const output = await m.recordGenerationOutput({
    userId,
    generationId: accepted.generation.id,
    attemptId: accepted.attempt.id,
    outputKey: "images",
    outputType: "image"
  });
  return { accepted, fence, output };
}

async function readOutput(
  m: Methods<"listGenerationOutputs">,
  userId: string,
  attemptId: string,
  id: string
): Promise<GenerationOutputRecord> {
  const outputs = await m.listGenerationOutputs({ userId, attemptId });
  return present(
    outputs.find((output) => output.id === id),
    `Output ${id}`
  );
}

interface AttachmentUnderLease extends OutputUnderLease {
  attachment: GenerationAttachmentRecord;
}

async function attachmentUnderLease(
  m: Methods<"acceptGeneration" | "claimAttemptLease" | "recordGenerationOutput" | "trackGenerationAttachment">,
  userId: string,
  key: string
): Promise<AttachmentUnderLease> {
  const placed = await outputUnderLease(m, userId, key);
  const attachment = await m.trackGenerationAttachment({
    userId,
    generationId: placed.accepted.generation.id,
    outputId: placed.output.id,
    targetType: "timeline_clip",
    targetId: "clip-1"
  });
  return { ...placed, attachment };
}

/** The stored attachment: a repeated track answers it unchanged. */
function readAttachment(
  m: Methods<"trackGenerationAttachment">,
  userId: string,
  attachment: GenerationAttachmentRecord
): Promise<GenerationAttachmentRecord> {
  return m.trackGenerationAttachment({
    userId,
    generationId: attachment.generation_id,
    outputId: attachment.output_id,
    targetType: attachment.target_type,
    targetId: attachment.target_id
  });
}

/**
 * An accepted attempt whose lease ends at `leaseUntil` (60 s after T0 unless
 * set), with the columns of `set` written under that lease. Answers its id.
 */
async function dueCandidate(
  m: Methods<"acceptGeneration" | "claimAttemptLease" | "transitionAttempt">,
  userId: string,
  key: string,
  set: GenerationAttemptTransition,
  leaseUntil = at(60)
): Promise<string> {
  const { attempt } = await accept(m, userId, key);
  const lease = applied(
    await m.claimAttemptLease({ userId, id: attempt.id, workerId: WORKER, now: at(0), expiresAt: leaseUntil }),
    "The attempt lease claim"
  );
  applied(
    await m.transitionAttempt({ userId, id: attempt.id, workerId: WORKER, leaseVersion: lease.lease_version, set }),
    "The attempt transition"
  );
  return attempt.id;
}

/**
 * Describe the conformance cases of the generation methods for one store.
 * `makeStore` runs before each case and gives a fresh store.
 */
export async function describeGenerationStoreConformance(
  name: string,
  makeStore: () => Promise<GenerationStoreUnderTest>
): Promise<void> {
  const { afterEach, beforeEach, describe, expect, it } = await import("vitest");

  let current: GenerationStoreUnderTest | null = null;

  /**
   * A case that needs the methods of `keys`. It is skipped, with the names
   * of the methods, when the store leaves one unset.
   */
  function register<K extends keyof Port>(
    title: string,
    keys: readonly K[],
    needsOtherUser: boolean,
    body: (m: Methods<K>, store: GenerationStoreUnderTest) => Promise<void>
  ): void {
    it(title, async (context) => {
      const store = present(current, "The store of this case");
      const missing = keys.filter((key) => store.port[key] === undefined);
      if (missing.length > 0) context.skip(`${name} leaves ${missing.join(", ")} unset`);
      if (needsOtherUser && store.otherUserId === undefined) {
        context.skip(`${name} serves one owner, so it has no second user`);
      }
      await body(methodsOf(store.port, keys), store);
    });
  }

  function testCase<K extends keyof Port>(
    title: string,
    keys: readonly K[],
    body: (m: Methods<K>, owner: string) => Promise<void>
  ): void {
    register(title, keys, false, (m, store) => body(m, store.ownerId));
  }

  function testCaseWithOtherUser<K extends keyof Port>(
    title: string,
    keys: readonly K[],
    body: (m: Methods<K>, owner: string, other: string) => Promise<void>
  ): void {
    register(title, keys, true, (m, store) =>
      body(m, store.ownerId, present(store.otherUserId, "The second user"))
    );
  }

  describe(name, () => {
    beforeEach(async () => {
      current = await makeStore();
    });

    afterEach(async () => {
      const finished = current;
      current = null;
      await finished?.teardown?.();
    });

    describe("acceptGeneration", () => {
      testCase(
        "accepts a key once: the same key and fingerprint answer the stored rows with created false",
        ["acceptGeneration"],
        async (m, owner) => {
          const first = await accept(m, owner, "once");
          expect(first.created).toBe(true);
          expect(first.generation).toMatchObject({
            user_id: owner,
            idempotency_key: "fal_ai:once",
            input_fingerprint: "fp-once"
          });
          expect(first.attempt).toMatchObject({ generation_id: first.generation.id, attempt_number: 1 });
          const again = await accept(m, owner, "once");
          expect(again).toEqual({ created: false, generation: first.generation, attempt: first.attempt });
        }
      );

      testCase(
        "writes the initial states: status pending, lifecycle owner durable, submission accepted, a first check after acceptance",
        ["acceptGeneration"],
        async (m, owner) => {
          const before = Date.now();
          const { generation, attempt } = await accept(m, owner, "initial");
          // One object, so a failure shows every state that differs.
          expect({
            status: generation.status,
            lifecycle_owner: generation.lifecycle_owner,
            submission_status: generation.submission_status,
            attempt_submission_status: attempt.submission_status,
            first_check_after_acceptance: Date.parse(generation.next_check_at ?? "") > before
          }).toEqual({
            status: "pending",
            lifecycle_owner: "durable",
            submission_status: "accepted",
            attempt_submission_status: "accepted",
            first_check_after_acceptance: true
          });
        }
      );

      testCase(
        "rejects a key accepted before with another fingerprint, and keeps the stored row",
        ["acceptGeneration", "getGeneration"],
        async (m, owner) => {
          const first = await accept(m, owner, "conflict");
          await expect(
            m.acceptGeneration({
              userId: owner,
              input: { ...acceptInput("conflict"), input_fingerprint: "fp-other" }
            })
          ).rejects.toThrow();
          expect(await m.getGeneration({ userId: owner, id: first.generation.id })).toMatchObject({
            input_fingerprint: "fp-conflict"
          });
        }
      );
    });

    describe("getGeneration", () => {
      testCase(
        "reads parameters only with includeParameters, and null for an unknown id",
        ["acceptGeneration", "getGeneration"],
        async (m, owner) => {
          const { generation } = await accept(m, owner, "parameters");
          const lean = present(await m.getGeneration({ userId: owner, id: generation.id }), "The generation");
          expect(lean.parameters).toBeUndefined();
          const full = present(
            await m.getGeneration({ userId: owner, id: generation.id, includeParameters: true }),
            "The generation"
          );
          expect(full.parameters).toEqual({ prompt: "a fox" });
          expect(await m.getGeneration({ userId: owner, id: UNKNOWN_ID })).toBeNull();
        }
      );
    });

    for (const lease of LEASE_KINDS) {
      describe(lease.label, () => {
        testCase("claims a free lease for the worker and raises lease_version", lease.keys, async (m, owner) => {
          const id = lease.id(await accept(m, owner, "free"));
          const before = present(await lease.read(m, owner, id), "The row");
          expect(
            await lease.claim(m, { userId: owner, id, workerId: WORKER, now: at(0), expiresAt: at(60) })
          ).toMatchObject({
            ok: true,
            row: { lease_owner: WORKER, lease_expires_at: at(60), lease_version: before.lease_version + 1 }
          });
        });

        testCase("refuses a lease that another worker holds at now", lease.keys, async (m, owner) => {
          const id = lease.id(await accept(m, owner, "held"));
          applied(
            await lease.claim(m, { userId: owner, id, workerId: WORKER, now: at(0), expiresAt: at(60) }),
            "The claim"
          );
          const held = present(await lease.read(m, owner, id), "The row");
          expect(
            await lease.claim(m, { userId: owner, id, workerId: OTHER_WORKER, now: at(30), expiresAt: at(90) })
          ).toEqual(CONFLICT);
          expect(await lease.read(m, owner, id)).toEqual(held);
        });

        testCase("takes a lease that expired at now and raises lease_version again", lease.keys, async (m, owner) => {
          const id = lease.id(await accept(m, owner, "expired"));
          const first = applied(
            await lease.claim(m, { userId: owner, id, workerId: WORKER, now: at(0), expiresAt: at(60) }),
            "The claim"
          );
          expect(
            await lease.claim(m, { userId: owner, id, workerId: OTHER_WORKER, now: at(60), expiresAt: at(120) })
          ).toMatchObject({
            ok: true,
            row: { lease_owner: OTHER_WORKER, lease_expires_at: at(120), lease_version: first.lease_version + 1 }
          });
        });

        testCase(
          "takes no lease that its holder renewed past now, and the renewal keeps lease_version",
          lease.keys,
          async (m, owner) => {
            const id = lease.id(await accept(m, owner, "renewed"));
            const held = applied(
              await lease.claim(m, { userId: owner, id, workerId: WORKER, now: at(0), expiresAt: at(60) }),
              "The claim"
            );
            expect(
              await lease.renew(m, {
                userId: owner,
                id,
                workerId: WORKER,
                leaseVersion: held.lease_version,
                expiresAt: at(120)
              })
            ).toEqual({ ok: true });
            expect(
              await lease.claim(m, { userId: owner, id, workerId: OTHER_WORKER, now: at(60), expiresAt: at(180) })
            ).toEqual(CONFLICT);
            expect(await lease.read(m, owner, id)).toMatchObject({
              lease_owner: WORKER,
              lease_expires_at: at(120),
              lease_version: held.lease_version
            });
          }
        );

        testCase("refuses a renewal with a stale lease_version or by another worker", lease.keys, async (m, owner) => {
          const id = lease.id(await accept(m, owner, "stale-renew"));
          const first = applied(
            await lease.claim(m, { userId: owner, id, workerId: WORKER, now: at(0), expiresAt: at(60) }),
            "The claim"
          );
          const second = applied(
            await lease.claim(m, { userId: owner, id, workerId: OTHER_WORKER, now: at(60), expiresAt: at(120) }),
            "The second claim"
          );
          const snapshot = present(await lease.read(m, owner, id), "The row");
          expect(
            await lease.renew(m, {
              userId: owner,
              id,
              workerId: WORKER,
              leaseVersion: first.lease_version,
              expiresAt: at(300)
            })
          ).toEqual(CONFLICT);
          expect(
            await lease.renew(m, {
              userId: owner,
              id,
              workerId: WORKER,
              leaseVersion: second.lease_version,
              expiresAt: at(300)
            })
          ).toEqual(CONFLICT);
          expect(await lease.read(m, owner, id)).toEqual(snapshot);
        });

        testCase(
          "binds the provider request once under the lease: submitted and queued",
          lease.keys,
          async (m, owner) => {
            const id = lease.id(await accept(m, owner, "bind"));
            const held = applied(
              await lease.claim(m, { userId: owner, id, workerId: WORKER, now: at(0), expiresAt: at(60) }),
              "The claim"
            );
            const fenced = { userId: owner, id, workerId: WORKER, leaseVersion: held.lease_version };
            expect(await lease.bind(m, { ...fenced, providerRequestId: "request-1" })).toEqual({ ok: true });
            expect(await lease.read(m, owner, id)).toMatchObject({
              provider_request_id: "request-1",
              submission_status: "submitted",
              provider_status: "queued"
            });
            expect(await lease.bind(m, { ...fenced, providerRequestId: "request-2" })).toEqual(CONFLICT);
            expect(await lease.read(m, owner, id)).toMatchObject({ provider_request_id: "request-1" });
          }
        );

        testCase("refuses a bind under a stale lease_version", lease.keys, async (m, owner) => {
          const id = lease.id(await accept(m, owner, "stale-bind"));
          const first = applied(
            await lease.claim(m, { userId: owner, id, workerId: WORKER, now: at(0), expiresAt: at(60) }),
            "The claim"
          );
          applied(
            await lease.claim(m, { userId: owner, id, workerId: OTHER_WORKER, now: at(60), expiresAt: at(120) }),
            "The second claim"
          );
          const snapshot = present(await lease.read(m, owner, id), "The row");
          expect(
            await lease.bind(m, {
              userId: owner,
              id,
              workerId: WORKER,
              leaseVersion: first.lease_version,
              providerRequestId: "request-1"
            })
          ).toEqual(CONFLICT);
          expect(await lease.read(m, owner, id)).toEqual(snapshot);
        });

        testCase("sets the columns of set under the lease", lease.keys, async (m, owner) => {
          const id = lease.id(await accept(m, owner, "transition"));
          const held = applied(
            await lease.claim(m, { userId: owner, id, workerId: WORKER, now: at(0), expiresAt: at(60) }),
            "The claim"
          );
          const set: LeaseSet = { provider_status: "running", next_check_at: at(300) };
          expect(
            await lease.transition(m, {
              userId: owner,
              id,
              workerId: WORKER,
              leaseVersion: held.lease_version,
              set
            })
          ).toMatchObject({ ok: true, row: { ...set, lease_owner: WORKER, lease_version: held.lease_version } });
          expect(await lease.read(m, owner, id)).toMatchObject(set);
        });

        testCase("refuses a transition with a stale lease_version and writes nothing", lease.keys, async (m, owner) => {
          const id = lease.id(await accept(m, owner, "stale-transition"));
          const first = applied(
            await lease.claim(m, { userId: owner, id, workerId: WORKER, now: at(0), expiresAt: at(60) }),
            "The claim"
          );
          applied(
            await lease.claim(m, { userId: owner, id, workerId: OTHER_WORKER, now: at(60), expiresAt: at(120) }),
            "The second claim"
          );
          const snapshot = present(await lease.read(m, owner, id), "The row");
          expect(
            await lease.transition(m, {
              userId: owner,
              id,
              workerId: WORKER,
              leaseVersion: first.lease_version,
              set: { provider_status: "running", next_check_at: at(300) }
            })
          ).toEqual(CONFLICT);
          expect(await lease.read(m, owner, id)).toEqual(snapshot);
        });

        testCase("answers not_found for an id the store does not hold", lease.keys, async (m, owner) => {
          const fenced = { userId: owner, id: UNKNOWN_ID, workerId: WORKER, leaseVersion: 1 };
          expect(
            await lease.claim(m, { userId: owner, id: UNKNOWN_ID, workerId: WORKER, now: at(0), expiresAt: at(60) })
          ).toEqual(NOT_FOUND);
          expect(await lease.renew(m, { ...fenced, expiresAt: at(120) })).toEqual(NOT_FOUND);
          expect(await lease.bind(m, { ...fenced, providerRequestId: "request-1" })).toEqual(NOT_FOUND);
          expect(
            await lease.transition(m, { ...fenced, set: { provider_status: "running", next_check_at: at(300) } })
          ).toEqual(NOT_FOUND);
        });
      });
    }

    describe("claimGenerationLease", () => {
      testCase(
        "takes a completed generation with output work left, and refuses one whose output is ready and provider succeeded",
        ["acceptGeneration", "claimGenerationLease", "transitionGeneration"],
        async (m, owner) => {
          const { generation } = await accept(m, owner, "completed");
          const id = generation.id;
          const first = applied(
            await m.claimGenerationLease({ userId: owner, id, workerId: WORKER, now: at(0), expiresAt: at(60) }),
            "The claim"
          );
          applied(
            await m.transitionGeneration({
              userId: owner,
              id,
              workerId: WORKER,
              leaseVersion: first.lease_version,
              set: { status: "completed", provider_status: "succeeded", output_status: "pending" }
            }),
            "The transition"
          );
          const second = await m.claimGenerationLease({
            userId: owner,
            id,
            workerId: OTHER_WORKER,
            now: at(60),
            expiresAt: at(120)
          });
          expect(second).toMatchObject({ ok: true, row: { lease_owner: OTHER_WORKER } });
          applied(
            await m.transitionGeneration({
              userId: owner,
              id,
              workerId: OTHER_WORKER,
              leaseVersion: applied(second, "The second claim").lease_version,
              set: { output_status: "ready" }
            }),
            "The second transition"
          );
          expect(
            await m.claimGenerationLease({ userId: owner, id, workerId: WORKER, now: at(120), expiresAt: at(180) })
          ).toEqual(CONFLICT);
        }
      );

      testCase(
        "refuses a lease claim and a cancellation on a row the durable lifecycle does not own",
        ["createGenerationRecord", "claimGenerationLease", "requestGenerationCancellation"],
        async (m, owner) => {
          const created = await m.createGenerationRecord({
            userId: owner,
            row: { provider: "openai", model: "gpt-4o-mini", status: "running", node_id: "node-1" }
          });
          expect(created).toMatchObject({ ok: true, row: { user_id: owner, lifecycle_owner: "legacy" } });
          const id = applied(created, "The ledger row").id;
          expect(
            await m.claimGenerationLease({ userId: owner, id, workerId: WORKER, now: at(0), expiresAt: at(60) })
          ).toEqual(CONFLICT);
          expect(await m.requestGenerationCancellation({ userId: owner, id, now: at(0) })).toEqual(CONFLICT);
        }
      );
    });

    describe("listDueGenerationAttempts", () => {
      const keys = [
        "acceptGeneration",
        "claimAttemptLease",
        "transitionAttempt",
        "listDueGenerationAttempts"
      ] as const;

      testCase(
        "lists an attempt whose check is at exactly now, and not one millisecond before, naming its owner",
        keys,
        async (m, owner) => {
          const id = await dueCandidate(m, owner, "exact", { next_check_at: at(600) });
          const due = await m.listDueGenerationAttempts({ userId: owner, now: at(600), limit: 10 });
          expect(due.map((row) => [row.id, row.user_id])).toEqual([[id, owner]]);
          expect(
            await m.listDueGenerationAttempts({ userId: owner, now: justBefore(at(600)), limit: 10 })
          ).toEqual([]);
          const hostWide = await m.listDueGenerationAttempts({ userId: null, now: at(600), limit: 10 });
          expect(hostWide.map((row) => [row.id, row.user_id])).toEqual([[id, owner]]);
        }
      );

      testCase(
        "lists an attempt with no check while its provider has not finished, and a succeeded one only with a due check",
        keys,
        async (m, owner) => {
          const open = await dueCandidate(m, owner, "open", { provider_status: "queued", next_check_at: null });
          const finished = await dueCandidate(m, owner, "finished", {
            provider_status: "succeeded",
            next_check_at: null
          });
          const checked = await dueCandidate(m, owner, "checked", {
            provider_status: "succeeded",
            next_check_at: at(300)
          });
          const ids = (await m.listDueGenerationAttempts({ userId: owner, now: at(600), limit: 10 })).map(
            (row) => row.id
          );
          expect(ids).toContain(open);
          expect(ids).toContain(checked);
          expect(ids).not.toContain(finished);
        }
      );

      testCase(
        "skips an attempt whose lease is held at now and one whose provider failed",
        keys,
        async (m, owner) => {
          const held = await dueCandidate(m, owner, "held", { next_check_at: at(300) }, at(100_000));
          const failed = await dueCandidate(m, owner, "failed", {
            provider_status: "failed",
            next_check_at: at(300)
          });
          const due = await m.listDueGenerationAttempts({ userId: owner, now: at(600), limit: 10 });
          expect(due.map((row) => row.id)).not.toContain(held);
          expect(due.map((row) => row.id)).not.toContain(failed);
        }
      );

      testCase("answers the oldest check first, at most limit", keys, async (m, owner) => {
        const late = await dueCandidate(m, owner, "late", { next_check_at: at(300) });
        const early = await dueCandidate(m, owner, "early", { next_check_at: at(100) });
        const middle = await dueCandidate(m, owner, "middle", { next_check_at: at(200) });
        const ids = async (limit: number): Promise<string[]> =>
          (await m.listDueGenerationAttempts({ userId: owner, now: at(600), limit })).map((row) => row.id);
        expect(await ids(2)).toEqual([early, middle]);
        expect(await ids(3)).toEqual([early, middle, late]);
      });

      testCaseWithOtherUser(
        "filters by owner before the limit, and a null user id lists every user",
        keys,
        async (m, owner, other) => {
          const first = await dueCandidate(m, owner, "owner-1", { next_check_at: at(100) });
          const second = await dueCandidate(m, owner, "owner-2", { next_check_at: at(200) });
          const theirs = await dueCandidate(m, other, "other-1", { next_check_at: at(300) });
          const listed = async (userId: string | null, limit: number): Promise<string[][]> =>
            (await m.listDueGenerationAttempts({ userId, now: at(600), limit })).map((row) => [row.id, row.user_id]);
          expect(await listed(other, 1)).toEqual([[theirs, other]]);
          expect(await listed(owner, 5)).toEqual([
            [first, owner],
            [second, owner]
          ]);
          expect(await listed(null, 5)).toEqual([
            [first, owner],
            [second, owner],
            [theirs, other]
          ]);
        }
      );
    });

    describe("recordGenerationOutput and listGenerationOutputs", () => {
      testCase(
        "records an output once by its identity: a repeat answers the stored row unchanged",
        ["acceptGeneration", "recordGenerationOutput"],
        async (m, owner) => {
          const { generation, attempt } = await accept(m, owner, "record");
          const identity = {
            userId: owner,
            generationId: generation.id,
            attemptId: attempt.id,
            outputKey: "images",
            outputIndex: 0
          };
          const first = await m.recordGenerationOutput({ ...identity, outputType: "image", providerRef: "ref-1" });
          expect(first).toMatchObject({
            generation_id: generation.id,
            attempt_id: attempt.id,
            output_key: "images",
            output_index: 0,
            output_type: "image",
            provider_ref: "ref-1",
            status: "pending",
            asset_id: null,
            pending_import: null
          });
          expect(
            await m.recordGenerationOutput({ ...identity, outputType: "video", providerRef: "ref-2" })
          ).toEqual(first);
          const next = await m.recordGenerationOutput({ ...identity, outputIndex: 1 });
          expect(next.id).not.toBe(first.id);
          expect(next.output_index).toBe(1);
        }
      );

      testCase(
        "throws when the attempt belongs to another generation, and records nothing",
        ["acceptGeneration", "recordGenerationOutput", "listGenerationOutputs"],
        async (m, owner) => {
          const first = await accept(m, owner, "link-1");
          const second = await accept(m, owner, "link-2");
          await expect(
            m.recordGenerationOutput({
              userId: owner,
              generationId: first.generation.id,
              attemptId: second.attempt.id,
              outputKey: "images"
            })
          ).rejects.toThrow();
          expect(await m.listGenerationOutputs({ userId: owner, attemptId: second.attempt.id })).toEqual([]);
        }
      );

      testCase(
        "lists the outputs of one attempt by index",
        ["acceptGeneration", "recordGenerationOutput", "listGenerationOutputs"],
        async (m, owner) => {
          const first = await accept(m, owner, "order-1");
          const second = await accept(m, owner, "order-2");
          for (const outputIndex of [2, 0, 1]) {
            await m.recordGenerationOutput({
              userId: owner,
              generationId: first.generation.id,
              attemptId: first.attempt.id,
              outputKey: "images",
              outputIndex
            });
          }
          await m.recordGenerationOutput({
            userId: owner,
            generationId: second.generation.id,
            attemptId: second.attempt.id,
            outputKey: "images",
            outputIndex: 0
          });
          const listed = await m.listGenerationOutputs({ userId: owner, attemptId: first.attempt.id });
          expect(listed.map((output) => [output.attempt_id, output.output_index])).toEqual([
            [first.attempt.id, 0],
            [first.attempt.id, 1],
            [first.attempt.id, 2]
          ]);
        }
      );
    });

    describe("saveGenerationOutput", () => {
      const keys = [
        "acceptGeneration",
        "claimAttemptLease",
        "recordGenerationOutput",
        "listGenerationOutputs",
        "saveGenerationOutput"
      ] as const;

      testCase(
        "records a staged import as saving with pending_import under the attempt lease",
        keys,
        async (m, owner) => {
          const { accepted, fence, output } = await outputUnderLease(m, owner, "save");
          expect(
            await m.saveGenerationOutput({
              userId: owner,
              id: output.id,
              state: { status: "saving", pending_import: STAGED },
              fence
            })
          ).toMatchObject({ ok: true, row: { id: output.id, status: "saving", pending_import: STAGED } });
          expect(await readOutput(m, owner, accepted.attempt.id, output.id)).toMatchObject({
            status: "saving",
            pending_import: STAGED
          });
        }
      );

      testCase(
        "refuses a save under a stale fence or by a worker that does not hold the lease, and writes nothing",
        keys,
        async (m, owner) => {
          const { accepted, fence, output } = await outputUnderLease(m, owner, "stale-save");
          const current = await takeAttemptLease(m, owner, accepted.attempt.id);
          const state = { status: "saving" as const, pending_import: STAGED };
          expect(await m.saveGenerationOutput({ userId: owner, id: output.id, state, fence })).toEqual(CONFLICT);
          expect(
            await m.saveGenerationOutput({ userId: owner, id: output.id, state, fence: { ...fence, leaseVersion: current } })
          ).toEqual(CONFLICT);
          expect(await readOutput(m, owner, accepted.attempt.id, output.id)).toMatchObject({
            status: "pending",
            pending_import: null
          });
        }
      );

      testCase("refuses a fence of another attempt", keys, async (m, owner) => {
        const { accepted, output } = await outputUnderLease(m, owner, "fence-1");
        const other = await accept(m, owner, "fence-2");
        const otherFence = await attemptFence(m, owner, other.attempt.id);
        expect(
          await m.saveGenerationOutput({
            userId: owner,
            id: output.id,
            state: { status: "saving", pending_import: STAGED },
            fence: otherFence
          })
        ).toEqual(CONFLICT);
        expect(await readOutput(m, owner, accepted.attempt.id, output.id)).toMatchObject({ status: "pending" });
      });

      testCase("keeps a ready output ready: any other status is a conflict", keys, async (m, owner) => {
        const { accepted, fence, output } = await outputUnderLease(m, owner, "ready");
        applied(
          await m.saveGenerationOutput({
            userId: owner,
            id: output.id,
            state: { status: "ready", asset_id: "asset-1", storage_key: "key-1" },
            fence
          }),
          "The ready save"
        );
        expect(
          await m.saveGenerationOutput({ userId: owner, id: output.id, state: { status: "retrying", error: "lost" }, fence })
        ).toEqual(CONFLICT);
        expect(
          await m.saveGenerationOutput({
            userId: owner,
            id: output.id,
            state: { status: "saving", pending_import: STAGED },
            fence
          })
        ).toEqual(CONFLICT);
        expect(await readOutput(m, owner, accepted.attempt.id, output.id)).toMatchObject({
          status: "ready",
          asset_id: "asset-1",
          pending_import: null
        });
      });

      testCase(
        "answers not_found for an output the store does not hold",
        [...keys, "confirmGenerationOutput"],
        async (m, owner) => {
          const { fence } = await outputUnderLease(m, owner, "unknown-output");
          expect(
            await m.saveGenerationOutput({ userId: owner, id: UNKNOWN_ID, state: { status: "saving" }, fence })
          ).toEqual(NOT_FOUND);
          expect(
            await m.confirmGenerationOutput({ userId: owner, id: UNKNOWN_ID, assetId: "asset-1", fence })
          ).toEqual(NOT_FOUND);
        }
      );
    });

    describe("confirmGenerationOutput", () => {
      const keys = [
        "acceptGeneration",
        "claimAttemptLease",
        "recordGenerationOutput",
        "listGenerationOutputs",
        "saveGenerationOutput",
        "confirmGenerationOutput"
      ] as const;

      /** An output under the attempt lease with the staged import of {@link STAGED}. */
      async function stagedOutput(
        m: Methods<(typeof keys)[number]>,
        owner: string,
        key: string
      ): Promise<OutputUnderLease> {
        const placed = await outputUnderLease(m, owner, key);
        applied(
          await m.saveGenerationOutput({
            userId: owner,
            id: placed.output.id,
            state: { status: "saving", pending_import: STAGED },
            fence: placed.fence
          }),
          "The staged save"
        );
        return placed;
      }

      testCase(
        "confirms the pending import: ready, its asset, the storage key, no pending import",
        keys,
        async (m, owner) => {
          const { accepted, fence, output } = await stagedOutput(m, owner, "confirm");
          const confirmed = {
            status: "ready",
            asset_id: STAGED.assetId,
            storage_key: "key-1",
            error: null,
            pending_import: null
          };
          expect(
            await m.confirmGenerationOutput({
              userId: owner,
              id: output.id,
              assetId: STAGED.assetId,
              storageKey: "key-1",
              fence
            })
          ).toMatchObject({ ok: true, row: confirmed });
          expect(await readOutput(m, owner, accepted.attempt.id, output.id)).toMatchObject(confirmed);
        }
      );

      testCase("answers a repeated confirm of the same asset as written", keys, async (m, owner) => {
        const { fence, output } = await stagedOutput(m, owner, "confirm-twice");
        const confirm = { userId: owner, id: output.id, assetId: STAGED.assetId, fence };
        applied(await m.confirmGenerationOutput(confirm), "The first confirm");
        expect(await m.confirmGenerationOutput(confirm)).toMatchObject({
          ok: true,
          row: { id: output.id, status: "ready", asset_id: STAGED.assetId }
        });
      });

      testCase(
        "refuses an asset other than the one of the pending import, and writes nothing",
        keys,
        async (m, owner) => {
          const { accepted, fence, output } = await stagedOutput(m, owner, "confirm-other");
          expect(
            await m.confirmGenerationOutput({ userId: owner, id: output.id, assetId: "asset-2", fence })
          ).toEqual(CONFLICT);
          expect(await readOutput(m, owner, accepted.attempt.id, output.id)).toMatchObject({
            status: "saving",
            asset_id: null,
            pending_import: STAGED
          });
        }
      );

      testCase("refuses another asset on a ready output", keys, async (m, owner) => {
        const { accepted, fence, output } = await stagedOutput(m, owner, "confirm-ready");
        applied(
          await m.confirmGenerationOutput({ userId: owner, id: output.id, assetId: STAGED.assetId, fence }),
          "The confirm"
        );
        expect(
          await m.confirmGenerationOutput({ userId: owner, id: output.id, assetId: "asset-2", fence })
        ).toEqual(CONFLICT);
        expect(await readOutput(m, owner, accepted.attempt.id, output.id)).toMatchObject({
          status: "ready",
          asset_id: STAGED.assetId
        });
      });

      testCase("refuses a stale fence, also when the output is ready", keys, async (m, owner) => {
        const { accepted, fence, output } = await stagedOutput(m, owner, "confirm-stale");
        const pending = await m.recordGenerationOutput({
          userId: owner,
          generationId: accepted.generation.id,
          attemptId: accepted.attempt.id,
          outputKey: "images",
          outputIndex: 1
        });
        applied(
          await m.confirmGenerationOutput({ userId: owner, id: output.id, assetId: STAGED.assetId, fence }),
          "The confirm"
        );
        await takeAttemptLease(m, owner, accepted.attempt.id);
        expect(
          await m.confirmGenerationOutput({ userId: owner, id: output.id, assetId: STAGED.assetId, fence })
        ).toEqual(CONFLICT);
        expect(
          await m.confirmGenerationOutput({ userId: owner, id: pending.id, assetId: "asset-2", fence })
        ).toEqual(CONFLICT);
        expect(await readOutput(m, owner, accepted.attempt.id, pending.id)).toMatchObject({
          status: "pending",
          asset_id: null
        });
      });

      testCase("confirms an output that has no pending import", keys, async (m, owner) => {
        const { accepted, fence, output } = await outputUnderLease(m, owner, "confirm-direct");
        expect(
          await m.confirmGenerationOutput({ userId: owner, id: output.id, assetId: "asset-9", fence })
        ).toMatchObject({ ok: true, row: { status: "ready", asset_id: "asset-9", pending_import: null } });
        expect(await readOutput(m, owner, accepted.attempt.id, output.id)).toMatchObject({
          status: "ready",
          asset_id: "asset-9"
        });
      });
    });

    describe("trackGenerationAttachment and transitionGenerationAttachment", () => {
      const keys = [
        "acceptGeneration",
        "claimAttemptLease",
        "recordGenerationOutput",
        "trackGenerationAttachment",
        "transitionGenerationAttachment"
      ] as const;

      testCase(
        "tracks one attachment per target: a repeat answers the stored row unchanged",
        keys,
        async (m, owner) => {
          const { accepted, output } = await outputUnderLease(m, owner, "track");
          const target = {
            userId: owner,
            generationId: accepted.generation.id,
            outputId: output.id,
            targetType: "timeline_clip"
          };
          const first = await m.trackGenerationAttachment({ ...target, targetId: "clip-1", selected: true });
          expect(first).toMatchObject({
            generation_id: accepted.generation.id,
            output_id: output.id,
            target_type: "timeline_clip",
            target_id: "clip-1",
            status: "pending",
            selected: true
          });
          expect(await m.trackGenerationAttachment({ ...target, targetId: "clip-1", selected: false })).toEqual(first);
          const next = await m.trackGenerationAttachment({ ...target, targetId: "clip-2" });
          expect(next.id).not.toBe(first.id);
          expect(next.target_id).toBe("clip-2");
        }
      );

      testCase("throws when the output belongs to another generation", keys, async (m, owner) => {
        const first = await accept(m, owner, "attach-1");
        const { output } = await outputUnderLease(m, owner, "attach-2");
        await expect(
          m.trackGenerationAttachment({
            userId: owner,
            generationId: first.generation.id,
            outputId: output.id,
            targetType: "timeline_clip",
            targetId: "clip-1"
          })
        ).rejects.toThrow();
      });

      testCase(
        "moves an attachment under the attempt lease of its output, and refuses a stale fence",
        keys,
        async (m, owner) => {
          const { accepted, fence, attachment } = await attachmentUnderLease(m, owner, "move");
          expect(
            await m.transitionGenerationAttachment({
              userId: owner,
              id: attachment.id,
              change: { status: "attached", selected: true },
              fence
            })
          ).toMatchObject({ ok: true, row: { id: attachment.id, status: "attached", selected: true } });
          await takeAttemptLease(m, owner, accepted.attempt.id);
          expect(
            await m.transitionGenerationAttachment({
              userId: owner,
              id: attachment.id,
              change: { status: "superseded" },
              fence
            })
          ).toEqual(CONFLICT);
          expect(await readAttachment(m, owner, attachment)).toMatchObject({ status: "attached", selected: true });
        }
      );

      testCase(
        "refuses the fence of an attempt that did not produce its output",
        keys,
        async (m, owner) => {
          const { attachment } = await attachmentUnderLease(m, owner, "link-attach-1");
          const other = await accept(m, owner, "link-attach-2");
          const otherFence = await attemptFence(m, owner, other.attempt.id);
          expect(
            await m.transitionGenerationAttachment({
              userId: owner,
              id: attachment.id,
              change: { status: "attached" },
              fence: otherFence
            })
          ).toEqual(CONFLICT);
          expect(await readAttachment(m, owner, attachment)).toMatchObject({ status: "pending" });
        }
      );

      testCase("answers not_found for an attachment the store does not hold", keys, async (m, owner) => {
        const { fence } = await outputUnderLease(m, owner, "unknown-attachment");
        expect(
          await m.transitionGenerationAttachment({
            userId: owner,
            id: UNKNOWN_ID,
            change: { status: "attached" },
            fence
          })
        ).toEqual(NOT_FOUND);
      });
    });

    describe("transitionGenerationAttachment without a fence", () => {
      const keys = [
        "acceptGeneration",
        "claimAttemptLease",
        "recordGenerationOutput",
        "trackGenerationAttachment",
        "transitionGenerationAttachment"
      ] as const;

      testCase(
        "moves an attachment as its destination records it, with no lease",
        keys,
        async (m, owner) => {
          const { attachment } = await attachmentUnderLease(m, owner, "owner-move");
          expect(
            await m.transitionGenerationAttachment({
              userId: owner,
              id: attachment.id,
              change: { status: "attached", selected: true },
              fence: null
            })
          ).toMatchObject({ ok: true, row: { id: attachment.id, status: "attached", selected: true } });
          expect(await readAttachment(m, owner, attachment)).toMatchObject({ status: "attached", selected: true });
          expect(
            await m.transitionGenerationAttachment({
              userId: owner,
              id: UNKNOWN_ID,
              change: { status: "attached", selected: false },
              fence: null
            })
          ).toEqual(NOT_FOUND);
        }
      );

      testCaseWithOtherUser(
        "refuses another user's attachment",
        keys,
        async (m, owner, other) => {
          const { attachment } = await attachmentUnderLease(m, owner, "other-move");
          expect(
            await m.transitionGenerationAttachment({
              userId: other,
              id: attachment.id,
              change: { status: "attached" },
              fence: null
            })
          ).toEqual(NOT_FOUND);
          expect(await readAttachment(m, owner, attachment)).toMatchObject({ status: "pending" });
        }
      );
    });

    describe("listGenerationAttachments", () => {
      const keys = [
        "acceptGeneration",
        "claimAttemptLease",
        "recordGenerationOutput",
        "trackGenerationAttachment",
        "listGenerationAttachments"
      ] as const;

      testCase("lists the attachments of one destination", keys, async (m, owner) => {
        const first = await attachmentUnderLease(m, owner, "list-1");
        const second = await attachmentUnderLease(m, owner, "list-2");
        const elsewhere = await m.trackGenerationAttachment({
          userId: owner,
          generationId: second.accepted.generation.id,
          outputId: second.output.id,
          targetType: "timeline_clip",
          targetId: "clip-2"
        });
        const listed = await m.listGenerationAttachments({
          userId: owner,
          targetType: "timeline_clip",
          targetId: "clip-1"
        });
        // Two rows of one millisecond have no order, so the case checks the set.
        expect(listed).toHaveLength(2);
        expect(listed).toEqual(expect.arrayContaining([first.attachment, second.attachment]));
        expect(
          await m.listGenerationAttachments({ userId: owner, targetType: "timeline_clip", targetId: "clip-2" })
        ).toEqual([elsewhere]);
        expect(
          await m.listGenerationAttachments({ userId: owner, targetType: "timeline_clip", targetId: "clip-3" })
        ).toEqual([]);
      });

      testCaseWithOtherUser("lists no attachment of another user", keys, async (m, owner, other) => {
        await attachmentUnderLease(m, owner, "list-other");
        expect(
          await m.listGenerationAttachments({ userId: other, targetType: "timeline_clip", targetId: "clip-1" })
        ).toEqual([]);
      });
    });

    describe("recordGenerationAttempt", () => {
      testCase(
        "records the first attempt of a ledger generation as a call that ran, once",
        [
          "createGenerationRecord",
          "recordGenerationAttempt",
          "getGenerationAttempt",
          "recordGenerationOutput",
          "listGenerationOutputs"
        ],
        async (m, owner) => {
          const created = applied(
            await m.createGenerationRecord({
              userId: owner,
              row: { provider: "kie", model: "suno", status: "completed", node_type: "direct.music" }
            }),
            "The ledger row"
          );
          const attempt = await m.recordGenerationAttempt({ userId: owner, generationId: created.id, provider: "kie" });
          expect(attempt).toMatchObject({
            generation_id: created.id,
            attempt_number: 1,
            provider: "kie",
            submission_status: "submitted",
            provider_status: "succeeded",
            next_check_at: null,
            lease_owner: null
          });
          expect(await m.recordGenerationAttempt({ userId: owner, generationId: created.id, provider: "kie" })).toEqual(
            attempt
          );
          expect(await m.getGenerationAttempt({ userId: owner, id: attempt.id })).toEqual(attempt);
          const output = await m.recordGenerationOutput({
            userId: owner,
            generationId: created.id,
            attemptId: attempt.id,
            outputKey: "media"
          });
          expect(await m.listGenerationOutputs({ userId: owner, attemptId: attempt.id })).toEqual([output]);
        }
      );

      testCase(
        "answers the attempt a generation was accepted with",
        ["acceptGeneration", "recordGenerationAttempt"],
        async (m, owner) => {
          const accepted = await accept(m, owner, "record-attempt");
          expect(
            await m.recordGenerationAttempt({ userId: owner, generationId: accepted.generation.id, provider: "fal_ai" })
          ).toEqual(accepted.attempt);
        }
      );

      testCaseWithOtherUser(
        "throws for a generation the user does not own",
        ["acceptGeneration", "recordGenerationAttempt"],
        async (m, owner, other) => {
          const accepted = await accept(m, owner, "record-attempt-other");
          await expect(
            m.recordGenerationAttempt({ userId: other, generationId: accepted.generation.id, provider: "fal_ai" })
          ).rejects.toThrow();
          await expect(
            m.recordGenerationAttempt({ userId: owner, generationId: UNKNOWN_ID, provider: "fal_ai" })
          ).rejects.toThrow();
        }
      );
    });

    describe("settleGenerationAttachments", () => {
      testCase(
        "settles the destination work once, from pending, and stops scheduling",
        ["acceptGeneration", "claimGenerationLease", "transitionGeneration", "settleGenerationAttachments", "getGeneration"],
        async (m, owner) => {
          const { generation } = await accept(m, owner, "settle");
          const id = generation.id;
          const held = applied(
            await m.claimGenerationLease({ userId: owner, id, workerId: WORKER, now: at(0), expiresAt: at(60) }),
            "The claim"
          );
          applied(
            await m.transitionGeneration({
              userId: owner,
              id,
              workerId: WORKER,
              leaseVersion: held.lease_version,
              set: { attachment_status: "pending", next_check_at: at(300) }
            }),
            "The transition"
          );
          expect(await m.settleGenerationAttachments({ userId: owner, id, status: "attached" })).toEqual({ ok: true });
          expect(await m.getGeneration({ userId: owner, id })).toMatchObject({
            attachment_status: "attached",
            next_check_at: null
          });
          expect(await m.settleGenerationAttachments({ userId: owner, id, status: "superseded" })).toEqual(CONFLICT);
          expect(
            await m.settleGenerationAttachments({ userId: owner, id: UNKNOWN_ID, status: "attached" })
          ).toEqual(NOT_FOUND);
        }
      );
    });

    describe("requestGenerationCancellation", () => {
      testCase(
        "records the request at now",
        ["acceptGeneration", "requestGenerationCancellation", "getGeneration"],
        async (m, owner) => {
          const { generation } = await accept(m, owner, "cancel");
          expect(
            await m.requestGenerationCancellation({ userId: owner, id: generation.id, now: at(5) })
          ).toEqual({ ok: true });
          expect(await m.getGeneration({ userId: owner, id: generation.id })).toMatchObject({
            cancel_requested_at: at(5)
          });
        }
      );

      testCase(
        "refuses a generation past running, and answers not_found for an unknown id",
        [
          "acceptGeneration",
          "claimGenerationLease",
          "transitionGeneration",
          "requestGenerationCancellation",
          "getGeneration"
        ],
        async (m, owner) => {
          const { generation } = await accept(m, owner, "cancel-completed");
          const id = generation.id;
          const held = applied(
            await m.claimGenerationLease({ userId: owner, id, workerId: WORKER, now: at(0), expiresAt: at(60) }),
            "The claim"
          );
          applied(
            await m.transitionGeneration({
              userId: owner,
              id,
              workerId: WORKER,
              leaseVersion: held.lease_version,
              set: { status: "completed" }
            }),
            "The transition"
          );
          const snapshot = await m.getGeneration({ userId: owner, id });
          expect(await m.requestGenerationCancellation({ userId: owner, id, now: at(5) })).toEqual(CONFLICT);
          expect(await m.getGeneration({ userId: owner, id })).toEqual(snapshot);
          expect(
            await m.requestGenerationCancellation({ userId: owner, id: UNKNOWN_ID, now: at(5) })
          ).toEqual(NOT_FOUND);
        }
      );
    });

    describe("the owner rule", () => {
      testCaseWithOtherUser(
        "another user's id finds no generation, attempt or output",
        ["acceptGeneration", "getGeneration", "getGenerationAttempt", "recordGenerationOutput", "listGenerationOutputs"],
        async (m, owner, other) => {
          const { generation, attempt } = await accept(m, owner, "owner-reads");
          await m.recordGenerationOutput({
            userId: owner,
            generationId: generation.id,
            attemptId: attempt.id,
            outputKey: "images"
          });
          expect(await m.getGeneration({ userId: other, id: generation.id })).toBeNull();
          expect(await m.getGeneration({ userId: other, id: generation.id, includeParameters: true })).toBeNull();
          expect(await m.getGenerationAttempt({ userId: other, id: attempt.id })).toBeNull();
          expect(await m.listGenerationOutputs({ userId: other, attemptId: attempt.id })).toEqual([]);
        }
      );

      testCaseWithOtherUser(
        "another user's id changes no lease: claim, renew, bind and transition answer not_found",
        [...new Set(LEASE_KINDS.flatMap((lease) => lease.keys))],
        async (m, owner, other) => {
          for (const [index, lease] of LEASE_KINDS.entries()) {
            const id = lease.id(await accept(m, owner, `owner-lease-${index}`));
            const held = applied(
              await lease.claim(m, { userId: owner, id, workerId: WORKER, now: at(0), expiresAt: at(60) }),
              "The claim"
            );
            const snapshot = present(await lease.read(m, owner, id), "The row");
            const fenced = { userId: other, id, workerId: WORKER, leaseVersion: held.lease_version };
            expect(
              await lease.claim(m, { userId: other, id, workerId: OTHER_WORKER, now: at(60), expiresAt: at(120) })
            ).toEqual(NOT_FOUND);
            expect(await lease.renew(m, { ...fenced, expiresAt: at(300) })).toEqual(NOT_FOUND);
            expect(await lease.bind(m, { ...fenced, providerRequestId: "request-1" })).toEqual(NOT_FOUND);
            expect(
              await lease.transition(m, { ...fenced, set: { provider_status: "running", next_check_at: at(300) } })
            ).toEqual(NOT_FOUND);
            expect(await lease.read(m, owner, id)).toEqual(snapshot);
          }
        }
      );

      testCaseWithOtherUser(
        "another user's id changes no output: record throws, save and confirm answer not_found",
        [
          "acceptGeneration",
          "claimAttemptLease",
          "recordGenerationOutput",
          "listGenerationOutputs",
          "saveGenerationOutput",
          "confirmGenerationOutput"
        ],
        async (m, owner, other) => {
          const { accepted, fence, output } = await outputUnderLease(m, owner, "owner-output");
          await expect(
            m.recordGenerationOutput({
              userId: other,
              generationId: accepted.generation.id,
              attemptId: accepted.attempt.id,
              outputKey: "images",
              outputIndex: 1
            })
          ).rejects.toThrow();
          expect(
            await m.saveGenerationOutput({
              userId: other,
              id: output.id,
              state: { status: "saving", pending_import: STAGED },
              fence
            })
          ).toEqual(NOT_FOUND);
          expect(
            await m.confirmGenerationOutput({ userId: other, id: output.id, assetId: STAGED.assetId, fence })
          ).toEqual(NOT_FOUND);
          const outputs = await m.listGenerationOutputs({ userId: owner, attemptId: accepted.attempt.id });
          expect(outputs.map((row) => row.id)).toEqual([output.id]);
          expect(outputs[0]).toMatchObject({ status: "pending", asset_id: null, pending_import: null });
        }
      );

      testCaseWithOtherUser(
        "another user's id changes no attachment: track throws, transition answers not_found",
        [
          "acceptGeneration",
          "claimAttemptLease",
          "recordGenerationOutput",
          "trackGenerationAttachment",
          "transitionGenerationAttachment"
        ],
        async (m, owner, other) => {
          const { accepted, fence, output, attachment } = await attachmentUnderLease(m, owner, "owner-attach");
          await expect(
            m.trackGenerationAttachment({
              userId: other,
              generationId: accepted.generation.id,
              outputId: output.id,
              targetType: "timeline_clip",
              targetId: "clip-2"
            })
          ).rejects.toThrow();
          expect(
            await m.transitionGenerationAttachment({
              userId: other,
              id: attachment.id,
              change: { status: "attached" },
              fence
            })
          ).toEqual(NOT_FOUND);
          expect(await readAttachment(m, owner, attachment)).toEqual(attachment);
        }
      );

      testCaseWithOtherUser(
        "another user's id settles nothing",
        ["acceptGeneration", "claimGenerationLease", "transitionGeneration", "settleGenerationAttachments", "getGeneration"],
        async (m, owner, other) => {
          const { generation } = await accept(m, owner, "owner-settle");
          const id = generation.id;
          const held = applied(
            await m.claimGenerationLease({ userId: owner, id, workerId: WORKER, now: at(0), expiresAt: at(60) }),
            "The claim"
          );
          applied(
            await m.transitionGeneration({
              userId: owner,
              id,
              workerId: WORKER,
              leaseVersion: held.lease_version,
              set: { attachment_status: "pending" }
            }),
            "The transition"
          );
          const snapshot = await m.getGeneration({ userId: owner, id });
          expect(await m.settleGenerationAttachments({ userId: other, id, status: "attached" })).toEqual(NOT_FOUND);
          expect(await m.getGeneration({ userId: owner, id })).toEqual(snapshot);
        }
      );

      testCaseWithOtherUser(
        "another user's id requests no cancellation",
        ["acceptGeneration", "requestGenerationCancellation", "getGeneration"],
        async (m, owner, other) => {
          const { generation } = await accept(m, owner, "owner-cancel");
          const snapshot = await m.getGeneration({ userId: owner, id: generation.id });
          expect(
            await m.requestGenerationCancellation({ userId: other, id: generation.id, now: at(5) })
          ).toEqual(NOT_FOUND);
          expect(await m.getGeneration({ userId: owner, id: generation.id })).toEqual(snapshot);
        }
      );
    });
  });
}
