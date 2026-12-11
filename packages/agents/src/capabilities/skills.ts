/**
 * The `skills` capability module — the user's own instruction documents.
 *
 * A skill is a name, a one-line description of when it applies, and a Markdown
 * body. The catalog of names and descriptions is rendered into every chat
 * turn's prompt (`skill-prompt.ts`), so discovery costs nothing; `load_skill`
 * is how the body reaches the model, and the other three are authoring.
 *
 * Two tiers share these names. A **user skill** is a row someone wrote and can
 * rewrite. A **system skill** ships with the build (`system-skills.ts`) and is
 * read-only: `list_skills` and `load_skill` serve both, and the three authoring
 * calls refuse a shipped name so nothing can edit or delete one. A user row that
 * already held the name predates the reservation and still wins.
 *
 * `@nodetool-ai/models` is imported inside each implementation, so loading this
 * module never opens a database.
 */

import type { ProcessingContext } from "@nodetool-ai/runtime";
import type { CapabilityExport, CapabilityModule, CapabilityRun } from "./types.js";
import { requireCapabilityMethod } from "./store-port.js";
import {
  listSkillsSpec,
  loadSkillSpec,
  createSkillSpec,
  updateSkillSpec,
  deleteSkillSpec
} from "./skills.specs.js";
import { isString } from "../utils/type-guards.js";
import {
  findSystemSkill,
  isSystemSkillName,
  loadSystemSkills
} from "../system-skills.js";

function requireUser(
  context: ProcessingContext
): { userId: string } | { error: string } {
  const userId = context.userId;
  if (!userId) return { error: "No user context; cannot access skills." };
  return { userId };
}

function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** Normalize a name the model may have typed with its leading slash. */
function skillName(value: unknown): string {
  return isString(value) ? value.trim().replace(/^\//, "").toLowerCase() : "";
}

/**
 * The refusal a shipped name earns. Immutability is the point of the tier: an
 * agent that mis-reads its own instructions must not be able to edit the
 * document those instructions came from.
 */
function reservedNameError(name: string, verb: string): string {
  return (
    `"${name}" is a system skill that ships with NodeTool and cannot be ` +
    `${verb}. Pick another name; load_skill still reads it.`
  );
}

async function findSkill(run: CapabilityRun, userId: string, name: string) {
  const getSkillByName = await requireCapabilityMethod(run, "getSkillByName");
  return getSkillByName({ userId, name });
}

// ---------------------------------------------------------------------------
// list_skills
// ---------------------------------------------------------------------------

const listSkills: CapabilityExport = {
  spec: listSkillsSpec,
  impl: async (run, params) => {
    const scope = requireUser(run.context);
    if ("error" in scope) return { success: false, error: scope.error };
    try {
      const listSkillsFn = await requireCapabilityMethod(run, "listSkills");
      const rows = await listSkillsFn({ userId: scope.userId });
      const query = isString(params.query)
        ? params.query.trim().toLowerCase()
        : "";
      const taken = new Set(rows.map((row) => row.name.toLowerCase()));
      const merged = [
        ...rows.map((row) => ({
          name: row.name,
          description: row.description,
          updated_at: row.updated_at,
          system: false
        })),
        // A shipped skill whose name a user row already holds is shadowed by
        // that row and is not listed twice.
        ...loadSystemSkills()
          .filter((skill) => !taken.has(skill.name))
          .map((skill) => ({
            name: skill.name,
            description: skill.description,
            updated_at: null,
            system: true
          }))
      ];
      const skills = query ? rankByQuery(merged, query) : merged;
      return { success: true, count: skills.length, skills };
    } catch (e) {
      return { success: false, error: errorMessage(e) };
    }
  }
};

/**
 * The skills a query finds, best match first. A query is read word by word: a
 * whole-phrase substring missed "motion graphics timeline" for a skill named
 * `motion-graphics` whose description says "on a timeline". A skill that
 * holds more of the words ranks higher; one that holds none is left out.
 */
function rankByQuery<T extends { name: string; description: string }>(
  skills: readonly T[],
  query: string
): T[] {
  const words = query.split(/[^a-z0-9]+/).filter((word) => word.length > 1);
  if (words.length === 0) return [...skills];
  return skills
    .map((skill) => {
      const text = `${skill.name} ${skill.description}`.toLowerCase();
      const score =
        words.filter((word) => text.includes(word)).length +
        (text.includes(query) ? words.length : 0);
      return { skill, score };
    })
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score)
    .map((entry) => entry.skill);
}

// ---------------------------------------------------------------------------
// load_skill
// ---------------------------------------------------------------------------

const loadSkill: CapabilityExport = {
  spec: loadSkillSpec,
  impl: async (run, params) => {
    const scope = requireUser(run.context);
    if ("error" in scope) return { success: false, error: scope.error };
    const name = skillName(params.name);
    if (!name) return { success: false, error: "name is required" };
    try {
      const skill = await findSkill(run, scope.userId, name);
      if (skill) {
        return {
          success: true,
          name: skill.name,
          description: skill.description,
          instructions: skill.content,
          system: false
        };
      }
      const shipped = findSystemSkill(name);
      if (shipped) {
        return {
          success: true,
          name: shipped.name,
          description: shipped.description,
          instructions: shipped.content,
          system: true
        };
      }
      return {
        success: false,
        error: `No skill named "${name}". Call list_skills to see what exists.`
      };
    } catch (e) {
      return { success: false, error: errorMessage(e) };
    }
  }
};

// ---------------------------------------------------------------------------
// create_skill
// ---------------------------------------------------------------------------

const createSkill: CapabilityExport = {
  spec: createSkillSpec,
  impl: async (run, params) => {
    const scope = requireUser(run.context);
    if ("error" in scope) return { success: false, error: scope.error };
    const name = skillName(params.name);
    const description = isString(params.description)
      ? params.description.trim()
      : "";
    const content = isString(params.content) ? params.content : "";
    if (!name || !description || !content.trim()) {
      return {
        success: false,
        error: "name, description and content are all required"
      };
    }
    if (isSystemSkillName(name)) {
      return { success: false, error: reservedNameError(name, "overwritten") };
    }
    try {
      if (await findSkill(run, scope.userId, name)) {
        return {
          success: false,
          error: `A skill named "${name}" already exists. Use update_skill to change it.`
        };
      }
      const createSkillFn = await requireCapabilityMethod(run, "createSkill");
      const skill = await createSkillFn({
        userId: scope.userId,
        name,
        description,
        content
      });
      return { success: true, name: skill.name, skill_id: skill.id };
    } catch (e) {
      return { success: false, error: errorMessage(e) };
    }
  }
};

// ---------------------------------------------------------------------------
// update_skill
// ---------------------------------------------------------------------------

const updateSkill: CapabilityExport = {
  spec: updateSkillSpec,
  impl: async (run, params) => {
    const scope = requireUser(run.context);
    if ("error" in scope) return { success: false, error: scope.error };
    const name = skillName(params.name);
    if (!name) return { success: false, error: "name is required" };
    try {
      const skill = await findSkill(run, scope.userId, name);
      if (!skill) {
        // A shipped name with no user row behind it is the immutable tier, and
        // says so — rather than the "no such skill" a plain lookup would give.
        if (isSystemSkillName(name)) {
          return { success: false, error: reservedNameError(name, "edited") };
        }
        return { success: false, error: `No skill named "${name}"` };
      }

      const newName = skillName(params.new_name);
      let nextName: string | undefined;
      if (newName && newName !== name) {
        if (isSystemSkillName(newName)) {
          return {
            success: false,
            error: reservedNameError(newName, "renamed over")
          };
        }
        if (await findSkill(run, scope.userId, newName)) {
          return {
            success: false,
            error: `A skill named "${newName}" already exists.`
          };
        }
        nextName = newName;
      }
      const updateSkillFn = await requireCapabilityMethod(run, "updateSkill");
      const updated = await updateSkillFn({
        userId: scope.userId,
        id: skill.id,
        ...(nextName !== undefined && { name: nextName }),
        ...(isString(params.description) && {
          description: params.description.trim()
        }),
        ...(isString(params.content) && { content: params.content })
      });
      if (!updated) {
        return { success: false, error: `No skill named "${name}"` };
      }
      return { success: true, name: updated.name, skill_id: updated.id };
    } catch (e) {
      return { success: false, error: errorMessage(e) };
    }
  }
};

// ---------------------------------------------------------------------------
// delete_skill
// ---------------------------------------------------------------------------

const deleteSkill: CapabilityExport = {
  spec: deleteSkillSpec,
  impl: async (run, params) => {
    const scope = requireUser(run.context);
    if ("error" in scope) return { success: false, error: scope.error };
    const name = skillName(params.name);
    if (!name) return { success: false, error: "name is required" };
    try {
      const skill = await findSkill(run, scope.userId, name);
      if (!skill) {
        if (isSystemSkillName(name)) {
          return { success: false, error: reservedNameError(name, "deleted") };
        }
        return { success: false, error: `No skill named "${name}"` };
      }
      const deleteSkillFn = await requireCapabilityMethod(run, "deleteSkill");
      await deleteSkillFn({ userId: scope.userId, id: skill.id });
      return { success: true, name };
    } catch (e) {
      return { success: false, error: errorMessage(e) };
    }
  }
};

/** Every skills capability, in declaration order. */
export const SKILLS_CAPABILITIES: readonly CapabilityExport[] = [
  listSkills,
  loadSkill,
  createSkill,
  updateSkill,
  deleteSkill
];

export const module: CapabilityModule = {
  module: "skills",
  exports: SKILLS_CAPABILITIES
};

export { listSkills, loadSkill, createSkill, updateSkill, deleteSkill };
