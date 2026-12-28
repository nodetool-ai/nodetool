#include "canvas/GraphCanvas.h"
#include "canvas/MiniMapItem.h"
#include "ui/CanvasOverlay.h"
#include "ui/LivePicturePanel.h"
#include "document/ChildPorts.h"
#include "EditorWindow.h"
#include "run/GenerationWorkflow.h"
#include "nodetool/account/project_lock.h"
#include "media/LocalMediaStore.h"
#include "graph/CardBodies.h"
#include "document/GroupIntoSubgraph.h"
#include "InspectorClearance.h"
#include "host/HostCall.h"
#include "host/PanelBindings.h"
#include "library/LocalAssetPreviews.h"
#include <QDateTime>
#include <QAbstractAnimation>
#include <QEasingCurve>
#include <QVariantAnimation>
#include "graph/CatalogCategories.h"
#include "graph/CatalogSearch.h"
#include "layout/AutoLayout.h"
#include "layout/SelectionLayout.h"
#include <QMap>
#include <QJSValue>
#include <QtQml/QQmlExtensionPlugin>
#include <QTextBlock>
#include <QDrag>
#include <memory>
#include <QDragEnterEvent>
#include <QMimeData>
#include <QUuid>
#include "graph/InlinePropertyPresenter.h"
#include "graph/InlineTitlePresenter.h"
#include "graph/CanvasMediaPresenter.h"
#include "graph/CardMediaLoader.h"
#include "graph/CanvasDropController.h"
#include "graph/NodeCreation.h"
#include "graph/CompatibleNodePicker.h"

#include "host/EditorHostContext.h"
#include "server/EditorModelCatalogController.h"
#include <mutex>

Q_IMPORT_QML_PLUGIN(NodeTool_ModelPickerPlugin)
Q_IMPORT_QML_PLUGIN(NodeTool_NodeEditorPlugin)
Q_IMPORT_QML_PLUGIN(NodeTool_FilesPlugin)
Q_IMPORT_QML_PLUGIN(NodeTool_ProjectFolderPlugin)
Q_IMPORT_QML_PLUGIN(NodeTool_WorkersPlugin)
Q_IMPORT_QML_PLUGIN(NodeTool_RunTracePlugin)
Q_IMPORT_QML_PLUGIN(NodeTool_StoryboardPlugin)
Q_IMPORT_QML_PLUGIN(NodeTool_ScriptPlugin)
Q_IMPORT_QML_PLUGIN(NodeTool_EntitiesPlugin)
#include "graph/CompatibleNodePlacement.h"
#include "graph/LineageLayer.h"
#include "graph/NodeFocus.h"
#include "properties/PropertyFields.h"
#include <QApplication>
#include <QClipboard>
#include <QCloseEvent>
#include <QDockWidget>
#include <QDebug>
#include <QDialog>
#include <QFile>
#include <QFileDialog>
#include <QRegularExpression>
#include <QStandardPaths>
#include <QDir>
#include <QFileInfo>
#include <QCursor>
#include <optional>
#include "ui/QuickCanvas.h"
#include <qtnodes/AbstractNodeGeometry.hpp>
#include <QHBoxLayout>
#include <QInputDialog>
#include <QCompleter>
#include <QComboBox>
#include <QLineEdit>
#include <QJsonDocument> // json-boundary: file/clipboard/cloud draft/snippet JSON codec
#include <QKeyEvent>
#include "EntryMenu.h"
#include <QMenu>
#include <QMenuBar>
#include <QMessageBox>
#include <QQmlComponent>
#include <QQmlContext>
#include <QQmlEngine>
#include <QQuickItem>
#include <QQuickWidget>
#include <QScopedValueRollback>
#include <QSaveFile>
#include <QSettings>
#include <QScreen>
#include <QStackedWidget>
#include <QSignalBlocker>
#include <QSet>
#include <QThreadPool>
#include <QTimer>
#include <QToolTip>
#include <QDesktopServices>
#include <QUndoStack>
#include <QVBoxLayout>
#include <QNativeGestureEvent>
#include <QWheelEvent>
#include <algorithm>
#include <cmath>
#include <utility>
#include <QtQml/QQmlExtensionPlugin>
Q_IMPORT_QML_PLUGIN(NodeTool_OutputViewsPlugin)
namespace nodetool {
namespace {
// The web node menu lists code snippets as virtual node types. Choosing one
// creates a Code node with the snippet's code (web/src/config/snippetMetadata.ts).
QHash<QString, CodeSnippetSpec> loadCodeSnippets() {
  QFile file(":/editor/code/snippets.json");
  if (!file.open(QIODevice::ReadOnly)) { return {}; }
  QHash<QString, CodeSnippetSpec> snippets;
  for (const auto &value : QJsonDocument::fromJson(file.readAll())["snippets"].toArray()) { // json-boundary: bundled snippets.json resource decode
    const auto snippet = value.toObject();
    CodeSnippetSpec entry;
    entry.nodeType = snippet["node_type"].toString();
    entry.title = snippet["title"].toString();
    entry.code = snippet["code"].toString();
    entry.data = snippet["data"].toObject();
    entry.metadata = node_editor::schema::NodeMetadata::fromJson(snippet["metadata"].toObject());
    snippets.insert(entry.nodeType, std::move(entry));
  }
  return snippets;
}
// Snippets appear only when the catalog has the Code node they create.
QVector<node_editor::schema::NodeMetadata> withCodeSnippets(
    const QVector<node_editor::schema::NodeMetadata> &metadata,
    const QHash<QString, CodeSnippetSpec> &snippets) {
  QSet<QString> types;
  std::optional<node_editor::schema::NodeMetadata> codeNode;
  for (const auto &node : metadata) {
    types.insert(node.node_type);
    if (node.node_type == QLatin1String("nodetool.code.Code")) { codeNode = node; }
  }
  if (!codeNode) { return metadata; }
  bool anyMissing = false;
  for (auto it = snippets.cbegin(); it != snippets.cend(); ++it) {
    if (!types.contains(it.key())) { anyMissing = true; break; }
  }
  if (!anyMissing) { return metadata; }
  const auto codeNodeJson = codeNode->toJson();
  auto result = metadata;
  for (auto it = snippets.cbegin(); it != snippets.cend(); ++it) {
    if (types.contains(it.key())) { continue; }
    // Every create path reads this entry, so each one makes a Code node (createNativeNodeTyped).
    auto entry = it.value().metadata;
    entry.extras.insert(QStringLiteral("code_snippet"),
                        QJsonObject{{"code", it.value().code}, {"title", it.value().title}, // json-boundary: virtual snippet metadata extra
                                    {"data", it.value().data}, {"code_node", codeNodeJson}});
    result.append(std::move(entry));
  }
  return result;
}

QHash<QString, node_editor::schema::NodeMetadata> indexCatalogMetadata(
    const QVector<node_editor::schema::NodeMetadata> &metadata) {
  QHash<QString, node_editor::schema::NodeMetadata> byType;
  byType.reserve(metadata.size());
  for (const auto &entry : metadata) {
    const auto type = !entry.node_type.isEmpty() ? entry.node_type : entry.extras.value(QStringLiteral("type")).toString();
    if (!type.isEmpty()) { byType.insert(type, entry); }
  }
  return byType;
}
constexpr int narrowWindowWidth = 1000;
constexpr int compactToolbarWidth = 480;
// NodeSelectionToolbar.tsx TOOLBAR_SHOW_DELAY.
constexpr qint64 toolbarShowDelayMs = 200;
const QMap<QString, node_editor::layout::SelectionAction> selectionActions{
    {"Align left", node_editor::layout::SelectionAction::AlignLeft},
    {"Align center", node_editor::layout::SelectionAction::AlignCenter},
    {"Align right", node_editor::layout::SelectionAction::AlignRight},
    {"Align top", node_editor::layout::SelectionAction::AlignTop},
    {"Align middle", node_editor::layout::SelectionAction::AlignMiddle},
    {"Align bottom", node_editor::layout::SelectionAction::AlignBottom},
    {"Distribute horizontally", node_editor::layout::SelectionAction::DistributeHorizontal},
    {"Distribute vertically", node_editor::layout::SelectionAction::DistributeVertical},
    {"Stack selection", node_editor::layout::SelectionAction::Stack},
    {"Arrange grid", node_editor::layout::SelectionAction::Grid}};
} // namespace
EditorWindow::EditorWindow(QWidget *parent, EditorWindowOptions options)
    : EditorWindow(parent, nullptr, options) {}
EditorWindow::EditorWindow(QWidget *parent, EditorWindow *tabOwner, EditorWindowOptions options)
    : QMainWindow(parent),
      tabOwner_(tabOwner),
      dynamicPorts_(&document_, tabOwner ? this : nullptr),
      model_(tabOwner ? this : nullptr),
      modelPicker_(this, tabOwner ? tabOwner->modelPicker_.pickerHost() : nullptr) {
  if (tabOwner_) {
    projectFolder_.setLocks(tabOwner_->projectLocks_.get());
  }
  if (!tabOwner_) {
    projectLocks_ = std::make_unique<nodetool::account::ProjectLocks>("node-editor");
    resize(1440, 900);
    tabStack_ = new QStackedWidget(this);
    setCentralWidget(tabStack_);
    engine_ = new QQmlEngine(this);
    {
      static std::once_flag registerOnce;
      std::call_once(registerOnce, [] {
        // Expose ModelCatalogController in NodeTool.ModelPicker so shared
        // NodeTool.Storyboard dialogs (ShotRenderDialog.qml) resolve models
        // from the active EditorHost.
        qmlRegisterType<node_editor::EditorModelCatalogController>(
            "NodeTool.ModelPicker", 1, 0, "ModelCatalogController");
      });
    }
    // Interactive runs only, so offscreen tests and headless export/capture
    // runs never read the user's OS keychain (matching native/timeline).
    if (options.cloudAccount && QGuiApplication::platformName() != QLatin1String("offscreen")) {
      accountServers_ = std::make_unique<nodetool::account::qt::AccountServers>(
          nodetool::account::qt::sharedDataDir(), nodetool::account::qt::cloudServerOrigin(),
          [](const std::string &origin) {
            nodetool::account::qt::AccountServices services;
            services.dataDir = nodetool::account::qt::sharedDataDir();
            services.serverOrigin = origin;
            services.app = "node-editor";
            return services;
          },
          QSettings().value(QStringLiteral("cloud/server")).toString().toStdString());
      cloudBrowser_ = std::make_unique<nodetool::account::qt::CloudBrowser>("workflow");
      cloudBrowser_->setAccount(accountServers_->current());
      connect(accountServers_.get(), &nodetool::account::qt::AccountServers::currentChanged, this, [this] {
        QSettings().setValue(QStringLiteral("cloud/server"), accountServers_->currentServer());
        cloudBrowser_->setAccount(accountServers_->current());
      });
      connect(cloudBrowser_.get(), &nodetool::account::qt::CloudBrowser::openRequested, this,
              [this](const QString &kind, const QString &documentId, const QString &, const QString &role) {
                if (kind == QLatin1String("workflow")) { openCloudDocument(documentId, role); }
              });
      connect(accountServers_.get(), &nodetool::account::qt::AccountServers::browserRequested, this,
              [](const QUrl &url, nodetool::account::qt::AccountController *account) {
                if (!QDesktopServices::openUrl(url)) {
                  account->browserNotOpened();
                }
              });
    }
    // Panels are QQuickWidgets sized to their strip, so an overlay tooltip clips there.
    // Ui.Tooltip hands its text to the window, which forwards it to the active tab.
    if (auto *tooltips = engine_->singletonInstance<QObject *>("NodeTool.UiPrimitives", "TooltipHost")) {
      tooltips->setProperty("routeToHost", true);
      const auto *meta = tooltips->metaObject();
      connect(tooltips, meta->method(meta->indexOfSignal("requested(QString)")), this,
              metaObject()->method(metaObject()->indexOfMethod("showToolTip(QString)")));
    }
    newTab();
    installTabShortcuts();
    installApplicationMenu();
    // Open as workflow rebuilds a recorded generation as the web's eject does.
    generations_.setWorkflowBuilder([](const nodetool::activity::RecordedGenerationRequest &request) {
      return node_editor::recordedGenerationWorkflow({.provider = request.provider, .model = request.model, .capability = request.capability,
                                                      .prompt = request.prompt, .params = request.params},
                                                     QStringLiteral("Open as workflow"));
    });
    // The shared Generations list asks the active tab, which holds the session.
    connect(&generations_, &nodetool::activity::GenerationActivity::refreshRequested, this, [this] { activeEditor_->refreshGenerations(); });
    connect(&generations_, &nodetool::activity::GenerationActivity::openSourceRequested, this, &EditorWindow::openWorkflow);
    connect(&generations_, &nodetool::activity::GenerationActivity::openAsWorkflowRequested, this,
            [this](const QJsonObject &workflow) { activeEditor_->openWorkflowDocument(workflow); }); // json-boundary: generation workflow payload
    connect(&generations_, &nodetool::activity::GenerationActivity::errorOccurred, this, [this](const QString &message) { notify("error", message); });
    // Every tab's status bar counts the running generations.
    connect(&generations_, &nodetool::activity::GenerationActivity::rowsChanged, this, [this] {
      for (auto *tab : tabs_) { tab->schedulePanelChanged(); }
    });
    installComfy();
    return;
  }
  setWindowTitle(tr("NodeTool Workflow[*]"));
  resize(1440, 900);
  connect(&document_, &node_editor::WorkflowDocument::replaced, this, [this] {
    // A loaded workflow has other nodes than the run or live session in progress.
    closeLiveSession();
    trackLiveRun({});
    if (lineage_) { lineage_->clear(); }
    model_.resetOnNextProjection();
    documentReplaced_ = true;
    ++documentEpoch_;
    runTrace_.setWorkflow(document_.workflowId(), document_.workflowName());
    QTimer::singleShot(0, this, [this] { modelPicker_.fillWorkflowDefaultsTyped(&document_, metadataByType_); });
    if (!childSyncing_) {
        closeChildSurfaces();
    }
    invalidateGesture();
    guideStarted_ = false;
    guideDismissed_ = false;
    emit documentEpochChanged();
    QTimer::singleShot(0, this, &EditorWindow::refreshChildReferences);
  });
  installComfy();
  // A new Connect resets the setup state. The host it opens arrives through hostChanged.
  connect(&session_, &node_editor::WorkflowSession::serverChanged, this, [this] { setup_.setHost(nullptr); host_.reset(); });
  // Every prediction a run on this socket reports reaches the shared Generations list.
  connect(&session_, &node_editor::WorkflowSession::predictionReceived, this, [this](const QJsonObject &message) { // json-boundary: prediction wire signal
    generationActivity()->ingestPrediction(message, QDateTime::currentMSecsSinceEpoch());
  });
    connect(&session_, &node_editor::WorkflowSession::serverChanged, this,
            [this] {
        packOrigin_ = session_.serverUrl();
        packToken_ = session_.token();
        packUser_ = session_.userId();
        syncPackSetup();
    });

  connect(&session_, &node_editor::WorkflowSession::serverChanged, this, [this] {
    guideStarted_ = false;
    guideDismissed_ = false;
    refresh();
  });
  connect(&setup_, &node_editor::SetupController::registryRefreshRequested, &session_, &node_editor::WorkflowSession::loadCatalog);
    connect(&setup_, &node_editor::SetupController::registryRefreshRequested, this, [this] {
        packSetup()->refresh();
    });
  connect(&setup_, &node_editor::SetupController::templateChosen, this, [this](const QJsonObject &workflow) { // json-boundary: setup template signal payload
    if (readOnly()) { return; }
    session_.openWorkflow(workflow["id"].toString());
    if (setupDialog_) { setupDialog_->close(); }
  });
    setup_.setInstallScope(tabOwner_ ? tabOwner_ : this);
    connect(&setup_, &node_editor::SetupController::runtimeOfferRequested, this, [this] {
        QTimer::singleShot(0, this, [this] { setupAction("runtime-offer"); });
    });
    connect(&setup_, &node_editor::SetupController::changed, this, [this] {
        refresh();
        setup_.offerWorkflowTyped(document_.workflowId(), document_.typedGraph().nodes, metadata_);
    });
  // Catalog state goes down to the interface, and its requests come back here.
  // Entries are materialized lazily on the first Catalog/NodeMenu open (or
  // explicit nodeCatalog() read) so hidden tabs do not marshal 3,400+ nodes
  // into QVariantMaps and QML JS arrays at startup.
  connect(this, &EditorWindow::catalogChanged, this, [this] {
    nodeCatalogDirty_ = true;
    if (catalogPanel_ || nodeMenu_ || nodeCatalogExposed_) { syncNodeCatalogNodes(); }
  });
  connect(this, &EditorWindow::catalogRecentChanged, this, [this] { nodeCatalog_.setRecent(catalogRecent()); });
  connect(this, &EditorWindow::catalogFavoritesChanged, this, [this] { nodeCatalog_.setFavorites(catalogFavorites()); });
  connect(this, &EditorWindow::panelChanged, this, [this] { nodeCatalog_.setReadOnly(readOnly()); });
  connect(&nodeCatalog_, &node_editor::NodeCatalog::addRequested, this, &EditorWindow::addNode);
  connect(&nodeCatalog_, &node_editor::NodeCatalog::dragRequested, this, &EditorWindow::dragNode);
  connect(&nodeCatalog_, &node_editor::NodeCatalog::toggleFavoriteRequested, this, &EditorWindow::toggleCatalogFavorite);
  connect(&nodeCatalog_, &node_editor::NodeCatalog::clearFavoritesRequested, this, &EditorWindow::clearCatalogFavorites);
  connect(&nodeCatalog_, &node_editor::NodeCatalog::clearRecentRequested, this, &EditorWindow::clearCatalogRecent);
  connect(&nodeCatalog_, &node_editor::NodeCatalog::closeMenuRequested, this, &EditorWindow::closeNodeMenu);
  connect(&nodeCatalog_, &node_editor::NodeCatalog::moveMenuRequested, this, &EditorWindow::moveNodeMenu);
  syncNodeCatalog();
  // The inspector's state goes down the same way.
  connect(this, &EditorWindow::panelChanged, this, &EditorWindow::syncNodeInspector);
  connect(this, &EditorWindow::shownQueueChanged, this, [this] { nodeInspector_.setRunning(shownRunActive()); });
  connect(this, &EditorWindow::costEstimateChanged, this, [this] { nodeInspector_.setCostEstimate(costEstimate()); });
  connect(this, &EditorWindow::documentEpochChanged, this, [this] { nodeInspector_.fields()->setDocumentEpoch(documentEpoch()); });
  connect(this, &EditorWindow::credentialsEpochChanged, this, [this] { nodeInspector_.fields()->setCredentialsEpoch(credentialsEpoch()); });
  connect(&nodeInspector_, &node_editor::NodeInspector::clearSelectionRequested, this, [this] { action("Clear selection"); });
  connect(&nodeInspector_, &node_editor::NodeInspector::focusNodeRequested, this, [this] { userAction("Focus node"); });
  // The node info panel: panelChanged covers document, title and run error changes.
  connect(this, &EditorWindow::panelChanged, this, &EditorWindow::syncNodeInfo);
  connect(this, &EditorWindow::documentEpochChanged, this, &EditorWindow::closeNodeInfo);
  connect(&nodeInfo_, &node_editor::NodeInfo::closeRequested, this, &EditorWindow::closeNodeInfo);
  connect(&nodeInfo_, &node_editor::NodeInfo::focusRequested, this, [this] { focusNode(nodeInfo_.nodeId()); });
  connect(&nodeInfo_, &node_editor::NodeInfo::namespaceRequested, this,
          [this](const QString &nodeNamespace) { openNodeMenuAt(nodeNamespace.split('.', Qt::SkipEmptyParts), {}); });
  connect(&nodeInfo_, &node_editor::NodeInfo::tagSearchRequested, this, [this](const QString &tag) { openNodeMenuAt({}, tag); });
  connect(&nodeInspector_, &node_editor::NodeInspector::runSelectedRequested, this, &EditorWindow::runSelectedNodes);
  // A field commits an edit that ended, which can arrive after the click that ended it selected another node.
  connect(nodeInspector_.fields(), &node_editor::PropertyHost::commitRequested, this, &EditorWindow::commitFinishedEdit);
  connect(nodeInspector_.fields(), &node_editor::PropertyHost::removeRequested, this, &EditorWindow::removeProperty);
  connect(nodeInspector_.fields(), &node_editor::PropertyHost::reportRequested, this, [this](const QString &source, const QString &text) { reportBug({.source = source, .errorText = text}); });
  connect(nodeInspector_.fields(), &node_editor::PropertyHost::codeEditorRequested, this, &EditorWindow::showCodeEditorDialog);
  connect(nodeInspector_.history(), &node_editor::GenerationReplay::pinRequested, this, &EditorWindow::pinGeneration);
  connect(nodeInspector_.history(), &node_editor::GenerationReplay::toggleReplayRequested, this, &EditorWindow::toggleReplayGeneration);
  connect(nodeInspector_.history(), &node_editor::GenerationReplay::clearReplayRequested, this, &EditorWindow::clearReplayGenerations);
  nodeInspector_.setDynamicPorts(&dynamicPorts_);
  // The tab bar's state lives in the root window, which tells every tab.
  connect(this, &EditorWindow::tabsChanged, this, &EditorWindow::syncDocumentTabs);
  connect(this, &EditorWindow::notificationsChanged, this, &EditorWindow::syncNotifications);
  connect(&documentTabs_, &node_editor::DocumentTabs::newTabRequested, this, &EditorWindow::newTab);
  connect(&documentTabs_, &node_editor::DocumentTabs::activateTabRequested, this, &EditorWindow::activateTab);
  connect(&documentTabs_, &node_editor::DocumentTabs::closeTabRequested, this, &EditorWindow::closeTab);
  connect(&documentTabs_, &node_editor::DocumentTabs::dropTabRequested, this, &EditorWindow::dropTab);
  connect(&documentTabs_, &node_editor::DocumentTabs::renameTabRequested, this, &EditorWindow::renameTab);
  connect(&documentTabs_, &node_editor::DocumentTabs::tabMenuRequested, this, &EditorWindow::showTabMenu);
  connect(&documentTabs_, &node_editor::DocumentTabs::projectMenuRequested, this, &EditorWindow::showProjectMenu);
  connect(&documentTabs_, &node_editor::DocumentTabs::newTabMenuRequested, this, &EditorWindow::showNewTabMenu);
  connect(&documentTabs_, &node_editor::DocumentTabs::toolTipRequested, this, &EditorWindow::showTabToolTip);
  connect(&documentTabs_, &node_editor::DocumentTabs::stripScrolled, this, &EditorWindow::setTabStripOffset);
  connect(&documentTabs_, &node_editor::DocumentTabs::activateSurfaceRequested, this, &EditorWindow::activateSurface);
  connect(&documentTabs_, &node_editor::DocumentTabs::closeSurfaceRequested, this, &EditorWindow::closeSurface);
  connect(&documentTabs_, &node_editor::DocumentTabs::settingsRequested, this, &EditorWindow::openSettings);
  connect(&notificationList_, &node_editor::Notifications::openRequested, this, &EditorWindow::showNotifications);
  connect(&notificationList_, &node_editor::Notifications::copyRequested, this, &EditorWindow::copyText);
  connect(&notificationList_, &node_editor::Notifications::reportRequested, this, [this](const QString &text) {
    (activeEditor_ ? activeEditor_ : this)->reportBug({.source = QStringLiteral("Error notification"), .errorText = text});
  });
  syncDocumentTabs();
  syncNotifications();
  // The document bar and the rail read the state every panel change carries.
  connect(this, &EditorWindow::panelChanged, this, &EditorWindow::syncChrome);
  connect(&workflowHeader_, &node_editor::WorkflowHeader::renameRequested, this, &EditorWindow::renameWorkflow);
  connect(&workflowHeader_, &node_editor::WorkflowHeader::undoRequested, this, [this] { documentHistory(false); });
  connect(&workflowHeader_, &node_editor::WorkflowHeader::redoRequested, this, [this] { documentHistory(true); });
  connect(&workflowHeader_, &node_editor::WorkflowHeader::saveToServerRequested, this, [this] { action("Server Save"); });
  connect(&workflowHeader_, &node_editor::WorkflowHeader::serverSyncRequested, this, [this] { action("Server sync"); });
  connect(&workflowHeader_, &node_editor::WorkflowHeader::actionRequested, this, [this](const QString &name) {
    if (menuActionEnabled(name)) { userAction(name); }
  });
  connect(&workflowHeader_, &node_editor::WorkflowHeader::toolTipRequested, this, &EditorWindow::showToolTip);
  connect(&panelLayout_, &node_editor::PanelLayout::toggleBrowserRequested, this, [this] { action("Workflows"); });
  connect(&panelLayout_, &node_editor::PanelLayout::toggleLibraryRequested, this, [this] { action("Library"); });
  connect(&panelLayout_, &node_editor::PanelLayout::toggleEntitiesRequested, this, [this] { action("Entities"); });
  connect(&panelLayout_, &node_editor::PanelLayout::toggleExamplesRequested, this, [this] { action("Examples"); });
  connect(&panelLayout_, &node_editor::PanelLayout::toggleFilesRequested, this, [this] { action("Files"); });
  connect(&panelLayout_, &node_editor::PanelLayout::projectsRequested, this, &EditorWindow::showProjectMenu);
  connect(&panelLayout_, &node_editor::PanelLayout::toggleCatalogRequested, this, [this] { action("Toggle nodes"); });
  connect(&panelLayout_, &node_editor::PanelLayout::toggleInspectorRequested, this, [this] { action("Toggle inspector"); });
  connect(&panelLayout_, &node_editor::PanelLayout::togglePanelRequested, this, [this] { action("Toggle panel"); });
  connect(&panelLayout_, &node_editor::PanelLayout::miniMapRequested, this, &EditorWindow::setMiniMapVisible);
  connect(&panelLayout_, &node_editor::PanelLayout::statusViewRequested, this, &EditorWindow::toggleStatusView);
  connect(&statusModel_, &node_editor::StatusModel::connectRequested, this, [this] { action("Connect"); });
  connect(&statusModel_, &node_editor::StatusModel::reconnectRequested, this, [this] { action("Reconnect"); });
  connect(&statusModel_, &node_editor::StatusModel::queueRequested, this, [this] { action("Queue"); });
  connect(&statusModel_, &node_editor::StatusModel::reportRequested, this, [this](const QString &source, const QString &text) { reportBug({.source = source, .errorText = text}); });
  connect(&statusModel_, &node_editor::StatusModel::toolTipRequested, this, &EditorWindow::showToolTip);
  connect(&editorCommands_, &node_editor::EditorCommands::commandRequested, this, [this](const QString &command) { action(command); });
  connect(&editorCommands_, &node_editor::EditorCommands::presentationRequested, this, &EditorWindow::presentation);
  connect(&selection_, &node_editor::Selection::nodeMenuRequested, this, &EditorWindow::showNodeMenu);
  connect(&runState_, &node_editor::RunState::authoredRequested, this, &EditorWindow::authoredAction);
  connect(&viewport_, &node_editor::Viewport::commandRequested, this, &EditorWindow::userAction);
  connect(&viewport_, &node_editor::Viewport::popupRequested, this, &EditorWindow::showMiniMapPopup);
  connect(&viewport_, &node_editor::Viewport::colorModeRequested, this, &EditorWindow::setMiniMapColorMode);
  connect(&viewport_, &node_editor::Viewport::closePopupRequested, this, &EditorWindow::closeMiniMapPopup);
  connect(&firstWorkflowGuide_, &node_editor::FirstWorkflowGuide::actionRequested, this, &EditorWindow::setupAction);
  connect(&nodeCatalog_, &node_editor::NodeCatalog::runtimesRequested, this, [this] { setupAction("dependencies"); });
  engine_ = tabOwner_->engine_;
  // The property editors, the inspector's history and the card editors reach
  // the resolver and the pickers through the property host.
  nodeInspector_.fields()->setServices({.media = &mediaResolver_,
                                        .modelPicker = &modelPicker_,
                                        .assetPicker = &assetPicker_,
                                        .resourcePicker = &resourcePicker_,
                                        .documentPicker = &documentPicker_});
  model_.setRuntimeModel(&runtime_);
  connect(&session_, &node_editor::WorkflowSession::generationsChanged, this, &EditorWindow::schedulePanelChanged);
  connect(&session_, &node_editor::WorkflowSession::serverChanged, this, [this] {
    const auto origin = session_.serverUrl();
    const auto token = session_.token();
    const auto userId = session_.userId();
    auto owner = tabOwner_ ? tabOwner_ : this;
    if (owner->tabsOrigin_ != origin || owner->tabsToken_ != token || owner->tabsUser_ != userId) {
      owner->tabsOrigin_ = origin; owner->tabsToken_ = token; owner->tabsUser_ = userId;
      for (auto tab : owner->tabs_) {
        if (tab == this) { continue; }
        if (origin.isEmpty()) { tab->session_.disconnectFromServer(); }
        else { tab->session_.connectToServer(origin, token, userId); }
      }
    }
    invalidateGesture();
    ++credentialsEpoch_;
    emit credentialsEpochChanged();
    runtime_.reset();
    runOutput_.reset();
    model_.clearValidationIssues();
    if (serverSyncDialog_) { serverSyncDialog_->close(); }
    conflictPresented_ = false;
    if (lineage_) { lineage_->setSelectedLinkIds({}); }
    ++browserEpoch_;
    browserLoadingProjects_ = false;
    // A server change revokes the old host before the new one opens, and the
    // session reports no null host for it.
    browser_.setHost(nullptr);
    browser_.expectHost(!origin.isEmpty());
    // The tree lists once the new host opens (bindProjectFiles below).
    projectFiles_.setBackend(origin, {});
    exampleGallery_.setHost(nullptr);
    node_editor::setLibraryHost(library_, nullptr);
    entities_.setHost(nullptr);
    node_editor::setProjectFolderHost(projectFolder_, nullptr);
    previewAssets_.setHost(nullptr);
    if (browserVisible() && !origin.isEmpty()) { loadBrowser(); }
    if (libraryVisible()) { library_.refresh(); }
    if (entitiesVisible()) { entities_.reload(); }
    if (examplesVisible()) { exampleGallery_.refresh(); }
    if (canvas_) { refresh(); }
  });
  // Classes moved in A2 read only through the host. It opens after the
  // connect, and each runs the load it was asked for while it had none.
  connect(&session_, &node_editor::WorkflowSession::hostChanged, this, [this](const std::shared_ptr<node_editor::EditorHost> &host) {
    // A server host replaces local mode, and a local open still in flight ends.
    if (host) { localOpen_ = {}; localHost_.reset(); localDetail_.clear(); }
    bindHost(host);
  });
  // Without a host the waiting loads would never finish, so they fail with the reason.
  connect(&session_, &node_editor::WorkflowSession::hostFailed, this, [this](const QString &message) {
    browserLoadingProjects_ = false;
    browser_.failWaiting(message);
    assetPicker_.failWaiting(message);
    documentPicker_.failWaiting(message);
    resourcePicker_.failWaiting(message);
    childSources_.failWaiting(message);
  });
  connect(&previewAssets_, &node_editor::PreviewSourceAssets::changed, this, [this] { syncRuntimePreviews(); });
  connect(&browser_, &node_editor::WorkflowBrowser::changed, this, [this] {
    schedulePanelChanged();
    if (browserLoadingProjects_ && !browser_.projectsLoading()) {
      browserLoadingProjects_ = false;
      if (browser_.error().isEmpty()) { browser_.refresh(); browser_.loadTriggers(); }
    }
  });
  connect(&library_, &node_editor::LibraryBrowser::changed, this, &EditorWindow::schedulePanelChanged);
  connect(&browser_, &node_editor::WorkflowBrowser::created, this, &EditorWindow::openWorkflow);
  connect(&browser_, &node_editor::WorkflowBrowser::openRequested, this, &EditorWindow::openWorkflow);
  connect(&browser_, &node_editor::WorkflowBrowser::deleteRequested, this, &EditorWindow::deleteWorkflow);
  connect(&browser_, &node_editor::WorkflowBrowser::deleteSelectedRequested, this, &EditorWindow::deleteWorkflows);
  connect(&browser_, &node_editor::WorkflowBrowser::reloadRequested, this, [this] { action("Refresh workflows"); });
  browser_.setOpenWorkflowEditor([this](const QString &id, const QVariantMap &patch) { return editOpenWorkflow(id, patch); });
  // A Connect clears the previews. The host it opens arrives through hostChanged.
  connect(&session_, &node_editor::WorkflowSession::serverChanged, this, [this] { mediaResolver_.setHost(nullptr); });
  // The trace queries once the new host opens (bindRunTrace).
  connect(&session_, &node_editor::WorkflowSession::serverChanged, &runTrace_, [this] { runTrace_.setQuery({}); });
  connect(&session_, &node_editor::WorkflowSession::serverChanged, &modelPicker_, [this] { modelPicker_.setHost(nullptr); });
  connect(&modelPicker_, &node_editor::ModelPickerController::providerSettingsRequested, this, [this](const QUrl &url, const QString &) {
    if (url.isEmpty()) { openSettings(); }
  });
  // A new Connect revokes the old host without a null hostChanged.
  connect(&session_, &node_editor::WorkflowSession::serverChanged, this, [this] {
    const auto origin = session_.serverUrl();
    resourcePicker_.setHost(nullptr); childSources_.setHost(nullptr);
    resourcePicker_.expectHost(!origin.isEmpty()); childSources_.expectHost(!origin.isEmpty());
    assetPicker_.setHost(nullptr); documentPicker_.setHost(nullptr);
    assetPicker_.expectHost(!origin.isEmpty()); documentPicker_.expectHost(!origin.isEmpty());
  });
  // A running job sends many messages each second. Panels follow at most
  // every 100 ms, because each panel refresh re-evaluates many bindings.
  runPanelTimer_ = new QTimer(this);
  runPanelTimer_->setSingleShot(true);
  runPanelTimer_->setInterval(100);
  connect(runPanelTimer_, &QTimer::timeout, this, &EditorWindow::schedulePanelChanged);
  connect(&runOutput_, &node_editor::RunOutputModel::changed, this, [this] {
    runtime_.selectRun(runOutput_.selectedRunId());
    syncRuntimePreviews();
    if (!runPanelTimer_->isActive()) { runPanelTimer_->start(); }
  });
  // After the lambda above, so the run output reads the run the runtime selected.
  shownRunOutput_ = &runOutput_;
  runState_.setOutputModels(runOutput_.collections(), runOutput_.richEntries());
  const auto syncRunOutput = [this] {
    if (shownRunOutput_ == &runOutput_) { runState_.setOutput(runOutput_.runs(), runOutput_.selectedRunId()); }
  };
  syncRunOutput();
  connect(&runOutput_, &node_editor::RunOutputModel::changed, this, syncRunOutput);
  connect(&runState_, &node_editor::RunState::selectRunRequested, this, [this](const QString &runId) { shownRunOutput_->selectRun(runId); });
  connect(&runState_, &node_editor::RunState::clearOutputRequested, this, [this] { shownRunOutput_->clear(); });
  // Local mode: the window's local host serves this session's open and save (A7).
  connect(this, &EditorWindow::localHostOpened, &session_, &node_editor::WorkflowSession::setLocalHost);
  connect(runState_.jobs(), &nodetool::activity::JobQueue::cancelRequested, &session_, &node_editor::WorkflowSession::cancelJob);
  connect(runState_.jobs(), &nodetool::activity::JobQueue::reportJobRequested, this, &EditorWindow::reportJob);
  connect(runState_.jobs(), &nodetool::activity::JobQueue::openJobWorkflowRequested, this, &EditorWindow::openWorkflow);
  connect(runState_.jobs(), &nodetool::activity::JobQueue::openJobOutputRequested, this, &EditorWindow::openJobOutput);
  connect(&mediaResolver_, &node_editor::MediaResolver::resolved, this, [this](const QString &key, const QUrl &url) {
    if (!key.startsWith("node-image:")) { return; }
    const auto id = key.mid(11);
    if (previewRun_ != runOutput_.selectedRunId() || !runtimePreviewSources_.contains(id)) { return; }
    model_.setRuntimePreview(id, QImage(url.toLocalFile()));
    mediaResolver_.release(key);
  });
  connect(&mediaResolver_, &node_editor::MediaResolver::cleared, this, [this] {
    for (auto it = runtimePreviewSources_.cbegin(); it != runtimePreviewSources_.cend(); ++it) { model_.setRuntimePreview(it.key(), {}); }
    runtimePreviewSources_.clear();
  });
  canvas_ = std::make_unique<QuickCanvas>(model_, *this, engine_);
  canvas_->graphCanvas().viewportWheel = [this](QWheelEvent &wheel) {
    canvas_->scene().interaction().viewportWheel(wheel.pixelDelta(), wheel.angleDelta(),
                                                 wheel.phase(), wheel.modifiers(), *this);
    if (wheel.phase() == Qt::ScrollEnd && canvas_->graphCanvas().zoomSettling()) {
      canvas_->graphCanvas().finishZoomGesture();
    }
  };
  // The canvas dispatches to the item under the press before starting a viewport gesture.
  canvas_->graphCanvas().viewportPointer = [this](canvas::PointerAction action, QMouseEvent &mouse) {
    const auto position = mouse.position().toPoint();
    return canvas_->scene().interaction().viewportPointerEvent(action,
        {canvas_->mapToScene(position), mouse.globalPosition().toPoint(), mouse.button(), mouse.buttons(),
         mouse.modifiers(), canvas_->zoom()}, position, *this, true);
  };
  lineage_ = new node_editor::LineageLayer(canvas_->canvasScene(), this);
  connect(&model_, &WorkflowGraphModel::modelReset, this, &EditorWindow::scheduleLineage);
  connect(&model_, &WorkflowGraphModel::nodePositionUpdated, this, &EditorWindow::scheduleLineage);
  connect(&model_, &WorkflowGraphModel::nodeUpdated, this, &EditorWindow::scheduleLineage);
  connect(lineage_, &node_editor::LineageLayer::selectionRequested, this, [this](const QString &id, bool additive) {
    auto ids = additive ? lineage_->selectedLinkIds() : QStringList{};
    if (!additive) { canvas_->selection().clear(); }
    if (ids.contains(id)) { ids.removeAll(id); } else { ids.append(id); }
    lineage_->setSelectedLinkIds(ids);
    schedulePanelChanged();
  });
  connect(lineage_, &node_editor::LineageLayer::deleteRequested, this, [this](const QString &id) {
    apply({{"op", "removeLink"}, {"id", id}});
  });
  connect(lineage_, &node_editor::LineageLayer::contextMenuRequested, this, [this](const QString &id, const QPoint &position) {
    showContextMenu("link", position, {}, id);
  });
    connect(&canvas_->scene().interaction(), &canvas::CanvasInteraction::outputFormRequested, this, [this](const QString &id) {
        if (readOnly() || !selectNode(id)) { return; }
        // Frameless and transparent so only the QML overlay surface shows.
        auto *dialog = new QDialog(this, Qt::Popup | Qt::FramelessWindowHint);
        dialog->setObjectName("subgraph-output-form");
        dialog->setAttribute(Qt::WA_DeleteOnClose);
        dialog->setAttribute(Qt::WA_TranslucentBackground);
        auto *quick = new QQuickWidget(engine_, dialog);
        quick->setAttribute(Qt::WA_TranslucentBackground);
        quick->setClearColor(Qt::transparent);
        quick->setResizeMode(QQuickWidget::SizeRootObjectToView);
        // DynamicPorts.qml is also embedded in the Inspector, so the overlay
        // surface wraps it here instead of in its root.
        const QUrl surfaceUrl("qrc:/qt/qml/NodeTool/NodeEditor/DynamicPortsOverlay.qml");
        QQmlComponent surface(engine_);
        surface.setData(QByteArrayLiteral(
            "import QtQuick\n"
            "import NodeTool.UiPrimitives as Ui\n"
            "Rectangle {\n"
            "  id: root\n"
            "  required property var controller\n"
            "  property bool outputsOnly: false\n"
            "  color: Ui.Theme.surfaceOverlay\n"
            "  border.color: Ui.Theme.borderControl\n"
            "  border.width: Ui.Metrics.border\n"
            "  radius: Ui.Metrics.radiusOverlay\n"
            "  implicitWidth: ports.implicitWidth + Ui.Metrics.lg * 2\n"
            "  implicitHeight: ports.implicitHeight + Ui.Metrics.lg * 2\n"
            "  DynamicPorts { id: ports; anchors.fill: parent; anchors.margins: Ui.Metrics.lg; controller: root.controller; outputsOnly: root.outputsOnly }\n"
            "}\n"), surfaceUrl);
        auto *root = qobject_cast<QQuickItem *>(surface.createWithInitialProperties(
            {{"controller", QVariant::fromValue(&dynamicPorts_)}, {"outputsOnly", true}}, engine_->rootContext()));
        if (!root) { qWarning() << surface.errorString(); dialog->deleteLater(); return; }
        root->setParent(quick);
        quick->setContent(surfaceUrl, nullptr, root);
        auto *layout = new QVBoxLayout(dialog);
        layout->setContentsMargins(0, 0, 0, 0);
        layout->addWidget(quick);
        dialog->resize(350, 400);
        dialog->move(QCursor::pos());
        connect(this, &EditorWindow::documentEpochChanged, dialog, &QDialog::close);
        connect(this, &EditorWindow::credentialsEpochChanged, dialog, &QDialog::close);
        dialog->show();
    });
    connect(&canvas_->scene().interaction(), &canvas::CanvasInteraction::dynamicPortFormRequested, this, &EditorWindow::showDynamicPortDialog);
    connect(&canvas_->scene().interaction(), &canvas::CanvasInteraction::dynamicTypeMenuRequested, this, &EditorWindow::showDynamicTypeMenu);
    connect(&canvas_->scene().interaction(), &canvas::CanvasInteraction::headerActionRequested, this, [this](const QString &id, const QString &action) {
        if (action == QStringLiteral("loadComfyWorkflow")) { showComfyWorkflowDialog(id); }
        if (action == QStringLiteral("compositorLayout")) { showCompositorLayoutDialog(id); }
    });
    connect(&canvas_->scene().interaction(), &canvas::CanvasInteraction::childOpenRequested, this, [this](const QString &id) {
        if (selectNode(id)) { openChild(); }
    });
  connect(&canvas_->scene().interaction(), &canvas::CanvasInteraction::canvasContextMenuRequested, this, [this](const QString &id, const QPoint &position) {
    if (!id.isEmpty() && !selectedIds().contains(id)) { selectNode(id); }
    const auto kind = id.isEmpty() ? QString("pane") : document_.node(id)["type"].toString().endsWith(".Group") ? QString("group") : selectedCount() > 1 ? QString("selection") : QString("node");
    showActionMenu(kind, position);
  });
  connect(&canvas_->scene().interaction(), &canvas::CanvasInteraction::dataEdgeContextMenuRequested, this,
          [this](const QString &id, const QPointF &position, const QPoint &screenPosition) {
    showContextMenu("edge", screenPosition, {}, id, position);
  });
  canvas_->hostWidget().installEventFilter(this);
  canvas_->viewportWidget().installEventFilter(this);
  inlinePresenter_ = new InlinePropertyPresenter(model_, canvas_->scene(), *canvas_, engine_, *nodeInspector_.fields(), this);
  inlinePresenter_->commitProperty = [this](const QString &id, const QString &name, const QVariant &value) {
    return commitProperty(id, name, value);
  };
  inlinePresenter_->commitCommand = [this](const QJsonObject &command) { return apply(command); }; // json-boundary: document command dispatch
  connect(this, &EditorWindow::zoomChanged, inlinePresenter_, &InlinePropertyPresenter::reposition);
  // Constant String's Open editor stands in for the web's text editor modal.
  connect(&canvas_->scene().interaction(), &canvas::CanvasInteraction::inlineExpandRequested, this, [this](QtNodes::NodeId id, const QString &name) {
    inlinePresenter_->activate(id, name);
    if (inlinePresenter_->active() && !inlinePresenter_->expanded()) { inlinePresenter_->expand(); }
  });
  connect(&canvas_->scene().interaction(), &canvas::CanvasInteraction::documentOpenRequested, this, [this](const QString &kind, const QString &id) { openLinkedDocument(kind, id); });
  // The web opens provider onboarding at the key. Native opens the server's provider settings.
  connect(&canvas_->scene().interaction(), &canvas::CanvasInteraction::providerConnectRequested, this, [this] { packSetup()->openProviderSettings(); });
  connect(packSetup(), &node_editor::PackSetup::providerSettingsRequested, this, [this] { openSettings(); });
  // The scene selects the card before it asks, so Run selected runs that node.
  connect(&canvas_->scene().interaction(), &canvas::CanvasInteraction::nodeRunRequested, this, [this](const QString &) { action(QStringLiteral("Run selected")); });
  connect(&canvas_->scene().interaction(), &canvas::CanvasInteraction::triggerFireRequested, this, [this](const QString &nodeId) {
    if (readOnly()) {
      message_ = readOnlyReason();
      schedulePanelChanged();
      return;
    }
    const auto node = document_.typedNode(nodeId);
    if (node && (node->type == QLatin1String("nodetool.triggers.WebhookTrigger")
                 || node->type == QLatin1String("lib.mail.EmailTrigger")
                 || node->type == QLatin1String("nodetool.triggers.FileWatchTrigger"))) {
      showTriggerTestDialog(nodeId);
      return;
    }
    fireTriggerWithPayload(nodeId, {});
  });
  connect(&canvas_->scene().interaction(), &canvas::CanvasInteraction::errorLogsRequested, this, [this](const QString &) {
    showOutput();
  });
  connect(&canvas_->scene().interaction(), &canvas::CanvasInteraction::errorReportRequested, this, [this](const QString &resource) {
    node_editor::BugReportContext context{.source = QStringLiteral("Node error")};
    for (const auto id : model_.allNodeIds()) {
      if (model_.resourceId(id) != resource) { continue; }
      context.nodeType = model_.nodeSnapshot(id)["type"].toString();
      context.nodeTitle = model_.nodeData(id, QtNodes::NodeRole::Caption).toString();
      context.errorText = model_.runtimeState(id).error;
    }
    reportBug(context);
  });
  connect(inlinePresenter_, &InlinePropertyPresenter::popupChanged, this, &EditorWindow::positionSelectionToolbar);
  connect(&session_, &node_editor::WorkflowSession::serverChanged, inlinePresenter_, &InlinePropertyPresenter::cancel);
  connect(this, &EditorWindow::documentEpochChanged, inlinePresenter_, &InlinePropertyPresenter::cancel);
  inlineTitle_ = new InlineTitlePresenter(model_, canvas_->scene(), *canvas_, engine_, this);
  inlineTitle_->availableViewport = [this] {
    auto area = unobstructedViewport();
    // A tall note editor stays clear of a toolbar floating over its card.
    if (selectionOverlay_ && selectionOverlay_->isVisible() && selectionToolbarFloating_) {
      area.setTop(std::max(area.top(), selectionOverlay_->geometry().bottom() + 8.0));
    }
    return area;
  };
  inlineTitle_->commitTitle = [this](const QString &id, const QString &text) {
    if (!document_.node(id)["type"].toString().endsWith(".Comment")) {
      return apply({{"op", "renameNode"}, {"id", id}, {"title", text}});
    }
    // handleScaleToFit in CommentNode.tsx: a changed comment grows or shrinks
    // its card to the text, and text and size share one undo step.
    QJsonArray commands{QJsonObject{{"op", "setComment"}, {"id", id}, {"value", text}}}; // json-boundary: document command batch
    for (const auto graphId : model_.allNodeIds()) {
      if (model_.resourceId(graphId) != id) { continue; }
      auto ui = model_.uiProperties(graphId);
      const auto size = model_.layout(graphId).size;
      const auto height = std::max<double>(commentMinimumHeight, std::ceil(canvas_->scene().commentContentHeight(text, size.width())));
      if (height != size.height()) {
        ui["height"] = height;
        commands.append(QJsonObject{{"op", "setNodeField"}, {"id", id}, {"field", "ui_properties"}, {"value", ui}}); // json-boundary: document command batch
      }
      break;
    }
    return apply({{"op", "batch"}, {"commands", commands}});
  };
  connect(this, &EditorWindow::zoomChanged, inlineTitle_, &InlineTitlePresenter::reposition);
  connect(&session_, &node_editor::WorkflowSession::serverChanged, inlineTitle_, &InlineTitlePresenter::cancel);
  connect(&session_, &node_editor::WorkflowSession::serverChanged, inlineTitle_, &InlineTitlePresenter::clearControls);
  connect(this, &EditorWindow::documentEpochChanged, inlineTitle_, &InlineTitlePresenter::cancel);
  connect(inlineTitle_, &InlineTitlePresenter::activated, inlinePresenter_, &InlinePropertyPresenter::cancel);
  connect(&canvas_->scene().interaction(), &canvas::CanvasInteraction::inlineEditRequested, inlineTitle_, &InlineTitlePresenter::cancel);
  canvasMedia_ = new CanvasMediaPresenter(model_, *canvas_, engine_, mediaResolver_, this);
  cardMediaLoader_ = new CardMediaLoader(model_, mediaResolver_, this);
  connect(this, &EditorWindow::zoomChanged, canvasMedia_, &CanvasMediaPresenter::schedule);
  connect(&session_, &node_editor::WorkflowSession::serverChanged, canvasMedia_, &CanvasMediaPresenter::clear);
  compatiblePicker_ = new CompatibleNodePicker(model_, canvas_->scene(), *canvas_, engine_, this);
  compatiblePicker_->applyCommand = [this](const QJsonObject &command) { return apply(command); }; // json-boundary: document command dispatch
  compatiblePicker_->recentTypes = [this] { return catalogRecent(); };
  connect(compatiblePicker_, &CompatibleNodePicker::nodeCreated, this, [this](const QString &id) {
    const auto documentEpoch = documentEpoch_, credentialsEpoch = credentialsEpoch_;
    QTimer::singleShot(0, this, [this, id, documentEpoch, credentialsEpoch] {
      if (documentEpoch == documentEpoch_ && credentialsEpoch == credentialsEpoch_ && document_.typedNode(id)) selectNode(id);
    });
  });
  connect(&session_, &node_editor::WorkflowSession::serverChanged, compatiblePicker_, &CompatibleNodePicker::cancel);
  connect(this, &EditorWindow::documentEpochChanged, compatiblePicker_, &CompatibleNodePicker::cancel);
  canvasDrops_ = new CanvasDropController(model_, *canvas_, this);
  connect(canvasDrops_, &CanvasDropController::copyRequested, this, [this](const QString &node, const QString &property) {
    if (cardMediaLoader_) { cardMediaLoader_->copy(node, property); }
  });
  canvasDrops_->createNode = [this](const QJsonObject &metadata, const QPointF &position, const QJsonObject &properties) { // json-boundary: drop controller node factory bridge
    return createNativeNode(metadata, position, document_.nodes(), properties);
  };
  canvasDrops_->applyCommand = [this](const QJsonObject &command) { return apply(command); }; // json-boundary: document command dispatch
  // An account change drops every transfer. The new host arrives through hostChanged.
  connect(&session_, &node_editor::WorkflowSession::serverChanged, canvasDrops_, &CanvasDropController::cancelAll);
  connect(&session_, &node_editor::WorkflowSession::hostChanged, canvasDrops_, &CanvasDropController::setHost);
  canvasDrops_->setHost(session_.host());
  connect(this, &EditorWindow::documentEpochChanged, canvasDrops_, &CanvasDropController::cancelAll);
  connect(&session_, &node_editor::WorkflowSession::stateChanged, this, [this] {
    canvasDrops_->setWorkflowId(session_.serverBound() ? session_.workflow()["id"].toString() : QString{});
  });
  connect(canvasDrops_, &CanvasDropController::changed, this, [this] {
    const bool pending = !canvasDrops_->transfers().isEmpty();
    if (pending && !canvasDropsPending_) QTimer::singleShot(0, this, [this] { if (!canvasDrops_->transfers().isEmpty()) showCanvasDrops(); });
    if (!pending && canvasDropDialog_) canvasDropDialog_->close();
    canvasDropsPending_ = pending;
  });
  connect(canvasDrops_, &CanvasDropController::errorOccurred, this, [this](const QString &error) {
    message_ = error; schedulePanelChanged(); showCanvasDrops();
  });
  connect(canvasDrops_, &CanvasDropController::workflowFileDropped, this, [this](const QString &path) {
    // Opening a tab replaces surfaces, so it waits until the drop event returns.
    QTimer::singleShot(0, this, [this, path] { openFileInTab(path); });
  });
  connect(canvasDrops_, &CanvasDropController::nodeCreated, this, [this](const QString &id) {
    const auto documentEpoch = documentEpoch_, credentialsEpoch = credentialsEpoch_;
    QTimer::singleShot(0, this, [this, id, documentEpoch, credentialsEpoch] {
      if (documentEpoch == documentEpoch_ && credentialsEpoch == credentialsEpoch_ && document_.typedNode(id)) selectNode(id);
    });
  });
  model_.commit = [this](const auto &c) {
    if (canvas_->scene().interaction().bufferViewportCommand(c)) { return true; }
    if (!apply(c)) { return false; }
    previewCardEdit(c["op"] == "batch" ? c["commands"].toArray() : QJsonArray{c}); // json-boundary: document command batch
    return true;
  };
  connect(&canvas_->scene().interaction(), &canvas::CanvasInteraction::sliderDraftChanged, this, [this](QtNodes::NodeId id, const QString &name, double value) {
    // A card control such as the Painter's brush size is no property to rerun with.
    if (readOnly() || !model_.nodeExists(id) || isCardControl(name)) { return; }
    sendLiveDraft(model_.resourceId(id), name, value);
    scheduleInstantRerun(model_.resourceId(id), {{"name", name}, {"value", value}}, true, true);
  });
  connect(&canvas_->scene().interaction(), &canvas::CanvasInteraction::sliderDraftCancelled, this, [this](QtNodes::NodeId id, const QString &name, double fallbackValue) {
    if (readOnly() || !model_.nodeExists(id) || isCardControl(name)) { return; }
    cancelLiveDraft(model_.resourceId(id), name, fallbackValue);
  });
  connect(&canvas_->scene().interaction(), &canvas::CanvasInteraction::liveParamsDraft, this, [this](QtNodes::NodeId id, const QVector<QPair<QString, QJsonValue>> &updates) { // json-boundary: dynamic live param batch
    if (readOnly() || !model_.nodeExists(id) || updates.isEmpty()) { return; }
    sendLiveDraftBatch(model_.resourceId(id), updates);
  });
  connect(&canvas_->scene().interaction(), &canvas::CanvasInteraction::reconnectRequested, this, [this](const QString &id, const QJsonObject &connection) { // json-boundary: document reconnect command
    apply({{"op", "reconnectEdge"}, {"id", id}, {"connection", connection}});
  });
  connect(&canvas_->scene().interaction(), &canvas::CanvasInteraction::reconnectDiscarded, this, [this](const QString &id) {
    apply({{"op", "removeEdge"}, {"id", id}});
  });
  model_.validateConnection = [this](const QJsonObject &edge) { // json-boundary: document connection validation bridge
    if (readOnly()) {
      return false;
    }
    node_editor::WorkflowDocument candidate;
    auto loaded = candidate.loadTyped(document_.typedSnapshot());
    if (!loaded) {
      return false;
    }
    candidate.setTypedNodeMetadata(metadataByType_);
    const auto reconnect = canvas_->scene().reconnectingEdgeId();
    if (!reconnect.isEmpty()) {
      return candidate.applyCommand({{"op", "reconnectEdge"}, {"id", reconnect}, {"connection", edge}}).ok;
    }
    return candidate.applyCommand({{"op", "addEdge"}, {"edge", edge}}).ok;
  };
  // The rail, tab strip, and status bar frame the docks, as in the web editor.
  dockHost_ = new QMainWindow(this);
  dockHost_->setWindowFlags(Qt::Widget);
    auto canvasColumn = new QWidget(dockHost_);
    auto canvasLayout = new QVBoxLayout(canvasColumn);
    canvasLayout->setContentsMargins(0, 0, 0, 0);
    canvasLayout->setSpacing(0);
    // The web document bar sits above the subgraph strip and the canvas.
    // See web/src/components/workspace/WorkflowDocumentBar.tsx.
    // The panel's first bindings read the state the window has at this point.
    syncChrome();
    auto headerRow = panel("HeaderRow", {{"header", QVariant::fromValue(&workflowHeader_)},
                                         {"panels", QVariant::fromValue(&panelLayout_)}});
    headerRow->setFixedHeight(qCeil(headerRow->rootObject()->implicitHeight()));
    canvasLayout->addWidget(headerRow);
    auto canvasTabs = panel("CanvasTabStrip", {{"tabs", QVariant::fromValue(&documentTabs_)}});
    const auto resizeCanvasTabs = [canvasTabs] {
        canvasTabs->setFixedHeight(qCeil(canvasTabs->rootObject()->implicitHeight()));
    };
    connect(canvasTabs->rootObject(), &QQuickItem::implicitHeightChanged, canvasTabs, resizeCanvasTabs);
    resizeCanvasTabs();
    canvasLayout->addWidget(canvasTabs);
    // The open workflow's file error or missing file, above the canvas.
    auto fileBanner = panel("DocumentFileNotice", {{"folder", QVariant::fromValue(&projectFolder_)}});
    fileBanner->setObjectName("document-file-banner");
    const auto resizeFileBanner = [fileBanner] {
        fileBanner->setFixedHeight(qCeil(fileBanner->rootObject()->implicitHeight()));
    };
    connect(fileBanner->rootObject(), &QQuickItem::implicitHeightChanged, fileBanner, resizeFileBanner);
    resizeFileBanner();
    canvasLayout->addWidget(fileBanner);
    canvasLayout->addWidget(&canvas_->hostWidget(), 1);
    dockHost_->setCentralWidget(canvasColumn);
    canvasColumn->installEventFilter(this);
  dockHost_->setDockOptions(QMainWindow::AnimatedDocks);
  // Hidden side/bottom docks and floating catalog overlays (Catalog, NodeMenu,
  // WorkflowBrowser, ProjectFilesDock, LibraryDock, ExamplesPanel, Inspector,
  // RunOutput) are created lazily on first open via ensure*Dock()/ensure*() so
  // background tabs do not allocate 8 hidden QQuickWidgets and Metal surfaces.
  connect(&library_, &node_editor::LibraryBrowser::dragRequested, this,
          [this](const QVariantMap &asset) { node_editor::startAssetDrag(library_, asset); });
  // The web leaves the panel to the opened document (showTab in useExampleGroups.ts).
  const auto leavePanel = [this] {
    if (examplesVisible()) { toggleExamples(); }
  };
  connect(&exampleGallery_, &node_editor::ExampleGallery::bundledRequested, this, [this, leavePanel](const QString &resource) {
    leavePanel();
    openExample(resource);
  });
  connect(&exampleGallery_, &node_editor::ExampleGallery::workflowCopied, this, [this, leavePanel](const QString &id, const QString &name) {
    leavePanel();
    openWorkflow(id);
    // handleExampleClick in web/src/hooks/useWorkflowActions.ts says the tab holds a copy.
    notify("info", tr("This is your own copy of \"%1\". Changes you save stay in your copy, and the example stays as it was.").arg(name));
  });
  connect(&exampleGallery_, &node_editor::ExampleGallery::copyFailed, this, [this](const QString &message) { notify("error", message); });
  connect(&exampleGallery_, &node_editor::ExampleGallery::connectRequested, this, [this] { action("Connect"); });
  connect(&exampleGallery_, &node_editor::ExampleGallery::closeRequested, this, &EditorWindow::toggleExamples);
  // The inspector's backing model stays ready even before the dock is opened.
  nodeInspector_.setRunning(shownRunActive());
  nodeInspector_.setCostEstimate(costEstimate());
  nodeInspector_.fields()->setDocumentEpoch(documentEpoch());
  nodeInspector_.fields()->setCredentialsEpoch(credentialsEpoch());
  syncNodeInspector();
  syncChrome();
  auto rail = panel("Rail", {{"panels", QVariant::fromValue(&panelLayout_)}});
  rail->setFixedWidth(rail->initialSize().width());
  auto tabs = panel("TabBar", {{"tabs", QVariant::fromValue(&documentTabs_)},
                               {"notifications", QVariant::fromValue(&notificationList_)}});
    const auto resizeTabs = [tabs] {
        if (tabs->rootObject()) {
            tabs->setFixedHeight(tabs->rootObject()->implicitHeight());
        }
    };
    connect(tabs->rootObject(), &QQuickItem::implicitHeightChanged, tabs, resizeTabs);
    resizeTabs();
  syncChrome();
  auto status = panel("StatusBar", {{"status", QVariant::fromValue(&statusModel_)},
                                    {"panels", QVariant::fromValue(&panelLayout_)}});
  status->setFixedHeight(status->initialSize().height());
  statusBar_ = status;
  // native-rules #2: naked new with no QObject parent, a later addLayout call takes ownership
  auto column = new QVBoxLayout;
  statusColumn_ = column;
  column->setContentsMargins(0, 0, 0, 0);
  column->setSpacing(0);
  column->addWidget(tabs);
  column->addWidget(dockHost_, 1);
  column->addWidget(status);
  auto root = new QWidget(this);
  auto row = new QHBoxLayout(root);
  row->setContentsMargins(0, 0, 0, 0);
  row->setSpacing(0);
  row->addWidget(rail);
  row->addLayout(column, 1);
  setCentralWidget(root);
  initializePanels();
  // The overlays' first bindings read the state the window has at this point.
  syncChrome();
  syncRuns();
  toolbarOverlay_ = canvasOverlay("Toolbar", {{"commands", QVariant::fromValue(&editorCommands_)},
                                        {"runs", QVariant::fromValue(&runState_)}}, 50);
  initializeAgentTools();
  agentBannerOverlay_ = canvasOverlay("AgentEditingBanner", {}, 70);
  agentBannerOverlay_->setObjectName("agent-editing-banner-overlay");
  agentBannerOverlay_->hide();
  if (auto *bannerRoot = agentBannerOverlay_->rootObject()) {
    connect(bannerRoot, SIGNAL(stopRequested()), this, SLOT(stopAgentEditing()));
  }
  queueOverlay_ = canvasOverlay("QueueOverlay", {{"runs", QVariant::fromValue(&runState_)},
                                          {"resolver", QVariant::fromValue<QObject *>(&mediaResolver_)}}, 40);
  connect(queueOverlay_->rootObject(), SIGNAL(expandedChanged()), this, SLOT(layoutOverlays()));
  connect(queueOverlay_->rootObject(), SIGNAL(presentedChanged()), this, SLOT(layoutOverlays()));
  connect(queueOverlay_->rootObject(), SIGNAL(contentHeightChanged()), this, SLOT(layoutOverlays()));
  connect(queueOverlay_->rootObject(), SIGNAL(moveRequested(double,double)), this, SLOT(moveQueue(double,double)));
  connect(queueOverlay_->rootObject(), SIGNAL(moveFinished()), this, SLOT(finishQueueMove()));
  connect(queueOverlay_->rootObject(), SIGNAL(nudgeRequested(double,double)), this, SLOT(nudgeQueue(double,double)));
  connect(queueOverlay_->rootObject(), SIGNAL(resetPositionRequested()), this, SLOT(resetQueuePosition()));
  queuePosition_ = node_editor::docked_overlay::fromVariant(QSettings().value("queueOverlay/position"));
  connect(&session_, &node_editor::WorkflowSession::stateChanged, this, [this] { layoutOverlays(); });
  shownQueueTimer_ = new QTimer(this);
  shownQueueTimer_->setSingleShot(true);
  shownQueueTimer_->setInterval(shownQueueDelayMs);
  connect(shownQueueTimer_, &QTimer::timeout, this, [this] { updateShownQueue(true); });
  connect(&session_, &node_editor::WorkflowSession::stateChanged, this, [this] { updateShownQueue(false); });
  connect(this, &EditorWindow::shownQueueChanged, this, &EditorWindow::syncRuns);
  connect(&session_, &node_editor::WorkflowSession::stateChanged, this, &EditorWindow::syncRuns);
  connect(&session_, &node_editor::WorkflowSession::workflowChanged, this, &EditorWindow::syncRuns);
  connect(this, &EditorWindow::shownQueueChanged, this, &EditorWindow::layoutOverlays, Qt::QueuedConnection);
  connect(&session_, &node_editor::WorkflowSession::systemStatsChanged, this, &EditorWindow::schedulePanelChanged);
  selectionOverlay_ = canvasOverlay("SelectionToolbar", {{"commands", QVariant::fromValue(&editorCommands_)},
                                                  {"selection", QVariant::fromValue(&selection_)}}, 30);
  syncViewport();
  connect(this, &EditorWindow::zoomChanged, this, &EditorWindow::syncViewport);
  connect(this, &EditorWindow::panelChanged, this, &EditorWindow::syncViewport);
  viewportOverlay_ = canvasOverlay("ViewportIndicator", {{"viewport", QVariant::fromValue(&viewport_)}}, 30);
  miniMapControls_ = canvasOverlay("MiniMapControls", {{"viewport", QVariant::fromValue(&viewport_)}}, 30);
  // The legend button joins the row in type mode, so the row keeps its right edge on the mini-map's.
  if (auto *controls = miniMapControls_->rootObject()) {
    connect(controls, SIGNAL(implicitWidthChanged()), this, SLOT(layoutOverlays()));
  }
  syncChrome();
  setupGuide_ = canvasOverlay("SetupGuide", {{"guide", QVariant::fromValue(&firstWorkflowGuide_)}}, 30);
  setupGuide_->show();
  auto &layer = canvas_->graphCanvas().overlayLayer();
  // The overlay layer owns the map through the Qt parent tree.
  auto *map = new canvas::MiniMapItem(model_, canvas_->scene(), *canvas_, &layer);
  map->setZ(20);
  map->navigated = [this] { fitActive_ = false; cancelViewAnimation(); };
  map->colorByType = [this] { return miniMapColorMode_ == "type"; };
  map->zoomed = [this] { emit zoomChanged(); };
  // The web hides the mini-map until the user turns it on and remembers the choice.
  miniMapVisible_ = QSettings().value("minimap/visible", false).toBool();
  miniMapColorMode_ = QSettings().value("minimap/colorMode", "default").toString() == "type" ? "type" : "default";
  toolbarOverlay_->show();
  viewportOverlay_->show();
  layoutOverlays();
  // The card toolbar follows its card through pan, zoom, resize, move and drag.
  const auto followCard = [this] { positionSelectionToolbar(); };
  if (auto *root = selectionOverlay_->rootObject()) {
    connect(root, &QQuickItem::implicitWidthChanged, this, followCard);
    connect(root, &QQuickItem::implicitHeightChanged, this, followCard);
  }
  connect(canvas_.get(), &CanvasSurface::viewportMoved, this, followCard);
  connect(this, &EditorWindow::zoomChanged, this, followCard);
  connect(&model_, &WorkflowGraphModel::nodeUpdated, this, followCard);
  connect(&model_, &WorkflowGraphModel::nodePositionUpdated, this, followCard);
  connect(&canvas_->scene().interaction(), &canvas::CanvasInteraction::nodeDragChanged, this, followCard);
  priceChipOverlay_ = canvasOverlay("ProviderPriceChip", {{"chip", QVariant::fromValue(&priceChip_)}}, 60);
  priceChipOverlay_->setObjectName("price-chip-overlay");
  // positionPriceChip sizes it to the chip and its popover.
  priceChipOverlay_->hide();
  connect(&priceChip_, &node_editor::PriceChip::toggleRequested, this, &EditorWindow::togglePricePopover);
  connect(&priceChip_, &node_editor::PriceChip::linkRequested, this, [this](const QString &url) {
    priceChip_.close();
    QDesktopServices::openUrl(QUrl(url));
  });
  // The chip keeps its right edge on the card's as its label and popover change its size.
  if (auto *root = priceChipOverlay_->rootObject()) {
    connect(root, SIGNAL(implicitWidthChanged()), this, SLOT(positionPriceChip()));
    connect(root, SIGNAL(implicitHeightChanged()), this, SLOT(positionPriceChip()));
  }
  // The node info panel follows its node the same way.
  nodeInfoOverlay_ = canvasOverlay("NodeInfoPanel", {{"info", QVariant::fromValue(&nodeInfo_)}}, 60);
  nodeInfoOverlay_->setObjectName("node-info-overlay");
  nodeInfoOverlay_->hide();
  const auto followInfo = [this] { positionNodeInfo(); };
  connect(canvas_.get(), &CanvasSurface::viewportMoved, this, followInfo);
  connect(this, &EditorWindow::zoomChanged, this, followInfo);
  connect(&model_, &WorkflowGraphModel::nodePositionUpdated, this, followInfo);
  connect(&model_, &WorkflowGraphModel::runtimeChanged, this, &EditorWindow::syncNodeInfo);
  connect(&model_, &WorkflowGraphModel::runtimeNodeChanged, this, &EditorWindow::syncNodeInfo);
  connect(canvas_.get(), &CanvasSurface::nodeDoubleClicked, this, [this](QtNodes::NodeId id) {
    if (node_editor::isChildNode(document_.node(model_.resourceId(id)))) { selected_ = model_.resourceId(id); openChild(); return; }
    // A document constant opens its document, as its Edit button does.
    for (const auto &row : model_.layout(id).rows) {
      if (row.action == QStringLiteral("openDocument")) {
        const auto reference = model_.nodeSnapshot(id)["data"].toObject()[row.propertyName].toObject();
        if (!reference["id"].toString().isEmpty()) { openLinkedDocument(row.value, reference["id"].toString()); }
        return;
      }
    }
  });
  connect(&canvas_->scene().interaction(), &canvas::CanvasInteraction::headerDoubleClicked, this, [this](QtNodes::NodeId id) {
    if (readOnly()) { return; }
    // A Code node's header title is editable, so a double-click renames it.
    if (model_.nodeSnapshot(id)["type"].toString() == "nodetool.code.Code") { inlineTitle_->activate(id); }
    else { action("Toggle collapse"); }
  });
  connect(&canvas_->scene().interaction(), &canvas::CanvasInteraction::paneDoubleClicked, this, [this](const QPointF &position) {
    if (readOnly()) { return; }
    armCatalogPlacement(position);
    action("Add node");
  });
  connect(this, &EditorWindow::documentEpochChanged, this, [this] { cancelCatalogPlacement(); });
  connect(&canvas_->scene().interaction(), &canvas::CanvasInteraction::connectionRefused, this, [this] {
    message_ = tr("Cannot connect these handles");
    schedulePanelChanged();
  });
  const auto selectionSettled = [this] {
    const auto ids = selectedIds();
    const auto next = ids.size() == 1 ? ids.first() : QString{};
    if (selected_ != next) { selected_ = next; inspectorDismissed_ = false; syncInspector(); }
    syncPriceChip();
    schedulePanelChanged();
    scheduleViewportSettle();
  };
  // A box selection changes the selection on many mouse moves. Panels follow
  // it once, when the drag ends, because each panel refresh is expensive.
  connect(&canvas_->selection(), &CanvasSelection::selectionChanged, this, [this, selectionSettled] {
    if (selectingNode_) { return; }
    if (canvas_->rubberBandActive()) { rubberBandSelectionPending_ = true; return; }
    selectionSettled();
  });
  connect(canvas_.get(), &CanvasSurface::rubberBandChanged, this, [this, selectionSettled](bool active) {
    if (active || !rubberBandSelectionPending_) { return; }
    rubberBandSelectionPending_ = false;
    selectionSettled();
  });
  connect(canvas_.get(), &CanvasSurface::nodeClicked, this, [this](auto id) { inspectNode(model_.resourceId(id)); });
  connect(document_.undoStack(), &QUndoStack::cleanChanged, this, [this](bool clean) {
    setWindowModified(!clean);
    schedulePanelChanged();
  });
    // The document bar's Undo and Redo follow the history.
    connect(document_.undoStack(), &QUndoStack::canUndoChanged, this, &EditorWindow::schedulePanelChanged);
    connect(document_.undoStack(), &QUndoStack::canRedoChanged, this, &EditorWindow::schedulePanelChanged);
    session_.setSnapshotProvider([this] { return document_.snapshot(); });
    // A merged server change is one undoable edit, so Undo returns to the local draft.
    session_.setGraphApplier([this](const QJsonObject &graph) { // json-boundary: document replaceGraph command
        return document_.applyCommand({{"op", "replaceGraph"}, {"graph", graph}}, tr("Merge server changes")).ok;
    });
    connect(&session_, &node_editor::WorkflowSession::workflowOpened, this, [this] {
        document_.setLiveSession(session_.isLiveMode() ? session_.liveSession() : nullptr);
    });
    connect(&session_, &node_editor::WorkflowSession::liveDelta, this,
            [this](const QJsonObject &optimisticSnapshot, const QByteArray &deltaJson, bool fullReplace) {
                const QScopedValueRollback syncing(syncingSession_, true);
                if (fullReplace) {
                    document_.setLiveSession(session_.isLiveMode() ? session_.liveSession() : nullptr);
                    if (!optimisticSnapshot.isEmpty()) {
                        auto res = document_.load(optimisticSnapshot);
                        if (!res) { message_ = res.error; }
                        refresh();
                    }
                    return;
                }
                if (deltaJson.isEmpty()) { return; }
                (void)document_.applyDeltaJson(
                    std::string_view(deltaJson.constData(), static_cast<std::size_t>(deltaJson.size())));
            });
    connect(&document_, &node_editor::WorkflowDocument::changed, this, [this] {
        sendLiveEdits();
        if (liveController_ && liveController_->isActive()) {
            liveController_->onGraphEdited(document_.typedGraph());
        }
        // A cloud workflow's draft is its graph and its name, so a rename
        // reaches the server with the next save (WorkflowCloudSaver).
        if (cloud_ && !cloudLoading_) {
            const QJsonObject draft{{"graph", document_.graph()}, // json-boundary: cloud draft JSON wire encode
                                    {"name", document_.workflowName()}};
            cloud_->edit(QString::fromUtf8(QJsonDocument(draft).toJson(QJsonDocument::Compact))); // json-boundary: cloud draft JSON wire encode
        }
        // GenerationHistory copies the document on the next inspector sync.
        historyWorkflowStale_ = true;
        const bool replaced = std::exchange(documentReplaced_, false);
        if (!syncingSession_) {
            if (replaced) {
                session_.setSnapshot(document_.snapshot());
            } else {
                session_.documentChanged();
            }
        }
        requestRefresh();
        if (replaced && !syncingSession_) {
            ensureProjected();
        }
        // Title targets must stop accepting stale commits before projection.
        inlineTitle_->validateDocument(document_);
    });
  connect(&session_, &node_editor::WorkflowSession::catalogChanged, this,
          [this] {
            setTypedCatalog(session_.typedCatalog());
          });
  connect(&session_, &node_editor::WorkflowSession::workflowChanged, this,
          [this] {
            const auto workflow = session_.workflow();
            if (workflow.isEmpty()) {
                return;
            }
            const QScopedValueRollback syncing(syncingSession_, true);
            if (workflow["graph"] == document_.snapshot()["graph"]) {
                document_.reconcileMetadata(workflow);
                return;
            }
            auto result = document_.load(workflow);
            if (!result) {
                message_ = result.error;
            }
            refresh();
          });
  connect(&session_, &node_editor::WorkflowSession::workflowOpened, this,
          [this] {
            const QScopedValueRollback syncing(syncingSession_, true);
            if (serverSyncDialog_) { serverSyncDialog_->close(); }
            runOutput_.reset();
            model_.clearValidationIssues();
            lineage_->setSelectedLinkIds({});
            mediaResolver_.clear();
            dynamicPorts_.setSelectedNode({});
            showBrowser(false);
            auto result = document_.load(session_.workflow());
            if (result) {
              file_.clear();
              fitActive_ = true;
              scheduleViewportSettle(true);
              message_ = tr("Opened server workflow");
            } else {
              message_ = result.error;
            }
            refresh();
          });
  connect(&session_, &node_editor::WorkflowSession::errorOccurred, this,
          [this](const auto &m) {
            message_ = m;
            if (session_.autosaveState() == "conflict") {
              message_ = tr("Server workflow changed. Review the conflict to continue saving.");
            } else if (session_.autosaveState() == "deleted") {
              message_ = tr("Server workflow deleted. Your local draft is preserved.");
            }
            if (!serverSyncNeedsAttention()) { showOutput(); }
            schedulePanelChanged();
          });
  connect(&session_, &node_editor::WorkflowSession::runSubmitted, this,
          [this](const QString &id) {
            run_ = id;
            // A preview run is silent, as on the web. Only its error shows.
            if (submittingPreview_) {
              previewRuns_.insert(id);
            } else {
              message_ = session_.runsInProcess(id) ? tr("Run starting (local)") : tr("Run starting");
            }
            schedulePanelChanged();
            model_.clearValidationIssues();
            runtime_.beginRun(id);
            runOutput_.beginRun(id);
            trackLiveRun(id);
          });
  connect(&session_, &node_editor::WorkflowSession::runEvent, this,
          [this](const QString &id, const QJsonObject &event) { // json-boundary: runEvent wire signal
            ensureProjected();
            const auto detail = event["error_detail"].toObject();
            if (detail["missing_runtime"].isObject()) {
                setup_.missingRuntime(detail["missing_runtime"].toObject());
            }
            runtime_.ingest(id, event);
            runOutput_.ingest(id, event);
            const auto status = event["status"].toString();
            const bool terminal = event["type"] == "job_update" && node_editor::isTerminalRunStatus(status);
            const bool silent = previewRuns_.contains(id) && event["error"].toString().isEmpty() && status != "failed";
            const auto validationIssues = (terminal && status == QLatin1String("failed"))
                ? node_editor::extractValidationIssues(event)
                : QVector<node_editor::FieldValidationIssue>{};
            if (terminal) { previewRuns_.remove(id); }
            if (terminal && id == liveRun_) { trackLiveRun({}); }
            if (id == run_ && status == "running" && !silent) {
                message_ = session_.runsInProcess(id) ? tr("Run running (local)") : tr("Run running");
                schedulePanelChanged();
            }
            if (!validationIssues.isEmpty()) {
              model_.setValidationIssues(validationIssues);
              const auto &first = validationIssues.first();
              QString nodeLabel = first.nodeId;
              for (const auto graphId : model_.allNodeIds()) {
                if (model_.resourceId(graphId) == first.nodeId) {
                  const auto title = model_.layout(graphId).title;
                  if (!title.isEmpty()) { nodeLabel = title; }
                  break;
                }
              }
              const QString summary = validationIssues.size() > 1
                  ? tr("Fix %1 fields before running (starting at %2).").arg(validationIssues.size()).arg(nodeLabel)
                  : !first.property.isEmpty()
                      ? tr("Fix \"%1\" on %2 before running.").arg(displayName(first.property), nodeLabel)
                      : tr("Fix %1 before running: %2").arg(nodeLabel, first.message);
              message_ = summary;
              notify("error", summary);
              inspectorDismissed_ = false;
              if (selectNode(first.nodeId)) {
                syncInspector();
                if (auto *dock = ensureInspectorDock()) { dock->show(); }
              }
              schedulePanelChanged();
            } else if (id == run_ && terminal) {
              if (!silent) {
                message_ = event["error"].toString().isEmpty() ? tr("Run %1").arg(status) : event["error"].toString();
                if (session_.runsInProcess(id)) { message_ += tr(" (local)"); }
                const auto plan = session_.lastPartialPlan();
                if (!plan.stale.isEmpty()) { message_ += tr(" · Reusing generations from edited nodes: %1").arg(plan.stale.join(", ")); }
              }
              schedulePanelChanged();
            }
            if (id == run_ && terminal) {
              if (instantPending_) {
                  const auto edit = *std::exchange(instantPending_, std::nullopt);
                  const auto generation = instantUpdateGeneration_;
                  QTimer::singleShot(0, this, [this, edit, generation] {
                      if (generation == instantUpdateGeneration_ && !runActive()
                          && (session_.localRunnerReady() || (!edit.localOnly && session_.connected()))) {
                          instantRerun(edit);
                      }
                  });
              } else if (scrubbing_ && canvas_->scene().sliderDraftNode() == QtNodes::InvalidNodeId) {
                  setScrubbing(false);
              }
            }
            if (validationIssues.isEmpty() && (event["type"] == "error" || status == "failed" || status == "error")) {
              showOutput();
            }
          });
  connect(&session_, &node_editor::WorkflowSession::saved, this,
          [this](const auto &) {
            if (!session_.dirty()) {
              document_.undoStack()->setClean();
              message_ = session_.host() && session_.host()->isLocal() ? tr("Saved") : tr("Saved to server");
              refresh();
            }
          });
  connect(&session_, &node_editor::WorkflowSession::stateChanged, this,
          [this] {
            runtime_.setConnected(session_.connected() || session_.runsInProcess(run_));
            if (session_.connected() && message_ == tr("Connecting to server")) {
              message_ = tr("Connected to server");
            }
            if (session_.conflictPending() && !conflictPresented_) {
              QTimer::singleShot(0, this, [this] { if (session_.conflictPending()) { showServerSync(); } });
            }
            conflictPresented_ = session_.conflictPending();
            schedulePanelChanged();
          });
  node_editor::schema::WorkflowResponse emptyWorkflow;
  emptyWorkflow.omittedFields_.set();
  emptyWorkflow.graph = node_editor::schema::Nullable<node_editor::schema::Box<node_editor::schema::Graph>>{
      node_editor::schema::Box<node_editor::schema::Graph>{}};
  auto result = document_.loadTyped(emptyWorkflow);
  if (!result) {
    message_ = result.error;
  }
  refresh();
  connect(this, &EditorWindow::panelChanged, this, &EditorWindow::notifyTabs);
}
EditorWindow::~EditorWindow() {
    document_.setLiveSession(nullptr);
    // Design section 7: detach the live wgpu surface and close the live session
    // BEFORE any QDockWidget, QQuickWidget, or container QWindow is destroyed.
    closeLiveSession();
    // Popups retain callbacks into their Quick children and the inspector.
    // Cancel every generation before panels or scene selection are destroyed.
    clearDynamicPortDialogs();
    // Docks die in ~QWidget after this class is gone, so their visibility and
    // destroyed signals must not reach its slots.
    for (auto *dock : findChildren<QDockWidget *>()) {
        dock->disconnect(this);
    }
  if (!tabOwner_) {
    const auto tabs = tabs_;
    // Owner panels forward to the active tab and must die before the tabs do.
    for (auto panel : findChildren<QQuickWidget *>()) {
      const auto inTab = std::any_of(tabs.cbegin(), tabs.cend(), [panel](EditorWindow *tab) { return tab->isAncestorOf(panel); });
      if (!inTab) {
        // native-rules #2: naked delete of a member that also has a Qt parent, order managed by hand
        delete panel;
      }
    }
    tabs_.clear();
    // Children forward to their parent surface and open after it, so they go first.
    for (auto it = tabs.crbegin(); it != tabs.crend(); ++it) {
      // native-rules #2: naked delete of a member that also has a Qt parent, order managed by hand
      delete *it;
    }
    return;
  }
  if (codeEditorDialog_) { codeEditorDialog_->reject(); }
  // native-rules #2: naked delete of a member that also has a Qt parent, order managed by hand
  delete canvasDropDialog_.data();
  // native-rules #2: naked delete of a member that also has a Qt parent, order managed by hand
  delete canvasDrops_;
  canvasDrops_ = nullptr;
  // native-rules #2: naked delete of a member that also has a Qt parent, order managed by hand
  delete compatiblePicker_;
  // native-rules #2: naked delete of a member that also has a Qt parent, order managed by hand
  delete serverSyncDialog_.data();
  // native-rules #2: naked delete of a member that also has a Qt parent, order managed by hand
  delete lineage_;
  // native-rules #2: naked delete of a member that also has a Qt parent, order managed by hand
  delete canvasMedia_;
  // native-rules #2: naked delete of a member that also has a Qt parent, order managed by hand
  delete cardMediaLoader_;
  // native-rules #2: naked delete of a member that also has a Qt parent, order managed by hand
  delete inlineTitle_;
  // native-rules #2: naked delete of a member that also has a Qt parent, order managed by hand
  delete inlinePresenter_;
  // Dock animations can resize the viewport while bound overlays are destroyed.
  canvas_->hostWidget().removeEventFilter(this);
  canvas_->viewportWidget().removeEventFilter(this);
  // ~QWidget sends the panels a Hide event, which must not reach eventFilter
  // once their QQuickWidget part is gone.
  if (catalogPanel_) { catalogPanel_->removeEventFilter(this); }
  if (nodeMenu_) { nodeMenu_->removeEventFilter(this); }
  // The price chip's size signals reposition it, so they stop before it dies.
  if (priceChipOverlay_ && priceChipOverlay_->rootObject()) { priceChipOverlay_->rootObject()->disconnect(this); }
  miniMapPopup_.reset();
  setupGuide_.reset();
  agentBannerOverlay_.reset();
  toolbarOverlay_.reset();
  queueOverlay_.reset();
  selectionOverlay_.reset();
  nodeInfoOverlay_.reset();
  priceChipOverlay_.reset();
  viewportOverlay_.reset();
  miniMapControls_.reset();
  // Panels bind to members of this class and must die before those members.
  // The Quick canvas's own widget stays until the canvas below goes, and a
  // panel inside a deleted panel is skipped.
  QList<QPointer<QQuickWidget>> panels;
  for (auto panel : findChildren<QQuickWidget *>()) {
    if (panel != &canvas_->viewportWidget()) { panels.append(panel); }
  }
  for (const auto &panel : panels) {
    // native-rules #2: naked delete of a member that also has a Qt parent, order managed by hand
    delete panel.data();
  }
  cancelViewAnimation();
  canvas_.reset();
}
std::unique_ptr<CanvasOverlay> EditorWindow::canvasOverlay(const QString &file, const QVariantMap &properties, qreal z) {
  auto overlay = CanvasOverlay::onQuickCanvas(*canvas_, *engine_,
      QUrl(QStringLiteral("qrc:/qt/qml/NodeTool/NodeEditor/") + file + QStringLiteral(".qml")), properties, z);
  overlay->setObjectName(file);
  return overlay;
}

QQuickWidget *EditorWindow::panel(const QString &file, const QVariantMap &properties) {
  // One engine keeps a single Theme singleton across every panel.
  auto w = new QQuickWidget(engine_, this);
  w->setResizeMode(QQuickWidget::SizeRootObjectToView);
    if (file == "Inspector") {
        w->setAcceptDrops(true);
    }
    if (!properties.isEmpty()) {
        w->setInitialProperties(properties);
    }
  // A panel from another module names its whole resource URL.
  w->setSource(file.startsWith(QLatin1String("qrc:")) ? QUrl(file) : QUrl("qrc:/qt/qml/NodeTool/NodeEditor/" + file + ".qml"));
  return w;
}
QString EditorWindow::serverSaveState() const {
  if (!tabOwner_) { return activeEditor_->serverSaveState(); }
    if (inlineChild_ && childParent_) { return childParent_->serverSaveState(); }
  if (session_.autosaveState() == "deleted") { return tr("Server deleted"); }
  if (session_.conflictPending()) { return tr("Server conflict"); }
  if (session_.saving()) { return tr("Saving to server"); }
  if (session_.autosaveState() == "error") { return tr("Server save failed"); }
  if (!session_.serverBound()) { return tr("Local workflow"); }
  return session_.dirty() ? tr("Server changes unsaved") : tr("Saved to server");
}
QString EditorWindow::saveState() const {
  if (!tabOwner_) { return activeEditor_->saveState(); }
    if (inlineChild_ && childParent_) { return childParent_->saveState(); }
  if (cloud_) { return cloud_->syncText(); }
  if (session_.serverBound() || session_.saving() || serverSyncNeedsAttention()) { return serverSaveState(); }
  if (file_.isEmpty()) { return document_.undoStack()->isClean() ? tr("New workflow") : tr("Unsaved"); }
  return document_.undoStack()->isClean() ? tr("Saved locally") : tr("Unsaved local changes");
}
namespace {
// DESIGN.md dialogs: a frameless, transparent overlay that stays inside the
// editor window, so only the QML overlay surface shows. Focus returns to the
// widget that had it when the dialog opened. Escape closes through QDialog.
QQuickWidget *createOverlayDialog(QDialog *dialog, QQmlEngine *engine, const QVariantMap &properties, const QUrl &source) {
  dialog->setWindowFlags(Qt::Dialog | Qt::FramelessWindowHint);
  dialog->setAttribute(Qt::WA_DeleteOnClose);
  dialog->setAttribute(Qt::WA_TranslucentBackground);
  const QPointer<QWidget> trigger(QApplication::focusWidget());
  QObject::connect(dialog, &QDialog::finished, dialog, [trigger] {
    if (trigger) { trigger->setFocus(Qt::OtherFocusReason); }
  });
  auto *content = new QQuickWidget(engine, dialog);
  content->setAttribute(Qt::WA_TranslucentBackground);
  content->setClearColor(Qt::transparent);
  content->setResizeMode(QQuickWidget::SizeRootObjectToView);
  content->setInitialProperties(properties);
  content->setSource(source);
  auto *layout = new QVBoxLayout(dialog);
  layout->setContentsMargins(0, 0, 0, 0);
  layout->addWidget(content);
  return content;
}
void showOverlayDialog(QDialog *dialog, QQuickWidget *content, QWidget *window, QSize size) {
  dialog->resize(size.boundedTo(window->size()));
  dialog->move(window->mapToGlobal(window->rect().center()) - QPoint(dialog->width() / 2, dialog->height() / 2));
  dialog->show();
  content->setFocus(Qt::OtherFocusReason);
}
}
void EditorWindow::showWorkflowDetails(const QString &kind) {
  if (kind == "versions") {
    for (auto *existing : findChildren<QDockWidget *>("workflow-versions-dock")) { existing->close(); }
    auto *dock = new QDockWidget(tr("Version history"), dockHost_);
    dock->setObjectName("workflow-versions-dock");
    dock->setAttribute(Qt::WA_DeleteOnClose);
    dock->setTitleBarWidget(new QWidget(dock));
    dock->setAllowedAreas(Qt::BottomDockWidgetArea);
    if (outputDock_) { outputDock_->hide(); }
    auto *content = new QQuickWidget(engine_, dock);
    content->setResizeMode(QQuickWidget::SizeRootObjectToView);
    content->setInitialProperties({{"controller", QVariant::fromValue(&versions_)}});
    content->setSource(QUrl("qrc:/qt/qml/NodeTool/NodeEditor/VersionHistoryPanel.qml"));
    // The dock never narrows below the width where every control keeps its label on one line.
    // The panel's minimum follows the UI scale and the panel reports each change, so the dock follows it.
    content->setMinimumWidth(qCeil(content->rootObject()->property("minimumWidth").toReal()));
    connect(&versions_, &node_editor::WorkflowVersions::panelMinimumWidthChanged, content, [content](qreal width) {
        content->setMinimumWidth(qCeil(width));
    });
    dock->setWidget(content);
    connect(content->rootObject(), SIGNAL(closeRequested()), dock, SLOT(close()));
    dockHost_->addDockWidget(Qt::BottomDockWidgetArea, dock);
    dockHost_->resizeDocks({dock}, {height() / 2}, Qt::Vertical);
    connect(this, &EditorWindow::documentEpochChanged, dock, &QDockWidget::close);
    connect(this, &EditorWindow::credentialsEpochChanged, dock, &QDockWidget::close);
    // The status bar Versions tab shows whether the panel is open.
    connect(dock, &QDockWidget::visibilityChanged, this, &EditorWindow::schedulePanelChanged);
    connect(dock, &QObject::destroyed, this, &EditorWindow::schedulePanelChanged);
    versions_.load(kind); dock->show(); return;
  }
  for (auto *existing : findChildren<QDialog *>("workflow-details-dialog")) { existing->close(); }
  auto *dialog = new QDialog(this);
  dialog->setObjectName("workflow-details-dialog");
  auto *content = createOverlayDialog(dialog, engine_, {{"controller", QVariant::fromValue(&versions_)}, {"kind", kind}},
                                      QUrl("qrc:/qt/qml/NodeTool/NodeEditor/WorkflowDetails.qml"));
  connect(this, &EditorWindow::documentEpochChanged, dialog, &QDialog::close);
  connect(this, &EditorWindow::credentialsEpochChanged, dialog, &QDialog::close);
  showOverlayDialog(dialog, content, this, {640, 680});
  versions_.load(kind);
}
void EditorWindow::showRunTrace() {
  for (auto *dock : findChildren<QDockWidget *>("run-trace-dock")) {
    dock->show();
    dock->raise();
    return;
  }
  auto *dock = new QDockWidget(tr("Run trace"), dockHost_);
  dock->setObjectName("run-trace-dock");
  dock->setAttribute(Qt::WA_DeleteOnClose);
  dock->setAllowedAreas(Qt::BottomDockWidgetArea);
  dock->setTitleBarWidget(new QWidget(dock));
  auto *content = new QQuickWidget(engine_, dock);
  content->setResizeMode(QQuickWidget::SizeRootObjectToView);
  content->setInitialProperties({{"controller", QVariant::fromValue(&runTrace_)}, {"agentAvailable", false}});
  content->setSource(QUrl("qrc:/qt/qml/NodeTool/RunTrace/RunTracePanel.qml"));
  dock->setWidget(content);
  if (content->rootObject()) {
    connect(content->rootObject(), SIGNAL(closeRequested()), dock, SLOT(close()));
    connect(content->rootObject(), SIGNAL(reportRequested(QString,QString)), this, SLOT(reportError(QString,QString)));
  }
  connect(dock, &QDockWidget::visibilityChanged, &runTrace_, &runtrace::RunTraceController::setActive);
  connect(this, &EditorWindow::documentEpochChanged, dock, &QDockWidget::close);
  connect(this, &EditorWindow::credentialsEpochChanged, dock, &QDockWidget::close);
  connect(dock, &QObject::destroyed, &runTrace_, [this] { runTrace_.setActive(false); });
  // The status bar Trace tab shows whether the panel is open.
  connect(dock, &QDockWidget::visibilityChanged, this, &EditorWindow::schedulePanelChanged);
  connect(dock, &QObject::destroyed, this, &EditorWindow::schedulePanelChanged);
  runTrace_.setWorkflow(document_.snapshot().value("id").toString(), document_.snapshot().value("name").toString());
  if (outputDock_) { outputDock_->hide(); }
  dockHost_->addDockWidget(Qt::BottomDockWidgetArea, dock);
  dockHost_->resizeDocks({dock}, {height() / 2}, Qt::Vertical);
  dock->show();
  runTrace_.refresh();
}
void EditorWindow::showServerSync() {
  if (serverSyncDialog_) {
    serverSyncDialog_->show();
    serverSyncDialog_->raise();
    serverSyncDialog_->activateWindow();
    return;
  }
  auto dialog = new QDialog(this);
  dialog->setObjectName("server-sync-dialog");
  dialog->setWindowTitle(tr("Server workflow"));
  serverSyncDialog_ = dialog;
  auto *content = createOverlayDialog(dialog, engine_,
                                      {{"workflowSession", QVariant::fromValue(&session_)},
                                       {"lastError", session_.autosaveState() == "error" ? message_ : QString{}}},
                                      QUrl("qrc:/qt/qml/NodeTool/NodeEditor/ServerSyncPanel.qml"));
  if (const auto root = content->rootObject()) {
    connect(root, SIGNAL(closeRequested()), dialog, SLOT(close()));
    connect(root, SIGNAL(saveLocalAsRequested()), this, SLOT(saveLocalCopyAs()));
  }
  showOverlayDialog(dialog, content, this, {720, 640});
}
void EditorWindow::showShareDialog() {
  if (!tabOwner_) { activeEditor_->showShareDialog(); return; }
  if (!menuActionEnabled(QStringLiteral("Share"))) { return; }
  auto *account = (tabOwner_ ? tabOwner_ : this)->accountServers_->controllerFor(cloudOrigin_);
  for (auto *existing : findChildren<QDialog *>("share-dialog")) { existing->close(); }
  auto *dialog = new QDialog(this);
  dialog->setObjectName("share-dialog");
  dialog->setWindowTitle(tr("Share %1").arg(workflowName()));
  auto *content = createOverlayDialog(dialog, engine_,
                                      {{"account", QVariant::fromValue(account)},
                                       {"kind", QStringLiteral("workflow")},
                                       {"documentId", cloudId_},
                                       {"content", cloud_->content()}},
                                      QUrl("qrc:/qt/qml/NodeTool/NodeEditor/SharePanel.qml"));
  if (const auto root = content->rootObject()) {
    connect(root, SIGNAL(closeRequested()), dialog, SLOT(close()));
  }
  connect(this, &EditorWindow::documentEpochChanged, dialog, &QDialog::close);
  showOverlayDialog(dialog, content, this, {640, 720});
}
bool EditorWindow::transferAvailable() const {
  const auto owner = tabOwner_ ? tabOwner_ : this;
  static const QRegularExpression fullId(QStringLiteral("^[0-9a-f]{32}$"));
  const auto url = QUrl(session_.serverUrl());
  return !cloud_ && owner->accountServers_ && owner->bundledServer_.isValid()
         && url.adjusted(QUrl::StripTrailingSlash) == owner->bundledServer_.adjusted(QUrl::StripTrailingSlash)
         && fullId.match(owner->activeProject()).hasMatch();
}
void EditorWindow::showTransferDialog() {
  if (!tabOwner_) { activeEditor_->showTransferDialog(); return; }
  if (!transferAvailable()) { return; }
  auto *account = tabOwner_->accountServers_->current();
  for (auto *existing : findChildren<QDialog *>("transfer-dialog")) { existing->close(); }
  auto *dialog = new QDialog(this);
  dialog->setObjectName("transfer-dialog");
  dialog->setWindowTitle(tr("Publish or synchronize %1").arg(projectName()));
  auto *content = createOverlayDialog(dialog, engine_,
                                      {{"account", QVariant::fromValue(account)},
                                       {"serverUrl", QUrl(session_.serverUrl())},
                                       {"bundledServerUrl", tabOwner_->bundledServer_},
                                       {"serverToken", session_.token()},
                                       {"projectId", tabOwner_->activeProject()},
                                       {"projectName", projectName()},
                                       {"readLink", true}},
                                      QUrl("qrc:/qt/qml/NodeTool/NodeEditor/TransferPanel.qml"));
  if (const auto root = content->rootObject()) {
    connect(root, SIGNAL(closeRequested()), dialog, SLOT(close()));
    QMetaObject::invokeMethod(root, "start");
  }
  showOverlayDialog(dialog, content, this, {640, 720});
}
void EditorWindow::showCanvasDrops() {
  if (canvasDropDialog_) { canvasDropDialog_->show(); canvasDropDialog_->raise(); return; }
  auto *dialog = new QDialog(this);
  dialog->setObjectName("canvas-drop-dialog");
  dialog->setWindowTitle(tr("Canvas uploads"));
  canvasDropDialog_ = dialog;
  auto *content = createOverlayDialog(dialog, engine_, {{"controller", QVariant::fromValue(canvasDrops_)}},
                                      QUrl("qrc:/qt/qml/NodeTool/NodeEditor/CanvasDropPanel.qml"));
  if (const auto root = content->rootObject()) connect(root, SIGNAL(closeRequested()), dialog, SLOT(close()));
  showOverlayDialog(dialog, content, this, {444, 540});
}
QString EditorWindow::defaultSavePath() const {
  auto name = document_.snapshot()["name"].toString().trimmed();
  name.replace(QRegularExpression(QStringLiteral("[\\\\/:*?\"<>|]")), QStringLiteral(" "));
  if (name.isEmpty()) { name = tr("Untitled workflow"); }
  return QDir(QStandardPaths::writableLocation(QStandardPaths::DocumentsLocation)).filePath(name + QStringLiteral(".json"));
}
void EditorWindow::saveAs() {
  if (!tabOwner_) { activeEditor_->saveAs(); return; }
  const auto current = document_.snapshot()["name"].toString().trimmed();
  const auto suggested = current.isEmpty() ? tr("New Workflow") : current;
  bool ok = false;
  const auto chosen = QInputDialog::getText(this, tr("Save As"), tr("Workflow name"), QLineEdit::Normal, suggested, &ok).trimmed();
  if (!ok || chosen.isEmpty()) { return; }
  session_.saveAs(chosen);
}
void EditorWindow::saveLocalCopyAs() {
  const auto snapshot = document_.snapshot();
  QWidget *owner = serverSyncDialog_ ? static_cast<QWidget *>(serverSyncDialog_.data()) : this;
  const auto title = serverSyncDialog_ ? tr("Save Local Copy") : tr("Export Workflow");
  const auto path = QFileDialog::getSaveFileName(owner, title, defaultSavePath(), tr("Workflow (*.json)"));
  if (path.isEmpty()) { return; }
  const auto bytes = QJsonDocument(snapshot).toJson(); // json-boundary: local file save codec
  QSaveFile file(path);
  if (!file.open(QIODevice::WriteOnly) || file.write(bytes) != bytes.size() || !file.commit()) {
    QMessageBox::warning(owner, title, file.errorString());
    return;
  }
  // Export writes a standalone .json file. The server sync dialog's copy leaves the conflict open.
  message_ = serverSyncDialog_ ? tr("Saved a local copy. Server changes remain unresolved.")
                               : tr("Exported workflow to %1").arg(QDir::toNativeSeparators(path));
  schedulePanelChanged();
}
void EditorWindow::syncSourcePreviews() {
  QHash<QString, node_editor::schema::GraphNode> byId;
  for (const auto &box : document_.typedNodes()) { byId.insert(box.get().id, box.get()); }
  QVector<SourcePreviewEntry> values;
  QHash<QString, node_editor::PreviewSourceAssets::Wire> wires;
  for (const auto &edgeBox : document_.typedEdges()) {
    const auto &edge = edgeBox.get();
    const auto targetIt = byId.constFind(edge.target);
    const auto sourceIt = byId.constFind(edge.source);
    if (targetIt == byId.cend() || sourceIt == byId.cend()) { continue; }
    const auto &target = *targetIt;
    const auto &source = *sourceIt;
    const auto &sourceType = source.type;
    if (target.type != QLatin1String("nodetool.workflows.base_node.Preview") || edge.targetHandle != QLatin1String("value")) { continue; }
    const auto data = source.data.has_value() ? source.data->toObject() : QJsonObject{}; // json-boundary: dynamic constant/input node value
    if ((sourceType.startsWith(QLatin1String("nodetool.input.")) || sourceType.startsWith(QLatin1String("nodetool.constant.")))
        && data.contains("value") && !data["value"].isNull()) {
      values.append(SourcePreviewEntry{target.id, data["value"]});
    } else {
      wires.insert(target.id, {source.id, edge.sourceHandle});
    }
  }
  previewAssets_.request(session_.serverBound() ? session_.workflow()["id"].toString() : QString{}, wires);
  const auto saved = previewAssets_.values();
  for (auto it = saved.cbegin(); it != saved.cend(); ++it) { values.append(SourcePreviewEntry{it.key(), it.value()}); }
  if (values == sourcePreviewValues_) { return; }
  sourcePreviewValues_ = values;
  const QString job = "graph-values";
  sourcePreviews_.reset();
  if (values.isEmpty()) { return; }
  sourcePreviews_.beginRun(job);
  for (const auto &item : values) {
    sourcePreviews_.ingest(job, {{"type", "output_update"}, {"job_id", job}, {"node_id", item.node},
                                 {"output_name", "output"}, {"value", item.value}, {"done", true}});
  }
}
namespace {
// A card preview of a local-media image: at most 512 px, and owning its pixels,
// so it stays valid after the store releases the run.
QImage localPreview(const QString &uri) {
  const auto stored = node_editor::LocalMediaStore::instance().image(uri);
  if (stored.isNull()) { return {}; }
  // Borrows the store's pixels. `stored` keeps them alive until the copy below.
  const QImage pixels(stored.rgba->data(), int(stored.width), int(stored.height), int(stored.width) * 4,
                      QImage::Format_RGBA8888);
  constexpr int side = 512;
  if (pixels.width() <= side && pixels.height() <= side) { return pixels.copy(); }
  return pixels.scaled(side, side, Qt::KeepAspectRatio, Qt::SmoothTransformation);
}
}  // namespace
void EditorWindow::syncRuntimePreviews() {
  QVariantList mediaEntries;
  for (const auto &value : runOutput_.entries()) {
    const auto entry = value.toMap();
    for (const auto &item : entry["media"].toList()) {
      auto media = item.toMap();
      media["runId"] = runOutput_.selectedRunId();
      media["nodeId"] = entry["nodeId"];
      media["outputName"] = entry["outputName"];
      mediaEntries.append(media);
    }
  }
  if (outputMedia_ != mediaEntries) { outputMedia_ = mediaEntries; emit mediaChanged(); }
  QHash<QString, QString> primaryOutputs;
  // Match the web editor: only Output, Preview, ContentCard, AudioOut and bespoke
  // preview bodies display runtime output on their canvas card.
  QSet<QString> cardOutputNodes;
  for (const auto id : model_.allNodeIds()) {
    const auto *node = model_.typedNode(id);
    const auto *meta = model_.typedMetadata(id);
    const auto metadata = model_.metadata(id);
    const auto type = node ? node->type : metadata["node_type"].toString(metadata["type"].toString());
    const auto body = cardBodyForTyped(type, meta);
    if (!type.startsWith(QLatin1String("nodetool.constant."))
        && !type.startsWith(QLatin1String("nodetool.input."))
        && showsCardOutput(body)) {
      cardOutputNodes.insert(model_.resourceId(id));
    }
    const auto outputs = metadata["outputs"].toArray();
    if (outputs.isEmpty()) { continue; }
    auto primary = outputs.first().toObject()["name"].toString();
    const auto named = metadata["primary_output"].toString();
    for (const auto &output : outputs) {
      if (!named.isEmpty() && output.toObject()["name"].toString() == named) { primary = named; break; }
    }
    primaryOutputs.insert(model_.resourceId(id), primary);
  }
  QVariantList canvasCollections;
  QSet<QString> previews;
  QSet<QString> namedSinks;
  for (const auto &value : document_.nodes()) {
    const auto node = value.toObject();
    const auto type = node["type"].toString();
    const auto nodeId = node["id"].toString();
    if (type == "nodetool.workflows.base_node.Preview") { previews.insert(nodeId); namedSinks.insert(nodeId); }
    if (type == "nodetool.output.Output" || type.startsWith("nodetool.output.")) { namedSinks.insert(nodeId); }
  }
  // The kernel sends output_update only for an output with no outgoing wire. A
  // node inside a chain reports its result in node_update, so its audio or
  // video plays on the card from there. Its images take the preview path below.
  QVariantList chainMedia;
  for (const auto &value : runOutput_.entries()) {
    const auto entry = value.toMap();
    const auto id = entry["nodeId"].toString();
    const auto primary = primaryOutputs.constFind(id);
    const auto items = entry["items"].toList();
    if (!cardOutputNodes.contains(id) || (primary == primaryOutputs.cend() && !namedSinks.contains(id))) { continue; }
    if (entry["kind"] == "status") {
      if (primary == primaryOutputs.cend()) { continue; }
      const auto path = "$/" + *primary;
      QVariantList played;
      for (const auto &item : items) {
        const auto media = item.toMap();
        const auto at = media["path"].toString();
        if ((media["kind"] == "audio" || media["kind"] == "video") && (at == path || at.startsWith(path + '/'))) { played.append(media); }
      }
      if (played.isEmpty()) { continue; }
      auto rich = entry;
      rich["renderer"] = QStringLiteral("generic");
      rich["items"] = played;
      chainMedia.append(QVariantMap{{"nodeId", id}, {"runId", runOutput_.selectedRunId()}, {"outputName", *primary}, {"items", played}, {"notice", entry["previewNotice"]}, {"richEntry", rich}, {"previewActions", previews.contains(id)}});
      continue;
    }
    // Output and Preview sinks with a name report their one output under that name (clientFacingOutputName in runner.ts).
    if (entry["kind"] != "output" || (!namedSinks.contains(id) && *primary != entry["outputName"].toString())) { continue; }
    canvasCollections.append(QVariantMap{{"nodeId", entry["nodeId"]}, {"runId", runOutput_.selectedRunId()}, {"outputName", entry["outputName"]}, {"items", items}, {"notice", entry["previewNotice"]}, {"richEntry", entry}, {"previewActions", previews.contains(id)}});
  }
  // setCollections keeps the first collection of a node, so an output_update wins.
  canvasCollections += chainMedia;
  syncSourcePreviews();
  for (const auto &value : sourcePreviews_.entries()) {
    const auto entry = value.toMap();
    canvasCollections.append(QVariantMap{{"nodeId", entry["nodeId"]}, {"runId", QString()}, {"outputName", entry["outputName"]}, {"items", entry["items"]}, {"notice", entry["previewNotice"]}, {"richEntry", entry}, {"previewActions", previews.contains(entry["nodeId"].toString())}});
  }
  if (canvasMedia_) { canvasMedia_->setCollections(canvasCollections); }

  // A card keeps its image until the next one has loaded, also across runs. A
  // new run holds the results of the nodes it has not run yet
  // (NodeRuntimeModel::beginRun), as a preview run does for reused upstream
  // nodes. Without the image, the card would draw the held result as JSON.
  previewRun_ = runOutput_.selectedRunId();
  QSet<QString> imageNodes;
  QSet<QString> reported;
  for (const auto &value : runOutput_.entries()) {
    const auto entry = value.toMap();
    const auto id = entry["nodeId"].toString();
    if (id.isEmpty() || !cardOutputNodes.contains(id)) { continue; }
    // A running or queued status is not a new result. The card keeps the
    // held image until the node outputs, completes or fails in this run.
    const auto status = entry["status"].toString();
    if (entry["kind"] == "output" || status == "completed" || status == "error" || status == "failed") { reported.insert(id); }
    for (const auto &mediaValue : entry["media"].toList()) {
      const auto media = mediaValue.toMap();
      if (media["kind"] != "image") { continue; }
      imageNodes.insert(id);
      const auto source = media["locator"];
      if (runtimePreviewSources_.value(id) != source) {
        runtimePreviewSources_[id] = source;
        const auto uri = source.toMap().value("uri").toString();
        if (node_editor::LocalMediaStore::isLocalMedia(uri)) {
          // The in-process runner's pixels are in this process. The card takes
          // them directly instead of the resolver's encoded cache file.
          mediaResolver_.cancel("node-image:" + id);
          const auto preview = localPreview(uri);
          if (!preview.isNull()) { model_.setRuntimePreview(id, preview); }
        } else {
          mediaResolver_.resolve("node-image:" + id, source);
        }
      }
      break;
    }
  }
  for (const auto &id : runtimePreviewSources_.keys()) {
    const auto state = runtime_.nodeState(id);
    const bool held = !reported.contains(id) && (state.result.has_value() || state.outputs.has_value() || !state.text.isEmpty());
    if (!imageNodes.contains(id) && !held) {
      mediaResolver_.cancel("node-image:" + id);
      model_.setRuntimePreview(id, {});
      mediaResolver_.release("node-image:" + id);
      runtimePreviewSources_.remove(id);
    }
  }
}
// Classes moved in A2 read only through the host. It opens after the
// connect, or in local mode (openLocal), and each runs the load it was asked
// for while it had none.
void EditorWindow::bindHost(const std::shared_ptr<node_editor::EditorHost> &host) {
  host_ = host;
  previewAssets_.setHost(host);
  assetPicker_.setHost(host);
  documentPicker_.setHost(host);
  node_editor::bindProjectFiles(projectFiles_, host);
  node_editor::setProjectFolderHost(projectFolder_, host);
  if (engine_) {
    node_editor::installLocalAssetPreviews(*engine_, host);
    if (!tabOwner_ || tabOwner_->activeEditor_ == this) {
      node_editor::EditorHostContext::setHost(*engine_, host);
    }
  }
  node_editor::setLibraryHost(library_, host);
  entities_.setHost(host);
  browser_.setHost(host);
  browser_.setScopeProject(browserProjectId());
  resourcePicker_.setHost(host);
  childSources_.setHost(host);
  mediaResolver_.setHost(host);
  if (canvasDrops_) { canvasDrops_->setHost(host); }
  setup_.setHost(host);
  node_editor::bindRunTrace(runTrace_, host);
  // A trace panel opened before the host arrived loads now.
  if (host && traceVisible()) { runTrace_.refresh(); }
  modelPicker_.setHost(host);
  exampleGallery_.setHost(host);
  if (examplesVisible()) { exampleGallery_.refresh(); }
  syncPackSetup();
}
bool EditorWindow::remoteHost() const {
  const auto host = host_.lock();
  return host && !host->isLocal();
}
void EditorWindow::openLocal(node_editor::EditorHost::LocalOptions options) {
  if (!tabOwner_) { activeEditor_->openLocal(std::move(options)); return; }
  localDetail_ = tr("Opening the local data folder");
  session_.expectLocalHost();
  if (tabOwner_) {
    for (auto *tab : tabOwner_->tabs_) {
      if (tab && tab != this && tab->session_.serverUrl().isEmpty() && !tab->localHost_) {
        tab->session_.expectLocalHost();
      }
    }
  }
  syncChrome();
  localOpen_ = node_editor::EditorHost::openLocalAsync(std::move(options))
      .then(localReceiver_, [self = QPointer(this)](nodetool::Result<std::shared_ptr<node_editor::EditorHost>> opened) {
        if (!self) { return; }
        auto *window = self.data();
        window->localOpenDone(std::move(opened));
      });
}
void EditorWindow::localOpenDone(nodetool::Result<std::shared_ptr<node_editor::EditorHost>> opened) {
  // A server chosen while the folder opened replaces local mode.
  if (!session_.serverUrl().isEmpty()) { localDetail_.clear(); syncChrome(); return; }
  if (!opened) {
    localDetail_ = tr("Local data folder did not open: %1").arg(QString::fromStdString(opened.error().message));
    session_.failLocalHost(localDetail_);
    syncChrome();
    return;
  }
  const auto host = std::move(opened).value();
  // A writer-lock failure opens read-only and names the other app (A7c).
  localDetail_ = host->readOnly()
      ? host->writerLockError()
      : (host->app().usesDaemon() ? tr("Local daemon") : tr("Local data folder"));
  localHost_ = host;
  bindHost(host);
  syncChrome();
  emit localHostOpened(host);
  syncPackSetup();
  if (generationsVisible()) { refreshGenerations(); }
  if (tabOwner_) {
    for (auto *tab : tabOwner_->tabs_) {
      if (tab == this || !tab->session_.serverUrl().isEmpty() || tab->localHost_) { continue; }
      tab->localHost_ = host;
      tab->localDetail_ = localDetail_;
      tab->bindHost(host);
      tab->syncChrome();
      emit tab->localHostOpened(host);
      tab->syncPackSetup();
    }
  }
}
bool EditorWindow::browserVisible() const {
  if (!tabOwner_) { return activeEditor_->browserVisible(); } return browserDock_ && !browserDock_->isHidden(); }
bool EditorWindow::filesVisible() const {
  if (!tabOwner_) { return activeEditor_->filesVisible(); } return filesDock_ && !filesDock_->isHidden(); }
bool EditorWindow::libraryVisible() const {
  if (!tabOwner_) { return activeEditor_->libraryVisible(); } return libraryDock_ && !libraryDock_->isHidden(); }
bool EditorWindow::entitiesVisible() const {
  if (!tabOwner_) { return activeEditor_->entitiesVisible(); } return entitiesDock_ && !entitiesDock_->isHidden(); }
bool EditorWindow::examplesVisible() const {
  if (!tabOwner_) { return activeEditor_->examplesVisible(); } return examplesDock_ && !examplesDock_->isHidden(); }
void EditorWindow::loadBrowser() {
  // A local host has no server URL, and its browser loads too.
  if (session_.serverUrl().isEmpty() && !host_.lock()) { return; }
  // Favourites and view choices other tabs changed since the last load. Its
  // change signal must come before the project load is marked pending.
  browser_.restoreViewSettings();
  browser_.setScopeProject(browserProjectId());
  browserLoadingProjects_ = true;
  browser_.loadProjects();
  projectFolder_.refresh();
}
void EditorWindow::showBrowser(bool visible) {
  if (browserVisible() == visible) { return; }
  if (visible) {
    auto *dock = ensureBrowserDock();
    if (!dock) { return; }
    browserRestoreCatalog_ = catalogVisible();
    if (catalogPanel_) { catalogPanel_->hide(); }
    if (filesDock_) { filesDock_->hide(); }
    if (libraryDock_) { libraryDock_->hide(); }
    if (entitiesDock_) { entitiesDock_->hide(); }
    if (examplesDock_) { examplesDock_->hide(); }
    if (inspectorDock_) { inspectorDock_->hide(); }
    dock->show();
    loadBrowser();
  } else {
    if (browserDock_) { browserDock_->hide(); }
    if (browserRestoreCatalog_) {
      if (auto *catalog = ensureCatalogPanel()) { catalog->show(); }
    }
    syncInspector();
  }
  schedulePanelChanged();
  scheduleViewportSettle();
}
// A workflow opens in a new tab beside this one. The other kinds have no
// native editor, so they open in the web editor as before.
void EditorWindow::openLinkedDocument(const QString &kind, const QString &id) {
  if (id.isEmpty()) { return; }
  if (kind == QStringLiteral("workflow")) { openWorkflow(id); return; }
  if (kind == QStringLiteral("storyboard")) { openStoryDocument(QStringLiteral("storyboards"), id); return; }
  if (kind == QStringLiteral("script")) { openStoryDocument(QStringLiteral("scripts"), id); return; }
  if (!documentPicker_.open(kind, id)) { notify(QStringLiteral("warning"), tr("This %1 has no editor here. Open it in the web workspace.").arg(kind)); }
}
void EditorWindow::openWorkflow(const QString &id) {
  if (id.isEmpty()) return;
  auto owner = tabOwner_ ? tabOwner_ : this;
  for (int i = 0; i < owner->tabs_.size(); ++i) {
    auto tab = owner->tabs_[i];
    if (tab->requestedWorkflow_ == id || (tab->session_.serverBound() && tab->document_.workflowId() == id)) {
      owner->activateSurface(i); return;
    }
  }
  auto tab = owner->activeEditor_;
  if (!tab->file_.isEmpty() || tab->document_.nodeCount() > 0 || !tab->document_.undoStack()->isClean() || tab->session_.serverBound() || !tab->requestedWorkflow_.isEmpty()) {
    owner->newTab(); tab = owner->activeEditor_;
  }
  tab->requestedWorkflow_ = id;
  tab->session_.openWorkflow(id);
}
void EditorWindow::deleteWorkflow(const QString &id, const QString &name) {
  if (!tabOwner_) { activeEditor_->deleteWorkflow(id, name); return; }
  if (id.isEmpty()) { return; }
  const auto epoch = browserEpoch_;
  const auto answer = QMessageBox::question(this, tr("Delete workflow"), tr("Delete “%1” from the server? This cannot be undone.").arg(name), QMessageBox::Cancel | QMessageBox::Yes, QMessageBox::Cancel);
  if (answer == QMessageBox::Yes && epoch == browserEpoch_) { browser_.deleteWorkflow(id); }
}
// The list's rename and edit dialog for a workflow open in a tab. The tab
// saves the change with its own revision, so its unsaved edits go along and
// its next save does not conflict, and the list reloads after that save.
std::optional<QString> EditorWindow::editOpenWorkflow(const QString &id, const QVariantMap &patch) {
  auto *owner = tabOwner_ ? tabOwner_ : this;
  for (auto *tab : owner->tabs_) {
    if (tab->childParent_ || !tab->session_.serverBound() || tab->document_.workflowId() != id) { continue; }
    if (tab->readOnly() || tab->session_.saving() || tab->session_.conflictPending()) {
      return tr("Save or resolve the open copy of this workflow first.");
    }
    connect(&tab->session_, &node_editor::WorkflowSession::saved, this, [this] { browser_.refresh(); }, Qt::SingleShotConnection);
    tab->versions_.saveMetadata(patch);
    tab->schedulePanelChanged();
    return QString();
  }
  return std::nullopt;
}
// WorkflowDeleteDialog.tsx with several workflows.
void EditorWindow::deleteWorkflows(const QStringList &ids) {
  if (!tabOwner_) { activeEditor_->deleteWorkflows(ids); return; }
  if (ids.isEmpty()) { return; }
  const auto epoch = browserEpoch_;
  const auto answer = QMessageBox::question(this, tr("Delete workflows?"),
      tr("Delete %n workflow(s) and their graphs from the server? This cannot be undone.", nullptr, int(ids.size())),
      QMessageBox::Cancel | QMessageBox::Yes, QMessageBox::Cancel);
  if (answer == QMessageBox::Yes && epoch == browserEpoch_) { browser_.deleteWorkflows(ids); }
}
QPair<bool, bool> EditorWindow::queueActivity(const QVariantList &queue) const {
  QPair<bool, bool> activity{false, false};
  const auto &workflow = document_.workflowId();
  for (const auto &item : queue) {
    const auto job = item.toMap();
    if (job["terminal"].toBool()) { continue; }
    // QueueOverlay's hasJobs and runActive's scope.
    if (QStringList{"running", "queued", "scheduled", "starting"}.contains(job["status"].toString())) { activity.first = true; }
    if (job.contains("order") && job["workflow_id"].toString() == workflow) { activity.second = true; }
  }
  return activity;
}
void EditorWindow::updateShownQueue(bool settled) {
  // last_seq changes with each run event and nothing shows it. Without it, a
  // long run holds still and shows, while a burst of preview runs does not.
  auto live = session_.queue();
  for (auto &item : live) {
    auto row = item.toMap();
    row.remove(QStringLiteral("last_seq"));
    item = row;
  }
  if (live == shownQueue_) {
    shownQueueTimer_->stop();
    pendingQueue_.clear();
    return;
  }
  // A Stop is the user's own action, so "Stopping" and a refused Stop show at once.
  const auto stoppingJobs = [](const QVariantList &queue) {
    QSet<QString> jobs;
    for (const auto &item : queue) {
      if (item.toMap()["stopping"].toBool()) { jobs.insert(item.toMap()["jobId"].toString()); }
    }
    return jobs;
  };
  if (stoppingJobs(live) != stoppingJobs(shownQueue_)) { settled = true; }
  if (!settled) {
    // Each change restarts the wait, so only a held queue shows.
    if (live != pendingQueue_ || !shownQueueTimer_->isActive()) { shownQueueTimer_->start(); }
    pendingQueue_ = live;
    return;
  }
  shownQueueTimer_->stop();
  pendingQueue_.clear();
  shownActivity_ = queueActivity(live);
  shownQueue_ = live;
  emit shownQueueChanged();
}
bool EditorWindow::runActive() const {
  if (!tabOwner_) { return activeEditor_->runActive(); }
  if (liveSessionActive()) { return true; }
  for (const auto &item : session_.queue()) {
    const auto job = item.toMap();
    if (job.contains("order") && job["workflow_id"].toString() == document_.snapshot()["id"].toString()
        && !job["terminal"].toBool()) return true;
  }
  return false;
}
bool EditorWindow::outputVisible() const {
  if (!tabOwner_) { return activeEditor_->outputVisible(); } return outputDock_ && !outputDock_->isHidden(); }
bool EditorWindow::catalogVisible() const {
  if (!tabOwner_) { return activeEditor_->catalogVisible(); } return catalogPanel_ && !catalogPanel_->isHidden(); }
bool EditorWindow::inspectorVisible() const {
  if (!tabOwner_) { return activeEditor_->inspectorVisible(); } return inspectorDock_ && !inspectorDock_->isHidden(); }
QString EditorWindow::workflowName() const {
  if (!tabOwner_) { return activeEditor_->workflowName(); }
  if (storySource_) {
    const auto name = storySource_->name();
    return !name.isEmpty() ? name : storySource_->kind() == "scripts" ? tr("Script") : tr("Storyboard");
  }
  const auto snapshot = document_.snapshot();
  if (!snapshot.contains("name") && projectWorkflowFile() && !file_.isEmpty()) {
    auto name = QFileInfo(file_).fileName();
    name.chop(name.endsWith(".workflow.json") ? int(qstrlen(".workflow.json")) : int(QFileInfo(file_).suffix().size()) + 1);
    return name;
  }
  return snapshot["name"].toString(tr("Untitled workflow"));
}
bool EditorWindow::projectWorkflowFile() const {
  return document_.snapshot().value("format") == QLatin1String("nodetool.workflow");
}
bool EditorWindow::canUndo() const {
    if (!tabOwner_) {
        return activeEditor_->canUndo();
    }
    if (inlineChild_ && childParent_) {
        // An edit still waiting to reach the workflow is the next step Undo removes.
        return workflowHost()->canUndo() || hasPendingChildWrite();
    }
    return menuActionEnabled(QStringLiteral("Undo"));
}
bool EditorWindow::canRedo() const {
    if (!tabOwner_) {
        return activeEditor_->canRedo();
    }
    if (inlineChild_ && childParent_) {
        return !hasPendingChildWrite() && workflowHost()->canRedo();
    }
    return menuActionEnabled(QStringLiteral("Redo"));
}
QString EditorWindow::documentSaveStatus() const {
    if (!tabOwner_) {
        return activeEditor_->documentSaveStatus();
    }
    if (inlineChild_ && childParent_) {
        return childParent_->documentSaveStatus();
    }
    if (readOnly()) {
        return QStringLiteral("readOnly");
    }
    if (session_.autosaveState() == "deleted") {
        return QStringLiteral("deleted");
    }
    if (session_.conflictPending()) {
        return QStringLiteral("conflict");
    }
    if (session_.saving()) {
        return QStringLiteral("saving");
    }
    if (session_.autosaveState() == "error") {
        return QStringLiteral("error");
    }
    const bool dirty = session_.serverBound() ? session_.dirty() : !document_.undoStack()->isClean();
    return dirty ? QStringLiteral("dirty") : QStringLiteral("saved");
}
bool EditorWindow::workflowRenamable() const {
    if (!tabOwner_) {
        return activeEditor_->workflowRenamable();
    }
    return !childParent_ && !readOnly() && !projectWorkflowFile();
}
void EditorWindow::renameWorkflow(const QString &name) {
    if (!tabOwner_) {
        activeEditor_->renameWorkflow(name);
        return;
    }
    if (inlineChild_ && childParent_) {
        workflowHost()->renameWorkflow(name);
        return;
    }
    if (!workflowRenamable()) {
        return;
    }
    renameTab(tabOwner_->visibleTabs().indexOf(this), name);
}
QString EditorWindow::graphSummary() const {
  if (!tabOwner_) { return activeEditor_->graphSummary(); }
  return tr("%1 nodes  ·  %2 edges").arg(document_.nodeCount()).arg(document_.typedEdges().size());
}
QVariantMap EditorWindow::selectionInfo() const {
  if (!tabOwner_) { return activeEditor_->selectionInfo(); }
  const auto node = document_.typedNode(selected_);
  if (!node) { return {}; }
  node_editor::schema::NodeMetadata metadata;
  QtNodes::NodeId graphId = QtNodes::InvalidNodeId;
  for (auto id : model_.allNodeIds()) {
    if (model_.resourceId(id) == selected_) {
      graphId = id;
      if (const auto *m = model_.typedMetadata(id)) { metadata = *m; }
    }
  }
  if (graphId == QtNodes::InvalidNodeId) { return {}; }
  const auto ports = [&](QtNodes::PortType type) {
    QVariantList rows;
    const auto &list = model_.typedPorts(graphId, type);
    for (int i = 0; i < list.size(); ++i) {
      const auto id = model_.portData<QString>(graphId, type, QtNodes::PortIndex(i), QtNodes::PortRole::DataType);
      rows.append(QVariantMap{{"name", model_.portData<QString>(graphId, type, QtNodes::PortIndex(i), QtNodes::PortRole::Caption)},
                              {"type", id.isEmpty() ? QStringLiteral("unknown") : id}, {"color", typeColor(id)}});
    }
    return rows;
  };
  const auto &layout = model_.layout(graphId);
  const auto &type = node->type;
  const char *kind = model_.isGroup(graphId) ? "group" : model_.isComment(graphId) ? "comment" : model_.isReroute(graphId) ? "reroute" : "node";
  const auto headline = node->data.has_value() ? node->data->toObject()["headline"].toString(QStringLiteral("Group")) : QStringLiteral("Group");
  QStringList validationErrors;
  for (const auto &issue : model_.nodeValidationIssues(selected_)) {
    if (!issue.message.isEmpty() && !validationErrors.contains(issue.message)) {
      validationErrors.append(issue.message);
    }
  }
  return {{"kind", kind}, {"childGraph", node_editor::isChildNode(*node)},
          {"title", model_.isComment(graphId) ? QStringLiteral("Comment") : model_.isGroup(graphId) ? headline : layout.title},
          {"icon", layout.icon},
          {"namespace", metadata.namespace_.isEmpty() ? type.section('.', 0, -2) : metadata.namespace_},
          {"description", metadata.description},
          {"validationErrors", validationErrors},
          {"inputs", ports(QtNodes::PortType::In)}, {"outputs", ports(QtNodes::PortType::Out)}};
}
int EditorWindow::zoomPercent() const {
  if (!tabOwner_) { return activeEditor_->zoomPercent(); } return int(std::round(canvas_->zoom() * 100)); }
void EditorWindow::showToolTip(const QString &text) {
  if (!tabOwner_) { activeEditor_->showToolTip(text); return; }
  if (text.isEmpty()) { QToolTip::hideText(); } else { QToolTip::showText(QCursor::pos(), text, this); }
}
void EditorWindow::syncInspector() {
  if (historyWorkflowStale_) {
    historyWorkflowStale_ = false;
    generationHistory()->setWorkflow(document_.typedSnapshot());
  }
  generationHistory()->selectNode(selected_);
  dynamicPorts_.setSelectedNode(selected_);
  emit inspectorSynced();
  if (browserVisible()) { return; }
  const bool show = !inspectorDismissed_ && (!selected_.isEmpty() || readOnly());
  if (show) {
    if (auto *dock = ensureInspectorDock()) { dock->setVisible(true); }
  } else if (inspectorDock_) {
    inspectorDock_->setVisible(false);
  }
  // A narrow window shows one side panel at a time and restores the catalog afterward.
  if (show && width() < narrowWindowWidth && catalogVisible()) {
    catalogAutoHidden_ = true;
    if (catalogPanel_) { catalogPanel_->hide(); }
  } else if (catalogAutoHidden_ && (!show || width() >= narrowWindowWidth)) {
    catalogAutoHidden_ = false;
    if (auto *catalog = ensureCatalogPanel()) { catalog->show(); }
  }
}
// useDragHandlers.ts and useAddToGroup.ts: a card dropped on a group joins it
// and the group grows to hold it, and Alt or a shake takes cards out of theirs.
// Positions are the absolute ones the drag ends with.
QJsonArray EditorWindow::dragGroupCommands(const QJsonObject &positions, QtNodes::NodeId groupId, bool detach) { // json-boundary: CanvasViewportHost command batch
  QJsonArray commands; // json-boundary: document command batch
  if (readOnly()) { return commands; }
  QStringList dragged;
  for (const auto &id : selectedIds()) {
    const auto node = document_.typedNode(id);
    const auto parent = node ? node->parent_idOr() : QString{};
    if (positions.contains(id) && !(positions.contains(parent) && !parent.isEmpty())) { dragged.append(id); }
  }
  const auto isGroupType = [](const node_editor::schema::GraphNode &node) { return node.type.endsWith(QLatin1String(".Group")); };
  QStringList detached;
  if (detach) {
    for (const auto &id : dragged) {
      const auto node = document_.typedNode(id);
      if (node && !node->parent_idOr().isEmpty() && !isGroupType(*node)) { detached.append(id); }
    }
    if (!detached.isEmpty()) { commands.append(QJsonObject{{"op", "detachNodes"}, {"ids", QJsonArray::fromStringList(detached)}}); } // json-boundary: document command batch
  }
  for (const auto &command : expandParentCommands(positions, dragged, detached)) { commands.append(command); }
  if (groupId == QtNodes::InvalidNodeId || !model_.nodeExists(groupId)) { return commands; }
  const auto group = model_.resourceId(groupId);
  QStringList joining;
  for (const auto &id : dragged) {
    const auto node = document_.typedNode(id);
    if (!node || id == group || isGroupType(*node)) { continue; }
    if (!node->parent_idOr().isEmpty() && !detached.contains(id)) { continue; }
    joining.append(id);
  }
  if (joining.isEmpty()) { return commands; }
  const auto groupAt = [&](const QString &id) {
    const auto moved = positions.value(id).toObject();
    return moved.isEmpty() ? model_.nodeData(groupId, QtNodes::NodeRole::Position).toPointF() : QPointF(moved["x"].toDouble(), moved["y"].toDouble());
  };
  const auto origin = groupAt(group);
  double right = 0, bottom = 0;
  for (const auto id : model_.allNodeIds()) {
    const auto resource = model_.resourceId(id);
    const bool joins = joining.contains(resource);
    const auto *typed = model_.typedNode(id);
    if (!joins && (!typed || typed->parent_idOr() != group)) { continue; }
    const auto moved = positions.value(resource).toObject();
    const auto at = moved.isEmpty() ? model_.nodeData(id, QtNodes::NodeRole::Position).toPointF() : QPointF(moved["x"].toDouble(), moved["y"].toDouble());
    const auto relative = at - origin;
    right = std::max(right, relative.x() + model_.layout(id).size.width());
    bottom = std::max(bottom, relative.y() + model_.layout(id).size.height());
  }
  for (const auto &id : joining) { commands.append(QJsonObject{{"op", "setNodeField"}, {"id", id}, {"field", "parent_id"}, {"value", group}}); } // json-boundary: document command batch
  // addToGroup pads the grown frame by 25 px on the right and 50 px below.
  const auto size = model_.layout(groupId).size;
  const auto width = std::max<double>(size.width(), right + 25);
  const auto height = std::max<double>(size.height(), bottom + 50);
  if (width > size.width() || height > size.height()) {
    auto ui = model_.uiProperties(groupId);
    ui["width"] = width;
    ui["height"] = height;
    commands.append(QJsonObject{{"op", "setNodeField"}, {"id", group}, {"field", "ui_properties"}, {"value", ui}}); // json-boundary: document command batch
  }
  return commands;
}

// React Flow expandParent, which useSurroundWithGroup.ts sets on every child:
// a card dragged past its group's frame stays in the group, and the frame
// grows to hold it. Past the left or top edge the frame moves out too, and
// the other cards keep their place on the canvas.
QJsonArray EditorWindow::expandParentCommands(const QJsonObject &positions, const QStringList &dragged, const QStringList &detached) { // json-boundary: document command batch
  QJsonArray commands; // json-boundary: document command batch
  QHash<QString, QtNodes::NodeId> nodeIds;
  for (const auto id : model_.allNodeIds()) { nodeIds.insert(model_.resourceId(id), id); }
  const auto absoluteOf = [&](const QString &id) {
    const auto moved = positions.value(id).toObject();
    return moved.isEmpty() ? model_.nodeData(nodeIds.value(id), QtNodes::NodeRole::Position).toPointF()
                           : QPointF(moved["x"].toDouble(), moved["y"].toDouble());
  };
  QHash<QString, QRectF> grown;
  QStringList order;
  for (const auto &id : dragged) {
    const auto node = document_.typedNode(id);
    const auto parent = node ? node->parent_idOr() : QString{};
    if (parent.isEmpty() || detached.contains(id) || !nodeIds.contains(parent) || !model_.isGroup(nodeIds.value(parent))) { continue; }
    if (!grown.contains(parent)) {
      grown.insert(parent, QRectF(absoluteOf(parent), model_.layout(nodeIds.value(parent)).size));
      order.append(parent);
    }
    grown[parent] = grown[parent].united(QRectF(absoluteOf(id), model_.layout(nodeIds.value(id)).size));
  }
  for (const auto &parent : order) {
    const auto groupId = nodeIds.value(parent);
    const QRectF frame(absoluteOf(parent), model_.layout(groupId).size);
    // Whole pixels: the card layout reads a fractional width as missing.
    const auto united = grown.value(parent);
    const QRectF bounds(QPointF(std::floor(united.left()), std::floor(united.top())),
                        QPointF(std::ceil(united.right()), std::ceil(united.bottom())));
    if (frame.contains(united)) { continue; }
    auto ui = model_.uiProperties(groupId);
    ui["width"] = bounds.width();
    ui["height"] = bounds.height();
    commands.append(QJsonObject{{"op", "setNodeField"}, {"id", parent}, {"field", "ui_properties"}, {"value", ui}}); // json-boundary: document command batch
    if (bounds.topLeft() == frame.topLeft()) { continue; }
    QJsonObject moved{{parent, QJsonObject{{"x", bounds.left()}, {"y", bounds.top()}}}}; // json-boundary: document moveNodes command payload
    for (const auto id : model_.allNodeIds()) {
      const auto *typed = model_.typedNode(id);
      if (!typed || typed->parent_idOr() != parent) { continue; }
      const auto resource = model_.resourceId(id);
      const auto at = absoluteOf(resource);
      moved[resource] = QJsonObject{{"x", at.x()}, {"y", at.y()}}; // json-boundary: document moveNodes command payload
    }
    commands.append(QJsonObject{{"op", "moveNodes"}, {"positions", moved}, {"space", "absolute"}}); // json-boundary: document command batch
  }
  return commands;
}

void EditorWindow::positionSelectionToolbar() {
  if (!selectionOverlay_ || !canvas_) { return; }
  bool visible = selectedCount() > 0 && !browserVisible();
  if (!visible && !selectionOverlay_->isVisible()) {
    selectionToolbarFloating_ = false;
    toolbarSelectedAt_.clear();
    positionPriceChip();
    return;
  }
  const auto area = canvas_->hostWidget().rect();
  const auto selection = selectionOverlay_->sizeHint();
  QPoint origin(std::max(0, (area.width() - selection.width()) / 2), 30);
  selectionToolbarFloating_ = false;
  // NodeSelectionToolbar.tsx shows the card toolbar only for one selected card
  // that is not being dragged, centered above it with an 8 px gap.
  const auto nodes = canvas_->selection().nodes();
  QStringList ids;
  for (const auto id : nodes) { ids.append(model_.resourceId(id)); }
  if (!toolbarClock_.isValid()) {
    toolbarClock_.start();
    toolbarDelay_.setSingleShot(true);
    connect(&toolbarDelay_, &QTimer::timeout, this, &EditorWindow::positionSelectionToolbar);
  }
  const auto now = toolbarClock_.elapsed();
  if (canvas_->scene().nodeDragActive()) {
    toolbarSelectedAt_.clear();
  } else {
    for (auto it = toolbarSelectedAt_.begin(); it != toolbarSelectedAt_.end();) {
      it = ids.contains(it.key()) ? std::next(it) : toolbarSelectedAt_.erase(it);
    }
    for (const auto &id : ids) { toolbarSelectedAt_.insert(id, toolbarSelectedAt_.value(id, now)); }
  }
  if (visible && nodes.size() == 1) {
    const auto id = nodes.first();
    if (!model_.isGroup(id) && !model_.isComment(id) && !model_.isReroute(id) && canvas_->hasNode(id)) {
      const auto card = canvas_->mapFromScene(canvas_->nodeRect(id));
      const auto waited = now - toolbarSelectedAt_.value(ids.first(), now);
      if (canvas_->scene().nodeDragActive() || !QRect(QPoint(), area.size()).intersects(card)) {
        visible = false;
      } else if (waited < toolbarShowDelayMs) {
        toolbarDelay_.start(int(toolbarShowDelayMs - waited));
        visible = false;
      } else if (inlinePresenter_ && inlinePresenter_->popupOpen()) {
        visible = false;
      } else {
        constexpr int cardToolbarGap = 8;
        const int x = card.center().x() - selection.width() / 2;
        const int y = card.top() - cardToolbarGap - selection.height();
        origin = QPoint(std::clamp(x, 0, std::max(0, area.width() - selection.width())), std::clamp(y, 0, std::max(0, area.height() - selection.height())));
        selectionToolbarFloating_ = true;
      }
    }
  }
  const QRect geometry(origin.x(), origin.y(), selection.width(), selection.height());
  const bool changed = selectionOverlay_->geometry() != geometry || selectionOverlay_->isVisible() != visible;
  selectionOverlay_->setGeometry(geometry);
  selectionOverlay_->setVisible(visible);
  // The web keeps the card toolbar while a note is edited (NodeSelectionToolbar.tsx reads no
  // editing state), so the 200 ms delay can show it after the editor was placed. A floating
  // toolbar changes the room the editor may take, so the editor lays out again.
  if (changed && inlineTitle_ && inlineTitle_->active()) { inlineTitle_->reposition(); }
  positionPriceChip();
}
void EditorWindow::layoutOverlays() {
  if (!toolbarOverlay_ || !viewportOverlay_) { return; }
  const auto area = canvas_->hostWidget().rect();
  if (setupGuide_ && setupGuide_->rootObject()) {
    // The web guide sizes to its content inside the canvas. Cap it the same way here.
    setupGuide_->rootObject()->setProperty("maximumWidth", std::max(0, area.width() - 2 * 16));
    const auto size = setupGuide_->sizeHint();
    setupGuide_->setGeometry(std::max(0, (area.width() - size.width()) / 2), setupGuide_->rootObject()->property("topInset").toInt(), size.width(), size.height());
    setupGuide_->setVisible(guideVisible());
  }
  positionSelectionToolbar();
  if (auto root = toolbarOverlay_->rootObject()) { root->setProperty("compact", area.width() < compactToolbarWidth); }
  const auto toolbar = toolbarOverlay_->sizeHint();
  if (agentBannerOverlay_) {
    if (auto *bannerRoot = agentBannerOverlay_->rootObject()) {
      bannerRoot->setProperty("maximumWidth", std::max(0, area.width() - 2 * 16));
    }
    const auto bannerSize = agentBannerOverlay_->sizeHint();
    agentBannerOverlay_->setGeometry(std::max(0, (area.width() - bannerSize.width()) / 2), 12,
                                     std::min(bannerSize.width(), std::max(0, area.width() - 2 * 16)), bannerSize.height());
    agentBannerOverlay_->setVisible(agentEditing_);
  }
  toolbarOverlay_->setGeometry(std::max(0, (area.width() - toolbar.width()) / 2), std::max(0, area.height() - toolbar.height() - 20), toolbar.width(), toolbar.height());
  if (queueOverlay_ && queueOverlay_->rootObject()) {
    auto *queueRoot = queueOverlay_->rootObject();
    // The overlay stays inside the canvas, clear of the rail, the catalog and the
    // output dock, as the web overlay stays inside its canvas host.
    const auto canvas = queueArea();
    const auto size = queueSize(canvas);
    using namespace node_editor::docked_overlay;
    const auto origin = queueDragPoint_ ? *queueDragPoint_ : place(queuePosition_.value_or(defaultPosition), canvas, size);
    queueOverlay_->setGeometry(QRect(origin, size));
    queueOverlay_->setVisible(queueRoot->property("presented").toBool() && size.height() >= 36);
  }
  const auto corner = viewportOverlay_->sizeHint();
  // The web keeps the zoom readout beside the toolbar's end when both fit.
  viewportOverlay_->setGeometry(std::max(0, area.width() - corner.width() - 16), std::max(0, area.height() - corner.height() - 16), corner.width(), corner.height());
  viewportOverlay_->setVisible(area.width() >= toolbar.width() + 2 * corner.width() + 32);
  const bool beside = area.width() >= toolbar.width() + 2 * corner.width() + 32;
  const int statusBottom = beside ? 16 : toolbar.height() + 28;
  viewportOverlay_->setGeometry(std::max(0, area.width()-corner.width()-16),
      std::max(0, area.height()-corner.height()-statusBottom), corner.width(), corner.height());
  const auto mapGeometry = [&](QSize size) {
    return QRect(QPoint(std::max(0, area.width()-size.width()-20),
                        std::max(70, viewportOverlay_->y()-size.height()-16)), size);
  };
  QRect mapRect;
  if (auto *map = canvas_->graphCanvas().overlayLayer().findChild<QQuickItem *>("mini-map")) {
    mapRect = mapGeometry(map->size().toSize());
    map->setPosition(mapRect.topLeft());
    map->setVisible(beside && miniMapVisible_);
    if (map->isVisible()) { map->update(); }
  }
  if (miniMapControls_ && !mapRect.isEmpty()) {
    const auto buttons = miniMapControls_->sizeHint();
    miniMapControls_->setGeometry(mapRect.right() + 1 - buttons.width(), mapRect.top() - buttons.height() - 4,
                                  buttons.width(), buttons.height());
    miniMapControls_->setVisible(beside && miniMapVisible_);
  }
  if (inlineTitle_) { inlineTitle_->reposition(); }
}
namespace {
class DynamicPortPopup final : public QDialog {
public:
    // The QML panel draws its own rounded border. Keep the window frameless
    // and transparent so no square window edge shows around it.
    explicit DynamicPortPopup(QWidget *parent) : QDialog(parent, Qt::Popup | Qt::FramelessWindowHint) {
        setAttribute(Qt::WA_TranslucentBackground);
    }
    QPointer<QQuickItem> form;
    bool renaming = false;
    // Focus taken before the popup is activated does not stick: the field
    // keeps focus without active focus, and every key is dropped. The
    // activation arrives after show(), so focus the field again here.
    bool event(QEvent *event) override {
        const bool handled = QDialog::event(event);
        if (event->type() == QEvent::WindowActivate && form && !focused_) {
            focused_ = true;
            QMetaObject::invokeMethod(form, "activate", Qt::QueuedConnection);
        }
        return handled;
    }
    void reject() override {
        if (renaming && form && !form->property("finished").toBool()) {
            QMetaObject::invokeMethod(form, "submit");
            return;
        }
        QDialog::reject();
    }
private:
    bool focused_ = false;
};
}

void EditorWindow::showDynamicPortDialog(const QString &id, bool output, const QString &name, const QRectF &sceneAnchor) {
    if (readOnly()) { return; }
    if (dynamicPortDialog_) {
        if (auto *quick = dynamicPortDialog_->findChild<QQuickWidget *>()) {
            if (quick->rootObject()) { quick->rootObject()->setProperty("finished", true); }
        }
        dynamicPortDialog_->close();
    }
    if (!selectNode(id)) { return; }
    auto *dialog = new DynamicPortPopup(this);
    dynamicPortDialog_ = dialog;
    dialog->setObjectName("dynamic-port-dialog");
    dialog->setAttribute(Qt::WA_DeleteOnClose);
    auto *controller = new node_editor::DynamicPortsController(&document_, dialog);
    controller->setTypedNodeMetadata(metadataByType_);
    controller->setSelectedNode(id);
    if (controller->readOnly() || (output ? !controller->supportsOutputs() : !controller->supportsInputs())) {
        dialog->deleteLater();
        return;
    }
    auto *quick = new QQuickWidget(engine_, dialog);
    // QQuickWidget destroys its root before its QObject children. Keep the
    // controller alive while the root's bindings and focus handlers tear down.
    controller->setParent(quick);
    quick->setObjectName("dynamic-port-dialog-host");
    quick->setAttribute(Qt::WA_TranslucentBackground);
    quick->setClearColor(Qt::transparent);
    quick->setResizeMode(QQuickWidget::SizeRootObjectToView);
    quick->setInitialProperties({{"controller", QVariant::fromValue(controller)}, {"nodeId", id}, {"output", output}, {"originalName", name}});
    quick->setSource(QUrl("qrc:/qt/qml/NodeTool/NodeEditor/DynamicPortDialog.qml"));
    if (!quick->rootObject()) { dialog->deleteLater(); return; }
    dialog->form = quick->rootObject();
    dialog->renaming = !name.isEmpty();
    auto *layout = new QVBoxLayout(dialog);
    layout->setContentsMargins(0, 0, 0, 0);
    layout->addWidget(quick);
    const QPointer<QQuickWidget> guardedQuick(quick);
    const QPointer<QDialog> guardedDialog(dialog);
    const auto cancel = [guardedDialog, guardedQuick] {
        if (guardedQuick && guardedQuick->rootObject()) { guardedQuick->rootObject()->setProperty("finished", true); }
        if (guardedDialog) { guardedDialog->close(); }
    };
    connect(this, &EditorWindow::documentEpochChanged, quick, cancel);
    connect(this, &EditorWindow::credentialsEpochChanged, quick, cancel);
    connect(&dynamicPorts_, &node_editor::DynamicPortsController::changed, quick, [this, id, cancel] {
        if (dynamicPorts_.selectedNode() != id) { cancel(); }
    });
    connect(controller, &node_editor::DynamicPortsController::changed, quick, [controller = QPointer<node_editor::DynamicPortsController>(controller), cancel] {
        if (controller && controller->readOnly()) { cancel(); }
    });
    connect(quick->rootObject(), SIGNAL(completed()), dialog, SLOT(accept()));
    const auto place = [this, guardedDialog, guardedQuick, sceneAnchor] {
        if (!guardedDialog || !guardedQuick) { return; }
        auto *dialog = guardedDialog.data();
        auto *quick = guardedQuick.data();
        auto area = QRect(mapToGlobal(QPoint()), size());
        if (screen()) { area = area.intersected(screen()->availableGeometry()); }
        if (area.isEmpty() || !quick->rootObject()) { return; }
        dialog->resize(std::min(area.width(), int(std::ceil(quick->rootObject()->implicitWidth()))),
                       std::min(area.height(), int(std::ceil(quick->rootObject()->implicitHeight()))));
        auto anchor = canvas_->viewportWidget().mapToGlobal(canvas_->mapFromScene(sceneAnchor.bottomLeft()));
        anchor.setX(std::clamp(anchor.x(), area.left(), std::max(area.left(), area.right() - dialog->width())));
        anchor.setY(std::clamp(anchor.y(), area.top(), std::max(area.top(), area.bottom() - dialog->height())));
        dialog->move(anchor);
    };
    connect(quick->rootObject(), &QQuickItem::implicitHeightChanged, dialog, [dialog, place] { QTimer::singleShot(0, dialog, place); });
    place();
    dialog->show();
    quick->setFocus(Qt::PopupFocusReason);
    QMetaObject::invokeMethod(quick->rootObject(), "activate");
    connect(dialog, &QDialog::finished, canvas_.get(), [canvas = QPointer<CanvasSurface>(canvas_.get())] {
      if (canvas) { canvas->setFocus(Qt::OtherFocusReason); }
    });
}

// DynamicSlotTypePicker.tsx: a menu of the slot palette below the chip, with
// the current type checked. A choice retypes through setDynamicInputType.
void EditorWindow::showDynamicTypeMenu(const QString &id, const QString &name, const QRectF &sceneAnchor) {
    if (readOnly() || !selectNode(id)) { return; }
    // The controller lives as long as the menu, which keeps this pointer in its request.
    const std::shared_ptr<node_editor::DynamicPortsController> controller(new node_editor::DynamicPortsController(&document_, nullptr));
    controller->setTypedNodeMetadata(metadataByType_);
    controller->setSelectedNode(id);
    QString current;
    bool retypable = false;
    for (const auto &entry : controller->inputs()) {
        const auto row = entry.toMap();
        if (row.value("name").toString() == name) { current = row.value("typeKey").toString(); retypable = row.value("retypable").toBool(); }
    }
    if (controller->readOnly() || !retypable) { return; }
    MenuBuilder menu;
    for (const auto &entry : controller->inputTypes()) {
        const auto key = entry.toMap().value("value").toString();
        menu.item("type:" + key, key, {}, [controller, name, key, current] {
            if (key != current) { controller->setPortType(name, key); }
        }, RowOptions{.checked = key == current});
    }
    EntryMenuRequest request;
    request.kind = "dynamic-slot-type-menu";
    request.global = canvas_->viewportWidget().mapToGlobal(canvas_->mapFromScene(sceneAnchor.bottomLeft()));
    request.entries = menu.entries();
    request.actions = menu.actions();
    request.keepAlive = controller;
    const QPointer<QQuickWidget> host = showEntryMenu(request);
    if (!host) { return; }
    connect(&dynamicPorts_, &node_editor::DynamicPortsController::changed, host, [this, id, host] {
        if (dynamicPorts_.selectedNode() != id) {
            QMetaObject::invokeMethod(host->rootObject(), "dismiss");
        }
    });
}

void EditorWindow::clearDynamicPortDialogs() {
    // Include closed popups awaiting deferred deletion and popups in owned tabs.
    const auto dialogs = findChildren<QDialog *>(QStringLiteral("dynamic-port-dialog"));
    for (auto *dialog : dialogs) {
        if (auto *quick = dialog->findChild<QQuickWidget *>()) {
            if (quick->rootObject()) { quick->rootObject()->setProperty("finished", true); }
        }
        // native-rules #2: naked delete on a Qt child that also has a parent or scene owner
        delete dialog;
    }
    dynamicPortDialog_.clear();
}

bool EditorWindow::selectNode(const QString &resourceId) {
  if (!tabOwner_) { return activeEditor_->selectNode(resourceId); }
    ensureProjected();
  for (auto id : model_.allNodeIds()) {
    if (model_.resourceId(id) != resourceId) { continue; }
    lineage_->setSelectedLinkIds({});
    // The empty selection between these steps would sync the inspector too.
    selectingNode_ = true;
    canvas_->selection().clear();
    selectingNode_ = false;
    canvas_->selection().setNode(id, true);
    // A programmatic selection may be off screen. A click is not, so it never asks.
    revealPending_ = true;
    inspectNode(resourceId);
    return true;
  }
  return false;
}
void EditorWindow::inspectNode(const QString &resourceId) {
  scheduleViewportSettle();
  // A click releases a press that has already selected the node and synced the inspector.
  if (selected_ == resourceId && !inspectorDismissed_ && (browserVisible() || inspectorVisible())) { return; }
  selected_ = resourceId;
  inspectorDismissed_ = false;
  syncInspector();
  schedulePanelChanged();
}
void EditorWindow::setDarkTheme(bool dark) {
  tabsDark_ = dark;
  if (!tabOwner_) { for (auto tab : tabs_) tab->setDarkTheme(dark); return; }
  if (auto theme = engine_->singletonInstance<QObject *>("NodeTool.UiPrimitives", "Theme")) {
    theme->setProperty("preference", dark ? 2 : 3);
  }
}
// macOS always uses gestures. Other platforms default to mouse and offer a setting.
bool EditorWindow::mouseNavigation() {
#ifdef Q_OS_MACOS
  return false;
#else
  return QSettings().value("canvas/navigation", "mouse").toString() == "mouse";
#endif
}
void EditorWindow::zoomUnderCursor(double factor) {
  const auto scale = canvas_->zoom() * factor;
  if (scale < 0.12 || scale > 4) { return; }
  fitActive_ = false;
  cancelViewAnimation();
  canvas_->scaleBy(factor, CanvasSurface::ZoomAnchor::Pointer);
  emit zoomChanged();
}
void EditorWindow::panBy(QPoint delta) {
  fitActive_ = false;
  cancelViewAnimation();
  canvas_->panBy(delta);
}
void EditorWindow::zoomBy(double factor) {
  // ViewportStatusIndicator.tsx steps from the zoom the view has now: zoomTo(getZoom() * 1.2).
  zoomTo(canvas_->zoom() * factor);
}
void EditorWindow::showMoreMenu() {
  showActionMenu("more", QCursor::pos());
}
// The runnable cards a Disable or Run acts on: the selection with groups expanded to their
// descendants, without comments and groups themselves. The bool is true when the card is disabled.
QList<bool> EditorWindow::selectedRunnableStates() const {
  auto pending = selectedIds();
  QHash<QString, node_editor::schema::GraphNode> nodes;
  QHash<QString, QStringList> children;
  for (const auto &box : document_.typedNodes()) {
    const auto &node = box.get();
    nodes.insert(node.id, node);
    children[node.parent_idOr()].append(node.id);
  }
  QSet<QString> visited;
  QList<bool> states;
  for (qsizetype i = 0; i < pending.size(); ++i) {
    const auto id = pending[i];
    if (visited.contains(id)) { continue; }
    visited.insert(id);
    const auto it = nodes.constFind(id);
    if (it == nodes.cend()) { continue; }
    const auto &node = *it;
    if (node.type == QLatin1String("nodetool.workflows.base_node.Group") || node.type == QLatin1String("nodetool.workflows.Group")) {
      pending += children.value(id);
    } else if (node.type != QLatin1String("nodetool.workflows.base_node.Comment") && node.type != QLatin1String("nodetool.workflows.Comment")) {
      const bool bypassed = node.ui_properties.has_value() && node.ui_properties->value.has_value()
                            && node.ui_properties->value->get().bypassedOr(false);
      states.append(bypassed);
    }
  }
  return states;
}
bool EditorWindow::selectionDisabled() const {
  if (!tabOwner_) { return activeEditor_->selectionDisabled(); }
  const auto states = selectedRunnableStates();
  return !states.isEmpty() && std::all_of(states.cbegin(), states.cend(), [](bool disabled) { return disabled; });
}
// NodeStore.toggleBypassSelected enables when at least half of the cards are disabled and disables otherwise.
bool EditorWindow::selectionMostlyDisabled() const {
  if (!tabOwner_) { return activeEditor_->selectionMostlyDisabled(); }
  const auto states = selectedRunnableStates();
  return !states.isEmpty() && std::count(states.cbegin(), states.cend(), true) >= states.size() / 2.0;
}
// useRunFromHere.ts: Run node is its own job, so a running workflow never blocks it.
// A group or comment selection is a Run selected.
bool EditorWindow::singleRunnableCardSelected() const {
  const auto ids = selectedIds();
  if (ids.size() != 1) { return false; }
  const auto type = document_.node(ids.first())["type"].toString();
  return !type.isEmpty() && type != "nodetool.workflows.base_node.Group" && type != "nodetool.workflows.Group"
      && type != "nodetool.workflows.base_node.Comment" && type != "nodetool.workflows.Comment";
}
QString EditorWindow::readOnlyReason() const {
  if (!tabOwner_) { return activeEditor_->readOnlyReason(); }
  if (cloud_ && cloud_->readOnly()) {
    return tr("Read-only: %1").arg(cloud_->readOnlyReason());
  }
  if (projectFolder_.lock()->readOnly()) {
    return projectFolder_.lock()->message();
  }
  if (document_.isReadOnly()) {
    return document_.readOnlyReason();
  }
  if (document_.hasLegacyNodes()) {
    return tr("Read-only: this legacy node format requires conversion in the web editor.");
  }
  return {};
}
bool EditorWindow::apply(const QJsonObject &c) { // json-boundary: document command dispatch
  if (readOnly()) {
    message_ = readOnlyReason();
    schedulePanelChanged();
    return false;
  }
  auto r = document_.applyCommand(c);
  if (!r) {
    message_ = r.error;
    schedulePanelChanged();
  }
  const auto op = c.value("op").toString();
  if (r) {
    const auto resolved = node_editor::validationResolution(c);
    if (resolved.all) {
      model_.clearValidationIssues();
    } else {
      for (const auto &[nodeId, property] : resolved.fields) { model_.clearNodeValidationIssue(nodeId, property); }
    }
    if (op != "addNode" && op != "addEdge" && op != "moveNodes") {
      ensureProjected();
    }
  }
  return r.ok;
}
void EditorWindow::setTypedCatalog(const QVector<node_editor::schema::NodeMetadata> &source) {
  setTypedCatalogWithIndex(source, {});
}
void EditorWindow::setTypedCatalogWithIndex(
    const QVector<node_editor::schema::NodeMetadata> &source,
    const QHash<QString, node_editor::schema::NodeMetadata> &preIndexed) {
  if (codeSnippets_.isEmpty()) { codeSnippets_ = loadCodeSnippets(); }
  // A Comfy workflow's tab adds its target's ComfyUI node classes to the catalog.
  baseCatalog_ = source;
  const bool canReuseIndex = comfyRecords_.isEmpty() && !preIndexed.isEmpty();
  const auto metadata = canReuseIndex
      ? source
      : withCodeSnippets(node_editor::mergeComfyCatalogTyped(source, comfyRecords_), codeSnippets_);
  const auto indexed = canReuseIndex ? preIndexed : indexCatalogMetadata(metadata);
  if (!tabOwner_) {
    metadata_ = metadata;
    metadataByType_ = indexed;
    ++catalogGeneration_;
    cachedCatalogEntries_.clear();
    for (auto tab : tabs_) { tab->setTypedCatalogWithIndex(metadata, indexed); }
    emit catalogChanged();
    return;
  }
  metadata_ = metadata;
  metadataByType_ = indexed;
  // Cache the base catalog on the tab owner so subsequent tabs share it via CoW
  // instead of re-reading and re-parsing nodes.ndjson on every new tab.
  if (comfyRecords_.isEmpty() && !metadata.isEmpty() && tabOwner_->metadata_.isEmpty()) {
    tabOwner_->baseCatalog_ = source;
    tabOwner_->metadata_ = metadata;
    tabOwner_->metadataByType_ = indexed;
    ++tabOwner_->catalogGeneration_;
    tabOwner_->cachedCatalogEntries_.clear();
    for (auto *sibling : tabOwner_->tabs_) {
      if (sibling != this && sibling->metadata_.isEmpty()) {
        sibling->setTypedCatalogWithIndex(metadata, indexed);
      }
    }
  }
  // Panels can bind to the tab or to the window that owns the tabs.
  emit catalogChanged();
  emit tabOwner_->catalogChanged();
  const auto menuMeta = node_editor::comfyMenuMetadataTyped(metadata, comfyWorkflow_);
  compatiblePicker_->setTypedCatalog(menuMeta);
  canvasDrops_->setTypedCatalog(metadataByType_);
  session_.setTypedNodeMetadata(metadataByType_);
  document_.setTypedNodeMetadata(metadataByType_);
  modelPicker_.fillWorkflowDefaultsTyped(&document_, metadataByType_);
  dynamicPorts_.setTypedNodeMetadata(metadataByType_);
  refresh();
  // New descriptors must reach the fields before a commit queued for the old ones runs.
  flushPanelChanged();
  // New descriptors change card sizes, so fit mode fits again.
  scheduleViewportSettle(true);
}
void EditorWindow::setCatalog(const QJsonArray &source) { // json-boundary: legacy JSON overload
  QVector<node_editor::schema::NodeMetadata> typed;
  typed.reserve(source.size());
  for (const auto &entry : source) {
    typed.append(node_editor::schema::NodeMetadata::fromJson(entry.toObject()));
  }
  setTypedCatalog(typed);
}
void EditorWindow::invalidateGesture() {
  if (canvas_) { canvas_->scene().interaction().invalidateViewportGesture(); }
}
void EditorWindow::refresh() {
  const auto &snap = document_.typedSnapshot();
  setup_.offerWorkflowTyped(snap.id, document_.typedGraph().nodes, metadata_);
  refreshPending_ = false;
  if (setupGuide_) setupGuide_->setVisible(guideVisible());
  if (canvasDrops_) canvasDrops_->setWorkflowId(session_.serverBound() ? session_.workflow()["id"].toString() : QString{});
  invalidateGesture();
  auto selected = selectedIds();
  const QSignalBlocker selectionBlocker(&canvas_->scene().sceneObject());
  // Project only the distinct node types present in this graph (and any nested
  // child/subgraph nodes) so refresh() and WorkflowGraphModel do not clone and
  // re-index the entire 3,400+ node catalog on every tab and refresh.
  QSet<QString> neededTypes;
  std::function<void(const node_editor::schema::Graph &)> collectGraphTypes =
      [&](const node_editor::schema::Graph &graph) {
        for (const auto &box : graph.nodes) {
          const auto &node = box.get();
          if (!node.type.isEmpty()) { neededTypes.insert(node.type); }
          if (node_editor::isChildNode(node)) {
            collectGraphTypes(node_editor::childGraph(node));
          }
        }
      };
  collectGraphTypes(document_.typedGraph());
  QStringList sortedTypes(neededTypes.cbegin(), neededTypes.cend());
  sortedTypes.sort();
  QVector<node_editor::schema::NodeMetadata> presentationMetadata;
  presentationMetadata.reserve(sortedTypes.size());
  const auto &statuses = setup_.typedStatuses();
  for (const auto &type : sortedTypes) {
    const auto found = metadataByType_.constFind(type);
    if (found == metadataByType_.cend()) { continue; }
    auto entry = *found;
    QStringList missing;
    // json-boundary: required_runtimes is not yet a typed field on NodeMetadataSchema
    for (const auto &value : entry.extras.value(QStringLiteral("required_runtimes")).toArray()) {
      const auto runtime = value.toString();
      if (statuses.contains(runtime) && !statuses.value(runtime)) { missing.append(runtime); }
    }
    if (!missing.isEmpty() || entry.extras.contains(QStringLiteral("native_dependency_warning"))) {
      entry.extras.insert(QStringLiteral("native_dependency_warning"),
                          missing.isEmpty() ? QString{} : tr("Requires %1").arg(missing.join(", ")));
    }
    presentationMetadata.append(std::move(entry));
  }
  QSet<QString> liveAudioNodes;
  for (const auto &box : document_.typedNodes()) {
    const auto &node = box.get();
    if (node.type == QLatin1String("nodetool.audio.realtime.AudioOutput")) { liveAudioNodes.insert(node.id); }
  }
  runOutput_.setLiveNodes(liveAudioNodes);
  model_.projectTyped(snap, presentationMetadata, readOnly());
  for (auto id : model_.allNodeIds()) {
    if (selected.contains(model_.resourceId(id))) {
      canvas_->selection().setNode(id, true);
    }
  }
  if (!document_.typedNode(selected_)) { selected_.clear(); }
  setWindowTitle((snap.name.isEmpty() ? tr("NodeTool Workflow") : snap.name) + "[*]");
  setWindowModified(!document_.undoStack()->isClean());
  syncRuntimePreviews();
  syncLineage();
  syncInspector();
  schedulePanelChanged();
}
void EditorWindow::scheduleLineage() {
  if (lineagePending_) { return; }
  lineagePending_ = true;
  QTimer::singleShot(0, this, [this] { lineagePending_ = false; syncLineage(); });
}
void EditorWindow::syncLineage() {
  const auto error = lineage_->update(document_.typedGraph(), model_, *canvas_);
  if (!error.isEmpty() && !document_.isReadOnly()) { message_ = error; }
}
QVariantList EditorWindow::catalog() const {
  if (!tabOwner_) { return activeEditor_->catalog(); }
  return node_editor::NodeCatalog::entriesFromMetadata(node_editor::comfyMenuMetadataTyped(metadata_, comfyWorkflow_));
}
bool EditorWindow::miniMapVisible() const {
    if (!tabOwner_) { return activeEditor_->miniMapVisible(); }
    return miniMapVisible_;
}
void EditorWindow::setMiniMapVisible(bool visible) {
    if (!tabOwner_) { activeEditor_->setMiniMapVisible(visible); return; }
    QSettings().setValue("minimap/visible", visible);
    // The choice holds for every workflow tab, as in the web store.
    for (auto tab : tabOwner_->tabs_) {
        tab->miniMapVisible_ = visible;
        tab->layoutOverlays();
        tab->schedulePanelChanged();
    }
}
QVariantMap EditorWindow::systemStats() const {
    if (!tabOwner_) { return activeEditor_->systemStats(); }
    return session_.systemStats();
}
QString EditorWindow::connectionStatus() const {
    if (!tabOwner_) { return activeEditor_->connectionStatus(); }
    return session_.connectionState();
}
QString EditorWindow::connectionDetail() const {
    if (!tabOwner_) { return activeEditor_->connectionDetail(); }
    if (!localDetail_.isEmpty() && session_.serverUrl().isEmpty()) { return localDetail_; }
    return session_.connectionDetail();
}
int EditorWindow::nodeCount() const {
    if (!tabOwner_) { return activeEditor_->nodeCount(); }
    return static_cast<int>(document_.nodeCount());
}
int EditorWindow::edgeCount() const {
    if (!tabOwner_) { return activeEditor_->edgeCount(); }
    return static_cast<int>(document_.typedEdges().size());
}
int EditorWindow::queuedCount() const {
    if (!tabOwner_) { return activeEditor_->queuedCount(); }
    int count = 0;
    for (const auto &value : session_.queue()) {
        if (value.toMap()["status"].toString() == "queued") { ++count; }
    }
    return count;
}
bool EditorWindow::queueAvailable() const {
    if (!tabOwner_) { return activeEditor_->queueAvailable(); }
    for (const auto &value : session_.queue()) {
        if (!value.toMap()["terminal"].toBool()) { return true; }
    }
    return false;
}
QString EditorWindow::pinnedGeneration() const {
  if (!tabOwner_) { return activeEditor_->pinnedGeneration(); }
  return document_.node(selected_)["ui_properties"].toObject()["selected_generation"].toString();
}
QStringList EditorWindow::replayGenerations() const {
  if (!tabOwner_) { return activeEditor_->replayGenerations(); }
  QStringList ids;
  for (const auto &value : document_.node(selected_)["ui_properties"].toObject()["selected_generations"].toArray()) { ids.append(value.toString()); }
  return ids;
}
bool EditorWindow::pinGeneration(const QString &id) {
  if (!tabOwner_) { return activeEditor_->pinGeneration(id); }
  if (selected_.isEmpty() || readOnly()) { return false; }
  if (!id.isEmpty() && !generationHistory()->contains(selected_, id)) { message_ = tr("This generation is missing. Refresh history or choose another generation."); schedulePanelChanged(); return false; }
  auto ui = document_.node(selected_)["ui_properties"].toObject();
  if (id.isEmpty()) { ui.remove("selected_generation"); } else { ui["selected_generation"] = id; }
  return apply({{"op", "setNodeField"}, {"id", selected_}, {"field", "ui_properties"}, {"value", ui}});
}
bool EditorWindow::clearReplayGenerations() {
  if (!tabOwner_) { return activeEditor_->clearReplayGenerations(); }
  if (selected_.isEmpty() || readOnly()) { return false; }
  auto ui = document_.node(selected_)["ui_properties"].toObject(); ui.remove("selected_generations");
  return apply({{"op", "setNodeField"}, {"id", selected_}, {"field", "ui_properties"}, {"value", ui}});
}
bool EditorWindow::toggleReplayGeneration(const QString &id) {
  if (!tabOwner_) { return activeEditor_->toggleReplayGeneration(id); }
  if (selected_.isEmpty() || readOnly()) { return false; }
  auto ids = replayGenerations();
  if (ids.contains(id)) { ids.removeAll(id); }
  else {
    if (!generationHistory()->contains(selected_, id)) { message_ = tr("This generation is missing. Refresh history or choose another generation."); schedulePanelChanged(); return false; }
    ids.append(id);
  }
  auto ui = document_.node(selected_)["ui_properties"].toObject();
  if (ids.isEmpty()) { ui.remove("selected_generations"); } else { ui["selected_generations"] = QJsonArray::fromStringList(ids); } // json-boundary: document setNodeField command payload
  return apply({{"op", "setNodeField"}, {"id", selected_}, {"field", "ui_properties"}, {"value", ui}});
}
QVariantList EditorWindow::properties() const {
  if (!tabOwner_) { return activeEditor_->properties(); }
  const auto node = document_.typedNode(selected_);
  if (!node || node->type.endsWith(QLatin1String(".Group")) || node->type.endsWith(QLatin1String(".Comment"))) return {};
  const auto metaIt = metadataByType_.constFind(node->type);
  auto rows = node_editor::propertyFields(
      *node, metaIt != metadataByType_.cend() ? *metaIt : node_editor::schema::NodeMetadata{}, document_.typedGraph().edges);
  const auto snap = document_.typedSnapshot();
  const auto project = snap.project_id().has_value() ? *snap.project_id() : browser_.projectId();
  QHash<QString, QString> validationByProperty;
  for (const auto &issue : model_.nodeValidationIssues(selected_)) {
    if (!issue.property.isEmpty() && !validationByProperty.contains(issue.property)) {
      validationByProperty.insert(issue.property, issue.message);
    }
  }
  for (auto& value : rows) {
      auto row = value.toMap();
      row.insert("projectId", project.isEmpty() ? QStringLiteral("default") : project);
      const auto name = row.value("name").toString();
      if (validationByProperty.contains(name)) {
        row.insert("validationError", validationByProperty.value(name));
      }
      value = row;
  }
  if (readOnly()) {
    for (auto &v : rows) { auto row = v.toMap(); row["editable"] = false; v = row; }
  }
  return rows;
}
bool EditorWindow::knownNodeType(const QString &type) const {
  return metadataByType_.contains(type);
}
bool EditorWindow::addNodeAt(const QString &type, const QPointF &position, bool clearOverlap) {
  const auto found = metadataByType_.constFind(type);
  if (found == metadataByType_.cend() || !std::isfinite(position.x()) || !std::isfinite(position.y())) { return false; }
  auto metadata = *found;
  NodeCreationOptions options; options.paletteStarters = true;
  auto node = createNativeNodeTyped(metadata, position, document_.typedGraph().nodes, {}, options);
  // A snippet entry lays out as the Code node it creates.
  if (metadata.extras.contains(QStringLiteral("code_snippet"))) {
    metadata = node_editor::schema::NodeMetadata::fromJson(
        metadata.extras.value(QStringLiteral("code_snippet")).toObject().value(QStringLiteral("code_node")).toObject());
  }
  if (clearOverlap) {
    // The card's real size is known before it is added, so one pass replaces
    // the web's estimate and its post-measure correction.
    WorkflowGraphModel preview;
    node_editor::schema::WorkflowResponse previewSnap;
    previewSnap.omittedFields_.set();
    node_editor::schema::Graph previewGraph;
    previewGraph.nodes = previewGraph.nodes.push_back(node_editor::schema::Box<node_editor::schema::GraphNode>{node});
    previewSnap.graph = node_editor::schema::Nullable<node_editor::schema::Box<node_editor::schema::Graph>>{
        node_editor::schema::Box<node_editor::schema::Graph>{std::move(previewGraph)}};
    preview.projectTyped(previewSnap, QVector<node_editor::schema::NodeMetadata>{metadata});
    const auto size = preview.allNodeIds().empty() ? QSizeF(280, 140) : QSizeF(preview.layout(*preview.allNodeIds().begin()).size);
    QVector<QRectF> obstacles;
    for (const auto id : model_.allNodeIds()) {
      const auto *existing = model_.typedNode(id);
      if (existing && !existing->parent_idOr().isEmpty()) { continue; }
      obstacles.append(QRectF(model_.nodeData(id, QtNodes::NodeRole::Position).toPointF(), QSizeF(model_.layout(id).size)));
    }
    auto ui = node.ui_properties.has_value() && node.ui_properties->value.has_value()
                  ? node.ui_properties->value->get()
                  : node_editor::schema::GraphNodeUiProperties{};
    node_editor::schema::GraphNodePosition pos;
    pos.x = position.x();
    pos.y = compatibleNodeY(QRectF(position, size), obstacles);
    ui.position = node_editor::schema::Box<node_editor::schema::GraphNodePosition>{pos};
    node.ui_properties = node_editor::schema::Nullable<node_editor::schema::Box<node_editor::schema::GraphNodeUiProperties>>{
        node_editor::schema::Box<node_editor::schema::GraphNodeUiProperties>{std::move(ui)}};
  }
  const bool added = apply({{"op", "addNode"}, {"node", node.toJson()}});
  if (added) { rememberRecentNode(type); }
  return added;
}
bool EditorWindow::addConnectedNode(const QString &sourceId, const QString &outputName, const QString &type, const QString &targetPort) {
  if (!compatiblePicker_) { return false; }
  for (const auto id : model_.allNodeIds()) {
    if (model_.resourceId(id) != sourceId) { continue; }
    const bool added = compatiblePicker_->addConnected(id, outputName, type, targetPort);
    if (added) { rememberRecentNode(type); }
    return added;
  }
  return false;
}
QStringList EditorWindow::catalogRecent() const {
    return QSettings().value("catalog/recentNodes").toStringList();
}
// Up to 12 node types, most recent first, as the web RecentNodesStore keeps them.
void EditorWindow::rememberRecentNode(const QString &type) {
    auto recent = catalogRecent();
    recent.removeAll(type);
    recent.prepend(type);
    while (recent.size() > 12) { recent.removeLast(); }
    QSettings().setValue("catalog/recentNodes", recent);
    const auto owner = tabOwner_ ? tabOwner_ : this;
    for (auto tab : owner->tabs_) { emit tab->catalogRecentChanged(); }
    emit owner->catalogRecentChanged();
}
// Up to 12 favorites, newest first (web stores/FavoriteNodesStore.ts).
QStringList EditorWindow::catalogFavorites() const {
    return QSettings().value("catalog/favoriteNodes").toStringList();
}
void EditorWindow::toggleCatalogFavorite(const QString &type) {
    auto favorites = catalogFavorites();
    if (favorites.removeAll(type) == 0) {
        favorites.prepend(type);
        while (favorites.size() > 12) { favorites.removeLast(); }
    }
    QSettings().setValue("catalog/favoriteNodes", favorites);
    const auto owner = tabOwner_ ? tabOwner_ : this;
    for (auto tab : owner->tabs_) { emit tab->catalogFavoritesChanged(); }
    emit owner->catalogFavoritesChanged();
}
void EditorWindow::clearCatalogFavorites() {
    QSettings().remove("catalog/favoriteNodes");
    const auto owner = tabOwner_ ? tabOwner_ : this;
    for (auto tab : owner->tabs_) { emit tab->catalogFavoritesChanged(); }
    emit owner->catalogFavoritesChanged();
}
void EditorWindow::clearCatalogRecent() {
    QSettings().remove("catalog/recentNodes");
    const auto owner = tabOwner_ ? tabOwner_ : this;
    for (auto tab : owner->tabs_) { emit tab->catalogRecentChanged(); }
    emit owner->catalogRecentChanged();
}
node_editor::NodeCatalog *EditorWindow::nodeCatalog() {
    if (activeEditor() != this) { return activeEditor()->nodeCatalog(); }
    nodeCatalogExposed_ = true;
    syncNodeCatalogNodes();
    return &nodeCatalog_;
}
void EditorWindow::syncNodeCatalogNodes() {
    if (!nodeCatalogDirty_) { return; }
    nodeCatalogDirty_ = false;
    if (tabOwner_ && comfyRecords_.isEmpty() && !comfyWorkflow_ && !tabOwner_->metadata_.isEmpty()) {
        if (tabOwner_->cachedCatalogGeneration_ != tabOwner_->catalogGeneration_ || tabOwner_->cachedCatalogEntries_.isEmpty()) {
            tabOwner_->cachedCatalogEntries_ = catalog();
            tabOwner_->cachedCatalogGeneration_ = tabOwner_->catalogGeneration_;
        }
        nodeCatalog_.setNodes(tabOwner_->cachedCatalogEntries_);
        return;
    }
    nodeCatalog_.setNodes(catalog());
}
void EditorWindow::syncNodeCatalog() {
    nodeCatalogDirty_ = true;
    if (catalogPanel_ || nodeMenu_ || nodeCatalogExposed_) { syncNodeCatalogNodes(); }
    nodeCatalog_.setRecent(catalogRecent());
    nodeCatalog_.setFavorites(catalogFavorites());
    nodeCatalog_.setReadOnly(readOnly());
}
QQuickWidget *EditorWindow::ensureCatalogPanel() {
    if (!tabOwner_) { return activeEditor_ ? activeEditor_->ensureCatalogPanel() : nullptr; }
    syncNodeCatalogNodes();
    if (catalogPanel_) { return catalogPanel_; }
    if (!dockHost_) { return nullptr; }
    const QVariantMap catalogProperties{{"catalog", QVariant::fromValue(&nodeCatalog_)},
                                        {"packSetup", QVariant::fromValue(packSetup())}};
    catalogPanel_ = panel("Catalog", catalogProperties);
    catalogPanel_->setParent(dockHost_);
    catalogPanel_->setObjectName("catalog-panel");
    catalogPanel_->setFocusPolicy(Qt::StrongFocus);
    catalogPanel_->installEventFilter(this);
    catalogPanel_->hide();
    return catalogPanel_;
}
QQuickWidget *EditorWindow::ensureNodeMenu() {
    if (!tabOwner_) { return activeEditor_ ? activeEditor_->ensureNodeMenu() : nullptr; }
    syncNodeCatalogNodes();
    if (nodeMenu_) { return nodeMenu_; }
    if (!dockHost_) { return nullptr; }
    const QVariantMap catalogProperties{{"catalog", QVariant::fromValue(&nodeCatalog_)},
                                        {"packSetup", QVariant::fromValue(packSetup())}};
    nodeMenu_ = panel("NodeMenu", catalogProperties);
    nodeMenu_->setParent(dockHost_);
    nodeMenu_->setObjectName("node-menu");
    nodeMenu_->setFocusPolicy(Qt::StrongFocus);
    nodeMenu_->setAttribute(Qt::WA_AlwaysStackOnTop);
    nodeMenu_->setClearColor(Qt::transparent);
    nodeMenu_->installEventFilter(this);
    nodeMenu_->hide();
    return nodeMenu_;
}
QDockWidget *EditorWindow::ensureBrowserDock() {
    if (!tabOwner_) { return activeEditor_ ? activeEditor_->ensureBrowserDock() : nullptr; }
    if (browserDock_) { return browserDock_; }
    if (!dockHost_) { return nullptr; }
    const QVariantMap browserProperties{{"panels", QVariant::fromValue(&panelLayout_)},
                                        {"status", QVariant::fromValue(&statusModel_)},
                                        {"browser", QVariant::fromValue(&browser_)},
                                        {"folder", QVariant::fromValue(&projectFolder_)},
                                        {"cloudBrowser", QVariant::fromValue(tabOwner_->cloudBrowser_.get())}};
    auto *widget = new QDockWidget(tr("Workflows"), dockHost_);
    widget->setFeatures(QDockWidget::NoDockWidgetFeatures);
    auto *titleBar = new QWidget(widget); // NOLINT(cppcoreguidelines-owning-memory): parented to dock
    widget->setTitleBarWidget(titleBar);
    widget->setWidget(panel("WorkflowBrowser", browserProperties));
    widget->setObjectName("workflow-browser-dock");
    dockHost_->addDockWidget(Qt::LeftDockWidgetArea, widget);
    widget->hide();
    browserDock_ = widget;
    return browserDock_;
}
QDockWidget *EditorWindow::ensureFilesDock() {
    if (!tabOwner_) { return activeEditor_ ? activeEditor_->ensureFilesDock() : nullptr; }
    if (filesDock_) { return filesDock_; }
    if (!dockHost_) { return nullptr; }
    auto *widget = new QDockWidget(tr("Files"), dockHost_);
    widget->setFeatures(QDockWidget::NoDockWidgetFeatures);
    auto *titleBar = new QWidget(widget); // NOLINT(cppcoreguidelines-owning-memory): parented to dock
    widget->setTitleBarWidget(titleBar);
    widget->setWidget(panel(QStringLiteral("ProjectFilesDock"),
                            {{"files", QVariant::fromValue(&projectFiles_)},
                             {"resolver", QVariant::fromValue<QObject *>(&mediaResolver_)}}));
    widget->setObjectName("files-dock");
    dockHost_->addDockWidget(Qt::LeftDockWidgetArea, widget);
    widget->hide();
    if (auto *files = qobject_cast<QQuickWidget *>(widget->widget()); files && files->rootObject()) {
        connect(files->rootObject(), SIGNAL(closeRequested()), this, SLOT(toggleFiles()));
    }
    filesDock_ = widget;
    return filesDock_;
}
QDockWidget *EditorWindow::ensureLibraryDock() {
    if (!tabOwner_) { return activeEditor_ ? activeEditor_->ensureLibraryDock() : nullptr; }
    if (libraryDock_) { return libraryDock_; }
    if (!dockHost_) { return nullptr; }
    const QVariantMap libraryProperties{{"panels", QVariant::fromValue(&panelLayout_)},
                                        {"status", QVariant::fromValue(&statusModel_)},
                                        {"library", QVariant::fromValue(&library_)},
                                        {"assets", QVariant::fromValue<QObject *>(&assetPicker_)},
                                        {"folder", QVariant::fromValue(&projectFolder_)}};
    auto *widget = new QDockWidget(tr("Library"), dockHost_);
    widget->setFeatures(QDockWidget::NoDockWidgetFeatures);
    auto *titleBar = new QWidget(widget); // NOLINT(cppcoreguidelines-owning-memory): parented to dock
    widget->setTitleBarWidget(titleBar);
    widget->setWidget(panel("LibraryDock", libraryProperties));
    widget->setObjectName("library-dock");
    dockHost_->addDockWidget(Qt::LeftDockWidgetArea, widget);
    widget->hide();
    libraryDock_ = widget;
    return libraryDock_;
}
QDockWidget *EditorWindow::ensureEntitiesDock() {
    if (!tabOwner_) { return activeEditor_ ? activeEditor_->ensureEntitiesDock() : nullptr; }
    if (entitiesDock_) { return entitiesDock_; }
    if (!dockHost_) { return nullptr; }
    const QVariantMap entitiesProperties{{"panels", QVariant::fromValue(&panelLayout_)},
                                         {"library", QVariant::fromValue<EntitySource *>(&entities_)}};
    auto *widget = new QDockWidget(tr("Entities"), dockHost_); // NOLINT(cppcoreguidelines-owning-memory): parented to dockHost_
    widget->setFeatures(QDockWidget::NoDockWidgetFeatures);
    auto *titleBar = new QWidget(widget); // NOLINT(cppcoreguidelines-owning-memory): parented to dock
    widget->setTitleBarWidget(titleBar);
    auto *content = panel(QStringLiteral("EntitiesDock"), entitiesProperties);
    widget->setWidget(content);
    widget->setObjectName(QStringLiteral("entities-dock"));
    dockHost_->addDockWidget(Qt::LeftDockWidgetArea, widget);
    widget->hide();
    if (content && content->rootObject()) {
        connect(content->rootObject(), SIGNAL(entitiesEdited()), this, SLOT(onEntitiesEdited()));
    }
    entitiesDock_ = widget;
    return entitiesDock_;
}
QDockWidget *EditorWindow::ensureExamplesDock() {
    if (!tabOwner_) { return activeEditor_ ? activeEditor_->ensureExamplesDock() : nullptr; }
    if (examplesDock_) { return examplesDock_; }
    if (!dockHost_) { return nullptr; }
    exampleGallery_.setBundled(bundledExamples());
    auto *widget = new QDockWidget(tr("Examples"), dockHost_);
    widget->setFeatures(QDockWidget::NoDockWidgetFeatures);
    auto *titleBar = new QWidget(widget); // NOLINT(cppcoreguidelines-owning-memory): parented to dock
    widget->setTitleBarWidget(titleBar);
    widget->setWidget(panel("ExamplesPanel",
                            {{"gallery", QVariant::fromValue(&exampleGallery_)},
                             {"resolver", QVariant::fromValue<QObject *>(&mediaResolver_)}}));
    widget->setObjectName("examples-dock");
    dockHost_->addDockWidget(Qt::LeftDockWidgetArea, widget);
    widget->hide();
    examplesDock_ = widget;
    return examplesDock_;
}
QDockWidget *EditorWindow::ensureInspectorDock() {
    if (!tabOwner_) { return activeEditor_ ? activeEditor_->ensureInspectorDock() : nullptr; }
    if (inspectorDock_) { return inspectorDock_; }
    if (!dockHost_) { return nullptr; }
    syncNodeInspector();
    auto *widget = new QDockWidget(tr("Inspector"), dockHost_);
    widget->setFeatures(QDockWidget::NoDockWidgetFeatures);
    auto *titleBar = new QWidget(widget); // NOLINT(cppcoreguidelines-owning-memory): parented to dock
    widget->setTitleBarWidget(titleBar);
    widget->setWidget(panel("Inspector", {{"inspector", QVariant::fromValue(&nodeInspector_)}}));
    dockHost_->addDockWidget(Qt::RightDockWidgetArea, widget);
    widget->hide();
    connect(widget, &QDockWidget::visibilityChanged, this, [this] { schedulePanelChanged(); });
    inspectorDock_ = widget;
    return inspectorDock_;
}
QDockWidget *EditorWindow::ensureOutputDock() {
    if (!tabOwner_) { return activeEditor_ ? activeEditor_->ensureOutputDock() : nullptr; }
    if (outputDock_) { return outputDock_; }
    if (!dockHost_) { return nullptr; }
    auto *widget = new QDockWidget(tr("Output"), dockHost_);
    widget->setFeatures(QDockWidget::NoDockWidgetFeatures);
    auto *titleBar = new QWidget(widget); // NOLINT(cppcoreguidelines-owning-memory): parented to dock
    widget->setTitleBarWidget(titleBar);
    widget->setWidget(panel("RunOutput",
                            {{"panels", QVariant::fromValue(&panelLayout_)},
                             {"status", QVariant::fromValue(&statusModel_)},
                             {"runs", QVariant::fromValue(&runState_)},
                             {"resolver", QVariant::fromValue<QObject *>(&mediaResolver_)}}));
    if (auto *output = qobject_cast<QQuickWidget *>(widget->widget()); output && output->rootObject()) {
        connect(output->rootObject(), SIGNAL(closeRequested()), widget, SLOT(hide()));
    }
    widget->setObjectName("run-output-dock");
    widget->setAllowedAreas(Qt::BottomDockWidgetArea);
    dockHost_->addDockWidget(Qt::BottomDockWidgetArea, widget);
    widget->hide();
    connect(widget, &QDockWidget::visibilityChanged, this, [this] { schedulePanelChanged(); });
    outputDock_ = widget;
    return outputDock_;
}
namespace {
// UI-thread-only application-owned coordinator enforcing a single active
// presenting live session across editor tabs/windows (S10, AC4/SC5: owned by
// QCoreApplication with zero function-static mutable state).
class LivePresenterCoordinator final : public QObject {
public:
    explicit LivePresenterCoordinator(QObject *parent) : QObject(parent) {
        setObjectName(QStringLiteral("nodetool-live-presenter-coordinator"));
    }
    QPointer<EditorWindow> activeOwner;
};

LivePresenterCoordinator *livePresenterCoordinator() {
    auto *app = QCoreApplication::instance();
    if (!app) {
        return nullptr;
    }
    for (QObject *child : app->children()) {
        if (auto *coord = dynamic_cast<LivePresenterCoordinator *>(child)) {
            return coord;
        }
    }
    return new LivePresenterCoordinator(app); // NOLINT(cppcoreguidelines-owning-memory): parented to QCoreApplication
}
} // namespace

node_editor::LiveSessionController *EditorWindow::ensureLiveController() {
    if (!tabOwner_) { return activeEditor_ ? activeEditor_->ensureLiveController() : nullptr; }
    if (!liveController_) {
        // Unique ownership via std::unique_ptr (never mix unique_ptr with Qt parent ownership).
        liveController_ = std::make_unique<node_editor::LiveSessionController>(&liveSessionState_, nullptr);
        seedLiveControllerAudioPreferences(*liveController_);
        connect(liveController_.get(), &node_editor::LiveSessionController::liveNodesChanged, this,
                [this](const QSet<QString> &liveIds) {
                    model_.setLiveNodes(liveIds);
                });
        connect(liveController_.get(), &node_editor::LiveSessionController::wireValuesChanged, this,
                [this](const std::vector<node_editor::LiveWireValueSnapshot> &values) {
                    if (values.empty()) {
                        model_.clearLiveWireValues();
                        return;
                    }
                    QHash<QPair<QString, QString>, WorkflowGraphModel::LiveEdgeValue> map;
                    map.reserve(static_cast<qsizetype>(values.size()));
                    for (const auto &v : values) {
                        WorkflowGraphModel::LiveEdgeValue entry;
                        entry.kind = v.kind == node_editor::LiveWireValueKind::Audio
                                         ? WorkflowGraphModel::LiveEdgeValue::Kind::Audio
                                         : WorkflowGraphModel::LiveEdgeValue::Kind::Control;
                        entry.value = v.value;
                        entry.peak = v.peak;
                        entry.rms = v.rms;
                        map.insert({QString::fromStdString(v.sourceNodeId), QString::fromStdString(v.sourceHandle)},
                                   entry);
                    }
                    model_.setLiveWireValues(map);
                });
        connect(liveController_.get(), &node_editor::LiveSessionController::activeChanged, this,
                [this](bool active) {
                    if (!active && !liveOpenPending_) {
                        model_.clearLiveWireValues();
                    }
                    if (liveDock_) {
                        if (active) {
                            liveDock_->show();
                        } else if (!liveOpenPending_) {
                            liveDock_->hide();
                        }
                    }
                    if (!active && !liveOpenPending_) {
                        if (auto *coord = livePresenterCoordinator(); coord && coord->activeOwner == this) {
                            coord->activeOwner.clear();
                        }
                    }
                    syncRuns();
                    schedulePanelChanged();
                });
        connect(liveController_.get(), &node_editor::LiveSessionController::errorOccurred, this,
                [this](const QString &msg) {
                    if (!msg.isEmpty()) {
                        message_ = msg;
                        notify(QStringLiteral("error"), msg);
                        schedulePanelChanged();
                    }
                });
        // A8: Clicking live-close always closes and hides the dock, even if open() failed.
        connect(&liveSessionState_, &node_editor::LiveSessionState::stopRequested, this,
                &EditorWindow::closeLiveSession);
        connect(&liveSessionState_, &node_editor::LiveSessionState::audioSettingsRequested, this,
                &EditorWindow::showAudioSettingsDialog);
        auto syncLiveClock = [this] {
            model_.setLivePlaybackClock(liveSessionState_.active() && liveSessionState_.playing(),
                                        liveSessionState_.streamSeconds());
        };
        connect(&liveSessionState_, &node_editor::LiveSessionState::statsChanged, this, syncLiveClock);
        connect(&liveSessionState_, &node_editor::LiveSessionState::stateChanged, this, syncLiveClock);
    }
    return liveController_.get();
}
QDockWidget *EditorWindow::ensureLiveDock() {
    if (!tabOwner_) { return activeEditor_ ? activeEditor_->ensureLiveDock() : nullptr; }
    if (liveDock_) { return liveDock_; }
    if (!dockHost_) { return nullptr; }
    auto *dock = new QDockWidget(tr("Live"), dockHost_); // NOLINT(cppcoreguidelines-owning-memory): parented to dockHost_
    dock->setObjectName(QStringLiteral("live-picture-dock"));
    dock->setFeatures(QDockWidget::NoDockWidgetFeatures);
    auto *titleBar = new QWidget(dock); // NOLINT(cppcoreguidelines-owning-memory): parented to dock
    dock->setTitleBarWidget(titleBar);
    auto *panelWidget = new node_editor::LivePicturePanel(engine_, &liveSessionState_, dock); // NOLINT(cppcoreguidelines-owning-memory): parented to dock
    dock->setWidget(panelWidget);
    dock->setAllowedAreas(Qt::BottomDockWidgetArea);
    dockHost_->addDockWidget(Qt::BottomDockWidgetArea, dock);
    dockHost_->resizeDocks({dock}, {std::max(260, height() / 3)}, Qt::Vertical);
    dock->hide();
    connect(dock, &QDockWidget::visibilityChanged, this, [this] { schedulePanelChanged(); });
    connect(panelWidget, &node_editor::LivePicturePanel::panelClosed, this, &EditorWindow::closeLiveSession);
    liveDock_ = dock;
    livePanel_ = panelWidget;
    return liveDock_;
}
node_editor::LiveSessionController *EditorWindow::liveSessionController() {
    if (!tabOwner_) { return activeEditor_ ? activeEditor_->liveSessionController() : nullptr; }
    return ensureLiveController();
}
node_editor::LivePicturePanel *EditorWindow::livePicturePanel() {
    if (!tabOwner_) { return activeEditor_ ? activeEditor_->livePicturePanel() : nullptr; }
    return livePanel_.data();
}
bool EditorWindow::liveSessionActive() const {
    if (!tabOwner_) { return activeEditor_ && activeEditor_->liveSessionActive(); }
    return liveController_ && liveController_->isActive();
}
bool EditorWindow::liveOpenPending() const {
    if (!tabOwner_) { return activeEditor_ && activeEditor_->liveOpenPending(); }
    return liveOpenPending_;
}
bool EditorWindow::openLiveSession(QString *error) {
    if (!tabOwner_) { return activeEditor_ && activeEditor_->openLiveSession(error); }
    const auto snapshot = document_.typedSnapshot();
    const node_editor::schema::Graph emptyGraph;
    const auto &graph = (snapshot.graph.has_value() && snapshot.graph->value.has_value())
                            ? snapshot.graph->value->get()
                            : emptyGraph;
    if (!node_editor::LiveSessionController::hasLiveOutput(graph)) {
        // AC5: Close any still-running prior session before reporting inactive/error.
        closeLiveSession();
        const QString msg = tr("Graph has no active live output node.");
        if (error) { *error = msg; }
        liveSessionState_.setSessionState(false, false, tr("Error"), msg);
        return false;
    }

    // S3 / A9 / AC2 / SC2_5: Perform fast in-memory admission checks on the GUI
    // thread (zero filesystem scans on GUI thread); local asset verification runs
    // off the GUI thread in scheduleLiveAssetPreflight() when non-daemon assets exist.
    QString admitErr;
    if (!session_.allowsProjectLocally(snapshot, &admitErr)) {
        closeLiveSession();
        const QString msg = admitErr.isEmpty() ? tr("Live sessions require Personal or a local project folder.") : admitErr;
        if (error) { *error = msg; }
        liveSessionState_.setSessionState(false, false, tr("Error"), msg);
        return false;
    }
    if (!liveCustomFactory_ && (!session_.localRunnerReady() || !session_.localGraphRunner())) {
        closeLiveSession();
        const QString msg = tr("Local live runner is unavailable.");
        if (error) { *error = msg; }
        liveSessionState_.setSessionState(false, false, tr("Error"), msg);
        return false;
    }

    auto *controller = ensureLiveController();
    auto *dock = ensureLiveDock();
    if (!controller || !dock || !livePanel_) {
        const QString msg = tr("Live picture panel could not be initialized.");
        if (error) { *error = msg; }
        return false;
    }

    // A7: Close any prior session on this tab BEFORE showing the dock so its
    // activeChanged(false) does not hide the replacement session's dock.
    // SC3_6: Do NOT close another tab's live session until preflight & admission pass
    // inside finishOpenLiveSession().
    if (controller->isActive()) {
        controller->close();
    }

    if (outputDock_) { outputDock_->hide(); }
    const std::uint64_t requestId = ++liveOpenRequestId_;
    liveOpenPending_ = true;
    if (liveOpenBridge_) {
        liveOpenBridge_->cancelled.store(true, std::memory_order_release);
        liveOpenBridge_->owner = nullptr;
    }
    liveOpenBridge_ = std::make_shared<LiveOpenBridge>();
    liveOpenBridge_->owner = this;
    dock->show();
    syncRuns();
    schedulePanelChanged();

    const QSet<QString> assetIds = session_.allowsAnyProjectLocally()
                                       ? QSet<QString>{}
                                       : node_editor::RunController::collectGraphLiveAssetIds(graph);
    if (assetIds.isEmpty()) {
        // A2 / S2: Never pump QCoreApplication::processEvents() synchronously inside
        // openLiveSession(). Continue on the next event-loop turn guarded by QPointer
        // and request generation so queued tab closes or Stop cancel safely.
        const QPointer<EditorWindow> self(this);
        QTimer::singleShot(0, this, [self, requestId]() {
            if (self) {
                self->finishOpenLiveSession(requestId, /*preflightAssetsOk=*/true, {}, 0);
            }
        });
    } else {
        scheduleLiveAssetPreflight(requestId, assetIds, 0);
    }
    return true;
}
void EditorWindow::scheduleLiveAssetPreflight(std::uint64_t requestId, const QSet<QString> &assetIds, int retryCount) {
    emit liveAssetPreflightScheduled(retryCount);
    // SC2_5 / SC3_7 (PERFORMANCE.md rule 1): Verify local asset files on a background
    // thread in a single cancellable directory pass; never capture QPointer or raw `this`.
    const std::weak_ptr<LiveOpenBridge> weakBridge = liveOpenBridge_;
    const std::shared_ptr<std::atomic<bool>> cancelFlag(liveOpenBridge_, &liveOpenBridge_->cancelled);
    const QString assetDir = node_editor::RunController::localAssetDirectory();
    QThreadPool::globalInstance()->start([weakBridge, cancelFlag, requestId, assetIds, assetDir, retryCount]() {
        const bool ok = node_editor::RunController::verifyLiveAssetsExistInDir(assetIds, assetDir, cancelFlag);
        if (cancelFlag->load(std::memory_order_acquire)) {
            return;
        }
        auto *app = QCoreApplication::instance();
        if (!app) {
            return;
        }
        QMetaObject::invokeMethod(
            app,
            [weakBridge, requestId, ok, assetIds, retryCount]() noexcept {
                try {
                    if (const auto locked = weakBridge.lock(); locked && locked->owner) {
                        locked->owner->finishOpenLiveSession(requestId, ok, assetIds, retryCount);
                    }
                } catch (...) {
                    qWarning("EditorWindow live asset preflight callback caught exception");
                }
            },
            Qt::QueuedConnection);
    });
}
void EditorWindow::finishOpenLiveSession(std::uint64_t requestId, bool preflightAssetsOk,
                                         const QSet<QString> &checkedAssetIds, int retryCount) {
    if (requestId != liveOpenRequestId_ || !liveOpenPending_) {
        return;
    }
    if (!liveController_ || !livePanel_) {
        liveOpenPending_ = false;
        if (liveDock_) { liveDock_->hide(); }
        if (auto *coord = livePresenterCoordinator(); coord && coord->activeOwner == this) {
            coord->activeOwner.clear();
        }
        syncRuns();
        schedulePanelChanged();
        return;
    }

    // SC3: Capture and re-admit the current workflow snapshot right before open()
    // so edits arriving between openLiveSession() and this continuation are enforced,
    // and pass that exact admitted snapshot to liveController_->open().
    const auto snapshot = document_.typedSnapshot();
    const node_editor::schema::Graph emptyGraph;
    const auto &graph = (snapshot.graph.has_value() && snapshot.graph->value.has_value())
                            ? snapshot.graph->value->get()
                            : emptyGraph;
    QString admitErr;
    const bool hasLive = node_editor::LiveSessionController::hasLiveOutput(graph);
    const bool projectOk = hasLive && session_.allowsProjectLocally(snapshot, &admitErr);
    const bool runnerOk = projectOk && (liveCustomFactory_ || (session_.localRunnerReady() && session_.localGraphRunner()));
    if (!runnerOk) {
        liveOpenPending_ = false;
        const QString msg = !hasLive ? tr("Graph has no active live output node.")
                                     : (!projectOk ? (admitErr.isEmpty() ? tr("Live sessions require Personal or a local project folder.") : admitErr)
                                                   : tr("Local live runner is unavailable."));
        if (liveDock_) { liveDock_->hide(); }
        if (auto *coord = livePresenterCoordinator(); coord && coord->activeOwner == this) {
            coord->activeOwner.clear();
        }
        liveSessionState_.setSessionState(false, false, tr("Error"), msg);
        message_ = msg;
        notify(QStringLiteral("error"), msg);
        syncRuns();
        schedulePanelChanged();
        return;
    }

    // SC3 + SC2_5 + AC3_6 / SC3_5: Require currentAssetIds == checkedAssetIds before
    // opening any local-asset graph; if local asset references changed while async
    // preflight ran, re-run preflight (up to 2 retries) and fail explicitly on exhaustion.
    const QSet<QString> currentAssetIds = session_.allowsAnyProjectLocally()
                                              ? QSet<QString>{}
                                              : node_editor::RunController::collectGraphLiveAssetIds(graph);
    if (!currentAssetIds.isEmpty() && currentAssetIds != checkedAssetIds) {
        if (retryCount < 2) {
            scheduleLiveAssetPreflight(requestId, currentAssetIds, retryCount + 1);
            return;
        }
        liveOpenPending_ = false;
        const QString msg = tr("Live workflow assets changed during verification; please run again.");
        if (liveDock_) { liveDock_->hide(); }
        if (auto *coord = livePresenterCoordinator(); coord && coord->activeOwner == this) {
            coord->activeOwner.clear();
        }
        liveSessionState_.setSessionState(false, false, tr("Error"), msg);
        message_ = msg;
        notify(QStringLiteral("error"), msg);
        syncRuns();
        schedulePanelChanged();
        return;
    }
    liveOpenPending_ = false;
    if (!currentAssetIds.isEmpty() && !preflightAssetsOk) {
        const QString msg = tr("This live workflow uses assets that are not available locally.");
        if (liveDock_) { liveDock_->hide(); }
        if (auto *coord = livePresenterCoordinator(); coord && coord->activeOwner == this) {
            coord->activeOwner.clear();
        }
        liveSessionState_.setSessionState(false, false, tr("Error"), msg);
        message_ = msg;
        notify(QStringLiteral("error"), msg);
        syncRuns();
        schedulePanelChanged();
        return;
    }

    // SC3_6: Close another tab's live presenter only AFTER this tab passes full admission.
    if (auto *coord = livePresenterCoordinator(); coord && coord->activeOwner && coord->activeOwner != this) {
        coord->activeOwner->closeLiveSession();
    }

    QString err;
    const bool ok = liveController_->open(graph, snapshot.id, livePanel_.data(), session_.localGraphRunner(), &err);
    if (!ok) {
        // A8 / AC2_2: Hide the dock and clear coordinator ownership when open fails.
        if (liveDock_) { liveDock_->hide(); }
        if (auto *coord = livePresenterCoordinator(); coord && coord->activeOwner == this) {
            coord->activeOwner.clear();
        }
        if (!err.isEmpty()) {
            message_ = err;
            notify(QStringLiteral("error"), err);
        }
        syncRuns();
        schedulePanelChanged();
        return;
    }
    if (auto *coord = livePresenterCoordinator()) {
        coord->activeOwner = this;
    }
    if (liveDock_) { liveDock_->show(); }
    message_ = tr("Live session running");
    syncRuns();
    schedulePanelChanged();
}
void EditorWindow::closeLiveSession() {
    if (!tabOwner_) {
        for (auto *tab : tabs_) {
            if (tab) { tab->closeLiveSession(); }
        }
        return;
    }
    const bool hadLiveOrPending = liveOpenPending_ || (liveController_ && liveController_->isActive())
                                  || (liveDock_ && liveDock_->isVisible());
    // Cancel any queued openLiveSession or async asset preflight immediately (A2 / S2 / SC2_5 / SC3_7).
    ++liveOpenRequestId_;
    liveOpenPending_ = false;
    if (liveOpenBridge_) {
        liveOpenBridge_->cancelled.store(true, std::memory_order_release);
        liveOpenBridge_->owner = nullptr;
    }
    if (auto *coord = livePresenterCoordinator(); coord && coord->activeOwner == this) {
        coord->activeOwner.clear();
    }
    if (livePanel_) {
        livePanel_->detachSurfaceNow();
    }
    if (liveController_) {
        liveController_->close();
    }
    model_.setLiveNodes({});
    if (liveDock_) {
        liveDock_->hide();
    }
    if (hadLiveOrPending) {
        syncRuns();
        schedulePanelChanged();
    }
}
void EditorWindow::setLiveSessionFactory(node_editor::LiveSessionFactory factory) {
    if (!tabOwner_) {
        if (activeEditor_) { activeEditor_->setLiveSessionFactory(std::move(factory)); }
        return;
    }
    liveCustomFactory_ = static_cast<bool>(factory);
    ensureLiveController()->setSessionFactory(std::move(factory));
}
void EditorWindow::setLiveSessionPreferences(const node_editor::LiveSessionPreferences &preferences) {
    if (!tabOwner_) {
        if (activeEditor_) { activeEditor_->setLiveSessionPreferences(preferences); }
        return;
    }
    ensureLiveController()->setPreferences(preferences);
}
void EditorWindow::syncChrome() {
  // The web document bar of a subgraph tab names the workflow (WorkflowDocumentBar.tsx).
  const auto *host = (tabOwner_ || !activeEditor_ ? this : activeEditor_)->workflowHost();
  workflowHeader_.setWorkflowName(host->workflowName());
  workflowHeader_.setRenamable(host->workflowRenamable());
  workflowHeader_.setSaveStatus(documentSaveStatus());
  workflowHeader_.setHistory(canUndo(), canRedo());
  browser_.setCurrentId(document_.snapshot()["id"].toString());
  // The outer window shows the active tab's commands.
  const auto *source = tabOwner_ || !activeEditor_ ? this : activeEditor_;
  QStringList enabled;
  for (const auto *name : {"Share", "Workflow metadata", "Server sync", "Canvas uploads", "Command menu",
                           "Instant Update: On", "Canvas navigation: Mouse"}) {
    if (source->menuActionEnabled(QString::fromLatin1(name))) { enabled << QString::fromLatin1(name); }
  }
  workflowHeader_.setActions(enabled, source->instantUpdate_, mouseNavigation());
  panelLayout_.setPanels({.browser = browserVisible(),
                          .files = filesVisible(),
                          .library = libraryVisible(),
                          .entities = entitiesVisible(),
                          .examples = examplesVisible(),
                          .catalog = catalogVisible(),
                          .inspector = inspectorVisible(),
                          .miniMap = miniMapVisible(),
                          .output = outputVisible(),
                          .queue = queueVisible(),
                          .generations = generationsVisible(),
                          .workers = workersVisible(),
                          .trace = traceVisible(),
                          .versions = versionsVisible()});
  statusModel_.setStatus({.connectionStatus = connectionStatus(),
                          .connectionDetail = connectionDetail(),
                          .connected = connectionState() == tr("Connected"),
                          .message = message(),
                          // The web status bar counts the workflow, also from a subgraph tab (PanelBottom.tsx).
                          .nodeCount = host->nodeCount(),
                          .edgeCount = host->edgeCount(),
                          .queuedCount = queuedCount(),
                          .generatingCount = generationActivity()->counts().value("generating").toInt(),
                          .systemStats = systemStats()});
  firstWorkflowGuide_.setState(guideVisible(), guideStarted(), guideReadiness());
  editorCommands_.setReadOnly(readOnly());
  selection_.setSelection(selectedCount(), selectionInfo(), selectionDisabled(), selectionMostlyDisabled());
}
void EditorWindow::syncViewport() {
  viewport_.setZoom(zoomPercent(), zoomIsPreset());
  viewport_.setMiniMapColorMode(miniMapColorMode());
}
void EditorWindow::syncRuns() {
  // A subgraph surface shows the run state of the workflow it belongs to.
  const auto *host = workflowHost();
  editorCommands_.setRunning(host->shownRunActive() || host->liveSessionActive());
  runState_.jobs()->setQueue(host->shownQueue());
  runState_.setConnected(host->session_.connected() ||
                         (host->session_.serverUrl().isEmpty() && host->session_.localRunnerReady()) ||
                         host->liveCustomFactory_);
  runState_.jobs()->setJobsError(host->session_.jobsError());
  runState_.setWorkflowId(host->session_.workflow()["id"].toString());
}
EditorWindow *EditorWindow::workflowHost() {
  auto *host = this;
  while (host->inlineChild_ && host->childParent_) { host = host->childParent_; }
  return host;
}
const EditorWindow *EditorWindow::workflowHost() const {
  return const_cast<EditorWindow *>(this)->workflowHost();
}
void EditorWindow::followHostRuns() {
  auto *host = workflowHost();
  if (host == this) { return; }
  connect(host, &EditorWindow::shownQueueChanged, this, &EditorWindow::syncRuns);
  connect(&host->session_, &node_editor::WorkflowSession::stateChanged, this, &EditorWindow::syncRuns);
  // The run output panel follows whichever surface ran last: the workflow for Run,
  // this subgraph for Run selected.
  const auto show = [this](node_editor::RunOutputModel *output) {
    if (shownRunOutput_ != output) {
      shownRunOutput_ = output;
      runState_.setOutputModels(output->collections(), output->richEntries());
    }
    runState_.setOutput(output->runs(), output->selectedRunId());
  };
  connect(&host->runOutput_, &node_editor::RunOutputModel::changed, this, [show, host] { show(&host->runOutput_); });
  connect(&runOutput_, &node_editor::RunOutputModel::changed, this, [show, this] { show(&runOutput_); });
  QPointer<EditorWindow> self(this);
  connect(host, &QObject::destroyed, this, [self] {
    if (self && self->shownRunOutput_ != &self->runOutput_) {
      self->shownRunOutput_ = &self->runOutput_;
      self->runState_.setOutputModels(self->runOutput_.collections(), self->runOutput_.richEntries());
      self->runState_.setOutput(self->runOutput_.runs(), self->runOutput_.selectedRunId());
    }
  });
  if (!host->runOutput_.runs().isEmpty()) { show(&host->runOutput_); }
  syncRuns();
}
void EditorWindow::syncNodeInspector() {
    const auto node = selection();
    const auto reason = readOnlyReason();
    nodeInspector_.setSelection(node);
    nodeInspector_.setSelectionInfo(selectionInfo());
    nodeInspector_.setProperties(properties());
    nodeInspector_.setReadOnlyReason(reason);
    nodeInspector_.setMessage(message());
    nodeInspector_.setRunProgress(runProgress());
    auto *fields = nodeInspector_.fields();
    fields->setSelection(node);
    fields->setReadOnly(!reason.isEmpty());
    auto *history = nodeInspector_.history();
    history->setGenerationHistory(generationHistory());
    history->setSelection(node);
    history->setReadOnly(!reason.isEmpty());
    history->setPinnedGeneration(pinnedGeneration());
    history->setReplayGenerations(replayGenerations());
}
void EditorWindow::addNode(const QString &type) {
  if (!tabOwner_) { activeEditor_->addNode(type); return; }
  // An armed pointer point places one node there, as the web menu's clickPosition
  // does (hooks/useCreateNode.ts). Otherwise the node lands in the visible center.
  const auto point = catalogPoint_;
  const bool fromMenu = nodeMenuVisible();
  if ((point || fromMenu) && knownNodeType(type)) { cancelCatalogPlacement(); }
  if (knownNodeType(type)) { addNodeAt(type, point ? *point : canvas_->mapToScene(unobstructedViewport().center().toPoint()), true); }
  else { model_.addNode(type); }
  // The web menu closes after an add, which returns the keyboard to the canvas.
  if (point || fromMenu) { focusCanvas(); }
}
bool EditorWindow::nodeMenuVisible() const {
    if (!tabOwner_) { return activeEditor_ && activeEditor_->nodeMenuVisible(); }
    return nodeMenu_ && !nodeMenu_->isHidden();
}
void EditorWindow::openNodeMenu() {
    if (!tabOwner_) {
        if (activeEditor_) { activeEditor_->openNodeMenu(); }
        return;
    }
    auto *menu = ensureNodeMenu();
    if (!menu || !menu->rootObject() || !dockHost_ || !dockHost_->centralWidget()) { return; }
    const auto area = dockHost_->centralWidget()->geometry();
    // NodeMenu.tsx: 980 px wide and at most 90% of the window high.
    constexpr int margin = 10;
    nodeMenu_->resize(std::min(980, area.width() - 2 * margin), std::min(620, int(area.height() * 0.9)));
    QMetaObject::invokeMethod(nodeMenu_->rootObject(), "reset");
    // The menu opens at the pointer point (NodeMenuStore.openNodeMenu x, y), or centered.
    QPoint topLeft = area.center() - QPoint(nodeMenu_->width() / 2, nodeMenu_->height() / 2);
    if (catalogPoint_) {
        topLeft = canvas_->viewportWidget().mapTo(dockHost_, canvas_->mapFromScene(*catalogPoint_));
    }
    placeNodeMenu(topLeft);
    nodeMenu_->show();
    nodeMenu_->raise();
    nodeMenu_->setFocus(Qt::OtherFocusReason);
    QMetaObject::invokeMethod(nodeMenu_->rootObject(), "focusSearch");
}
void EditorWindow::closeNodeMenu() {
    if (!tabOwner_) {
        if (activeEditor_) { activeEditor_->closeNodeMenu(); }
        return;
    }
    const bool open = nodeMenuVisible();
    if (nodeMenu_) { nodeMenu_->hide(); }
    cancelCatalogPlacement();
    if (open) { focusCanvas(); }
}
void EditorWindow::moveNodeMenu(qreal dx, qreal dy) {
    if (!tabOwner_) {
        if (activeEditor_) { activeEditor_->moveNodeMenu(dx, dy); }
        return;
    }
    if (!nodeMenuVisible()) { return; }
    placeNodeMenu(nodeMenu_->pos() + QPoint(qRound(dx), qRound(dy)));
}
void EditorWindow::placeNodeMenu(QPoint topLeft) {
    if (!nodeMenu_ || !dockHost_ || !dockHost_->centralWidget()) { return; }
    const auto area = dockHost_->centralWidget()->geometry().adjusted(10, 10, -10, -10);
    topLeft.setX(std::clamp(topLeft.x(), area.left(), std::max(area.left(), area.right() - nodeMenu_->width())));
    topLeft.setY(std::clamp(topLeft.y(), area.top(), std::max(area.top(), area.bottom() - nodeMenu_->height())));
    nodeMenu_->move(topLeft);
}
void EditorWindow::focusCanvas() {
    if (!tabOwner_) {
        if (activeEditor_) { activeEditor_->focusCanvas(); }
        return;
    }
    canvas_->setFocus(Qt::ShortcutFocusReason);
}
void EditorWindow::armCatalogPlacement(const QPointF &scenePosition) {
    if (!std::isfinite(scenePosition.x()) || !std::isfinite(scenePosition.y())) { return; }
    catalogPoint_ = scenePosition;
    emit catalogPlacementChanged();
}
void EditorWindow::cancelCatalogPlacement() {
    if (!tabOwner_) {
        if (activeEditor_) { activeEditor_->cancelCatalogPlacement(); }
        return;
    }
    // A pane press, a document change or an add without a menu closes the menu too.
    if (nodeMenu_ && !nodeMenu_->isHidden()) { nodeMenu_->hide(); }
    if (!catalogPoint_) { return; }
    catalogPoint_.reset();
    emit catalogPlacementChanged();
}
void EditorWindow::dragNode(const QString &type) {
  if (!tabOwner_) { activeEditor_->dragNode(type); return; }
  if (readOnly() || !knownNodeType(type)) { return; }
  // QDrag::exec runs a nested event loop. Started inside the catalog
  // DragHandler's signal, that loop deletes the delegate whose handler is
  // still on the stack, and QML aborts. Start the drag after the handler returns.
  QTimer::singleShot(0, this, [this, type] {
    auto mime = std::make_unique<QMimeData>();
    mime->setData("application/x-nodetool-node-type", type.toUtf8());
    QDrag drag(this);
    drag.setMimeData(mime.release());  // QDrag owns the mime data from here.
    drag.exec(Qt::CopyAction, Qt::CopyAction);
  });
}
void EditorWindow::autoLayout(bool selectedOnly) {
  if (readOnly()) { message_ = readOnlyReason(); schedulePanelChanged(); return; }
  node_editor::layout::LayoutOptions options;
  if (selectedOnly) {
    const auto ids = selectedIds();
    if (ids.isEmpty()) { message_ = tr("Select nodes to arrange."); schedulePanelChanged(); return; }
    options.selection = ids;
  }
  QHash<QString, QSizeF> sizes;
  for (const auto id : model_.allNodeIds()) {
    if (canvas_->hasNode(id)) { sizes.insert(model_.resourceId(id), canvas_->nodeBounds(id).size().expandedTo(QSizeF(model_.layout(id).size))); }
    QStringList outputs;
    for (const auto &port : model_.typedPorts(id, QtNodes::PortType::Out)) { outputs.append(port.name); }
    options.outputOrder.insert(model_.resourceId(id), outputs);
  }
  const auto result = node_editor::layout::autoLayout(document_.typedGraph(), sizes, options);
  if (!result.ok) { message_ = result.error; schedulePanelChanged(); return; }
  // The web resizes a group to fit the children it laid out, in the same undo step.
  bool applied = false;
  if (result.groupSizes.isEmpty()) {
    if (!result.positions.isEmpty()) {
      const auto r = document_.moveNodesTyped(result.positions, false);
      if (!r) { message_ = r.error; schedulePanelChanged(); }
      applied = r.ok;
    } else {
      applied = true;
    }
  } else {
    QJsonObject positions; // json-boundary: document layout command batch
    for (auto it = result.positions.cbegin(); it != result.positions.cend(); ++it) {
      positions.insert(it.key(), QJsonObject{{"x", it.value().x()}, {"y", it.value().y()}}); // json-boundary: document layout command batch
    }
    QJsonArray commands{QJsonObject{{"op", "moveNodes"}, {"positions", positions}}}; // json-boundary: document layout command batch
    for (auto it = result.groupSizes.cbegin(); it != result.groupSizes.cend(); ++it) {
      const auto *typed = document_.typedNode(it.key());
      auto ui = (typed && typed->ui_properties.has_value() && typed->ui_properties->value.has_value())
          ? typed->ui_properties->value->get().toJson()
          : QJsonObject{}; // json-boundary: document setNodeField command payload
      ui["width"] = it.value().width();
      ui["height"] = it.value().height();
      commands.append(QJsonObject{{"op", "setNodeField"}, {"id", it.key()}, {"field", "ui_properties"}, {"value", ui}}); // json-boundary: document command batch
    }
    applied = apply({{"op", "batch"}, {"commands", commands}});
  }
  if (applied) {
    message_ = selectedOnly ? tr("Selection arranged") : tr("Workflow arranged");
    QTimer::singleShot(0, this, &EditorWindow::fit);
    schedulePanelChanged();
  }
}
void EditorWindow::setProperty(const QString &name, const QVariant &value) {
  if (!tabOwner_) { activeEditor_->setProperty(name, value); return; }
  commitProperty(selected_, name, value);
}
bool EditorWindow::commitProperty(const QString &nodeId, const QString &name, const QVariant &value) {
  if (!tabOwner_) { return activeEditor_->commitProperty(nodeId, name, value); }
  if (nodeId.isEmpty() || nodeId != selected_) { return false; }
  return commitFinishedEdit(nodeId, name, value);
}
bool EditorWindow::commitFinishedEdit(const QString &nodeId, const QString &name, const QVariant &rawValue) {
  if (!tabOwner_) { return activeEditor_->commitFinishedEdit(nodeId, name, rawValue); }
  if (nodeId.isEmpty() || document_.node(nodeId).isEmpty()) { return false; }
  const QVariant value = rawValue.metaType() == QMetaType::fromType<QJSValue>() ? rawValue.value<QJSValue>().toVariant() : rawValue;
  if ((value.metaType().id() == QMetaType::Double || value.metaType().id() == QMetaType::Float) && !std::isfinite(value.toDouble())) { return false; }
  // A Workflow or App node's select commits a reference. The node stores the
  // id once the source and its graph have loaded.
  const auto picker = childPicker(document_.node(nodeId)["type"].toString());
  if (!picker.property.isEmpty() && name == picker.property && value.metaType().id() == QMetaType::QVariantMap) {
    const auto reference = value.toMap();
    const auto data = document_.node(nodeId)["data"].toObject();
    if (reference.value("id").toString() == data[picker.property].toString() && !data[picker.snapshotKey].toObject()["graph"].toObject().isEmpty()) { return false; }
    loadChildSource(nodeId, picker.kind, reference.value("id").toString());
    return true;
  }
  const bool changed = apply({{"op", "setProperty"}, {"id", nodeId}, {"name", name}, {"value", QJsonValue::fromVariant(value)}}); // json-boundary: dynamic property setProperty command
  if (changed) {
    const bool numeric = value.metaType().id() == QMetaType::Double
        || value.metaType().id() == QMetaType::Float || value.metaType().id() == QMetaType::Int;
    scheduleInstantRerun(nodeId, {}, false, numeric);
  }
  return changed;
}
void EditorWindow::scheduleInstantRerun(const QString &node, const QJsonObject &draft, bool cardBody, bool immediate) { // json-boundary: dynamic property draft payload
    if (liveSessionActive()) { return; }
    const InstantEdit edit{node, draft, !instantUpdate_};
    if (edit.localOnly && !cardBody) { return; }
    // Like Run selected, a rerun needs the server or the in-process runner.
    const auto canRun = [this, local = edit.localOnly] {
        return session_.localRunnerReady() || (!local && session_.connected());
    };
    if (!canRun()) { return; }
    if (runActive()) {
        // An in-process run settles in milliseconds, so the latest edit reruns
        // after it, as the web's live sliders coalesce. A server run keeps the
        // edit for the next run. A run that plays live audio took the edit as
        // a live property change, and a rerun after it would play again.
        if (session_.runsInProcess(run_) && !liveRunPlays_) {
            instantPending_ = edit;
            ++instantUpdateGeneration_;
        }
        return;
    }
    const auto generation = ++instantUpdateGeneration_;
    const auto credentials = credentialsEpoch_;
    const auto workflowId = document_.workflowId();
    auto execute = [this, edit, generation, credentials, workflowId, canRun] {
        if (generation != instantUpdateGeneration_ || credentials != credentialsEpoch_
            || workflowId != document_.workflowId() || !canRun() || runActive()) {
            return;
        }
        instantRerun(edit);
    };
    if (immediate) {
        execute();
    } else {
        QTimer::singleShot(300, this, std::move(execute));
    }
}
void EditorWindow::instantRerun(const InstantEdit &edit) {
    if (!document_.typedNode(edit.node)) { return; }
    auto snapshot = document_.typedSnapshot();
    auto graph = document_.typedGraph();
    if (!edit.draft.isEmpty()) {
        node_editor::schema::Rows<node_editor::schema::GraphNode> nextNodes;
        for (const auto &box : graph.nodes) {
            auto node = box.get();
            if (node.id == edit.node) {
                auto data = node.data.has_value() ? node.data->toObject() : QJsonObject{}; // json-boundary: dynamic property draft patch
                data[edit.draft["name"].toString()] = edit.draft["value"];
                node.data = data;
            }
            nextNodes = nextNodes.push_back(node_editor::schema::Box<node_editor::schema::GraphNode>{std::move(node)});
        }
        graph.nodes = std::move(nextNodes);
        snapshot.graph = node_editor::schema::Nullable<node_editor::schema::Box<node_editor::schema::Graph>>{
            node_editor::schema::Box<node_editor::schema::Graph>{graph}};
    }
    QHash<QString, QStringList> downstream;
    for (const auto &edgeBox : graph.edges) {
        const auto &edge = edgeBox.get();
        downstream[edge.source].append(edge.target);
    }
    QStringList targets{edit.node};
    QSet<QString> visited{edit.node};
    for (qsizetype i = 0; i < targets.size(); ++i) {
        for (const auto &target : downstream.value(targets[i])) {
            if (!visited.contains(target)) {
                visited.insert(target);
                targets.append(target);
            }
        }
    }
    if (edit.localOnly) {
        // Only the prefix the runner supports previews, so a server node further
        // down leaves the nodes before it live (web browserRunnablePrefix).
        QHash<QString, node_editor::schema::GraphNode> nodes;
        for (const auto &box : graph.nodes) { nodes.insert(box.get().id, box.get()); }
        QHash<QString, QStringList> upstream;
        for (const auto &edgeBox : graph.edges) {
            const auto &edge = edgeBox.get();
            if (visited.contains(edge.source)) { upstream[edge.target].append(edge.source); }
        }
        QSet<QString> supported, runnable;
        for (const auto &target : std::as_const(targets)) {
            if (nodes.contains(target) && session_.runsLocallyTyped(nodes.value(target))) { supported.insert(target); }
        }
        for (bool grown = true; grown;) {
            grown = false;
            for (const auto &target : std::as_const(targets)) {
                if (runnable.contains(target) || !supported.contains(target)) { continue; }
                const auto sources = upstream.value(target);
                if (std::all_of(sources.cbegin(), sources.cend(), [&](const QString &source) { return runnable.contains(source); })) {
                    runnable.insert(target);
                    grown = true;
                }
            }
        }
        targets.removeIf([&](const QString &target) { return !runnable.contains(target); });
        if (targets.isEmpty()) { return; }
    }
    QString id;
    {
      const QScopedValueRollback marking(submittingPreview_, true);
      id = session_.runPreviewTyped(snapshot, targets, metadataByType_, edit.localOnly);
    }
    if (!id.isEmpty() && edit.localOnly) { setScrubbing(true); }
}
void EditorWindow::trackLiveRun(const QString &id) {
    liveRun_ = id;
    liveProperties_.clear();
    liveRunPlays_ = false;
    if (id.isEmpty()) { return; }
    for (const auto &box : document_.typedNodes()) {
        const auto &node = box.get();
        liveProperties_.insert(node.id, node.data.has_value() ? node.data->toObject() : QJsonObject{}); // json-boundary: dynamic node property map
        if (node.type == QLatin1String("nodetool.audio.realtime.AudioOutput")) { liveRunPlays_ = true; }
    }
}
void EditorWindow::sendLiveEdits() {
    if (liveRun_.isEmpty()) { return; }
    for (auto known = liveProperties_.begin(); known != liveProperties_.end(); ++known) {
        const auto node = document_.typedNode(known.key());
        // A removed node keeps its values in the run.
        if (!node) { continue; }
        const auto data = node->data.has_value() ? node->data->toObject() : QJsonObject{}; // json-boundary: dynamic node property map
        if (data == *known) { continue; }
        QJsonObject changed; // json-boundary: dynamic node property diff
        for (auto it = data.begin(); it != data.end(); ++it) {
            if (known->value(it.key()) != it.value()) { changed.insert(it.key(), it.value()); }
        }
        *known = data;
        if (!changed.isEmpty()) { session_.updateNodeProperties(liveRun_, known.key(), changed); }
    }
}
void EditorWindow::sendLiveDraft(const QString &node, const QString &name, const QJsonValue &value) { // json-boundary: dynamic property value
    if (liveController_ && liveController_->isActive()) {
        liveController_->onParamDraft(node, name, value);
        return;
    }
    const auto known = liveProperties_.find(node);
    if (liveRun_.isEmpty() || known == liveProperties_.end()) { return; }
    // The run now has the draft. The next document change sends the saved
    // value again when the draft was not committed.
    known->insert(name, value);
    session_.updateNodeProperties(liveRun_, node, {{name, value}});
}
void EditorWindow::sendLiveDraftBatch(const QString &node, const QVector<QPair<QString, QJsonValue>> &updates) { // json-boundary: dynamic property batch
    if (updates.isEmpty()) { return; }
    if (liveController_ && liveController_->isActive()) {
        liveController_->onParamDraftBatch(node, updates);
        return;
    }
    const auto known = liveProperties_.find(node);
    if (liveRun_.isEmpty() || known == liveProperties_.end()) { return; }
    QJsonObject changed; // json-boundary: dynamic property batch
    for (const auto &[name, value] : updates) {
        known->insert(name, value);
        changed.insert(name, value);
    }
    session_.updateNodeProperties(liveRun_, node, changed);
}
void EditorWindow::cancelLiveDraft(const QString &node, const QString &name, const QJsonValue &fallbackValue) { // json-boundary: dynamic fallback value
    if (liveController_ && liveController_->isActive()) {
        liveController_->onParamDraftCancelled(node, name, fallbackValue);
        return;
    }
    const auto known = liveProperties_.find(node);
    if (liveRun_.isEmpty() || known == liveProperties_.end()) { return; }
    const auto docNode = document_.typedNode(node);
    QJsonValue committed = (docNode && docNode->data.has_value()) ? docNode->data->toObject().value(name) : QJsonValue{}; // json-boundary: dynamic property value
    if (committed.isUndefined() || committed.isNull()) { committed = fallbackValue; }
    known->insert(name, committed);
    session_.updateNodeProperties(liveRun_, node, {{name, committed}});
}
void EditorWindow::previewCardEdit(const QJsonArray &commands) { // json-boundary: document command batch
    // Card body controls edit one node's properties. Such an edit previews
    // like a live slider body's (web hooks/nodes/useLiveSliderWriter.ts).
    QString node;
    for (const auto &value : commands) {
        const auto command = value.toObject();
        const auto id = command["id"].toString();
        if (command["op"] != "setProperty" || (!node.isEmpty() && node != id)) { return; }
        node = id;
    }
    if (!node.isEmpty()) { scheduleInstantRerun(node, {}, true, true); }
}
void EditorWindow::setScrubbing(bool scrubbing) {
    if (scrubbing_ == scrubbing) { return; }
    scrubbing_ = scrubbing;
    canvas_->scene().setReducedMotion(canvasReducedMotion_ || instantUpdate_ || scrubbing_);
    schedulePanelChanged();
}
bool EditorWindow::removeProperty(const QString &nodeId, const QString &name) {
  if (!tabOwner_) { return activeEditor_->removeProperty(nodeId, name); }
  if (nodeId.isEmpty() || nodeId != selected_) { return false; }
  return apply({{"op", "removeProperty"}, {"id", nodeId}, {"name", name}});
}

QuickCanvas &EditorWindow::canvas() const {
  return tabOwner_ ? *canvas_ : activeEditor()->canvas();
}

QStringList EditorWindow::selectedIds() const {
  QStringList ids;
  for (const auto id : canvas_->selection().nodes()) { ids.append(model_.resourceId(id)); }
  return ids;
}
void EditorWindow::fit() {
  if (!tabOwner_) { activeEditor_->fit(); return; }
    ensureProjected();
  fitActive_ = true;
  applyFit();
  emit zoomChanged();
}
QRectF EditorWindow::unobstructedViewport() const {
  if (!tabOwner_) { return activeEditor_->unobstructedViewport(); }
  QRectF area = canvas_->viewportWidget().rect();
  // A toolbar floating over its card covers only that card, so it takes nothing from the canvas.
  if (selectionOverlay_ && selectionOverlay_->isVisible() && !selectionToolbarFloating_) {
    const auto bottom = selectionOverlay_->geometry().bottom() + 8.0;
    if (bottom < area.height() / 2) { area.setTop(bottom); }
  }
  if (!toolbarOverlay_ || !toolbarOverlay_->isVisible()) { return area; }
  const auto toolbarTop = toolbarOverlay_->geometry().top() - 8.0;
  // On a very short canvas the toolbar has to overlap the graph.
  if (toolbarTop > area.top() + area.height() / 2) { area.setBottom(toolbarTop); }
  return area;
}
EditorWindow::ViewTarget EditorWindow::fitTarget() const {
  QRectF bounds;
  for (auto id : model_.allNodeIds()) {
    const auto margin = node_metrics::handleDiameter / 2;
    bounds |= canvas_->nodeRect(id).adjusted(-margin, -margin, margin, margin);
  }
  const auto area = unobstructedViewport();
  if (bounds.isEmpty() || area.isEmpty()) { return {1.0, QPointF(0, 0)}; }
  // React Flow's fitView padding of 0.1. The native editor stops at 100%.
  const auto padded = bounds.size() * 1.1;
  const auto zoom = std::clamp(std::min(area.width() / padded.width(), area.height() / padded.height()), 0.12, 1.0);
  return {zoom, centerOnArea(bounds.center(), zoom)};
}
void EditorWindow::applyFit() {
  const auto target = fitTarget();
  moveViewTo(target.zoom, target.center, 0);
}
void EditorWindow::revealSelection() { revealNode(selected_); }
void EditorWindow::revealNode(const QString &resourceId) {
  const auto modelId = [&]() -> std::optional<QtNodes::NodeId> {
    for (auto id : model_.allNodeIds()) {
      if (model_.resourceId(id) == resourceId) { return id; }
    }
    return std::nullopt;
  }();
  if (!modelId) { return; }
  if (!canvas_->hasNode(*modelId)) { return; }
  const auto rect = canvas_->mapFromScene(canvas_->nodeRect(*modelId));
  const auto area = unobstructedViewport().toRect();
  const auto delta = [](int low, int high, int areaLow, int areaHigh) {
    if (high - low > areaHigh - areaLow || low < areaLow) { return low - areaLow; }
    return high > areaHigh ? high - areaHigh : 0;
  };
  const QPointF move(delta(rect.left(), rect.right(), area.left(), area.right()), delta(rect.top(), rect.bottom(), area.top(), area.bottom()));
  if (move.isNull()) { return; }
  const double zoom = canvas_->zoom();
  const auto center = canvas_->center();
  // A programmatic selection has no pointer gesture to follow, so the view lands at once.
  moveViewTo(zoom, center + move / zoom, 0);
}
int EditorWindow::inspectorInset() const {
  if (!inspectorDock_ || inspectorDock_->isHidden() || inspectorDock_->isFloating()) { return 0; }
  return inspectorDock_->width();
}
void EditorWindow::clearInspectorOverlap(int inset, bool instant) {
  const auto toRect = [&](QtNodes::NodeId id) {
    const auto rect = canvas_->viewportTransform().mapRect(canvas_->nodeRect(id));
    return ::node_editor::ScreenRect{rect.left(), rect.right()};
  };
  std::vector<::node_editor::ScreenRect> nodes;
  std::vector<::node_editor::ScreenRect> selected;
  for (const auto id : model_.allNodeIds()) {
    if (!canvas_->hasNode(id)) { continue; }
    nodes.push_back(toRect(id));
    if (canvas_->selection().contains(id)) { selected.push_back(nodes.back()); }
  }
  // The canvas was this much wider before the inspector took its share.
  const auto dx = ::node_editor::inspectorClearancePan(nodes, selected, canvas_->viewportWidget().width() + inset, inset);
  if (dx == 0) { return; }
  fitActive_ = false;
  const int from = canvas_->horizontalOffset();
  const int to = from - int(std::lround(dx));
  const auto animation = qobject_cast<QAbstractAnimation *>(viewAnimation_.data());
  // A find or locate move already owns the viewport.
  if (animation && animation->state() == QAbstractAnimation::Running) { return; }
  if (viewAnimation_) { viewAnimation_->deleteLater(); }
  if (instant || canvasReducedMotion_) {
    canvas_->setHorizontalOffset(to);
    emit zoomChanged();
    return;
  }
  // The web pans over 200 ms, the normal motion token, with React Flow's default cubic ease.
  auto *pan = new QVariantAnimation(this);
  viewAnimation_ = pan;
  pan->setObjectName("inspector-pan-animation");
  pan->setDuration(motionNormalMs_);
  pan->setEasingCurve(QEasingCurve::InOutCubic);
  pan->setStartValue(from);
  pan->setEndValue(to);
  // A scroll by the user or by other code ends the pan, as a d3-zoom pan
  // gesture interrupts a React Flow viewport transition. Without this, the
  // next step moves the view back.
  pan->setProperty("expected", from);
  connect(pan, &QVariantAnimation::valueChanged, pan, [this, pan](const QVariant &value) {
    if (canvas_->horizontalOffset() != pan->property("expected").toInt()) {
      pan->stop();
      pan->deleteLater();
      return;
    }
    canvas_->setHorizontalOffset(value.toInt());
    pan->setProperty("expected", canvas_->horizontalOffset());
    emit zoomChanged();
  });
  connect(pan, &QVariantAnimation::finished, pan, &QObject::deleteLater);
  pan->start();
}
void EditorWindow::scheduleViewportSettle(bool refit) {
  refitRequested_ = refitRequested_ || refit;
  if (settlePending_) { return; }
  settlePending_ = true;
  // Runs after a dock change has laid out and resized the canvas.
  QMetaObject::invokeMethod(this, [this] {
    settlePending_ = false;
    layoutOverlays();
    // A background tab keeps its viewport. Showing it again is not a dock change.
    if (!isVisible()) { return; }
    const auto size = canvas_->viewportWidget().size();
    const bool resized = size != settledViewport_;
    settledViewport_ = size;
    const auto inset = inspectorInset();
    const bool opened = inset > settledInspectorInset_;
    settledInspectorInset_ = inset;
    // Selecting a node never refits. The viewport follows a dock or window
    // resize, or an explicit request, and only while fit mode is on.
    const bool refitNow = fitActive_ && (refitRequested_ || (resized && !opened));
    refitRequested_ = false;
    if (refitNow) {
      applyFit();
      emit zoomChanged();
    }
    const bool programmatic = revealPending_;
    if (revealPending_) {
      revealPending_ = false;
      if (!fitActive_) { revealSelection(); }
    }
    // The web overlays the inspector and pans only when it covers a node.
    if (opened && !refitNow) { clearInspectorOverlap(inset, programmatic); }
  }, Qt::QueuedConnection);
}
void EditorWindow::openFileInTab(const QString &path) {
    if (!tabOwner_) { activeEditor_->openFileInTab(path); return; }
    auto owner = tabOwner_;
    for (int i = 0; i < owner->tabs_.size(); ++i) {
        if (QFileInfo(owner->tabs_[i]->file_).absoluteFilePath() == QFileInfo(path).absoluteFilePath()) { owner->activateSurface(i); return; }
    }
    if (!file_.isEmpty() || document_.nodeCount() > 0 || hasUnsavedChanges() || session_.serverBound()) owner->newTab();
    owner->activeEditor_->openFile(path);
}
void EditorWindow::openExample(const QString &resource) {
    if (!tabOwner_) { activeEditor_->openExample(resource); return; }
    auto owner = tabOwner_;
    if (!file_.isEmpty() || document_.nodeCount() > 0 || hasUnsavedChanges() || session_.serverBound()) owner->newTab();
    auto *editor = owner->activeEditor_;
    // The resource path is read-only, so the tab keeps no file and Save asks for one.
    if (editor->openFile(resource)) {
        editor->file_.clear();
        editor->refresh();
    }
}
void EditorWindow::toggleFiles() {
    if (!tabOwner_) { activeEditor_->toggleFiles(); return; }
    // Files shares the left side with the other views of the web left panel.
    if (!filesVisible()) {
        auto *dock = ensureFilesDock();
        if (!dock) { return; }
        showBrowser(false);
        if (catalogPanel_) { catalogPanel_->hide(); }
        if (libraryDock_) { libraryDock_->hide(); }
        if (entitiesDock_) { entitiesDock_->hide(); }
        if (examplesDock_) { examplesDock_->hide(); }
        dock->show();
        projectFolder_.refresh();
        if (projectFiles_.hasFolder() && !projectFiles_.loading()) { projectFiles_.refresh(); }
    } else if (filesDock_) {
        filesDock_->hide();
    }
    schedulePanelChanged();
    scheduleViewportSettle();
}
void EditorWindow::toggleEntities() {
    if (!tabOwner_) { activeEditor_->toggleEntities(); return; }
    if (!entitiesVisible()) {
        auto *dock = ensureEntitiesDock();
        if (!dock) { return; }
        showBrowser(false);
        if (catalogPanel_) { catalogPanel_->hide(); }
        if (filesDock_) { filesDock_->hide(); }
        if (libraryDock_) { libraryDock_->hide(); }
        if (examplesDock_) { examplesDock_->hide(); }
        dock->show();
        entities_.ensureLoaded();
        if (storyMedia_) { storyMedia_->invalidate(); }
    } else if (entitiesDock_) {
        entitiesDock_->hide();
    }
    schedulePanelChanged();
    scheduleViewportSettle();
}
void EditorWindow::openEntity(const QString &entityId) {
    if (!tabOwner_) { activeEditor_->openEntity(entityId); return; }
    if (!entitiesVisible()) { toggleEntities(); }
    auto *dock = ensureEntitiesDock();
    if (!dock) { return; }
    dock->show();
    if (auto *view = qobject_cast<QQuickWidget *>(dock->widget()); view && view->rootObject() && !entityId.isEmpty()) {
        QMetaObject::invokeMethod(view->rootObject(), "editEntity", Q_ARG(QString, entityId));
    }
}
void EditorWindow::openScriptFromStoryboard(const QString &scriptId, const QString &) {
    if (scriptId.isEmpty()) { return; }
    openStoryDocument(QStringLiteral("scripts"), scriptId);
}
void EditorWindow::onEntitiesEdited() {
    library_.refresh();
    if (storyMedia_) { storyMedia_->invalidate(); }
    schedulePanelChanged();
}
void EditorWindow::toggleExamples() {
    if (!tabOwner_) { activeEditor_->toggleExamples(); return; }
    // The examples, the library, entities and the workflow browser share the left side,
    // as views of the web left panel.
    if (!examplesVisible()) {
        auto *dock = ensureExamplesDock();
        if (!dock) { return; }
        showBrowser(false);
        if (catalogPanel_) { catalogPanel_->hide(); }
        if (filesDock_) { filesDock_->hide(); }
        if (libraryDock_) { libraryDock_->hide(); }
        if (entitiesDock_) { entitiesDock_->hide(); }
        dock->show();
        if (exampleGallery_.connected() && !exampleGallery_.loading()) { exampleGallery_.refresh(); }
    } else if (examplesDock_) {
        examplesDock_->hide();
    }
    schedulePanelChanged();
    scheduleViewportSettle();
}
QVariantList EditorWindow::bundledExamples() {
    QVariantList examples;
    for (const auto &entry : QDir(QStringLiteral(":/editor/examples")).entryInfoList({QStringLiteral("*.json")}, QDir::Files)) {
        QFile file(entry.filePath());
        if (!file.open(QIODevice::ReadOnly)) { continue; }
        const auto workflow = QJsonDocument::fromJson(file.readAll()).object(); // json-boundary: bundled example JSON resource decode
        QStringList tags;
        for (const auto &tag : workflow["tags"].toArray()) { tags.append(tag.toString()); }
        examples.append(QVariantMap{{"resource", entry.filePath()},
                                    {"name", workflow["name"].toString(entry.baseName())},
                                    {"description", workflow["description"].toString()},
                                    {"tags", tags}});
    }
    return examples;
}
void EditorWindow::addExampleActions(QMenu *menu) {
    struct Example { QString section, name, description, resource; };
    QList<Example> examples;
    for (const auto &value : bundledExamples()) {
        const auto example = value.toMap();
        auto section = example["tags"].toStringList().value(0, tr("Other"));
        if (!section.isEmpty()) { section[0] = section[0].toUpper(); }
        examples.append({section, example["name"].toString(), example["description"].toString(), example["resource"].toString()});
    }
    std::ranges::sort(examples, [](const Example &a, const Example &b) {
        return a.section != b.section ? a.section < b.section : a.name.localeAwareCompare(b.name) < 0;
    });
    menu->setToolTipsVisible(true);
    QString section;
    for (const auto &example : examples) {
        if (example.section != section) {
            section = example.section;
            menu->addSection(section);
        }
        auto *item = menu->addAction(example.name, this, [this, resource = example.resource] { openExample(resource); });
        item->setToolTip(example.description);
    }
}
bool EditorWindow::openFile(const QString &path) {
  if (!tabOwner_) { return activeEditor_->openFile(path); }
  if (!confirmOpen()) {
    return false;
  }
  QFile f(path);
  if (!f.open(QIODevice::ReadOnly)) {
    message_ = f.errorString();
    schedulePanelChanged();
    return false;
  }
  return openDocument(f.readAll(), path);
}
bool EditorWindow::openDocument(const QByteArray &json, const QString &file) {
  node_editor::WorkflowDocument candidate;
  auto r = candidate.loadJson(json);
  if (!r) {
    message_ = r.error;
    schedulePanelChanged();
    return false;
  }
  session_.detachServerWorkflow();
  requestedWorkflow_.clear();
  // A tab whose cloud workflow did not reopen becomes this document's tab.
  if (!cloud_) {
    cloudId_.clear();
    cloudOrigin_.clear();
    cloudRole_.clear();
  }
  if (serverSyncDialog_) { serverSyncDialog_->close(); }
  lineage_->setSelectedLinkIds({});
  r = document_.load(candidate.snapshot());
  if (!r) {
    message_ = r.error;
    schedulePanelChanged();
    return false;
  }
  mediaResolver_.clear();
  session_.clearGenerations();
  runOutput_.reset();
  model_.clearValidationIssues();
  dynamicPorts_.setSelectedNode({});
  file_ = file;
  refresh();
  QTimer::singleShot(0, this, &EditorWindow::fit);
  return true;
}
bool EditorWindow::saveFile(const QString &path) {
  if (!tabOwner_) { return activeEditor_->saveFile(path); }
    if (inlineChild_ && childParent_) {
        if (!flushChild()) {
            return false;
        }
        return childParent_->saveFile(path);
    }
  QSaveFile f(path);
  auto snapshot = document_.snapshot();
  if (projectWorkflowFile()) { snapshot.remove("name"); }
  auto bytes = QJsonDocument(snapshot).toJson(); // json-boundary: local file save codec
  if (!f.open(QIODevice::WriteOnly) || f.write(bytes) != bytes.size() ||
      !f.commit()) {
    message_ = f.errorString();
    schedulePanelChanged();
    return false;
  }
  file_ = path;
  document_.undoStack()->setClean();
  message_ = tr("Saved");
  refresh();
  return true;
}
void EditorWindow::authoredAction(const QString &id, const QString &command, quint64 epoch, quint64 credentials) {
  if (!tabOwner_) { activeEditor_->authoredAction(id, command, epoch, credentials); return; }
    ensureProjected();
  if (epoch != documentEpoch_ || credentials != credentialsEpoch_ || readOnly()) return;
  const auto node = document_.typedNode(id);
  if (!node) return;
  if (command.startsWith("color:")) {
    const auto color = command.mid(6);
    apply({{"op", node->type.endsWith(QLatin1String(".Group")) ? "setGroupColor" : "setCommentColor"}, {"id", id}, {"value", color.isEmpty() ? QJsonValue(QJsonValue::Null) : QJsonValue(color)}}); // json-boundary: document command payload
    return;
  }
  if (node->type != QLatin1String("nodetool.workflows.base_node.Group") && node->type != QLatin1String("nodetool.workflows.Group")) return;
  // GroupNode.tsx runs and disables the group's direct children. A nested
  // group's own cards stay as they are, and run only as upstream inputs.
  QStringList children;
  bool bypassed = false;
  for (const auto &box : document_.typedNodes()) {
    const auto &child = box.get();
    if (child.parent_idOr() != id) continue;
    if (child.ui_properties.has_value() && child.ui_properties->value.has_value() && child.ui_properties->value->get().bypassedOr(false)) bypassed = true;
    if (!child.type.endsWith(QLatin1String(".Group")) && !child.type.endsWith(QLatin1String(".Comment"))) children.append(child.id);
  }
  if (children.isEmpty()) return;
  if (command == "run") {
    if (runActive() || !(session_.connected() || session_.localRunnerReady())) return;
    const auto run = session_.runSelectedTyped(document_.typedSnapshot(), children, metadataByType_);
    if (!run.isEmpty()) { run_ = run; schedulePanelChanged(); }
  } else if (command == "bypass") {
    apply({{"op", "setDisabled"}, {"ids", QJsonArray::fromStringList(children)}, {"disabled", !bypassed}}); // json-boundary: document command payload
  }
}

void EditorWindow::action(const QString &name) {
  if (!tabOwner_) { activeEditor_->action(name); return; }
    ensureProjected();
  if (contextAction(name)) { return; }
  if (name == "Toggle collapse") {
    // useToggleCollapse.ts: the first card's next state drives the whole selection, in one undo step.
    if (readOnly()) { return; }
    QStringList cards;
    for (const auto &id : selectedIds()) {
      const auto type = document_.node(id)["type"].toString();
      if (!type.endsWith(".Group") && !type.endsWith(".Comment") && !type.endsWith(".Reroute")) { cards.append(id); }
    }
    if (cards.isEmpty()) { return; }
    const bool next = !document_.node(cards.first())["ui_properties"].toObject()["collapsed"].toBool();
    QJsonArray commands; // json-boundary: document command batch
    for (const auto &id : cards) {
      auto ui = document_.node(id)["ui_properties"].toObject();
      if (next) { ui["collapsed"] = true; } else { ui.remove("collapsed"); }
      commands.append(QJsonObject{{"op", "setNodeField"}, {"id", id}, {"field", "ui_properties"}, {"value", ui}}); // json-boundary: document command batch
    }
    apply({{"op", "batch"}, {"commands", commands}});
    return;
  }
  if (name == "Command menu") { toggleCommandMenu(); return; }
  if (name == "Keyboard shortcuts") { showActionMenu("shortcuts", canvas_->viewportWidget().mapToGlobal(unobstructedViewport().center().toPoint())); return; }
  if (name == "Disable toggle") { action(selectionMostlyDisabled() ? "Enable selected" : "Disable selected"); return; }
  if (name == "Select all") {
    const auto ids = model_.allNodeIds();
    canvas_->selection().selectNodes(QList<QtNodes::NodeId>(ids.begin(), ids.end()), false);
    return;
  }
  if (name == "Settings") { openSettings(); return; }
  if (name == "Audio settings" || name == "Audio Settings") { showAudioSettingsDialog(); return; }
  if (name == "Cut") { if (menuActionEnabled(name)) { action("Copy"); action("Delete"); } return; }
  if (name == "Version history" || name == "Workflow metadata") {
    showWorkflowDetails(name == "Version history" ? "versions" : "metadata"); return;
  }
    if ((name == "Save" || name == "Save As") && inlineChild_ && childParent_) {
        if (!flushChild()) {
            return;
        }
        childParent_->action(name);
        return;
    }
    if (name == "Group into subgraph") {
        if (!menuActionEnabled(name)) { return; }
        const auto found = metadataByType_.constFind(QStringLiteral("nodetool.workflows.subgraph.Subgraph"));
        if (found == metadataByType_.cend()) { return; }
        const auto node = createNativeNodeTyped(*found, {}, document_.typedGraph().nodes, {});
        const auto graph = node_editor::groupIntoSubgraph(document_.typedGraph(), selectedIds(), node);
        if (apply({{"op", "replaceGraph"}, {"graph", graph.toJson()}})) { selectNode(node.id); }
        return;
    }
  if (name == "Open child") { openChild(); return; }
  if (name == "Linked workflows") { showLinkedWorkflows(); return; }
  if (name == "Server sync") { showServerSync(); return; }
  if (name == "Share") { showShareDialog(); return; }
  if (name == "Publish to cloud" || name == "Synchronize") { showTransferDialog(); return; }
  if (name == "Run trace") { showRunTrace(); return; }
  if (name == "Canvas uploads") { showCanvasDrops(); return; }
  if (name == "Save As") { saveAs(); return; }
  if (name == "Export" || name == "Save local copy as") { saveLocalCopyAs(); return; }
  if (name == "Arrange selection") {
    MenuBuilder menu;
    for (auto it = selectionActions.cbegin(); it != selectionActions.cend(); ++it) {
      const auto command = it.key();
      menu.item(command, command, {}, [this, command] { action(command); },
                RowOptions{.enabled = !readOnly() && selectedCount() >= 2});
    }
    EntryMenuRequest request;
    request.kind = "arrange-selection-menu";
    request.global = QCursor::pos();
    request.entries = menu.entries();
    request.actions = menu.actions();
    showEntryMenu(request);
    return;
  }
  if (name == "Duplicate vertical") {
    if (readOnly() || selectedIds().isEmpty()) { return; }
    QRectF bounds;
    for (const auto id : model_.allNodeIds()) {
      if (selectedIds().contains(model_.resourceId(id))) {
        bounds = bounds.united(QRectF(model_.nodeData(id, QtNodes::NodeRole::Position).toPointF(), model_.layout(id).size));
      }
    }
    apply({{"op", "paste"}, {"fragment", document_.copy(selectedIds())},
           {"offset", QJsonObject{{"x", 0}, {"y", bounds.height() + 20}}}}); // json-boundary: document paste command payload
    return;
  }
  if (name == "Align" || name == "Align with spacing") {
    if (readOnly()) { return; }
    QHash<QString, QRectF> geometry;
    for (const auto id : model_.allNodeIds()) {
      geometry.insert(model_.resourceId(id), QRectF(model_.nodeData(id, QtNodes::NodeRole::Position).toPointF(), model_.layout(id).size));
    }
    const auto roots = node_editor::layout::selectionLayout(document_.typedGraph(), selectedIds(), geometry, node_editor::layout::SelectionAction::AlignLeft).roots;
    if (roots.size() < 2) { return; }
    double minX = geometry[roots.first()].x(), maxX = minX;
    double minY = geometry[roots.first()].y(), maxY = minY;
    for (const auto &id : roots) {
      minX = std::min(minX, geometry[id].x()); maxX = std::max(maxX, geometry[id].x());
      minY = std::min(minY, geometry[id].y()); maxY = std::max(maxY, geometry[id].y());
    }
    const bool vertical = maxX - minX < maxY - minY;
    auto sorted = roots;
    std::stable_sort(sorted.begin(), sorted.end(), [&](const auto &a, const auto &b) { return vertical ? geometry[a].y() < geometry[b].y() : geometry[a].x() < geometry[b].x(); });
    QHash<QString, QPointF> positions;
    double next = vertical ? minY : minX;
    for (const auto &id : sorted) {
      const auto rect = geometry[id];
      const auto point = vertical ? QPointF(minX, name == "Align with spacing" ? next : rect.y()) : QPointF(name == "Align with spacing" ? next : rect.x(), minY);
      positions.insert(id, point);
      next += vertical ? rect.height() + 20 : rect.width() + 40;
    }
    if (!document_.moveNodesTyped(positions, true)) {
      message_ = tr("Failed to arrange nodes");
      schedulePanelChanged();
    }
    return;
  }
  if (selectionActions.contains(name)) {
    if (readOnly()) { message_ = readOnlyReason(); schedulePanelChanged(); return; }
    QHash<QString, QRectF> geometry;
    for (const auto id : model_.allNodeIds()) {
      geometry.insert(model_.resourceId(id), QRectF(model_.nodeData(id, QtNodes::NodeRole::Position).toPointF(), model_.layout(id).size));
    }
    const auto result = node_editor::layout::selectionLayout(document_.typedGraph(), selectedIds(), geometry, selectionActions.value(name));
    if (!result.ok) { message_ = result.error; schedulePanelChanged(); return; }
    if (!result.positions.isEmpty()) {
      const auto r = document_.moveNodesTyped(result.positions, true);
      if (r) { fitActive_ = false; }
      else { message_ = r.error; schedulePanelChanged(); }
    }
    return;
  }
  if (name == "Find node") { showFindPanel(); return; }
  if (name == "Node info") { toggleNodeInfo(); return; }
  if (name == "Group selection" || name == "Ungroup" || name == "Remove from group") {
    const auto ids = selectedIds();
    if (ids.isEmpty()) { message_ = tr("Select nodes first."); schedulePanelChanged(); return; }
    QJsonObject command{{"op", name == "Group selection" ? "groupNodes" : name == "Ungroup" ? "ungroupNodes" : "detachNodes"}, {"ids", QJsonArray::fromStringList(ids)}}; // json-boundary: document command payload
    if (name == "Group selection") {
      QJsonObject sizes; // json-boundary: document groupNodes command payload
      for (const auto id : model_.allNodeIds()) {
        const auto resource = model_.resourceId(id);
        if (!ids.contains(resource)) { continue; }
        const auto size = model_.layout(id).size;
        sizes.insert(resource, QJsonObject{{"width", size.width()}, {"height", size.height()}}); // json-boundary: document groupNodes command payload
      }
      command.insert("sizes", sizes);
    }
    apply(command);
    return;
  }
  if (name == "Add comment") {
    const auto position = canvas_->mapToScene(unobstructedViewport().center().toPoint());
    const auto id = QUuid::createUuid().toString(QUuid::Id128);
    if (apply({{"op", "addNode"}, {"node", QJsonObject{{"id", id}, {"type", "nodetool.workflows.base_node.Comment"}, {"data", QJsonObject{{"comment", "Comment"}}}, {"ui_properties", QJsonObject{{"position", QJsonObject{{"x", position.x()}, {"y", position.y()}}}, {"width", 300}, {"height", 160}}}}}})) { selectNode(id); } // json-boundary: document addNode command payload
    return;
  }
  if (name == "Edit note" || name == "Rename group") {
    if (readOnly()) { message_ = readOnlyReason(); schedulePanelChanged(); return; }
    const auto ids = selectedIds();
    if (ids.size() != 1) { message_ = tr("Select one node first."); schedulePanelChanged(); return; }
    for (const auto id : model_.allNodeIds()) {
      if (model_.resourceId(id) != ids.first()) { continue; }
      if (model_.isComment(id) || (name == "Rename group") != model_.isGroup(id) || model_.nodeSnapshot(id)["type"] == "nodetool.code.Code") {
        message_ = name == "Rename group" ? tr("Select a group.") : tr("Select a node that supports notes.");
        schedulePanelChanged();
        return;
      }
      inlineTitle_->activate(id);
      return;
    }
    return;
  }
  if (name == "Rename node" || name == "Edit comment") {
    if (readOnly()) { message_ = readOnlyReason(); schedulePanelChanged(); return; }
    const auto ids = selectedIds();
    if (ids.size() != 1) { message_ = tr("Select one node first."); schedulePanelChanged(); return; }
    const auto id = ids.first();
    const auto node = document_.node(id);
    bool accepted = false;
    if (name == "Rename node") {
      const auto title = node["data"].toObject()["headline"].toString(node["ui_properties"].toObject()["title"].toString());
      const auto text = QInputDialog::getText(this, tr("Rename node"), tr("Title"), QLineEdit::Normal, title, &accepted);
      if (accepted) { apply({{"op", "renameNode"}, {"id", id}, {"title", text}}); }
    } else {
      const auto type = node["type"].toString();
      if (type != "nodetool.workflows.base_node.Comment" && type != "nodetool.workflows.Comment") { message_ = tr("Select a comment node."); schedulePanelChanged(); return; }
      const QJsonValue value = node["data"].toObject()["comment"]; // json-boundary: dynamic rich-text comment object check
      if (value.isObject()) { message_ = tr("Rich-text comments can be viewed here. Edit their formatting in the web editor."); schedulePanelChanged(); return; }
      // CommentNode.tsx edits the text in place on the card.
      for (const auto graphId : model_.allNodeIds()) {
        if (model_.resourceId(graphId) == id) { inlineTitle_->activate(graphId); break; }
      }
    }
    return;
  }
  if (name == "Run selected" || name == "Disable selected" || name == "Enable selected") {
    if (readOnly()) { message_ = readOnlyReason(); schedulePanelChanged(); return; }
    const auto ids = selectedIds();
    if (ids.isEmpty()) { message_ = tr("Select nodes first."); schedulePanelChanged(); return; }
    if (name == "Run selected") {
      if (runActive() && !singleRunnableCardSelected()) { message_ = tr("Stop the active workflow before running the selection."); schedulePanelChanged(); return; }
      const auto id = session_.runSelectedTyped(document_.typedSnapshot(), ids, metadataByType_);
      if (!id.isEmpty()) {
        run_ = id;
        const auto plan = session_.lastPartialPlan();
        message_ = tr("Running selected nodes · Reused upstream nodes: %1").arg(plan.reused.size());
        if (!plan.stale.isEmpty()) { message_ += tr(" · Reusing generations from edited nodes: %1").arg(plan.stale.join(", ")); }
        schedulePanelChanged();
      }
    } else if (apply({{"op", "setDisabled"}, {"ids", QJsonArray::fromStringList(ids)}, {"disabled", name == "Disable selected"}})) { // json-boundary: document command payload
      message_ = name == "Disable selected" ? tr("Selected nodes disabled") : tr("Selected nodes enabled");
      schedulePanelChanged();
    }
    return;
  }
  if (name == "Auto layout" || name == "Layout selection") { autoLayout(name == "Layout selection"); return; }
  if (name == "Refresh workflows") { loadBrowser(); return; }
  if (name == "Output") {
    if (outputVisible()) { outputDock_->hide(); } else { showOutput(); }
    return;
  }
  if (name == "Toggle panel") {
    // The web rail's last entry opens or closes the left panel.
    if (browserVisible()) {
      showBrowser(false);
      return;
    }
    if (examplesVisible()) {
      toggleExamples();
      return;
    }
    if (filesVisible()) {
      toggleFiles();
      return;
    }
    if (entitiesVisible()) {
      toggleEntities();
      return;
    }
    action("Toggle nodes");
    return;
  }
  if (name == "Toggle mini-map") {
    setMiniMapVisible(!miniMapVisible());
    return;
  }
  if (name == "Queue") {
    toggleQueue();
    return;
  }
  if (name == "Toggle nodes") {
    if (browserVisible()) {
      showBrowser(false);
      if (auto *catalog = ensureCatalogPanel()) { catalog->show(); }
      return;
    }
    if (examplesVisible()) {
      toggleExamples();
      if (auto *catalog = ensureCatalogPanel()) { catalog->show(); }
      return;
    }
    if (filesVisible()) {
      toggleFiles();
      if (auto *catalog = ensureCatalogPanel()) { catalog->show(); }
      return;
    }
    if (entitiesVisible()) {
      toggleEntities();
      if (auto *catalog = ensureCatalogPanel()) { catalog->show(); }
      return;
    }
    catalogAutoHidden_ = false;
    if (catalogVisible()) {
      catalogPanel_->hide();
    } else if (auto *catalog = ensureCatalogPanel()) {
      catalog->show();
    }
    return;
  }
  if (name == "Toggle inspector") {
    inspectorDismissed_ = inspectorVisible();
    if (!inspectorDismissed_) {
      if (auto *dock = ensureInspectorDock()) { dock->setVisible(true); }
    } else if (inspectorDock_) {
      inspectorDock_->setVisible(false);
    }
    return;
  }
  if (name == "Clear selection") {
    lineage_->setSelectedLinkIds({});
    canvas_->selection().clear();
    selected_.clear();
    inspectorDismissed_ = true;
    syncInspector();
    schedulePanelChanged();
    return;
  }
  if (name.startsWith("Canvas navigation:")) {
    QSettings().setValue("canvas/navigation", mouseNavigation() ? "trackpad" : "mouse");
    return;
  }
  if (name.startsWith("Instant Update:")) {
      instantUpdate_ = !instantUpdate_;
      ++instantUpdateGeneration_;
      instantPending_.reset();
      canvas_->scene().setReducedMotion(canvasReducedMotion_ || instantUpdate_ || scrubbing_);
      schedulePanelChanged();
      return;
  }
  if (name == "More") {
    showMoreMenu();
    return;
  }
  if (name == "Comfy target") {
    showComfyTargetMenu();
    return;
  }
  if (name == "Zoom in" || name == "Zoom out") {
    zoomBy(name == "Zoom in" ? 1.2 : 1 / 1.2);
    return;
  }
  if (name == "Zoom presets") {
    MenuBuilder menu;
    for (double zoom : {0.25, 0.5, 0.75, 1., 1.5, 2.}) {
      const auto label = QString::number(qRound(zoom * 100)) + "%";
      menu.item("zoom:" + label, label, {}, [this, zoom] {
        // The menu is a user surface, so the preset animates.
        const QScopedValueRollback user(userViewInput_, true);
        zoomTo(zoom);
      }, RowOptions{.checked = std::abs(canvas_->zoom() - zoom) < .01});
    }
    EntryMenuRequest request;
    request.kind = "zoom-presets-menu";
    request.global = viewportOverlay_->mapToGlobal(QPoint(0, 0));
    request.entries = menu.entries();
    request.actions = menu.actions();
    request.guardDocument = false;
    showEntryMenu(request);
    return;
  }
  if (name == "Fit selection") {
    fitSelection();
    return;
  }
  if (name == "Focus node") {
    focusSelectedNode();
    return;
  }
  if (name == "Reset zoom") {
    zoomTo(1.0);
    return;
  }
  // The web zoom50, zoom100 and zoom200 shortcuts.
  if (name == "Zoom to 50%" || name == "Zoom to 100%" || name == "Zoom to 200%") {
    zoomTo(name.mid(8).chopped(1).toDouble() / 100.0);
    return;
  }
  if (name == "Add node") {
    openNodeMenu();
    return;
  }
  // Keyboard node navigation (web hooks/useNodeFocus.ts): focus moves without
  // changing the selection, and Enter selects the focused node.
  static const QHash<QString, node_editor::FocusDirection> focusMoves{
      {"Focus next node", node_editor::FocusDirection::Next}, {"Focus previous node", node_editor::FocusDirection::Previous},
      {"Focus node above", node_editor::FocusDirection::Up}, {"Focus node below", node_editor::FocusDirection::Down},
      {"Focus node left", node_editor::FocusDirection::Left}, {"Focus node right", node_editor::FocusDirection::Right}};
  if (focusMoves.contains(name) || name == "Focus back") {
    if (name == "Focus back") {
      model_.focusBack();
    } else {
      QHash<QString, QPointF> positions;
      for (const auto id : model_.allNodeIds()) { positions.insert(model_.resourceId(id), model_.nodeData(id, QtNodes::NodeRole::Position).toPointF()); }
      QVector<node_editor::FocusCandidate> nodes;
      for (const auto &value : document_.nodes()) {
        const auto resource = value.toObject()["id"].toString();
        if (positions.contains(resource)) { nodes.append({resource, positions.value(resource)}); }
      }
      model_.setFocusedNode(node_editor::nextFocus(nodes, model_.focusedNode(), focusMoves.value(name)));
    }
    if (!model_.focusedNode().isEmpty()) { revealNode(model_.focusedNode()); }
    return;
  }
  if (name == "Select focused node") {
    selectNode(model_.focusedNode());
    return;
  }
  // ADD_NODE_HOTKEYS: Shift+P, G, V and L add their node at the pointer, or
  // in the visible center when the pointer is off the canvas.
  if (const auto type = quickAddNodeType(name); !type.isEmpty()) {
    if (readOnly()) { return; }
    const auto pointer = canvas_->viewportWidget().mapFromGlobal(QCursor::pos());
    const auto point = canvas_->viewportWidget().rect().contains(pointer) ? canvas_->mapToScene(pointer)
                                                                 : canvas_->mapToScene(unobstructedViewport().center().toPoint());
    addNodeAt(type, point, true);
    return;
  }
  if (name == "Connect" || (name == "Reconnect" && session_.serverUrl().isEmpty())) {
    bool accepted = false;
    const auto current = session_.serverUrl();
    const auto address = QInputDialog::getText(
        this, tr("Connect to server"), tr("Server URL"), QLineEdit::Normal,
        current.isEmpty() ? QStringLiteral("http://localhost:7777") : current.toString(),
        &accepted);
    if (!accepted) {
      return;
    }
    const auto token = QInputDialog::getText(
        this, tr("Server authentication"),
        tr("Access token (optional, kept only for this session)"),
        QLineEdit::Password, {}, &accepted);
    if (!accepted) {
      return;
    }
    message_ = tr("Connecting to server");
    session_.connectToServer(QUrl(address.trimmed()), token);
    schedulePanelChanged();
    return;
  }
  if (name == "Library") {
    // The library and the workflow browser share the left side, as in the web left panel.
    const bool show = !libraryVisible();
    if (show) {
      auto *dock = ensureLibraryDock();
      if (!dock) { return; }
      showBrowser(false);
      if (catalogPanel_) { catalogPanel_->hide(); }
      if (examplesDock_) { examplesDock_->hide(); }
      if (filesDock_) { filesDock_->hide(); }
      if (entitiesDock_) { entitiesDock_->hide(); }
      dock->show(); library_.refresh(); projectFolder_.refresh();
    }
    else if (libraryDock_) { libraryDock_->hide(); }
    schedulePanelChanged();
    scheduleViewportSettle();
    return;
  }
  if (name == "Entities") {
    toggleEntities();
    return;
  }
  if (name == "Examples") {
    toggleExamples();
    return;
  }
  if (name == "Files") {
    toggleFiles();
    return;
  }
  if (name == "Server Open" || name == "Open" || name == "Workflows") {
    showBrowser(name == "Workflows" ? !browserVisible() : true);
    return;
  }
  if (name == "Reconnect") {
    session_.reconnectTransport();
    return;
  }
  if (name == "Server Save") {
    session_.save();
    return;
  }
  // The web run toolbar of a subgraph tab runs and stops the workflow (FloatingToolBar.tsx).
  if ((name == "Run" || name == "Stop") && inlineChild_ && childParent_) {
    flushChild();
    workflowHost()->action(name);
    return;
  }
  if (readOnly() && (name == "Run" || name == "Delete" || name == "Paste" ||
                     name == "Duplicate")) {
    message_ = readOnlyReason();
    schedulePanelChanged();
    return;
  }
  if (name == "Undo") {
    document_.undo();
        ensureProjected();
  } else if (name == "Redo") {
    document_.redo();
        ensureProjected();
  } else if (name == "Fit") {
    fitView();
  } else if (name == "Open file") {
    auto p = QFileDialog::getOpenFileName(this, tr("Open workflow"), QStandardPaths::writableLocation(QStandardPaths::DocumentsLocation),
                                          tr("Workflow (*.json)"));
    if (!p.isEmpty()) {
      openFileInTab(p);
    }
  } else if (name == "Save" && !session_.serverBound() && !file_.isEmpty()) {
    // A local .json file saves back to disk; server/daemon and untitled tabs persist via session.
    saveFile(file_);
  } else if (name == "Save") {
    // Save persists the workflow to the daemon or server (creating it on first save).
    // Save As creates a new workflow under a new name; Export writes a local .json file.
    session_.save();
  } else if (name == "Run") {
    // Q1 (WP20): A graph with a live output (VideoOut / AudioOutput) always opens
    // a live session in the node editor — never falls through to finite batch runs (A9/S5).
    if (node_editor::LiveSessionController::hasLiveOutput(document_.typedGraph())) {
      QString err;
      if (!openLiveSession(&err) && !err.isEmpty()) {
        message_ = err;
        notify(QStringLiteral("error"), err);
        schedulePanelChanged();
      }
      return;
    }
    // The web saves a "Before execution" checkpoint and waits for its reply before it runs
    // (useFloatingToolbarActions.ts handleRun). The run reads the document after that wait.
    QPointer<EditorWindow> self(this);
    session_.checkpointBeforeRun([self](bool documentUnchanged) {
      if (!self || !documentUnchanged) { return; }
      const auto id = self->session_.run(self->document_.snapshot());
      if (!id.isEmpty()) { self->run_ = id; }
    });
  } else if (name == "Stop") {
    if (liveSessionActive() || liveOpenPending()) {
      closeLiveSession();
      message_ = tr("Live session stopped");
      schedulePanelChanged();
      return;
    }
    // Match Toolbar.qml's currentJob: stop the oldest non-terminal run (the
    // active one) rather than a newer queued run sitting behind it.
    QString target;
    double order = std::numeric_limits<double>::infinity();
    for (const auto &item : session_.queue()) {
      const auto job = item.toMap();
      if (job["local"].toBool() && !job["terminal"].toBool()
          && job["workflow_id"].toString() == document_.snapshot()["id"].toString()
          && job["order"].toDouble() < order) {
          target = job["jobId"].toString();
          order = job["order"].toDouble();
      }
    }
    if (!target.isEmpty()) {
      session_.stop(target);
    }
  } else if (name == "Delete") {
    QJsonArray commands; // json-boundary: document command batch
    for (const auto &id : lineage_->selectedLinkIds()) {
      commands.append(QJsonObject{{"op", "removeLink"}, {"id", id}}); // json-boundary: document command batch
    }
    for (const auto &connection : canvas_->selection().edges()) {
      const auto wanted = model_.edge(connection);
      for (const auto &box : document_.typedEdges()) {
        const auto &edge = box.get();
        if (edge.source == wanted["source"].toString() &&
            edge.target == wanted["target"].toString() &&
            edge.sourceHandle == wanted["sourceHandle"].toString() &&
            edge.targetHandle == wanted["targetHandle"].toString()) {
          commands.append(QJsonObject{{"op", "removeEdge"}, {"id", edge.idOr()}}); // json-boundary: document command batch
        }
      }
    }
    auto ids = selectedIds();
    if (!ids.isEmpty()) {
      commands.append(QJsonObject{{"op", "removeNodes"}, // json-boundary: document command batch
                                  {"ids", QJsonArray::fromStringList(ids)}}); // json-boundary: document command batch
    }
    if (!commands.isEmpty()) {
      apply({{"op", "batch"}, {"commands", commands}});
    }
  } else if (name == "Link selected") {
    apply({{"op", "linkNodes"}, {"ids", QJsonArray::fromStringList(selectedIds())}}); // json-boundary: document command payload
  } else if (name == "Copy") {
    QApplication::clipboard()->setText(QString::fromUtf8(
        QJsonDocument(document_.copy(selectedIds())).toJson())); // json-boundary: clipboard JSON export
  } else if (name == "Paste") {
    auto fragment =
        QJsonDocument::fromJson(QApplication::clipboard()->text().toUtf8()); // json-boundary: clipboard JSON import
    if (fragment.isObject()) {
      // As on the web: the first top-level node lands at the pointer, or at the
      // canvas centre when the pointer is elsewhere. Repeats at one spot step.
      const auto *viewport = &canvas_->viewportWidget();
      auto screen = pasteMenuPosition_.isNull() ? viewport->mapFromGlobal(QCursor::pos()) : viewport->mapFromGlobal(pasteMenuPosition_);
      pasteMenuPosition_ = {};
      if (!viewport->rect().contains(screen)) { screen = viewport->rect().center(); }
      auto at = canvas_->mapToScene(screen);
      constexpr double step = 40;
      if (lastPaste_ && std::abs(lastPaste_->x() - at.x()) < step && std::abs(lastPaste_->y() - at.y()) < step) {
        at = *lastPaste_ + QPointF(step, step);
      }
      lastPaste_ = at;
      QPointF anchor;
      for (const auto &value : fragment.object().value("nodes").toArray()) {
        const auto node = value.toObject();
        if (!node.value("parent_id").toString().isEmpty()) { continue; }
        const auto position = node.value("ui_properties").toObject().value("position").toObject();
        anchor = QPointF(position.value("x").toDouble(), position.value("y").toDouble());
        break;
      }
      apply({{"op", "paste"},
             {"fragment", fragment.object()},
             {"offset", QJsonObject{{"x", at.x() - anchor.x()}, {"y", at.y() - anchor.y()}}}}); // json-boundary: document paste command payload
    }
  } else if (name == "Duplicate") {
    auto r = document_.duplicate(selectedIds());
    if (!r) {
      message_ = r.error;
      schedulePanelChanged();
    }
  }
}
bool EditorWindow::pasteExample(const QString &key, const QPointF &at) {
  const auto graph = exampleGallery_.graph(key);
  const auto nodes = graph["nodes"].toArray();
  if (nodes.isEmpty()) { return false; }
  // The first top-level node lands at the drop point and the rest keep their places around it.
  QPointF anchor;
  for (const auto &value : nodes) {
    const auto node = value.toObject();
    if (!node["parent_id"].toString().isEmpty()) { continue; }
    const auto position = node["ui_properties"].toObject()["position"].toObject();
    anchor = QPointF(position["x"].toDouble(), position["y"].toDouble());
    break;
  }
  QJsonObject fragment{{"nodes", nodes}, {"edges", graph["edges"].toArray()}}; // json-boundary: document paste command payload
  if (graph.contains("links")) { fragment["links"] = graph["links"]; }
  return apply({{"op", "paste"}, {"fragment", fragment},
                {"offset", QJsonObject{{"x", at.x() - anchor.x()}, {"y", at.y() - anchor.y()}}}}); // json-boundary: document paste command payload
}
void EditorWindow::openFocusedHandlePicker() {
  if (readOnly() || !compatiblePicker_) { return; }
  const auto &handle = model_.focusedHandle();
  for (const auto id : model_.allNodeIds()) {
    if (model_.resourceId(id) != model_.focusedNode()) { continue; }
    const auto ports = model_.ports(id, handle.side);
    for (qsizetype i = 0; i < ports.size(); ++i) {
      if (ports[i].toObject()["name"].toString() != handle.name) { continue; }
      if (!canvas_->hasNode(id)) { return; }
      revealNode(model_.focusedNode());
      const auto point = canvas_->mapFromNode(id, canvas_->scene().nodeGeometry().portPosition(id, handle.side, QtNodes::PortIndex(i)));
      compatiblePicker_->openKeyboard(id, handle.side, QtNodes::PortIndex(i), point);
      return;
    }
  }
}
CanvasSurface &EditorWindow::viewportSurface() const { return *canvas_; }

bool EditorWindow::usesMouseNavigation() const { return mouseNavigation(); }

int EditorWindow::dragDistance() const { return QApplication::startDragDistance(); }

void EditorWindow::clearLineageSelection() { lineage_->setSelectedLinkIds({}); }

bool EditorWindow::canvasKeysBlocked() const {
  return QApplication::activePopupWidget() || inlinePresenter_->active() || inlineTitle_->active();
}

void EditorWindow::scheduleViewportRelease(quint64 epoch) {
  const QPointer<EditorWindow> window(this);
  QTimer::singleShot(0, this, [window, epoch] {
    if (window && window->canvas_) { window->canvas_->scene().interaction().finishViewportRelease(epoch, *window); }
  });
}

bool EditorWindow::eventFilter(QObject *object, QEvent *event) {
  // The catalog panel and the canvas column are watched only for these events. The
  // keyboard handling below is for the canvas.
  if (catalogPanel_ && object == catalogPanel_) {
    if (event->type() != QEvent::Show && event->type() != QEvent::Hide) { return false; }
    if (event->type() == QEvent::Show) {
      layoutCatalog();
      // NodeLibrary.tsx focuses its search when the library opens.
      catalogPanel_->setFocus(Qt::OtherFocusReason);
      if (auto *root = catalogPanel_->rootObject()) { QMetaObject::invokeMethod(root, "focusSearch"); }
    } else if (catalogPanel_->hasFocus() || catalogPanel_->isAncestorOf(QApplication::focusWidget())) {
      canvas_->setFocus(Qt::OtherFocusReason);
    }
    schedulePanelChanged();
    return false;
  }
  if (nodeMenu_ && object == nodeMenu_) {
    // A hidden menu returns the keyboard to the canvas.
    if (event->type() == QEvent::Hide && (nodeMenu_->hasFocus() || nodeMenu_->isAncestorOf(QApplication::focusWidget()))) {
      canvas_->setFocus(Qt::OtherFocusReason);
    }
    return false;
  }
  if (dockHost_ && object == dockHost_->centralWidget()) {
    if (event->type() == QEvent::Resize || event->type() == QEvent::Move) {
      layoutCatalog();
      if (nodeMenuVisible()) { placeNodeMenu(nodeMenu_->pos()); }
    }
    return false;
  }
  auto &interaction = canvas_->scene().interaction();
  const auto type = event->type();
  if (object == &canvas_->viewportWidget()) {
    if (type == QEvent::DragEnter || type == QEvent::DragMove || type == QEvent::Drop) {
      auto &drop = *static_cast<QDropEvent *>(event);
      const auto &mime = *drop.mimeData();
      constexpr auto nodeTypeMime = "application/x-nodetool-node-type";
      using canvas::CanvasDropKind;
      const bool nodeType = mime.hasFormat(nodeTypeMime);
      if (nodeType || mime.hasFormat(node_editor::ExampleGallery::DragMime)) {
        const auto kind = nodeType ? CanvasDropKind::NodeType : CanvasDropKind::Example;
        const auto bytes = mime.data(nodeType ? nodeTypeMime : node_editor::ExampleGallery::DragMime);
        const bool accepted = interaction.viewportDrop(kind, bytes, drop.possibleActions(), type == QEvent::Drop,
                                                        canvas_->mapToScene(drop.position().toPoint()), *this);
        if (accepted) { drop.setDropAction(Qt::CopyAction); drop.accept(); }
        else { drop.ignore(); }
        return true;
      }
    }
    if (type == QEvent::Resize) {
      layoutOverlays();
      scheduleViewportSettle();
    }
    if (type == QEvent::NativeGesture) {
      const auto &gesture = *static_cast<QNativeGestureEvent *>(event);
      if (gesture.gestureType() == Qt::EndNativeGesture && canvas_->graphCanvas().zoomSettling()) {
        canvas_->graphCanvas().finishZoomGesture();
        return false;
      }
      if (gesture.gestureType() != Qt::ZoomNativeGesture) { return false; }
      zoomUnderCursor(1.0 + gesture.value());
      return true;
    }
  }
  if (type == QEvent::KeyPress) {
    if (canvas_->quickWidget().quickWindow()->activeFocusItem() != &canvas_->graphCanvas()) { return false; }
    const auto &key = *static_cast<QKeyEvent *>(event);
    const auto &viewport = canvas_->viewportWidget();
    const auto pointer = viewport.mapFromGlobal(QCursor::pos());
    const auto scenePointer = viewport.rect().contains(pointer) ? std::optional{canvas_->mapToScene(pointer)} : std::nullopt;
    if (interaction.viewportKeyPress(key.key(), key.modifiers(), scenePointer, *this, key.isAutoRepeat())) { return true; }
  }
  if (type == QEvent::KeyRelease) {
    if (canvas_->quickWidget().quickWindow()->activeFocusItem() != &canvas_->graphCanvas()) { return false; }
    const auto &key = *static_cast<QKeyEvent *>(event);
    if (interaction.viewportKeyRelease(key.key(), key.modifiers(), *this, key.isAutoRepeat())) { return true; }
  }
  return QMainWindow::eventFilter(object, event);
}
bool EditorWindow::confirmOpen() {
  if (!tabOwner_) { return activeEditor_->confirmOpen(); }
  if (document_.undoStack()->isClean()) {
    return true;
  }
  auto choice = QMessageBox::warning(
      this, tr("Unsaved workflow"),
      tr("Save changes before opening another workflow?"),
      QMessageBox::Save | QMessageBox::Discard | QMessageBox::Cancel);
  if (choice == QMessageBox::Save) {
    if (!session_.serverBound() && !file_.isEmpty()) {
      action("Save");
      return document_.undoStack()->isClean();
    }
    // The daemon/server save answers later, so the open waits for the user to retry.
    session_.save();
    return false;
  }
  return choice == QMessageBox::Discard;
}
void EditorWindow::presentation(const QVariantMap &roles) {
  if (!tabOwner_) { activeEditor_->presentation(roles); return; }
    canvasReducedMotion_ = roles.value("reducedMotion").toBool();
    motionNormalMs_ = roles.value("motionNormal", motionNormalMs_).toInt();
    canvas_->scene().setReducedMotion(canvasReducedMotion_ || instantUpdate_ || scrubbing_);
  auto color = [&](const char *name) {
    return roles.value(name).value<QColor>();
  };
  QFont linkFont(roles.value("sans").toString());
  linkFont.setPixelSize(roles.value("captionSize", node_metrics::fontValue).toInt());
  lineage_->setTheme({color("secondary"), color("primary"), linkFont});
  const auto chromeBg = color("chrome").isValid() ? color("chrome") : color("panel");
  const auto chromeRule = color("chromeDivider").isValid() ? color("chromeDivider") : color("border");
  QPalette palette;
  palette.setColor(QPalette::Window, chromeBg);
  palette.setColor(QPalette::WindowText, color("text"));
  palette.setColor(QPalette::Base, color("canvas"));
  palette.setColor(QPalette::Text, color("text"));
  palette.setColor(QPalette::Button, chromeBg);
  palette.setColor(QPalette::ButtonText, color("text"));
  setPalette(palette);
  const auto css = [](const QColor &c) { return QStringLiteral("rgba(%1,%2,%3,%4)").arg(c.red()).arg(c.green()).arg(c.blue()).arg(c.alphaF()); };
  dockHost_->setStyleSheet(QStringLiteral("QMainWindow::separator { background: %1; width: 1px; height: 1px; }").arg(css(chromeRule)));
  const auto px = [&](const char *name) { return roles.value(name).toInt(); };
  // Menus render through Ui.ContextMenu. The QMenus left are the application
  // menu bar's and the Examples menu, and the native tooltip that
  // Ui.TooltipHost routes to (QToolTip) takes a widget style sheet too.
  setStyleSheet(QStringLiteral("QMenu { background: %1; color: %2; border: %3px solid %4; border-radius: 8px; padding: 4px; font-family: \"%5\"; font-size: 13px; }"
                               "QMenu::item { padding: 6px 24px 6px 12px; border-radius: 6px; }"
                               "QMenu::item:selected { background: %9; }"
                               "QMenu::item:disabled { color: %10; }"
                               "QMenu::separator { height: 1px; background: %4; margin: 4px 0; }"
                               "QToolTip { background: %1; color: %2; border: %3px solid %4; font-family: \"%5\"; font-size: %6px; padding: %7px %8px; }")
                    .arg(css(color("overlay")), css(color("text")), QString::number(px("borderWidth")), css(color("border")), roles.value("sans").toString(),
                         QString::number(px("captionSize")), QString::number(px("spaceXs")), QString::number(px("spaceMd")), css(color("field")))
                    .arg(css(color("secondary"))));
  // The application menu bar belongs to the window that owns the tabs. Where the
  // platform has no global menu bar, it draws above the tab strip in these colors.
  if (tabOwner_) {
    tabOwner_->menuBar()->setStyleSheet(styleSheet() + QStringLiteral(
        "QMenuBar { background: %1; color: %2; font-family: \"%3\"; font-size: 13px; border-bottom: 1px solid %4; }"
        "QMenuBar::item { padding: 4px 10px; background: transparent; border-radius: 6px; }"
        "QMenuBar::item:selected { background: %5; }")
        .arg(css(color("panel")), css(color("text")), roles.value("sans").toString(), css(color("border")), css(color("field"))));
  }
  if (livePanel_) {
    livePanel_->setChromeColors(color("canvas"), chromeRule);
  }
  const auto theme = CanvasTheme::fromRoles(roles);
  canvas_->scene().setTheme(theme);
}
void EditorWindow::layoutCatalog() {
  if (!catalogPanel_ || !dockHost_ || !dockHost_->centralWidget() || !catalogPanel_->rootObject()) { return; }
  const auto area = dockHost_->centralWidget()->geometry();
  const int width = std::min(qCeil(catalogPanel_->rootObject()->implicitWidth()), area.width());
  catalogPanel_->setGeometry(area.left(), area.top(), width, area.height());
  catalogPanel_->raise();
}
void EditorWindow::showOutput() {
  auto *dock = ensureOutputDock();
  if (!dock || !dock->isHidden()) { return; }
  dock->show();
  // Half the window, as the Generations, Workers, Versions and Trace panels open.
  dockHost_->resizeDocks({dock}, {height() / 2}, Qt::Vertical);
}
void EditorWindow::resizeEvent(QResizeEvent *event) {
  if (!tabOwner_) { QMainWindow::resizeEvent(event); return; }
  QMainWindow::resizeEvent(event);
  nodeCatalog_.setWindowHeight(height());
  syncInspector();
}
void EditorWindow::closeEvent(QCloseEvent *event) {
  auto owner = tabOwner_ ? tabOwner_ : this;
  if (owner->activeEditor_) {
    owner->activeEditor_->flushChild();
  }
  const QList<QPointer<EditorWindow>> pending(owner->tabs_.cbegin(), owner->tabs_.cend());
  // Flush and confirm inline children deepest-first before confirming top-level tabs.
  for (int i = pending.size() - 1; i >= 0; --i) {
    const auto &tab = pending[i];
    if (!tab || !tab->inlineChild_) { continue; }
    tab->flushChild();
    if (!tab) { continue; }
    if (!tab->confirmInlineClose()) { event->ignore(); return; }
  }
  for (const auto &tab : pending) {
    if (!tab || tab->inlineChild_) { continue; }
    tab->commitPendingStoryEdits();
    if (!tab->confirmTabClose()) { event->ignore(); return; }
  }
  owner->persistTabs();
  owner->closeLiveSession();
  event->accept();
}

} // namespace nodetool

void nodetool::EditorWindow::setupAction(const QString &name) {
    if (!tabOwner_) {
        activeEditor_->setupAction(name);
        return;
    }
    if (name == "close-guide") {
        guideStarted_ = false;
        guideDismissed_ = true;
        refresh();
        return;
    }
    if (name == "choose") {
        guideStarted_ = true;
        if (auto *catalog = ensureCatalogPanel()) { catalog->show(); }
        refresh();
        return;
    }
    if (name == "starter") {
        if (!emptyCanvas() || readOnly()) {
            return;
        }
        guideStarted_ = true;
        schedulePanelChanged();
        const auto inputMeta = metadataByType_.constFind(QStringLiteral("nodetool.input.StringInput"));
        const auto outputMeta = metadataByType_.constFind(QStringLiteral("nodetool.output.Output"));
        if (inputMeta == metadataByType_.cend() || outputMeta == metadataByType_.cend()) {
            if (auto *catalog = ensureCatalogPanel()) { catalog->show(); }
            message_ = tr("Choose String Input from the node catalog. Connect "
                          "to a server if it is unavailable.");
            schedulePanelChanged();
            return;
        }
        const auto input =
            createNativeNodeTyped(*inputMeta, {-240, 0}, document_.typedGraph().nodes);
        const auto output =
            createNativeNodeTyped(*outputMeta, {240, 0}, document_.typedGraph().nodes);
        apply({{"op", "batch"},
               {"commands",
                QJsonArray{QJsonObject{{"op", "addNode"}, {"node", input.toJson()}}, // json-boundary: document command batch
                           QJsonObject{{"op", "addNode"}, {"node", output.toJson()}}, // json-boundary: document command batch
                           QJsonObject{ // json-boundary: document command batch
                               {"op", "addEdge"},
                               {"edge",
                                QJsonObject{{"id", QUuid::createUuid().toString( // json-boundary: document command batch
                                                       QUuid::Id128)},
                                            {"source", input.id},
                                            {"target", output.id},
                                            {"sourceHandle", "output"},
                                            {"targetHandle", "value"}}}}}}});
        fit();
        return;
    }
    if (name == "runtimes") {
        setup_.showAllRuntimes();
    }
    if (setupDialog_) {
        setupDialog_->show();
        setupDialog_->raise();
        if (name == "templates") {
            setup_.browseTemplates();
        }
        return;
    }
    auto *dialog = new QDialog(this);
    setupDialog_ = dialog;
    dialog->setObjectName("setup-dialog");
    dialog->setWindowTitle(tr("Runtimes and packs"));
    auto *content = createOverlayDialog(dialog, engine_, {{"controller", QVariant::fromValue(&setup_)}},
                                        QUrl("qrc:/qt/qml/NodeTool/NodeEditor/SetupPanel.qml"));
    if (content->rootObject()) {
        connect(content->rootObject(), SIGNAL(closeRequested()), dialog,
                SLOT(close()));
    }
    connect(dialog, &QDialog::finished, &setup_,
            &node_editor::SetupController::cancel);
    showOverlayDialog(dialog, content, this, content->sizeHint());
    if (name == "templates") {
        setup_.browseTemplates();
    } else {
        setup_.refresh();
    }
}

// Projection is coalesced to once per turn. Imperative entry points that read the
// scene in the same turn as a document command project first. QML property
// getters do not, so bindings re-evaluated per command cannot force projection.
void nodetool::EditorWindow::ensureProjected() const {
    if (refreshPending_ && tabOwner_) {
        const_cast<EditorWindow *>(this)->refresh();
    }
}

void nodetool::EditorWindow::requestRefresh() {
    if (refreshPending_) {
        return;
    }
    refreshPending_ = true;
    QTimer::singleShot(0, this, [this] {
        syncPackSetup();
        if (refreshPending_) {
            refresh();
        }
    });
    // The panel flush runs a still pending projection first, so panels follow
    // an edit in the next pass with one emit.
    schedulePanelChanged();
}

QVariantList nodetool::EditorWindow::guideReadiness() const {
    QSet<QString> inputs, outputs;
    for (const auto &box : document_.typedNodes()) {
        const auto &node = box.get();
        if (node.type == QLatin1String("nodetool.input.StringInput")) {
            inputs.insert(node.id);
        }
        if (node.type == QLatin1String("nodetool.output.Output")) {
            outputs.insert(node.id);
        }
    }
    bool connected = false;
    for (const auto &box : document_.typedEdges()) {
        const auto &edge = box.get();
        connected |= inputs.contains(edge.source) &&
                     outputs.contains(edge.target);
    }
    bool completed = false;
    const auto &workflowId = document_.workflowId();
    for (const auto &value : session_.queue()) {
        const auto row = value.toMap();
        completed |= row["workflow_id"].toString() == workflowId &&
                     row["status"] == "completed";
    }
    return {!inputs.isEmpty(), !outputs.isEmpty(), connected,
            !inputs.isEmpty() && !outputs.isEmpty() && !hasUnsavedChanges(),
            completed};
}
