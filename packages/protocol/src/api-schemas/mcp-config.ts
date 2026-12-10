import { z } from "zod";

// ── Target constants ──────────────────────────────────────────────
// The server enumerates five hard-coded MCP targets (Claude Code, ChatGPT Desktop/Codex,
// OpenCode, Antigravity, Gemini CLI). Clients can filter by a subset, but unknown targets are
// silently dropped by the router — matching legacy `resolveTargets` behaviour.
export const mcpTarget = z.enum(["claude", "codex", "opencode", "antigravity", "gemini"]);
export type McpTarget = z.infer<typeof mcpTarget>;

// ── status (GET /api/mcp/status) ──────────────────────────────────
export const targetStatus = z.object({
  target: mcpTarget,
  label: z.string(),
  // The agent itself is on this machine: its binary or its data directory.
  present: z.boolean(),
  installed: z.boolean(),
  // An HTTP entry has a URL. A stdio entry has the command the client runs.
  url: z.string().nullable(),
  command: z.string().nullable(),
  configPath: z.string().nullable()
});
export type TargetStatus = z.infer<typeof targetStatus>;

export const statusOutput = z.object({
  targets: z.array(targetStatus),
  defaultUrl: z.string(),
  // What an install writes now: the stdio command, or the HTTP URL.
  defaultLaunch: z.string()
});
export type StatusOutput = z.infer<typeof statusOutput>;

// ── install (POST /api/mcp/install) ───────────────────────────────
// Empty `targets` array means "all targets" — matches legacy `resolveTargets`.
export const installInput = z.object({
  targets: z.array(mcpTarget).optional(),
  // Must be a real URL — rejects quotes/newlines/control chars that could break
  // out of the config-file string when written (see codex TOML escaping).
  url: z.string().url().optional()
});
export type InstallInput = z.infer<typeof installInput>;

// Each result element has either success=true+configPath OR success=false+error.
// Modeled as a real discriminated union so clients get exhaustive narrowing
// on `result.success` (true → configPath, false → error).
export const installResult = z.discriminatedUnion("success", [
  z.object({
    target: mcpTarget,
    label: z.string(),
    success: z.literal(true),
    configPath: z.string()
  }),
  z.object({
    target: mcpTarget,
    label: z.string(),
    success: z.literal(false),
    error: z.string()
  })
]);
export type InstallResult = z.infer<typeof installResult>;

export const installOutput = z.object({
  results: z.array(installResult),
  // The stdio command or HTTP URL that was written.
  launch: z.string()
});
export type InstallOutput = z.infer<typeof installOutput>;

// ── uninstall (POST /api/mcp/uninstall) ───────────────────────────
export const uninstallInput = z.object({
  targets: z.array(mcpTarget).optional()
});
export type UninstallInput = z.infer<typeof uninstallInput>;

export const uninstallResult = z.object({
  target: mcpTarget,
  label: z.string(),
  removed: z.boolean(),
  error: z.string().optional()
});
export type UninstallResult = z.infer<typeof uninstallResult>;

export const uninstallOutput = z.object({
  results: z.array(uninstallResult)
});
export type UninstallOutput = z.infer<typeof uninstallOutput>;
