/**
 * The native timeline editor's assistant (`ui_context.source:
 * "timeline_assistant"`) gets only the server tools `surfaceServerTools`
 * names. It edits and renders in C++, so the media and render tools stay out
 * of its belt and its tool router.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Asset, ModelObserver, initTestDb } from "@nodetool-ai/models";
import { ENTITY_METADATA_KEY, readEntityMarker } from "@nodetool-ai/protocol";
import {
  resourceChangeBus,
  startResourceChangeFeeds,
  stopResourceChangeFeeds,
  type ResourceBusSignal
} from "../src/lib/resource-change-bus.js";
import { serverModelInterfaces } from "../src/session/model-interfaces.js";
import {
  fakeProvider,
  makeChatTurnHarness,
  type GenerateLoopArgs
} from "./chat-turn-test-harness.js";

interface Observed {
  offered: string[];
  results: Record<string, string>;
}

async function runTurn(source: string | null): Promise<Observed> {
  const observed: Observed = { offered: [], results: {} };
  const harness = makeChatTurnHarness({
    session: {
      resolveProvider: async () =>
        fakeProvider({
          generateLoop: async function* (args: GenerateLoopArgs) {
            const tools = (args as { tools?: Array<{ name: string }> }).tools ?? [];
            observed.offered = tools.map((tool) => tool.name);
            // An ordinary chat would stop on an approval prompt here.
            for (const name of source ? ["render_timeline", "run_node", "list_threads"] : []) {
              const result = await args.executeTool?.({ id: name, name, args: {} });
              observed.results[name] = typeof result === "string" ? result : JSON.stringify(result);
            }
            yield { type: "chunk", content: "done", done: true };
          }
        })
    }
  });
  await harness.handler.handleChatMessage({
    thread_id: `surface-${source ?? "none"}`,
    content: "hi",
    provider: "mock",
    model: "m",
    ...(source
      ? { ui_context: { source, focused: { type: "timeline", id: "0123456789abcdef0123456789abcdef" } } }
      : {})
  });
  return observed;
}

describe("chat turn surface tools", () => {
  beforeEach(() => {
    initTestDb();
  });

  afterEach(() => {
    stopResourceChangeFeeds();
    ModelObserver.clear();
  });

  it("keeps media and render tools away from the timeline assistant", async () => {
    const { offered, results } = await runTurn("timeline_assistant");
    expect(offered.length).toBeGreaterThan(0);
    expect(results.render_timeline).toMatch(/not available|unknown|not found|no tool/i);
    expect(results.run_node).toMatch(/not available|unknown|not found|no tool/i);
    expect(results.list_threads).not.toMatch(/not available in this assistant/);
  });

  it("leaves an ordinary chat's tools as they were", async () => {
    const { offered } = await runTurn(null);
    expect(offered).toContain("execute_code");
    expect(offered.length).toBeGreaterThan((await runTurn("timeline_assistant")).offered.length);
  });

  it("scopes entity_assistant tools, injects focused reference context, and live-updates via update_entity", async () => {
    startResourceChangeFeeds();
    const userId = "user-entity-1";
    const original = await Asset.create<Asset>({
      user_id: userId,
      project_id: "proj-abyss",
      name: "marta.png",
      content_type: "image/png",
      metadata: {
        [ENTITY_METADATA_KEY]: {
          kind: "character",
          name: "Marta",
          descriptor: "marine biologist in yellow slicker",
          description: "Lead diver",
          tags: ["lead", "diver"],
          palette: [{ name: "Slicker", hex: "#eab308" }],
          voice_id: "voice-marta"
        }
      }
    });
    const replacement = await Asset.create<Asset>({
      user_id: userId,
      project_id: "proj-abyss",
      name: "marta-v2.png",
      content_type: "image/png"
    });
    const foreign = await Asset.create<Asset>({
      user_id: "other-user",
      name: "secret.png",
      content_type: "image/png",
      metadata: {
        [ENTITY_METADATA_KEY]: {
          kind: "character",
          name: "Secret",
          descriptor: "should never leak"
        }
      }
    });

    let offered: string[] = [];
    let sentMessages: Array<{ role: string; content: unknown }> = [];
    const results: Record<string, string> = {};
    const signals: ResourceBusSignal[] = [];
    const unsubscribe = resourceChangeBus.subscribe((signal) => signals.push(signal));

    try {
      const harness = makeChatTurnHarness({
        session: {
          userId,
          resolveProvider: async () =>
            fakeProvider({
              generateLoop: async function* (args: GenerateLoopArgs) {
                const tools = (args as { tools?: Array<{ name: string }> }).tools ?? [];
                offered = tools.map((tool) => tool.name);
                sentMessages = args.messages;

                // Unrelated tools are blocked by entity_assistant's scoped belt.
                for (const blocked of ["render_timeline", "edit_native_game", "create_workflow"]) {
                  const res = await args.executeTool?.({ id: blocked, name: blocked, args: {} });
                  results[blocked] = typeof res === "string" ? res : JSON.stringify(res);
                }

                // update_entity works in auto mode and updates fields + reference_asset_id.
                const updatedRes = await args.executeTool?.({
                  id: "upd-1",
                  name: "update_entity",
                  args: {
                    entity_id: original.id,
                    name: "Marta Solis",
                    descriptor: "marine biologist in weathered yellow rain slicker",
                    description: "Deep-sea lead",
                    voice_id: "voice-marta-2",
                    tags: ["lead", "abyss"],
                    palette: [{ name: "Abyss", hex: "#0f172a" }],
                    lora: { asset_id: "lora-1", scale: 0.8 },
                    asset_id: replacement.id
                  }
                });
                results.update_entity =
                  typeof updatedRes === "string" ? updatedRes : JSON.stringify(updatedRes);
                yield { type: "chunk", content: "Updated Marta.", done: true };
              }
            })
        },
        deps: {
          store: serverModelInterfaces()
        }
      });

      await harness.handler.handleChatMessage({
        thread_id: "entity-surface-thread",
        content: "Refine Marta and swap her photo",
        provider: "mock",
        model: "m",
        permission_mode: "auto",
        ui_context: {
          source: "entity_assistant",
          focused: { type: "entity", id: original.id, title: "Marta" },
          open: [{ type: "entity", id: original.id, title: "Marta" }]
        }
      });

      expect(offered).toContain("execute_code");
      expect(offered).toContain("view_image");
      expect(results.render_timeline).toMatch(/not available|unknown|not found|no tool/i);
      expect(results.edit_native_game).toMatch(/not available|unknown|not found|no tool/i);
      expect(results.create_workflow).toMatch(/not available|unknown|not found|no tool/i);

      const userTurnText = sentMessages
        .filter((m) => m.role === "user")
        .map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content)))
        .join("\n");
      expect(userTurnText).toContain("<focused_reference>");
      expect(userTurnText).toContain(original.id);
      expect(userTurnText).toContain("proj-abyss");
      expect(userTurnText).toContain("marine biologist in yellow slicker");
      expect(userTurnText).toContain("voice-marta");
      expect(userTurnText).toContain("#eab308");
      expect(userTurnText).toContain("update_entity");

      // Verify update_entity persisted all fields + reference_asset_id and emitted UPDATED.
      const stored = await Asset.find(userId, original.id);
      const marker = readEntityMarker(stored?.metadata);
      expect(marker).toMatchObject({
        kind: "character",
        name: "Marta Solis",
        descriptor: "marine biologist in weathered yellow rain slicker",
        description: "Deep-sea lead",
        voice_id: "voice-marta-2",
        tags: ["lead", "abyss"],
        palette: [{ name: "Abyss", hex: "#0f172a" }],
        lora: { asset_id: "lora-1", scale: 0.8 },
        reference_asset_id: replacement.id
      });
      expect(
        signals.some(
          (s) =>
            "resource_type" in s &&
            s.resource_type === "asset" &&
            s.event === "updated" &&
            s.owner_user_id === userId &&
            s.resource.id === original.id
        )
      ).toBe(true);

      // Foreign entity must never be injected into turn context.
      let foreignMessages: Array<{ role: string; content: unknown }> = [];
      const foreignHarness = makeChatTurnHarness({
        session: {
          userId,
          resolveProvider: async () =>
            fakeProvider({
              generateLoop: async function* (args: GenerateLoopArgs) {
                foreignMessages = args.messages;
                yield { type: "chunk", content: "ok", done: true };
              }
            })
        },
        deps: {
          store: serverModelInterfaces()
        }
      });
      await foreignHarness.handler.handleChatMessage({
        thread_id: "entity-foreign-thread",
        content: "Describe this",
        provider: "mock",
        model: "m",
        ui_context: {
          source: "entity_assistant",
          focused: { type: "entity", id: foreign.id, title: "Secret" }
        }
      });
      const foreignTurnText = foreignMessages
        .filter((m) => m.role === "user")
        .map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content)))
        .join("\n");
      expect(foreignTurnText).not.toContain("should never leak");
    } finally {
      unsubscribe();
    }
  });
});
