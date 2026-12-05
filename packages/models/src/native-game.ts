import { nativeGameDocument, type NativeGameDocument } from "@nodetool-ai/protocol/native-game";
import { Game, type GameDraftWorkspace } from "./game.js";
import { ModelObserver, ModelChangeEvent } from "./base-model.js";
import { commitNativeGameSource, readNativeGameSource, writeNativeGameSource } from "./native-game-source.js";

/** Immutable source is written before the database pointer changes. A failed CAS leaves only an orphan. */
export class NativeGameStore {
  static async read(userId: string, id: string, workspace: GameDraftWorkspace): Promise<{ game: Game; document: NativeGameDocument } | null> {
    const game = await Game.findOwned(userId, id);
    if (!game) { return null; }
    return { game, document: await readNativeGameSource(game, workspace) };
  }

  static async save(userId: string, id: string, expectedRevision: number, candidate: NativeGameDocument, workspace: GameDraftWorkspace): Promise<{ game: Game; document: NativeGameDocument } | null> {
    const current = await NativeGameStore.read(userId, id, workspace);
    if (!current) { return null; }
    const document = nativeGameDocument.parse(candidate);
    // expectedRevision is the durable base. The worker draft may include several edits,
    // undo, and redo operations before it is saved. Persist its exact revision without rebasing.
    // Recover a lost-response retry only when the complete candidate is already durable.
    if (current.document.revision > expectedRevision && JSON.stringify(current.document) === JSON.stringify(document)) { return current; }
    if (current.document.revision !== expectedRevision) { return null; }
    if (document.id !== current.game.id || document.revision <= expectedRevision) { throw new Error("Native game candidate identity or revision is invalid"); }
    const digest = await writeNativeGameSource(current.game, document, workspace);
    const row = await commitNativeGameSource(current.game, expectedRevision, document, digest);
    if (!row) { return null; }
    const game = new Game(row);
    ModelObserver.notify(game, ModelChangeEvent.UPDATED);
    return { game, document };
  }
}
