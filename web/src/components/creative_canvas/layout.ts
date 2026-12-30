export * from "@nodetool-ai/canvas-core/layout";

export const newId = (): string =>
  crypto.randomUUID().replace(/-/g, "");
