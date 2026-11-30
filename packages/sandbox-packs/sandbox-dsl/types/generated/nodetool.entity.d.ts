// Built from @nodetool-ai/dsl by scripts/build.mjs — do not edit
import { Connectable, NodeWithOutputs, NodeOptions } from "../core.js";
import type { ImageRef, Entity } from "../types.js";
export type LoadEntityInputs = {
    /** The entity to load. Takes precedence over Name. */
    entity?: Connectable<Entity>;
    /** Look the entity up by name when no entity is picked. */
    name?: Connectable<string>;
    /** Narrow a name lookup to one kind. Blank matches any kind. */
    kind?: Connectable<string>;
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
export declare function loadEntity(inputs: LoadEntityInputs, options?: NodeOptions): NodeWithOutputs<LoadEntityOutputs>;
export type ListEntitiesInputs = {
    /** Only entities of this kind. Blank matches any kind. */
    kind?: Connectable<string>;
    /** Only entities carrying these tags. */
    tags?: Connectable<string[]>;
    /** Only entities whose name contains this text. */
    name_contains?: Connectable<string>;
    /** Only entities in this project. Blank searches the whole library. */
    project?: Connectable<string>;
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
export declare function listEntities(inputs: ListEntitiesInputs, options?: NodeOptions): NodeWithOutputs<ListEntitiesOutputs>;
export type CreateEntityInputs = {
    /** The reference image the entity shows. */
    image: Connectable<ImageRef>;
    /** What the entity is. */
    kind?: Connectable<string>;
    /** Display name, referenced from shot text. */
    name?: Connectable<string>;
    /** The canonical visual description pasted into every prompt naming this entity. */
    descriptor?: Connectable<string>;
    /** Longer notes, never injected into prompts. */
    description?: Connectable<string>;
    /** Tags stored on the entity for later filtering. */
    tags?: Connectable<string[]>;
    /** Provider voice id, for a character entity. */
    voice_id?: Connectable<string>;
    /** Upsert identity (a SKU, say). A re-run with the same key updates its own entity instead of adding one. */
    key?: Connectable<string>;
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
export declare function createEntity(inputs: CreateEntityInputs, options?: NodeOptions): NodeWithOutputs<CreateEntityOutputs>;
