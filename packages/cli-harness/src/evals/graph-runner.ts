/**
 * Real graph runner for the `graph-e2e` eval suite.
 *
 * The suite lives in `@nodetool-ai/agents`, which has no execution dependency —
 * it takes a `GraphRunner` from its caller. This is that caller's side: the
 * planned graph runs through `ExecutionSession` exactly as `nodetool debug`
 * runs one, and the terminal status plus every output the run surfaced come
 * back in the shape the harness scores.
 *
 * Integration code (registries, runtime context, Python bridge) — exercised by
 * running the suite, not by unit tests.
 */
import { getDefaultAssetsPath } from "@nodetool-ai/config";
import { setupLocalDb } from "@nodetool-ai/cli-local/local-db";
import { getSecret } from "@nodetool-ai/models";
import { ExecutionSession, toRawGraphInput } from "@nodetool-ai/execution";
import type {
  GraphRunner,
  GraphRunOutput,
  GraphRunResult
} from "@nodetool-ai/agents";
import type { ProcessingMessage } from "@nodetool-ai/protocol";
import { ProcessingContext, getProvider } from "@nodetool-ai/runtime";
import type { BaseProvider } from "@nodetool-ai/runtime";
import { FileStorageAdapter } from "@nodetool-ai/storage";
import { createGraphNodeTypeResolver } from "@nodetool-ai/node-sdk";
import { buildFullRegistry } from "@nodetool-ai/cli-execution/node-registry";
import { installLocalModelInterfaces } from "@nodetool-ai/cli-execution/local-model-interfaces";
import { FAKE_MEDIA_PROVIDER_ID, createFakeMediaProvider } from "./fake-media-provider.js";
import { isRecord, isString } from "@nodetool-ai/cli-common/predicates";
import { checkoutPackageAssetsDir } from "@nodetool-ai/cli-common/package-assets";

/**
 * Build the runner the eval harness calls once per planned graph. The registry
 * is built once and reused across cases; each case gets a fresh session,
 * context, and job id.
 */
export async function createEvalGraphRunner(
  options: {
    /**
     * `--fake-media`: serves every provider a graph selects except
     * {@link realProviderIds}, so a graph that picked `fal_ai` or `gemini`
     * for an image runs against tiny valid files instead of failing on a
     * missing key. The agent's own provider stays real, so Agent and LLM
     * steps produce real text for the judge.
     */
    fakeProvider?: BaseProvider;
    /** Provider ids resolved through the registry even with a fake. */
    realProviderIds?: readonly string[];
    /**
     * The run's own model. A language call that reaches the fake (an Agent
     * step on a provider this machine cannot reach) is answered by it.
     */
    languageModel?: { providerId: string; modelId: string };
    /**
     * Opens the database the run's assets are written to. Defaults to the
     * local SQLite database `workflows run` uses; tests pass an in-memory one.
     */
    openDb?: () => Promise<void>;
  } = {}
): Promise<GraphRunner> {
  // A generation node saves its result as an asset, and an asset needs the
  // local persistence `workflows run` installs. Without it every image,
  // video or speech step failed with "model interface 'createAsset' is not
  // configured", which scored a harness gap as a graph failure.
  await (options.openDb ?? openLocalDb)();
  await installLocalModelInterfaces();
  // A case's inputs are an example's shipped `package://` files. Point the
  // runtime at this checkout's copy, as `debug` does, so they load with no
  // server running.
  if (!process.env["NODETOOL_PACKAGE_ASSETS_DIR"]) {
    const packageAssets = checkoutPackageAssetsDir();
    if (packageAssets) process.env["NODETOOL_PACKAGE_ASSETS_DIR"] = packageAssets;
  }
  const registry = await buildFullRegistry();
  const fake = options.fakeProvider;
  const realProviders = new Set(options.realProviderIds ?? []);

  return async ({ graph, params: givenParams, triggerPayload, timeoutMs, signal }) => {
    let params = givenParams;
    const startedAt = Date.now();
    const abortedResult = (): GraphRunResult => ({
      ok: false,
      status: "cancelled",
      error: "run aborted",
      outputs: [],
      nodeErrors: [],
      durationMs: Date.now() - startedAt
    });
    if (signal?.aborted) return abortedResult();
    const jobId = `eval-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

    const context = new ProcessingContext({
      jobId,
      workflowId: null,
      userId: "1",
      secretResolver: getSecret,
      storage: new FileStorageAdapter(getDefaultAssetsPath()),
      workspaceDir: null,
      workspaceStorage: null
    });
    if (fake) {
      const secret = (key: string) => context.getSecret(key);
      const language = options.languageModel;
      context.setProviderResolver(async (providerId) => {
        if (realProviders.has(providerId)) return getProvider(providerId, secret);
        if (!language) return fake;
        return createFakeMediaProvider({
          provider: await getProvider(language.providerId, secret),
          model: language.modelId
        });
      });
    }

    if (fake) params = await inlineFakeMedia(params, fake);
    if (signal?.aborted) return abortedResult();

    const session = await ExecutionSession.create({
      graph: toRawGraphInput(graph),
      registry,
      // Registry alone hydrates node flags but not `propertyTypes`, and
      // correlation analysis reads list-ness only from that map — without it
      // every `list[...]` handle reads as non-list, so a stream arriving on
      // one collapses to empty scope and the node runs once on the last
      // value. A planner-built graph never carries the map, so an eval would
      // score a graph the real runner executes differently.
      resolveNodeType: createGraphNodeTypeResolver(registry).resolveNodeType,
      jobId,
      params,
      context,
      triggerEvent: triggerEventFor(graph, triggerPayload, jobId),
      limits: { runTimeoutMs: timeoutMs }
    });

    const abort = (): void => session.cancel("aborted");
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) abort();

    let result;
    try {
      // `session.result` never rejects — kernel failures resolve as
      // `status: "failed"` rather than throwing.
      result = await session.result;
    } finally {
      signal?.removeEventListener("abort", abort);
    }

    const messages = result.messages ?? [];
    const outputs = collectOutputs(messages, result.outputs);
    const timedOut = session.cancelReason === "timeout";
    const aborted = session.cancelReason === "aborted";

    return {
      ok: result.status === "completed",
      status: result.status,
      error:
        result.error ??
        (timedOut
          ? `run exceeded timeout (${timeoutMs}ms)`
          : aborted
            ? "run aborted"
            : undefined),
      outputs,
      nodeErrors: collectNodeErrors(messages),
      durationMs: Date.now() - startedAt
    };
  };
}

/** The wake-up for the graph's first trigger node, as `--trigger-event` sends it. */
function triggerEventFor(
  graph: { nodes: Array<{ id: string; type: string }> },
  payload: unknown,
  jobId: string
): { node_id: string; payload: unknown; input_id: string } | null {
  if (payload === undefined) return null;
  const trigger = graph.nodes.find((n) => n.type.startsWith("nodetool.triggers."));
  return trigger ? { node_id: trigger.id, payload, input_id: `${jobId}-event` } : null;
}

async function openLocalDb(): Promise<void> {
  await setupLocalDb({ unlockSecrets: false });
}

/**
 * With `--fake-media`, replace every media input that points at a shipped
 * package file (`package://…`, which `npm run media:pull` fetches) by a tiny
 * valid file of the same kind, inline. A machine without the media then runs
 * the case the same way as one with it; the outputs are judged on the graph
 * anyway. An unselected media model input gets the fake model of its kind.
 */
async function inlineFakeMedia(
  params: Record<string, unknown>,
  fake: BaseProvider
): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(params)) {
    out[name] = await fakeMediaFor(value, fake);
  }
  return out;
}

/**
 * The fake model an unselected media model input gets. An example ships its
 * `VideoModelInput` and the like empty because its user picks the model, and
 * the run refuses an unselected model. Language models get the run's model in
 * `withRunLanguageModel` instead.
 */
const FAKE_MODEL_FOR_KIND: Readonly<Record<string, string | undefined>> = {
  image_model: "fake-image",
  video_model: "fake-video",
  tts_model: "fake-tts",
  asr_model: "fake-asr",
  embedding_model: "fake-embedding"
};

async function fakeMediaFor(value: unknown, fake: BaseProvider): Promise<unknown> {
  if (Array.isArray(value)) {
    return Promise.all(value.map((v) => fakeMediaFor(v, fake)));
  }
  if (!isRecord(value)) return value;
  const ref = value;
  const fakeModel = isString(ref["type"]) ? FAKE_MODEL_FOR_KIND[ref["type"]] : undefined;
  if (fakeModel && !ref["id"]) {
    return { ...ref, provider: FAKE_MEDIA_PROVIDER_ID, id: fakeModel, name: fakeModel };
  }
  const uri = ref["uri"];
  if (!isString(uri) || !uri.startsWith("package://")) return value;
  const bytes = await fakeBytes(ref["type"], fake);
  // Raw base64, not the byte array: a Code node body reads the ref through
  // the sandbox, and a byte array does not survive that crossing.
  return bytes
    ? { ...ref, uri: "", data: Buffer.from(bytes).toString("base64") }
    : value;
}

async function fakeBytes(
  type: unknown,
  fake: BaseProvider
): Promise<Uint8Array | null> {
  switch (type) {
    case "image":
      return fake.textToImage({ prompt: "fake", model: { id: "fake-image" } } as never);
    case "video":
      return fake.textToVideo({ prompt: "fake", model: { id: "fake-video" } } as never);
    case "audio": {
      const music = await fake.textToMusic({ prompt: "fake", model: { id: "fake-music" } } as never);
      return music.data;
    }
    default:
      return null;
  }
}

/**
 * Outputs come from the `output_update` stream, whose `output_name` is the
 * output node's workflow-facing name — the name a case's expectations refer to.
 * Streamed values arrive as chunks, so string chunks for one name concatenate
 * and any other type keeps the last value. `RunResult.outputs` fills in
 * anything the stream didn't carry.
 */
function collectOutputs(
  messages: readonly ProcessingMessage[],
  runOutputs: Record<string, unknown[]> | undefined
): GraphRunOutput[] {
  const byName = new Map<string, GraphRunOutput>();
  // `RunResult.outputs` keys an output node by its descriptor name, falling
  // back to the node id — which is the same value the stream already reported
  // under the node's workflow-facing name. Track the ids so the fallback merge
  // doesn't add a second, id-keyed copy of an output we already have.
  const seenNodeIds = new Set<string>();

  for (const msg of messages) {
    if (msg.type !== "output_update") continue;
    const name = String(msg.output_name ?? msg.node_name ?? "output");
    const nodeId = msg.node_id;
    const previous = byName.get(name);
    const value =
      previous &&
      isString(previous.value) &&
      isString(msg.value) &&
      msg.disposition !== "replace"
        ? previous.value + msg.value
        : msg.value;
    byName.set(name, { name, nodeId, value });
    if (nodeId) seenNodeIds.add(nodeId);
  }

  for (const [name, values] of Object.entries(runOutputs ?? {})) {
    if (byName.has(name) || seenNodeIds.has(name) || values.length === 0)
      continue;
    byName.set(name, {
      name,
      value: values.length === 1 ? values[0] : values
    });
  }

  return [...byName.values()];
}

function collectNodeErrors(
  messages: readonly ProcessingMessage[]
): { nodeId: string | null; message: string }[] {
  const errors: { nodeId: string | null; message: string }[] = [];
  for (const msg of messages) {
    if (
      msg.type === "node_update" &&
      (msg.status === "error" || msg.status === "failed")
    ) {
      errors.push({
        nodeId: msg.node_id,
        message: msg.error ?? String(msg.status)
      });
    } else if (msg.type === "error") {
      errors.push({ nodeId: null, message: msg.message });
    }
  }
  return errors;
}
