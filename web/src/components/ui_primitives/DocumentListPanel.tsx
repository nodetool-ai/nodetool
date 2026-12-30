import { DocumentListPanel as ListPanel, type DocumentListPanelDocument, type DocumentListPanelProps } from "@nodetool-ai/ui-mui-compat";
import { useAutoFocusEnabled } from "../../hooks/useAutoFocusEnabled";

export type { DocumentListPanelDocument, DocumentListPanelProps };

export function DocumentListPanel<T extends DocumentListPanelDocument>(props: DocumentListPanelProps<T>) {
  const autoFocusEnabled = useAutoFocusEnabled();
  return <ListPanel autoFocusEnabled={autoFocusEnabled} {...props} />;
}
