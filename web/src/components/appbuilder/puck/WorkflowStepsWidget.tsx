/**
 * One operation's run as a vertical stepper. Each step is bound to a node of
 * the operation's graph and shows the status and progress the run reports for
 * that node. Without configured steps, the widget lists the graph's
 * generative nodes in dependency order.
 */
import React, { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { CheckRoundedIcon, PriorityHighRoundedIcon } from "@nodetool-ai/ui/icons";
import {
  isOperationRunning,
  operationNodeRuns,
  operationProgress,
  type NodeRunState
} from "@nodetool-ai/app-runtime";

import {
  Box,
  Caption,
  FlexColumn,
  FlexRow,
  Label,
  Text,
  SPACING
} from "../../ui_primitives";
import type { Workflow } from "../../../stores/ApiTypes";
import useMetadataStore from "../../../stores/MetadataStore";
import { isHeavyNode } from "../../../utils/heavyNodes";
import {
  useAppRuntimeContext,
  useRuntimeSelector
} from "../runtime/AppRuntimeContext";
import "./WorkflowStepsWidget.css";

type Graph = NonNullable<Workflow["graph"]>;
type GetMetadata = ReturnType<typeof useMetadataStore.getState>["getMetadata"];

export interface WorkflowStep {
  id: string;
  title: string;
  description?: string;
}

/** A step as the widget's `steps` prop stores it. */
export interface WorkflowStepConfig {
  nodeId?: string;
  title?: string;
  description?: string;
}

export type StepState = "pending" | "running" | "done" | "failed";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

/** The nodes of a graph in dependency order. A cycle keeps its nodes last. */
const orderedNodes = (graph: Graph | undefined): Graph["nodes"] => {
  const nodes = graph?.nodes ?? [];
  const pending = new Map<string, number>(nodes.map((node) => [node.id, 0]));
  const next = new Map<string, string[]>();
  for (const edge of graph?.edges ?? []) {
    if (!pending.has(edge.source) || !pending.has(edge.target)) continue;
    pending.set(edge.target, (pending.get(edge.target) ?? 0) + 1);
    next.set(edge.source, [...(next.get(edge.source) ?? []), edge.target]);
  }
  const queue = nodes.filter((node) => pending.get(node.id) === 0);
  const ordered: typeof nodes = [];
  const byId = new Map(nodes.map((node) => [node.id, node]));
  for (let index = 0; index < queue.length; index++) {
    const node = queue[index];
    ordered.push(node);
    for (const target of next.get(node.id) ?? []) {
      const left = (pending.get(target) ?? 0) - 1;
      pending.set(target, left);
      const targetNode = byId.get(target);
      if (left === 0 && targetNode) queue.push(targetNode);
    }
  }
  const seen = new Set(ordered.map((node) => node.id));
  ordered.push(...nodes.filter((node) => !seen.has(node.id)));
  return ordered;
};

const nodeTitle = (node: Graph["nodes"][number], getMetadata: GetMetadata): string => {
  const ui = isRecord(node.ui_properties) ? node.ui_properties : {};
  const data = isRecord(node.data) ? node.data : {};
  const custom = [ui.title, data.title].find(
    (value): value is string => typeof value === "string" && value !== ""
  );
  return custom ?? getMetadata(node.type)?.title ?? node.id;
};

/**
 * The generative nodes of a graph in dependency order. A node counts when its
 * metadata marks it as a provider or model node, or it declares a model
 * property such as `language_model`.
 */
export const generativeSteps = (
  graph: Graph | undefined,
  getMetadata: GetMetadata
): WorkflowStep[] =>
  orderedNodes(graph).flatMap((node) => {
    const metadata = getMetadata(node.type);
    const hasModel = metadata?.properties?.some((property) =>
      property.type?.type?.endsWith("_model")
    );
    if (!isHeavyNode(metadata) && !hasModel) return [];
    return [{ id: node.id, title: nodeTitle(node, getMetadata) }];
  });

/**
 * The configured steps, each bound to a node of the graph. A step whose node
 * is not in the graph is dropped. A step with no title takes the node's title.
 */
export const configuredSteps = (
  config: readonly WorkflowStepConfig[] | undefined,
  graph: Graph | undefined,
  getMetadata: GetMetadata
): WorkflowStep[] => {
  const byId = new Map((graph?.nodes ?? []).map((node) => [node.id, node]));
  return (config ?? []).flatMap((step) => {
    const node = step.nodeId ? byId.get(step.nodeId) : undefined;
    if (!node) return [];
    const title = step.title?.trim() || nodeTitle(node, getMetadata);
    const description = step.description?.trim();
    return [description ? { id: node.id, title, description } : { id: node.id, title }];
  });
};

export const stepState = (run: NodeRunState | undefined): StepState => {
  if (!run) return "pending";
  if (run.error || run.status === "error" || run.status === "failed") return "failed";
  if (run.status === "completed") return "done";
  return "running";
};

const StepMarker: React.FC<{ state: StepState; index: number }> = ({ state, index }) => (
  <Box
    aria-hidden
    data-state={state}
    className="nt-ws-marker"
  >
    {state === "running" ? (
      <>
        <Box className="nt-web-workflow-steps-widget-70753b-sx-1" />
        <Box className="nt-ws-spinner" />
      </>
    ) : null}
    {state === "done" || state === "failed" ? (
      <Box
        component="span"
        className="nt-web-workflow-steps-widget-70753b-sx-2"
      >
        {state === "done" ? (
          <CheckRoundedIcon className="nt-web-workflow-steps-widget-70753b-sx-3" />
        ) : (
          <PriorityHighRoundedIcon className="nt-web-workflow-steps-widget-70753b-sx-4" />
        )}
      </Box>
    ) : (
      <Box component="span" className="nt-web-workflow-steps-widget-70753b-sx-5">
        {index + 1}
      </Box>
    )}
  </Box>
);

/** The line from one marker to the next. It fills once its step is done. */
const StepRail: React.FC<{ state: StepState }> = ({ state }) => (
  <Box aria-hidden className="nt-ws-rail">
    <Box
      data-state={state}
      className="nt-web-workflow-steps-widget-70753b-sx-6"
    />
  </Box>
);

const StepProgress: React.FC<{ value?: number }> = ({ value }) => {
  const known = value !== undefined && Number.isFinite(value);
  return (
    <Box className="nt-ws-progress-track">
      <Box
        data-known={known ? "true" : "false"}
        className="nt-ws-progress-fill"
        style={known ? { transform: `scaleX(${Math.min(1, Math.max(0, value))})` } : undefined}
      />
    </Box>
  );
};

const StepRow: React.FC<{
  step: WorkflowStep;
  index: number;
  last: boolean;
  run?: NodeRunState;
}> = ({ step, index, last, run }) => {
  const { t } = useTranslation();
  const state = stepState(run);
  const status =
    state === "done"
      ? t("workflowSteps.done")
      : state === "failed"
        ? t("workflowSteps.failed")
        : state === "running"
          ? run?.progress !== undefined
            ? `${Math.round(run.progress * 100)}%`
            : t("workflowSteps.running")
          : t("workflowSteps.waiting");
  return (
    <FlexRow
      component="li"
      gap={SPACING.lg}
      align="stretch"
      fullWidth
      data-state={state}
      style={{ animationDelay: `${index * 60}ms` }}
      className="nt-web-workflow-steps-widget-70753b-sx-7"
    >
      <FlexColumn align="center" className="nt-web-workflow-steps-widget-70753b-sx-8">
        <StepMarker state={state} index={index} />
        {last ? null : <StepRail state={state} />}
      </FlexColumn>
      <FlexColumn
        gap={SPACING.xs}
        data-last={last ? "true" : undefined}
        className="nt-ws-step-body"
      >
        <FlexRow align="center" gap={SPACING.md} fullWidth className="nt-ws-step-header">
          <Text
            size="small"
            truncate
            data-state={state}
            className="nt-web-workflow-steps-widget-70753b-sx-9"
          >
            {step.title}
          </Text>
          <Caption
            component="span"
            data-state={state}
            className="nt-web-workflow-steps-widget-70753b-sx-8 nt-ws-step-status"
          >
            {status}
          </Caption>
        </FlexRow>
        {step.description ? (
          <Caption component="span" className="nt-web-workflow-steps-widget-70753b-sx-10">
            {step.description}
          </Caption>
        ) : null}
        {state === "running" ? <StepProgress value={run?.progress} /> : null}
        {run?.error ? (
          <Caption component="span" className="nt-web-workflow-steps-widget-70753b-sx-11">
            {run.error}
          </Caption>
        ) : null}
      </FlexColumn>
    </FlexRow>
  );
};

export const WorkflowStepsWidget: React.FC<{
  id: string;
  label?: string;
  operationId?: string;
  steps?: WorkflowStepConfig[];
}> = ({ label, operationId, steps: config }) => {
  const { t } = useTranslation();
  const { getOperationGraph, scope } = useAppRuntimeContext();
  const target = operationId || scope.defaultOperationId;
  const getMetadata = useMetadataStore((state) => state.getMetadata);
  const graph = getOperationGraph(target);
  const steps = useMemo(() => {
    const chosen = configuredSteps(config, graph, getMetadata);
    return chosen.length > 0 ? chosen : generativeSteps(graph, getMetadata);
  }, [config, graph, getMetadata]);
  const runs = useRuntimeSelector((state) => operationNodeRuns(state, target));
  const running = useRuntimeSelector((state) => isOperationRunning(state, target));
  const overall = useRuntimeSelector((state) => operationProgress(state, target));
  if (steps.length === 0) {
    // A graph with no generative node still shows that it runs.
    if (!running) return null;
    return (
      <FlexColumn gap={SPACING.sm} fullWidth>
        {label ? <Label>{label}</Label> : null}
        <StepProgress value={overall} />
      </FlexColumn>
    );
  }

  const states = steps.map((step) => stepState(runs[step.id]));
  const done = states.filter((state) => state === "done").length;
  const started = states.some((state) => state !== "pending");
  const activeIndex = states.findIndex((state) => state === "running" || state === "failed");
  const current = activeIndex >= 0 ? activeIndex + 1 : Math.min(done + 1, steps.length);
  const activeProgress = runs[steps[activeIndex]?.id ?? ""]?.progress;
  const fraction =
    (done + (activeIndex >= 0 && activeProgress !== undefined ? activeProgress : 0)) / steps.length;
  const summary =
    done === steps.length
      ? t("workflowSteps.allDone", { total: steps.length })
      : t("workflowSteps.stepOf", { current, total: steps.length });

  return (
    <FlexColumn gap={SPACING.md} fullWidth>
      <FlexRow align="center" gap={SPACING.md} fullWidth>
        {label ? <Label className="nt-web-workflow-steps-widget-70753b-sx-12">{label}</Label> : <Box className="nt-web-workflow-steps-widget-70753b-sx-13" />}
        {started ? (
          <Caption component="span" aria-live="polite">
            {summary}
          </Caption>
        ) : null}
      </FlexRow>
      {started ? (
        <Box
          role="progressbar"
          aria-label={t("workflowSteps.progressLabel")}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(fraction * 100)}
          className="nt-ws-overall-track"
        >
          <Box
            data-failed={states.includes("failed") ? "true" : undefined}
            style={{ transform: `scaleX(${fraction})` }}
            className="nt-web-workflow-steps-widget-70753b-sx-14"
          />
        </Box>
      ) : null}
      <Box component="ol" className="nt-web-workflow-steps-widget-70753b-sx-15">
        {steps.map((step, index) => (
          <StepRow
            key={`${step.id}-${index}`}
            step={step}
            index={index}
            last={index === steps.length - 1}
            run={runs[step.id]}
          />
        ))}
      </Box>
    </FlexColumn>
  );
};
