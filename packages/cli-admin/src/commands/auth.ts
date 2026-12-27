/**
 * `nodetool auth claude` — sign in with a Claude subscription for the Claude
 * Agent provider.
 *
 * Runs the same OAuth flow the `claude` CLI does and writes the tokens to the
 * Claude Agent SDK's credential file (`~/.claude/.credentials.json`), so a
 * NodeTool login and a `claude login` are interchangeable. No database, no
 * server — the SDK reads that file directly.
 */

import type { Command } from "commander";
import {
  ClaudeCodeLogin,
  DefaultBrowserLauncher
} from "@nodetool-ai/runtime/oauth";
import {
  DREAMINA_CLI_PATH_SETTING,
  DreaminaCli,
  findDreaminaCliPath,
  installDreaminaCli
} from "@nodetool-ai/runtime";

import {
  askLine,
  asJson,
  printKv,
  PromptInputEndedError
} from "@nodetool-ai/cli-common/commands/output";

function fail(e: unknown): never {
  console.error(String(e instanceof Error ? e.message : e));
  process.exit(1);
}

function describeExpiry(expiresAt: number | null): string {
  if (expiresAt == null) return "never";
  return new Date(expiresAt).toISOString();
}

export function registerAuthCommands(program: Command): void {
  const auth = program
    .command("auth")
    .description(
      "Sign in to providers that use an account instead of an API key"
    );

  const claude = auth
    .command("claude")
    .description("Claude subscription login for the Claude Agent provider");

  claude
    .command("login")
    .description("Sign in with a Claude subscription and store the credentials")
    .option("--console", "Sign in with a Console (API-billed) account")
    .option(
      "--manual",
      "Skip the loopback listener and paste the code shown in the browser"
    )
    .option("--no-browser", "Print the URL instead of opening a browser")
    .option("--json", "Output as JSON")
    .action(
      async (opts: {
        console?: boolean;
        manual?: boolean;
        browser?: boolean;
        json?: boolean;
      }) => {
        const login = new ClaudeCodeLogin();
        try {
          const pending = await login.begin({
            loginMethod: opts.console ? "console" : "claude-ai",
            manualOnly: opts.manual
          });
          const url = pending.authUrl ?? pending.manualAuthUrl;

          if (opts.browser !== false) {
            await new DefaultBrowserLauncher().open(url).catch(() => {
              // No browser on this host — the printed URL is the fallback.
            });
          }
          process.stderr.write(`\nOpen this URL to sign in:\n\n  ${url}\n\n`);

          let credentials;
          if (pending.authUrl) {
            process.stderr.write(
              "Waiting for the browser to redirect back (Ctrl-C to cancel)...\n"
            );
            credentials = await pending.waitForRedirect();
          } else {
            // Prompt on stderr so `--json` stays pipeable.
            const code = await askLine(
              "Paste the code shown in the browser > "
            ).catch((error: unknown) => {
              throw error instanceof PromptInputEndedError
                ? new Error(
                    "stdin ended before a code was pasted. Run the login in a terminal, or pipe the code in."
                  )
                : error;
            });
            credentials = await pending.completeWithPastedCode(code);
          }

          const summary = {
            connected: true,
            subscription_type: credentials.subscriptionType,
            scopes: credentials.scopes.join(" "),
            expires_at: describeExpiry(credentials.expiresAt),
            credentials_path: login.credentialsPath
          };
          if (opts.json) {
            asJson(summary);
            return;
          }
          console.log("\nSigned in to Claude.");
          printKv(summary);
        } catch (e) {
          fail(e);
        }
      }
    );

  claude
    .command("status")
    .description("Show whether Claude subscription credentials are stored")
    .option("--json", "Output as JSON")
    .action(async (opts: { json?: boolean }) => {
      try {
        const status = await new ClaudeCodeLogin().status();
        const summary = {
          connected: status.connected,
          expired: status.expired,
          subscription_type: status.subscriptionType,
          rate_limit_tier: status.rateLimitTier,
          scopes: status.scopes.join(" "),
          expires_at: describeExpiry(status.expiresAt),
          credentials_path: status.credentialsPath
        };
        if (opts.json) {
          asJson(summary);
          return;
        }
        if (!status.connected) {
          console.log(
            `Not signed in. Run 'nodetool auth claude login'. (${status.credentialsPath})`
          );
          return;
        }
        printKv(summary);
      } catch (e) {
        fail(e);
      }
    });

  claude
    .command("refresh")
    .description("Refresh the stored access token")
    .option("--force", "Refresh even when the current token is still valid")
    .option("--json", "Output as JSON")
    .action(async (opts: { force?: boolean; json?: boolean }) => {
      try {
        const credentials = await new ClaudeCodeLogin().refresh({
          force: opts.force
        });
        const summary = { expires_at: describeExpiry(credentials.expiresAt) };
        if (opts.json) {
          asJson(summary);
          return;
        }
        printKv(summary);
      } catch (e) {
        fail(e);
      }
    });

  claude
    .command("logout")
    .description("Remove the stored Claude subscription credentials")
    .action(async () => {
      try {
        const removed = await new ClaudeCodeLogin().logout();
        console.log(
          removed ? "Signed out of Claude." : "No stored Claude credentials."
        );
      } catch (e) {
        fail(e);
      }
    });

  const dreamina = auth
    .command("dreamina")
    .description("Install and sign in to the official Dreamina CLI");

  dreamina
    .command("install")
    .description("Download and verify the official dreamina-canvas CLI")
    .option("--force", "Re-download even when already installed")
    .option("--json", "Output as JSON")
    .action(async (opts: { force?: boolean; json?: boolean }) => {
      try {
        const result = await installDreaminaCli({ force: opts.force });
        const summary = {
          installed: true,
          binary_path: result.binaryPath,
          version: result.version ?? "unknown"
        };
        if (opts.json) {
          asJson(summary);
          return;
        }
        console.log("Installed Dreamina CLI.");
        printKv(summary);
      } catch (e) {
        fail(e);
      }
    });

  dreamina
    .command("login")
    .description("Sign in to your Dreamina account through the CLI")
    .option("--force", "Clear any existing login and sign in again")
    .option("--no-browser", "Print the URL instead of opening a browser")
    .option("--install", "Install the Dreamina CLI first if it is missing")
    .option("--json", "Output as JSON")
    .action(
      async (opts: {
        force?: boolean;
        browser?: boolean;
        install?: boolean;
        json?: boolean;
      }) => {
        try {
          const configured = process.env[DREAMINA_CLI_PATH_SETTING]?.trim() || undefined;
          let binaryPath = await findDreaminaCliPath(configured);
          if (!binaryPath) {
            if (!opts.install) {
              throw new Error(
                "Dreamina CLI is not installed. Run 'nodetool auth dreamina install' (or pass --install)."
              );
            }
            const installed = await installDreaminaCli();
            binaryPath = installed.binaryPath;
          }
          const cli = new DreaminaCli({ cliPath: binaryPath });
          const started = await cli.startLogin({ force: opts.force });
          if (started.status === "pending") {
            const url =
              started.challenge.verificationUriComplete ??
              started.challenge.verificationUri;
            if (opts.browser !== false) {
              await new DefaultBrowserLauncher().open(url).catch(() => {
                // No browser on this host — the printed URL is the fallback.
              });
            }
            process.stderr.write(
              `\nOpen this URL to approve Dreamina sign-in:\n\n  ${url}\n\nVerification code: ${started.challenge.userCode}\n\nWaiting for approval (Ctrl-C to cancel)...\n`
            );
            await cli.waitLogin(started.challenge.deviceCode);
          }
          const account = await cli.authAccount().catch(() => null);
          const summary = {
            connected: true,
            binary_path: binaryPath,
            account: account?.displayName ?? "unknown",
            available_credits: account?.availableCredits ?? "unknown"
          };
          if (opts.json) {
            asJson(summary);
            return;
          }
          console.log("\nSigned in to Dreamina.");
          printKv(summary);
        } catch (e) {
          fail(e);
        }
      }
    );

  dreamina
    .command("status")
    .description("Show Dreamina CLI install and sign-in status")
    .option("--json", "Output as JSON")
    .action(async (opts: { json?: boolean }) => {
      try {
        const configured = process.env[DREAMINA_CLI_PATH_SETTING]?.trim() || undefined;
        const binaryPath = await findDreaminaCliPath(configured);
        if (!binaryPath) {
          const summary = { installed: false, connected: false };
          if (opts.json) {
            asJson(summary);
            return;
          }
          console.log(
            "Dreamina CLI is not installed. Run 'nodetool auth dreamina install'."
          );
          return;
        }
        const cli = new DreaminaCli({ cliPath: binaryPath });
        const status = await cli.authStatus();
        const account = status.loggedIn
          ? await cli.authAccount().catch(() => null)
          : null;
        const summary = {
          installed: true,
          connected: status.loggedIn,
          binary_path: binaryPath,
          version: status.version ?? "unknown",
          account: account?.displayName ?? "none",
          available_credits: account?.availableCredits ?? "unknown"
        };
        if (opts.json) {
          asJson(summary);
          return;
        }
        if (!status.loggedIn) {
          console.log(
            `Dreamina CLI installed at ${binaryPath}, not signed in. Run 'nodetool auth dreamina login'.`
          );
          return;
        }
        printKv(summary);
      } catch (e) {
        fail(e);
      }
    });

  dreamina
    .command("logout")
    .description("Clear local Dreamina CLI sign-in credentials")
    .action(async () => {
      try {
        const configured = process.env[DREAMINA_CLI_PATH_SETTING]?.trim() || undefined;
        const binaryPath = await findDreaminaCliPath(configured);
        if (!binaryPath) {
          console.log("Dreamina CLI is not installed.");
          return;
        }
        await new DreaminaCli({ cliPath: binaryPath }).logout();
        console.log("Signed out of Dreamina.");
      } catch (e) {
        fail(e);
      }
    });
}
