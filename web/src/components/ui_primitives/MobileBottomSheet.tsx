import React from "react";
import { MobileBottomSheet as Sheet, type MobileBottomSheetProps } from "@nodetool-ai/ui-mui-compat";
import { popSheetEntry, pushSheetEntry, sheetOfEntry } from "../../utils/historyEntries";

export type { MobileBottomSheetProps };

export const MobileBottomSheet = React.memo(function MobileBottomSheet(props: MobileBottomSheetProps) {
  const { open, onClose } = props;
  // An open sheet owns a history entry, so the phone's back gesture closes
  // the sheet instead of leaving the page underneath it.
  const sheetId = React.useId();
  const onCloseRef = React.useRef(onClose);
  React.useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);
  React.useEffect(() => {
    if (!open) {
      return;
    }
    pushSheetEntry(sheetId);
    let closedByBack = false;
    const onPop = (event: PopStateEvent) => {
      if (sheetOfEntry(event.state) !== sheetId) {
        closedByBack = true;
        onCloseRef.current();
      }
    };
    window.addEventListener("popstate", onPop);
    return () => {
      window.removeEventListener("popstate", onPop);
      if (!closedByBack) {
        // After this render's effects, so a tab picked in the sheet can
        // take over the entry first.
        window.setTimeout(() => popSheetEntry(sheetId), 0);
      }
    };
  }, [open, sheetId]);

  return <Sheet {...props} />;
});
