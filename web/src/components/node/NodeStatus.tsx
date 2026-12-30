import React, { memo } from "react";
import { useTranslation } from "react-i18next";
import { Text } from "../ui_primitives";
import isEqual from "../../utils/isEqual";
import "./NodeStatus.css";

interface NodeStatusProps {
  status?: string;
}

const NodeStatus: React.FC<NodeStatusProps> = ({ status }) => {
  const { t } = useTranslation();

  if (status !== "booting") {return null;}

  return (
    <Text
      className="node-status nt-web-node-status-e16ac4-status-css"
      size="smaller"
      color="warning"
     
    >
      {t("i18n-next61.nodeStatus.booting")}
    </Text>
  );
};

export default memo(NodeStatus, isEqual);
