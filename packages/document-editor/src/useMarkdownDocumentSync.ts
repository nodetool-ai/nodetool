import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type RefObject
} from "react";
import { CLEAR_HISTORY_COMMAND, type LexicalEditor } from "lexical";
import {
  assetMarkdownBlocks,
  convertOutsideWrite,
  mergeBlockDocuments,
  serializeMarkdownBlocks,
  type MarkdownBlockDocument
} from "@nodetool-ai/protocol";
import { createEditingInstance } from "@nodetool-ai/editor-kit/liveSession";
import type { CoreHost } from "@nodetool-ai/editor-kit/ports";
import {
  createDocumentSyncController,
  type DocumentLoadState,
  type DocumentSyncController
} from "@nodetool-ai/editor-kit/documentSync";
import { isPermanentSaveError } from "@nodetool-ai/editor-kit/saveErrors";
import type { ConflictBannerProps } from "@nodetool-ai/ui";
import {
  MarkdownSession,
  MarkdownRevisionChanged,
  type MarkdownSnapshot
} from "./MarkdownSession.js";
import type { MarkdownDocumentBinding } from "./markdownBlockCodec.js";
import {
  diffBlockChanges,
  mergeBlockChanges,
  revertBlockChange,
  type BlockChange
} from "./documentChanges.js";
import { preserveSelection } from "./selection.js";

export type MarkdownSaveStatus =
  | "saved"
  | "unsaved"
  | "saving"
  | "error"
  | "reloaded";

export interface MarkdownSourceView {
  flushPending(): void;
  refresh(): void;
}

export interface MarkdownSync {
  readonly loadState: DocumentLoadState;
  readonly status: MarkdownSaveStatus;
  readonly changes: BlockChange[];
  readonly conflicts: Pick<
    ConflictBannerProps,
    "conflicts" | "onAccept" | "onDiscard"
  >;
  flush(): Promise<void>;
  applySource(source: string): void;
  getSource(): string;
  revertChange(blockId: string): void;
  dismissChanges(blockIds?: readonly string[]): void;
  expectOwnWrite(): void;
  cancelOwnWrite(): void;
}

interface ConflictOffer {
  readonly item: ConflictBannerProps["conflicts"][number];
  accept(): void;
}

interface SyncActions {
  controller: DocumentSyncController;
  apply(source: string): void;
  revert(blockId: string): void;
}

export function useMarkdownDocumentSync(
  host: CoreHost,
  assetId: string,
  editor: LexicalEditor,
  binding: MarkdownDocumentBinding,
  sourceView: RefObject<MarkdownSourceView | null>,
  onConfirmed?: (snapshot: MarkdownSnapshot) => void
): MarkdownSync {
  const [loadState, setLoadState] = useState<DocumentLoadState>("loading");
  const [status, setStatus] = useState<MarkdownSaveStatus>("saved");
  const [changes, setChanges] = useState<BlockChange[]>([]);
  const changesRef = useRef<BlockChange[]>([]);
  const [offers, setOffers] = useState<ConflictOffer[]>([]);
  const ownWrite = useRef(false);
  const actions = useRef<SyncActions | null>(null);
  const onConfirmedRef = useRef(onConfirmed);
  onConfirmedRef.current = onConfirmed;

  const showChanges = useCallback((next: BlockChange[]) => {
    changesRef.current = next;
    setChanges(next);
  }, []);
  const dismissChanges = useCallback(
    (ids?: readonly string[]) => {
      showChanges(
        ids
          ? changesRef.current.filter((item) => !ids.includes(item.blockId))
          : []
      );
    },
    [showChanges]
  );
  const dismissOffer = useCallback((id: string) => {
    setOffers((current) => current.filter((entry) => entry.item.unitId !== id));
  }, []);

  useEffect(() => {
    let closed = false;
    let ready = false;
    let revision = -1;
    let base: MarkdownBlockDocument = { leading: "", blocks: [] };
    let editVersion = 0;
    let savedVersion = 0;
    let draftVersion = 0;
    const dirty = () => savedVersion !== editVersion;
    const flushSource = () => sourceView.current?.flushPending();
    const draft = () => binding.serialize(editor.getEditorState());
    const load = (document: MarkdownBlockDocument) => {
      preserveSelection(editor, binding, () => binding.load(editor, document));
      // Only Lexical owns local undo. A remote load starts a new local stack.
      editor.dispatchCommand(CLEAR_HISTORY_COMMAND, undefined);
      if (!closed) {
        sourceView.current?.refresh();
      }
    };
    const edited = () => {
      if (ready && !host.readOnly) {
        editVersion++;
        controller.markDirty();
      }
    };
    const receive = (next: MarkdownSnapshot) => {
      if (!ready || next.revision <= revision) {
        return;
      }
      if (!closed) {
        flushSource();
      }
      revision = next.revision;
      const { text } = next.document;
      const remote = assetMarkdownBlocks(
        assetId,
        revision,
        text,
        undefined,
        base
      );
      const wasDirty = dirty();
      const merged = wasDirty
        ? mergeBlockDocuments(base, draft(), remote)
        : null;
      const visible = merged?.document ?? remote;
      const landed = new Map(
        visible.blocks.map((block) => [block.id, block.text])
      );
      const remoteText = new Map(
        remote.blocks.map((block) => [block.id, block.text])
      );
      const incoming = diffBlockChanges(base, remote).filter((change) =>
        change.kind === "deleted"
          ? !landed.has(change.blockId)
          : landed.get(change.blockId) === remoteText.get(change.blockId)
      );
      base = merged?.nextBase ?? remote;
      if (
        serializeMarkdownBlocks(draft()) !== serializeMarkdownBlocks(visible)
      ) {
        load(visible);
      }
      onConfirmedRef.current?.(next);
      if (wasDirty) {
        edited();
      } else if (!closed) {
        setStatus("reloaded");
      }
      if (closed) {
        return;
      }
      if (!ownWrite.current) {
        showChanges(mergeBlockChanges(changesRef.current, incoming));
      }
      ownWrite.current = false;
      if (!merged?.conflicts.length) {
        return;
      }
      const additions = merged.conflicts.map(
        ({ blockId, local, external }): ConflictOffer => ({
          item: {
            unitId: blockId,
            label:
              (local ?? external ?? "").split("\n")[0].slice(0, 60) || "Block",
            detail: external ?? undefined,
            draftDetail: local ?? undefined
          },
          accept() {
            flushSource();
            const current = draft();
            const blocks =
              external === null
                ? current.blocks.filter((block) => block.id !== blockId)
                : current.blocks.some((block) => block.id === blockId)
                  ? current.blocks.map((block) =>
                      block.id === blockId
                        ? { ...block, text: external }
                        : block
                    )
                  : [
                      ...current.blocks,
                      ...remote.blocks.filter((block) => block.id === blockId)
                    ];
            binding.replaceBlocks(editor, { ...current, blocks });
            sourceView.current?.refresh();
            edited();
          }
        })
      );
      setOffers((previous) => {
        const byId = new Map(
          [...previous, ...additions].map((offer) => [offer.item.unitId, offer])
        );
        return [...byId.values()];
      });
    };
    const live = new MarkdownSession(host, assetId, receive);
    const controller = createDocumentSyncController<MarkdownBlockDocument>({
      getDraft: () => {
        draftVersion = editVersion;
        return ready && dirty() ? draft() : null;
      },
      getRevision: () => String(revision),
      isDirty: dirty,
      async save(document, expected) {
        const text = serializeMarkdownBlocks(document);
        const savedRevision = await live.write(text, Number(expected));
        base = document;
        savedVersion = draftVersion;
        revision = savedRevision;
        const confirmed = live.snapshot();
        if (confirmed.revision > revision) {
          receive(confirmed);
        } else {
          onConfirmedRef.current?.(confirmed);
        }
        return { updatedAt: String(revision) };
      },
      isCasConflict: (cause) => cause instanceof MarkdownRevisionChanged,
      recoverCasConflict: async () => receive(live.snapshot()),
      isRetryableError: (cause) => !isPermanentSaveError(cause),
      onStatus: (value) => {
        if (!closed) {
          setStatus(value);
        }
      }
    });
    const detach = binding.attach(editor, edited);
    actions.current = {
      controller,
      apply(source) {
        if (!ready || host.readOnly) {
          return;
        }
        const current = draft();
        if (serializeMarkdownBlocks(current) !== source) {
          const converted = convertOutsideWrite(
            current,
            source,
            { kind: "person" },
            createEditingInstance
          );
          load(converted.document);
          edited();
        }
      },
      revert(blockId) {
        const change = changesRef.current.find(
          (entry) => entry.blockId === blockId
        );
        if (!change || !ready || host.readOnly) {
          return;
        }
        flushSource();
        binding.replaceBlocks(editor, revertBlockChange(draft(), change));
        sourceView.current?.refresh();
        edited();
        dismissChanges([blockId]);
      }
    };
    setLoadState("loading");
    setStatus("saved");
    setOffers([]);
    showChanges([]);
    void live.ready
      .then(() => {
        if (closed) {
          return;
        }
        const snapshot = live.snapshot();
        revision = snapshot.revision;
        const { text, metadata } = snapshot.document;
        base = assetMarkdownBlocks(assetId, revision, text, metadata);
        load(base);
        ready = true;
        onConfirmedRef.current?.(snapshot);
        setLoadState("ready");
      })
      .catch((cause: unknown) => {
        if (!closed) {
          setLoadState("error");
          host.notify.reportError(
            cause instanceof Error ? cause : new Error(String(cause)),
            "Open document"
          );
        }
      });
    return () => {
      flushSource();
      closed = true;
      detach();
      actions.current = null;
      ownWrite.current = false;
      const finish = () => {
        ready = false;
        controller.dispose();
        live.dispose();
      };
      if (!dirty() && !controller.isSaving()) {
        finish();
      } else {
        void controller
          .flush()
          .then((result) => {
            if (!result.ok) {
              host.notify.reportError(new Error(result.error), "Save document");
            }
          })
          .finally(finish);
      }
    };
  }, [assetId, editor, binding, sourceView, host, dismissChanges, showChanges]);

  const flush = useCallback(async () => {
    sourceView.current?.flushPending();
    const result = await actions.current?.controller.flush();
    if (result && !result.ok) {
      throw new Error(result.error);
    }
  }, [sourceView]);
  const applySource = useCallback(
    (text: string) => actions.current?.apply(text),
    []
  );
  const getSource = useCallback(
    () => serializeMarkdownBlocks(binding.serialize(editor.getEditorState())),
    [editor, binding]
  );
  const revertChange = useCallback(
    (id: string) => actions.current?.revert(id),
    []
  );
  const expectOwnWrite = useCallback(() => {
    ownWrite.current = true;
  }, []);
  const cancelOwnWrite = useCallback(() => {
    ownWrite.current = false;
  }, []);
  return {
    loadState,
    status,
    changes,
    dismissChanges,
    flush,
    applySource,
    getSource,
    revertChange,
    expectOwnWrite,
    cancelOwnWrite,
    conflicts: {
      conflicts: offers.map((offer) => offer.item),
      onAccept: (id) => {
        offers.find((offer) => offer.item.unitId === id)?.accept();
        dismissOffer(id);
      },
      onDiscard: dismissOffer
    }
  };
}
