import { describe, expect, it } from "vitest";
import { createNodeClient, ServiceModuleError } from "@nodetool-ai/service-module";
import { documents } from "../src/module.js";
import { DocumentSaveRefusal } from "../src/save-rules.js";
import { ApiErrorCode } from "@nodetool-ai/protocol/api-schemas/api-error-code.js";

describe("documents module", () => {
  it("refuses a kind it does not serve with an issue at kind", async () => {
    const client = createNodeClient(documents, {});
    const error = await client
      .save({ kind: "timeline", id: "x" } as never, { userId: "u" })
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
      status: 409
    });
    expect(documents.errorOf?.(new Error("x"))).toBeUndefined();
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
