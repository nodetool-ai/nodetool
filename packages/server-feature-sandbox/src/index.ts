import {
  hasReturnStatement,
  wrapImplicitReturn,
  usesEmitOutputContract,
  normalizeCodeOutput
} from "@nodetool-ai/protocol/code-body";
import { runInSandbox } from "@nodetool-ai/sandbox-runtime";
import type { SandboxModuleResolution } from "@nodetool-ai/protocol";
import type { SandboxLimits } from "@nodetool-ai/sandbox-runtime";
import type { ServerFeature } from "@nodetool-ai/server-features";
import type { MinimalFeatureHost } from "@nodetool-ai/server-minimal";

const RESERVED_INPUT_KEYS: ReadonlySet<string> = new Set([
  "code",
  "script",
  "packages",
  "secrets",
  "timeout",
  "max_response_mb",
  "allow_local_network",
  "allow_host_filesystem"
]);

type RegisteredNodeDefinition = Parameters<
  MinimalFeatureHost["execution"]["register"]
>[0];
type RegisteredNodeExecutor = ReturnType<RegisteredNodeDefinition["create"]>;
type RegisteredNodeInputs = Parameters<RegisteredNodeExecutor["process"]>[0];
type RegisteredNodeInputValue = RegisteredNodeInputs[string];

type JsonSafeValue =
  | string
  | number
  | boolean
  | null
  | undefined
  | JsonSafeValue[]
  | JsonSafeObject;

type JsonSafeObject = { [key: string]: JsonSafeValue };

function isString<T>(value: T): value is T & string {
  return typeof value === "string";
}

function isNumber<T>(value: T): value is T & number {
  return typeof value === "number" && Number.isFinite(value);
}

function normalizeSecretNames<T>(values: readonly T[]): string[] {
  return values
    .filter(isString)
    .map((name) => name.trim())
    .filter((name) => name.length > 0);
}

function bytesAsBase64(
  this: RegisteredNodeInputs,
  key: string,
  serialized: JsonSafeValue
): JsonSafeValue {
  const raw = this[key];
  const isRefData = key === "data" && isString(this.type);
  return isRefData && raw instanceof Uint8Array
    ? Buffer.from(raw).toString("base64")
    : serialized;
}

function cloneGuestValue(value: RegisteredNodeInputValue): JsonSafeValue {
  if (value === null || value === undefined) {
    return value;
  }
  try {
    const serialized = JSON.stringify(value, bytesAsBase64);
    if (serialized === undefined) {
      return null;
    }
    return JSON.parse(serialized);
  } catch {
    return null;
  }
}

function buildGuestInputs(inputs: RegisteredNodeInputs): JsonSafeObject {
  return Object.fromEntries(
    Object.entries(inputs)
      .filter(([key]) => !RESERVED_INPUT_KEYS.has(key) && !key.startsWith("_"))
      .map(([key, value]) => [key, cloneGuestValue(value)])
  );
}

/** Explicitly installed QuickJS execution. Host JavaScript is never a fallback. */
export function createSandboxFeature(
  options: {
    readonly limits?: SandboxLimits;
    readonly modules?: SandboxModuleResolution;
  } = {}
): ServerFeature<MinimalFeatureHost> {
  return {
    descriptor: {
      id: "code",
      apiVersion: 1,
      requires: [],
      capabilities: ["sandbox"],
      nodeTypes: ["nodetool.code.Code"]
    },
    activate(host) {
      host.execution.register({
        dynamicOutputs: true,
        type: {
          nodeType: "nodetool.code.Code",
          supportsDynamicInputs: true,
          outputs: {},
          descriptorDefaults: {
            input_mode: "buffered",
            is_streaming_input: false,
            is_streaming_output: false
          }
        },
        create: (node, request) => {
          const state = {};
          return {
            async process(inputs) {
              if (!isString(inputs.code)) {
                throw new Error("Code must be a JavaScript string");
              }
              const modern = usesEmitOutputContract(inputs.code);
              const code =
                modern || hasReturnStatement(inputs.code)
                  ? inputs.code
                  : wrapImplicitReturn(inputs.code);
              const normalizedDeclared = Array.isArray(inputs.secrets)
                ? normalizeSecretNames(inputs.secrets)
                : [];
              const declaredSecrets =
                normalizedDeclared.length > 0 ? normalizedDeclared : null;
              const timeoutSeconds =
                isNumber(inputs.timeout) && inputs.timeout > 0
                  ? inputs.timeout
                  : 30;
              const maxResponseMB =
                isNumber(inputs.max_response_mb) && inputs.max_response_mb > 0
                  ? inputs.max_response_mb
                  : 1;
              const rawHostScope = options.limits?.secretScope;
              const hostScope = Array.isArray(rawHostScope)
                ? normalizeSecretNames(rawHostScope)
                : null;
              const secretScope =
                hostScope === null
                  ? declaredSecrets
                  : declaredSecrets !== null
                    ? declaredSecrets.filter((name) => hostScope.includes(name))
                    : hostScope;
              const requestedResponseBytes = maxResponseMB * 1024 * 1024;
              const maxResponseBodyBytes =
                options.limits?.maxResponseBodyBytes === undefined
                  ? requestedResponseBytes
                  : Math.min(
                      options.limits.maxResponseBodyBytes,
                      requestedResponseBytes
                    );
              const guestInputs = buildGuestInputs(inputs);
              const result = await runInSandbox({
                code,
                modules: options.modules,
                globals: { inputs: guestInputs, state },
                signal: request.signal,
                timeoutMs:
                  timeoutSeconds > 0 ? timeoutSeconds * 1000 : undefined,
                workspace: request.workspace,
                getSecret: (name) => host.readSecret(request.userId, name),
                readAsset: (reference) =>
                  host.readAsset(request.userId, reference),
                limits: {
                  ...options.limits,
                  maxResponseBodyBytes,
                  secretScope
                },
                onLog: (level, content) =>
                  request.emit({
                    type: "log_update",
                    node_id: node.id,
                    node_name: "Code",
                    content,
                    severity:
                      level === "error"
                        ? "error"
                        : level === "warn"
                          ? "warning"
                          : "info"
                  }),
                onProgress: (progress, chunk) =>
                  request.emit({
                    type: "node_progress",
                    node_id: node.id,
                    progress,
                    total: 100,
                    chunk
                  })
              });
              if (!result.success) {
                throw new Error(result.error ?? "Sandbox execution failed");
              }
              if (!modern) {
                return normalizeCodeOutput(result.result);
              }
              const outputs = Object.fromEntries(
                (result.emitted ?? []).map((entry) => [entry.name, entry.value])
              );
              return { ...outputs, ...result.outputs };
            }
          };
        }
      });
    }
  };
}
export default createSandboxFeature();
