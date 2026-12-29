#pragma once
#include <QElapsedTimer>
#include <QHash>
#include <QSet>
#include <QTimer>
#include <functional>
#include <optional>
#include "interfaces/DocumentTabs.h"
#include "ui/DockedOverlay.h"
#include "interfaces/ExampleGallery.h"
#include "GenerationActivity.h"
#include "WorkerFleet.h"
#include "interfaces/NodeCatalog.h"
#include "interfaces/NodeInfo.h"
#include "interfaces/PriceChip.h"
#include "graph/ProviderPricing.h"
#include "interfaces/NodeInspector.h"
#include "interfaces/Notifications.h"
#include "interfaces/PanelLayout.h"
#include "interfaces/StatusModel.h"
#include "interfaces/EditorCommands.h"
#include "interfaces/Selection.h"
#include "interfaces/RunState.h"
#include "interfaces/LiveSessionState.h"
#include "interfaces/Viewport.h"
#include "interfaces/FirstWorkflowGuide.h"
#include "interfaces/WorkflowHeader.h"
#include "server/SetupController.h"
#include "server/StoryDocumentSource.h"
#include "server/StoryboardMediaBrowser.h"
#include "server/StoryboardRenderController.h"
#include "entities/EditorEntityLibrary.h"
#include "nodetool/account/qt/AccountController.h"
#include "nodetool/account/qt/AccountServers.h"
#include "nodetool/account/qt/CloudBrowser.h"
#include "nodetool/account/qt/CloudDocument.h"
#include "server/PackSetup.h"
#include "server/ComfyBackend.h"
#include "document/WorkflowDocument.h"
#include "graph/WorkflowGraphModel.h"
#include "canvas/CanvasInteraction.h"
#include "canvas/EditorSceneApi.h"
#include "ui/QuickCanvas.h"
#include "server/WorkflowSession.h"
#include "host/EditorHost.h"
#include <nodetool/qt/receiver.h>
#include "run/BugReport.h"
#include "run/RunOutputModel.h"
#include "run/LiveSessionBackend.h"
#include "run/LiveSessionController.h"
#include "RunTraceController.h"
#include "run/NodeRuntimeModel.h"
#include "media/MediaResolver.h"
#include "properties/DynamicPortsController.h"
#include "properties/ModelPickerController.h"
#include "properties/AssetPickerController.h"
#include "properties/ResourcePickerController.h"
#include "ui/ChildSourceLoader.h"
#include "properties/DocumentPickerController.h"
#include "server/WorkflowBrowser.h"
#include "library/LibraryBrowser.h"
#include "server/ProjectFolder.h"
#include "ProjectFiles.h"
#include "server/WorkflowVersions.h"
#include <QDateTime>
#include <QJsonArray> // json-boundary: legacy catalog/command overloads
#include "run/PreviewSourceAssets.h"
#include <QMainWindow>
#include <QPointer>
#include <atomic>
class QTimer;
class QDialog;
class QMenu;
class QQmlEngine;
class QQuickWidget;
class QDockWidget;
class QBoxLayout;
class QStackedWidget;
namespace nodetool {
class CanvasOverlay;
struct EntryMenuRequest;
namespace node_editor { class LineageLayer; class LivePicturePanel; }
class InlinePropertyPresenter;
class InlineTitlePresenter;
class CanvasMediaPresenter;
class CardMediaLoader;
class CanvasDropController;
class CompatibleNodePicker;
struct EditorWindowOptions {
  // False for headless CLI invocations (--screenshot, --dump, --save, --replay)
  // so they never read the user's shared data folder or OS keychain.
  bool cloudAccount = true;
};
struct CodeSnippetSpec {
  QString nodeType;
  QString title;
  QString code;
  QJsonObject data; // json-boundary: dynamic snippet property defaults
  node_editor::schema::NodeMetadata metadata;
};
struct AudioPreferences {
  QString backend = QStringLiteral("system");
  QString deviceName;
  int sampleRate = 44100;
  bool operator==(const AudioPreferences &) const = default;
};
// UI thread only.
class EditorWindow final : public QMainWindow, private canvas::CanvasViewportHost {
  Q_OBJECT
  Q_PROPERTY(bool emptyCanvas READ emptyCanvas NOTIFY panelChanged)
  Q_PROPERTY(nodetool::node_editor::SetupController* setup READ setup CONSTANT)
  Q_PROPERTY(QString saveState READ saveState NOTIFY panelChanged)
  Q_PROPERTY(QString serverSaveState READ serverSaveState NOTIFY panelChanged)
  Q_PROPERTY(bool serverSyncAvailable READ serverSyncAvailable NOTIFY panelChanged)
  Q_PROPERTY(bool serverSyncNeedsAttention READ serverSyncNeedsAttention NOTIFY panelChanged)
  Q_PROPERTY(bool hasUnsavedChanges READ hasUnsavedChanges NOTIFY panelChanged)
  Q_PROPERTY(QVariantList outputMedia READ outputMedia NOTIFY mediaChanged)
  Q_PROPERTY(bool runActive READ runActive NOTIFY panelChanged)
  // Space or a pane double-click arms the catalog to add at that canvas point, as the web node menu does.
  Q_PROPERTY(bool catalogAtPointer READ catalogAtPointer NOTIFY catalogPlacementChanged)
  Q_PROPERTY(QString graphSummary READ graphSummary NOTIFY panelChanged)
public:
    // A failure banner's Report: opens a prefilled bug report. `source` names the surface.
    Q_SLOT void reportError(const QString &source, const QString &text);
    // Stops an active external MCP/agent edit from the AgentEditingBanner button.
    Q_SLOT void stopAgentEditing();
    // Agent/MCP workflow tools (ui_* manifest) dispatched on the UI thread.
    static QJsonArray agentToolManifest(); // json-boundary: MCP/agent tool schema manifest
    void dispatchAgentTool(const QString &name, const QJsonObject &arguments, // json-boundary: MCP/agent tool JSON protocol
                           std::function<void(QJsonObject)> reply);
    // Shows or hides the "An agent is editing" banner on the active canvas.
    void setAgentEditing(bool running, std::function<void()> onStop = {});
    // The currently active EditorHost (remote or local), or null.
    std::shared_ptr<node_editor::EditorHost> currentHost() const { return host_.lock(); }
    // Open workflow tabs for MCP presence and routing.
    QString workflowId() const;
    QStringList openWorkflowIds() const;
    EditorWindow *tabForWorkflow(const QString &id) const;
  explicit EditorWindow(QWidget *parent = nullptr, EditorWindowOptions options = {});
  ~EditorWindow() override;
  bool guideStarted() const { return guideStarted_; }
  bool guideVisible() const { return session_.connected() && setup_.firstWorkflowEligible() && !guideDismissed_ && (emptyCanvas() || guideStarted_); }
  QVariantList guideReadiness() const;
  bool emptyCanvas() const { return document_.nodeCount() == 0; }
  node_editor::SetupController *setup() { return &setup_; }
    node_editor::PackSetup *packSetup() { return tabOwner_ ? &tabOwner_->packSetup_ : &packSetup_; }
    // Where Comfy workflows run, shared by every tab and held by the root window.
    node_editor::ComfyBackend *comfyBackend() { return tabOwner_ ? &tabOwner_->comfy_ : &comfy_; }
    // useStartComfyWorkflow: a new Comfy workflow on the server, opened in a tab.
    void newComfyWorkflow();
    // PaneContextMenu "Add Comfy subgraph": a Subgraph node holding the Comfy
    // starter graph, with its derived ports, in one undo step.
    void addComfySubgraphAt(const QPointF &position);
    bool comfyWorkflowOpen() const { return comfyWorkflow_; }
    // The cost confirmation before renting a ComfyUI worker. A test answers it
    // instead of the dialog.
    void setComfyRentConfirm(std::function<bool(const QVariantMap &)> confirm) { comfyRentConfirm_ = std::move(confirm); }
    // The Generations panel's list, shared by every tab and held by the root window.
    nodetool::activity::GenerationActivity *generationActivity() { return tabOwner_ ? &tabOwner_->generations_ : &generations_; }
    // The root window has no panels of its own, so it returns the active tab's.
    node_editor::NodeCatalog *nodeCatalog();
    node_editor::DocumentTabs *documentTabs() { return activeEditor() == this ? &documentTabs_ : activeEditor()->documentTabs(); }
    node_editor::Notifications *notificationList() { return activeEditor() == this ? &notificationList_ : activeEditor()->notificationList(); }
    node_editor::WorkflowHeader *workflowHeader() { return activeEditor() == this ? &workflowHeader_ : activeEditor()->workflowHeader(); }
    node_editor::StatusModel *statusModel() { return activeEditor() == this ? &statusModel_ : activeEditor()->statusModel(); }
    node_editor::PanelLayout *panelLayout() { return activeEditor() == this ? &panelLayout_ : activeEditor()->panelLayout(); }
    node_editor::EditorCommands *editorCommands() { return activeEditor() == this ? &editorCommands_ : activeEditor()->editorCommands(); }
    node_editor::Viewport *viewport() { return activeEditor() == this ? &viewport_ : activeEditor()->viewport(); }
    node_editor::FirstWorkflowGuide *firstWorkflowGuide() { return activeEditor() == this ? &firstWorkflowGuide_ : activeEditor()->firstWorkflowGuide(); }
    node_editor::RunState *runState() { return activeEditor() == this ? &runState_ : activeEditor()->runState(); }
    node_editor::LiveSessionState *liveSessionState() { return activeEditor() == this ? &liveSessionState_ : activeEditor()->liveSessionState(); }
    node_editor::LiveSessionController *liveSessionController();
    node_editor::LivePicturePanel *livePicturePanel();
    bool liveSessionActive() const;
    bool liveOpenPending() const;
    bool openLiveSession(QString *error = nullptr);
    void closeLiveSession();
    void setLiveSessionFactory(node_editor::LiveSessionFactory factory);
    void setLiveSessionPreferences(const node_editor::LiveSessionPreferences &preferences);
    // Persisted audio preferences and Audio Settings modal dialog.
    void showAudioSettingsDialog();
    AudioPreferences audioPreferences() const;
    bool applyAudioPreferences(const AudioPreferences &preferences, QString *error = nullptr);
    void setAudioSettingsStore(std::function<AudioPreferences()> load,
                               std::function<void(const AudioPreferences &)> save);
    void setAudioDeviceEnumerator(node_editor::AudioDeviceEnumerator enumerator);
    node_editor::NodeInspector *nodeInspector() { return activeEditor() == this ? &nodeInspector_ : activeEditor()->nodeInspector(); }
    void syncPackSetup();
  void setupAction(const QString &name);
  QVariantList workflowTabs() const;
  int activeTab() const;
    QVariantList canvasStrips() const;
    void activateSurface(int index);
    void activateSurfaceForConflict(int index);
    bool closeSurface(int index);
    bool flushChild();
    bool hasPendingChildWrite() const;
    bool hasUnsyncedChildGraph() const;
    void commitPendingStoryEdits();
    // Rebuilds this inline surface and the surfaces between it and the
    // workflow from the graphs their parent nodes now store.
    void reloadChildChain();
    void closeChildSurfaces();
  void newTab();
  void activateTab(int index);
  bool closeTab(int index);
    // Workspace tab indices count the tabs of the active project, as the web
    // tab bar shows them. See web/src/stores/WorkspaceTabsStore.ts.
    QString projectName() const;
    QString activeProject() const;
    void dropTab(int source, int target, bool after);
    void showTabMenu(int index, const QPointF &global);
    void showProjectMenu(const QPointF &global);
    void showNewTabMenu(const QPointF &global);
    Q_INVOKABLE void closeOtherTabs(int index);
    Q_INVOKABLE void closeAllTabs();
    void renameTab(int index, const QString &name);
    void showTabToolTip(const QString &text, const QPointF &global);
    void setTabStripOffset(qreal offset);
    qreal tabStripOffset() const;
    void selectAdjacentTab(int step);
    void selectProject(const QString &project);
  Q_INVOKABLE void openChild();
  void showLinkedWorkflows();
  bool syncChild();
  void refreshChildReferences();
  // WorkflowLoader and AppLoader: loads the picked workflow or app and stores
  // its id and a copy of its graph on the node in one undo step.
  void loadChildSource(const QString &nodeId, const QString &kind, const QString &sourceId);
  // ComfyWorkflowLoader.tsx: the Run ComfyUI Workflow node's load dialog.
  void showComfyWorkflowDialog(const QString &nodeId);
  // CompositorEditorModal.tsx: the Compositor node's layout editor.
  void showCompositorLayoutDialog(const QString &nodeId);
  // Spacious code editor dialog for editing a node's code property from
  // either the inspector or the canvas inline overlay.
  void showCodeEditorDialog(const QString &nodeId, const QString &name, const QString &draft,
                            const QString &nodeType, const QString &title, bool writable);
  // Modal dialog for test-firing WebhookTrigger, EmailTrigger, or FileWatchTrigger
  // nodes with custom test payloads.
  void showTriggerTestDialog(const QString &nodeId);
  void restoreTabs(bool localOnly = false);
  void persistTabs() const;
  // The server this launch started from the app package. It listens on a new
  // port at every launch, so a tab connected to it is saved as "bundled" and
  // restored to this launch's URL (review F3). Set before restoreTabs().
  void setBundledServer(const QUrl &url);
  // Local mode (A7): opens an EditorHost on the data folder on a helper
  // thread and binds the panels that read through the host. The status bar
  // shows the writer-lock message when it opened read-only. Emits
  // localHostOpened for WorkflowSession, which binds it as its host.
  void openLocal(node_editor::EditorHost::LocalOptions options);
  std::shared_ptr<node_editor::EditorHost> localHost() const { return localHost_; }
  // What the saved tabs connect to. `own`: some tab names a server of its
  // own, which it keeps. `bundled`: some tab was connected to the bundled
  // server, so the editor starts it even when other tabs name their own
  // server (review F24). A record from before the "bundled" key counts as
  // bundled when its origin has the bundled server's form.
  struct SavedTabServers {
    bool own = false;
    bool bundled = false;
  };
  static SavedTabServers savedTabServers();
  EditorWindow *activeEditor() const;

  node_editor::WorkflowDocument *document() { return activeEditor() == this ? &document_ : activeEditor()->document(); }
  quint64 documentEpoch() const { return activeEditor() == this ? documentEpoch_ : activeEditor()->documentEpoch(); }
  quint64 credentialsEpoch() const { return activeEditor() == this ? credentialsEpoch_ : activeEditor()->credentialsEpoch(); }
  node_editor::WorkflowSession *session() { return activeEditor() == this ? &session_ : activeEditor()->session(); }
  node_editor::RunOutputModel *runOutput() { return activeEditor() == this ? &runOutput_ : activeEditor()->runOutput(); }
  node_editor::GenerationHistory *generationHistory() { return session()->generationHistory(); }
  QString pinnedGeneration() const;
  QStringList replayGenerations() const;
  bool pinGeneration(const QString &id);
  bool toggleReplayGeneration(const QString &id);
  bool clearReplayGenerations();
  node_editor::DynamicPortsController *dynamicPorts() { return activeEditor() == this ? &dynamicPorts_ : activeEditor()->dynamicPorts(); }
  node_editor::WorkflowBrowser *workflowBrowser() { return activeEditor() == this ? &browser_ : activeEditor()->workflowBrowser(); }
  bool browserVisible() const;
  bool filesVisible() const;
  bool libraryVisible() const;
  bool entitiesVisible() const;
  bool examplesVisible() const;
  // Opens the Entities dock panel and focuses/edits the given entity id.
  Q_SLOT void openEntity(const QString &entityId);
  Q_SLOT void openScriptFromStoryboard(const QString &scriptId, const QString &lineId = {});
  Q_SLOT void onEntitiesEdited();
  void openWorkflow(const QString &id);
  // Opens a document constant's document: a workflow in a new tab, other kinds in their editor.
  void openLinkedDocument(const QString &kind, const QString &id);
  // Opens a storyboard or a script ("storyboards" or "scripts") in a document tab.
  void openStoryDocument(const QString &kind, const QString &id);
  void deleteWorkflows(const QStringList &ids);
  std::optional<QString> editOpenWorkflow(const QString &id, const QVariantMap &patch);
  void deleteWorkflow(const QString &id, const QString &name);
  QVariantList outputMedia() const { return activeEditor() == this ? outputMedia_ : activeEditor()->outputMedia(); }
  bool runActive() const override;
  // The run queue the queue overlay shows through RunState. A change shows once the queue holds
  // for shownQueueDelayMs, so a burst of short preview runs does not flicker it.
  // The toolbars and the inspector read the same debounced state.
  QVariantList shownQueue() const { return shownQueue_; }
  bool shownRunActive() const { return shownActivity_.second; }
  static constexpr int shownQueueDelayMs = 300;
  bool outputVisible() const;
  bool catalogVisible() const;
  bool inspectorVisible() const;
  QString workflowName() const;
  QString graphSummary() const;
  bool miniMapVisible() const;
  // The web hides the mini-map until the user turns it on, and keeps the choice
  // for every workflow. See web/src/stores/MiniMapStore.ts.
  void setMiniMapVisible(bool visible);
  QString miniMapColorMode() const;
  // Accepts "default" and "type", keeps the choice for every workflow and remembers it.
  void setMiniMapColorMode(const QString &mode);
  // The color settings menu ("colors") or the node type legend ("legend"), below
  // the given global point, which is the bottom right of the button that opened it.
  void showMiniMapPopup(const QString &kind, const QPointF &anchorGlobal);
  void closeMiniMapPopup();
  bool zoomIsPreset() const;
  QVariantMap systemStats() const;
  // The connection as the web status bar names it: connected, connecting, offline or idle.
  QString connectionStatus() const;
  // "Reconnecting… (attempt N)" while the session retries and "Connection failed" after it gave up.
  QString connectionDetail() const;
  int nodeCount() const;
  int edgeCount() const;
  int queuedCount() const;
  bool queueAvailable() const;
    // The document bar's history. On an inline subgraph surface it is the
    // workflow's history, as WorkflowDocumentBar.tsx reads the workflow's
    // NodeStore, while Ctrl+Z keeps undoing the canvas on screen.
    bool canUndo() const;
    bool canRedo() const;
    void documentHistory(bool redo);
    // The document bar's save readout, as web/src/components/ui_primitives/SaveStatus.tsx
    // names it: saved, saving, dirty, error or readOnly, plus the server's
    // conflict and deleted states.
    QString documentSaveStatus() const;
    bool workflowRenamable() const;
    void renameWorkflow(const QString &name);
    QVariantList notifications() const;
    int unreadNotifications() const;
    // Adds a notification for every tab. type is error, warning, info or success.
    void notify(const QString &type, const QString &content);
    // Opens the notification list below the bell and marks every notification read.
    void showNotifications(const QPointF &global);
    // The web settings page of the connected server (SettingsHeaderButton.tsx).
    void openSettings();
    void copyText(const QString &text);
    // Opens the prefilled GitHub issue the web Report controls open, with this
    // tab's workflow and latest run filled in when the context has none.
    void reportBug(node_editor::BugReportContext context);
    // The per-run cost the server's preflight reports: available, caption.
    QVariantMap costEstimate() const;
    // Runs the selection `runs` times, each after the previous one completes
    // (web hooks/nodes/useRunSelectedNodes.ts).
    void runSelectedNodes(int runs);
    // The inspector's repeated Run selected: current and total, or empty.
    QVariantMap runProgress() const;
    bool traceVisible() const;
    bool versionsVisible() const;
    // The queue overlay lists its jobs: opened from the status bar or expanded.
    bool queueVisible() const;
    bool generationsVisible() const;
    bool workersVisible() const;
    // Loads the account's generations.list page into the Generations panel.
    void refreshGenerations();
    // Opens a workflow document ({name, graph}) in a new unsaved tab.
    void openWorkflowDocument(const QJsonObject &workflow); // json-boundary: wire workflow document payload
    // Opens a cloud workflow of the current account in its own tab, or
    // switches to the tab that has it. `role` is owner, editor or viewer.
    void openCloudDocument(const QString &documentId, const QString &role);
    // Reopens a cloud tab that persistTabs saved: connects the tab to the
    // local server that keeps its drafts and opens the document with the
    // account signed in to `cloudServer`. Without that account the tab
    // keeps the document's id and says to sign in.
    void restoreCloudDocument(const QUrl &localServer, const QString &cloudServer, const QString &documentId,
                              const QString &role);
    // Opens the Report issue for a failed job in the queue history.
    void reportJob(const QString &jobId);
    // Opens a queue job output's get_url in the browser, resolved against the server.
    void openJobOutput(const QString &url);
    // A status bar tab: opens its panel, or closes it when it is the open one (PanelBottom.tsx).
    void toggleStatusView(const QString &view);
  QVariantMap selectionInfo() const;
  int zoomPercent() const;
    QuickCanvas &canvas() const;
    EditorSceneApi *scene() const {
        if (activeEditor() != this) {
            return activeEditor()->scene();
        }
        ensureProjected();
        return canvas_ ? &canvas_->scene() : nullptr;
    }
  void authoredAction(const QString &id, const QString &command, quint64 epoch, quint64 credentials);
  Q_INVOKABLE void showToolTip(const QString &text);
  bool readOnly() const override { return !readOnlyReason().isEmpty(); }
  QString readOnlyReason() const;
  void presentation(const QVariantMap &roles);
  bool confirmOpen();
  QString selection() const { return activeEditor() == this ? selected_ : activeEditor()->selection(); }
  int selectedCount() const { return activeEditor() == this ? selectedIds().size() : activeEditor()->selectedCount(); }
  bool selectionDisabled() const;
  bool selectionMostlyDisabled() const;
  QVariantList catalog() const;
  QVariantList properties() const;
  QString saveState() const;
  QString serverSaveState() const;
  bool serverSyncAvailable() const { if (activeEditor() != this) return activeEditor()->serverSyncAvailable(); return !session_.serverUrl().isEmpty() || serverSyncNeedsAttention(); }
  bool serverSyncNeedsAttention() const { if (activeEditor() != this) return activeEditor()->serverSyncNeedsAttention(); return session_.conflictPending() || session_.autosaveState() == "error"; }
    bool hasUnsavedChanges() const {
        if (activeEditor() != this) {
            return activeEditor()->hasUnsavedChanges();
        }
        if (storyEditor_ && storyEditor_->property("hasPendingEdits").toBool()) {
            return true;
        }
        if (storyWorkspace_) {
            return storyWorkspace_->property("hasUnsavedChanges").toBool()
                || storyWorkspace_->property("dirty").toBool();
        }
        if (inlineChild_ && childParent_) {
            return childParent_->hasUnsavedChanges() || hasUnsyncedChildGraph();
        }
        // A cloud workflow keeps its edits in the local draft store.
        // confirmTabClose writes the last one, and asks when it can't.
        if (cloud_) {
            return false;
        }
        return !document_.undoStack()->isClean() || session_.conflictPending()
            || (session_.serverBound() && session_.dirty());
    }
  QString connectionState() const { if (activeEditor() != this) return activeEditor()->connectionState(); return session_.connected() ? tr("Connected") : tr("Disconnected"); }
  QString localFilePath() const { return activeEditor() == this ? file_ : activeEditor()->localFilePath(); }
  QString message() const { return activeEditor() == this ? message_ : activeEditor()->message(); }
  bool openFile(const QString &path);
  // Opens a workflow file in its own tab, or switches to the tab that has it.
  void openFileInTab(const QString &path);
  // Opens a bundled example (a file under :/editor/examples) in its own tab, as an
  // unsaved workflow, so Save asks for a path.
  void openExample(const QString &resource);
  bool saveFile(const QString &path);
  void addNode(const QString &type);
  void dragNode(const QString &type);
  bool catalogAtPointer() const { return activeEditor() == this ? catalogPoint_.has_value() : activeEditor()->catalogAtPointer(); }
  Q_INVOKABLE void cancelCatalogPlacement() override;
  Q_INVOKABLE void focusCanvas();
  // The floating node menu (web components/node_menu/NodeMenu.tsx). It opens at
  // the armed pointer point, or in the canvas center without one.
  void openNodeMenu();
  void closeNodeMenu();
  // The menu header drag moves the menu inside the canvas area.
  void moveNodeMenu(qreal dx, qreal dy);
  bool nodeMenuVisible() const;
  QStringList catalogRecent() const;
  QStringList catalogFavorites() const;
  void toggleCatalogFavorite(const QString &type);
  void clearCatalogFavorites();
  void clearCatalogRecent();
  Q_INVOKABLE void setProperty(const QString &name, const QVariant &value);
  bool commitProperty(const QString &nodeId, const QString &name, const QVariant &value);
  // commitProperty without the selection check, for an inspector edit that
  // finished as the press that ended it selected another node.
  bool commitFinishedEdit(const QString &nodeId, const QString &name, const QVariant &value);
  bool removeProperty(const QString &nodeId, const QString &name);
  Q_INVOKABLE void action(const QString &name) override;
  // An action that the user started from a button, menu or key. Zoom, fit and Focus
  // moves then animate as the web does. action() alone moves the view at once, so
  // harnesses and tests that read the result straight away see the final view.
  void userAction(const QString &name);
  // The More button of the card toolbar opens the node context menu below it.
  void showNodeMenu(const QPointF &global);
  // Fits every node into the canvas area the floating toolbar leaves free, and
  // keeps it fitted across panel changes until the user moves the view.
  void fit();
  QRectF unobstructedViewport() const;
  bool selectNode(const QString &resourceId);
  // Theme.Scheme values are Dark 2 and Light 3 in NodeTool.UiPrimitives.
  void setDarkTheme(bool dark);
  void setTypedCatalog(const QVector<node_editor::schema::NodeMetadata> &metadata);
  void setTypedCatalogWithIndex(const QVector<node_editor::schema::NodeMetadata> &metadata,
                                const QHash<QString, node_editor::schema::NodeMetadata> &indexed);
  void setCatalog(const QJsonArray &metadata); // json-boundary: legacy JSON overload
  QString shortcutCommand(int key, Qt::KeyboardModifiers modifiers) const override;
signals:
  // The local host opened (openLocal). WorkflowSession's local seam connects here.
  void localHostOpened(std::shared_ptr<nodetool::node_editor::EditorHost> host);
  void catalogPlacementChanged();
  void catalogRecentChanged();
  void catalogFavoritesChanged();
  void notificationsChanged();
  void costEstimateChanged();
  void tabsChanged();
  void documentEpochChanged();
  void credentialsEpochChanged();
  void panelChanged();
  void shownQueueChanged();
  void mediaChanged();
  void zoomChanged();
  void catalogChanged();
  // Tests observe that one selection change syncs the inspector once.
  void inspectorSynced();
  // Tests observe off-GUI-thread live asset preflight scheduling and retry count.
  void liveAssetPreflightScheduled(int retryCount);

protected:
  bool eventFilter(QObject *, QEvent *) override;
  void closeEvent(QCloseEvent *) override;
  void resizeEvent(QResizeEvent *) override;

private slots:
  // Opens or closes the Files panel, which shares the left side with the
  // workflow browser, the asset library and the examples. FilesPanel.qml's
  // close button calls it by name.
  void toggleFiles();
  void saveAs();
  void saveLocalCopyAs();
  // Documents/<workflow name>.json: where a file dialog for this tab starts.
  QString defaultSavePath() const;
private:
  // An edit to rerun: the node, an uncommitted value of one of its properties
  // ({"name", "value"}, empty for a committed edit), and whether only an
  // in-process run may serve it.
  struct InstantEdit {
    QString node;
    QJsonObject draft; // json-boundary: dynamic property draft payload
    bool localOnly = false;
  };
  struct ProjectSummary {
    QString id;
    QString name;
    bool operator==(const ProjectSummary &) const = default;
  };
  struct SourcePreviewEntry {
    QString node;
    QJsonValue value; // json-boundary: dynamic node preview value
    bool operator==(const SourcePreviewEntry &) const = default;
  };
  // Reruns an edited node and every node downstream of it. Upstream nodes
  // reuse their current generation (web buildDownstreamRunGraph).
  void instantRerun(const InstantEdit &edit);
  // Instant Update reruns every property edit. Without it, an edit from a card
  // body control still previews when the rerun runs in process, as the web's
  // live slider bodies do (web hooks/nodes/useLiveSliderWriter.ts).
  void scheduleInstantRerun(const QString &node, const QJsonObject &draft, bool cardBody, bool immediate); // json-boundary: dynamic property draft payload
  void previewCardEdit(const QJsonArray &commands) override; // json-boundary: document command batch
  // Live property changes: a property edit made while a run is in progress
  // goes to that run, so a node that reads its properties while it runs,
  // such as a synthesis node, follows the edit at once.
  // Starts to track run `id` with the document's saved properties.
  void trackLiveRun(const QString &id);
  // Sends the saved properties that differ from what the tracked run has.
  void sendLiveEdits();
  // Sends one value that is not in the document yet, such as a slider draft.
  void sendLiveDraft(const QString &node, const QString &name, const QJsonValue &value); // json-boundary: dynamic property value
  // Sends an ordered batch of live scalar updates without triggering graph recompiles.
  void sendLiveDraftBatch(const QString &node, const QVector<QPair<QString, QJsonValue>> &updates); // json-boundary: dynamic property batch
  // Restores the committed value when a live slider draft is cancelled (Escape / focus loss).
  void cancelLiveDraft(const QString &node, const QString &name, const QJsonValue &fallbackValue = {}); // json-boundary: dynamic fallback value
  void scheduleLiveAssetPreflight(std::uint64_t requestId, const QSet<QString> &assetIds, int retryCount);
  void finishOpenLiveSession(std::uint64_t requestId, bool preflightAssetsOk, const QSet<QString> &checkedAssetIds,
                             int retryCount);
  void setScrubbing(bool scrubbing);
  void showDynamicPortDialog(const QString &id, bool output, const QString &name, const QRectF &sceneAnchor);
  void clearDynamicPortDialogs();
  void showDynamicTypeMenu(const QString &id, const QString &name, const QRectF &sceneAnchor);
  QPointer<QDialog> dynamicPortDialog_;
  QPointer<QDialog> codeEditorDialog_;
  QPointer<QDialog> triggerTestDialog_;
  QPointer<QDialog> audioSettingsDialog_;
  std::function<AudioPreferences()> loadAudioPreferences_;
  std::function<void(const AudioPreferences &)> saveAudioPreferences_;
  node_editor::AudioDeviceEnumerator audioDeviceEnumerator_;
  void seedLiveControllerAudioPreferences(node_editor::LiveSessionController &controller) const;
  QHash<QString, QVariantMap> triggerTestDrafts_;
  void fireTriggerWithPayload(const QString &nodeId, const QJsonObject &payload); // json-boundary: trigger_event payload
  EditorWindow(QWidget *parent, EditorWindow *tabOwner, EditorWindowOptions options = {});
  EditorWindow *tabOwner_ = nullptr;
  std::optional<QPointF> catalogPoint_;
  void armCatalogPlacement(const QPointF &scenePosition) override;
  void rememberRecentNode(const QString &type);
  QList<EditorWindow *> tabs_;
  EditorWindow *activeEditor_ = nullptr;
  QStackedWidget *tabStack_ = nullptr;
  QString requestedWorkflow_;
  // A document tab hosts a storyboard or a script editor in place of the canvas.
  QPointer<node_editor::StoryDocumentSource> storySource_;
  QPointer<node_editor::StoryboardRenderController> storyRenders_;
  QPointer<node_editor::StoryboardMediaBrowser> storyMedia_;
  QPointer<QObject> storyEditor_;
  QPointer<QObject> storyWorkspace_;
  QString storyId_;
  QPointer<EditorWindow> childParent_;
  QString childNode_;
    bool inlineChild_ = false;
    // The workflow surface an inline subgraph surface belongs to, or this window.
    // From a subgraph tab the web document bar, run toolbar, run output and
    // status counts all use that workflow (WorkflowEditorSurface.tsx).
    EditorWindow *workflowHost();
    const EditorWindow *workflowHost() const;
    // Shows the workflow host's run output in this subgraph surface's run interfaces.
    void followHostRuns();
    // The run output this surface's run interfaces show: its own, or its workflow host's.
    node_editor::RunOutputModel *shownRunOutput_ = nullptr;
    QPointer<EditorWindow> shownSurface_;
    QTimer *childWriteTimer_ = nullptr;
  node_editor::schema::Graph syncedChildGraph_;
  quint64 childParentEpoch_ = 0;
  bool childSyncing_ = false;
  QUrl tabsOrigin_;
  QString tabsToken_, tabsUser_;
  bool tabsDark_ = true;
  void notifyTabs();
    QList<EditorWindow *> visibleTabs() const;
    QString projectKey() const;
    QString browserProjectId() const;
    // Gives the session, the folder notice and the file banner the tab's
    // project and open workflow.
    void syncOpenProject();
    // Whether the document came from a project folder's workflow file
    // (packages/project-services/src/workflow-file.ts). That file names
    // itself by its file name and holds no name field.
    bool projectWorkflowFile() const;
    void closeTabs(const QList<EditorWindow *> &targets, EditorWindow *keep);
    void installTabShortcuts();
    void harvestProjects(const QVariantList &projects);
    void populateProjectMenu();
    QVariantList projectEntries() const;
    QQuickWidget *tabBarWidget() const;
    QString assignedProject_;
    QVector<ProjectSummary> projects_;
    QString projectsAccount_;
    QHash<QString, QPointer<EditorWindow>> projectActive_;
    QPointer<QQuickWidget> projectMenu_;
    QVariantList tabSignature_;
    qreal tabStripOffset_ = 0;
    bool discardApproved_ = false;
  bool confirmTabClose(bool closeAfterSave = false);
  bool confirmInlineClose();
  QList<QPointer<EditorWindow>> inlineDescendantsOf(const EditorWindow *root) const;
  bool closeAfterServerSave_ = false;
  quint64 documentEpoch_ = 0;
  quint64 credentialsEpoch_ = 0;
  void showWorkflowDetails(const QString &kind);
  void showServerSync();
  // The share dialog of the tab's cloud workflow, for its owner.
  void showShareDialog();
  // The review sheet of Publish to Cloud and Synchronize for the active
  // project (technical design WP2.8).
  void showTransferDialog();
  bool transferAvailable() const;
  void showRunTrace();
  void showGenerations();
  void showWorkers();
  void showQueue();
  // Loads a workflow document into this tab, with `file` as its file or none.
  bool openDocument(const QByteArray &json, const QString &file);
  void toggleQueue();
  void showCanvasDrops();
  QPointer<QDialog> canvasDropDialog_;
  bool canvasDropsPending_ = false;
  QPointer<QDialog> serverSyncDialog_;
  bool conflictPresented_ = false;
  void syncLineage();
  void scheduleLineage();
  bool lineagePending_ = false;
  node_editor::LineageLayer *lineage_ = nullptr;
  bool apply(const QJsonObject &command) override; // json-boundary: document command dispatch
  bool knownNodeType(const QString &type) const override;
  // clearOverlap moves the new card vertically off the top-level cards it would cover,
  // as a node menu add does (web hooks/useCreateNode.ts resolveVerticalOverlap).
  bool addNodeAt(const QString &type, const QPointF &position, bool clearOverlap = false) override;
  // The node type a quick-add command ("Add Prompt") creates, or empty.
  static QString quickAddNodeType(const QString &command) {
    if (command == QLatin1String("Add Prompt")) { return QStringLiteral("nodetool.text.Prompt"); }
    if (command == QLatin1String("Add Text to Image")) { return QStringLiteral("nodetool.image.TextToImage"); }
    if (command == QLatin1String("Add Text to Video")) { return QStringLiteral("nodetool.video.TextToVideo"); }
    if (command == QLatin1String("Add Agent")) { return QStringLiteral("nodetool.agents.Agent"); }
    return {};
  }
  // Web useAddConnectedNode: a node of `type` beside `sourceId`'s output, wired into `targetPort`.
  bool addConnectedNode(const QString &sourceId, const QString &outputName, const QString &type, const QString &targetPort);
  void autoLayout(bool selectedOnly);
  void refresh() override;
  void showBrowser(bool visible);
  void loadBrowser();
  // Opens or closes the Examples panel, which shares the left side with the
  // workflow browser, the asset library and the entities panel.
  void toggleExamples();
  // Opens or closes the Entities dock panel on the left side.
  void toggleEntities();
  // The bundled examples: resource, name, description and tags of each file
  // under :/editor/examples.
  static QVariantList bundledExamples();
  // Adds an entry per bundled example to the menu, grouped by first tag. An entry opens
  // its example on this window, which passes it to the active tab.
  void addExampleActions(QMenu *menu);
  // The menu bar of the window that owns the tabs (EditorAppMenu.cpp).
  void installApplicationMenu();
  void showSystemInformation();
  void syncRuntimePreviews();
  void syncSourcePreviews();
  QStringList selectedIds() const override;
  QList<bool> selectedRunnableStates() const;
  bool singleRunnableCardSelected() const;
  std::unique_ptr<CanvasOverlay> canvasOverlay(const QString &file, const QVariantMap &properties, qreal z);
  QQuickWidget *panel(const QString &file, const QVariantMap &properties = {});
  void syncNodeCatalog();
  void syncNodeCatalogNodes();
  QQuickWidget *ensureCatalogPanel();
  QQuickWidget *ensureNodeMenu();
  QDockWidget *ensureBrowserDock();
  QDockWidget *ensureFilesDock();
  QDockWidget *ensureLibraryDock();
  QDockWidget *ensureEntitiesDock();
  QDockWidget *ensureExamplesDock();
  QDockWidget *ensureInspectorDock();
  QDockWidget *ensureOutputDock();
  QDockWidget *ensureLiveDock();
  node_editor::LiveSessionController *ensureLiveController();
  void syncNodeInspector();
  void syncDocumentTabs();
  void syncNotifications();
  void syncChrome();
  // Copies the shown queue and the session state into the run interfaces.
  void syncRuns();
  // Copies the zoom and the mini-map color mode into the viewport interface.
  void syncViewport();
  Q_SLOT void layoutOverlays();
  // The queue overlay's drag from its header grip (QueueOverlay.qml). A move
  // follows the pointer inside the canvas, and the drop docks it to the nearer
  // edges and keeps that position for every tab in QSettings.
  Q_SLOT void moveQueue(double dx, double dy);
  Q_SLOT void finishQueueMove();
  // Arrow keys on the grip move it by these pixels. Home resets it to the canvas's top-left.
  Q_SLOT void nudgeQueue(double dx, double dy);
  Q_SLOT void resetQueuePosition();
  // The canvas rectangle in central widget coordinates, and the overlay size inside it.
  QRect queueArea() const;
  QSize queueSize(const QRect &area) const;
  void setQueuePosition(std::optional<node_editor::docked_overlay::Position> position);
  void syncInspector();
  // Applies a node click or a programmatic selection to the inspector. It does
  // nothing when the selection change already synced the inspector.
  void inspectNode(const QString &resourceId);
  // Each panelChanged() makes QML evaluate every panel binding again. All
  // changes in one event-loop pass share one deferred emit.
  Q_SLOT void schedulePanelChanged();
  void flushPanelChanged();
  bool panelChangePending_ = false;
  // GenerationHistory copies the full document. Selection changes reuse it.
  bool historyWorkflowStale_ = true;
  bool selectingNode_ = false;
  void zoomBy(double factor);
  void zoomUnderCursor(double factor) override;
  void panBy(QPoint delta) override;
  static bool mouseNavigation();
  void applyFit();
  void revealSelection();
  // Moves the view the least distance that shows the card whole.
  void revealNode(const QString &resourceId);
  // Opens the keyboard connection picker on the focused node's Tab-focused handle.
  void openFocusedHandlePicker() override;
  // Pastes the example's graph with its first top-level node at `at`, as one step.
  bool pasteExample(const QString &key, const QPointF &at) override;
  // The view that fits every node, as the zoom and the scene point at the viewport center.
  struct ViewTarget { double zoom = 1; QPointF center; };
  ViewTarget fitTarget() const;
  // Moves the view to the zoom and viewport-center scene point. It animates over
  // durationMs with the web's cubic ease, and lands at once for a zero duration,
  // reduced motion or a hidden window. Any earlier move is dropped.
  void moveViewTo(double zoom, const QPointF &viewCenter, int durationMs);
  void cancelViewAnimation() override;
  // The viewport center that puts a scene point in the middle of the canvas the overlays leave free.
  QPointF centerOnArea(const QPointF &scenePoint, double zoom) const;
  void zoomTo(double zoom);
  void fitView();
  void fitSelection();
  // The duration of a viewport move: the given one for an action that the user started, otherwise zero.
  int viewMs(int durationMs) const { return userViewInput_ ? durationMs : 0; }
  bool userViewInput_ = false;
  void focusSelectedNode();
  // ui_primitives Metrics.motionNormal, delivered with the presentation roles.
  int motionNormalMs_ = 200;
  // Queues one pass after a dock or window resize. A refit request makes fit
  // mode fit again. A selection alone never changes the zoom.
  void scheduleViewportSettle(bool refit = false);
  // The width the docked inspector takes from the canvas, or 0 when hidden.
  int inspectorInset() const;
  // The web slides the inspector over the canvas and pans only when it covers a
  // node, never changing the zoom (hooks/useClearInspectorOverlap.ts).
  // A programmatic selection has no pointer gesture to follow, so it pans at once.
  void clearInspectorOverlap(int inset, bool instant);
  bool fitActive_ = false;
  bool settlePending_ = false;
  bool refitRequested_ = false;
  bool revealPending_ = false;
  QSize settledViewport_;
  int settledInspectorInset_ = 0;
  void showMoreMenu();
  // Floats the selection toolbar over the selected card, or at the top center of
  // the canvas for a group, a comment or several nodes.
  void positionSelectionToolbar();
  // NodeSelectionToolbar.tsx delays the card toolbar 200 ms (useDelayedVisibility) so a
  // click that starts a drag does not flash it. Each selected card has its own delay,
  // which restarts when the card is deselected or dragged.
  QHash<QString, qint64> toolbarSelectedAt_;
  QElapsedTimer toolbarClock_;
  QTimer toolbarDelay_;
  QJsonArray dragGroupCommands(const QJsonObject &positions, QtNodes::NodeId group, bool detach) override; // json-boundary: CanvasViewportHost command batch
  QJsonArray expandParentCommands(const QJsonObject &positions, const QStringList &dragged, const QStringList &detached); // json-boundary: document command batch
  void showActionMenu(const QString &kind, const QPoint &position);
  bool menuActionEnabled(const QString &name) const;
  // Context menus are Quick popups on a transparent overlay (EditorMenus.cpp).
  friend class ContextMenuBuilder;
  QQuickWidget *showEntryMenu(const EntryMenuRequest &request);
  void showContextMenu(const QString &kind, const QPoint &globalPosition, const QString &nodeId = {}, const QString &edgeId = {}, const QPointF &scenePosition = {});
  void toggleCommandMenu();
  void showFindPanel();
  void revealFound(const QString &resourceId);
  // NodeInfoPanel.tsx: Ctrl+I shows the first selected node's info beside it.
  void toggleNodeInfo();
  void closeNodeInfo();
  void syncNodeInfo();
  void positionNodeInfo();
  // The FAL or KIE price chip under the one selected card (FalPricingFooter.tsx,
  // KieCreditsFooter.tsx), and its popover's account requests.
  void syncPriceChip();
  Q_SLOT void positionPriceChip();
  void togglePricePopover();
  // Opens the node menu at a namespace path, with a search term.
  void openNodeMenuAt(const QStringList &path, const QString &term);
  void focusNode(const QString &resourceId);
  bool contextAction(const QString &name);
  bool selectConnected(const QString &direction);
  void selectSameType(const QString &nodeId);
  void convertNodeType(const QString &nodeId, const QString &type, const QString &inputName);
  QPointer<QQuickWidget> contextMenuHost_;
  QPointer<QQuickWidget> commandPanel_;
  QPointer<QQuickWidget> findPanel_;
  QPointer<QObject> viewAnimation_;

    node_editor::PackSetup packSetup_;
    // The root window's Comfy target. Owned by value, UI thread. Tabs reach it
    // through comfyBackend() and never in their destructors.
    node_editor::ComfyBackend comfy_;
    // This tab's catalog before the Comfy records join it, and the records of
    // the Comfy targets it has loaded (see nextComfyRecords).
    QVector<node_editor::schema::NodeMetadata> baseCatalog_, comfyRecords_;
    quint64 comfyCatalogEpoch_ = 0;
    bool comfyWorkflow_ = false, comfyCatalogLoaded_ = false, comfyCatalogLoading_ = false;
    void installComfy();
    void syncComfyWorkflow();
    void reloadComfyCatalog();
    void syncComfyTarget();
    void showComfyTargetMenu();
    void addComfyRentActions(QMenu &menu);
    bool confirmComfyRent(const QVariantMap &preset);
    std::function<bool(const QVariantMap &)> comfyRentConfirm_;
    // The root window's generations, which every tab's Generations panel reads
    // through generationActivity(). Owned by value, UI thread, destroyed with
    // the root window after its tabs and their panels.
    nodetool::activity::GenerationActivity generations_;
    // The root window's GPU workers, which every tab's Workers panel reads.
    // Owned by value, UI thread, destroyed with the root window after its
    // tabs and their panels.
    nodetool::workers::WorkerFleet workers_;
    // What this tab's Catalog and NodeMenu panels read and do. Owned by value,
    // UI thread, destroyed with the tab after its panels (~EditorWindow deletes
    // them first).
    node_editor::NodeCatalog nodeCatalog_;
    bool nodeCatalogDirty_ = true;
    bool nodeCatalogExposed_ = false;
    // Cached QVariantList of NodeCatalog entries shared across non-Comfy tabs on
    // tabOwner_ so opening the node menu in multiple tabs reuses one CoW list.
    QVariantList cachedCatalogEntries_;
    quint64 catalogGeneration_ = 0;
    quint64 cachedCatalogGeneration_ = 0;
    // What this tab's Inspector panel, its property fields and its History tab
    // read and do. Owned by value, UI thread, destroyed with the tab after its
    // panels.
    node_editor::NodeInspector nodeInspector_;
    // What this tab's node info overlay (NodeInfoPanel.qml) reads and does.
    // Owned by value, UI thread, destroyed with the tab after its panels.
    node_editor::NodeInfo nodeInfo_;
    // What this tab's price chip overlay (ProviderPriceChip.qml) reads and does.
    // Owned by value, UI thread, destroyed with the tab after its panels.
    node_editor::PriceChip priceChip_;
    // The bundled list prices, loaded on the first priced node. Owned by value, UI thread.
    node_editor::PricingBundle pricingBundle_;
    QString priceEstimateEndpoint_;
    // Answers to an earlier popover opening are dropped.
    quint64 priceRequest_ = 0;
    // What this tab's TabBar and CanvasTabStrip panels read and do, and what
    // its TabBar and notification list read about notifications. The tab
    // state lives in the root window; each tab copies it into its own objects.
    // Owned by value, UI thread, destroyed with the tab after its panels.
    node_editor::DocumentTabs documentTabs_;
    node_editor::Notifications notificationList_;
    // What this tab's HeaderRow reads about the document, and what its Rail
    // and HeaderRow read about open panels. Owned by value, UI thread,
    // destroyed with the tab after its panels.
    node_editor::WorkflowHeader workflowHeader_;
    node_editor::PanelLayout panelLayout_;
    // What this tab's StatusBar reads about the server and the graph. Owned by
    // value, UI thread, destroyed with the tab after its panels.
    node_editor::StatusModel statusModel_;
    // What this tab's canvas Toolbar, SelectionToolbar and group controls
    // read about commands, the selection and runs. Owned by value, UI thread,
    // destroyed with the tab.
    node_editor::EditorCommands editorCommands_;
    node_editor::Selection selection_;
    node_editor::RunState runState_;
    // What this tab's LiveTransportPanel reads and does. Owned by value, UI thread,
    // destroyed with the tab after livePanel_ and liveController_.
    node_editor::LiveSessionState liveSessionState_;
    // What this tab's zoom readout, mini-map buttons and their popups read
    // about the view. Owned by value, UI thread, destroyed with the tab.
    node_editor::Viewport viewport_;
    // What this tab's first-workflow guide reads and does. Owned by value, UI
    // thread, destroyed with the tab.
    node_editor::FirstWorkflowGuide firstWorkflowGuide_;
    QUrl packOrigin_;
    QString packToken_, packUser_;
    // The session's host from the last hostChanged, for calls made on demand.
    // Cleared on serverChanged. The session owns it.
    std::weak_ptr<node_editor::EditorHost> host_;
    // Whether the last hostChanged gave a server host.
    bool remoteHost() const;
  // Local mode: owned here, shared with the panels bound to it. Its deleter
  // shuts it down off the UI thread. A server host replaces it.
  std::shared_ptr<node_editor::EditorHost> localHost_;
  QString localDetail_;
  std::shared_ptr<nodetool::qt::Receiver> localReceiver_ = nodetool::qt::Receiver::create(this);
  nodetool::Task localOpen_;
  // Binds the local host openLocal opened, unless a server was chosen meanwhile.
  void localOpenDone(nodetool::Result<std::shared_ptr<node_editor::EditorHost>> opened);
  void bindHost(const std::shared_ptr<node_editor::EditorHost> &host);
  node_editor::SetupController setup_;
  QPointer<QDialog> setupDialog_;
  bool guideStarted_ = false, guideDismissed_ = false;
  std::unique_ptr<CanvasOverlay> setupGuide_;
  // The window owner creates the one engine its tabs share, so the compiled QML
  // types and the Theme singleton exist once. It outlives the tabs, which the
  // owner deletes in its destructor body.
  QQmlEngine *engine_ = nullptr;
  // The cloud servers and their accounts the status bar shows. The window
  // owner creates them and its tabs borrow them, so the owner's destructor
  // ends them after the tabs.
  std::unique_ptr<nodetool::account::qt::AccountServers> accountServers_;
  // The tab owner's project locks (WP2.13), which every tab's ProjectFolder
  // borrows. The owner deletes its tabs before its members, so they give
  // their counts back first.
  std::unique_ptr<nodetool::account::ProjectLocks> projectLocks_;
  // Owner only: the bundled server of this launch, empty without one.
  QUrl bundledServer_;
  // The Cloud and Shared with me groups the tabs' workflow browsers show,
  // for the current server's account. Owner only, declared after the
  // servers so it ends first.
  std::unique_ptr<nodetool::account::qt::CloudBrowser> cloudBrowser_;
  // A tab's open cloud workflow (PRD "Open and edit a cloud document"). It
  // keeps every edit in the local server's draft store and sends it. Null
  // for a file, server or new workflow. Destroyed with the tab, which
  // writes the last edit to disk.
  std::unique_ptr<nodetool::account::qt::CloudDocument> cloud_;
  QString cloudId_;
  // `owner`, `editor` or `viewer`, as the Cloud list gave it.
  QString cloudRole_;
  // The server the cloud workflow was opened from.
  QString cloudOrigin_;
  // The canonical server and the account the cloud document is open under.
  QString cloudServerKey_;
  QString cloudAccountId_;
  // Set while the opened revision loads, so the load is not sent as an edit.
  bool cloudLoading_ = false;
  void startCloudDocument(std::shared_ptr<nodetool::account::AccountSession> session, const QString &documentId,
                          const QString &role);
  QMainWindow *dockHost_ = nullptr;
  // The node library overlays the canvas column, as the fixed web left panel does.
  QPointer<QQuickWidget> catalogPanel_;
  // A child of dockHost_ over the canvas. Qt parent ownership deletes it.
  QPointer<QQuickWidget> nodeMenu_;
  void layoutCatalog();
  // Keeps the node menu inside the canvas area at `topLeft`, in dockHost_ coordinates.
  void placeNodeMenu(QPoint topLeft);
  // The status bar is the bottom panel's tab strip while the Output panel is open (PanelBottom.tsx).
  QQuickWidget *statusBar_ = nullptr;
  QBoxLayout *statusColumn_ = nullptr;
  // Opens the run output (Logs) panel at the height of the other status bar views.
  void showOutput();
  QVariantList notifications_;
  QDateTime notificationsSeen_;
  QPointer<QQuickWidget> notificationPopup_;
  qint64 notificationsClosedAtMs_ = 0;
  QVariantMap costEstimate_;
  QTimer *costTimer_ = nullptr;
  void requestCostEstimate();
  void initializePanels();
  int runsTotal_ = 0, runsCurrent_ = 0;
  QString runsJob_;
  QDockWidget *inspectorDock_ = nullptr;
  // Per-tab async tool account state (drops in-flight host calls on reconnect).
  // Shared with pending async host callbacks so replies arriving after tab teardown drop safely.
  struct AgentToolState;
  std::shared_ptr<AgentToolState> agentTools_;
  void initializeAgentTools();
  std::unique_ptr<CanvasOverlay> agentBannerOverlay_;
  bool agentEditing_ = false;
  std::function<void()> stopAgentEdit_;
  std::unique_ptr<CanvasOverlay> toolbarOverlay_;
  std::unique_ptr<CanvasOverlay> queueOverlay_;
  // The dropped queue position, or nothing for the canvas's top-left corner.
  std::optional<node_editor::docked_overlay::Position> queuePosition_;
  // The queue overlay's top-left while the user drags it.
  std::optional<QPoint> queueDragPoint_;
  quint64 instantUpdateGeneration_ = 0;
  bool canvasReducedMotion_ = false;
  bool instantUpdate_ = false;
  // The latest edit made while an in-process run was active. It reruns when
  // that run settles, so the result follows the last edit.
  std::optional<InstantEdit> instantPending_;
  // The run that takes live property changes, or empty.
  QString liveRun_;
  // The saved properties of each node as liveRun_ has them: the document's
  // values when the run was submitted, then each value sent to it. A node
  // added after the submit is absent, because the run does not have it.
  QHash<QString, QJsonObject> liveProperties_; // json-boundary: dynamic node property map
  // Whether liveRun_ plays live audio until it is stopped.
  bool liveRunPlays_ = false;
  // True from a card slider preview until its last rerun settles. Running
  // animations stay still meanwhile, as the web's live-scrubbing class does.
  bool scrubbing_ = false;
  // True while instantRerun submits a preview run. runSubmitted fires inside
  // that call, so it can mark the run as silent.
  bool submittingPreview_ = false;
  // Preview runs not yet terminal. Their progress sets no message.
  QSet<QString> previewRuns_;
  // Whether any run, and a run of this workflow, is active in a queue.
  QPair<bool, bool> queueActivity(const QVariantList &queue) const;
  void updateShownQueue(bool settled);
  QVariantList shownQueue_;
  QPair<bool, bool> shownActivity_{false, false};
  QVariantList pendingQueue_;
  // Parented to this window. It fires when a queue change has held.
  QTimer *shownQueueTimer_ = nullptr;
  std::unique_ptr<CanvasOverlay> selectionOverlay_;
  // The node info panel, a child of the canvas host deleted by ~EditorWindow before
  // nodeInfo_. nodeInfoId_ is the node it shows, empty while it is hidden.
  std::unique_ptr<CanvasOverlay> nodeInfoOverlay_;
  // The price chip, a child of the canvas host deleted by ~EditorWindow before priceChip_.
  std::unique_ptr<CanvasOverlay> priceChipOverlay_;
  QString nodeInfoId_;
  // True while the selection toolbar floats over its card instead of the canvas top.
  bool selectionToolbarFloating_ = false;
  InlinePropertyPresenter *inlinePresenter_ = nullptr;
  InlineTitlePresenter *inlineTitle_ = nullptr;
  CanvasMediaPresenter *canvasMedia_ = nullptr;
  CardMediaLoader *cardMediaLoader_ = nullptr;
  CanvasDropController *canvasDrops_ = nullptr;
  CompatibleNodePicker *compatiblePicker_ = nullptr;
  std::unique_ptr<CanvasOverlay> viewportOverlay_;
  std::unique_ptr<CanvasOverlay> miniMapControls_;
  std::unique_ptr<CanvasOverlay> miniMapPopup_;
  QString miniMapColorMode_ = "default";
  bool inspectorDismissed_ = false;
  bool catalogAutoHidden_ = false;
  bool miniMapVisible_ = false;
  node_editor::WorkflowDocument document_;
  node_editor::DynamicPortsController dynamicPorts_;
  node_editor::WorkflowBrowser browser_;
  node_editor::LibraryBrowser library_;
  node_editor::EditorEntityLibrary entities_;
  node_editor::ProjectFolder projectFolder_;
  // The rail's Files view of the same folder (NodeTool.Files).
  files::ProjectFiles projectFiles_;
  node_editor::ExampleGallery exampleGallery_;
  QDockWidget *browserDock_ = nullptr;
  QDockWidget *filesDock_ = nullptr;
  QDockWidget *libraryDock_ = nullptr;
  QDockWidget *entitiesDock_ = nullptr;
  QDockWidget *examplesDock_ = nullptr;
  bool browserRestoreCatalog_ = false;
  bool browserLoadingProjects_ = false;
  quint64 browserEpoch_ = 0;
  node_editor::WorkflowSession session_;
  node_editor::WorkflowVersions versions_{&session_, &document_};
  node_editor::RunOutputModel runOutput_;
  // Values that Preview nodes show without a run: the `value` of a wired input or constant node.
  node_editor::RunOutputModel sourcePreviews_;
  node_editor::PreviewSourceAssets previewAssets_;
  QVector<SourcePreviewEntry> sourcePreviewValues_;
  runtrace::RunTraceController runTrace_;
  node_editor::NodeRuntimeModel runtime_;
  node_editor::MediaResolver mediaResolver_;
  node_editor::ModelPickerController modelPicker_;
  node_editor::AssetPickerController assetPicker_;
  node_editor::ResourcePickerController resourcePicker_;
  // Loads the source a Workflow or App node runs, through this tab's host.
  node_editor::ChildSourceLoader childSources_;
    node_editor::DocumentPickerController documentPicker_;
  QDockWidget *outputDock_ = nullptr;
  struct LiveOpenBridge {
      // Touched on the UI thread only; nulled in closeLiveSession() and ~EditorWindow().
      EditorWindow *owner = nullptr;
      // Atomic cancel flag read on the preflight worker thread and set on UI thread.
      std::atomic<bool> cancelled{false};
  };
  QDockWidget *liveDock_ = nullptr;
  QPointer<node_editor::LivePicturePanel> livePanel_;
  std::unique_ptr<node_editor::LiveSessionController> liveController_;
  std::shared_ptr<LiveOpenBridge> liveOpenBridge_ = std::make_shared<LiveOpenBridge>();
  bool liveCustomFactory_ = false;
  bool liveOpenPending_ = false;
  std::uint64_t liveOpenRequestId_ = 0;
  WorkflowGraphModel model_;
  std::unique_ptr<QuickCanvas> canvas_;
  QVector<node_editor::schema::NodeMetadata> metadata_;
  QHash<QString, node_editor::schema::NodeMetadata> metadataByType_;
  // Code snippets keyed by their menu node type, read from the generated
  // resource on the first catalog (scripts/generate-code-snippets.mjs).
  QHash<QString, CodeSnippetSpec> codeSnippets_;
  QString selected_, message_, file_, run_;
  QVariantList outputMedia_;
  QHash<QString, QVariant> runtimePreviewSources_;
  QString previewRun_;
  bool refreshPending_ = false;
    bool syncingSession_ = false;
    bool documentReplaced_ = false;
    void requestRefresh();
    void ensureProjected() const;
  CanvasSurface &viewportSurface() const override;
  bool usesMouseNavigation() const override;
  int dragDistance() const override;
  void clearLineageSelection() override;
  void disableFit() override { fitActive_ = false; }
  bool canvasKeysBlocked() const override;
  void scheduleViewportRelease(quint64 epoch) override;
  void invalidateGesture();
  bool rubberBandSelectionPending_ = false;
  QTimer *runPanelTimer_ = nullptr;
  std::optional<QPointF> lastPaste_;
  QPoint pasteMenuPosition_;
};
} // namespace nodetool
