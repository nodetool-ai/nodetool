/**
 * Deterministic sharding for `nodetool harness gate --shard <index>/<total>`.
 *
 * Splits the selected selfchecks across `total` shards using Longest Processing
 * Time (LPT) scheduling on deterministic check weights so multi-workspace and
 * browser-heavy selfchecks spread across runners instead of clumping on one
 * leg. Every check is assigned to exactly one shard in 1..total, and the
 * returned slice preserves the input plan order.
 */
import type { GateCheck } from "./registry.js";

export interface GateShard {
  /** 1-based shard index (`1 <= index <= total`). */
  index: number;
  /** Total number of shards (`total >= 1`). */
  total: number;
}

export interface GateShardSummary extends GateShard {
  /** Number of checks assigned to this shard. */
  checkCount: number;
  /** Total number of selected checks across all shards. */
  totalChecks: number;
  /** Harness ids assigned to this shard, in execution order. */
  harnessIds: string[];
}

/**
 * Relative duration weights for the heaviest gate selfchecks (approximate
 * relative cost units, roughly seconds on a serial CI runner). Unlisted checks
 * fall back to a structural estimate from their command and cost tier.
 *
 * Weights only influence balance across shards; every check is assigned to
 * exactly one shard whether or not it appears here.
 */
const CHECK_WEIGHTS: Readonly<Record<string, number>> = {
  "game-flow": 720,
  "capability-suites": 480,
  "lean-server": 360,
  "native-game-cpp": 300,
  "repo-scripts": 240,
  "timeline-native-media-editing": 210,
  "run-readers": 180,
  "graph-resources": 180,
  "script-storyboard-link": 150,
  "workflow-plan": 120,
  "run-inspection-ui": 120,
  "web-chat-ui": 120,
  "web-library-ui": 120,
  "web-settings-ui": 120,
  "web-models-ui": 100,
  "web-project-files-ui": 100,
  "web-documents-ui": 100,
  "app-instance-history-ui": 100,
  "generation-recovery": 120,
  "storage-and-security": 120,
  "reliability-ring0": 120,
  "library-search": 110,
  "asset-editor-tools": 110,
  "run-traces": 100,
  "app-instance-history": 90,
  "shared-services": 90,
  "timeline-model3d": 90,
  "timeline-render": 90,
  "sketch-render": 90,
  "validate": 90,
  "app-build": 90,
  "game-perf": 90,
  "sidecar": 80,
  "triggers": 80,
  "timeline-generated-matte": 80,
  "timeline-validate": 80
};

/**
 * Parse and validate a `--shard <index>/<total>` specification.
 *
 * Accepts 1-based positive integers with `1 <= index <= total`.
 */
export function parseShardSpec(raw: string): GateShard {
  const match = /^(\d+)\/(\d+)$/.exec(raw);
  if (!match) {
    throw new Error(
      `Invalid --shard "${raw}": expected "<index>/<total>" with 1 <= index <= total.`
    );
  }
  const index = Number(match[1]);
  const total = Number(match[2]);
  if (
    !Number.isSafeInteger(index) ||
    !Number.isSafeInteger(total) ||
    total < 1 ||
    index < 1 ||
    index > total
  ) {
    throw new Error(
      `Invalid --shard "${raw}": index must be between 1 and total (got index=${index}, total=${total}).`
    );
  }
  return { index, total };
}

/**
 * Deterministic weight estimate for one selected check.
 *
 * Combines known heavy-check weights with the remaining command structure
 * (workspace invocations and chained steps) so checks pruned by `selectChecks`
 * still scale down proportionally, and unlisted checks balance cleanly.
 */
export function estimateCheckWeight(check: GateCheck): number {
  const workspaceCount = (check.command.match(/--workspace=/g) ?? []).length;
  const stepCount = check.command.split(" && ").length;
  const structural =
    (check.cost === "expensive" ? 180 : 10) +
    workspaceCount * 20 +
    Math.max(0, stepCount - 1) * 10;
  const known = CHECK_WEIGHTS[check.harnessId];
  if (known !== undefined) {
    return known + structural;
  }
  return structural;
}

/**
 * Partition `checks` into `total` balanced shards using Longest Processing
 * Time (LPT) scheduling, breaking weight ties deterministically by `harnessId`.
 * Each shard preserves the relative order of checks from `checks`.
 */
export function partitionChecks(
  checks: readonly GateCheck[],
  total: number
): GateCheck[][] {
  if (!Number.isSafeInteger(total) || total < 1) {
    throw new Error(`Shard total must be a positive integer, got ${total}.`);
  }
  if (total === 1) {
    return [[...checks]];
  }

  const indexed = checks.map((check, order) => ({
    check,
    order,
    weight: estimateCheckWeight(check)
  }));
  indexed.sort(
    (a, b) =>
      b.weight - a.weight ||
      (a.check.harnessId < b.check.harnessId
        ? -1
        : a.check.harnessId > b.check.harnessId
          ? 1
          : a.order - b.order)
  );

  const buckets = Array.from({ length: total }, () => ({
    items: [] as Array<{ check: GateCheck; order: number }>,
    load: 0
  }));

  for (const item of indexed) {
    let target = buckets[0]!;
    for (let i = 1; i < buckets.length; i++) {
      const candidate = buckets[i]!;
      if (candidate.load < target.load) {
        target = candidate;
      }
    }
    target.items.push({ check: item.check, order: item.order });
    target.load += item.weight;
  }

  return buckets.map((bucket) =>
    bucket.items
      .sort((a, b) => a.order - b.order)
      .map((entry) => entry.check)
  );
}

/** Return the checks assigned to `shard` (1-based `index` of `total`). */
export function shardChecks(
  checks: readonly GateCheck[],
  shard: GateShard
): GateCheck[] {
  if (
    !Number.isSafeInteger(shard.index) ||
    !Number.isSafeInteger(shard.total) ||
    shard.total < 1 ||
    shard.index < 1 ||
    shard.index > shard.total
  ) {
    throw new Error(
      `Invalid shard (${shard.index}/${shard.total}): expected 1 <= index <= total.`
    );
  }
  return partitionChecks(checks, shard.total)[shard.index - 1]!;
}
