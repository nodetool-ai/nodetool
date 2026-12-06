/**
 * Reference sets and the attach rule for the routers. The rules are in
 * `document-services/src/refs.ts`. The two checks below answer a refusal as
 * the tRPC error for its code.
 */
import {
  checkAttach as checkAttachRule,
  saveUnderAttachRule as saveUnderRule
} from "@nodetool-ai/document-services/refs";
import { withDocumentRefusal } from "../trpc/error-formatter.js";

export * from "@nodetool-ai/document-services/refs";

export const checkAttach: typeof checkAttachRule = (...args) =>
  withDocumentRefusal(() => checkAttachRule(...args));

export const saveUnderAttachRule: typeof saveUnderRule = (...args) =>
  withDocumentRefusal(() => saveUnderRule(...args));
