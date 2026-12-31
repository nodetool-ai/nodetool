
import { OpenInNewIcon } from "@nodetool-ai/ui/icons";
import { Tooltip, Box, TabGroup, TabPanel, type TabItem } from "../../ui_primitives";
import { useAppHeaderStore } from "../../../stores/AppHeaderStore";
import DataTypesList from "./DataTypesList";
import React, { useState } from "react";
import { useTranslation } from "react-i18next";
import { DATA_TYPES } from "../../../config/data_types";
import KeyboardShortcutsView from "./KeyboardShortcutsView";
import { NODE_EDITOR_SHORTCUTS } from "../../../config/shortcuts";
import ControlsShortcutsTab from "./ControlsShortcutsTab";
import { Dialog } from "../../ui_primitives";
import CommunityLinks from "../../onboarding/CommunityLinks";
import "./Help.css";

const Help = ({
  open,
  handleClose
}: {
  open: boolean;
  handleClose: () => void;
}) => {
  const { t } = useTranslation();
  const helpIndex = useAppHeaderStore((state) => state.helpIndex);
  const setHelpIndex = useAppHeaderStore((state) => state.setHelpIndex);
  const helpTabs: TabItem[] = [
    { value: "shortcuts", label: t("i18n-next35.help.tabs.shortcuts") },
    { value: "keyboard", label: t("i18n-next35.help.tabs.keyboard") },
    { value: "datatypes", label: t("i18n-next35.help.tabs.dataTypes") }
  ];
  const activeTab = helpTabs[helpIndex]?.value ?? helpTabs[0].value;
  const handleChange = (newValue: string) => {
    setHelpIndex(helpTabs.findIndex((tab) => tab.value === newValue));
  };
  const [expandedNodetool, setExpandedNodetool] = useState(true);

  const nodetoolTypes = DATA_TYPES;

  const handleAccordionChange =
    (panel: string) => (_event: React.SyntheticEvent, isExpanded: boolean) => {
      if (panel === "nodetool") {
        setExpandedNodetool(isExpanded);
      }
    };

  return (
    <Dialog
      open={open}
      onClose={handleClose}
      fullWidth
      maxWidth="lg"
      title={t("i18n-next35.help.title")}
      titleActions={
        <>
        {/* The open-source line moved here from Home's footer (UX review,
            Home F8): Help is where people look for the project's people. */}
        <CommunityLinks />
        <Tooltip title={t("i18n-next35.help.openDocs")} placement="bottom">
          <a
            href="https://docs.nodetool.ai"
            target="_blank"
            rel="noopener noreferrer"
            className="docs-button nt-web-help-abbb7f-docs-button-styles"
           
          >
            <div className="docs-button-text">
              <span>Nodetool</span>
              <span>{t("i18n-next35.help.docsLabel")}</span>
            </div>
            <OpenInNewIcon />
          </a>
        </Tooltip>
        </>
      }
    >
      <div className="nt-web-help-abbb7f-help-styles">
        <div className="help">
          <div className="tabs-row">
            <TabGroup
              tabs={helpTabs}
              value={activeTab}
              onChange={handleChange}
              aria-label={t("i18n-next35.help.tabsAriaLabel")}
              className="nt-web-help-abbb7f-sx-1"
            />
          </div>
          <div className="content">
            <TabPanel value="shortcuts" activeValue={activeTab} className="tabpanel">
              <Box className="tabpanel-content">
                <ControlsShortcutsTab />
              </Box>
            </TabPanel>
            <TabPanel value="keyboard" activeValue={activeTab} className="tabpanel">
              <Box className="tabpanel-content">
                <KeyboardShortcutsView shortcuts={NODE_EDITOR_SHORTCUTS} />
              </Box>
            </TabPanel>
            <TabPanel value="datatypes" activeValue={activeTab} className="tabpanel">
              <Box className="tabpanel-content">
                <DataTypesList
                  title={t("i18n-next35.help.dataTypesTitle")}
                  dataTypes={nodetoolTypes}
                  expanded={expandedNodetool}
                  onChange={handleAccordionChange("nodetool")}
                />
              </Box>
            </TabPanel>
          </div>
        </div>
      </div>
    </Dialog>
  );
};

export default Help;
