import { memo } from "react";
import { useDocumentTranslation } from "../i18n.js";

import { CodeBlock } from "@nodetool-ai/ui";

interface RawMarkdownBlockProps {
  markdown: string;
}

/** The face of a {@link RawMarkdownNode}: its source, edited in the source view. */
const RawMarkdownBlock = ({ markdown }: RawMarkdownBlockProps) => {
  const { t } = useDocumentTranslation();
  return (
    <CodeBlock language={t("rawBlockLabel")} wrap={false}>
      {markdown}
    </CodeBlock>
  );
};

export default memo(RawMarkdownBlock);
