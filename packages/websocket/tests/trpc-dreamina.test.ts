import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  dreaminaRouter,
  resetDreaminaRouterStateForTests
} from "../src/trpc/routers/dreamina.js";
import type { Context } from "../src/trpc/context.js";

const mocks = vi.hoisted(() => ({
  getSecret: vi.fn<() => Promise<string | null>>(async () => null),
  clearDreaminaCanvasCache: vi.fn(),
  findDreaminaCliPath: vi.fn<() => Promise<string | null>>(async () => null),
  getDreaminaPlatform: vi.fn(() => ({
    platformKey: "darwin_arm64",
    artifactName: "dreamina-canvas_darwin_arm64",
    binaryName: "dreamina-canvas"
  })),
  installDreaminaCli: vi.fn<() => Promise<{ binaryPath: string; version: string | null }>>(),
  authStatus: vi.fn(),
  authAccount: vi.fn(),
  startLogin: vi.fn(),
  waitLogin: vi.fn(),
  logout: vi.fn()
}));

vi.mock("@nodetool-ai/models", () => ({
  getSecret: mocks.getSecret
}));

vi.mock("@nodetool-ai/runtime", () => ({
  DREAMINA_CLI_PATH_SETTING: "DREAMINA_CLI_PATH",
  clearDreaminaCanvasCache: mocks.clearDreaminaCanvasCache,
  findDreaminaCliPath: mocks.findDreaminaCliPath,
  getDreaminaPlatform: mocks.getDreaminaPlatform,
  installDreaminaCli: mocks.installDreaminaCli,
  DreaminaCli: class {
    authStatus = mocks.authStatus;
    authAccount = mocks.authAccount;
    startLogin = mocks.startLogin;
    waitLogin = mocks.waitLogin;
    logout = mocks.logout;
  }
}));

function caller(userId: string | null = "1") {
  return dreaminaRouter.createCaller({ userId } as unknown as Context);
}

beforeEach(() => {
  vi.clearAllMocks();
  resetDreaminaRouterStateForTests();
  vi.stubEnv("NODETOOL_ENV", "development");
  vi.stubEnv("NODETOOL_NODE_PROFILE", "full");
  vi.stubEnv("DREAMINA_CLI_PATH", "");
  vi.stubEnv("OIDC_ISSUER", "");
  vi.stubEnv("OIDC_CLIENT_ID", "");
  vi.stubEnv("SUPABASE_URL", "");
  vi.stubEnv("SUPABASE_KEY", "");
  mocks.getSecret.mockResolvedValue(null);
  mocks.findDreaminaCliPath.mockResolvedValue(null);
  mocks.getDreaminaPlatform.mockReturnValue({
    platformKey: "darwin_arm64",
    artifactName: "dreamina-canvas_darwin_arm64",
    binaryName: "dreamina-canvas"
  });
  mocks.installDreaminaCli.mockResolvedValue({
    binaryPath: "/nodetool/bin/dreamina/dreamina-canvas",
    version: "1.6.0"
  });
  mocks.authStatus.mockResolvedValue({ loggedIn: false, version: "1.6.0" });
  mocks.authAccount.mockResolvedValue({
    displayName: "Matti",
    availableCredits: "25000",
    isVip: true
  });
  mocks.logout.mockResolvedValue(undefined);
});

afterEach(() => {
  resetDreaminaRouterStateForTests();
  vi.unstubAllEnvs();
});

describe("Dreamina CLI setup and sign-in router", () => {
  it("requires authentication", async () => {
    await expect(caller(null).install()).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    await expect(caller(null).startLogin()).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(mocks.installDreaminaCli).not.toHaveBeenCalled();
  });

  it.each(["cloud", "production"])("forbids setup in %s mode", async (mode) => {
    if (mode === "cloud") vi.stubEnv("NODETOOL_NODE_PROFILE", "cloud");
    else vi.stubEnv("NODETOOL_ENV", "production");
    expect(await caller().status()).toMatchObject({ available: false, canInstall: false });
    await expect(caller().install()).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(caller().startLogin()).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(caller().logout()).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("shares an in-flight install across callers and reports installing progress", async () => {
    let finish!: (v: { binaryPath: string; version: string | null }) => void;
    mocks.installDreaminaCli.mockReturnValue(new Promise((resolve) => { finish = resolve; }));

    const first = caller().install();
    await vi.waitFor(() => expect(mocks.installDreaminaCli).toHaveBeenCalledTimes(1));
    expect(await caller().status()).toMatchObject({ installing: true, installed: false });
    const second = caller().install();
    finish({ binaryPath: "/nodetool/bin/dreamina/dreamina-canvas", version: "1.6.0" });

    await expect(first).resolves.toEqual({ installed: true, version: "1.6.0" });
    await expect(second).resolves.toEqual({ installed: true, version: "1.6.0" });
    expect(mocks.installDreaminaCli).toHaveBeenCalledTimes(1);
    expect(mocks.clearDreaminaCanvasCache).toHaveBeenCalled();
  });

  it("forbids setup for every caller on an authenticated self-hosted OIDC server", async () => {
    vi.stubEnv("NODETOOL_NODE_PROFILE", "full");
    vi.stubEnv("NODETOOL_ENV", "development");
    vi.stubEnv("OIDC_ISSUER", "https://idp.example.com");
    vi.stubEnv("OIDC_CLIENT_ID", "nodetool-web");

    for (const userId of ["user-a", "user-b"]) {
      const client = caller(userId);
      expect(await client.status()).toMatchObject({ available: false, canInstall: false });
      await expect(client.install()).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(client.startLogin()).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(client.cancelLogin()).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(client.logout()).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
    expect(mocks.findDreaminaCliPath).not.toHaveBeenCalled();
    expect(mocks.installDreaminaCli).not.toHaveBeenCalled();
    expect(mocks.startLogin).not.toHaveBeenCalled();
    expect(mocks.logout).not.toHaveBeenCalled();
  });

  it("runs device-code login without exposing deviceCode, waits in background, and transitions to logged in", async () => {
    mocks.findDreaminaCliPath.mockResolvedValue("/nodetool/bin/dreamina/dreamina-canvas");
    let finishWait!: (v: { loggedIn: boolean }) => void;
    mocks.startLogin.mockResolvedValue({
      status: "pending",
      challenge: {
        deviceCode: "SECRET_DEVICE_CODE",
        userCode: "7SZY-8RF9",
        verificationUri: "https://dreamina.capcut.com/device",
        verificationUriComplete: "https://dreamina.capcut.com/device?code=7SZY-8RF9",
        expiresAt: "2026-12-24T16:00:00Z"
      }
    });
    mocks.waitLogin.mockReturnValue(new Promise((resolve) => { finishWait = resolve; }));

    const started = await caller().startLogin();
    expect(started).toEqual({
      status: "pending",
      userCode: "7SZY-8RF9",
      verificationUrl: "https://dreamina.capcut.com/device?code=7SZY-8RF9",
      expiresAt: "2026-12-24T16:00:00Z"
    });
    expect(JSON.stringify(started)).not.toContain("SECRET_DEVICE_CODE");
    expect(mocks.clearDreaminaCanvasCache).toHaveBeenCalledTimes(1);

    const pendingStatus = await caller().status();
    expect(pendingStatus).toMatchObject({
      installed: true,
      loggedIn: false,
      signingIn: true,
      pendingLogin: {
        userCode: "7SZY-8RF9",
        verificationUrl: "https://dreamina.capcut.com/device?code=7SZY-8RF9"
      }
    });
    expect(JSON.stringify(pendingStatus)).not.toContain("SECRET_DEVICE_CODE");

    mocks.clearDreaminaCanvasCache.mockClear();
    mocks.authStatus.mockResolvedValue({ loggedIn: true, version: "1.6.0" });
    finishWait({ loggedIn: true });
    await vi.waitFor(async () => {
      expect((await caller().status()).signingIn).toBe(false);
    });
    expect(mocks.clearDreaminaCanvasCache).toHaveBeenCalled();
    expect(await caller().status()).toMatchObject({
      installed: true,
      loggedIn: true,
      signingIn: false,
      account: { displayName: "Matti", availableCredits: "25000", isVip: true }
    });
  });

  it("cancels an in-flight login wait cleanly and invalidates canvas cache on logout", async () => {
    mocks.findDreaminaCliPath.mockResolvedValue("/nodetool/bin/dreamina/dreamina-canvas");
    let capturedSignal: AbortSignal | undefined;
    mocks.startLogin.mockResolvedValue({
      status: "pending",
      challenge: {
        deviceCode: "dev-1",
        userCode: "ABCD-EFGH",
        verificationUri: "https://dreamina.capcut.com/device"
      }
    });
    mocks.waitLogin.mockImplementation((_code: string, opts?: { signal?: AbortSignal }) => {
      capturedSignal = opts?.signal;
      return new Promise(() => undefined);
    });

    await caller().startLogin();
    expect(capturedSignal?.aborted).toBe(false);
    await expect(caller().cancelLogin()).resolves.toEqual({ cancelled: true });
    expect(capturedSignal?.aborted).toBe(true);
    expect(await caller().status()).toMatchObject({ signingIn: false, pendingLogin: null });

    mocks.clearDreaminaCanvasCache.mockClear();
    await expect(caller().logout()).resolves.toEqual({ loggedOut: true });
    expect(mocks.logout).toHaveBeenCalledTimes(1);
    expect(mocks.clearDreaminaCanvasCache).toHaveBeenCalled();
  });

  it("aborts superseded startLogin without launching waitLogin for the earlier attempt", async () => {
    mocks.findDreaminaCliPath.mockResolvedValue("/nodetool/bin/dreamina/dreamina-canvas");
    const calls: Array<{
      signal: AbortSignal | undefined;
      resolve: (value: unknown) => void;
    }> = [];
    mocks.startLogin.mockImplementation((opts?: { signal?: AbortSignal }) =>
      new Promise((resolve) => {
        calls.push({ signal: opts?.signal, resolve });
      })
    );
    mocks.waitLogin.mockImplementation(() => new Promise(() => undefined));

    const first = caller().startLogin();
    await vi.waitFor(() => expect(calls).toHaveLength(1));

    // While awaiting cli.startLogin, status reports signingIn with no pending challenge yet.
    expect(await caller().status()).toMatchObject({
      installed: true,
      signingIn: true,
      pendingLogin: null
    });

    const second = caller().startLogin();
    await vi.waitFor(() => expect(calls).toHaveLength(2));
    expect(calls[0]?.signal?.aborted).toBe(true);
    expect(calls[1]?.signal?.aborted).toBe(false);

    // Even if the superseded startLogin resolves late, it must NOT publish or spawn waitLogin.
    calls[0]?.resolve({
      status: "pending",
      challenge: {
        deviceCode: "FIRST_DEVICE_CODE",
        userCode: "1111-AAAA",
        verificationUri: "https://dreamina.capcut.com/device"
      }
    });
    await expect(first).rejects.toThrow();
    expect(mocks.waitLogin).not.toHaveBeenCalled();
    expect(await caller().status()).toMatchObject({
      signingIn: true,
      pendingLogin: null
    });

    calls[1]?.resolve({
      status: "pending",
      challenge: {
        deviceCode: "SECOND_DEVICE_CODE",
        userCode: "2222-BBBB",
        verificationUri: "https://dreamina.capcut.com/device"
      }
    });
    await expect(second).resolves.toMatchObject({
      status: "pending",
      userCode: "2222-BBBB"
    });
    expect(mocks.waitLogin).toHaveBeenCalledTimes(1);
    expect(mocks.waitLogin).toHaveBeenCalledWith(
      "SECOND_DEVICE_CODE",
      expect.objectContaining({ signal: calls[1]?.signal })
    );
    expect(await caller().status()).toMatchObject({
      signingIn: true,
      pendingLogin: { userCode: "2222-BBBB" }
    });
  });

  it("aborts in-flight startLogin when logout runs and never spawns waitLogin if startLogin resolves late", async () => {
    mocks.findDreaminaCliPath.mockResolvedValue("/nodetool/bin/dreamina/dreamina-canvas");
    let startSignal: AbortSignal | undefined;
    let resolveStart!: (value: unknown) => void;
    mocks.startLogin.mockImplementation((opts?: { signal?: AbortSignal }) => {
      startSignal = opts?.signal;
      return new Promise((resolve) => {
        resolveStart = resolve;
      });
    });

    const loginPromise = caller().startLogin();
    await vi.waitFor(() => expect(mocks.startLogin).toHaveBeenCalledTimes(1));
    expect(startSignal?.aborted).toBe(false);

    await expect(caller().logout()).resolves.toEqual({ loggedOut: true });
    expect(startSignal?.aborted).toBe(true);
    expect(mocks.logout).toHaveBeenCalledTimes(1);

    resolveStart({
      status: "pending",
      challenge: {
        deviceCode: "STALE_DEVICE_CODE",
        userCode: "DEAD-CODE",
        verificationUri: "https://dreamina.capcut.com/device"
      }
    });
    await expect(loginPromise).rejects.toThrow();
    expect(mocks.waitLogin).not.toHaveBeenCalled();
    expect(await caller().status()).toMatchObject({
      signingIn: false,
      pendingLogin: null,
      loggedIn: false
    });
  });

  it("clears active signingIn state if startLogin fails or is cancelled while starting", async () => {
    mocks.findDreaminaCliPath.mockResolvedValue("/nodetool/bin/dreamina/dreamina-canvas");
    mocks.startLogin.mockRejectedValueOnce(new Error("CLI exited with code 1"));
    await expect(caller().startLogin()).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    expect(await caller().status()).toMatchObject({ signingIn: false, pendingLogin: null });

    let cancelSignal: AbortSignal | undefined;
    let resolveStart!: (value: unknown) => void;
    mocks.startLogin.mockImplementationOnce((opts?: { signal?: AbortSignal }) => {
      cancelSignal = opts?.signal;
      return new Promise((resolve) => {
        resolveStart = resolve;
      });
    });
    const started = caller().startLogin();
    await vi.waitFor(() => expect(cancelSignal).toBeDefined());
    await expect(caller().cancelLogin()).resolves.toEqual({ cancelled: true });
    expect(cancelSignal?.aborted).toBe(true);
    resolveStart({ status: "authenticated" });
    await expect(started).rejects.toThrow();
    expect(await caller().status()).toMatchObject({ signingIn: false, pendingLogin: null });
  });

  it("redacts deviceCode and raw auth tokens from loginError when waitLogin rejects", async () => {
    mocks.findDreaminaCliPath.mockResolvedValue("/nodetool/bin/dreamina/dreamina-canvas");
    mocks.startLogin.mockResolvedValue({
      status: "pending",
      challenge: {
        deviceCode: "SECRET_DEVICE_CODE",
        userCode: "7SZY-8RF9",
        verificationUri: "https://dreamina.capcut.com/device"
      }
    });
    mocks.waitLogin.mockRejectedValue(
      new Error(
        "Dreamina auth wait failed for --device-code SECRET_DEVICE_CODE (Bearer super_secret_token_99999)"
      )
    );

    await caller().startLogin();
    await vi.waitFor(async () => {
      const current = await caller().status();
      expect(current.signingIn).toBe(false);
      expect(current.loginError).toBeTruthy();
    });

    const afterFailure = await caller().status();
    expect(afterFailure.loginError).toContain("[REDACTED]");
    expect(afterFailure.loginError).not.toContain("SECRET_DEVICE_CODE");
    expect(afterFailure.loginError).not.toContain("super_secret_token_99999");
  });

  it("refuses managed installation when DREAMINA_CLI_PATH points to a missing executable", async () => {
    const missingPath = "/missing/bin/dreamina-canvas";
    mocks.getSecret.mockResolvedValue(missingPath);
    mocks.findDreaminaCliPath.mockResolvedValue(null);

    expect(await caller().status()).toEqual({
      available: true,
      canInstall: false,
      installed: false,
      installing: false,
      loggedIn: false,
      signingIn: false,
      version: null,
      account: null,
      pendingLogin: null,
      loginError: null,
      reason:
        "DREAMINA_CLI_PATH points to /missing/bin/dreamina-canvas, which is not an executable file. Fix or clear DREAMINA_CLI_PATH in Settings before installing."
    });

    await expect(caller().install()).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
      message: expect.stringContaining(missingPath)
    });
    expect(mocks.installDreaminaCli).not.toHaveBeenCalled();

    // Also blocks managed installation when pinned through the environment variable.
    mocks.getSecret.mockResolvedValue(null);
    vi.stubEnv("DREAMINA_CLI_PATH", "/env/missing/dreamina-canvas");
    expect(await caller().status()).toMatchObject({
      available: true,
      canInstall: false,
      installed: false,
      reason:
        "DREAMINA_CLI_PATH points to /env/missing/dreamina-canvas, which is not an executable file. Fix or clear DREAMINA_CLI_PATH in Settings before installing."
    });
    await expect(caller().install()).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
      message: expect.stringContaining("/env/missing/dreamina-canvas")
    });
    expect(mocks.installDreaminaCli).not.toHaveBeenCalled();
  });

  it("clears signingIn and invalidates canvas cache when startLogin completes immediately as authenticated", async () => {
    mocks.findDreaminaCliPath.mockResolvedValue("/nodetool/bin/dreamina/dreamina-canvas");
    mocks.startLogin.mockResolvedValue({ status: "authenticated" });
    mocks.authStatus.mockResolvedValue({ loggedIn: true, version: "1.6.0" });

    await expect(caller().startLogin()).resolves.toEqual({ status: "authenticated" });
    expect(mocks.clearDreaminaCanvasCache).toHaveBeenCalled();
    expect(await caller().status()).toMatchObject({
      installed: true,
      loggedIn: true,
      signingIn: false,
      pendingLogin: null
    });
  });
});
