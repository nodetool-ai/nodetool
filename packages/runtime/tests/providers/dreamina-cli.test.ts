import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DreaminaCli,
  DreaminaCliError,
  DreaminaSetupError,
  clearDreaminaCanvasCache,
  dreaminaCliEnv,
  escapeDreaminaPrompt,
  findDreaminaCliPath,
  setDreaminaCliRunner
} from "../../src/providers/dreamina-cli.js";

let directory: string;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "nodetool-dreamina-cli-test-"));
});

afterEach(async () => {
  setDreaminaCliRunner(null);
  vi.unstubAllEnvs();
  await rm(directory, { recursive: true, force: true });
});

/** A real program in place of `dreamina-canvas`. */
async function program(script: string): Promise<DreaminaCli> {
  const cliPath = join(directory, "dreamina-canvas");
  await writeFile(cliPath, `#!/bin/sh\n${script}\n`);
  await chmod(cliPath, 0o755);
  return new DreaminaCli({ cliPath });
}

it("keeps NodeTool's API keys away from the program", () => {
  const env = dreaminaCliEnv({ PATH: "/bin", HOME: "/home/me", HTTPS_PROXY: "http://proxy", DREAMINA_CANVAS_STATE_DIR: "/state", OPENAI_API_KEY: "secret", SECRETS_MASTER_KEY: "secret" });
  expect(Object.keys(env).sort()).toEqual(["DREAMINA_CANVAS_STATE_DIR", "HOME", "HTTPS_PROXY", "PATH"]);
});

it("escapes only the CLI's own opening braces", () => {
  expect(escapeDreaminaPrompt("{{res:x}} and {one}")).toBe("\\{{res:x}} and {one}");
});

it("explains a path that is not a program", async () => {
  await expect(new DreaminaCli({ cliPath: join(directory, "missing") }).check()).rejects.toThrow("DREAMINA_CLI_PATH points to");
});

it("tells how to install a missing program", async () => {
  vi.stubEnv("PATH", directory);
  vi.stubEnv("HOME", directory);
  vi.stubEnv("USERPROFILE", directory);
  vi.stubEnv("XDG_DATA_HOME", directory);
  vi.stubEnv("APPDATA", directory);
  await expect(new DreaminaCli().check()).rejects.toThrow(/dreamina-canvas\) is not installed.*canvas-cli\/install/);
  expect(await findDreaminaCliPath()).toBeNull();
});

describe("auth methods", () => {
  it("starts device authorization, waits for approval, reads account, and logs out", async () => {
    const seen: string[][] = [];
    setDreaminaCliRunner(async (args) => {
      seen.push(args);
      const cmd = args.slice(0, 2).join(" ");
      if (cmd === "auth login") {
        return {
          exitCode: 0,
          stderr: "",
          stdout: JSON.stringify({
            ok: true,
            data: {
              status: "pending",
              challenge: {
                deviceCode: "dev-123",
                userCode: "ABCD-1234",
                verificationUri: "https://dreamina.capcut.com/device",
                verificationUriComplete: "https://dreamina.capcut.com/device?user_code=ABCD-1234",
                pollSeconds: 5,
                expiresAt: "2026-12-24T15:00:00Z"
              }
            }
          })
        };
      }
      if (cmd === "auth wait") {
        return {
          exitCode: 0,
          stderr: "",
          stdout: JSON.stringify({
            ok: true,
            data: { status: "authenticated", state: { loggedIn: true, expiresAt: "2027-01-01T00:00:00Z" }, version: "1.6.0" }
          })
        };
      }
      if (cmd === "auth account") {
        return {
          exitCode: 0,
          stderr: "",
          stdout: JSON.stringify({ ok: true, data: { displayName: "Matti", availableCredits: "25000", isVip: true } })
        };
      }
      if (cmd === "auth logout") {
        return { exitCode: 0, stderr: "", stdout: JSON.stringify({ ok: true, data: {} }) };
      }
      throw new Error(`unexpected ${cmd}`);
    });

    const cli = new DreaminaCli();
    const started = await cli.startLogin();
    expect(started).toEqual({
      status: "pending",
      challenge: {
        deviceCode: "dev-123",
        userCode: "ABCD-1234",
        verificationUri: "https://dreamina.capcut.com/device",
        verificationUriComplete: "https://dreamina.capcut.com/device?user_code=ABCD-1234",
        pollSeconds: 5,
        expiresAt: "2026-12-24T15:00:00Z"
      }
    });
    expect(seen[0]).toContain("--no-browser");

    const waited = await cli.waitLogin("dev-123", { timeoutMs: 120_000 });
    expect(waited).toMatchObject({ loggedIn: true, version: "1.6.0" });
    expect(seen[1]).toEqual(expect.arrayContaining(["auth", "wait", "--device-code", "dev-123", "--timeout", "120s"]));

    expect(await cli.authAccount()).toEqual({ displayName: "Matti", availableCredits: "25000", isVip: true, vipLevel: undefined });
    await cli.logout();
    expect(seen[3].slice(0, 2)).toEqual(["auth", "logout"]);
  });

  it("rejects non-HTTPS verification URLs returned by auth login", async () => {
    setDreaminaCliRunner(async () => ({
      exitCode: 0,
      stderr: "",
      stdout: JSON.stringify({
        ok: true,
        data: {
          status: "pending",
          challenge: { deviceCode: "d", userCode: "U", verificationUri: "http://insecure.example/auth" }
        }
      })
    }));
    await expect(new DreaminaCli().startLogin()).rejects.toThrow("non-HTTPS verification URL");
  });

  it("parses string and numeric userId from authAccount", async () => {
    setDreaminaCliRunner(async () => ({
      exitCode: 0,
      stderr: "",
      stdout: JSON.stringify({
        ok: true,
        data: { userId: 987654, displayName: "Matti", availableCredits: "100", isVip: false }
      })
    }));
    expect(await new DreaminaCli().authAccount()).toEqual({
      userId: "987654",
      displayName: "Matti",
      availableCredits: "100",
      isVip: false,
      vipLevel: undefined
    });

    setDreaminaCliRunner(async () => ({
      exitCode: 0,
      stderr: "",
      stdout: JSON.stringify({
        ok: true,
        data: { userId: "usr-42", displayName: "Kai" }
      })
    }));
    expect(await new DreaminaCli().authAccount()).toMatchObject({ userId: "usr-42", displayName: "Kai" });
  });

  it("redacts deviceCode and strips raw stderr/diagnostics from auth wait errors", async () => {
    const secretCode = "SECRET_DEV_CODE_98765";
    setDreaminaCliRunner(async () => ({
      exitCode: 1,
      stdout: "",
      stderr: JSON.stringify({
        ok: false,
        data: { deviceCode: secretCode, accessToken: "tok_secret_123" },
        error: {
          code: 40001,
          message: `Authorization failed for ${secretCode}`,
          diagnostics: [{ detail: `command failed: auth wait --device-code ${secretCode} Bearer eyJsecret` }]
        }
      })
    }));

    const error = (await new DreaminaCli().waitLogin(secretCode).catch((reason: unknown) => reason)) as DreaminaCliError;
    expect(error).toBeInstanceOf(DreaminaCliError);
    expect(error.message).toContain("[REDACTED]");
    expect(error.message).not.toContain(secretCode);
    expect(error.message).not.toContain("eyJsecret");
    expect(error.envelope?.error?.diagnostics).toBeUndefined();
    expect(error.envelope?.data).toBeUndefined();
    expect(JSON.stringify(error.envelope)).not.toContain(secretCode);
    expect(JSON.stringify(error.envelope)).not.toContain("tok_secret_123");
  });

  it("does not leak raw non-JSON stderr containing deviceCode or tokens on auth failures", async () => {
    const secretCode = "SECRET_RAW_CODE_444";
    setDreaminaCliRunner(async () => ({
      exitCode: 1,
      stdout: "",
      stderr: `fatal: invalid --device-code ${secretCode} access_token=tok_raw_999`
    }));

    const waitError = (await new DreaminaCli().waitLogin(secretCode).catch((reason: unknown) => reason)) as DreaminaCliError;
    expect(waitError).toBeInstanceOf(DreaminaCliError);
    expect(waitError.message).not.toContain(secretCode);
    expect(waitError.message).not.toContain("tok_raw_999");

    const loginError = (await new DreaminaCli().startLogin().catch((reason: unknown) => reason)) as DreaminaCliError;
    expect(loginError).toBeInstanceOf(DreaminaCliError);
    expect(loginError.message).not.toContain("tok_raw_999");

    const logoutError = (await new DreaminaCli().logout().catch((reason: unknown) => reason)) as DreaminaCliError;
    expect(logoutError).toBeInstanceOf(DreaminaCliError);
    expect(logoutError.message).not.toContain("tok_raw_999");
  });

  it("redacts deviceCode when runner throws a raw Error during waitLogin", async () => {
    const secretCode = "SECRET_THROWN_CODE_555";
    setDreaminaCliRunner(async () => {
      throw new Error(`spawn failed for --device-code ${secretCode}`);
    });

    const error = (await new DreaminaCli().waitLogin(secretCode).catch((reason: unknown) => reason)) as Error;
    expect(error).toBeInstanceOf(Error);
    expect(error.message).toContain("[REDACTED]");
    expect(error.message).not.toContain(secretCode);
  });
});

describe("shared-server guard", () => {
  it("refuses to run any CLI command when OIDC shared-server auth is configured", async () => {
    vi.stubEnv("OIDC_ISSUER", "https://idp.example.com");
    vi.stubEnv("OIDC_CLIENT_ID", "client-123");
    const runner = vi.fn();
    setDreaminaCliRunner(runner);

    const cli = new DreaminaCli();
    await expect(cli.check()).rejects.toThrow(DreaminaSetupError);
    await expect(cli.check()).rejects.toThrow(
      "Dreamina CLI is available only on a local NodeTool install, not on a shared server."
    );
    await expect(cli.startLogin()).rejects.toThrow(DreaminaSetupError);
    await expect(cli.waitLogin("dev-1")).rejects.toThrow(DreaminaSetupError);
    await expect(cli.logout()).rejects.toThrow(DreaminaSetupError);
    expect(runner).not.toHaveBeenCalled();
  });
});

describe("canvas and account scope caching", () => {
  it("scopes canvas cache by cliPath, scope, and name, evicts failed lookups, and clears on request", async () => {
    let lookupCount = 0;
    let failNext = false;
    setDreaminaCliRunner(async (args) => {
      if (args.slice(0, 2).join(" ") === "canvas ls") {
        lookupCount += 1;
        if (failNext) {
          failNext = false;
          return { exitCode: 1, stdout: "", stderr: JSON.stringify({ ok: false, error: { message: "transient" } }) };
        }
        return {
          exitCode: 0,
          stderr: "",
          stdout: JSON.stringify({
            ok: true,
            data: { items: [{ projectId: `proj-${lookupCount}`, name: "NodeTool" }, { projectId: `other-${lookupCount}`, name: "Other" }], hasMore: false }
          })
        };
      }
      throw new Error(`unexpected ${args.join(" ")}`);
    });

    const cliA = new DreaminaCli({ cliPath: "/bin/dreamina-a" });
    const cliB = new DreaminaCli({ cliPath: "/bin/dreamina-b" });

    const a1 = await cliA.canvas("NodeTool", "scope-1");
    const a1Repeat = await cliA.canvas("NodeTool", "scope-1");
    const a2 = await cliA.canvas("NodeTool", "scope-2");
    const aOther = await cliA.canvas("Other", "scope-1");
    const b1 = await cliB.canvas("NodeTool", "scope-1");

    expect(a1Repeat).toBe(a1);
    expect(a2).not.toBe(a1);
    expect(aOther).toMatch(/^other-/);
    expect(b1).not.toBe(a1);
    expect(lookupCount).toBe(4);

    // Failed lookup evicts only that key while leaving other cached keys intact.
    failNext = true;
    await expect(cliA.canvas("NodeTool", "scope-fail")).rejects.toThrow("transient");
    expect(await cliA.canvas("NodeTool", "scope-1")).toBe(a1);
    const recovered = await cliA.canvas("NodeTool", "scope-fail");
    expect(recovered).toBe(`proj-${lookupCount}`);

    // Explicit clear forces a fresh lookup.
    clearDreaminaCanvasCache();
    const a1Fresh = await cliA.canvas("NodeTool", "scope-1");
    expect(a1Fresh).not.toBe(a1);
  });

  it("computes and caches accountScope per status key, falls back when authAccount fails, and clears on auth changes", async () => {
    let statusResponse: Record<string, unknown> = {
      loggedIn: true,
      profile: "work",
      region: "us",
      expiresAt: "2027-01-01T00:00:00Z"
    };
    let accountResponse: Record<string, unknown> | Error = { userId: 101 };
    let accountCalls = 0;

    setDreaminaCliRunner(async (args) => {
      const cmd = args.slice(0, 2).join(" ");
      if (cmd === "auth status") {
        return { exitCode: 0, stderr: "", stdout: JSON.stringify({ ok: true, data: statusResponse }) };
      }
      if (cmd === "auth account") {
        accountCalls += 1;
        if (accountResponse instanceof Error) {
          throw accountResponse;
        }
        return { exitCode: 0, stderr: "", stdout: JSON.stringify({ ok: true, data: accountResponse }) };
      }
      if (cmd === "auth login") {
        return { exitCode: 0, stderr: "", stdout: JSON.stringify({ ok: true, data: { status: "authenticated" } }) };
      }
      if (cmd === "auth wait") {
        return { exitCode: 0, stderr: "", stdout: JSON.stringify({ ok: true, data: { status: "authenticated" } }) };
      }
      if (cmd === "auth logout") {
        return { exitCode: 0, stderr: "", stdout: JSON.stringify({ ok: true, data: {} }) };
      }
      throw new Error(`unexpected ${cmd}`);
    });

    const cli = new DreaminaCli({ cliPath: "/bin/dreamina" });

    // Throws DreaminaSetupError when signed out without calling authAccount.
    statusResponse = { loggedIn: false };
    await expect(cli.accountScope()).rejects.toThrow(DreaminaSetupError);
    expect(accountCalls).toBe(0);

    // Caches userId per status key.
    statusResponse = { loggedIn: true, profile: "work", region: "us", expiresAt: "2027-01-01T00:00:00Z" };
    const scope1 = await cli.accountScope();
    const scope1Again = await cli.accountScope();
    expect(scope1).toBe("/bin/dreamina\u0000work\u0000101");
    expect(scope1Again).toBe(scope1);
    expect(accountCalls).toBe(1);

    // Changing expiresAt triggers a fresh authAccount lookup.
    statusResponse = { loggedIn: true, profile: "work", region: "us", expiresAt: "2027-02-01T00:00:00Z" };
    accountResponse = { userId: "202" };
    expect(await cli.accountScope()).toBe("/bin/dreamina\u0000work\u0000202");
    expect(accountCalls).toBe(2);

    // Auth mutations clear cached account scope.
    await cli.logout();
    expect(await cli.accountScope()).toBe("/bin/dreamina\u0000work\u0000202");
    expect(accountCalls).toBe(3);

    await cli.startLogin();
    expect(await cli.accountScope()).toBe("/bin/dreamina\u0000work\u0000202");
    expect(accountCalls).toBe(4);

    await cli.waitLogin("dev-1");
    expect(await cli.accountScope()).toBe("/bin/dreamina\u0000work\u0000202");
    expect(accountCalls).toBe(5);

    // Falls back to region when authAccount succeeds without userId.
    clearDreaminaCanvasCache();
    accountResponse = { displayName: "NoId" };
    expect(await cli.accountScope()).toBe("/bin/dreamina\u0000work\u0000us");

    // Falls back to status key if authAccount fails/is unsupported.
    clearDreaminaCanvasCache();
    accountResponse = new Error("unknown subcommand: auth account");
    expect(await cli.accountScope()).toBe("/bin/dreamina\u0000work\u0000us\u00002027-02-01T00:00:00Z");

    // Propagates abort during authAccount instead of falling back.
    clearDreaminaCanvasCache();
    const abort = new AbortController();
    setDreaminaCliRunner(async (args, { signal }) => {
      const cmd = args.slice(0, 2).join(" ");
      if (cmd === "auth status") {
        return { exitCode: 0, stderr: "", stdout: JSON.stringify({ ok: true, data: statusResponse }) };
      }
      if (cmd === "auth account") {
        abort.abort();
        throw new Error(signal?.aborted ? "aborted" : "unexpected");
      }
      throw new Error(`unexpected ${cmd}`);
    });
    await expect(cli.accountScope(abort.signal)).rejects.toThrow("aborted");
  });
});

describe("findDreaminaCliPath", () => {
  it("returns null for missing or directory configured paths and returns executable files", async () => {
    expect(await findDreaminaCliPath(join(directory, "missing"))).toBeNull();
    expect(await findDreaminaCliPath(directory)).toBeNull();
    const exePath = join(directory, "custom-dreamina");
    await writeFile(exePath, "#!/bin/sh\necho ok\n");
    await chmod(exePath, 0o755);
    expect(await findDreaminaCliPath(exePath)).toBe(exePath);
  });
});

describe.skipIf(process.platform === "win32")("the program", () => {
  it("answers on stdout and gets each argument whole", async () => {
    const cli = await program(`[ "$3" = "two words; \\$(x)" ] || exit 9\necho '{"ok":true,"data":{"project":{"projectId":"p1"}}}'`);
    expect(await cli.call(["canvas", "create", "two words; $(x)"])).toEqual({ project: { projectId: "p1" } });
  });

  it("reports a failure from stderr with its exit code and price", async () => {
    const cli = await program(`echo 'a notice' >&2\necho '{"ok":false,"error":{"code":40018,"message":"Approval needed."},"creditConfirmation":{"minimumCreditCeiling":120}}' >&2\nexit 10`);
    const error = (await cli.call(["node", "create"]).catch((reason: unknown) => reason)) as DreaminaCliError;
    expect(error).toBeInstanceOf(DreaminaCliError);
    expect([error.message, error.nothingSubmitted, error.requiredCredits]).toEqual(["Dreamina node create failed: Approval needed.", true, 120]);
  });

  it("explains a login that ended", async () => {
    const cli = await program(`echo '{"ok":false,"error":{"code":3,"message":"Authentication is required."}}' >&2\nexit 11`);
    await expect(cli.call(["canvas", "ls"])).rejects.toThrow("dreamina-canvas auth login");
  });

  it("stops the program when the caller cancels", async () => {
    const cli = await program("exec sleep 30");
    const abort = new AbortController();
    const pending = expect(cli.call(["operation", "wait"], { signal: abort.signal })).rejects.toThrow("aborted");
    setTimeout(() => abort.abort(), 100);
    await pending;
  });
});
