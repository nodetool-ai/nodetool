import { describe, expect, it } from "vitest";
import {
  DocumentConflictError,
  OptimisticDocumentSession,
  isDocumentBackendError
} from "@nodetool-ai/document-client";
import {
  DocumentConflictError as ServerConflictError,
  isDocumentConflictError
} from "../src/backend/index.js";
import {
  DocumentConflictError as LegacyConflictError,
  OptimisticDocumentSession as LegacySession
} from "../src/optimistic/index.js";

describe("document client compatibility", () => {
  it("recognizes errors and sessions across the server and browser entries", () => {
    const error = new ServerConflictError("revision_conflict", "Out of date", {
      currentRevision: 7
    });
    expect(isDocumentBackendError(error)).toBe(true);
    expect(error).toBeInstanceOf(DocumentConflictError);
    expect(error).toBeInstanceOf(LegacyConflictError);
    expect(isDocumentConflictError(new DocumentConflictError("revision_conflict", "Changed"))).toBe(true);
    expect(LegacySession).toBe(OptimisticDocumentSession);
  });
});
