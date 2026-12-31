import { describe, it, expect, afterEach } from "vitest";
import { LocalCallbackServer } from "../../../src/providers/oauth/local-callback-server.js";
import {
  AuthorizationDeniedError,
  CallbackTimeoutError,
  OAuthError,
  StateMismatchError
} from "../../../src/providers/oauth/errors.js";

let server: LocalCallbackServer | null = null;

afterEach(async () => {
  await server?.close();
  server = null;
});

/** Drive the real loopback server by issuing an HTTP GET to its redirect URI. */
async function hit(redirectUri: string, params: Record<string, string>): Promise<number> {
  const url = new URL(redirectUri);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  const res = await fetch(url.toString());
  return res.status;
}

describe("LocalCallbackServer", () => {
  it("resolves with the code when state matches", async () => {
    server = new LocalCallbackServer();
    const { redirectUri } = await server.listen();

    const waiting = server.waitForCode({ expectedState: "st-1", timeoutMs: 5000 });
    const status = await hit(redirectUri, { code: "the-code", state: "st-1" });

    expect(status).toBe(200);
    await expect(waiting).resolves.toEqual({ code: "the-code", state: "st-1" });
  });

  it("rejects with StateMismatchError on a forged state (CSRF guard)", async () => {
    server = new LocalCallbackServer();
    const { redirectUri } = await server.listen();

    const waiting = server.waitForCode({ expectedState: "expected", timeoutMs: 5000 });
    // Attach the rejection handler before triggering the callback so the
    // (correctly) rejected promise is never momentarily unhandled.
    const rejected = expect(waiting).rejects.toBeInstanceOf(StateMismatchError);
    const status = await hit(redirectUri, { code: "x", state: "attacker" });

    expect(status).toBe(400);
    await rejected;
  });

  it("rejects with AuthorizationDeniedError when the server returns access_denied", async () => {
    server = new LocalCallbackServer();
    const { redirectUri } = await server.listen();

    const waiting = server.waitForCode({ expectedState: "st", timeoutMs: 5000 });
    const rejected = expect(waiting).rejects.toBeInstanceOf(AuthorizationDeniedError);
    await hit(redirectUri, { error: "access_denied", state: "st" });

    await rejected;
  });

  it("rejects with CallbackTimeoutError when no callback arrives", async () => {
    server = new LocalCallbackServer();
    await server.listen();
    await expect(
      server.waitForCode({ expectedState: "st", timeoutMs: 50 })
    ).rejects.toBeInstanceOf(CallbackTimeoutError);
  });

  it("rejects with the abort error when handed an already-aborted signal", async () => {
    server = new LocalCallbackServer();
    await server.listen();

    const controller = new AbortController();
    controller.abort();

    // A pre-aborted signal must produce the correct abort error synchronously,
    // not a TDZ ReferenceError, and must not leak the cleanup timer.
    const err = await server
      .waitForCode({ expectedState: "st", timeoutMs: 50_000, signal: controller.signal })
      .then(() => null, (e) => e);
    expect(err).toBeInstanceOf(OAuthError);
    expect((err as OAuthError).message).toBe("Login aborted");
  });

  it("exposes a loopback redirect URI with the bound port", async () => {
    server = new LocalCallbackServer({ path: "/cb" });
    const { port, redirectUri } = await server.listen();
    expect(redirectUri).toBe(`http://127.0.0.1:${port}/cb`);
  });

  it("validates RFC 9207 iss before trusting error or code", async () => {
    server = new LocalCallbackServer();
    const { redirectUri } = await server.listen();

    // Matching issuer succeeds
    const okWait = server.waitForCode({
      expectedState: "st-iss-ok",
      expectedIssuer: "https://auth.example.com",
      issRequired: true,
      timeoutMs: 5000
    });
    const okStatus = await hit(redirectUri, {
      code: "c1",
      state: "st-iss-ok",
      iss: "https://auth.example.com"
    });
    expect(okStatus).toBe(200);
    await expect(okWait).resolves.toEqual({
      code: "c1",
      state: "st-iss-ok",
      iss: "https://auth.example.com"
    });

    // Wrong issuer fails even when error=access_denied is also present
    const badIssWait = server.waitForCode({
      expectedState: "st-iss-bad",
      expectedIssuer: "https://auth.example.com",
      issRequired: true,
      timeoutMs: 5000
    });
    const badIssRejected = expect(badIssWait).rejects.toMatchObject({
      code: "state_mismatch"
    });
    const badStatus = await hit(redirectUri, {
      error: "access_denied",
      state: "st-iss-bad",
      iss: "https://evil.example.com"
    });
    expect(badStatus).toBe(400);
    await badIssRejected;

    // Missing iss when required fails
    const missingIssWait = server.waitForCode({
      expectedState: "st-iss-missing",
      expectedIssuer: "https://auth.example.com",
      issRequired: true,
      timeoutMs: 5000
    });
    const missingRejected = expect(missingIssWait).rejects.toMatchObject({
      code: "state_mismatch"
    });
    const missingStatus = await hit(redirectUri, {
      code: "c2",
      state: "st-iss-missing"
    });
    expect(missingStatus).toBe(400);
    await missingRejected;
  });

  it("F76: awaits onAuthorize before rendering success or failure HTML", async () => {
    server = new LocalCallbackServer();
    const { redirectUri } = await server.listen();

    // 1. Failing onAuthorize renders HTTP 400 failure page (never "Authentication complete")
    const failWait = server.waitForCode({
      expectedState: "st-fail-cb",
      timeoutMs: 5000,
      onAuthorize: async () => {
        await new Promise((r) => setTimeout(r, 20));
        return { ok: false, error: "token exchange rejected" };
      }
    });
    const failRejected = expect(failWait).rejects.toMatchObject({
      code: "token_exchange_failed"
    });
    const failRes = await fetch(
      `${redirectUri}?code=bad-code&state=st-fail-cb`
    );
    expect(failRes.status).toBe(400);
    expect(await failRes.text()).toContain("Authentication failed");
    await failRejected;

    // 2. Succeeding onAuthorize renders HTTP 200 only after completion
    let finishedExchange = false;
    const okWait = server.waitForCode({
      expectedState: "st-ok-cb",
      timeoutMs: 5000,
      onAuthorize: async () => {
        await new Promise((r) => setTimeout(r, 20));
        finishedExchange = true;
        return { ok: true };
      }
    });
    const okRes = await fetch(`${redirectUri}?code=good-code&state=st-ok-cb`);
    expect(finishedExchange).toBe(true);
    expect(okRes.status).toBe(200);
    expect(await okRes.text()).toContain("Authentication complete");
    await expect(okWait).resolves.toEqual({
      code: "good-code",
      state: "st-ok-cb"
    });
  });
});
