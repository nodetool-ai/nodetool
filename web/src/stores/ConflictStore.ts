import { createConflictStore } from "@nodetool-ai/editor-kit/conflicts";
import { setDocumentConflictReporter } from "./documentConflictReporter";

export const useConflictStore = createConflictStore();

/** Test seam and unmount cleanup: drop every registration. */
export function clearAllConflicts(): void {
  useConflictStore.setState({ byKey: {} });
}

// This store is the one writer of merge-conflict state. Producers (other
// stores, sync hooks) report through the documentConflictReporter registry,
// which wires here — installed once at module load, so every entry point and
// test gets it without composition-root plumbing. They are all merge
// producers, so they fold into what is already offered rather than replacing.
setDocumentConflictReporter((key, conflicts, handlers) => {
  useConflictStore.getState().addConflicts(key, conflicts, handlers);
});
