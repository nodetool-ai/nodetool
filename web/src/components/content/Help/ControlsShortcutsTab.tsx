import React from "react";
import { FlexColumn } from "../../ui_primitives";
import { NODE_EDITOR_SHORTCUTS } from "../../../config/shortcuts";
import { ShortcutsSearchableList } from "./ShortcutsSearchableList";
import "./ControlsShortcutsTab.css";

const ControlsShortcutsTab: React.FC = () => {
  return (
    <FlexColumn
      fullHeight
      className="nt-web-controls-shortcuts-tab-e4df99-sx-1"
    >
      <ShortcutsSearchableList
        shortcuts={NODE_EDITOR_SHORTCUTS}
        rootClassName="controls-shortcuts-tab-root"
      />
    </FlexColumn>
  );
};

export default ControlsShortcutsTab;
