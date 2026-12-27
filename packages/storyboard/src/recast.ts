/**
 * Recast a storyboard onto a new cast.
 *
 * A director approves one board. A batch then wants the same board with a
 * different product, a different actor, a different location — and wants to pay
 * only for the frames that actually changed. `recastStoryboard` is that
 * mapping: it substitutes entities, rewrites the names they are referred to by,
 * and clears the takes whose prompt moved (design §3.1).
 *
 * Pure. The node, the agent capability and the editor call this same function,
 * so a recast made headlessly matches one made in the UI.
 */

import {
  currentRenderInputs,
  entitiesForShot,
  injectEntities,
  isFullResourceId,
  isShortResourceId,
  isString,
  keyframePrompt,
  clipPromptFor,
  sceneForShot,
  sha256Hex
} from "@nodetool-ai/protocol";
import type {
  CreativeContext,
  Entity,
  ImageRef,
  ProductionReferenceBinding,
  ProductionRequirement,
  Screenplay,
  Shot
} from "@nodetool-ai/protocol";
import type { StoryboardDocument } from "./document.js";
import { boardRenderContext } from "./render-plan.js";

/** One incoming cast member, and the board entity it stands in for. */
export interface RecastCastEntry {
  entity: Entity;
  /** Board entity id or name. Absent means "infer from kind" (below). */
  replaces?: string;
}

export interface RecastInput {
  /** The template, as it is now. */
  document: StoryboardDocument;
  /**
   * The template board's row id, stamped as `templateId` on the copy. A
   * {@link StoryboardDocument} carries no id of its own, so the caller passes
   * the row's.
   */
  sourceId?: string | null;
  /** Entities on the source board, resolved. */
  boardEntities: Entity[];
  /** Incoming cast. Each replaces the board entity it targets. */
  cast: RecastCastEntry[];
  /** The copy a previous run made for this mapping, when reusing. */
  existing?: StoryboardDocument;
}

export interface RecastResult {
  /** New or re-derived copy, lineage stamped. */
  document: StoryboardDocument;
  substitutions: Array<{ from: Entity; to: Entity }>;
  /** Entities appended to the cast because they replaced nothing. */
  appended: Entity[];
  /** Shots whose rendered prompt changed and lost their takes. */
  invalidatedShotIds: string[];
  /**
   * Every other shot on the copy: its prompt is unchanged and it kept its
   * versions, or it had none to lose.
   */
  keptShotIds: string[];
  /** Shots the template no longer has; their takes on `existing` are gone. */
  droppedShotIds: string[];
  recastKey: string;
}

const trimmed = (value: string | undefined | null): string =>
  (value ?? "").trim();

const lower = (value: string | undefined | null): string =>
  trimmed(value).toLowerCase();

// ---------------------------------------------------------------------------
// Targeting
// ---------------------------------------------------------------------------

/** A document that may carry the row's `timeline_id` column through passthrough. */
type DocumentWithTimelineRow = StoryboardDocument & { timeline_id?: unknown };

interface EntitySubstitution {
  from: Entity;
  to: Entity;
}

interface ResolvedTargets {
  substitutions: EntitySubstitution[];
  appended: Entity[];
}

/**
 * Which board entity each cast entry stands in for.
 *
 * Two passes, so the answer does not depend on the order the cast arrives in:
 * every explicit `replaces` claims its target first, then a kind with exactly
 * one unclaimed board entity and exactly one un-targeted cast entry pairs up.
 * Anything else — two candidates, none, or two applicants for one seat — is an
 * append, and renames nothing.
 */
function resolveExplicitTarget(
  boardEntities: readonly Entity[],
  wanted: string
): Entity | undefined {
  const exact = boardEntities.find((e) => e.id === wanted);
  if (exact) return exact;
  if (isShortResourceId(wanted)) {
    const matches = boardEntities.filter(
      (e) => isFullResourceId(e.id) && e.id.startsWith(wanted) // key-boundary-ok: wanted is an exact 12-char short id and more than one match is refused below.
    );
    if (matches.length > 1) {
      throw new Error(
        `Entity id prefix "${wanted}" matches more than one board entity; pass the full id.`
      );
    }
    if (matches.length === 1) {
      return matches[0];
    }
  }
  return boardEntities.find((e) => lower(e.name) === wanted.toLowerCase());
}

function resolveTargets(
  boardEntities: readonly Entity[],
  cast: readonly RecastCastEntry[]
): ResolvedTargets {
  const claimed = new Set<string>();
  const targetOf = new Map<RecastCastEntry, Entity>();

  for (const entry of cast) {
    const wanted = trimmed(entry.replaces);
    if (!wanted) continue;
    const match = resolveExplicitTarget(boardEntities, wanted);
    if (!match || claimed.has(match.id)) continue;
    claimed.add(match.id);
    targetOf.set(entry, match);
  }

  const implicit = cast.filter(
    (entry) => !targetOf.has(entry) && !trimmed(entry.replaces)
  );
  const kinds = new Set(implicit.map((entry) => entry.entity.kind));
  for (const kind of kinds) {
    const seats = boardEntities.filter(
      (e) => e.kind === kind && !claimed.has(e.id)
    );
    const applicants = implicit.filter((entry) => entry.entity.kind === kind);
    if (seats.length !== 1 || applicants.length !== 1) continue;
    claimed.add(seats[0].id);
    targetOf.set(applicants[0], seats[0]);
  }

  const substitutions: EntitySubstitution[] = [];
  const appended: Entity[] = [];
  for (const entry of cast) {
    const target = targetOf.get(entry);
    if (target) {
      substitutions.push({ from: target, to: entry.entity });
    } else {
      appended.push(entry.entity);
    }
  }
  return { substitutions, appended };
}

/**
 * The mapping, canonically: `<source>><dest>` per substitution, `+<dest>` per
 * append, sorted and joined. Input order does not matter, role assignment does,
 * so A→X,B→Y and A→Y,B→X are two keys and therefore two copies.
 */
export function recastKeyFor(
  substitutions: ReadonlyArray<{ from: Entity; to: Entity }>,
  appended: readonly Entity[]
): string {
  return [
    ...substitutions.map((s) => `${s.from.id}>${s.to.id}`),
    ...appended.map((e) => `+${e.id}`)
  ]
    .sort()
    .join(",");
}

// ---------------------------------------------------------------------------
// Renaming
// ---------------------------------------------------------------------------

const escapeRegExp = (value: string): string =>
  value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * A whole-word, case-insensitive replacer for every renamed entity at once.
 *
 * One pass with alternation, longest name first, so a chain (A→B, B→C) cannot
 * carry A all the way to C. The boundaries are lookarounds rather than `\b`:
 * `\b` is defined against ASCII word characters, so it neither holds for a name
 * that ends in an accent nor stops "Nova" from matching inside "Novak" when the
 * name itself ends in punctuation. Null when nothing is renamed.
 */
function buildRenamer(
  renames: ReadonlyMap<string, string>
): ((text: string) => string) | null {
  const names = [...renames.keys()].sort((a, b) => b.length - a.length);
  if (names.length === 0) return null;
  const pattern = new RegExp(
    `(?<![\\p{L}\\p{N}_])(${names.map(escapeRegExp).join("|")})(?![\\p{L}\\p{N}_])`,
    "giu"
  );
  return (text: string) =>
    text.replace(pattern, (match) => renames.get(match.toLowerCase()) ?? match);
}

const renameField = (
  value: string | undefined,
  rename: ((text: string) => string) | null
): string | undefined =>
  value === undefined || rename === null ? value : rename(value);

const remapIds = (
  ids: readonly string[] | undefined,
  idMap: ReadonlyMap<string, string>,
  append: readonly string[] = []
): string[] | undefined => {
  if (ids === undefined) return undefined;
  const out: string[] = [];
  for (const id of [...ids, ...append]) {
    const mapped = idMap.get(id) ?? id;
    if (!out.includes(mapped)) out.push(mapped);
  }
  return out;
};

function imageAssetId(image: ImageRef): string | undefined {
  if (image.asset_id) {
    return image.asset_id;
  }
  if (!image.uri?.startsWith("asset://")) {
    return undefined;
  }
  const locator = image.uri.slice("asset://".length);
  const extension = locator.lastIndexOf(".");
  return extension > 0 ? locator.slice(0, extension) : locator || undefined;
}

function entityReferenceAssetIds(entity: Entity): string[] {
  return (entity.reference_images ?? [])
    .map(imageAssetId)
    .filter((id): id is string => isString(id) && id.length > 0);
}

interface ReferenceBindingRemapper {
  subByEntityId: ReadonlyMap<string, EntitySubstitution>;
  subByAssetId: ReadonlyMap<
    string,
    { sub: EntitySubstitution; index: number } | null
  >;
}

function buildReferenceBindingRemapper(
  substitutions: readonly EntitySubstitution[]
): ReferenceBindingRemapper {
  const subByEntityId = new Map<string, EntitySubstitution>();
  const subByAssetId = new Map<
    string,
    { sub: EntitySubstitution; index: number } | null
  >();
  for (const sub of substitutions) {
    subByEntityId.set(sub.from.id, sub);
    const fromAssets = entityReferenceAssetIds(sub.from);
    for (const [index, assetId] of fromAssets.entries()) {
      const existing = subByAssetId.get(assetId);
      if (existing === undefined) {
        subByAssetId.set(assetId, { sub, index });
      } else if (existing !== null && existing.sub.from.id !== sub.from.id) {
        subByAssetId.set(assetId, null);
      }
    }
  }
  return { subByEntityId, subByAssetId };
}

function remapReferenceBindings(
  bindings: readonly ProductionReferenceBinding[] | undefined,
  remapper: ReferenceBindingRemapper,
  rename: ((text: string) => string) | null
): ProductionReferenceBinding[] | undefined {
  if (bindings === undefined) return undefined;
  const out: ProductionReferenceBinding[] = [];
  for (const binding of bindings) {
    const label = renameField(binding.label, rename);
    if (binding.entity_id !== undefined) {
      const sub = remapper.subByEntityId.get(binding.entity_id);
      if (sub) {
        const fromAssets = entityReferenceAssetIds(sub.from);
        const toAssets = entityReferenceAssetIds(sub.to);
        const fromIndex = fromAssets.indexOf(binding.asset_id);
        if (toAssets.length > 0) {
          const nextAssetId =
            (fromIndex >= 0 ? toAssets[fromIndex] : undefined) ?? toAssets[0];
          const nextBinding: ProductionReferenceBinding = {
            ...binding,
            entity_id: sub.to.id,
            asset_id: nextAssetId
          };
          if (label !== undefined) nextBinding.label = label;
          out.push(nextBinding);
        } else if (fromIndex === -1) {
          const nextBinding: ProductionReferenceBinding = {
            ...binding,
            entity_id: sub.to.id
          };
          if (label !== undefined) nextBinding.label = label;
          out.push(nextBinding);
        }
        continue;
      }
    } else {
      const assetMatch = remapper.subByAssetId.get(binding.asset_id);
      if (assetMatch) {
        const toAssets = entityReferenceAssetIds(assetMatch.sub.to);
        if (toAssets.length > 0) {
          const nextAssetId = toAssets[assetMatch.index] ?? toAssets[0];
          const nextBinding: ProductionReferenceBinding = {
            ...binding,
            asset_id: nextAssetId
          };
          if (label !== undefined) nextBinding.label = label;
          out.push(nextBinding);
        }
        continue;
      }
    }
    const nextBinding: ProductionReferenceBinding = { ...binding };
    if (label !== undefined) nextBinding.label = label;
    out.push(nextBinding);
  }
  return out;
}

function deriveProduction(
  production: ProductionRequirement | undefined,
  rename: ((text: string) => string) | null,
  remapper: ReferenceBindingRemapper
): ProductionRequirement | undefined {
  if (!production) return production;
  const next: ProductionRequirement = { ...production };
  const localDirection = renameField(production.local_direction, rename);
  if (localDirection !== undefined) next.local_direction = localDirection;
  const bindings = remapReferenceBindings(
    production.reference_bindings,
    remapper,
    rename
  );
  if (bindings !== undefined) next.reference_bindings = bindings;
  return next;
}

function deriveCreativeContext(
  creativeContext: CreativeContext | undefined,
  rename: ((text: string) => string) | null,
  remapper: ReferenceBindingRemapper
): CreativeContext | undefined {
  if (!creativeContext || creativeContext.reference_bindings === undefined) {
    return creativeContext;
  }
  return {
    ...creativeContext,
    reference_bindings: remapReferenceBindings(
      creativeContext.reference_bindings,
      remapper,
      rename
    )
  };
}

/** The template shot as it reads for the new cast: names rewritten, ids remapped. */
function deriveShot(
  shot: Shot,
  rename: ((text: string) => string) | null,
  idMap: ReadonlyMap<string, string>,
  remapper: ReferenceBindingRemapper
): Shot {
  const next: Shot = {
    ...shot,
    action: renameField(shot.action, rename) ?? shot.action
  };
  const slug = renameField(shot.slug, rename);
  if (slug !== undefined) next.slug = slug;
  const motion = renameField(shot.motion, rename);
  if (motion !== undefined) next.motion = motion;
  const dialogue = renameField(shot.dialogue, rename);
  if (dialogue !== undefined) next.dialogue = dialogue;
  const narration = renameField(shot.narration, rename);
  if (narration !== undefined) next.narration = narration;
  const entityIds = remapIds(shot.entity_ids, idMap);
  if (entityIds !== undefined) next.entity_ids = entityIds;
  if (shot.location_id) {
    next.location_id = idMap.get(shot.location_id) ?? shot.location_id;
  }
  const production = deriveProduction(shot.production, rename, remapper);
  if (production !== undefined) next.production = production;
  return next;
}

function deriveScreenplay(
  screenplay: Screenplay | null,
  shots: Shot[],
  rename: ((text: string) => string) | null,
  idMap: ReadonlyMap<string, string>,
  appendedIds: readonly string[]
): Screenplay | null {
  if (!screenplay) return null;
  const next: Screenplay = {
    ...screenplay,
    shots,
    title: renameField(screenplay.title, rename) ?? screenplay.title
  };
  const narration = renameField(screenplay.narration, rename);
  if (narration !== undefined) next.narration = narration;
  const logline = renameField(screenplay.logline, rename);
  if (logline !== undefined) next.logline = logline;
  const entityIds = remapIds(screenplay.entity_ids, idMap, appendedIds);
  if (entityIds !== undefined) next.entity_ids = entityIds;
  return next;
}

// ---------------------------------------------------------------------------
// Invalidation
// ---------------------------------------------------------------------------

/** The two prompts a shot renders from, hashed with the cast seasoned in. */
interface ShotPromptHashes {
  keyframe: string;
  clip: string;
}

const injectedPrompt = (
  prompt: string,
  shot: Shot,
  entities: readonly Entity[]
): string => {
  const applied = entitiesForShot(shot, [...entities]);
  return injectEntities(
    prompt,
    applied,
    applied.map((e) => e.id)
  ).prompt;
};

function productionReferenceAssetIds(
  shot: Shot,
  doc: StoryboardDocument
): string[] {
  return [
    ...(doc.creative_context?.reference_bindings ?? []),
    ...(shot.production?.reference_bindings ?? [])
  ]
    .map((binding) => binding.asset_id.trim())
    .filter((id) => id.length > 0);
}

/**
 * What this shot would render from, on this board, with this cast.
 *
 * The composition is the render path's own (`keyframePrompt`, `clipPromptFor`)
 * plus `injectEntities`, and the digest is `sha256Hex`, the one that writes
 * `RenderInputs.prompt_hash`. Two of these are compared against
 * each other, which is what makes a descriptor edit visible: the stored record
 * hashes the composed prompt *before* injection, so it does not cover one.
 */
function promptHashes(
  shot: Shot,
  doc: StoryboardDocument,
  entities: readonly Entity[]
): ShotPromptHashes {
  const context = {
    scene: sceneForShot(shot, doc.screenplay?.scenes),
    style: doc.style
  };
  const clipText = [
    clipPromptFor(shot, context),
    shot.production?.local_direction
  ]
    .filter((value): value is string => Boolean(value?.trim()))
    .join("\n\n");
  const injectedClip = injectedPrompt(clipText, shot, entities);
  const clipBindings = productionReferenceAssetIds(shot, doc);
  return {
    keyframe: sha256Hex(
      injectedPrompt(keyframePrompt(shot, context), shot, entities)
    ),
    clip: sha256Hex(JSON.stringify([injectedClip, clipBindings]))
  };
}

/** The render record the render path recorded for the take this shot carries. */
const recordedRenderInputs = (
  shot: Shot,
  kind: "keyframe" | "clip"
): NonNullable<Shot["keyframe"]>["render_inputs"] =>
  (kind === "keyframe" ? shot.keyframe : shot.clip)?.render_inputs;

/**
 * The hash the render path would record for this shot on this board.
 *
 * `currentRenderInputs` is the function that writes the record, so the two
 * sides of the comparison are produced by the same code — a change to what the
 * record hashes moves both at once and cannot silently stop matching.
 */
const currentPromptHash = (
  shot: Shot,
  doc: StoryboardDocument,
  entities: readonly Entity[],
  kind: "keyframe" | "clip"
): string =>
  currentRenderInputs(shot, boardRenderContext(doc, entities), kind)
    .prompt_hash;

function sameStringList(
  left: readonly string[],
  right: readonly string[]
): boolean {
  return (
    left.length === right.length &&
    left.every((value, index) => value === right[index])
  );
}

function hasClipReferenceBindingDrift(
  recordedRefIds: readonly string[] | undefined,
  previous: Shot,
  existingDoc: StoryboardDocument,
  carried: Shot,
  copy: StoryboardDocument,
  castEntities: readonly Entity[]
): boolean {
  const previousBindings = productionReferenceAssetIds(previous, existingDoc);
  const currentBindings = productionReferenceAssetIds(carried, copy);
  if (previousBindings.length === 0 && currentBindings.length === 0) {
    return false;
  }
  const applied = entitiesForShot(carried, [...castEntities]);
  const shotBoard = {
    ...boardRenderContext(copy, castEntities),
    reference_asset_ids: applied.flatMap(entityReferenceAssetIds)
  };
  const expectedRefIds =
    currentRenderInputs(carried, shotBoard, "clip").reference_asset_ids ?? [];
  return !sameStringList(recordedRefIds ?? [], expectedRefIds);
}

/** The status a shot with these takes sits at. */
const statusFor = (shot: Shot): Shot["status"] => {
  if (shot.clip || shot.covered_by) return "rendered";
  if (shot.keyframe) return "keyframe_ready";
  return "planned";
};

/** Whether the shot has anything of this kind that an invalidation could take. */
const hasTake = (shot: Shot, kind: "keyframe" | "clip"): boolean =>
  kind === "keyframe"
    ? !!shot.keyframe || !!shot.keyframe_versions?.length
    : !!shot.clip || !!shot.clip_versions?.length || !!shot.covered_by;

interface InvalidationResult {
  shot: Shot;
  invalidated: boolean;
}

/**
 * Carry the takes a shot is entitled to keep, and say whether any were dropped.
 *
 * `keyframe` moving takes the clip with it — a keyframe-mode clip animates the
 * still that no longer exists, and both prompts are built from `action`. `clip`
 * moving on its own (a `motion` edit) leaves the still alone. A kind the shot
 * has no take of is not asked about: there is nothing to lose, so the shot is
 * not reported as invalidated for it.
 */
function applyInvalidation(
  shot: Shot,
  moved: (kind: "keyframe" | "clip") => boolean
): InvalidationResult {
  const keyframeMoved = hasTake(shot, "keyframe") && moved("keyframe");
  const clipMoved =
    hasTake(shot, "clip") && (keyframeMoved || moved("clip"));
  if (!keyframeMoved && !clipMoved) {
    return { shot, invalidated: false };
  }
  const next: Shot = { ...shot };
  if (keyframeMoved) {
    delete next.keyframe;
    delete next.keyframe_versions;
  }
  if (clipMoved) {
    delete next.clip;
    delete next.clip_versions;
    delete next.covered_by;
  }
  next.status = statusFor(next);
  return { shot: next, invalidated: true };
}

/** The render state one shot carries: what a reused copy hands to its successor. */
const takesOf = (shot: Shot): Partial<Shot> => ({
  keyframe: shot.keyframe,
  keyframe_versions: shot.keyframe_versions,
  clip: shot.clip,
  clip_versions: shot.clip_versions,
  covered_by: shot.covered_by,
  status: shot.status
});

/** Apply `takes` to `shot`, dropping the keys the donor did not have. */
function withTakes(shot: Shot, takes: Partial<Shot>): Shot {
  const next: Shot = { ...shot };
  for (const key of [
    "keyframe",
    "keyframe_versions",
    "clip",
    "clip_versions",
    "covered_by"
  ] as const) {
    const value = takes[key];
    if (value === undefined || value === null) {
      delete next[key];
    } else {
      Object.assign(next, { [key]: value });
    }
  }
  next.status = takes.status ?? statusFor(next);
  return next;
}

// ---------------------------------------------------------------------------
// Recast
// ---------------------------------------------------------------------------

/**
 * Derive a copy of `document` for a new cast.
 *
 * With `existing` set the derivation still runs from the *current* template and
 * the *current* cast — there is no shortcut keyed on a fingerprint. The copy is
 * then merged onto the previous one by shot id, and the prompt-hash rule
 * decides which of the carried takes survive.
 *
 * A carried take is measured against the prompt that actually produced it: the
 * `render_inputs.prompt_hash` the render wrote, compared with the hash the
 * render path would write for the derived shot now. So a hand edit made on the
 * copy after it rendered does not cost a re-render, and a template edit does.
 * A take with no record — an upload, a flip, a legacy version — has no such
 * witness, so it falls back to the injected-prompt comparison above.
 *
 * One case is out of reach on a reused copy: a destination entity whose
 * *descriptor* changed between two reuses, under the same id and the same name.
 * `RenderInputs.prompt_hash` hashes the composed prompt *before* entities are
 * injected (`promptHashFor` in protocol's `render-record.ts`), so the record
 * does not cover a descriptor, and the previous run's descriptors are not among
 * this function's inputs either. A fresh recast (no `existing`) does see it,
 * because there both sides are injected prompts over known entities. Closing it
 * on the reuse path means making the render record hash the injected prompt,
 * which would re-stale every version already on every board.
 */
export function recastStoryboard(input: RecastInput): RecastResult {
  const { document, boardEntities, cast, existing } = input;
  const { substitutions, appended } = resolveTargets(boardEntities, cast);

  const idMap = new Map(substitutions.map((s) => [s.from.id, s.to.id]));
  const renames = new Map<string, string>();
  for (const { from, to } of substitutions) {
    const oldName = trimmed(from.name);
    const newName = trimmed(to.name);
    if (oldName && newName && oldName.toLowerCase() !== newName.toLowerCase()) {
      renames.set(oldName.toLowerCase(), newName);
    }
  }
  const rename = buildRenamer(renames);

  const appendedIds = appended.map((e) => e.id);
  const entityIds = remapIds(document.entityIds ?? [], idMap, appendedIds) ?? [];
  const castEntities: Entity[] = [
    ...boardEntities.map((e) => {
      const replacement = substitutions.find((s) => s.from.id === e.id);
      return replacement ? replacement.to : e;
    }),
    ...appended
  ];

  const remapper = buildReferenceBindingRemapper(substitutions);
  const derived = document.shots.map((shot) =>
    deriveShot(shot, rename, idMap, remapper)
  );
  const creativeContext = deriveCreativeContext(
    document.creative_context,
    rename,
    remapper
  );
  const copy: DocumentWithTimelineRow = {
    ...document,
    ...(creativeContext !== undefined && { creative_context: creativeContext }),
    shots: derived,
    entityIds,
    screenplay: deriveScreenplay(
      document.screenplay,
      derived,
      rename,
      idMap,
      appendedIds
    ),
    templateId: input.sourceId ?? document.templateId ?? null,
    recastKey: recastKeyFor(substitutions, appended)
  };
  // The approved cut belongs to the board it was assembled for; a copy earns
  // its own. The row's `timeline_id` is a column, but a document that carried
  // one through passthrough must not take it along.
  delete copy.timeline_id;

  const existingDoc = existing ?? document;
  const existingById = new Map(
    (existing?.shots ?? []).map((shot) => [shot.id, shot])
  );
  const invalidatedSet = new Set<string>();

  const settledShots = copy.shots.map((shot, index) => {
    const template = document.shots[index];
    const previous = existingById.get(shot.id);
    // What produced the takes this shot carries: the previous copy when there
    // is one, else the template the copy inherited them from.
    const carried = previous ? withTakes(shot, takesOf(previous)) : shot;
    // The injected pair, which is the only comparison that sees a descriptor.
    // On a reuse it is the fallback: the previous run's entities are not inputs
    // to this function, so `previous` can only be seasoned with the current
    // cast, and the record below is the better witness where one exists.
    const before = previous
      ? promptHashes(previous, existingDoc, castEntities)
      : promptHashes(template, document, boardEntities);
    const after = promptHashes(carried, copy, castEntities);
    const moved = (kind: "keyframe" | "clip"): boolean => {
      const recorded = previous
        ? recordedRenderInputs(carried, kind)
        : undefined;
      if (recorded !== undefined) {
        if (
          recorded.prompt_hash !==
          currentPromptHash(carried, copy, castEntities, kind)
        ) {
          return true;
        }
        if (
          kind === "clip" &&
          previous &&
          hasClipReferenceBindingDrift(
            recorded.reference_asset_ids,
            previous,
            existingDoc,
            carried,
            copy,
            castEntities
          )
        ) {
          return true;
        }
        return false;
      }
      return before[kind] !== after[kind];
    };
    const { shot: settled, invalidated } = applyInvalidation(carried, moved);
    if (invalidated) {
      invalidatedSet.add(settled.id);
    }
    return settled;
  });

  // Coverage pointing at a shot that lost its clip or was dropped from the
  // template would leave a follower reading as rendered with nothing to play.
  const ownersWithClip = new Set(
    settledShots.filter((shot) => Boolean(shot.clip)).map((shot) => shot.id)
  );
  copy.shots = settledShots.map((shot) => {
    if (
      !shot.covered_by ||
      (ownersWithClip.has(shot.covered_by.shot_id) &&
        shot.covered_by.shot_id !== shot.id)
    ) {
      return shot;
    }
    const next: Shot = { ...shot };
    delete next.covered_by;
    next.status = statusFor(next);
    invalidatedSet.add(next.id);
    return next;
  });

  const invalidatedShotIds: string[] = [];
  const keptShotIds: string[] = [];
  for (const shot of copy.shots) {
    (invalidatedSet.has(shot.id) ? invalidatedShotIds : keptShotIds).push(
      shot.id
    );
  }
  if (copy.screenplay) {
    copy.screenplay = { ...copy.screenplay, shots: copy.shots };
  }

  const liveIds = new Set(copy.shots.map((shot) => shot.id));
  const droppedShotIds = (existing?.shots ?? [])
    .map((shot) => shot.id)
    .filter((id) => !liveIds.has(id));

  return {
    document: copy,
    substitutions,
    appended,
    invalidatedShotIds,
    keptShotIds,
    droppedShotIds,
    recastKey: copy.recastKey ?? ""
  };
}
