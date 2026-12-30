/**
 * The script flow for a host that is not already a script editor — the New
 * guided flow tab opened when an entry card creates the script (PRD § 6.1).
 *
 * A script tab and the Studio page already run the script's server sync and
 * agent bridge, so they render `SetupFlow` themselves. This host adds them, so
 * setup writes persist and the `ui_script_*` tools reach the script while the
 * flow is up (PRD § 6.5) — the review and voices steps call that bridge
 * directly, so without it they would have nothing to write through.
 */

import { useCallback, useEffect } from "react";
import { useTranslation } from "react-i18next";

import {
  useScriptStore,
  useScriptSetup
} from "../../../editor_host/script/ScriptStore";
import {
  flushScriptSync,
  useScriptServerSync
} from "../../../editor_host/script/useScriptServerSync";
import { useScriptAgentBridge } from "../../../editor_host/script/useScriptAgentBridge";
import DocumentLoadStatus from "../../workspace/DocumentLoadStatus";
import { SetupFlow } from "../SetupFlow";
import { useFinishIfLoadedDone } from "../useFinishIfLoadedDone";
import { useScriptSetupFlow } from "./useScriptSetupFlow";

export interface ScriptSetupHostProps {
  scriptId: string;
  /** Runs when the flow's last step finishes — the host opens the script. */
  onFinish: () => void;
  /**
   * Offered on step 1 only, for someone who picked the wrong entry card. The
   * host owns what happens to the script it started (F31).
   *
   * The brief handed over comes from the store rather than the server: the
   * field writes locally and persists on a debounce, so reading the server
   * copy could hand back text the creator has already replaced.
   */
  onChangeFlow?: (brief: string) => void | Promise<void>;
}

const ScriptSetupHost = ({
  scriptId,
  onFinish,
  onChangeFlow
}: ScriptSetupHostProps) => {
  const { t } = useTranslation();
  const ensureScript = useScriptStore((state) => state.ensureScript);
  useEffect(() => {
    ensureScript(scriptId);
  }, [ensureScript, scriptId]);

  const loadState = useScriptServerSync(scriptId);
  useScriptAgentBridge(scriptId);
  // The surface opened next loads the script from the server, and this
  // host's teardown save races that load. Saving first means the server
  // already holds stage `done` and the voicing record when the tab opens.
  const finishAfterSave = useCallback(async () => {
    await flushScriptSync(scriptId);
    onFinish();
  }, [onFinish, scriptId]);
  const config = useScriptSetupFlow({ scriptId, onFinish: finishAfterSave });
  const setup = useScriptSetup(scriptId);
  const brief = setup?.brief ?? "";

  const handleChangeFlow = useCallback(
    () => onChangeFlow?.(brief),
    [brief, onChangeFlow]
  );
  useFinishIfLoadedDone(loadState === "ready", config.stage, onFinish);

  // The store seeds an empty script on mount, and an empty script's stage
  // reads `done` — rendering before the server copy lands would show no flow.
  if (loadState !== "ready") {
    return (
      <DocumentLoadStatus state={loadState} label={t("pass3_9.host.script")} />
    );
  }

  return (
    <SetupFlow
      config={config}
      onChangeFlow={onChangeFlow ? handleChangeFlow : undefined}
    />
  );
};

export default ScriptSetupHost;
