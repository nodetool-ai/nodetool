/**
 * External MCP servers — the CRUD behind Settings → MCP Servers → "External
 * servers". A server's tools join the agent toolbelt on the next chat turn.
 */

import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { McpAccountUnverifiedError, McpConnection } from "@nodetool-ai/models";
import {
  clearMcpGenerationCatalogCache,
  clearProviderCache
} from "@nodetool-ai/runtime";
import {
  MCP_OAUTH_PRESETS,
  McpServerConfigSchema
} from "@nodetool-ai/protocol";
import { router } from "../index.js";
import { protectedProcedure } from "../middleware.js";
import {
  deleteExternalMcpServer,
  disconnectExternalMcpConnection,
  externalMcpAccessForUser,
  isLocalMcpAllowedFor,
  loadExternalMcpServers,
  probeExternalMcpServer,
  saveExternalMcpServer,
  testExternalMcpConnection
} from "../../external-mcp.js";

const idInput = z.object({ id: z.string().min(1) });
const serverIdInput = z.object({ server_id: z.string().min(1) });

const mcpConnectionStateSchema = z.enum([
  "connected",
  "reconnect_required",
  "revoked"
]);

const mcpConnectionSafeSchema = z.object({
  id: z.string(),
  user_id: z.string(),
  server_id: z.string(),
  resource: z.string(),
  issuer: z.string(),
  client_id: z.string(),
  granted_scopes: z.array(z.string()),
  token_type: z.string(),
  expires_at: z.string().nullable(),
  account_ref: z.string().nullable(),
  account_label: z.string().nullable(),
  state: mcpConnectionStateSchema,
  generation_enabled: z.boolean(),
  background_enabled: z.boolean(),
  row_version: z.number().int(),
  created_at: z.string(),
  updated_at: z.string()
});

const mcpOAuthPresetSchema = z.object({
  id: z.string(),
  service: z.string(),
  providerId: z.string().optional(),
  displayName: z.string(),
  mcpUrl: z.string(),
  scopes: z.array(z.string()),
  registrationPreference: z.enum(["cimd", "dcr"]),
  supportsGenerationProfile: z.boolean()
});

const probeOutput = z.object({
  id: z.string(),
  ok: z.boolean(),
  tools: z.array(
    z.object({
      name: z.string(),
      description: z.string().optional()
    })
  ),
  error: z.string().nullable()
});

const catalogOutput = z.object({
  servers: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      error: z.string().nullable(),
      tools: z.array(
        z.object({
          name: z.string(),
          description: z.string().optional(),
          input_schema: z.record(z.string(), z.unknown())
        })
      )
    })
  )
});

export const externalMcpRouter = router({
  list: protectedProcedure
    .output(
      z.object({
        servers: z.array(McpServerConfigSchema),
        stdio_enabled: z.boolean()
      })
    )
    .query(async ({ ctx }) => ({
      servers: await loadExternalMcpServers(ctx.userId),
      stdio_enabled: await isLocalMcpAllowedFor(ctx.userId)
    })),

  /**
   * The servers a workflow node may call and what each offers, for the Call
   * MCP Tool pickers. Only servers this user may connect to on this host.
   */
  catalog: protectedProcedure.output(catalogOutput).query(async ({ ctx }) => {
    const access = externalMcpAccessForUser(ctx.userId);
    const servers = await Promise.all(
      (await access.servers()).map(async ({ id, name }) => {
        try {
          const tools = (await access.tools(id)).map((t) => ({
            name: t.name,
            ...(t.description !== undefined && { description: t.description }),
            input_schema: { ...t.inputSchema }
          }));
          return { id, name, error: null, tools };
        } catch (err) {
          const error = err instanceof Error ? err.message : String(err);
          return { id, name, error: error.split("\n")[0].slice(0, 200), tools: [] };
        }
      })
    );
    return { servers };
  }),

  save: protectedProcedure
    .input(McpServerConfigSchema)
    .output(z.array(McpServerConfigSchema))
    .mutation(async ({ ctx, input }) => {
      try {
        return await saveExternalMcpServer(ctx.userId, input);
      } catch (err) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: err instanceof Error ? err.message : String(err)
        });
      }
    }),

  delete: protectedProcedure
    .input(idInput)
    .output(z.object({ deleted: z.boolean() }))
    .mutation(async ({ ctx, input }) => {
      const deleted = await deleteExternalMcpServer(ctx.userId, input.id);
      if (!deleted) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Server not found" });
      }
      return { deleted };
    }),

  /** Connect once and list what the server offers. */
  probe: protectedProcedure
    .input(McpServerConfigSchema)
    .output(probeOutput)
    .mutation(async ({ ctx, input }) => {
      const probe = await probeExternalMcpServer(ctx.userId, input);
      const tools = probe.tools.map((t) => {
        const tool: { name: string; description?: string } = { name: t.name };
        if (t.description !== undefined) tool.description = t.description;
        return tool;
      });
      return { ...probe, tools };
    }),

  /** Built-in OAuth MCP server presets (Kling, ElevenLabs, etc.). */
  presets: protectedProcedure
    .output(z.object({ presets: z.array(mcpOAuthPresetSchema) }))
    .query(() => ({
      presets: MCP_OAUTH_PRESETS.map((preset) => ({
        ...preset,
        scopes: [...preset.scopes]
      }))
    })),

  /** List the caller's persistent OAuth MCP connections (no tokens). */
  listConnections: protectedProcedure
    .output(z.object({ connections: z.array(mcpConnectionSafeSchema) }))
    .query(async ({ ctx }) => {
      const rows = await McpConnection.listForUser(ctx.userId);
      return { connections: rows.map((row) => row.toSafeObject()) };
    }),

  /** Update generation and background-run consent switches for one connection. */
  updateConnectionConsent: protectedProcedure
    .input(
      z.object({
        server_id: z.string().min(1),
        generation_enabled: z.boolean().optional(),
        background_enabled: z.boolean().optional()
      })
    )
    .output(z.object({ connection: mcpConnectionSafeSchema }))
    .mutation(async ({ ctx, input }) => {
      let updated: McpConnection | null;
      try {
        const consentUpdate: {
          generation_enabled?: boolean;
          background_enabled?: boolean;
        } = {};
        if (input.generation_enabled !== undefined) {
          consentUpdate.generation_enabled = input.generation_enabled;
        }
        if (input.background_enabled !== undefined) {
          consentUpdate.background_enabled = input.background_enabled;
        }
        updated = await McpConnection.updateConsentFlags(
          ctx.userId,
          input.server_id,
          consentUpdate
        );
      } catch (err) {
        if (err instanceof McpAccountUnverifiedError) {
          throw new TRPCError({
            code: "PRECONDITION_FAILED",
            message: err.message
          });
        }
        throw err;
      }
      if (!updated) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `MCP connection "${input.server_id}" not found`
        });
      }
      clearProviderCache();
      clearMcpGenerationCatalogCache();
      return { connection: updated.toSafeObject() };
    }),

  /** Probe a connected external MCP server with its stored OAuth credentials. */
  testConnection: protectedProcedure
    .input(serverIdInput)
    .output(
      z.object({
        server_id: z.string(),
        ok: z.boolean(),
        state: z.enum([
          "connected",
          "reconnect_required",
          "revoked",
          "disconnected"
        ]),
        tools: z.array(
          z.object({
            name: z.string(),
            description: z.string().optional()
          })
        ),
        error: z.string().nullable()
      })
    )
    .mutation(async ({ ctx, input }) =>
      testExternalMcpConnection(ctx.userId, input.server_id)
    ),

  /** Disconnect and revoke an external MCP OAuth connection. */
  disconnectConnection: protectedProcedure
    .input(serverIdInput)
    .output(
      z.object({
        success: z.boolean(),
        removed: z.boolean(),
        remote_revoked: z.boolean()
      })
    )
    .mutation(async ({ ctx, input }) =>
      disconnectExternalMcpConnection(ctx.userId, input.server_id)
    )
});
