import {
  useSettingsStore,
  defaultSettings,
  defaultAutosaveSettings
} from "../SettingsStore";

describe("SettingsStore", () => {
  const initialState = useSettingsStore.getState();

  afterEach(() => {
    useSettingsStore.setState(initialState, true);
    localStorage.clear();
  });

  describe("Initial State", () => {
    test("has correct default settings", () => {
      const settings = useSettingsStore.getState().settings;
      expect(settings.snapToGrid).toBe(false);
      expect(settings.gridSnap).toBe(25);
      expect(settings.connectionSnap).toBe(20);
      expect(settings.panControls).toBe("LMB");
      expect(settings.selectionMode).toBe("partial");
      expect(settings.workflowOrder).toBe("name");
      expect(settings.assetsOrder).toBe("name");
      expect(settings.assetItemSize).toBe(2);
      expect(settings.timeFormat).toBe("12h");
      expect(settings.alertBeforeTabClose).toBe(true);
      expect(settings.selectNodesOnDrag).toBe(false);
      expect(settings.soundNotifications).toBe(true);
      expect(settings.instantUpdate).toBe(false);
    });

  });

  describe("Grid and Connection Settings", () => {
    test("setGridSnap updates value", () => {
      useSettingsStore.getState().setGridSnap(5);
      expect(useSettingsStore.getState().settings.gridSnap).toBe(5);
    });

    test("setGridSnap falls back to the default when falsy value passed", () => {
      useSettingsStore.getState().setGridSnap(0);
      expect(useSettingsStore.getState().settings.gridSnap).toBe(
        defaultSettings.gridSnap
      );
    });

    test("setSnapToGrid toggles snapping", () => {
      useSettingsStore.getState().setSnapToGrid(true);
      expect(useSettingsStore.getState().settings.snapToGrid).toBe(true);
      useSettingsStore.getState().setSnapToGrid(false);
      expect(useSettingsStore.getState().settings.snapToGrid).toBe(false);
    });

    test("setConnectionSnap updates value", () => {
      useSettingsStore.getState().setConnectionSnap(15);
      expect(useSettingsStore.getState().settings.connectionSnap).toBe(15);
    });

    test("setConnectionSnap defaults to 20 when falsy value passed", () => {
      useSettingsStore.getState().setConnectionSnap(0);
      expect(useSettingsStore.getState().settings.connectionSnap).toBe(20);
    });
  });

  describe("Control Settings", () => {
    test("setPanControls updates value", () => {
      useSettingsStore.getState().setPanControls("RMB");
      expect(useSettingsStore.getState().settings.panControls).toBe("RMB");
    });

    test("setPanControls defaults to LMB when falsy value passed", () => {
      useSettingsStore.getState().setPanControls("");
      expect(useSettingsStore.getState().settings.panControls).toBe("LMB");
    });

    test("setSelectionMode updates value", () => {
      useSettingsStore.getState().setSelectionMode("full");
      expect(useSettingsStore.getState().settings.selectionMode).toBe("full");
    });

    test("setSelectionMode defaults to partial when falsy value passed", () => {
      useSettingsStore.getState().setSelectionMode("");
      expect(useSettingsStore.getState().settings.selectionMode).toBe(
        "partial"
      );
    });
  });

  describe("Order Settings", () => {
    test("setWorkflowOrder updates to date", () => {
      useSettingsStore.getState().setWorkflowOrder("date");
      expect(useSettingsStore.getState().settings.workflowOrder).toBe("date");
    });

    test("setWorkflowOrder defaults to name when falsy value passed", () => {
      useSettingsStore.getState().setWorkflowOrder("" as "name" | "date");
      expect(useSettingsStore.getState().settings.workflowOrder).toBe("name");
    });

    test("setAssetsOrder updates to date", () => {
      useSettingsStore.getState().setAssetsOrder("date");
      expect(useSettingsStore.getState().settings.assetsOrder).toBe("date");
    });

    test("setAssetsOrder updates to size", () => {
      useSettingsStore.getState().setAssetsOrder("size");
      expect(useSettingsStore.getState().settings.assetsOrder).toBe("size");
    });

    test("setAssetsOrder defaults to name when falsy value passed", () => {
      useSettingsStore
        .getState()
        .setAssetsOrder("" as "name" | "date" | "size");
      expect(useSettingsStore.getState().settings.assetsOrder).toBe("name");
    });
  });

  describe("Display Settings", () => {
    test("setAssetItemSize updates value", () => {
      useSettingsStore.getState().setAssetItemSize(3);
      expect(useSettingsStore.getState().settings.assetItemSize).toBe(3);
    });

    test("setTimeFormat updates to 24h", () => {
      useSettingsStore.getState().setTimeFormat("24h");
      expect(useSettingsStore.getState().settings.timeFormat).toBe("24h");
    });

    test("setTimeFormat defaults to 12h when falsy value passed", () => {
      useSettingsStore.getState().setTimeFormat("" as "12h" | "24h");
      expect(useSettingsStore.getState().settings.timeFormat).toBe("12h");
    });
  });

  describe("Behavior Settings", () => {
    test("setAlertBeforeTabClose toggles value", () => {
      useSettingsStore.getState().setAlertBeforeTabClose(false);
      expect(useSettingsStore.getState().settings.alertBeforeTabClose).toBe(
        false
      );
      useSettingsStore.getState().setAlertBeforeTabClose(true);
      expect(useSettingsStore.getState().settings.alertBeforeTabClose).toBe(
        true
      );
    });

    test("setSelectNodesOnDrag toggles value", () => {
      useSettingsStore.getState().setSelectNodesOnDrag(true);
      expect(useSettingsStore.getState().settings.selectNodesOnDrag).toBe(true);
      useSettingsStore.getState().setSelectNodesOnDrag(false);
      expect(useSettingsStore.getState().settings.selectNodesOnDrag).toBe(
        false
      );
    });

    test("setSoundNotifications toggles value", () => {
      useSettingsStore.getState().setSoundNotifications(false);
      expect(useSettingsStore.getState().settings.soundNotifications).toBe(
        false
      );
      useSettingsStore.getState().setSoundNotifications(true);
      expect(useSettingsStore.getState().settings.soundNotifications).toBe(
        true
      );
    });

    test("setInstantUpdate toggles value", () => {
      useSettingsStore.getState().setInstantUpdate(true);
      expect(useSettingsStore.getState().settings.instantUpdate).toBe(true);
      useSettingsStore.getState().setInstantUpdate(false);
      expect(useSettingsStore.getState().settings.instantUpdate).toBe(false);
    });
  });

  describe("updateSettings", () => {
    test("updateSettings merges partial settings", () => {
      useSettingsStore
        .getState()
        .updateSettings({ panControls: "RMB", alertBeforeTabClose: false });
      const settings = useSettingsStore.getState().settings;
      expect(settings.panControls).toBe("RMB");
      expect(settings.alertBeforeTabClose).toBe(false);
    });

    test("updateSettings preserves other settings", () => {
      useSettingsStore.getState().setGridSnap(10);
      useSettingsStore.getState().updateSettings({ panControls: "RMB" });
      const settings = useSettingsStore.getState().settings;
      expect(settings.gridSnap).toBe(10);
      expect(settings.panControls).toBe("RMB");
    });

    test("updateSettings with multiple properties", () => {
      useSettingsStore.getState().updateSettings({
        gridSnap: 5,
        connectionSnap: 30,
        selectionMode: "full",
        soundNotifications: false
      });
      const settings = useSettingsStore.getState().settings;
      expect(settings.gridSnap).toBe(5);
      expect(settings.connectionSnap).toBe(30);
      expect(settings.selectionMode).toBe("full");
      expect(settings.soundNotifications).toBe(false);
    });
  });

  describe("Simple mode", () => {
    it("is off by default", () => {
      expect(defaultSettings.simpleMode).toBe(false);
    });

    it("turns on for whoever had the prototype flag", async () => {
      localStorage.setItem("proto-simple", "1");
      localStorage.setItem(
        "settings-storage",
        JSON.stringify({ state: { settings: { textSize: "standard" } }, version: 0 })
      );
      await useSettingsStore.persist.rehydrate();
      expect(useSettingsStore.getState().settings.simpleMode).toBe(true);
    });

    it("keeps a stored choice over the prototype flag", async () => {
      localStorage.setItem("proto-simple", "1");
      localStorage.setItem(
        "settings-storage",
        JSON.stringify({ state: { settings: { simpleMode: false } }, version: 0 })
      );
      await useSettingsStore.persist.rehydrate();
      expect(useSettingsStore.getState().settings.simpleMode).toBe(false);
    });
  });

  describe("resetSettings", () => {
    test("resetSettings restores all defaults", () => {
      useSettingsStore.getState().setGridSnap(3);
      useSettingsStore.getState().setPanControls("RMB");
      useSettingsStore.getState().setSelectionMode("full");
      useSettingsStore.getState().setSoundNotifications(false);
      useSettingsStore.getState().setInstantUpdate(true);

      useSettingsStore.getState().resetSettings();

      expect(useSettingsStore.getState().settings).toEqual(defaultSettings);
    });
  });

  describe("Autosave Settings", () => {
    test("default autosave settings are present", () => {
      const settings = useSettingsStore.getState().settings;
      expect(settings.autosave).toBeDefined();
      expect(settings.autosave.enabled).toBe(defaultAutosaveSettings.enabled);
      expect(settings.autosave.intervalMinutes).toBe(
        defaultAutosaveSettings.intervalMinutes
      );
      expect(settings.autosave.saveBeforeRun).toBe(
        defaultAutosaveSettings.saveBeforeRun
      );
      expect(settings.autosave.saveOnClose).toBe(
        defaultAutosaveSettings.saveOnClose
      );
      expect(settings.autosave.maxVersionsPerWorkflow).toBe(
        defaultAutosaveSettings.maxVersionsPerWorkflow
      );
      expect(settings.autosave.keepManualVersionsDays).toBe(
        defaultAutosaveSettings.keepManualVersionsDays
      );
      expect(settings.autosave.keepAutosaveVersionsDays).toBe(
        defaultAutosaveSettings.keepAutosaveVersionsDays
      );
    });

    test("updateAutosaveSettings updates only autosave properties", () => {
      useSettingsStore
        .getState()
        .updateAutosaveSettings({ enabled: false, intervalMinutes: 5 });
      const settings = useSettingsStore.getState().settings;
      expect(settings.autosave.enabled).toBe(false);
      expect(settings.autosave.intervalMinutes).toBe(5);
      expect(settings.autosave.saveBeforeRun).toBe(
        defaultAutosaveSettings.saveBeforeRun
      );
    });

    test("updateAutosaveSettings preserves other settings", () => {
      useSettingsStore.getState().setGridSnap(10);
      useSettingsStore.getState().updateAutosaveSettings({ enabled: false });
      const settings = useSettingsStore.getState().settings;
      expect(settings.gridSnap).toBe(10);
      expect(settings.autosave.enabled).toBe(false);
    });

    test("updateAutosaveSettings with multiple properties", () => {
      useSettingsStore.getState().updateAutosaveSettings({
        enabled: false,
        intervalMinutes: 30,
        saveBeforeRun: false,
        saveOnClose: false,
        maxVersionsPerWorkflow: 100,
        keepManualVersionsDays: 180,
        keepAutosaveVersionsDays: 14
      });
      const autosave = useSettingsStore.getState().settings.autosave;
      expect(autosave.enabled).toBe(false);
      expect(autosave.intervalMinutes).toBe(30);
      expect(autosave.saveBeforeRun).toBe(false);
      expect(autosave.saveOnClose).toBe(false);
      expect(autosave.maxVersionsPerWorkflow).toBe(100);
      expect(autosave.keepManualVersionsDays).toBe(180);
      expect(autosave.keepAutosaveVersionsDays).toBe(14);
    });
  });

  describe("Default Values", () => {
    test("defaultSettings has correct structure", () => {
      expect(defaultSettings.gridSnap).toBeDefined();
      expect(defaultSettings.connectionSnap).toBeDefined();
      expect(defaultSettings.panControls).toBeDefined();
      expect(defaultSettings.selectionMode).toBeDefined();
      expect(defaultSettings.workflowOrder).toBeDefined();
      expect(defaultSettings.assetsOrder).toBeDefined();
      expect(defaultSettings.assetItemSize).toBeDefined();
      expect(defaultSettings.timeFormat).toBeDefined();
      expect(defaultSettings.alertBeforeTabClose).toBeDefined();
      expect(defaultSettings.selectNodesOnDrag).toBeDefined();
      expect(defaultSettings.soundNotifications).toBeDefined();
      expect(defaultSettings.instantUpdate).toBeDefined();
      expect(defaultSettings.snapToGrid).toBeDefined();
      expect(defaultSettings.autosave).toBeDefined();
    });

    test("legacy persisted gridSnap of 1 migrates to the new grid size", async () => {
      localStorage.setItem(
        "settings-storage",
        JSON.stringify({ state: { settings: { gridSnap: 1 } }, version: 0 })
      );
      let migrated = 0;
      await jest.isolateModulesAsync(async () => {
        const fresh = await import("../SettingsStore");
        migrated = fresh.useSettingsStore.getState().settings.gridSnap;
      });
      expect(migrated).toBe(defaultSettings.gridSnap);
    });

    test("a persisted gridSnap chosen after the toggle shipped is kept", async () => {
      localStorage.setItem(
        "settings-storage",
        JSON.stringify({
          state: { settings: { gridSnap: 1, snapToGrid: true } },
          version: 0
        })
      );
      let kept = 0;
      await jest.isolateModulesAsync(async () => {
        const fresh = await import("../SettingsStore");
        kept = fresh.useSettingsStore.getState().settings.gridSnap;
      });
      expect(kept).toBe(1);
    });

    test("text size defaults to Default and persists a picked size", async () => {
      expect(useSettingsStore.getState().settings.textSize).toBe("default");
      useSettingsStore.getState().setTextSize("larger");
      expect(useSettingsStore.getState().settings.textSize).toBe("larger");
      const stored = JSON.parse(localStorage.getItem("settings-storage") ?? "{}");
      expect(stored.state.settings.textSize).toBe("larger");
    });

    test("an unknown persisted text size falls back to Default", async () => {
      localStorage.setItem(
        "settings-storage",
        JSON.stringify({
          state: { settings: { textSize: "huge" } },
          version: 0
        })
      );
      let restored = "";
      await jest.isolateModulesAsync(async () => {
        const fresh = await import("../SettingsStore");
        restored = fresh.useSettingsStore.getState().settings.textSize;
      });
      expect(restored).toBe("default");
    });

    test("a persisted nodetool keyboard preset falls back to Premiere", async () => {
      localStorage.setItem(
        "settings-storage",
        JSON.stringify({
          state: { settings: { timelineKeyboardPreset: "nodetool" } },
          version: 0
        })
      );
      let restored = "";
      await jest.isolateModulesAsync(async () => {
        const fresh = await import("../SettingsStore");
        restored = fresh.useSettingsStore.getState().settings.timelineKeyboardPreset;
      });
      expect(restored).toBe("premiere");
    });

    test("defaultAutosaveSettings has correct structure", () => {
      expect(defaultAutosaveSettings.enabled).toBe(true);
      expect(defaultAutosaveSettings.intervalMinutes).toBe(10);
      expect(defaultAutosaveSettings.saveBeforeRun).toBe(true);
      expect(defaultAutosaveSettings.saveOnClose).toBe(true);
      expect(defaultAutosaveSettings.maxVersionsPerWorkflow).toBe(50);
      expect(defaultAutosaveSettings.keepManualVersionsDays).toBe(90);
      expect(defaultAutosaveSettings.keepAutosaveVersionsDays).toBe(7);
    });
  });
});
