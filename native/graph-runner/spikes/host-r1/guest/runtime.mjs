// Required change 6: the workspace contracts of @nodetool-ai/runtime, taken
// from the real runtime-core modules. The graph guest's provider for this
// specifier (guest/host/runtime.mjs) brings every media provider with it.
export {
  NestedFolders,
  RESERVED_WORKSPACE_DIR,
  WorkspaceFolderCheckError,
  WorkspacePathError,
  WorkspaceReservedPathError,
  getProjectFolderResolver,
  isReservedWorkspaceKey,
  setProjectFolderResolver
} from "guest-real:@nodetool-ai/runtime-core/workspace.js";
