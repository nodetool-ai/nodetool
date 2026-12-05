import { describe, expect, it } from "vitest";
import { createNodeClient, ServiceModuleError } from "@nodetool-ai/service-module";
import { documents } from "../src/module.js";
import { contractBody } from "../src/contract.js";
import { DocumentSaveRefusal, acceptedSchemaVersion } from "../src/save-rules.js";
import { ApiErrorCode } from "@nodetool-ai/protocol/api-schemas/api-error-code.js";

describe("documents module", () => {
  it("refuses a kind it does not serve with an issue at kind", async () => {
    const client = createNodeClient(documents, {});
    const error = await client
      .save({ kind: "notAKind", id: "x" } as never, { userId: "u" })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ServiceModuleError);
    expect((error as ServiceModuleError).code).toBe("Invalid");
    expect((error as ServiceModuleError).issues?.map((i) => i.path)).toEqual([["kind"]]);
  });

  it("maps a save refusal to the common error shape", () => {
    const refusal = new DocumentSaveRefusal(ApiErrorCode.ALREADY_EXISTS, "Changed", 409, "t1");
    expect(documents.errorOf?.(refusal)).toEqual({
      code: "Conflict",
      message: "Changed",
      status: 409,
      data: { currentUpdatedAt: "t1" }
    });
    const missing = new DocumentSaveRefusal(ApiErrorCode.NOT_FOUND, "Gone", 404);
    expect(documents.errorOf?.(missing)).toEqual({ code: "NotFound", message: "Gone", status: 404 });
    expect(documents.errorOf?.(new Error("x"))).toBeUndefined();
  });

  it("copies the data of a refusal", () => {
    const downgrade = new DocumentSaveRefusal(ApiErrorCode.SCHEMA_DOWNGRADE, "Old", 409, undefined, {
      stored: 3,
      sent: 2
    });
    expect(documents.errorOf?.(downgrade)).toMatchObject({ data: { stored: 3, sent: 2 } });
  });

  it("carries stored and sent on a schema downgrade", () => {
    const error = (() => {
      try {
        acceptedSchemaVersion("workflow", 99, 1, false);
      } catch (e) {
        return e;
      }
    })();
    expect(error).toBeInstanceOf(DocumentSaveRefusal);
    expect((error as DocumentSaveRefusal).data).toEqual({ stored: 99, sent: 1 });
  });

  it("names the unknown fields of a strict input", async () => {
    const body = contractBody("script", "edit-a");
    const strictBody = { ...body, document: { ...(body.document as object), notAField: true } };
    const client = createNodeClient(documents, {});
    const error = await client
      .save({ ...strictBody, kind: "script", id: "s" } as never, { userId: "u" })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ServiceModuleError);
    expect((error as ServiceModuleError).code).toBe("Invalid");
    expect((error as ServiceModuleError).data).toEqual({ unknownFields: ["document.notAField"] });
  });

  it("declares a serial module with one write procedure", () => {
    expect(documents.manifest).toMatchObject({
      name: "documents",
      concurrency: "serial",
      needs: { db: "write", folders: "write" },
      procedures: { save: { shape: "call", effect: "write", transaction: false } }
    });
  });
});
