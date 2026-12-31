import React, { useCallback } from "react";
import { useTranslation } from "react-i18next";
import { useReactFlow } from "@xyflow/react";
import {
  Divider,
  MobileBottomSheet,
  ListGroup,
  ListItemRow
} from "../ui_primitives";
import "./MobilePaneMenu.css";

import { SouthEastIcon, FitScreenIcon, AddCommentIcon, GroupWorkIcon, TextFieldsIcon, NumbersIcon, ChatIcon, ImageIcon, SupportAgentIcon } from "@nodetool-ai/ui/icons";

import { useCopyPaste } from "../../hooks/handlers/useCopyPaste";
import { useClipboard } from "../../hooks/browser/useClipboard";
import { useFitView } from "../../hooks/useFitView";
import useMetadataStore from "../../stores/MetadataStore";
import { useNodes } from "../../contexts/NodeContext";
import {
  GROUP_NODE_METADATA,
  COMMENT_NODE_METADATA
} from "../../utils/nodeUtils";
import { shallow } from "zustand/shallow";

interface MobilePaneMenuProps {
  open: boolean;
  onClose: () => void;
}

const MobilePaneMenu: React.FC<MobilePaneMenuProps> = ({ open, onClose }) => {
  const { t } = useTranslation();
  const { handlePaste } = useCopyPaste();
  const reactFlowInstance = useReactFlow();
  const { isClipboardValid } = useClipboard();
  const fitView = useFitView();

  const { createNode, addNode } = useNodes((state) => ({
    createNode: state.createNode,
    addNode: state.addNode
  }), shallow);

  const getViewportCenter = useCallback(() => {
    const centerX = window.innerWidth / 2;
    const centerY = window.innerHeight / 2;

    return reactFlowInstance.screenToFlowPosition({
      x: centerX,
      y: centerY
    });
  }, [reactFlowInstance]);

  const handleAction = useCallback((action: () => void) => {
    action();
    onClose();
  }, [onClose]);

  const handlePasteAction = useCallback(() => {
    handleAction(() => handlePaste());
  }, [handleAction, handlePaste]);

  const handleFitScreen = useCallback(() => {
    handleAction(() => fitView({ padding: 0.5 }));
  }, [handleAction, fitView]);

  const addComment = useCallback(() => {
    handleAction(() => {
      const metadata = COMMENT_NODE_METADATA;
      const position = getViewportCenter();
      const newNode = createNode(metadata, position);
      newNode.width = 150;
      newNode.height = 100;
      newNode.style = { width: 150, height: 100 };
      addNode(newNode);
    });
  }, [handleAction, createNode, addNode, getViewportCenter]);

  const addGroupNode = useCallback(() => {
    handleAction(() => {
      const metadata = GROUP_NODE_METADATA;
      const position = getViewportCenter();
      const newNode = createNode(metadata, position);
      addNode(newNode);
    });
  }, [handleAction, createNode, addNode, getViewportCenter]);

  const addInputNode = useCallback(
    (nodeType: string) => {
      handleAction(() => {
        const metadata = useMetadataStore
          .getState()
          .getMetadata(`nodetool.input.${nodeType}`);
        if (metadata) {
          const position = getViewportCenter();
          const newNode = createNode(metadata, position);
          addNode(newNode);
        }
      });
    },
    [handleAction, createNode, addNode, getViewportCenter]
  );

  const addAgentNode = useCallback(() => {
    handleAction(() => {
      const metadata = useMetadataStore
        .getState()
        .getMetadata(`nodetool.agents.Agent`);
      if (metadata) {
        const position = getViewportCenter();
        const newNode = createNode(metadata, position);
        addNode(newNode);
      }
    });
  }, [handleAction, createNode, addNode, getViewportCenter]);

  return (
    <MobileBottomSheet
      open={open}
      onClose={onClose}
      title={t("screens4_4.mobilePane.title")}
      ariaLabel={t("screens4_4.mobilePane.ariaLabel")}
    >
      <div className="menu-content nt-mobile-pane-menu">
        <ListGroup compact>
          <li className="nt-menu-group-header" role="presentation">{t("screens4_4.mobilePane.actions")}</li>
          <ListItemRow
            className="menu-item"
            onClick={handlePasteAction}
            disabled={!isClipboardValid}
            icon={<SouthEastIcon />}
            primary={t("screens4_4.mobilePane.paste")}
            secondary={!isClipboardValid ? t("screens4_4.mobilePane.noValidNodes") : t("screens4_4.mobilePane.pasteCopiedNodes")}
          />
          <ListItemRow
            className="menu-item"
            onClick={handleFitScreen}
            icon={<FitScreenIcon />}
            primary={t("screens4_4.mobilePane.fitScreen")}
            secondary={t("screens4_4.mobilePane.centerNodes")}
          />

          <Divider className="nt-mobile-pane-menu__divider" />

          <li className="nt-menu-group-header" role="presentation">{t("screens4_4.mobilePane.aiNodes")}</li>
          <ListItemRow
            className="menu-item"
            onClick={addAgentNode}
            icon={<SupportAgentIcon />}
            primary={t("screens4_4.mobilePane.addAgent")}
            secondary={t("screens4_4.mobilePane.agentDescription")}
          />

          <Divider className="nt-mobile-pane-menu__divider" />

          <li className="nt-menu-group-header" role="presentation">{t("screens4_4.mobilePane.inputNodes")}</li>
          <ListItemRow
            className="menu-item"
            onClick={() => addInputNode("StringInput")}
            icon={<TextFieldsIcon />}
            primary={t("screens4_4.mobilePane.stringInput")}
            secondary={t("screens4_4.mobilePane.textInputDescription")}
          />
          <ListItemRow
            className="menu-item"
            onClick={() => addInputNode("IntegerInput")}
            icon={<NumbersIcon />}
            primary={t("screens4_4.mobilePane.integerInput")}
            secondary={t("screens4_4.mobilePane.wholeNumberDescription")}
          />
          <ListItemRow
            className="menu-item"
            onClick={() => addInputNode("FloatInput")}
            icon={<NumbersIcon />}
            primary={t("screens4_4.mobilePane.floatInput")}
            secondary={t("screens4_4.mobilePane.decimalNumberDescription")}
          />
          <ListItemRow
            className="menu-item"
            onClick={() => addInputNode("ChatInput")}
            icon={<ChatIcon />}
            primary={t("screens4_4.mobilePane.chatInput")}
            secondary={t("screens4_4.mobilePane.chatMessageDescription")}
          />
          <ListItemRow
            className="menu-item"
            onClick={() => addInputNode("ImageInput")}
            icon={<ImageIcon />}
            primary={t("screens4_4.mobilePane.imageInput")}
            secondary={t("screens4_4.mobilePane.imageFileDescription")}
          />

          <Divider className="nt-mobile-pane-menu__divider" />

          <li className="nt-menu-group-header" role="presentation">{t("screens4_4.mobilePane.organization")}</li>
          <ListItemRow
            className="menu-item"
            onClick={addComment}
            icon={<AddCommentIcon />}
            primary={t("screens4_4.mobilePane.addComment")}
            secondary={t("screens4_4.mobilePane.commentDescription")}
          />
          <ListItemRow
            className="menu-item"
            onClick={addGroupNode}
            icon={<GroupWorkIcon />}
            primary={t("screens4_4.mobilePane.addGroup")}
            secondary={t("screens4_4.mobilePane.groupDescription")}
          />
        </ListGroup>
      </div>
    </MobileBottomSheet>
  );
};

export default React.memo(MobilePaneMenu);
