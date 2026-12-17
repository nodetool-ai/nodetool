/**
 * `nodetool worker` CLI commands — GPU-worker provisioning, registered on a
 * Commander `Command` via `registerWorkerCommands(program)`.
 *
 * The whole group runs against a single `WorkerManager` (from
 * `@nodetool-ai/compute`), which owns the profiles→instances identity model and
 * loads each target's API key from the secret store. The CLI's only job is to
 * unlock the DB + master key (like the deleted `runpod-worker.ts` script did),
 * parse flags, and render the manager's results.
 *
 * Verbs:
 *   worker profile add <name> --target <t> --image <img> [--gpu <g>] [--disk <gb>] [...]
 *   worker profile list [--json]
 *   worker profile rm <name>
 *   worker create --profile <name> [--attach]
 *   worker create --target <t> --image <img> [--gpu <g>] [--attach]   (inline)
 *   worker list [--json]
 *   worker status <id>
 *   worker stop <id> | --all
 *   worker terminate <id>
 */

import { readFileSync } from "node:fs";
import { resolve as resolvePath } from "node:path";

import { Command } from "commander";

import {
  comfyEndpointFromWsUrl,
  waitForComfyServer,
  WorkerManager
} from "@nodetool-ai/compute";
import type { TokenPolicy } from "@nodetool-ai/models";
import { initMasterKey } from "@nodetool-ai/security";
import { setupLocalDb } from "@nodetool-ai/cli-local/local-db";
import { registerWorkerModelsCommands } from "./worker-models.js";
import { printTable, asJson } from "@nodetool-ai/cli-common/commands/output";

const SUPPORTED_TARGETS = ["runpod", "vast", "verda"] as const;
type SupportedTarget = (typeof SUPPORTED_TARGETS)[number];
const TOKEN_POLICIES = ["generate", "fixed"] as const satisfies readonly TokenPolicy[];

/**
 * Redact a high-entropy bearer token for human-readable output. Shows only the
 * first 8 characters so the user can confirm a token exists without leaking the
 * full secret to shell history, CI logs, or terminal transcripts. The full
 * token is retrievable on demand via `worker token <id>`.
 */
function maskToken(token: string | null | undefined): string {
  if (!token) {
    return "(none)";
  }
  return `${token.slice(0, 8)}… (full token: worker token <id>)`;
}

// ---------------------------------------------------------------------------
// Manager + DB setup
// ---------------------------------------------------------------------------

/**
 * Unlock the DB + master key (so the manager can read API keys from the secret
 * store) and return a fresh `WorkerManager`. Mirrors the resolution the deleted
 * `runpod-worker.ts` script used: best-effort init, env fallback handled inside
 * the manager.
 */
async function getWorkerManager(): Promise<WorkerManager> {
  try {
    await setupLocalDb({ unlockSecrets: false });
    await initMasterKey();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(
      `Could not unlock the secret store: ${msg}\n` +
        `Falling back to env vars for provider API keys.`
    );
  }
  return new WorkerManager();
}

/** Unify error handling on every sub-command: print and exit non-zero. */
function runAction<A extends unknown[]>(
  fn: (...args: A) => Promise<void>
): (...args: A) => Promise<void> {
  return async (...args: A): Promise<void> => {
    try {
      await fn(...args);
    } catch (err) {
      console.error(err instanceof Error ? err.message : String(err));
      process.exit(1);
    }
  };
}

function assertTarget(value: string): SupportedTarget {
  if (!SUPPORTED_TARGETS.includes(value as SupportedTarget)) {
    throw new Error(
      `Invalid --target '${value}': expected one of ${SUPPORTED_TARGETS.join(", ")}.`
    );
  }
  return value as SupportedTarget;
}

function assertTokenPolicy(value: string): TokenPolicy {
  if (!TOKEN_POLICIES.includes(value as TokenPolicy)) {
    throw new Error(
      `Invalid --token-policy '${value}': expected one of ${TOKEN_POLICIES.join(", ")}.`
    );
  }
  return value as TokenPolicy;
}

/**
 * Digits only. `Number.parseInt` read "1.5" as 1 and "200GB" as 200, so a
 * mistyped size or timeout ran with a different value instead of failing.
 */
function parseDigits(value: string): number {
  const trimmed = value.trim();
  return /^\d+$/.test(trimmed) ? Number(trimmed) : Number.NaN;
}

/**
 * Parse an optional duration flag into a positive integer (or null when
 * absent). Rejects non-numeric / zero / negative input up front so the reaper
 * never gets a NaN or a negative timeout that would stop a worker immediately.
 */
function parsePositiveMinutes(
  value: string | undefined,
  flag: string
): number | null {
  if (value == null) {
    return null;
  }
  const n = parseDigits(value);
  if (!Number.isInteger(n) || n <= 0) {
    throw new Error(`Invalid ${flag} '${value}': expected a positive integer.`);
  }
  return n;
}

/**
 * Parse a positive-integer flag, rejecting anything else.
 *
 * A silently-dropped size is worse than a rejected one: the caller believes
 * they asked for 200 GB and gets the 100 GB default, which only shows up as a
 * download failing partway through on a rented GPU.
 */
function parsePositiveInt(
  value: string | undefined,
  flag: string
): number | undefined {
  if (value == null) {
    return undefined;
  }
  const n = parseDigits(value);
  if (!Number.isInteger(n) || n <= 0) {
    throw new Error(`Invalid ${flag} '${value}': expected a positive integer.`);
  }
  return n;
}

/**
 * Read an OpenSSH public key from disk.
 *
 * A rented worker exposes only the node-execution bridge, so diagnosing one
 * means inferring its state from whether whole model loads pass or fail. The
 * key travels as PUBLIC_KEY and the worker entrypoint installs it before
 * starting sshd.
 */
function readSshPublicKey(path: string): string {
  const key = readFileSync(resolvePath(path), "utf8").trim();
  if (!key.startsWith("ssh-") && !key.startsWith("ecdsa-")) {
    throw new Error(
      `--ssh-key ${path} is not an OpenSSH public key. ` +
        "Point it at a .pub file, not a private key."
    );
  }
  if (key.includes("PRIVATE KEY")) {
    throw new Error(`--ssh-key ${path} is a private key. Use the .pub file.`);
  }
  return key;
}

const DEFAULT_COMFY_PORT = 8188;

/**
 * Validate `--comfy [port]` and return the port to publish.
 *
 * The idle clock moves only on worker bridge traffic, and this pod has no
 * bridge, so an idle timeout would pause it during a run. The pod has no
 * authentication and bills by the minute, so a hard TTL is required.
 */
function parseComfyFlags(opts: {
  comfy?: string | boolean;
  target?: string;
  idleTimeout?: string;
  maxLifetime?: string;
}): number | undefined {
  if (opts.comfy === undefined) {
    return undefined;
  }
  if (opts.target !== "runpod") {
    throw new Error("--comfy requires --target runpod.");
  }
  if (opts.idleTimeout !== undefined) {
    throw new Error(
      "--idle-timeout does not work with --comfy: the idle clock reads worker " +
        "bridge traffic, so it would pause the pod during a run. Use --max-lifetime."
    );
  }
  if (opts.maxLifetime === undefined) {
    throw new Error("--comfy requires --max-lifetime <minutes>.");
  }
  if (opts.comfy === true) {
    return DEFAULT_COMFY_PORT;
  }
  const port = parsePositiveInt(String(opts.comfy), "--comfy");
  if (port === undefined || port > 65_535) {
    throw new Error(`Invalid --comfy '${String(opts.comfy)}': expected a port.`);
  }
  return port;
}

/** The profile image: a template names its own, so this only labels the row. */
function imageFromFlags(opts: { image?: string; template?: string }): string {
  if (opts.template !== undefined) {
    return `runpod-template:${opts.template}`;
  }
  if (opts.image === undefined) {
    throw new Error("Provide --image <image>, or --comfy --template <id>.");
  }
  return opts.image;
}

/** Build a profile `spec` JSON blob from the inline provisioning flags. */
function specFromFlags(opts: {
  gpu?: string;
  vcpu?: string;
  disk?: string;
  sshKey?: string;
  comfy?: string | boolean;
  template?: string;
  image?: string;
  target?: string;
  idleTimeout?: string;
  maxLifetime?: string;
}) {
  const spec: Record<string, unknown> = {};
  const comfyPort = parseComfyFlags(opts);
  if (comfyPort !== undefined) {
    spec.comfyPort = comfyPort;
  }
  if (opts.template !== undefined) {
    if (comfyPort === undefined) {
      throw new Error("--template requires --comfy.");
    }
    if (opts.image !== undefined) {
      throw new Error("Use --template or --image, not both.");
    }
    if (!/^[a-z0-9]+$/i.test(opts.template)) {
      throw new Error(`Invalid --template '${opts.template}'.`);
    }
    spec.templateId = opts.template;
  }
  if (opts.gpu) {
    spec.gpu = opts.gpu;
  }
  const vcpu = parsePositiveInt(opts.vcpu, "--vcpu");
  if (vcpu != null) {
    spec.vcpu = vcpu;
  }
  const disk = parsePositiveInt(opts.disk, "--disk");
  if (disk != null) {
    spec.disk = disk;
  }
  if (opts.sshKey) {
    spec.sshPublicKey = readSshPublicKey(opts.sshKey);
  }
  return spec;
}

// ---------------------------------------------------------------------------
// Registration
// ---------------------------------------------------------------------------

export function registerWorkerCommands(program: Command): void {
  const worker = program
    .command("worker")
    .description("Provision, attach, and tear down GPU workers");

  registerProfile(worker);
  registerCreate(worker);
  registerList(worker);
  registerStatus(worker);
  registerToken(worker);
  registerStop(worker);
  registerTerminate(worker);
  registerWorkerModelsCommands(worker, getWorkerManager);
}

// ---------------------------------------------------------------------------
// worker profile
// ---------------------------------------------------------------------------

function registerProfile(worker: Command): void {
  const profile = worker
    .command("profile")
    .description("Manage reusable worker presets");

  profile
    .command("add <name>")
    .description("Create a worker profile")
    .requiredOption("--target <target>", "Provider target (runpod | vast)")
    .option("--image <image>", "Worker container image")
    .option("--template <id>", "RunPod template id, with --comfy")
    .option("--gpu <gpu>", "GPU type (provider-specific)")
    .option(
      "--ssh-key <path>",
      "OpenSSH public key file; exposes 22/tcp so the worker can be debugged"
    )
    .option("--vcpu <n>", "vCPU count")
    .option(
      "--disk <gb>",
      "Persistent volume size in GB (holds the model cache; default 100)"
    )
    .option(
      "--token-policy <policy>",
      "Token policy (generate | fixed)",
      "generate"
    )
    .option("--idle-timeout <minutes>", "Idle auto-stop timeout in minutes")
    .option("--max-lifetime <minutes>", "Hard TTL in minutes")
    .option(
      "--comfy [port]",
      "Run an unmodified ComfyUI image and publish this port (default 8188)"
    )
    .action(
      runAction(
        async (
          name: string,
          opts: {
            target: string;
            image?: string;
            template?: string;
            gpu?: string;
            vcpu?: string;
            disk?: string;
            sshKey?: string;
            tokenPolicy: string;
            idleTimeout?: string;
            maxLifetime?: string;
            comfy?: string | boolean;
          }
        ) => {
          const target = assertTarget(opts.target);
          const manager = await getWorkerManager();
          const created = await manager.createProfile({
            name,
            target,
            image: imageFromFlags(opts),
            spec: specFromFlags(opts),
            token_policy: assertTokenPolicy(opts.tokenPolicy),
            idle_timeout_minutes: parsePositiveMinutes(
              opts.idleTimeout,
              "--idle-timeout"
            ),
            max_lifetime_minutes: parsePositiveMinutes(
              opts.maxLifetime,
              "--max-lifetime"
            )
          });
          console.log(`Created worker profile '${created.name}'.`);
        }
      )
    );

  profile
    .command("list")
    .description("List worker profiles")
    .option("--json", "Output as JSON")
    .action(
      runAction(async (opts: { json?: boolean }) => {
        const manager = await getWorkerManager();
        const profiles = await manager.listProfiles();
        if (opts.json) {
          asJson(profiles);
          return;
        }
        printTable(
          profiles.map((p) => ({
            name: p.name,
            target: p.target,
            image: p.image,
            idle: p.idle_timeout_minutes ?? "",
            ttl: p.max_lifetime_minutes ?? ""
          })),
          ["name", "target", "image", "idle", "ttl"]
        );
      })
    );

  profile
    .command("rm <name>")
    .description("Delete a worker profile")
    .action(
      runAction(async (name: string) => {
        const manager = await getWorkerManager();
        await manager.deleteProfile(name);
        console.log(`Deleted worker profile '${name}'.`);
      })
    );
}

// ---------------------------------------------------------------------------
// worker create
// ---------------------------------------------------------------------------

function registerCreate(worker: Command): void {
  worker
    .command("create")
    .description("Provision a worker from a profile (or inline flags)")
    .option("--profile <name>", "Provision from an existing profile")
    .option("--target <target>", "Inline: provider target (runpod | vast)")
    .option("--image <image>", "Inline: worker container image")
    .option("--template <id>", "Inline: RunPod template id, with --comfy")
    .option(
      "--ready-timeout <minutes>",
      "With a ComfyUI server: minutes to wait for it to answer (default 10)"
    )
    .option("--gpu <gpu>", "Inline: GPU type")
    .option(
      "--ssh-key <path>",
      "Inline: OpenSSH public key file; exposes 22/tcp for debugging"
    )
    .option("--vcpu <n>", "Inline: vCPU count")
    .option(
      "--disk <gb>",
      "Inline: persistent volume size in GB (default 100)"
    )
    .option(
      "--token-policy <policy>",
      "Inline: token policy (generate | fixed)",
      "generate"
    )
    .option("--idle-timeout <minutes>", "Inline: idle auto-stop in minutes")
    .option("--max-lifetime <minutes>", "Inline: hard TTL in minutes")
    .option(
      "--comfy [port]",
      "Inline: run an unmodified ComfyUI image and publish this port (default 8188)"
    )
    .option("--attach", "Attach the new worker once it is running")
    .action(
      runAction(
        async (opts: {
          profile?: string;
          target?: string;
          image?: string;
          template?: string;
          readyTimeout?: string;
          gpu?: string;
          vcpu?: string;
          disk?: string;
          sshKey?: string;
          tokenPolicy: string;
          idleTimeout?: string;
          maxLifetime?: string;
          comfy?: string | boolean;
          attach?: boolean;
        }) => {
          const manager = await getWorkerManager();

          let profileName = opts.profile;
          let isComfyServer = opts.comfy !== undefined;
          if (profileName) {
            const profiles = await manager.listProfiles();
            const profile = profiles.find((p) => p.name === profileName);
            isComfyServer = profile?.spec?.comfyPort !== undefined;
          }
          if (isComfyServer && opts.attach) {
            throw new Error(
              "--attach does not work with a ComfyUI server: it has no worker bridge."
            );
          }
          const readyMinutes = parsePositiveInt(
            opts.readyTimeout,
            "--ready-timeout"
          );
          if (readyMinutes !== undefined && !isComfyServer) {
            throw new Error("--ready-timeout works only with a ComfyUI server.");
          }
          if (!profileName) {
            // Inline form: synthesise a one-off profile from the flags.
            if (!opts.target || (!opts.image && !opts.template)) {
              throw new Error(
                "Provide --profile <name>, or the inline form " +
                  "--target <t> --image <img> [--gpu <g>]."
              );
            }
            const target = assertTarget(opts.target);
            profileName = `inline-${target}-${Date.now()}`;
            await manager.createProfile({
              name: profileName,
              target,
              image: imageFromFlags(opts),
              spec: specFromFlags(opts),
              token_policy: assertTokenPolicy(opts.tokenPolicy),
              idle_timeout_minutes: parsePositiveMinutes(
                opts.idleTimeout,
                "--idle-timeout"
              ),
              max_lifetime_minutes: parsePositiveMinutes(
                opts.maxLifetime,
                "--max-lifetime"
              )
            });
          }

          const instance = await manager.provision(profileName);
          if (isComfyServer) {
            const endpoint = comfyEndpointFromWsUrl(instance.ws_url);
            console.log(`Provisioned pod '${instance.id}'. Waiting for ComfyUI...`);
            try {
              await waitForComfyServer(endpoint, {
                timeoutMs:
                  readyMinutes === undefined ? undefined : readyMinutes * 60_000
              });
            } catch (err) {
              // The pod bills and serves nothing, so do not leave it behind.
              await manager.terminate(instance.id);
              throw err;
            }
            console.log(`ComfyUI is ready. Endpoint: ${endpoint}`);
            console.log(
              "Anyone with this URL can use the server. Use it as the " +
                "'endpoint' of lib.comfy.RunWorkflow."
            );
            console.log(
              "--max-lifetime is enforced only while the NodeTool API server runs. " +
                `Otherwise end the pod with: nodetool worker terminate ${instance.id}`
            );
            return;
          }
          console.log(`Provisioned worker '${instance.id}'.`);
          console.log(`  wsUrl: ${instance.ws_url}`);
          console.log(`  token: ${maskToken(instance.token)}`);
          console.log(`  status: ${instance.status}`);

          if (opts.attach) {
            const conn = await manager.attach(instance.id);
            console.log(`Attached. Bridge target: ${conn.wsUrl}`);
            console.log(`export NODETOOL_WORKER_URL=${conn.wsUrl}`);
            if (conn.token) {
              // Never print the raw bearer token to stdout — it would leak into
              // shell history, CI logs, and terminal transcripts. Give a
              // pipeable retrieval path instead (token: ${maskToken(conn.token)}).
              console.log("# NODETOOL_WORKER_TOKEN was redacted; set it with:");
              console.log(
                `#   export NODETOOL_WORKER_TOKEN=$(nodetool worker token ${instance.id})`
              );
            }
          }
        }
      )
    );
}

// ---------------------------------------------------------------------------
// worker list
// ---------------------------------------------------------------------------

function registerList(worker: Command): void {
  worker
    .command("list")
    .description("List worker instances")
    .option("--json", "Output as JSON")
    .action(
      runAction(async (opts: { json?: boolean }) => {
        const manager = await getWorkerManager();
        const instances = await manager.list();
        if (opts.json) {
          asJson(instances);
          return;
        }
        printTable(
          instances.map((i) => ({
            id: i.id,
            profile: i.profile_name,
            target: i.target,
            status: i.status,
            cost: i.estimated_cost_usd ?? "",
            ws_url: i.ws_url
          })),
          ["id", "profile", "target", "status", "cost", "ws_url"]
        );
      })
    );
}

// ---------------------------------------------------------------------------
// worker status
// ---------------------------------------------------------------------------

function registerStatus(worker: Command): void {
  worker
    .command("status <id>")
    .description("Refresh a worker instance's status from its provider")
    .action(
      runAction(async (id: string) => {
        const manager = await getWorkerManager();
        const state = await manager.status(id);
        console.log(state);
      })
    );
}

// ---------------------------------------------------------------------------
// worker token
// ---------------------------------------------------------------------------

function registerToken(worker: Command): void {
  worker
    .command("token <id>")
    .description(
      "Print a worker's decrypted bearer token (pipe into NODETOOL_WORKER_TOKEN)"
    )
    .action(
      runAction(async (id: string) => {
        const manager = await getWorkerManager();
        // getInstance decrypts on demand; bulk `list` withholds the token.
        const instance = await manager.getInstance(id);
        if (!instance) {
          throw new Error(`Worker instance not found: ${id}`);
        }
        if (!instance.token) {
          throw new Error(`Worker instance '${id}' has no token (open worker).`);
        }
        // Print ONLY the token so it pipes cleanly, e.g.
        //   export NODETOOL_WORKER_TOKEN=$(nodetool worker token i1)
        console.log(instance.token);
      })
    );
}

// ---------------------------------------------------------------------------
// worker stop
// ---------------------------------------------------------------------------

function registerStop(worker: Command): void {
  worker
    .command("stop [id]")
    .description("Stop a worker by id, or every worker with --all")
    .option("--all", "Stop every non-stopped worker")
    .action(
      runAction(async (id: string | undefined, opts: { all?: boolean }) => {
        const manager = await getWorkerManager();
        if (opts.all) {
          await manager.stopAll();
          console.log("Stopped all workers.");
          return;
        }
        if (!id) {
          throw new Error("Provide a worker id, or --all to stop everything.");
        }
        await manager.stop(id);
        console.log(`Stopped worker '${id}'.`);
      })
    );
}

// ---------------------------------------------------------------------------
// worker terminate
// ---------------------------------------------------------------------------

function registerTerminate(worker: Command): void {
  worker
    .command("terminate <id>")
    .description("Destroy a worker and its volume. This stops all billing")
    .action(
      runAction(async (id: string) => {
        const manager = await getWorkerManager();
        await manager.terminate(id);
        console.log(`Terminated worker '${id}'. Its volume is deleted.`);
      })
    );
}
