/**
 * In the desktop app's cloud window, runs the drafts driver for one open
 * document of a D26 kind (FR11). Does nothing in any other window.
 *
 * `makeEditor` and `subscribe` must be stable, such as module functions.
 */
import { useEffect } from "react";

import {
  CloudWindowDraftDriver,
  registerCloudWindowDraftDiscard,
  type DraftableEditor
} from "../lib/cloud/cloudWindowDrafts";
import { CLOUD_WINDOW } from "../lib/cloud/cloudWindow";
import { SAVER_TICK_MS } from "../lib/cloud/CloudDocumentSaver";
import { desktopCloudLocalDraftsClient, LocalDraftStore, serverKeyOf } from "../lib/cloud/localDraftStore";
import { registerCloudWindowFlush } from "../lib/cloud/cloudWindowClosing";
import { cloudSyncStatusKey, reportCloudSyncStatus } from "../stores/CloudSyncStatusStore";

/** How long a closed document's last save is followed before its draft is left for the next open. */
export const DRAFT_SETTLE_LIMIT_MS = 30_000;

export const useCloudWindowDrafts = (
  documentId: string,
  makeEditor: (documentId: string) => DraftableEditor,
  subscribe: (listener: () => void) => () => void
): void => {
  useEffect(() => {
    const client = desktopCloudLocalDraftsClient();
    if (!CLOUD_WINDOW) {
      return;
    }
    const origin = CLOUD_WINDOW;
    const editor = makeEditor(documentId);
    if (!client) {
      return registerCloudWindowFlush(async () => !editor.dirty());
    }
    const statusKey = cloudSyncStatusKey(editor.kind, documentId);
    let driver: CloudWindowDraftDriver | null = null;
    let disposed = false;
    void serverKeyOf(origin.server).then((serverKey) => {
      if (!disposed) {
        driver = new CloudWindowDraftDriver(editor, new LocalDraftStore(client), {
          serverKey,
          accountId: origin.account
        });
      }
    });
    const tick = (): void => {
      const current = driver;
      if (!current) {
        return;
      }
      void current.tick(Date.now()).then(() => {
        if (!disposed) {
          reportCloudSyncStatus(statusKey, current.status());
        }
      });
    };
    const timer = window.setInterval(tick, SAVER_TICK_MS);
    const unsubscribe = subscribe(tick);
    const unregister = registerCloudWindowFlush(async () => driver ? driver.flush() : !editor.dirty());
    const unregisterDiscard = registerCloudWindowDraftDiscard(editor.kind, documentId, async () => driver?.discard());
    return () => {
      disposed = true;
      window.clearInterval(timer);
      unsubscribe();
      unregister();
      reportCloudSyncStatus(statusKey, null);
      // The editor's last save starts as the document closes. The draft is
      // accepted once that save lands, or thrown away if the person chose so.
      const deadline = Date.now() + DRAFT_SETTLE_LIMIT_MS;
      const follow = (): void => {
        const closed = driver;
        if (!closed) {
          unregisterDiscard();
          return;
        }
        void closed
          .settle(Date.now())
          .catch(() => false)
          .then((settled) => {
            if (settled || Date.now() >= deadline) {
              unregisterDiscard();
            } else {
              window.setTimeout(follow, SAVER_TICK_MS);
            }
          });
      };
      follow();
    };
  }, [documentId, makeEditor, subscribe]);
};
