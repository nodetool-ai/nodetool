import { isRecord, isString } from "../../../utils/typePredicates";

export interface CompactHeader {
  /** The page heading's text, shown in the title row in place of the app name. */
  title: string | null;
  /** The heading's subtitle and the plain notes, one small line each. */
  lines: string[];
  /** Header widgets that are neither, rendered as they are. */
  rest: unknown[];
}

const trimmed = (value: unknown): string | null =>
  isString(value) && value.trim() ? value.trim() : null;

/**
 * A page app opens with a large heading, a tagline and a cost note. Above a
 * chat they take a third of the screen, so the heading joins the title row and
 * the tagline and notes become small lines.
 */
export const compactChatHeader = (items: unknown[]): CompactHeader => {
  const header: CompactHeader = { title: null, lines: [], rest: [] };
  for (const item of items) {
    const props = isRecord(item) && isRecord(item.props) ? item.props : null;
    const text = props ? trimmed(props.text) : null;
    const plain = props !== null && !isString(props.binding) && !props.visibleWhen;
    const type = isRecord(item) ? item.type : null;
    if (type === "Heading" && plain && text && header.title === null) {
      header.title = text;
      const subtitle = trimmed(props?.subtitle);
      if (subtitle) header.lines.push(subtitle);
    } else if (type === "Text" && plain && text) {
      header.lines.push(text);
    } else {
      header.rest.push(item);
    }
  }
  return header;
};
