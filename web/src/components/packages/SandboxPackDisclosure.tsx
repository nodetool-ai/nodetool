/**
 * SandboxPackDisclosure — what one installed pack contributes to the sandbox.
 *
 * Shown under a pack in Settings → Packages when it declares sandbox modules:
 * the consent sentence, one line per module, and the pack's SKILL.md on
 * request. The documentation is fetched by pack name rather than shipped with
 * the module list, because it is text a third party wrote.
 */
import { memo, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";

import {
  AlertBanner,
  Box,
  EditorButton,
  FlexColumn,
  FlexRow,
  LoadingSpinner,
  Text,
  BORDER_RADIUS,
  SPACING,
  TYPOGRAPHY
} from "../ui_primitives";
import ErrorBanner from "../support/ErrorBanner";
import { trpc } from "../../lib/trpc";

/** What installing and importing a sandbox pack means, in the design's words. */
export const SANDBOX_PACK_CONSENT_TEXT =
  "i18n-next72.packages.sandboxPackDisclosure.consent";

interface SandboxModuleEntry {
  specifier: string;
  packName: string;
  kind: "js" | "wasm";
  description?: string;
}

const SandboxPackDisclosure = ({ packName }: { packName: string }) => {
  const { t } = useTranslation();
  const [showDocs, setShowDocs] = useState(false);

  const modulesQuery = useQuery({
    queryKey: ["packs", "sandboxModules"],
    queryFn: async () =>
      (await trpc.packs.sandboxModules.query()) as {
        modules: SandboxModuleEntry[];
      }
  });

  const docsQuery = useQuery({
    queryKey: ["packs", "sandboxPackageDocs", packName],
    enabled: showDocs,
    queryFn: async () =>
      (await trpc.packs.sandboxPackageDocs.query({ packName })) as {
        trusted: boolean;
        name: string;
        description: string;
        body: string;
      } | null
  });

  const modules = useMemo(
    () =>
      (modulesQuery.data?.modules ?? []).filter(
        (module) => module.packName === packName
      ),
    [modulesQuery.data, packName]
  );

  if (modules.length === 0) return null;

  return (
    <FlexColumn gap={SPACING.xs}>
      <Text size="small" color="secondary">
        {t(SANDBOX_PACK_CONSENT_TEXT)}
      </Text>
      <FlexColumn gap={SPACING.micro}>
        {modules.map((module) => (
          <Text key={module.specifier} size="small" family="secondary">
            {module.description
              ? t("i18n-next72.packages.sandboxPackDisclosure.moduleDescription", {
                  specifier: module.specifier,
                  description: module.description
                })
              : module.specifier}
          </Text>
        ))}
      </FlexColumn>
      <FlexRow gap={1}>
        <EditorButton
          density="compact"
          onClick={() => setShowDocs((current) => !current)}
        >
          {showDocs
            ? t("i18n-next72.packages.sandboxPackDisclosure.hideDocumentation")
            : t("i18n-next72.packages.sandboxPackDisclosure.viewDocumentation")}
        </EditorButton>
      </FlexRow>
      {showDocs && docsQuery.isLoading && <LoadingSpinner size="small" />}
      {showDocs && docsQuery.isError && (
        <ErrorBanner
          onRetry={() => void docsQuery.refetch()}
          report={{
            source: "operation-failure",
            summary: `Failed to load documentation for ${packName}`,
            errorText:
              docsQuery.error instanceof Error
                ? docsQuery.error.message
                : String(docsQuery.error)
          }}
        >
          {docsQuery.error instanceof Error
            ? docsQuery.error.message
            : t("common.error")}
        </ErrorBanner>
      )}
      {showDocs && docsQuery.data === null && (
        <Text size="small" color="secondary">
          {t("i18n-next72.packages.sandboxPackDisclosure.noDocumentation")}
        </Text>
      )}
      {showDocs && docsQuery.data && (
        <>
          {!docsQuery.data.trusted && (
            <AlertBanner severity="warning" compact>
              {t("i18n-next72.packages.sandboxPackDisclosure.untrustedDocumentation")}
            </AlertBanner>
          )}
          <Box
            component="pre"
            sx={(theme) => ({
              m: 0,
              p: 1,
              maxHeight: 280,
              overflow: "auto",
              whiteSpace: "pre-wrap",
              ...TYPOGRAPHY.mono.code,
              borderRadius: BORDER_RADIUS.md,
              backgroundColor: theme.vars.palette.action.hover
            })}
          >
            {docsQuery.data.body}
          </Box>
        </>
      )}
    </FlexColumn>
  );
};

export default memo(SandboxPackDisclosure);
