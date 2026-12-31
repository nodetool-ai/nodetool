/**
 * SlashCommandNode — the inline "/" command affordance in the transcript.
 *
 * Typing "/" inserts this node: a boxed "/" chip followed by a query input and a
 * filtered command menu (Descript-style). It disambiguates *issuing a command*
 * from *typing transcript words* — the chip + accent-colored query make the
 * command mode visible. The node is a self-contained {@link DecoratorNode}: its
 * input is an ordinary `<input>`, independently focusable even while the script
 * editor is read-only (Script mode), so the same affordance works in both modes.
 *
 * Running a command removes the node; Escape / blur / Backspace-on-empty cancels.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  DecoratorNode,
  $getNodeByKey,
  type NodeKey,
  type SerializedLexicalNode
} from "lexical";
import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext";

import {
  useTimelineStoreApi,
  useTimelinePlaybackStoreApi
} from "../../stores/TimelineInstance.js";
import type { TimelineStoreApi } from "../../stores/TimelineStore.js";
import type { TimelinePlaybackStoreApi } from "../../stores/TimelinePlaybackStore.js";

// ── Commands ──────────────────────────────────────────────────────────────────

interface SlashCommand {
  id: string;
  labelKey: string;
  hintKey: string;
  run: (doc: TimelineStoreApi, playback: TimelinePlaybackStoreApi, sceneLabel: string) => void;
}

const COMMANDS: SlashCommand[] = [
  {
    id: "scene",
    labelKey: "batch2_24.slashCommand.newScene",
    hintKey: "batch2_24.slashCommand.newSceneHint",
    run: (doc, playback, sceneLabel) => {
      const { currentTimeMs } = playback.getState();
      const { addScene, markers } = doc.getState();
      // Marker + split-all-at-playhead in one undo step.
      addScene(currentTimeMs, `${sceneLabel} ${markers.length + 1}`);
    }
  }
];

// ── Component ─────────────────────────────────────────────────────────────────

const SlashCommandMenu: React.FC<{ nodeKey: NodeKey }> = ({ nodeKey }) => {
  const { t } = useTranslation();
  const [editor] = useLexicalComposerContext();
  const docApi = useTimelineStoreApi();
  const playbackApi = useTimelinePlaybackStoreApi();
  const inputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);

  const matches = useMemo(
    () =>
      COMMANDS.filter((c) =>
        t(c.labelKey).toLowerCase().includes(query.trim().toLowerCase())
      ),
    [query, t]
  );

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const remove = useCallback(() => {
    editor.update(() => {
      $getNodeByKey(nodeKey)?.remove();
    });
  }, [editor, nodeKey]);

  const run = useCallback(
    (cmd: SlashCommand) => {
      cmd.run(docApi, playbackApi, t("batch2_24.slashCommand.sceneLabel"));
      remove();
    },
    [docApi, playbackApi, remove, t]
  );

  const onKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLInputElement>) => {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setActive((a) => Math.min(a + 1, matches.length - 1));
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        setActive((a) => Math.max(a - 1, 0));
      } else if (e.key === "Enter") {
        e.preventDefault();
        if (matches[active]) run(matches[active]);
      } else if (e.key === "Escape" || (e.key === "Backspace" && query === "")) {
        e.preventDefault();
        remove();
      }
    },
    [matches, active, query, run, remove]
  );

  return (
    <span
      className="nt-timeline-slash-host"
      contentEditable={false}
      data-testid="slash-command"
    >
      <span className="nt-timeline-slash-chip">/</span>
      <input
        ref={inputRef}
        className="nt-timeline-slash-input"
        value={query}
        spellCheck={false}
        aria-label={t("batch2_24.slashCommand.inputLabel")}
        onChange={(e) => {
          setQuery(e.target.value);
          setActive(0);
        }}
        onKeyDown={onKeyDown}
        onBlur={remove}
      />
      <ul className="nt-timeline-slash-menu">
        {matches.length === 0 ? (
          <li className="nt-timeline-slash-empty">
            {t("batch2_24.slashCommand.empty")}
          </li>
        ) : (
          matches.map((c, i) => (
            <li
              key={c.id}
              className={`nt-timeline-slash-item${i === active ? " is-active" : ""}`}
              data-testid={`slash-item-${c.id}`}
              // mousedown + preventDefault keeps the input focused so its blur
              // (which cancels) doesn't fire before the command runs.
              onMouseDown={(e) => {
                e.preventDefault();
                run(c);
              }}
              onMouseEnter={() => setActive(i)}
            >
              <span className="nt-timeline-slash-cmd-label">{t(c.labelKey)}</span>
              <span className="nt-timeline-slash-cmd-hint">{t(c.hintKey)}</span>
            </li>
          ))
        )}
      </ul>
    </span>
  );
};

// ── Node ──────────────────────────────────────────────────────────────────────

export type SerializedSlashCommandNode = SerializedLexicalNode & {
  type: "slash-command";
  version: 1;
};

export class SlashCommandNode extends DecoratorNode<React.ReactElement> {
  static getType(): string {
    return "slash-command";
  }

  static clone(node: SlashCommandNode): SlashCommandNode {
    return new SlashCommandNode(node.__key);
  }

  static importJSON(): SlashCommandNode {
    return $createSlashCommandNode();
  }

  exportJSON(): SerializedSlashCommandNode {
    return { type: "slash-command", version: 1 };
  }

  createDOM(): HTMLElement {
    const span = document.createElement("span");
    span.className = "slash-command-host";
    return span;
  }

  updateDOM(): boolean {
    return false;
  }

  isInline(): boolean {
    return true;
  }

  isKeyboardSelectable(): boolean {
    return false;
  }

  decorate(): React.ReactElement {
    return <SlashCommandMenu nodeKey={this.getKey()} />;
  }
}

export const $createSlashCommandNode = (): SlashCommandNode =>
  new SlashCommandNode();
