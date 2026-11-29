// Auto-generated — do not edit manually
// Guest surface: every call bridges to the host through
// "@nodetool-ai/sandbox-nodetool/flow" — see ../guest-core.ts.

import { callNode, streamNode } from "../guest-core.js";
import type { ImageRef, Entity } from "../../types.js";

// Load Entity — nodetool.entity.LoadEntity
export type LoadEntityInputs = {
  /** The entity to load. Takes precedence over Name. */
  entity?: Entity;
  /** Look the entity up by name when no entity is picked. */
  name?: string;
  /** Narrow a name lookup to one kind. Blank matches any kind. */
  kind?: string;
};

export interface LoadEntityOutputs {
  entity: Entity;
  descriptor: string;
  name: string;
  kind: string;
  reference_image: ImageRef;
  voice_id: string;
}

/**
 * Read one entity from the library, by picker or by name.
 * entity, character, location, style, prop, library, load
 *
 * Use cases:
 * - Feed a character's descriptor into a prompt
 * - Pull an entity's reference image into a generator
 * - Look an entity up by name inside a batch
 */
export function loadEntity(inputs: LoadEntityInputs): Promise<LoadEntityOutputs> {
  return callNode<LoadEntityOutputs>("nodetool.entity.LoadEntity", inputs);
}

// List Entities — nodetool.entity.ListEntities
export type ListEntitiesInputs = {
  /** Only entities of this kind. Blank matches any kind. */
  kind?: string;
  /** Only entities carrying these tags. */
  tags?: string[];
  /** Only entities whose name contains this text. */
  name_contains?: string;
  /** Only entities in this project. Blank searches the whole library. */
  project?: string;
};

export interface ListEntitiesOutputs {
  entity: Entity;
  entities: Entity[];
}

/**
 * List entities from the library, filtered by kind, tags, name or project.
 * entity, library, list, cast, batch
 *
 * Use cases:
 * - Fan a graph out over every product in a project
 * - Collect a cast to pass into a generator
 * - Find the entities carrying one tag
 */
export function listEntities(inputs: ListEntitiesInputs): Promise<ListEntitiesOutputs> {
  return callNode<ListEntitiesOutputs>("nodetool.entity.ListEntities", inputs);
}

listEntities.stream = function (inputs: ListEntitiesInputs): AsyncIterable<Partial<ListEntitiesOutputs>> {
  return streamNode<Partial<ListEntitiesOutputs>>("nodetool.entity.ListEntities", inputs);
};

// Create Entity — nodetool.entity.CreateEntity
export type CreateEntityInputs = {
  /** The reference image the entity shows. */
  image: ImageRef;
  /** What the entity is. */
  kind?: string;
  /** Display name, referenced from shot text. */
  name?: string;
  /** The canonical visual description pasted into every prompt naming this entity. */
  descriptor?: string;
  /** Longer notes, never injected into prompts. */
  description?: string;
  /** Tags stored on the entity for later filtering. */
  tags?: string[];
  /** Provider voice id, for a character entity. */
  voice_id?: string;
  /** Upsert identity (a SKU, say). A re-run with the same key updates its own entity instead of adding one. */
  key?: string;
};

export interface CreateEntityOutputs {
  entity: Entity;
  created: boolean;
}

/**
 * Add an entity to the library, or update the one this graph made last time.
 * entity, library, create, upsert, batch
 *
 * Use cases:
 * - Turn a product photo into a reusable entity per SKU
 * - Register a generated character so later shots stay consistent
 * - Re-run a catalog import without duplicating the library
 */
export function createEntity(inputs: CreateEntityInputs): Promise<CreateEntityOutputs> {
  return callNode<CreateEntityOutputs>("nodetool.entity.CreateEntity", inputs);
}
