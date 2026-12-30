/**
 * Visualizes the differences between two workflow versions.
 */

import React, { memo } from "react";
import { useTranslation } from "react-i18next";

import { Caption, Chip, Divider, FlexRow, Surface, Text, Box, ListGroup, ListItemRow, Accordion, AccordionSummary, AccordionDetails, EmptyState } from "../ui_primitives";
import { AddOutlinedIcon as AddIcon, RemoveIcon, EditOutlinedIcon as EditIcon, ExpandMoreIcon, TimelineIcon, LinkOffIcon } from "@nodetool-ai/ui/icons";
import { GraphDiff, NodeChange, PropertyChange } from "../../utils/graphDiff";
import "./VersionDiff.css";

interface VersionDiffProps {
  diff: GraphDiff;
  oldVersionNumber: number;
  newVersionNumber: number;
}

const renderPropertyChange = (change: PropertyChange) => {
  const formatValue = (value: unknown): string => {
    if (value === null || value === undefined) {
      return "null";
    }
    if (typeof value === "object") {
      return JSON.stringify(value).substring(0, 50) + "...";
    }
    return String(value).substring(0, 50);
  };

  return (
    <FlexRow
      key={change.key}
      gap={1}
      align="flex-start"
      className="nt-web-version-diff-f099f4-sx-1"
    >
      <Caption
        className="nt-web-version-diff-f099f4-sx-2"
      >
        {change.key}:
      </Caption>
      <Box className="nt-web-version-diff-f099f4-sx-3">
        <Caption
          className="nt-web-version-diff-f099f4-sx-4"
        >
          {formatValue(change.oldValue)}
        </Caption>
        <Caption
          className="nt-web-version-diff-f099f4-sx-5"
        >
          {formatValue(change.newValue)}
        </Caption>
      </Box>
    </FlexRow>
  );
};

const NodeDiffItem: React.FC<{
  node: { id: string; type?: string };
  type: "added" | "removed";
}> = memo(({ node, type }) => {
  const { t } = useTranslation("translation", { keyPrefix: "batch2_9" });
  return (
  <ListItemRow
    sx={{ bgcolor: type === "added" ? "rgba(46, 125, 50, 0.1)" : "rgba(211, 47, 47, 0.1)" }} className="nt-web-version-diff-f099f4-sx-6"
    icon={
      type === "added" ? (
        <AddIcon color="success" fontSize="small" />
      ) : (
        <RemoveIcon color="error" fontSize="small" />
      )
    }
    primary={node.type?.split(".").pop() || t("versionDiff.genericNode")}
    secondary={`${t("versionDiff.nodeId", { id: node.id.substring(0, 8) })}...`}
  >
    <Chip
      label={t(`versionDiff.status.${type}`)}
      compact
      color={type === "added" ? "success" : "error"}
    />
  </ListItemRow>
  );
});

const ModifiedNodeItem: React.FC<{ nodeChange: NodeChange }> = memo(({
  nodeChange
}) => {
  const { t } = useTranslation("translation", { keyPrefix: "batch2_9" });
  return (
  <Accordion
    className="nt-web-version-diff-f099f4-sx-7"
    disableGutters
  >
    <AccordionSummary
      expandIcon={<ExpandMoreIcon />}
      className="nt-web-version-diff-f099f4-sx-8"
    >
      <FlexRow
        gap={1}
        align="center"
        fullWidth
      >
        <EditIcon color="warning" fontSize="small" />
        <Text size="small">
          {nodeChange.nodeType?.split(".").pop() || t("versionDiff.genericNode")}
        </Text>
        <Chip
          label={t("versionDiff.changeCount", { count: nodeChange.changes.length })}
          compact
          color="warning"
          className="nt-web-version-diff-f099f4-sx-9"
        />
      </FlexRow>
    </AccordionSummary>
    <AccordionDetails className="nt-web-version-diff-f099f4-sx-10">
      {nodeChange.changes.map((change) =>
        renderPropertyChange(change)
      )}
    </AccordionDetails>
  </Accordion>
  );
});

const EdgeDiffItem: React.FC<{
  edge: { source?: string; target?: string };
  type: "added" | "removed";
}> = memo(({ edge, type }) => (
  <ListItemRow
    sx={{ bgcolor:
        type === "added"
          ? "rgba(46, 125, 50, 0.1)"
          : "rgba(211, 47, 47, 0.1)" }} className="nt-web-version-diff-f099f4-sx-11"
    icon={
      type === "added" ? (
        <TimelineIcon color="success" fontSize="small" />
      ) : (
        <LinkOffIcon color="error" fontSize="small" />
      )
    }
    secondary={`${edge.source?.substring(0, 8)}... → ${edge.target?.substring(0, 8)}...`}
  />
));

export const VersionDiff: React.FC<VersionDiffProps> = ({
  diff,
  oldVersionNumber,
  newVersionNumber
}) => {
  const { t } = useTranslation("translation", { keyPrefix: "batch2_9" });
  if (!diff.hasChanges) {
    return (
      <Surface>
        <EmptyState variant="no-data" size="small" title={t("versionDiff.noChangesDetected")} />
      </Surface>
    );
  }

  return (
    <Box className="nt-web-version-diff-f099f4-sx-12">
      <Text size="small" weight={600} className="nt-web-version-diff-f099f4-sx-13">
        {t("versionDiff.changesHeading", { oldVersion: oldVersionNumber, newVersion: newVersionNumber })}
      </Text>

      {diff.addedNodes.length > 0 && (
        <Box className="nt-web-version-diff-f099f4-sx-14">
          <Caption
            color="success"
            className="nt-web-version-diff-f099f4-sx-15"
          >
            {t("versionDiff.addedNodes", { count: diff.addedNodes.length })}
          </Caption>
          <ListGroup compact flush>
            {diff.addedNodes.map((node) => (
              <NodeDiffItem key={node.id} node={node} type="added" />
            ))}
          </ListGroup>
        </Box>
      )}

      {diff.removedNodes.length > 0 && (
        <Box className="nt-web-version-diff-f099f4-sx-14">
          <Caption
            color="error"
            className="nt-web-version-diff-f099f4-sx-15"
          >
            {t("versionDiff.removedNodes", { count: diff.removedNodes.length })}
          </Caption>
          <ListGroup compact flush>
            {diff.removedNodes.map((node) => (
              <NodeDiffItem key={node.id} node={node} type="removed" />
            ))}
          </ListGroup>
        </Box>
      )}

      {diff.modifiedNodes.length > 0 && (
        <Box className="nt-web-version-diff-f099f4-sx-14">
          <Caption
            color="warning"
            className="nt-web-version-diff-f099f4-sx-15"
          >
            {t("versionDiff.modifiedNodes", { count: diff.modifiedNodes.length })}
          </Caption>
          {diff.modifiedNodes.map((nodeChange) => (
            <ModifiedNodeItem key={nodeChange.nodeId} nodeChange={nodeChange} />
          ))}
        </Box>
      )}

      {(diff.addedEdges.length > 0 || diff.removedEdges.length > 0) && (
        <>
          <Divider className="nt-web-version-diff-f099f4-sx-16" />
          <Caption
            className="nt-web-version-diff-f099f4-sx-15"
          >
            {t("versionDiff.connectionChanges")}
          </Caption>
          <ListGroup compact flush>
            {diff.addedEdges.map((edge) => (
              <EdgeDiffItem key={`added-${edge.source}-${edge.target}`} edge={edge} type="added" />
            ))}
            {diff.removedEdges.map((edge) => (
              <EdgeDiffItem key={`removed-${edge.source}-${edge.target}`} edge={edge} type="removed" />
            ))}
          </ListGroup>
        </>
      )}
    </Box>
  );
};

export default memo(VersionDiff);
