/**
 * OptionalPacksSection
 *
 * Lives at the bottom of the node-menu namespace panel. Educates the user that
 * nodes are organized into optional packs to keep the menu focused, and gathers
 * the ways to reveal more nodes in one place:
 *
 *  - **Categories** are a pure menu-visibility grouping of niche namespaces
 *    that ship in the always-loaded base pack (see config/optionalNodePacks).
 *    Toggling one updates {@link useOptionalNodePacksStore}; nodes stay
 *    registered, only the browsable tree changes.
 *  - **Providers** are the first-party provider packs. The API key is the
 *    source of truth: a keyed provider's nodes appear once its key is set
 *    (setting the key enables the pack automatically — see
 *    useAutoEnableNodePacks). Keyless local packs (Transformers.js, Hugging
 *    Face) keep a manual toggle.
 */
import { memo, useCallback, useMemo, useState, type MouseEvent } from "react";
import { Inventory2OutlinedIcon, CheckCircleOutlineIcon } from "@nodetool-ai/ui/icons";
import { useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { openSettingsTab } from "../workspace/openPageTab";
import { useShallow } from "zustand/react/shallow";

import { Divider, FlexColumn, FlexRow, LabeledSwitch, Text, TextLink, Popover, SPACING, Tooltip } from "../ui_primitives";
import { OPTIONAL_NODE_PACKS } from "../../config/optionalNodePacks";
import useOptionalNodePacksStore from "../../stores/OptionalNodePacksStore";
import usePacksStore from "../../stores/PacksStore";
import useNodeMenuStore from "../../stores/NodeMenuStore";
import { useSecrets } from "../../hooks/useSecrets";
import { getRequiredKeyForBuiltinPack } from "../../utils/providerPacks";
import { getSecretDisplayName } from "../../utils/nodeProvider";
import { isElectron } from "../../lib/env";
import "./OptionalPacksSection.css";

const OptionalPacksSection = () => {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [anchorEl, setAnchorEl] = useState<HTMLElement | null>(null);
  const [pendingPackIds, setPendingPackIds] = useState<Set<string>>(
    () => new Set()
  );

  const { isApiKeySet } = useSecrets();
  const closeNodeMenu = useNodeMenuStore((state) => state.closeNodeMenu);

  const { enabledPackIds, setPackEnabled, enableAll, disableAll } =
    useOptionalNodePacksStore(
      useShallow((state) => ({
        enabledPackIds: state.enabledPackIds,
        setPackEnabled: state.setPackEnabled,
        enableAll: state.enableAll,
        disableAll: state.disableAll
      }))
    );

  const { builtins, fetchBuiltins, setBuiltinEnabled } = usePacksStore(
    useShallow((state) => ({
      builtins: state.builtins,
      fetchBuiltins: state.fetchBuiltins,
      setBuiltinEnabled: state.setBuiltinEnabled
    }))
  );

  // Required packs (the base nodes) are always loaded; split the rest into
  // key-gated providers (the key is the switch) and keyless local packs (a
  // manual toggle is the only way to turn them on).
  const { keyedProviders, localPacks } = useMemo(() => {
    const keyed: { id: string; name: string; requiredKey: string }[] = [];
    const local: typeof builtins = [];
    for (const pack of builtins) {
      if (pack.required) continue;
      const requiredKey = getRequiredKeyForBuiltinPack(pack.id);
      if (requiredKey) {
        keyed.push({ id: pack.id, name: pack.name, requiredKey });
      } else {
        local.push(pack);
      }
    }
    return { keyedProviders: keyed, localPacks: local };
  }, [builtins]);

  const enabledCount = enabledPackIds.length;
  const total = OPTIONAL_NODE_PACKS.length;

  const handleOpen = useCallback(
    (e: MouseEvent<HTMLButtonElement>) => {
      setAnchorEl(e.currentTarget);
      // Lazily load the builtin pack list the first time the panel opens (and
      // retry while empty, e.g. if the server wasn't reachable yet).
      if (builtins.length === 0) void fetchBuiltins();
    },
    [builtins.length, fetchBuiltins]
  );
  const handleClose = useCallback(() => setAnchorEl(null), []);

  const handleToggleLocalPack = useCallback(
    async (id: string, enabled: boolean) => {
      setPendingPackIds((prev) => new Set(prev).add(id));
      try {
        await setBuiltinEnabled(id, enabled);
      } finally {
        setPendingPackIds((prev) => {
          const next = new Set(prev);
          next.delete(id);
          return next;
        });
      }
    },
    [setBuiltinEnabled]
  );

  const openApiKeys = useCallback(() => {
    setAnchorEl(null);
    closeNodeMenu();
    openSettingsTab("providers");
  }, [closeNodeMenu]);

  const handleManagePacks = useCallback(() => {
    setAnchorEl(null);
    closeNodeMenu();
    navigate("/packages");
  }, [navigate, closeNodeMenu]);

  return (
    <div className="optional-packs-section nt-web-optional-packs-section-5a1f87-styles">
      <Tooltip title={t("i18n-next5.optionalPacks.revealTooltip")} describeChild>
        <button
          type="button"
          className="optional-packs-trigger"
          onClick={handleOpen}
          aria-haspopup="dialog"
          aria-expanded={Boolean(anchorEl)}
        >
          <Inventory2OutlinedIcon className="icon" />
          <span className="label">{t("i18n-next5.optionalPacks.label")}</span>
          <span className="count">
            {enabledCount > 0 ? `${enabledCount}/${total}` : `+${total}`}
          </span>
        </button>
      </Tooltip>

      <Popover
        open={Boolean(anchorEl)}
        anchorEl={anchorEl}
        onClose={handleClose}
        placement="top-left"
        maxWidth={340}
        maxHeight="70vh"
      >
        <div className="nt-web-optional-packs-section-5a1f87-popover-styles">
          <FlexColumn gap={1}>
            <Text size="normal" weight={600}>
              {t("i18n-next5.optionalPacks.title")}
            </Text>
            <Text size="small" color="secondary">
              {t("i18n-next5.optionalPacks.description")}
            </Text>

            <Divider />

            <FlexRow align="center" justify="space-between">
              <Text size="small" weight={600}>
                {t("i18n-next5.optionalPacks.categories")}
              </Text>
              <FlexRow gap={1.5} align="center">
                <TextLink asButton onClick={() => enableAll()}>
                  {t("i18n-next5.optionalPacks.showAll")}
                </TextLink>
                <TextLink asButton onClick={() => disableAll()}>
                  {t("i18n-next5.optionalPacks.hideAll")}
                </TextLink>
              </FlexRow>
            </FlexRow>

            <FlexColumn gap={SPACING.micro}>
              {OPTIONAL_NODE_PACKS.map((pack) => (
                <div className="pack-row" key={pack.id}>
                  <LabeledSwitch
                    size="small"
                    label={pack.label}
                    description={pack.description}
                    checked={enabledPackIds.includes(pack.id)}
                    onChange={(checked) => setPackEnabled(pack.id, checked)}
                  />
                </div>
              ))}
            </FlexColumn>

            {keyedProviders.length > 0 && (
              <>
                <Divider />
                <FlexColumn gap={SPACING.micro}>
                  <Text size="small" weight={600}>
                    {t("i18n-next5.optionalPacks.providers")}
                  </Text>
                  <Text size="small" color="secondary">
                    {t("i18n-next5.optionalPacks.providersDescription")}
                  </Text>
                </FlexColumn>
                <FlexColumn gap={SPACING.micro}>
                  {keyedProviders.map((provider) => {
                    const hasKey = isApiKeySet(provider.requiredKey);
                    return (
                      <FlexRow
                        key={provider.id}
                        className="provider-row pack-row"
                        align="center"
                        justify="space-between"
                        gap={1}
                      >
                        <Text size="small" className="provider-name">
                          {provider.name}
                        </Text>
                        {hasKey ? (
                          <span className="key-set">
                            <CheckCircleOutlineIcon />
                            <Text size="small" color="inherit">
                              {t("i18n-next5.optionalPacks.keySet")}
                            </Text>
                          </span>
                        ) : (
                          <Tooltip
                            title={t("i18n-next5.optionalPacks.addCredential", { name: getSecretDisplayName(provider.requiredKey) })}
                            describeChild
                          >
                            <TextLink asButton onClick={openApiKeys}>
                            {t("i18n-next5.optionalPacks.addApiKey")}
                            </TextLink>
                          </Tooltip>
                        )}
                      </FlexRow>
                    );
                  })}
                </FlexColumn>
              </>
            )}

            {localPacks.length > 0 && (
              <>
                <Divider />
                <FlexColumn gap={SPACING.micro}>
                  <Text size="small" weight={600}>
                    {t("i18n-next5.optionalPacks.localPacks")}
                  </Text>
                  <Text size="small" color="secondary">
                    {t("i18n-next5.optionalPacks.localDescription")}
                  </Text>
                </FlexColumn>
                <FlexColumn gap={SPACING.micro}>
                  {localPacks.map((pack) => (
                    <div className="pack-row" key={pack.id}>
                      <LabeledSwitch
                        size="small"
                        label={pack.name}
                        description={pack.description}
                        checked={pack.enabled}
                        disabled={pendingPackIds.has(pack.id)}
                        onChange={(checked) =>
                          void handleToggleLocalPack(pack.id, checked)
                        }
                      />
                    </div>
                  ))}
                </FlexColumn>
              </>
            )}

            {isElectron && (
              <>
                <Divider />
                <FlexRow justify="flex-end">
                  <TextLink asButton onClick={handleManagePacks}>
                    {t("i18n-next5.optionalPacks.morePacks")}
                  </TextLink>
                </FlexRow>
              </>
            )}
          </FlexColumn>
        </div>
      </Popover>
    </div>
  );
};

export default memo(OptionalPacksSection);
