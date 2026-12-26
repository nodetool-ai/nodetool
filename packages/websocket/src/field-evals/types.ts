/**
 * Field-failure evals: cases cut from real chat threads where an agent got
 * stuck, so a change to a prompt, a skill or a tool can be measured against
 * the failures users actually hit.
 *
 * A case runs through the real product chat turn (`runChatJob`): the chat
 * system prompt, the shipped skill catalog, the CodeAct prelude, the
 * capability modules and the server capabilities behind them. Nothing in the
 * path is a stand-in except the model (replay mode) and media providers.
 */

/**
 * The recurring failure a case reproduces. The codes match the failure
 * catalogue in `docs/harnesses.md`, "Field-failure evals".
 */
export type FailureCode =
  /** Invented names: exports, module paths, globals, object-model methods. */
  | "F1"
  /** Wrong argument shape: positional args, wrong keys, unknown op names. */
  | "F2"
  /** Misread result shape: array methods on a wrapped result. */
  | "F3"
  /** Collision with a binding the action prelude declares. */
  | "F4"
  /** The turn stops before the job is done. */
  | "F5"
  /** Storyboard pipeline left incomplete: no still model, no stills, no cast. */
  | "F6"
  /** Timeline document edits rejected by the schema. */
  | "F7"
  /** Dynamic `import()` or `require` in an action. */
  | "F8";

/** Where the failure was seen. Aggregates only: no thread content. */
export interface FieldEvidence {
  /** Threads in which this failure class appeared. */
  threads: number;
  /** Models that hit it, as `provider/model`. */
  models: readonly string[];
  /** Month of the latest occurrence, `YYYY-MM`. */
  lastSeen: string;
}

/** The result of one `execute_code` action, as the guest contract returns it. */
export interface ActionResult {
  ok: boolean;
  result?: unknown;
  error?: string;
  /** The raw tool message, for diagnostics. */
  raw: string;
}

/**
 * A code action that prepares the world before the case runs. Its returned
 * object is merged into the case variables, and `{{name}}` in later code is
 * replaced with the variable's value.
 */
export interface SeedAction {
  describe: string;
  code: string;
}

/**
 * Replay the action an agent actually wrote, minimized and with private
 * content removed, through today's harness.
 *
 * Score: 1 when the action now does what the agent meant (`passes`), 0.5 when
 * it still fails but the error names the fix (`guide`), 0 otherwise.
 */
export interface ReplaySpec {
  code: string;
  /** What the agent meant the action to achieve. */
  intent: string;
  /** Defaults to `result.ok`. */
  passes?: (result: ActionResult) => boolean;
  /**
   * Matches an error that tells the model the exact correction, so the next
   * action can succeed. Absent means only success counts.
   */
  guide?: RegExp;
}

/** A named check over the state a live run left behind. */
export interface LiveCheck {
  name: string;
  describe: string;
  /** A code action run after the turn that reads the state to grade. */
  read: string;
  test: (state: unknown) => boolean;
}

/**
 * Hand the user's own request to a real model in the real chat turn.
 *
 * Score: the share of checks that passed. Friction (failed actions by failure
 * code) is reported beside it.
 */
export interface LiveSpec {
  /** The user's message, private details replaced. */
  prompt: string;
  checks: readonly LiveCheck[];
  /** Turn deadline. Defaults to 15 minutes. */
  timeoutMs?: number;
}

export interface FieldCase {
  id: string;
  failure: FailureCode;
  title: string;
  evidence: FieldEvidence;
  seed?: readonly SeedAction[];
  replay?: ReplaySpec;
  live?: LiveSpec;
}

export type ReplayVerdict = "pass" | "guided" | "fail" | "error";

export interface ReplayReport {
  caseId: string;
  failure: FailureCode;
  verdict: ReplayVerdict;
  score: number;
  /** The action's error, or the seed or harness error for `error`. */
  error?: string;
  durationMs: number;
}

/** Failed actions in a live run, by failure code. */
export type FrictionCounts = Partial<Record<FailureCode | "other", number>>;

export interface LiveReport {
  caseId: string;
  failure: FailureCode;
  provider: string;
  model: string;
  /** The turn reached its terminal frame before the deadline. */
  completed: boolean;
  checks: Array<{ name: string; describe: string; passed: boolean; error?: string }>;
  score: number;
  actions: number;
  failedActions: number;
  friction: FrictionCounts;
  /** Failed action errors, verbatim, for the optimizer to read. */
  errors: string[];
  reply: string;
  durationMs: number;
  error?: string;
}
