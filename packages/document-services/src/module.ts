/**
 * The `documents` service module. The server calls it through
 * `createNodeClient`, and the Host's write guest will bundle it. Only the
 * storyboard kind saves through it so far. The other kinds still call
 * `saveDocument` from their routers.
 */

import { z } from "zod";
import {
  defineModule,
  type Check,
  type ModuleErrorShape
} from "@nodetool-ai/service-module";
import type {
  StoryboardUpdateInput,
  StoryboardUpdateOutput
} from "@nodetool-ai/protocol/api-schemas/storyboards.js";
import {
  storyboardResponse,
  storyboardUpdateInput
} from "@nodetool-ai/protocol/schema-checks/storyboards.js";
import { saveDocument, type SaveHost } from "./save.js";
import { isDocumentSaveRefusal } from "./save-rules.js";

export type DocumentSaveInput = { kind: "storyboard" } & StoryboardUpdateInput;

const servedKind = z.object({ kind: z.literal("storyboard") });

const saveInput: Check<DocumentSaveInput> = {
  parse(value) {
    const { kind } = servedKind.parse(value);
    return { kind, ...storyboardUpdateInput.parse(value) };
  }
};

function codeOf(status: number): ModuleErrorShape["code"] {
  switch (status) {
    case 400:
      return "Invalid";
    case 401:
    case 403:
      return "Unauthorized";
    case 404:
      return "NotFound";
    case 409:
      return "Conflict";
    default:
      return "Internal";
  }
}

export const documents = defineModule({
  name: "documents",
  version: 1,
  hostApi: 1,
  concurrency: "serial",
  needs: { db: "write", folders: "write" },
  procedures: {
    save: {
      shape: "call",
      effect: "write",
      // saveDocument opens its own transaction. Its third phase must run
      // after the commit, so the procedure as a whole is not one transaction.
      input: saveInput,
      // Built from the row through the compiled storyboardResponse check.
      output: { trusted: true },
      async run(input: DocumentSaveInput, ctx, host: SaveHost): Promise<StoryboardUpdateOutput> {
        const saved = await saveDocument({
          kind: input.kind,
          id: input.id,
          userId: ctx.caller.userId,
          body: input,
          baseUpdatedAt: input.baseUpdatedAt,
          mutationId: input.mutationId,
          editingInstance: input.editingInstance,
          host
        });
        return {
          ...storyboardResponse.parse(saved.row.toResponse()),
          ...(saved.replayed && {
            updatedAt: saved.revision.updatedAt,
            replayed: saved.replayed
          })
        };
      }
    }
  },
  errorOf(error) {
    if (!isDocumentSaveRefusal(error)) return undefined;
    return {
      code: codeOf(error.status),
      message: error.message,
      status: error.status
    };
  }
});
