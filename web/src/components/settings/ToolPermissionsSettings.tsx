/**
 * Settings → Permissions.
 *
 * Every tool the assistant can ask about, grouped by what it works on, with
 * "Always allow" or "Ask" each. The chat card's "Always allow" writes the same
 * rule, so a tool approved there shows here and can be set back to Ask.
 */

import { memo, useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type {
  ToolPermissionGroup,
  ToolPermissionRule
} from "@nodetool-ai/protocol/api-schemas/settings.js";
import { useToolPermissions } from "../../serverState/useToolPermissions";
import ErrorBanner from "../support/ErrorBanner";
import {
  Caption,
  Card,
  CollapsibleSection,
  EditorButton,
  EmptyState,
  FlexColumn,
  FlexRow,
  GAP,
  LoadingSpinner,
  SPACING,
  Text,
  ToggleGroup,
  ToggleOption
} from "../ui_primitives";
import { toolDisplayName } from "../../utils/toolDisplayName";
import "./ToolPermissionsSettings.css";

/** How many groups open by default when no search filter is active. */
const DEFAULT_OPEN_GROUPS = 2;

/** Strip raw markdown inline-code backticks so descriptions read as plain text. */
export function stripInlineCode(text: string): string {
  return text.replace(/`([^`]+)`/g, "$1");
}

interface ToolPermissionsSettingsProps {
  /** The Settings page search, matched against tool names and descriptions. */
  search?: string;
}

function filterGroups(
  groups: ToolPermissionGroup[],
  search: string
): ToolPermissionGroup[] {
  const query = search.trim().toLowerCase();
  if (!query) {
    return groups;
  }
  return groups
    .map((group) => ({
      ...group,
      tools: group.title.toLowerCase().includes(query)
        ? group.tools
        : group.tools.filter(
            (tool) =>
              tool.name.toLowerCase().includes(query) ||
              toolDisplayName(tool.name).toLowerCase().includes(query) ||
              tool.description.toLowerCase().includes(query)
          )
    }))
    .filter((group) => group.tools.length > 0);
}

/** The id a group's heading carries, for the sidebar to scroll to. */
export const toolPermissionGroupAnchor = (groupId: string): string =>
  `tool-permissions-${groupId}`;

const ToolPermissionsSettings = ({ search = "" }: ToolPermissionsSettingsProps) => {
  const { t } = useTranslation();
  const { groups, isLoading, error, refetch, setRule } = useToolPermissions();
  const [failure, setFailure] = useState<string | null>(null);
  const [expandedOverrides, setExpandedOverrides] = useState<Record<string, boolean>>({});
  const visible = useMemo(() => filterGroups(groups, search), [groups, search]);
  const isSearching = search.trim().length > 0;
  const collapseByDefault = !isSearching && visible.length > 3;

  const isGroupOpen = useCallback(
    (groupId: string, index: number): boolean => {
      if (!collapseByDefault) {
        return true;
      }
      if (groupId in expandedOverrides) {
        return expandedOverrides[groupId];
      }
      return index < DEFAULT_OPEN_GROUPS;
    },
    [collapseByDefault, expandedOverrides]
  );

  const allExpanded = useMemo(
    () => visible.every((group, index) => isGroupOpen(group.id, index)),
    [visible, isGroupOpen]
  );

  const handleToggleAll = useCallback(() => {
    const next = !allExpanded;
    const nextMap: Record<string, boolean> = {};
    for (const group of visible) {
      nextMap[group.id] = next;
    }
    setExpandedOverrides(nextMap);
  }, [allExpanded, visible]);

  const handleToggleGroup = useCallback((groupId: string, open: boolean) => {
    setExpandedOverrides((prev) => ({ ...prev, [groupId]: open }));
  }, []);

  const choose = useCallback(
    (name: string, rule: ToolPermissionRule | null) => {
      // A click on the selected option deselects it; keep the current rule.
      if (rule === null) {
        return;
      }
      setFailure(null);
      setRule({ name, rule }).catch((reason: unknown) => {
        setFailure(reason instanceof Error ? reason.message : String(reason));
      });
    },
    [setRule]
  );

  return (
    <div className="settings-section tool-permissions">
      <Text
        component="h2"
        size="big"
        id="tool-permissions"
        className="settings-heading"
      >
        {t("toolPermissions.title")}
      </Text>
      <FlexRow align="flex-start" justify="space-between" gap={SPACING.lg} wrap className="nt-web-tool-permissions-settings-5020bf-sx-1">
        <FlexColumn gap={SPACING.xs} className="nt-web-tool-permissions-settings-5020bf-sx-2">
          <Caption color="secondary">{t("toolPermissions.intro")}</Caption>
          <Caption color="secondary">{t("toolPermissions.modes")}</Caption>
        </FlexColumn>
        {collapseByDefault && (
          <EditorButton
            variant="text"
            color="inherit"
            density="compact"
            onClick={handleToggleAll}
            className="nt-web-tool-permissions-settings-5020bf-sx-3"
          >
            {allExpanded
              ? t("toolPermissions.collapseAll", "Collapse all")
              : t("toolPermissions.expandAll", "Expand all")}
          </EditorButton>
        )}
      </FlexRow>

      {failure !== null && (
        <ErrorBanner
          className="nt-web-tool-permissions-settings-5020bf-sx-4"
          report={{
            source: "operation-failure",
            summary: "Saving a tool permission failed",
            errorText: failure
          }}
          onDismiss={() => setFailure(null)}
        >
          {t("toolPermissions.saveFailed")}
        </ErrorBanner>
      )}

      {isLoading && <LoadingSpinner size="small" />}

      {error && (
        <ErrorBanner
          className="nt-web-tool-permissions-settings-5020bf-sx-4"
          report={{
            source: "operation-failure",
            summary: "Loading tool permissions failed",
            errorText: error.message
          }}
          onRetry={refetch}
        >
          {t("toolPermissions.loadFailed")}
        </ErrorBanner>
      )}

      {!isLoading && !error && visible.length === 0 && (
        <EmptyState
          variant="no-results"
          title={t("toolPermissions.noMatches")}
        />
      )}

      <FlexColumn gap={SPACING.md}>
        {visible.map((group, index) => {
          const allowedCount = group.tools.filter(
            (tool) => tool.rule === "always_allow"
          ).length;
          const countLabel = t("toolPermissions.toolCount", {
            count: group.tools.length,
            defaultValue:
              group.tools.length === 1 ? "{{count}} tool" : "{{count}} tools"
          });
          const statusLabel =
            allowedCount === 0
              ? t("toolPermissions.allAsk", "ask each time")
              : allowedCount === group.tools.length
                ? t("toolPermissions.allAllowed", "all allowed")
                : t("toolPermissions.allowedCount", {
                    count: allowedCount,
                    defaultValue: "{{count}} allowed"
                  });
          const open = isGroupOpen(group.id, index);

          return (
            <Card
              key={group.id}
              variant="outlined"
              padding="normal"
              component="section"
              aria-labelledby={toolPermissionGroupAnchor(group.id)}
            >
              <CollapsibleSection
                open={open}
                onToggle={(next) => handleToggleGroup(group.id, next)}
                compact
                title={
                  <FlexRow align="center" justify="space-between" gap={SPACING.md} wrap>
                    <Text
                      id={toolPermissionGroupAnchor(group.id)}
                      weight={600}
                      component="h3"
                    >
                      {group.title}
                    </Text>
                    <Caption color="secondary">
                      {`${countLabel} · ${statusLabel}`}
                    </Caption>
                  </FlexRow>
                }
              >
                <FlexColumn gap={SPACING.md} className="nt-web-tool-permissions-settings-5020bf-sx-5">
                  {group.tools.map((tool, toolIndex) => {
                    const labelId = `tool-permission-${tool.name}`;
                    return (
                      <FlexRow
                        key={tool.name}
                        gap={GAP.normal}
                        align="center"
                        justify="space-between"
                        wrap
                        sx={
                          toolIndex > 0
                            ? {
                                pt: SPACING.md,
                                borderTop: "1px solid",
                                borderColor: "divider"
                              }
                            : undefined
                        }
                      >
                        <FlexColumn gap={SPACING.micro} className="nt-web-tool-permissions-settings-5020bf-sx-2">
                          <Text id={labelId} title={tool.name}>
                            {toolDisplayName(tool.name)}
                          </Text>
                          {tool.description && (
                            <Caption color="secondary">
                              {stripInlineCode(tool.description)}
                            </Caption>
                          )}
                        </FlexColumn>
                        <ToggleGroup
                          value={tool.rule}
                          exclusive
                          segmented
                          aria-labelledby={labelId}
                          onChange={(_event, value: ToolPermissionRule | null) =>
                            choose(tool.name, value)
                          }
                          className="nt-web-tool-permissions-settings-5020bf-sx-3"
                        >
                          <ToggleOption value="always_allow">
                            {t("toolPermissions.alwaysAllow")}
                          </ToggleOption>
                          <ToggleOption value="ask">
                            {t("toolPermissions.ask")}
                          </ToggleOption>
                        </ToggleGroup>
                      </FlexRow>
                    );
                  })}
                </FlexColumn>
              </CollapsibleSection>
            </Card>
          );
        })}
      </FlexColumn>
    </div>
  );
};

export default memo(ToolPermissionsSettings);
