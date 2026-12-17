import { z } from "zod";
import { injectEntities } from "@nodetool-ai/protocol";
import { FrontendToolRegistry } from "../frontendTools";
import {
  fetchEntitiesByIds,
  fetchProjectEntities
} from "../../../serverState/useEntities";
import { creationProjectId } from "../../../stores/WorkspaceTabsStore";

/**
 * Agent tools for the reusable-entity ("ingredients") library. Entities are
 * image assets tagged with `metadata.nodetool_entity`; these tools list them and
 * inject their descriptors + reference images into a generation prompt for
 * cross-shot consistency.
 */

FrontendToolRegistry.register({
  name: "ui_entity_list",
  description:
    "List the reusable production entities (characters, locations, styles, props) in the ingredients library. Returns each entity's id (asset id), name, kind, and descriptor so you can reference them when generating.",
  parameters: z.object({}),
  async execute(_args, ctx) {
    const entities = await fetchProjectEntities(creationProjectId(), {
      signal: ctx.abortSignal
    });
    return {
      ok: true,
      entities: entities.map((entity) => ({
        id: entity.id,
        asset_id: entity.id,
        name: entity.name,
        kind: entity.kind,
        descriptor: entity.descriptor
      }))
    };
  }
});

FrontendToolRegistry.register({
  name: "ui_entity_apply",
  description:
    "Inject entity descriptors into a prompt for cross-shot consistency. Pass the base `text` and optionally `entityIds` to apply specific entities; without ids, entities whose name appears in the text are applied (all of them when the text is empty). Returns the augmented `prompt` and the `referenceAssetIds` of the entities' reference images.",
  parameters: z.object({
    text: z.string(),
    entityIds: z.array(z.string()).optional()
  }),
  async execute({ text, entityIds }, ctx) {
    if (entityIds && entityIds.length > 0) {
      const resolved = await fetchEntitiesByIds(entityIds, {
        signal: ctx.abortSignal
      });
      const { prompt, referenceAssetIds } = injectEntities(
        text,
        resolved,
        resolved.length > 0 ? resolved.map((entity) => entity.id) : entityIds
      );
      return { ok: true, prompt, referenceAssetIds };
    }
    const entities = await fetchProjectEntities(creationProjectId(), {
      signal: ctx.abortSignal
    });
    const { prompt, referenceAssetIds } = injectEntities(text, entities);
    return { ok: true, prompt, referenceAssetIds };
  }
});
