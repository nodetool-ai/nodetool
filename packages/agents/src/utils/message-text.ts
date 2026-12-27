import type { Message } from "@nodetool-ai/runtime";
import { isObjectLike, isString } from "./type-guards.js";

/** The text parts of a message's content, joined without a separator. */
export function contentText(content: Message["content"]): string {
  if (isString(content)) return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) =>
      isObjectLike(part) && isString(part["text"]) ? part["text"] : ""
    )
    .join("");
}
