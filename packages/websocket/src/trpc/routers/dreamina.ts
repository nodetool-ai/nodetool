import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { isSharedServer, redactTraceText } from "@nodetool-ai/config";
import { getSecret as getStoredSecret } from "@nodetool-ai/models";
import {
  DREAMINA_CLI_PATH_SETTING,
  DreaminaCli,
  clearDreaminaCanvasCache,
  findDreaminaCliPath,
  getDreaminaPlatform,
  installDreaminaCli,
  type DreaminaInstallResult
} from "@nodetool-ai/runtime";
import { router } from "../index.js";
import { protectedProcedure } from "../middleware.js";
import { isCloudProfile } from "../../lib/cloud-profile.js";

const accountSchema = z.object({
  displayName: z.string().nullable(),
  availableCredits: z.string().nullable(),
  isVip: z.boolean()
});

const pendingLoginSchema = z.object({
  userCode: z.string(),
  verificationUrl: z.string(),
  expiresAt: z.string().nullable()
});

const statusSchema = z.object({
  available: z.boolean(),
  canInstall: z.boolean(),
  installed: z.boolean(),
  installing: z.boolean(),
  loggedIn: z.boolean(),
  signingIn: z.boolean(),
  version: z.string().nullable(),
  account: accountSchema.nullable(),
  pendingLogin: pendingLoginSchema.nullable(),
  loginError: z.string().nullable(),
  reason: z.string().nullable()
});

const startLoginOutputSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("authenticated") }),
  z.object({
    status: z.literal("pending"),
    userCode: z.string(),
    verificationUrl: z.string(),
    expiresAt: z.string().nullable()
  })
]);

interface LoginAttempt {
  abort: AbortController;
  force: boolean;
  challenge: {
    userCode: string;
    verificationUrl: string;
    expiresAt: string | null;
  } | null;
}

interface AccountCache {
  at: number;
  binaryPath: string;
  account: z.infer<typeof accountSchema> | null;
}

const ACCOUNT_CACHE_TTL_MS = 15_000;
const MIN_LOGIN_TIMEOUT_MS = 60_000;
const MAX_LOGIN_TIMEOUT_MS = 15 * 60_000;
const DEFAULT_LOGIN_TIMEOUT_MS = 10 * 60_000;

let installation: Promise<DreaminaInstallResult> | null = null;
let activeLogin: LoginAttempt | null = null;
let lastLoginError: string | null = null;
let accountCache: AccountCache | null = null;
let authEpoch = 0;

/** Reset module-level install/login state between unit tests. */
export function resetDreaminaRouterStateForTests(): void {
  cancelActiveLogin();
  lastLoginError = null;
  accountCache = null;
  installation = null;
  authEpoch = 0;
}

function localUnavailableReason(): string | null {
  if (
    isSharedServer() ||
    isCloudProfile() ||
    process.env["NODETOOL_ENV"] === "production"
  ) {
    return "Dreamina CLI setup is available only in a local NodeTool instance.";
  }
  return null;
}

function invalidConfiguredPathReason(configuredPath: string): string {
  return `${DREAMINA_CLI_PATH_SETTING} points to ${configuredPath}, which is not an executable file. Fix or clear ${DREAMINA_CLI_PATH_SETTING} in Settings before installing.`;
}

function sanitizeErrorText(
  error: unknown,
  fallback: string,
  deviceCode?: string
): string {
  const raw = error instanceof Error ? error.message : "";
  if (!raw.trim()) {
    return fallback;
  }
  let sanitized = raw;
  if (deviceCode) {
    sanitized = sanitized.replaceAll(deviceCode, "[REDACTED]");
    const encoded = encodeURIComponent(deviceCode);
    if (encoded !== deviceCode) {
      sanitized = sanitized.replaceAll(encoded, "[REDACTED]");
    }
  }
  sanitized = sanitized
    .replace(/(--device-code(?:\s+|=))["']?[^\s"']+["']?/gi, "$1[REDACTED]")
    .replace(
      /(["']?device[_-]?code["']?\s*[:=]\s*)["']?[^\s,;}"']+["']?/gi,
      "$1[REDACTED]"
    );
  sanitized = redactTraceText(sanitized).trim();
  return sanitized || fallback;
}

function platformUnavailableReason(): string | null {
  try {
    getDreaminaPlatform();
    return null;
  } catch (error) {
    return error instanceof Error
      ? error.message
      : "Dreamina CLI installation is not supported on this platform.";
  }
}

async function resolveConfiguredPath(userId: string): Promise<string | undefined> {
  let fromStore: string | null;
  try {
    fromStore = await getStoredSecret(DREAMINA_CLI_PATH_SETTING, userId);
  } catch {
    fromStore = null;
  }
  const value = (fromStore || process.env[DREAMINA_CLI_PATH_SETTING] || "").trim();
  return value || undefined;
}

function loginTimeoutFor(expiresAt: string | null): number {
  if (!expiresAt) return DEFAULT_LOGIN_TIMEOUT_MS;
  const remaining = Date.parse(expiresAt) - Date.now();
  if (!Number.isFinite(remaining)) return DEFAULT_LOGIN_TIMEOUT_MS;
  return Math.min(MAX_LOGIN_TIMEOUT_MS, Math.max(MIN_LOGIN_TIMEOUT_MS, remaining + 15_000));
}

function cancelActiveLogin(): void {
  if (activeLogin) {
    const active = activeLogin;
    activeLogin = null;
    active.abort.abort();
  }
}

async function loadAccount(
  cli: DreaminaCli,
  binaryPath: string,
  refresh: boolean
): Promise<z.infer<typeof accountSchema> | null> {
  if (
    !refresh &&
    accountCache &&
    accountCache.binaryPath === binaryPath &&
    Date.now() - accountCache.at < ACCOUNT_CACHE_TTL_MS
  ) {
    return accountCache.account;
  }
  const epoch = authEpoch;
  try {
    const info = await cli.authAccount();
    const account = {
      displayName: info.displayName ?? null,
      availableCredits: info.availableCredits ?? null,
      isVip: info.isVip === true
    };
    if (authEpoch === epoch && !activeLogin) {
      accountCache = { at: Date.now(), binaryPath, account };
    }
    return account;
  } catch {
    return accountCache?.binaryPath === binaryPath ? accountCache.account : null;
  }
}

export const dreaminaRouter = router({
  status: protectedProcedure
    .input(z.object({ refresh: z.boolean().optional() }).optional())
    .output(statusSchema)
    .query(async ({ ctx, input }) => {
      const localReason = localUnavailableReason();
      if (localReason) {
        return {
          available: false,
          canInstall: false,
          installed: false,
          installing: false,
          loggedIn: false,
          signingIn: false,
          version: null,
          account: null,
          pendingLogin: null,
          loginError: null,
          reason: localReason
        };
      }

      const platformReason = platformUnavailableReason();
      const canInstall = platformReason === null;
      const configuredPath = await resolveConfiguredPath(ctx.userId);
      const binaryPath = await findDreaminaCliPath(configuredPath);

      if (!binaryPath) {
        if (configuredPath) {
          return {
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
            reason: invalidConfiguredPathReason(configuredPath)
          };
        }
        return {
          available: canInstall,
          canInstall,
          installed: false,
          installing: installation !== null,
          loggedIn: false,
          signingIn: false,
          version: null,
          account: null,
          pendingLogin: null,
          loginError: lastLoginError,
          reason: platformReason
        };
      }

      const cli = new DreaminaCli({ cliPath: binaryPath });
      let loggedIn: boolean;
      let version: string | null = null;
      try {
        const auth = await cli.authStatus();
        loggedIn = auth.loggedIn;
        version = auth.version ?? null;
      } catch {
        loggedIn = false;
      }

      if (loggedIn && activeLogin && !activeLogin.force && activeLogin.challenge !== null) {
        cancelActiveLogin();
        lastLoginError = null;
        accountCache = null;
        clearDreaminaCanvasCache();
      }

      const account =
        loggedIn && !activeLogin
          ? await loadAccount(cli, binaryPath, input?.refresh === true)
          : null;

      const currentLogin = activeLogin;
      return {
        available: true,
        canInstall,
        installed: true,
        installing: installation !== null,
        loggedIn,
        signingIn: currentLogin !== null,
        version,
        account,
        pendingLogin: currentLogin?.challenge ?? null,
        loginError: lastLoginError,
        reason: null
      };
    }),

  install: protectedProcedure
    .output(z.object({ installed: z.literal(true), version: z.string().nullable() }))
    .mutation(async ({ ctx }) => {
      const reason = localUnavailableReason() ?? platformUnavailableReason();
      if (reason) {
        throw new TRPCError({ code: "FORBIDDEN", message: reason });
      }
      const existingInstallation = installation;
      const configuredPath = await resolveConfiguredPath(ctx.userId);
      if (configuredPath && !(await findDreaminaCliPath(configuredPath))) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: invalidConfiguredPathReason(configuredPath)
        });
      }
      const activeInstallation =
        existingInstallation ??
        (installation ??= installDreaminaCli()
          .then((result) => {
            lastLoginError = null;
            accountCache = null;
            clearDreaminaCanvasCache();
            return result;
          })
          .finally(() => {
            installation = null;
          }));
      try {
        const result = await activeInstallation;
        return { installed: true as const, version: result.version };
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: `Dreamina CLI could not be installed: ${detail}`,
          cause: error
        });
      }
    }),

  startLogin: protectedProcedure
    .input(z.object({ force: z.boolean().optional() }).optional())
    .output(startLoginOutputSchema)
    .mutation(async ({ ctx, input }) => {
      const localReason = localUnavailableReason();
      if (localReason) {
        throw new TRPCError({ code: "FORBIDDEN", message: localReason });
      }
      const startEpoch = authEpoch;
      const configuredPath = await resolveConfiguredPath(ctx.userId);
      const binaryPath = await findDreaminaCliPath(configuredPath);
      if (!binaryPath) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: configuredPath
            ? invalidConfiguredPathReason(configuredPath)
            : "Install the Dreamina CLI before signing in."
        });
      }
      if (authEpoch !== startEpoch) {
        throw new TRPCError({
          code: "CLIENT_CLOSED_REQUEST",
          message: "Dreamina sign-in was cancelled."
        });
      }

      const force = input?.force === true;
      const attempt: LoginAttempt = {
        abort: new AbortController(),
        force,
        challenge: null
      };
      cancelActiveLogin();
      activeLogin = attempt;
      lastLoginError = null;
      accountCache = null;
      clearDreaminaCanvasCache();

      const cli = new DreaminaCli({ cliPath: binaryPath });
      let started;
      try {
        started = await cli.startLogin({
          force,
          signal: attempt.abort.signal
        });
      } catch (error) {
        if (activeLogin === attempt) {
          activeLogin = null;
        }
        if (attempt.abort.signal.aborted) {
          throw new TRPCError({
            code: "CLIENT_CLOSED_REQUEST",
            message: "Dreamina sign-in was cancelled."
          });
        }
        const detail = sanitizeErrorText(error, "Unexpected error while starting sign-in.");
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: `Could not start Dreamina sign-in: ${detail}`,
          cause: error
        });
      }

      if (activeLogin !== attempt || attempt.abort.signal.aborted) {
        if (activeLogin === attempt) {
          activeLogin = null;
        }
        throw new TRPCError({
          code: "CLIENT_CLOSED_REQUEST",
          message: "Dreamina sign-in was cancelled."
        });
      }

      if (started.status === "authenticated") {
        activeLogin = null;
        lastLoginError = null;
        accountCache = null;
        clearDreaminaCanvasCache();
        return { status: "authenticated" as const };
      }

      const { challenge } = started;
      const verificationUrl = challenge.verificationUriComplete ?? challenge.verificationUri;
      const expiresAt = challenge.expiresAt ?? null;
      attempt.challenge = {
        userCode: challenge.userCode,
        verificationUrl,
        expiresAt
      };

      void cli
        .waitLogin(challenge.deviceCode, {
          timeoutMs: loginTimeoutFor(expiresAt),
          signal: attempt.abort.signal
        })
        .then(() => {
          if (activeLogin === attempt && !attempt.abort.signal.aborted) {
            activeLogin = null;
            lastLoginError = null;
            accountCache = null;
            clearDreaminaCanvasCache();
          }
        })
        .catch((error: unknown) => {
          if (activeLogin === attempt) {
            activeLogin = null;
            if (!attempt.abort.signal.aborted) {
              lastLoginError = sanitizeErrorText(
                error,
                "Dreamina sign-in did not complete. Start sign-in again.",
                challenge.deviceCode
              );
            }
          }
        });

      return {
        status: "pending" as const,
        userCode: challenge.userCode,
        verificationUrl,
        expiresAt
      };
    }),

  cancelLogin: protectedProcedure
    .output(z.object({ cancelled: z.literal(true) }))
    .mutation(() => {
      const localReason = localUnavailableReason();
      if (localReason) {
        throw new TRPCError({ code: "FORBIDDEN", message: localReason });
      }
      authEpoch += 1;
      cancelActiveLogin();
      lastLoginError = null;
      return { cancelled: true as const };
    }),

  logout: protectedProcedure
    .output(z.object({ loggedOut: z.literal(true) }))
    .mutation(async ({ ctx }) => {
      const localReason = localUnavailableReason();
      if (localReason) {
        throw new TRPCError({ code: "FORBIDDEN", message: localReason });
      }
      authEpoch += 1;
      cancelActiveLogin();
      lastLoginError = null;
      accountCache = null;
      clearDreaminaCanvasCache();

      const configuredPath = await resolveConfiguredPath(ctx.userId);
      const binaryPath = await findDreaminaCliPath(configuredPath);
      if (binaryPath) {
        const cli = new DreaminaCli({ cliPath: binaryPath });
        try {
          await cli.logout();
        } catch (error) {
          const detail = sanitizeErrorText(error, "Unexpected error while signing out.");
          throw new TRPCError({
            code: "PRECONDITION_FAILED",
            message: `Could not sign out of Dreamina: ${detail}`,
            cause: error
          });
        } finally {
          accountCache = null;
          clearDreaminaCanvasCache();
        }
      }
      return { loggedOut: true as const };
    })
});
