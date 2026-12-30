/**
 * The plan review's visual language, shared by the flows that show a plan
 * before anything is spent.
 *
 * Every field draws its own box at rest. The earlier rule was the opposite —
 * chrome only under the pointer or focus, on the grounds that a review is read
 * far more often than it is edited — and the complaint it produced was that the
 * screenplay "barely looks editable". A reader who cannot tell the text is
 * editable never edits it, which costs more than the quiet gained.
 *
 * Each item of the plan is bounded by a bordered card, and the column stops
 * well before the viewport so the words read as prose.
 *
 * `PlanReview` renders most flows against these; the workflow step list draws
 * its own items, because it carries per-step actions and markers a generic row
 * cannot. Both read the constants from here, so the two cannot drift apart —
 * they did, and the review looked like two different products.
 */

import "./reviewStyles.css";

/** The review reads as prose, so the column stops well before the viewport. */
export const REVIEW_CONTENT_WIDTH = 720;

/**
 * A plan whose items are grouped — a screenplay's scenes, each holding its
 * shots — puts the scene's own fields in a rail beside its shots instead of
 * above them. That needs two prose columns, not one.
 */
export const REVIEW_WIDE_WIDTH = 1180;

/**
 * The column beside a review's heading that holds its rewrite action and the
 * estimate under it. The estimate wraps here rather than running the width of
 * the page above the plan.
 */
export const REVIEW_ESTIMATE_WIDTH = 420;

/** The scene rail: wide enough for a slugline, narrow enough to stay a rail. */
export const REVIEW_RAIL_WIDTH = 300;

/** A short field keeps this column; everything else takes the rest of a line. */
export const REVIEW_COMPACT_WIDTH = 168;

/**
 * How wide a short field grows when it shares its line only with other short
 * fields. They split the line evenly rather than sitting in fixed columns with
 * their values clipped — `Product close-…` said nothing the full value did —
 * and stop here, so a line holding two of them does not stretch a take count
 * across the card.
 */
export const REVIEW_COMPACT_MAX_WIDTH = 260;

/**
 * A select is as wide as its longest value, never as wide as the line: the
 * review is up to 1180px across, and a full-width dropdown holding the word
 * `None` reads as a text field that lost its text.
 */
export const REVIEW_SELECT_WIDTH = 360;

/**
 * The width the flexible half of a shared line needs before the line is worth
 * keeping. Below it the row wraps and the fields stack, because a speaker
 * column beside a squeezed line of dialogue is unreadable — in a narrow pane,
 * at 200% zoom, or in the storyboard's scene rail.
 */
export const REVIEW_FLEX_MIN_WIDTH = 220;

/**
 * One item of the plan — a shot of a scene, a step of a workflow. The card is
 * what says where the item starts and stops; a numbered heading alone left the
 * items reading as one long column of fields.
 */
export const REVIEW_BLOCK_CLASS = "nt-setup-review-block";
export const REVIEW_SCENE_CLASS = "nt-setup-review-scene";
export const REVIEW_SCENE_RAIL_CLASS = "nt-setup-review-scene-rail";
export const REVIEW_SCENE_RAIL_CONTENT_CLASS = "nt-setup-review-scene-rail-content";
