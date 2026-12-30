/**
 * ListGeneratorBody — bespoke body for `nodetool.generators.ListGenerator`.
 *
 * The node streams a list of strings (one `item` per LLM `add_item` call). We
 * render them as a numbered, scrollable list that fills in live as items
 * arrive, with a count + running indicator. The node sets
 * `alwaysEmitOutputUpdates` so its `item` stream reaches the client even when
 * the handle is wired onward.
 *
 * Each row collapses to a one-line preview; expanding it renders the item via
 * `MarkdownRenderer`, which brings markdown formatting, a copy button, an
 * internal scrollbar, and a fullscreen overlay viewer. The row header also
 * exposes a copy button on hover so an item can be copied without expanding.
 *
 * Value resolution mirrors OutputNode: prefer the live output-stream buffer
 * (scoped to the focused job), falling back to the node's settled generation.
 * The buffer interleaves the `item` (string) and `index` (int) handles, so we
 * keep only the string items.
 */
import React, {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState
} from "react";
import { useTranslation } from "react-i18next";

import {
  CopyButton,
  FlexRow,
  LoadingSpinner
} from "../../ui_primitives";
import MarkdownRenderer from "../../../utils/MarkdownRenderer";
import { NodeOutputs } from "../../node/NodeOutputs";
import HandleColumn from "../../node/HandleColumn";
import NodeModelChips from "../../node/NodeModelChips";
import NodeProgress from "../../node/NodeProgress";
import { FormatListNumberedRoundedIcon, ChevronRightRoundedIcon } from "@nodetool-ai/ui/icons";

import useResultsStore from "../../../stores/ResultsStore";
import useWorkflowRunsStore from "../../../stores/WorkflowRunsStore";
import { useNodeGenerations } from "../../../hooks/nodes/useNodeGenerations";
import { outputOf } from "../../../utils/nodeGenerations";
import { resolveExposedInputNames } from "../../../utils/exposedInputs";
import type { BespokeBodyProps } from "./bespokeRegistry";
import { isObjectLike, isString } from "../../../utils/typePredicates";
import "./ListGeneratorBody.css";

export { LIST_GENERATOR_NODE_TYPE } from "./bespokeNodeTypes";

/** Pull a display string out of one streamed/settled value, or undefined. */
const pullString = (x: unknown): string | undefined => {
  if (isString(x)) return x;
  if (x && isObjectLike(x)) {
    const o = x as Record<string, unknown>;
    if (isString(o.item)) return o.item;
    if (isString(o.output)) return o.output;
    if (o.type === "text" && isString(o.data)) return o.data;
  }
  return undefined;
};

/** Normalize a node value into the list of item strings (drops index ints). */
const toItems = (value: unknown): string[] => {
  if (Array.isArray(value)) {
    return value
      .map(pullString)
      .filter((s): s is string => s != null);
  }
  const single = pullString(value);
  return single !== undefined ? [single] : [];
};

/** First non-empty line, stripped of markdown markers, for the collapsed row. */
const previewOf = (item: string): string => {
  const firstLine = item.split("\n").find((l) => l.trim().length > 0) ?? "";
  return firstLine
    .replace(/^\s{0,3}#{1,6}\s+/, "") // headings
    .replace(/^\s{0,3}[-*+]\s+/, "") // bullet list
    .replace(/^\s{0,3}\d+\.\s+/, "") // ordered list
    .replace(/^\s{0,3}>\s+/, "") // blockquote
    .replace(/[*_`~]/g, "") // inline emphasis / code
    .trim();
};

const ListGeneratorBodyInner: React.FC<BespokeBodyProps> = ({
  id,
  nodeType,
  nodeMetadata,
  data,
  workflowId,
  status,
  isOutputNode
}) => {
  const { t } = useTranslation();
  const isRunning = status === "running";

  // Input handles (prompt, etc.) — same set the default node body shows, so
  // edges can still attach and the inspector stays in sync.
  const inputProperties = useMemo(() => {
    const names = new Set(resolveExposedInputNames(nodeMetadata, data));
    return (nodeMetadata.properties ?? []).filter((p) => names.has(p.name));
  }, [nodeMetadata, data]);

  const focusedJob = useWorkflowRunsStore((s) => s.focusedJob[workflowId]);
  const streamBuffer = useResultsStore((s) =>
    focusedJob ? s.getOutputResult(workflowId, focusedJob, id) : undefined
  );
  const { current } = useNodeGenerations(workflowId, id);

  const items = useMemo(() => {
    if (streamBuffer !== undefined) return toItems(streamBuffer);
    // The settled generation carries the full list on the `output` handle
    // (live: stream-end frame; reloaded: persisted JSON generation).
    return current ? toItems(outputOf(current, "output")) : [];
  }, [streamBuffer, current]);

  // Accordion expand state, keyed by item index. Items start collapsed.
  const [expanded, setExpanded] = useState<ReadonlySet<number>>(
    () => new Set()
  );
  const toggle = useCallback((index: number) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });
  }, []);

  // Auto-scroll to the newest item as the stream grows.
  const scrollRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [items.length]);

  return (
    <div className="nt-list-generator-body nodrag" data-bespoke-body="ListGenerator">
      {inputProperties.length > 0 && (
        <HandleColumn id={id} properties={inputProperties} layout="stacked" />
      )}
      <div className="list-header">
        <FormatListNumberedRoundedIcon size="xs" />
        <span>
          {items.length === 0
            ? isRunning
              ? t("i18n-next80.listGenerator.generating")
              : t("i18n-next80.listGenerator.list")
            : t("i18n-next80.listGenerator.itemCount", { count: items.length })}
        </span>
        {isRunning && <LoadingSpinner inline size={14} color="inherit" />}
      </div>

      {items.length === 0 ? (
        <div className="list-empty">
          {isRunning
            ? t("i18n-next80.listGenerator.generatingItems")
            : t("i18n-next80.listGenerator.runToGenerate")}
        </div>
      ) : (
        <div ref={scrollRef} className="list-scroll nowheel">
          {items.map((item, i) => {
            const isOpen = expanded.has(i);
            return (
              <div className="list-item" key={`${i}-${item.slice(0, 24)}`}>
                <div
                  className="list-head"
                  role="button"
                  tabIndex={0}
                  aria-expanded={isOpen}
                  onClick={() => toggle(i)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      toggle(i);
                    }
                  }}
                >
                  <span className="list-index">{i + 1}</span>
                  <span className="list-preview">{previewOf(item)}</span>
                  <span
                    className="list-actions"
                    role="presentation"
                    onClick={(e) => e.stopPropagation()}
                    onKeyDown={(e) => e.stopPropagation()}
                  >
                    <CopyButton
                      value={item}
                      tooltip={t("i18n-next80.listGenerator.copyItem")}
                      buttonSize="small"
                    />
                  </span>
                  <ChevronRightRoundedIcon
                    className={`list-chevron${isOpen ? " expanded" : ""}`}
                  />
                </div>
                {isOpen && (
                  <div className="list-full">
                    <MarkdownRenderer content={item} />
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      <NodeModelChips
        id={id}
        nodeType={nodeType}
        nodeMetadata={nodeMetadata}
        data={data}
      />
      {!isOutputNode && (
        <div className="outputs-row">
          <NodeOutputs id={id} outputs={nodeMetadata.outputs} />
        </div>
      )}
      {isRunning && (
        <FlexRow>
          <NodeProgress id={id} workflowId={workflowId} />
        </FlexRow>
      )}
    </div>
  );
};

export default memo(ListGeneratorBodyInner);
