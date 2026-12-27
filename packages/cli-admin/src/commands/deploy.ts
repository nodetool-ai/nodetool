/**
 * `nodetool deploy` CLI commands — registered on a Commander `Command`
 * via `registerDeployCommands(program)`. See docs/ for the full spec.
 */

import { Command } from "commander";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as fsp from "node:fs/promises";
import * as yaml from "js-yaml";

import {
  configureDocker,
  getDeploymentConfigPath,
  initDeploymentConfig,
  loadDeploymentConfig,
  saveDeploymentConfig,
  WorkflowSyncer
} from "@nodetool-ai/deploy";
import {
  asJson,
  confirm,
  getAdminClient,
  getDeploymentOrExit,
  getManager,
  getUserManager,
  loadConfigOrExit,
  makeSyncerDeps,
  parseParamPairs,
  printTable,
  promptLine,
  runEditor
} from "./deploy-helpers.js";
import type { AnyDeployment, DeploymentType } from "@nodetool-ai/deploy";
import { setupLocalDb } from "@nodetool-ai/cli-local/local-db";

const REDACTED = "[REDACTED]";
const SECRET_ENV_KEY_RE =
  /(?:^|[_-])(?:SECRET|TOKEN|PASSWORD|PASSWD|CREDENTIALS?|API[_-]?KEY|PRIVATE[_-]?KEY)(?:$|[_-])|(?:KEY|TOKEN|SECRET|PASSWORD|PASS|CREDENTIALS?|DATABASE_URL|_DSN|COOKIE|AUTHORIZATION)$/i;
const URL_CREDENTIALS_RE = /([a-z][a-z0-9+.-]*:\/\/)[^\s/@:]+:[^\s/@]+@/gi;

function redactUrlCredentials(value: string): string {
  return value.replace(URL_CREDENTIALS_RE, `$1${REDACTED}@`);
}

function redactDeploymentForShow(deployment: AnyDeployment): AnyDeployment {
  const redacted: AnyDeployment = { ...deployment };
  if (redacted.server_auth_token) {
    redacted.server_auth_token = REDACTED;
  }
  if (redacted.server_url) {
    redacted.server_url = redactUrlCredentials(redacted.server_url);
  }
  if (redacted.ssh?.password) {
    redacted.ssh = {
      ...redacted.ssh,
      password: REDACTED
    };
  }
  if (redacted.container.environment) {
    const env: Record<string, string> = {};
    for (const [key, value] of Object.entries(redacted.container.environment)) {
      if (SECRET_ENV_KEY_RE.test(key)) {
        env[key] = value.length > 0 ? REDACTED : value;
      } else {
        env[key] = redactUrlCredentials(value);
      }
    }
    redacted.container = {
      ...redacted.container,
      environment: env
    };
  }
  return redacted;
}

const SUPPORTED_TYPES: DeploymentType[] = ["docker"];

interface DeploymentWithEnvironment {
  type: string;
  container?: {
    environment?: Record<string, string>;
  };
}

function generateDeploymentMasterKey(): string {
  return crypto.randomBytes(32).toString("base64");
}

function ensureAddedDeploymentMasterKey(
  deployment: DeploymentWithEnvironment
): void {
  if (deployment.container) {
    const env = deployment.container.environment ?? {};
    if (!env["SECRETS_MASTER_KEY"]) {
      deployment.container.environment = {
        ...env,
        SECRETS_MASTER_KEY: generateDeploymentMasterKey()
      };
    }
  }
}

// ---------------------------------------------------------------------------
// Wrapper to unify error handling on every sub-command
// ---------------------------------------------------------------------------

function runAction<A extends unknown[]>(
  fn: (...args: A) => Promise<void>
): (...args: A) => Promise<void> {
  return async (...args: A): Promise<void> => {
    try {
      await fn(...args);
    } catch (err) {
      console.error(String(err));
      process.exit(1);
    }
  };
}

/**
 * Digits only. `Number.parseInt` read "1.5" as 1, "1e3" as 1 and "8000abc" as
 * 8000, so a mistyped value ran with a different one instead of failing.
 */
function parseDigits(raw: string): number {
  const trimmed = raw.trim();
  return /^\d+$/.test(trimmed) ? Number(trimmed) : Number.NaN;
}

/** Parse a positive integer string or throw a clear error. */
function parsePositiveInt(raw: string, label: string): number {
  const n = parseDigits(raw);
  if (!Number.isFinite(n) || !Number.isInteger(n) || n <= 0) {
    throw new Error(`Invalid ${label} '${raw}': expected a positive integer.`);
  }
  return n;
}

/** Parse a non-negative integer string or throw a clear error. */
function parseNonNegativeInt(raw: string, label: string): number {
  const n = parseDigits(raw);
  if (!Number.isSafeInteger(n)) {
    throw new Error(`Invalid ${label} '${raw}': expected a non-negative integer.`);
  }
  return n;
}

/** Parse a port number (1–65535) or throw. */
function parsePort(raw: string, label: string): number {
  const n = parseDigits(raw);
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < 1 || n > 65535) {
    throw new Error(
      `Invalid ${label} '${raw}': expected an integer in the range 1–65535.`
    );
  }
  return n;
}

// ---------------------------------------------------------------------------
// Public registration hooks
// ---------------------------------------------------------------------------

export function registerDeployCommands(program: Command): void {
  const deploy = program
    .command("deploy")
    .description("Manage Docker self-host server deployments");

  registerInit(deploy);
  registerList(deploy);
  registerShow(deploy);
  registerAdd(deploy);
  registerEdit(deploy);
  registerPlan(deploy);
  registerApply(deploy);
  registerStatus(deploy);
  registerLogs(deploy);
  registerDestroy(deploy);
  registerWorkflows(deploy);
  registerUsers(deploy);
}

// ---------------------------------------------------------------------------
// init / list / show / add / edit
// ---------------------------------------------------------------------------

function registerInit(deploy: Command): void {
  deploy
    .command("init")
    .description("Initialize deployment.yaml with defaults")
    .action(
      runAction(async () => {
        const configPath = getDeploymentConfigPath();
        if (fs.existsSync(configPath)) {
          const ok = await confirm(
            `${configPath} already exists. Overwrite?`
          );
          if (!ok) return;
          await fsp.unlink(configPath);
        }
        await initDeploymentConfig();
        console.log(`Created ${configPath}`);
        console.log("\nNext steps:");
        console.log("  nodetool deploy add <name> --type docker");
        console.log("  nodetool deploy plan <name>");
        console.log("  nodetool deploy apply <name>");
      })
    );
}

function registerList(deploy: Command): void {
  deploy
    .command("list")
    .description("List configured deployments with status")
    .option("--json", "Output as JSON")
    .action(
      runAction(async (opts: { json?: boolean }) => {
        const mgr = await getManager();
        const rows = await mgr.listDeployments();
        if (opts.json) {
          asJson(rows);
          return;
        }
        if (rows.length === 0) {
          console.log("(no deployments configured)");
          return;
        }
        printTable(rows, [
          "name",
          "type",
          "status",
          "last_deployed",
          "host",
          "container",
          "pod_id",
          "project",
          "region",
          "service"
        ]);
      })
    );
}

function registerShow(deploy: Command): void {
  deploy
    .command("show <name>")
    .description("Print deployment config as YAML")
    .option("--show-secrets", "Print unredacted secret values")
    .action(
      runAction(async (name: string, opts: { showSecrets?: boolean }) => {
        const config = await loadConfigOrExit();
        const dep = getDeploymentOrExit(config, name);
        const output = opts.showSecrets ? dep : redactDeploymentForShow(dep);
        process.stdout.write(
          yaml.dump({ [name]: output }, { sortKeys: false, noCompatMode: true })
        );
      })
    );
}

function registerAdd(deploy: Command): void {
  deploy
    .command("add <name>")
    .description("Add a deployment via interactive prompts")
    .requiredOption(
      "--type <type>",
      `Deployment type (${SUPPORTED_TYPES.join("|")})`
    )
    .action(
      runAction(async (name: string, opts: { type: string }) => {
        const type = opts.type as DeploymentType;
        if (!SUPPORTED_TYPES.includes(type)) {
          throw new Error(
            `Invalid --type '${opts.type}'. Must be one of: ${SUPPORTED_TYPES.join(", ")}`
          );
        }

        let config;
        try {
          config = await loadDeploymentConfig();
        } catch {
          const shouldInit = await confirm(
            "No deployment.yaml found. Create one now?"
          );
          if (!shouldInit) {
            console.error(
              "Run 'nodetool deploy init' first to create deployment.yaml."
            );
            process.exit(1);
          }
          config = await initDeploymentConfig();
        }

        if (config.deployments[name]) {
          throw new Error(`Deployment '${name}' already exists`);
        }

        let deployment;
        switch (type) {
          case "docker": {
            const host = await promptLine("Docker host (IP/hostname or localhost)", {
              default: "localhost"
            });
            const isLocal =
              host === "localhost" ||
              host === "127.0.0.1" ||
              host === "::1" ||
              host === "0.0.0.0";
            const sshUser = isLocal
              ? undefined
              : await promptLine("SSH user", { default: "root" });
            const sshKeyPath = isLocal
              ? undefined
              : await promptLine("SSH key path", { default: "~/.ssh/id_rsa" });
            const imageName = await promptLine("Docker image name", {
              default: "ghcr.io/nodetool-ai/nodetool"
            });
            const imageTag = await promptLine("Image tag", {
              default: "latest"
            });
            const containerName = await promptLine("Container name", {
              default: `nodetool-${name}`
            });
            const containerPortRaw = await promptLine("Container port", {
              default: "8000"
            });
            const containerPort = parsePort(containerPortRaw, "Container port");
            deployment = configureDocker(name, {
              host,
              sshUser,
              sshKeyPath,
              imageName,
              imageTag,
              containerName,
              containerPort
            });
            break;
          }
        }

        ensureAddedDeploymentMasterKey(deployment);
        config.deployments[name] = deployment;
        await saveDeploymentConfig(config);
        console.log(`Added '${name}' to ${getDeploymentConfigPath()}`);
      })
    );
}

function registerEdit(deploy: Command): void {
  deploy
    .command("edit")
    .description("Open deployment.yaml in $EDITOR")
    .action(
      runAction(async () => {
        const configPath = getDeploymentConfigPath();
        if (!fs.existsSync(configPath)) {
          throw new Error(
            `No deployment.yaml at ${configPath}. Run 'nodetool deploy init' first.`
          );
        }
        const status = runEditor(configPath);
        if (status !== 0) process.exit(status);
      })
    );
}

// ---------------------------------------------------------------------------
// lifecycle: plan / apply / status / logs / destroy
// ---------------------------------------------------------------------------

function registerPlan(deploy: Command): void {
  deploy
    .command("plan <name>")
    .description("Show what 'apply' would do")
    .action(
      runAction(async (name: string) => {
        const mgr = await getManager();
        const plan = await mgr.plan(name);
        asJson(plan);
      })
    );
}

function registerApply(deploy: Command): void {
  deploy
    .command("apply <name>")
    .description("Deploy to its target platform")
    .option("--dry-run", "Show what would be done without executing")
    .action(
      runAction(async (name: string, opts: { dryRun?: boolean }) => {
        const mgr = await getManager();
        const result = await mgr.apply(name, { dryRun: Boolean(opts.dryRun) });
        asJson(result);
        if (result["status"] === "error") process.exit(1);
      })
    );
}

function registerStatus(deploy: Command): void {
  deploy
    .command("status <name>")
    .description("Show the current status of a deployment")
    .action(
      runAction(async (name: string) => {
        const mgr = await getManager();
        const status = await mgr.status(name);
        asJson(status);
      })
    );
}

function registerLogs(deploy: Command): void {
  deploy
    .command("logs <name>")
    .description(
      "Fetch deployment logs (streaming for --follow depends on platform support)"
    )
    .option("--service <service>", "Service/container name")
    .option("-f, --follow", "Follow logs")
    .option("--tail <n>", "Number of lines to tail", "100")
    .action(
      runAction(
        async (
          name: string,
          opts: { service?: string; follow?: boolean; tail: string }
        ) => {
          const tail = parsePositiveInt(opts.tail, "--tail");
          const mgr = await getManager();
          const text = await mgr.logs(name, {
            service: opts.service,
            follow: Boolean(opts.follow),
            tail
          });
          process.stdout.write(text);
          if (!text.endsWith("\n")) process.stdout.write("\n");
        }
      )
    );
}

function registerDestroy(deploy: Command): void {
  deploy
    .command("destroy <name>")
    .description("Tear down a deployment")
    .option("--force", "Skip confirmation")
    .action(
      runAction(async (name: string, opts: { force?: boolean }) => {
        const ok = await confirm(
          `Destroy '${name}'? This action is irreversible.`,
          { force: Boolean(opts.force) }
        );
        if (!ok) return;
        const mgr = await getManager();
        const result = await mgr.destroy(name, {
          force: Boolean(opts.force)
        });
        asJson(result);
      })
    );
}

// ---------------------------------------------------------------------------
// workflows subgroup
// ---------------------------------------------------------------------------

function registerWorkflows(deploy: Command): void {
  const wf = deploy
    .command("workflows")
    .description("Manage workflows on a remote deployment");

  wf.command("sync <deployment> <workflow_id>")
    .description("Sync a local workflow (and its assets/models) to the deployment")
    .option("--token <token>", "Admin bearer token")
    .action(
      runAction(
        async (
          deploymentName: string,
          workflowId: string,
          opts: { token?: string }
        ) => {
          const config = await loadConfigOrExit();
          const dep = getDeploymentOrExit(config, deploymentName);
          const client = await getAdminClient(dep, deploymentName, opts);
          await setupLocalDb({ unlockSecrets: false });
          const syncer = new WorkflowSyncer(client, makeSyncerDeps());
          const ok = await syncer.syncWorkflow(workflowId);
          if (!ok) process.exit(1);
          console.log(`Synced '${workflowId}' to '${deploymentName}'`);
        }
      )
    );

  wf.command("list <deployment>")
    .description("List workflows on a deployment")
    .option("--token <token>", "Admin bearer token")
    .option("--json", "Output as JSON")
    .action(
      runAction(
        async (
          deploymentName: string,
          opts: { token?: string; json?: boolean }
        ) => {
          const config = await loadConfigOrExit();
          const dep = getDeploymentOrExit(config, deploymentName);
          const client = await getAdminClient(dep, deploymentName, opts);
          const result = await client.listWorkflows();
          const rows = (result["workflows"] ?? []) as Record<string, unknown>[];
          if (opts.json) {
            asJson(rows);
            return;
          }
          printTable(
            rows.map((r) => ({
              id: r["id"],
              name: r["name"],
              updated_at: r["updated_at"]
            }))
          );
        }
      )
    );

  wf.command("delete <deployment> <workflow_id>")
    .description("Delete a workflow on the deployment")
    .option("--force", "Skip confirmation")
    .option("--token <token>", "Admin bearer token")
    .action(
      runAction(
        async (
          deploymentName: string,
          workflowId: string,
          opts: { force?: boolean; token?: string }
        ) => {
          const ok = await confirm(
            `Delete workflow '${workflowId}' on '${deploymentName}'?`,
            { force: Boolean(opts.force) }
          );
          if (!ok) return;
          const config = await loadConfigOrExit();
          const dep = getDeploymentOrExit(config, deploymentName);
          const client = await getAdminClient(dep, deploymentName, opts);
          await client.deleteWorkflow(workflowId);
          console.log(`deleted '${workflowId}'`);
        }
      )
    );

  wf.command("run <deployment> <workflow_id>")
    .description("Run a workflow on the deployment")
    .option("-p, --param <k=v>", "Parameter k=v (repeatable)", (val, acc: string[] = []) => {
      acc.push(val);
      return acc;
    }, [])
    .option("--token <token>", "Admin bearer token")
    .action(
      runAction(
        async (
          deploymentName: string,
          workflowId: string,
          opts: { param: string[]; token?: string }
        ) => {
          const params = parseParamPairs(opts.param ?? []);
          const config = await loadConfigOrExit();
          const dep = getDeploymentOrExit(config, deploymentName);
          const client = await getAdminClient(dep, deploymentName, opts);
          const result = await client.runWorkflow(workflowId, params);
          asJson(result);
        }
      )
    );
}

// ---------------------------------------------------------------------------
// users-* commands
// ---------------------------------------------------------------------------

function parseAccountStatus(
  value: string | undefined
): "active" | "disabled" | undefined {
  if (value === undefined) return undefined;
  if (value === "active" || value === "disabled") return value;
  throw new Error(`Invalid --status '${value}'. Must be 'active' or 'disabled'.`);
}

function parseAccountRole(
  value: string | undefined
): "admin" | "member" | undefined {
  if (value === undefined) return undefined;
  if (value === "admin" || value === "member") return value;
  throw new Error(`Invalid --role '${value}'. Must be 'admin' or 'member'.`);
}

function registerUsers(deploy: Command): void {
  deploy
    .command("users-add <deployment> <username>")
    .description("Add an API user to the deployment")
    .option("--role <role>", "User role (admin|user)", "user")
    .option("--token <token>", "Admin bearer token")
    .action(
      runAction(
        async (
          deploymentName: string,
          username: string,
          opts: { role: string; token?: string }
        ) => {
          if (opts.role !== "admin" && opts.role !== "user") {
            throw new Error(
              `Invalid --role '${opts.role}'. Must be 'admin' or 'user'.`
            );
          }
          const config = await loadConfigOrExit();
          const dep = getDeploymentOrExit(config, deploymentName);
          const mgr = await getUserManager(dep, deploymentName, opts);
          const result = await mgr.addUser(username, opts.role);
          console.log(
            `Created user '${result.username}' (role: ${result.role}, id: ${result.user_id})`
          );
          if (result.token) {
            console.log("");
            console.log(`  Token: ${result.token}`);
            console.log("");
            console.log(
              "  WARNING: save this token now — it will not be shown again."
            );
          }
        }
      )
    );

  deploy
    .command("users-list <deployment>")
    .description("List API users on the deployment")
    .option("--token <token>", "Admin bearer token")
    .option("--json", "Output as JSON")
    .action(
      runAction(
        async (
          deploymentName: string,
          opts: { token?: string; json?: boolean }
        ) => {
          const config = await loadConfigOrExit();
          const dep = getDeploymentOrExit(config, deploymentName);
          const mgr = await getUserManager(dep, deploymentName, opts);
          const users = await mgr.listUsers();
          if (opts.json) {
            asJson(users);
            return;
          }
          printTable(
            users.map((u) => ({
              username: u.username,
              user_id: u.user_id,
              role: u.role,
              token_hash_preview: u.token_hash
                ? `${u.token_hash.slice(0, 16)}...`
                : "",
              created_at: (u.created_at ?? "").slice(0, 19)
            })),
            ["username", "user_id", "role", "token_hash_preview", "created_at"]
          );
        }
      )
    );

  deploy
    .command("users-remove <deployment> <username>")
    .description("Remove an API user")
    .option("--force", "Skip confirmation")
    .option("--token <token>", "Admin bearer token")
    .action(
      runAction(
        async (
          deploymentName: string,
          username: string,
          opts: { force?: boolean; token?: string }
        ) => {
          const ok = await confirm(
            `Remove user '${username}' from '${deploymentName}'?`,
            { force: Boolean(opts.force) }
          );
          if (!ok) return;
          const config = await loadConfigOrExit();
          const dep = getDeploymentOrExit(config, deploymentName);
          const mgr = await getUserManager(dep, deploymentName, opts);
          await mgr.removeUser(username);
          console.log(`removed '${username}'`);
        }
      )
    );

  deploy
    .command("accounts-list <deployment>")
    .description("List SSO user accounts on the deployment")
    .option("--query <text>", "Match email, name or user id")
    .option("--status <status>", "active|disabled")
    .option("--role <role>", "admin|member")
    .option("--limit <n>", "Page size, at most 200", "50")
    .option("--offset <n>", "Skip this many accounts", "0")
    .option("--token <token>", "Admin bearer token")
    .option("--json", "Output as JSON")
    .action(
      runAction(
        async (
          deploymentName: string,
          opts: {
            query?: string;
            status?: string;
            role?: string;
            limit: string;
            offset: string;
            token?: string;
            json?: boolean;
          }
        ) => {
          const status = parseAccountStatus(opts.status);
          const role = parseAccountRole(opts.role);
          const config = await loadConfigOrExit();
          const dep = getDeploymentOrExit(config, deploymentName);
          const mgr = await getUserManager(dep, deploymentName, opts);
          const page = await mgr.listAccounts({
            query: opts.query,
            status,
            role,
            limit: parsePositiveInt(opts.limit, "--limit"),
            offset: parseNonNegativeInt(opts.offset, "--offset")
          });
          if (opts.json) {
            asJson(page);
            return;
          }
          printTable(
            page.users.map((u) => ({
              user_id: u.user_id,
              email: u.email ?? "",
              name: u.display_name ?? "",
              admin: u.is_admin ? "yes" : "",
              status: u.status,
              last_seen: (u.last_seen_at ?? "").slice(0, 19)
            })),
            ["user_id", "email", "name", "admin", "status", "last_seen"]
          );
          console.log(`${page.users.length} of ${page.total} accounts`);
        }
      )
    );

  deploy
    .command("accounts-set <deployment> <user_id>")
    .description("Disable, enable, promote or demote an SSO user account")
    .option("--status <status>", "active|disabled")
    .option("--role <role>", "admin|member")
    .option("--token <token>", "Admin bearer token")
    .action(
      runAction(
        async (
          deploymentName: string,
          userId: string,
          opts: { status?: string; role?: string; token?: string }
        ) => {
          const status = parseAccountStatus(opts.status);
          const role = parseAccountRole(opts.role);
          if (!status && !role) {
            throw new Error("Pass --status, --role, or both.");
          }
          const config = await loadConfigOrExit();
          const dep = getDeploymentOrExit(config, deploymentName);
          const mgr = await getUserManager(dep, deploymentName, opts);
          const account = await mgr.updateAccount(userId, { status, role });
          console.log(
            `Updated ${account.user_id}: role ${account.role}, status ${account.status}`
          );
        }
      )
    );

  deploy
    .command("users-reset-token <deployment> <username>")
    .description("Rotate a user's API token")
    .option("--token <token>", "Admin bearer token")
    .action(
      runAction(
        async (
          deploymentName: string,
          username: string,
          opts: { token?: string }
        ) => {
          const config = await loadConfigOrExit();
          const dep = getDeploymentOrExit(config, deploymentName);
          const mgr = await getUserManager(dep, deploymentName, opts);
          const result = await mgr.resetToken(username);
          console.log(`Rotated token for '${result.username}'`);
          if (result.token) {
            console.log("");
            console.log(`  New token: ${result.token}`);
            console.log("");
            console.log(
              "  The previous token is now invalid. Save this token — it will not be shown again."
            );
          }
        }
      )
    );
}

