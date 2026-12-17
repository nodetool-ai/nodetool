import { describe, expect, it } from "vitest";
import { settingCatalog } from "@nodetool-ai/config";
import { CLOUD_HIDDEN_SETTING_GROUPS } from "@nodetool-ai/protocol";
import {
  hostSettingsRefusalMessage,
  isOperatorOnlySetting,
  refusedHostSettingKeys,
  userSettingCatalog
} from "../src/host-settings.js";

const CLOUD = { NODETOOL_NODE_PROFILE: "cloud" };
const FULL = { NODETOOL_NODE_PROFILE: "full", NODETOOL_ENV: "production" };

describe("host settings", () => {
  it("refuses host-group keys on the cloud profile", () => {
    expect(
      refusedHostSettingKeys(
        ["CLAUDE_CLI_PATH", "PROJECTS_DIR", "AUTOSAVE_ENABLED", "OPENAI_API_KEY"],
        CLOUD
      )
    ).toEqual(["CLAUDE_CLI_PATH", "PROJECTS_DIR"]);
  });

  it("treats production with no profile as the cloud profile", () => {
    expect(
      refusedHostSettingKeys(["OLLAMA_API_URL"], { NODETOOL_ENV: "production" })
    ).toEqual(["OLLAMA_API_URL"]);
  });

  it("never refuses a key the catalog does not declare", () => {
    expect(refusedHostSettingKeys(["MY_SERVICE_TOKEN"], CLOUD)).toEqual([]);
  });

  it("refuses nothing off the cloud profile", () => {
    expect(refusedHostSettingKeys(["CLAUDE_CLI_PATH"], FULL)).toEqual([]);
    expect(refusedHostSettingKeys(["CLAUDE_CLI_PATH"], {})).toEqual([]);
  });

  it("refuses the host's program paths on a self-hosted server with sign-in", () => {
    const oidc = { OIDC_ISSUER: "https://sso.example", OIDC_CLIENT_ID: "nodetool" };
    const supabase = { SUPABASE_URL: "https://x.supabase.co", SUPABASE_KEY: "k" };
    for (const env of [oidc, supabase]) {
      expect(
        refusedHostSettingKeys(
          ["BLENDER_PATH", "FONT_PATH", "OPENAI_API_KEY"],
          env
        )
      ).toEqual(["BLENDER_PATH"]);
      const listed = userSettingCatalog(env).map((def) => def.envVar);
      expect(listed).not.toContain("BLENDER_PATH");
      expect(listed).toContain("FONT_PATH");
    }
    expect(refusedHostSettingKeys(["BLENDER_PATH"], {})).toEqual([]);
    expect(userSettingCatalog({}).map((def) => def.envVar)).toContain(
      "BLENDER_PATH"
    );
  });

  it("hides every host group from the cloud catalog and keeps the rest", () => {
    const cloud = userSettingCatalog(CLOUD);
    expect(cloud.some((d) => CLOUD_HIDDEN_SETTING_GROUPS.includes(d.group))).toBe(
      false
    );
    expect(cloud.map((d) => d.envVar)).toContain("AUTOSAVE_ENABLED");
    expect(userSettingCatalog(FULL)).toHaveLength(settingCatalog().length);
  });

  it("keeps ComfyUI, browser and trace addresses for the operator on the cloud profile", () => {
    const keys = [
      "COMFY_SERVER_URL",
      "COMFY_TARGET",
      "COMFY_WORKER_URL",
      "COMFY_WORKER_TOKEN",
      "BROWSER_URL",
      "TRACELOOP_BASE_URL"
    ];
    expect(refusedHostSettingKeys([...keys, "COMFY_API_KEY"], CLOUD)).toEqual(keys);
    const listed = userSettingCatalog(CLOUD).map((def) => def.envVar);
    for (const key of keys) {
      expect(listed).not.toContain(key);
      expect(isOperatorOnlySetting(key, CLOUD)).toBe(true);
      expect(isOperatorOnlySetting(key, FULL)).toBe(false);
    }
    expect(listed).toContain("COMFY_API_KEY");
    expect(isOperatorOnlySetting("COMFY_API_KEY", CLOUD)).toBe(false);
  });

  it("names the refused keys", () => {
    expect(hostSettingsRefusalMessage(["A", "B"])).toContain("A, B");
  });
});
