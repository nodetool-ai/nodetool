import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { AutoAwesomeOutlinedIcon, ChatBubbleOutlineIcon, UndoIcon } from "@nodetool-ai/ui/icons";
import type { AnyGameDocument as GameDocument } from "@nodetool-ai/protocol";
import { applyAnyGameOps as applyGameOps, type AnyGameDocumentOp as GameDocumentOp } from "@nodetool-ai/game-runtime";

import { trpc, trpcClient } from "../../../../trpc/client";
import { mergeByUnits } from "../../../../stores/documentMerge";
import { useConflictStore } from "../../../../stores/ConflictStore";
import { diffAnyGameDocuments as diffGameDocuments } from "../../../../stores/game/diffAnyGameDocuments";
import { getGameDraftStore } from "../../../../stores/game/GameDraftStore";
import { acceptServerAnyGameUnit as acceptServerGameUnit, anyGameMergeAdapter as gameMergeAdapter } from "../../../../stores/game/anyMerge";
import { Caption, FlexColumn, FlexRow, Label, SPACING, Text, ToolbarIconButton } from "../../../ui_primitives";
import ErrorBanner from "../../../support/ErrorBanner";
import "./GameChanges.css";

interface GameChangesProps {
  gameId: string;
  document: GameDocument;
  onOps: (ops: GameDocumentOp[]) => void;
  onHover: (ids: string[]) => void;
  onFocusMessage: (threadId: string, messageId: string) => void;
}

export default function GameChanges({ gameId, document, onOps, onHover, onFocusMessage }: GameChangesProps) {
  const { t } = useTranslation();
  const { data: changes } = trpc.games.draftChanges.useQuery({ id: gameId }, { staleTime: 5_000 });
  const [undoing, setUndoing] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const groups = useMemo(() => {
    if (!changes) return [];
    const result: { id: string; threadId: string | null; messageId: string | null; summary: string[]; entityIds: string[]; ops: GameDocumentOp[] }[] = [];
    for (const change of [...changes].reverse()) {
      if (change.actor !== "agent") continue;
      const previous = result[result.length - 1];
      if (previous && change.messageId && previous.messageId === change.messageId) {
        previous.summary.push(change.summary);
        previous.entityIds.push(...change.affectedEntityIds);
        previous.ops.push(...change.ops);
      } else {
        result.push({ id: change.id, threadId: change.threadId, messageId: change.messageId, summary: [change.summary],
          entityIds: [...change.affectedEntityIds], ops: [...change.ops] });
      }
    }
    return result.reverse();
  }, [changes]);

  const undo = async (group: typeof groups[number]) => {
    setUndoing(group.id);
    try {
      const before = await trpcClient.games.draftBeforeChange.query({ id: gameId, changeId: group.id });
      const after = applyGameOps(before, group.ops);
      const current = getGameDraftStore(gameId).getState().document ?? document;
      const result = mergeByUnits(after, current, before, gameMergeAdapter(document), { mergeWithoutOps: true });
      onOps(diffGameDocuments(current, result.doc));
      useConflictStore.getState().addConflicts(`game:${gameId}`, result.conflicts, {
        onAccept: (unitId) => {
          const conflict = result.conflicts.find((entry) => entry.unit.id === unitId);
          if (!conflict) return;
          const latest = getGameDraftStore(gameId).getState().document;
          if (!latest) return;
          const accepted = acceptServerGameUnit(latest, before, conflict.unit.kind, unitId);
          onOps(diffGameDocuments(latest, accepted));
        },
        onDiscard: () => undefined
      });
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setUndoing(null);
    }
  };

  if (groups.length === 0) return null;
  return <FlexColumn role="region" aria-label={t("screen_game.changes.title")} className="nt-web-game-changes-9fcc4f-sx-1">
    <FlexRow align="center" gap={SPACING.xs} className="nt-web-game-changes-9fcc4f-sx-2">
      <AutoAwesomeOutlinedIcon aria-hidden="true" className="nt-web-game-changes-9fcc4f-sx-3" />
      <Label component="span" className="nt-web-game-changes-9fcc4f-sx-4">{t("screen_game.changes.title")}</Label>
      <Caption>{groups.length}</Caption>
    </FlexRow>
    {error && <ErrorBanner className="nt-web-game-changes-9fcc4f-sx-5"
      report={{ source: "operation-failure", summary: t("screen_game.changes.title"), errorText: error }}>{error}</ErrorBanner>}
    <FlexColumn role="list" aria-label={t("screen_game.changes.listLabel")} className="nt-web-game-changes-9fcc4f-sx-6">
      {groups.map((group) => {
        const summary = group.summary.join("; ");
        return <FlexRow key={group.id} role="listitem" align="center" gap={SPACING.xs}
          onMouseEnter={() => onHover([...new Set(group.entityIds)])} onMouseLeave={() => onHover([])}
          className="nt-web-game-changes-9fcc4f-sx-7">
          <Text size="small" weight={400} truncate title={summary} className="nt-web-game-changes-9fcc4f-sx-8">{summary}</Text>
          {group.threadId && group.messageId && <ToolbarIconButton icon={<ChatBubbleOutlineIcon fontSize="small" />}
            tooltip={t("screen_game.changes.viewInChat")} onClick={() => {
              if (group.threadId && group.messageId) onFocusMessage(group.threadId, group.messageId);
            }} />}
          <ToolbarIconButton icon={<UndoIcon fontSize="small" />} tooltip={t("screen_game.toolbar.undo")} disabled={undoing !== null}
            onClick={() => void undo(group)} />
        </FlexRow>;
      })}
    </FlexColumn>
  </FlexColumn>;
}
