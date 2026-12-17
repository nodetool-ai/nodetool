describe('buildMenu', () => {
  const mockIpcChannels = () => {
    jest.doMock('../types.d', () => ({
      IpcChannels: {
        MENU_EVENT: 'menu-event',
      },
    }));
  };

  beforeEach(() => {
    jest.resetModules();
    jest.clearAllMocks();
  });

  it('installs the menu with no window and sends to the window open at click time', async () => {
    mockIpcChannels();

    const buildFromTemplateMock = jest
      .fn()
      .mockImplementation((template) => ({ template }));
    const setApplicationMenuMock = jest.fn();

    jest.doMock('electron', () => ({
      app: {
        isPackaged: false,
        getPath: jest.fn().mockReturnValue('/mock/userData'),
      },
      Menu: {
        buildFromTemplate: buildFromTemplateMock,
        setApplicationMenu: setApplicationMenuMock,
      },
      shell: {
        openExternal: jest.fn(),
      },
    }));

    const closedWindow = {
      isDestroyed: () => true,
      webContents: { send: jest.fn() },
    };
    const reopenedWindow = {
      isDestroyed: () => false,
      webContents: { send: jest.fn() },
    };
    const getMainWindowMock = jest.fn().mockReturnValue(null);
    jest.doMock('../state', () => ({
      getMainWindow: getMainWindowMock,
    }));

    jest.doMock('../window', () => ({
      createLogViewerWindow: jest.fn(),
      openSettingsInMainWindow: jest.fn(),
    }));

    const menuModule = await import('../menu');
    menuModule.buildMenu();

    expect(setApplicationMenuMock).toHaveBeenCalledTimes(1);
    const template = buildFromTemplateMock.mock.calls[0][0] as Array<Record<string, any>>;
    const saveItem = template
      .find((item) => item.label === 'File')
      ?.submenu?.find((item: { label?: string }) => item.label === 'Save');

    // No window, then a destroyed one: the click is dropped, not thrown.
    saveItem?.click();
    getMainWindowMock.mockReturnValue(closedWindow);
    expect(() => saveItem?.click()).not.toThrow();
    expect(closedWindow.webContents.send).not.toHaveBeenCalled();

    // macOS recreates the window on Dock activation without rebuilding the menu.
    getMainWindowMock.mockReturnValue(reopenedWindow);
    saveItem?.click();
    expect(reopenedWindow.webContents.send).toHaveBeenCalledWith('menu-event', {
      type: 'saveWorkflow',
    });
  });

  it('builds menu and wires commands when window exists', async () => {
    mockIpcChannels();

    const sendMock = jest.fn();

    const buildFromTemplateMock = jest
      .fn()
      .mockImplementation((template) => ({ template }));
    const setApplicationMenuMock = jest.fn();
    const openExternalMock = jest.fn().mockResolvedValue(undefined);

    jest.doMock('electron', () => ({
      app: {
        isPackaged: false,
        getPath: jest.fn().mockReturnValue('/mock/userData'),
      },
      Menu: {
        buildFromTemplate: buildFromTemplateMock,
        setApplicationMenu: setApplicationMenuMock,
      },
      shell: {
        openExternal: openExternalMock,
      },
    }));

    jest.doMock('../state', () => ({
      getMainWindow: jest.fn().mockReturnValue({
        isDestroyed: () => false,
        webContents: {
          send: sendMock,
        },
      }),
    }));

    jest.doMock('../window', () => ({
      createLogViewerWindow: jest.fn(),
      openSettingsInMainWindow: jest.fn(),
    }));

    const menuModule = await import('../menu');
    menuModule.buildMenu();

    expect(buildFromTemplateMock).toHaveBeenCalledTimes(1);
    const template = buildFromTemplateMock.mock.calls[0][0] as Array<Record<string, any>>;

    // Trigger save command
    const fileMenu = template.find((item) => item.label === 'File');
    const saveItem = fileMenu?.submenu?.find(
      (item: { label?: string }) => item.label === 'Save'
    );
    saveItem?.click();
    expect(sendMock).toHaveBeenCalledWith('menu-event', { type: 'saveWorkflow' });

    const fileSettingsItem = template
      .find((item) => item.label === 'File')
      ?.submenu?.find((item: { label?: string }) => item.label === 'Settings');
    expect(fileSettingsItem).toBeDefined();

    const toolsMenu = template.find((item) => item.label === 'Tools');
    expect(
      toolsMenu?.submenu?.find((item: { label?: string }) => item.label === 'Help'),
    ).toBeDefined();
    expect(
      toolsMenu?.submenu?.find((item: { label?: string }) => item.label === 'Downloads'),
    ).toBeDefined();
    expect(
      toolsMenu?.submenu?.find((item: { label?: string }) => item.label === 'Model Manager'),
    ).toBeDefined();
    expect(
      toolsMenu?.submenu?.find((item: { label?: string }) => item.label === 'Package Manager'),
    ).toBeDefined();
    expect(
      toolsMenu?.submenu?.find((item: { label?: string }) => item.label === 'Model Manager'),
    ).toBeDefined();
    expect(
      toolsMenu?.submenu?.find((item: { label?: string }) => item.label === 'Package Manager'),
    ).toBeDefined();

    const viewMenu = template.find((item) => item.label === 'View');
    expect(
      viewMenu?.submenu?.find((item: { label?: string }) => item.label === 'Reset Browser Zoom')?.role,
    ).toBe('resetZoom');
    expect(
      viewMenu?.submenu?.find((item: { label?: string }) => item.label === 'Browser Zoom In')?.role,
    ).toBe('zoomIn');
    expect(
      viewMenu?.submenu?.find((item: { label?: string }) => item.label === 'Browser Zoom Out')?.role,
    ).toBe('zoomOut');

    const helpMenu = template.find((item) => item.role === 'help');
    const keyboardShortcutsItem = helpMenu?.submenu?.find(
      (item: { label?: string }) => item.label === 'Keyboard Shortcuts',
    );
    keyboardShortcutsItem?.click?.();
    expect(sendMock).toHaveBeenCalledWith('menu-event', { type: 'showKeyboardShortcuts' });

    // Trigger help command
    const learnMoreItem = helpMenu?.submenu?.find(
      (item: { label?: string }) => item.label === 'Learn More',
    );
    await learnMoreItem?.click?.();
    expect(openExternalMock).toHaveBeenCalledWith('https://nodetool.ai');

    const docsItem = helpMenu?.submenu?.find(
      (item: { label?: string }) => item.label === 'Documentation',
    );
    await docsItem?.click?.();
    expect(openExternalMock).toHaveBeenCalledWith('https://docs.nodetool.ai');

    const discordItem = helpMenu?.submenu?.find(
      (item: { label?: string }) => item.label === 'Join the Discord',
    );
    await discordItem?.click?.();
    expect(openExternalMock).toHaveBeenCalledWith('https://discord.gg/WmQTWZRcYE');

    expect(setApplicationMenuMock).toHaveBeenCalledWith({ template });
  });

  it('offers Snap to Grid in View and mirrors the renderer state onto its checkbox', async () => {
    mockIpcChannels();

    const sendMock = jest.fn();
    const buildFromTemplateMock = jest
      .fn()
      .mockImplementation((template) => ({ template }));

    jest.doMock('electron', () => ({
      app: {
        isPackaged: false,
        getPath: jest.fn().mockReturnValue('/mock/userData'),
      },
      Menu: {
        buildFromTemplate: buildFromTemplateMock,
        setApplicationMenu: jest.fn(),
      },
      shell: { openExternal: jest.fn() },
    }));

    jest.doMock('../state', () => ({
      getMainWindow: jest.fn().mockReturnValue({
        isDestroyed: () => false,
        webContents: { send: sendMock },
      }),
    }));

    jest.doMock('../window', () => ({
      createLogViewerWindow: jest.fn(),
      openSettingsInMainWindow: jest.fn(),
    }));

    const menuModule = await import('../menu');
    menuModule.buildMenu();

    const findSnapItem = (call: number) => {
      const template = buildFromTemplateMock.mock.calls[call][0] as Array<
        Record<string, any>
      >;
      const viewMenu = template.find((item) => item.label === 'View');
      return viewMenu?.submenu?.find(
        (item: { label?: string }) => item.label === 'Snap to Grid'
      );
    };

    const snapItem = findSnapItem(0);
    expect(snapItem?.type).toBe('checkbox');
    expect(snapItem?.checked).toBe(false);

    snapItem?.click();
    expect(sendMock).toHaveBeenCalledWith('menu-event', {
      type: 'toggleSnapToGrid',
    });

    // The renderer owns the setting; pushing it back re-checks the item.
    menuModule.setMenuSnapToGrid(true);
    expect(buildFromTemplateMock).toHaveBeenCalledTimes(2);
    expect(findSnapItem(1)?.checked).toBe(true);

    // An unchanged value does not rebuild the menu.
    menuModule.setMenuSnapToGrid(true);
    expect(buildFromTemplateMock).toHaveBeenCalledTimes(2);
  });

  it('enables Publish to Cloud and Synchronize only when the renderer says they apply', async () => {
    mockIpcChannels();

    const sendMock = jest.fn();
    const buildFromTemplateMock = jest
      .fn()
      .mockImplementation((template) => ({ template }));

    jest.doMock('electron', () => ({
      app: {
        isPackaged: false,
        getPath: jest.fn().mockReturnValue('/mock/userData'),
      },
      Menu: {
        buildFromTemplate: buildFromTemplateMock,
        setApplicationMenu: jest.fn(),
      },
      shell: { openExternal: jest.fn() },
    }));
    jest.doMock('../state', () => ({
      getMainWindow: jest.fn().mockReturnValue({
        isDestroyed: () => false,
        webContents: { send: sendMock },
      }),
    }));
    jest.doMock('../window', () => ({
      createLogViewerWindow: jest.fn(),
      openSettingsInMainWindow: jest.fn(),
    }));

    const menuModule = await import('../menu');
    menuModule.buildMenu();

    const fileItem = (call: number, label: string) => {
      const template = buildFromTemplateMock.mock.calls[call][0] as Array<Record<string, any>>;
      return template
        .find((item) => item.label === 'File')
        ?.submenu?.find((item: { label?: string }) => item.label === label);
    };

    expect(fileItem(0, 'Publish to Cloud…')?.enabled).toBe(false);
    expect(fileItem(0, 'Synchronize…')?.enabled).toBe(false);

    menuModule.setMenuCloudTransfer(true);
    expect(buildFromTemplateMock).toHaveBeenCalledTimes(2);
    expect(fileItem(1, 'Publish to Cloud…')?.enabled).toBe(true);
    fileItem(1, 'Publish to Cloud…')?.click();
    expect(sendMock).toHaveBeenCalledWith('menu-event', { type: 'publishToCloud' });
    fileItem(1, 'Synchronize…')?.click();
    expect(sendMock).toHaveBeenCalledWith('menu-event', { type: 'synchronizeProject' });

    // An unchanged value does not rebuild the menu.
    menuModule.setMenuCloudTransfer(true);
    expect(buildFromTemplateMock).toHaveBeenCalledTimes(2);
  });

  it('builds a Vaults submenu, checks the active vault, and switches on click', async () => {
    mockIpcChannels();

    const buildFromTemplateMock = jest
      .fn()
      .mockImplementation((template) => ({ template }));
    const setApplicationMenuMock = jest.fn();
    const showErrorBoxMock = jest.fn();

    jest.doMock('electron', () => ({
      app: {
        isPackaged: false,
        getPath: jest.fn().mockReturnValue('/mock/userData'),
      },
      Menu: {
        buildFromTemplate: buildFromTemplateMock,
        setApplicationMenu: setApplicationMenuMock,
      },
      shell: { openExternal: jest.fn() },
      dialog: { showErrorBox: showErrorBoxMock },
    }));

    jest.doMock('../state', () => ({
      getMainWindow: jest.fn().mockReturnValue({
        isDestroyed: () => false,
        webContents: { send: jest.fn() },
      }),
    }));

    const openSettingsInMainWindowMock = jest.fn();
    jest.doMock('../window', () => ({
      createLogViewerWindow: jest.fn(),
      openSettingsInMainWindow: openSettingsInMainWindowMock,
    }));

    jest.doMock('../vaults', () => ({
      listVaults: jest.fn().mockReturnValue([
        { id: 'default', name: 'Default', dbPath: null, assetPath: null, vectorPath: null },
        { id: 'work', name: 'Work', dbPath: '/x/work.sqlite3', assetPath: '/x/assets', vectorPath: '/x/v.db' },
      ]),
      getActiveVaultId: jest.fn().mockReturnValue('default'),
    }));

    const applyVaultSwitchMock = jest.fn().mockResolvedValue(undefined);
    jest.doMock('../vaultSwitch', () => ({
      applyVaultSwitch: applyVaultSwitchMock,
    }));

    const menuModule = await import('../menu');
    menuModule.buildMenu();

    const template = buildFromTemplateMock.mock.calls[0][0] as Array<Record<string, any>>;
    const vaultMenu = template.find((item) => item.label === 'Vaults');
    expect(vaultMenu).toBeDefined();

    const submenu = vaultMenu?.submenu as Array<Record<string, any>>;
    const defaultItem = submenu.find((item) => item.label === 'Default');
    const workItem = submenu.find((item) => item.label === 'Work');

    // Active vault is checked; the others are not.
    expect(defaultItem?.type).toBe('radio');
    expect(defaultItem?.checked).toBe(true);
    expect(workItem?.checked).toBe(false);

    // "Manage Vaults…" opens settings in the main window.
    const manageItem = submenu.find((item) => item.label === 'Manage Vaults…');
    manageItem?.click();
    expect(openSettingsInMainWindowMock).toHaveBeenCalledTimes(1);

    // Clicking the already-active vault is a no-op.
    defaultItem?.click();
    expect(applyVaultSwitchMock).not.toHaveBeenCalled();

    // Clicking a different vault triggers a switch (resolved via dynamic import).
    workItem?.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(applyVaultSwitchMock).toHaveBeenCalledWith('work');
  });

  it('wires Check for Updates to checkForUpdatesManually', async () => {
    mockIpcChannels();

    const buildFromTemplateMock = jest
      .fn()
      .mockImplementation((template) => ({ template }));

    jest.doMock('electron', () => ({
      app: {
        isPackaged: false,
        getPath: jest.fn().mockReturnValue('/mock/userData'),
      },
      Menu: {
        buildFromTemplate: buildFromTemplateMock,
        setApplicationMenu: jest.fn(),
      },
      shell: { openExternal: jest.fn() },
    }));
    jest.doMock('../state', () => ({
      getMainWindow: jest.fn().mockReturnValue(null),
    }));
    jest.doMock('../window', () => ({
      createLogViewerWindow: jest.fn(),
      openSettingsInMainWindow: jest.fn(),
    }));

    const checkForUpdatesManuallyMock = jest.fn().mockResolvedValue({ status: 'up-to-date' });
    jest.doMock('../updater', () => ({
      checkForUpdatesManually: checkForUpdatesManuallyMock,
    }));

    const menuModule = await import('../menu');
    menuModule.buildMenu();

    const template = buildFromTemplateMock.mock.calls[0][0] as Array<Record<string, any>>;
    const allSubItems = template.flatMap((item) => item.submenu ?? []);
    const checkUpdatesItem = allSubItems.find(
      (item: { label?: string }) => item.label === 'Check for Updates…'
    );
    expect(checkUpdatesItem).toBeDefined();

    await checkUpdatesItem?.click?.();
    expect(checkForUpdatesManuallyMock).toHaveBeenCalledTimes(1);
  });
});
