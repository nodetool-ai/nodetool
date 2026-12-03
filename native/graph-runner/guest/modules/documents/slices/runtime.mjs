// The workspace contracts of @nodetool-ai/runtime, from runtime-core. The
// job guest's provider of this specifier brings the media providers with it.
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
