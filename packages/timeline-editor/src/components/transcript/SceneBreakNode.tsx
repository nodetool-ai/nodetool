/**
 * SceneBreakNode — the persistent "scene boundary" shown inline in the script.
 *
 * Scene breaks are *projected from the timeline markers* (the markers are the
 * source of truth, so a break survives the editor's reseed-from-clips). Each
 * break renders a labeled divider with a × that removes it: deleting the break
 * removes its linked marker AND merges back any clip that the scene split — the
 * inverse of the "New scene" command. A block-level {@link DecoratorNode}; its
 * text content is empty so the transcript reconcile ignores it.
 */

import React, { useCallback } from "react";
import { useTranslation } from "react-i18next";
import {
  DecoratorNode,
  $getNodeByKey,
  type NodeKey,
  type SerializedLexicalNode,
  type Spread
} from "lexical";
import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext";

import { useTimelineStoreApi } from "../../stores/TimelineInstance.js";

// ── Component ─────────────────────────────────────────────────────────────────

const SceneBreak: React.FC<{
  nodeKey: NodeKey;
  markerId: string;
  label: string;
}> = ({ nodeKey, markerId, label }) => {
  const { t } = useTranslation();
  const [editor] = useLexicalComposerContext();
  const docApi = useTimelineStoreApi();

  const remove = useCallback(() => {
    // Remove the marker AND merge back the clip it split, in one undo step.
    docApi.getState().removeScene(markerId);
    // Drop the node now; the marker-driven reseed would also remove it.
    editor.update(() => {
      $getNodeByKey(nodeKey)?.remove();
    });
  }, [docApi, markerId, editor, nodeKey]);

  return (
    <div
      className="nt-timeline-scene-break"
      contentEditable={false}
      data-testid="scene-break"
    >
      <span className="nt-timeline-scene-break-line" />
      <span className="nt-timeline-scene-break-label">{label}</span>
      <button
        type="button"
        className="nt-timeline-scene-break-del"
        data-testid="scene-break-delete"
        aria-label={t("batch2_24.sceneBreak.delete", { label })}
        onClick={remove}
      >
        ×
      </button>
      <span className="nt-timeline-scene-break-line" />
    </div>
  );
};

// ── Node ──────────────────────────────────────────────────────────────────────

export type SerializedSceneBreakNode = Spread<
  { type: "scene-break"; version: 1; markerId: string; label: string },
  SerializedLexicalNode
>;

export class SceneBreakNode extends DecoratorNode<React.ReactElement> {
  __markerId: string;
  __label: string;

  static getType(): string {
    return "scene-break";
  }

  static clone(node: SceneBreakNode): SceneBreakNode {
    return new SceneBreakNode(node.__markerId, node.__label, node.__key);
  }

  static importJSON(serialized: SerializedSceneBreakNode): SceneBreakNode {
    return $createSceneBreakNode(serialized.markerId, serialized.label);
  }

  constructor(markerId: string, label: string, key?: NodeKey) {
    super(key);
    this.__markerId = markerId;
    this.__label = label;
  }

  exportJSON(): SerializedSceneBreakNode {
    return {
      type: "scene-break",
      version: 1,
      markerId: this.__markerId,
      label: this.__label
    };
  }

  createDOM(): HTMLElement {
    return document.createElement("div");
  }

  updateDOM(): boolean {
    return false;
  }

  isInline(): boolean {
    return false;
  }

  decorate(): React.ReactElement {
    return (
      <SceneBreak
        nodeKey={this.getKey()}
        markerId={this.__markerId}
        label={this.__label}
      />
    );
  }
}

export const $createSceneBreakNode = (
  markerId: string,
  label: string
): SceneBreakNode => new SceneBreakNode(markerId, label);
