import { DrivePanel } from "./DrivePanel.js";
import { ChorusPanel } from "./ChorusPanel.js";
import type { FxPanelAdapter } from "./fxAdapter.js";

export function FxPanel({ adapter }: { adapter: FxPanelAdapter }) {
  return (
    <>
      <DrivePanel adapter={adapter} />
      <ChorusPanel adapter={adapter} />
    </>
  );
}
