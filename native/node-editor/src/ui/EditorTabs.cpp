#include "EditorWindow.h"
#include "StoryWorkspace.h"
#include "host/EditorHostContext.h"
#include <QJsonDocument> // json-boundary: QSettings tab serialization and HTTP wire codec
#include "document/ChildPorts.h"
#include "EntryMenu.h"
#include <QUrlQuery>
#include <QMessageBox>
#include <QPushButton>
#include <QSettings>
#include <QDockWidget>
#include <QBoxLayout>
#include <QQuickItem>
#include <QQuickWidget>
#include <QShortcut>
#include <QStackedWidget>
#include <QTimer>
#include <QToolTip>
#include <functional>
#include "nodetool/account/qt/ServerToken.h"

namespace nodetool {
EditorWindow *EditorWindow::activeEditor() const {
  return tabOwner_ ? const_cast<EditorWindow *>(this) : activeEditor_;
}
QVariantList EditorWindow::workflowTabs() const {
    const auto owner = tabOwner_ ? tabOwner_ : this;
    QVariantList result;
    for (auto tab : owner->visibleTabs()) {
        const auto title = tab->childParent_
            ? tab->childParent_->workflowName() + " › " + tab->workflowName()
            : tab->workflowName();
        // The web hides the per-run spinner while instant update reruns the graph.
        result.append(QVariantMap{{"title", title},
                                  {"dirty", tab->hasUnsavedChanges()},
                                  {"running", tab->runActive() && !tab->instantUpdate_ && !tab->scrubbing_},
                                  {"renamable", !tab->storySource_ && !tab->childParent_ && !tab->projectWorkflowFile()},
                                  {"kind", tab->storySource_ ? tab->storySource_->kind() : QStringLiteral("workflow")}});
    }
    return result;
}
int EditorWindow::activeTab() const {
    const auto owner = tabOwner_ ? tabOwner_ : this;
    auto host = owner->activeEditor_;
    while (host && host->inlineChild_ && host->childParent_) {
        host = host->childParent_;
    }
    return owner->visibleTabs().indexOf(host);
}
QString EditorWindow::projectKey() const {
    auto root = this;
    while (root->childParent_) {
        root = root->childParent_;
    }
    const auto id = root->session_.serverBound()
        ? root->document_.projectId()
        : QString();
    if (id.isEmpty()) {
        return root->assignedProject_;
    }
    // The web reads the Personal project and the loose bucket as one scope.
    if (id == "default" || id.startsWith("personal:")) {
        return {};
    }
    return id;
}
QString EditorWindow::browserProjectId() const {
    const auto key = projectKey();
    if (!key.isEmpty()) {
        return key;
    }
    if (const auto host = host_.lock(); host && !host->userId().isEmpty()) {
        return QStringLiteral("personal:") + host->userId();
    }
    if (!session_.userId().isEmpty()) {
        return QStringLiteral("personal:") + session_.userId();
    }
    return {};
}
void EditorWindow::syncOpenProject() {
    const auto key = projectKey();
    session_.setOpenProject(key);
    projectFolder_.setProject(key);
    projectFolder_.setDocument(session_.serverBound() ? document_.workflowId() : QString());
    browser_.setScopeProject(browserProjectId());
}
QString EditorWindow::activeProject() const {
    const auto owner = tabOwner_ ? tabOwner_ : this;
    return owner->activeEditor_ ? owner->activeEditor_->projectKey() : QString();
}
QList<EditorWindow *> EditorWindow::visibleTabs() const {
    const auto owner = tabOwner_ ? tabOwner_ : this;
    const auto project = owner->activeProject();
    QList<EditorWindow *> result;
    for (auto tab : owner->tabs_) {
        if (!tab->inlineChild_ && tab->projectKey() == project) {
            result.append(tab);
        }
    }
    return result;
}
QString EditorWindow::projectName() const {
    const auto owner = tabOwner_ ? tabOwner_ : this;
    const auto project = owner->activeProject();
    if (project.isEmpty()) {
        return tr("Personal");
    }
    for (const auto &entry : owner->projects_) {
        if (entry.id == project) {
            return entry.name;
        }
    }
    // An unlisted project takes its active document's name, as on the web.
    auto root = owner->activeEditor_;
    while (root && root->childParent_) {
        root = root->childParent_;
    }
    return root ? root->workflowName() : tr("Project");
}
void EditorWindow::schedulePanelChanged() {
  if (!panelChangePending_) {
    panelChangePending_ = true;
    QMetaObject::invokeMethod(this, &EditorWindow::flushPanelChanged, Qt::QueuedConnection);
  }
  // Panels bound to the owner window follow the active tab in the same pass.
  if (tabOwner_ && tabOwner_->activeEditor_ == this) {
    tabOwner_->setWindowTitle(windowTitle());
    tabOwner_->setWindowModified(isWindowModified());
    tabOwner_->schedulePanelChanged();
  }
}
void EditorWindow::flushPanelChanged() {
  if (!panelChangePending_) return;
  // The session's queued edit notification and a queued projection run first,
  // so that their changes share this emit.
  session_.flushDocumentNotification();
  if (refreshPending_) { refresh(); }
  panelChangePending_ = false;
  emit panelChanged();
}
void EditorWindow::notifyTabs() {
    auto owner = tabOwner_ ? tabOwner_ : this;
    // Every tab hosts a strip, and each model change rebuilds its delegates,
    // which would also end a tab drag in progress.
    const QVariantList signature{owner->workflowTabs(), owner->activeTab(),
                                 owner->canvasStrips(), owner->projectName()};
    if (signature == owner->tabSignature_) {
        return;
    }
    owner->tabSignature_ = signature;
    emit owner->tabsChanged();
    for (auto tab : owner->tabs_) {
        emit tab->tabsChanged();
    }
}
void EditorWindow::newTab() {
  if (tabOwner_) { tabOwner_->newTab(); return; }
  // A new document joins the project on screen, as web creationProjectId does.
  const auto project = activeProject();
  auto tab = new EditorWindow(tabStack_, this);
    tab->assignedProject_ = project;
    tab->syncOpenProject();
    connect(&tab->browser_, &node_editor::WorkflowBrowser::changed, this, [this, tab] {
        harvestProjects(tab->browser_.projects());
    });
    connect(&tab->session_, &node_editor::WorkflowSession::serverChanged, this, [this, tab] {
        const auto account = tab->session_.serverUrl().toString() + '\n' + tab->session_.userId();
        if (account != projectsAccount_) {
            projectsAccount_ = account;
            projects_.clear();
        }
    });
  tab->setWindowFlags(Qt::Widget);
  // Only a top-level window fills its background, and translucent dock dividers
  // would otherwise blend with the outer window.
  tab->setAutoFillBackground(true);
  tabs_.append(tab);
  tabStack_->addWidget(tab);
    // Cards warn about a missing provider key from the account's secrets.
    const auto syncSecrets = [this, tab] { tab->model_.setConfiguredSecrets(packSetup_.configuredKeys(), packSetup_.secretsLoaded(), packSetup_.secretKeys()); };
    connect(&packSetup_, &node_editor::PackSetup::changed, tab, syncSecrets);
    syncSecrets();
    connect(&packSetup_, &node_editor::PackSetup::registryRefreshRequested, tab, [this, tab] {
        if (tab->packOrigin_ == activeEditor_->packOrigin_
            && tab->packToken_ == activeEditor_->packToken_ && tab->packUser_ == activeEditor_->packUser_) {
            tab->session_.loadCatalog();
        }
    });
  tab->setTypedCatalogWithIndex(metadata_, metadataByType_);
  tab->setDarkTheme(tabsDark_);
  if (!tabsOrigin_.isEmpty()) {
    tab->session_.connectToServer(tabsOrigin_, tabsToken_, tabsUser_);
  } else {
    // In local mode a new tab shares the local host another tab opened.
    for (const auto &other : tabs_) {
      if (other == tab || !other->localHost_) { continue; }
      const auto local = other->localHost_;
      tab->localHost_ = local;
      tab->localDetail_ = other->localDetail_;
      tab->bindHost(local);
      emit tab->localHostOpened(local);
      tab->syncPackSetup();
      break;
    }
  }
  connect(&tab->session_, &node_editor::WorkflowSession::saved, tab, [this, tab] {
    const bool close = tab->closeAfterServerSave_ && !tab->hasUnsavedChanges();
    tab->closeAfterServerSave_ = false;
    if (close) {
      QPointer<EditorWindow> target = tab;
      QTimer::singleShot(0, this, [this, target] { if (target) closeSurface(tabs_.indexOf(target)); });
    }
  });
  connect(&tab->session_, &node_editor::WorkflowSession::errorOccurred, tab, [tab] { tab->closeAfterServerSave_ = false; });
  connect(&tab->session_, &node_editor::WorkflowSession::serverChanged, tab, [tab] { tab->closeAfterServerSave_ = false; });
  activateSurface(tabs_.size() - 1);
}
void EditorWindow::openStoryDocument(const QString &kind, const QString &id) {
    if (tabOwner_) { tabOwner_->openStoryDocument(kind, id); return; }
    if (id.isEmpty()) { return; }
    for (int i = 0; i < tabs_.size(); ++i) {
        if (tabs_[i]->storySource_ && tabs_[i]->storySource_->kind() == kind && tabs_[i]->storyId_ == id) {
            activateSurface(i);
            return;
        }
    }
    const auto opener = activeEditor_;
    newTab();
    auto tab = activeEditor_;
    if (!tab || tab == opener) { return; }
    const auto &session = tab->session_;
    const auto initialHost = session.host() ? session.host()
                                            : (session.serverUrl().isEmpty() && opener ? opener->session_.host() : nullptr);
    tab->storyId_ = id;
    tab->storySource_ = new node_editor::StoryDocumentSource(kind, session.serverUrl(), session.userId(), tab); // NOLINT(cppcoreguidelines-owning-memory): owned by Qt parent (tab)
    tab->storySource_->setHost(initialHost);
    // The host opens after the connect, so a load asked for before it runs then.
    connect(&session, &node_editor::WorkflowSession::hostChanged, tab->storySource_, &node_editor::StoryDocumentSource::setHost);
    connect(tab, &EditorWindow::localHostOpened, tab->storySource_, &node_editor::StoryDocumentSource::setHost);
    connect(&session, &node_editor::WorkflowSession::hostFailed, tab->storySource_, &node_editor::StoryDocumentSource::failWaiting);
    tab->storySource_->expectHost(session.hostOpening() || (session.serverUrl().isEmpty() && opener && opener->session_.hostOpening()));
    connect(&session, &node_editor::WorkflowSession::serverChanged, tab->storySource_,
            [source = tab->storySource_, &session] { source->expectHost(!session.serverUrl().isEmpty()); });
    const auto file = kind == "scripts" ? QStringLiteral("qrc:/qt/qml/NodeTool/Script/qml/ScriptDocumentEditor.qml")
                                        : QStringLiteral("qrc:/qt/qml/NodeTool/Storyboard/qml/StoryboardDocumentEditor.qml");
    QVariantMap props{{"controller", QVariant::fromValue<QObject *>(tab->storySource_)}};
    if (kind == QLatin1String("storyboards")) {
        tab->storyMedia_ = new node_editor::StoryboardMediaBrowser(tab); // NOLINT(cppcoreguidelines-owning-memory): parented to tab
        tab->storyRenders_ = new node_editor::StoryboardRenderController(tab); // NOLINT(cppcoreguidelines-owning-memory): parented to tab
        tab->storyMedia_->setHost(initialHost);
        tab->storyRenders_->setHost(initialHost);
        tab->storyRenders_->setStorySource(tab->storySource_);
        tab->storyRenders_->setMediaBrowser(tab->storyMedia_);
        connect(&session, &node_editor::WorkflowSession::hostChanged, tab->storyMedia_, &node_editor::StoryboardMediaBrowser::setHost);
        connect(tab, &EditorWindow::localHostOpened, tab->storyMedia_, &node_editor::StoryboardMediaBrowser::setHost);
        connect(&session, &node_editor::WorkflowSession::hostChanged, tab->storyRenders_, &node_editor::StoryboardRenderController::setHost);
        connect(tab, &EditorWindow::localHostOpened, tab->storyRenders_, &node_editor::StoryboardRenderController::setHost);
        connect(&tab->entities_, &EntitySource::saved, tab->storyMedia_, [media = tab->storyMedia_](const QVariantMap &entity) {
            if (media) { media->invalidate(entity.value(QStringLiteral("id")).toString()); }
        });
        connect(&tab->entities_, &EntitySource::removed, tab->storyMedia_, [media = tab->storyMedia_](const QString &entityId) {
            if (media) { media->invalidate(entityId); }
        });
        props.insert(QStringLiteral("renders"), QVariant::fromValue<QObject *>(tab->storyRenders_));
        props.insert(QStringLiteral("mediaBrowser"), QVariant::fromValue<QObject *>(tab->storyMedia_));
        props.insert(QStringLiteral("entitySource"), QVariant::fromValue<QObject *>(&tab->entities_));
    }
    auto editor = tab->panel(file, props);
    editor->setObjectName("story-document-editor");
    if (auto root = editor->rootObject()) {
        tab->storyEditor_ = root;
        tab->storyWorkspace_ = root->property("workspace").value<QObject *>();
        if (kind == QLatin1String("storyboards")) {
            connect(root, SIGNAL(entityRequested(QString)), tab, SLOT(openEntity(QString)));
            connect(root, SIGNAL(scriptRequested(QString, QString)), tab, SLOT(openScriptFromStoryboard(QString, QString)));
        }
    }
    // The document replaces the canvas column, and the canvas docks hide.
    for (auto dock : tab->dockHost_->findChildren<QDockWidget *>(Qt::FindDirectChildrenOnly)) { dock->hide(); }
    // The canvas column keeps its widgets, because the tab still owns them.
    auto column = tab->dockHost_->centralWidget();
    for (auto child : column->findChildren<QWidget *>(Qt::FindDirectChildrenOnly)) { child->hide(); }
    editor->setParent(column);
    qobject_cast<QBoxLayout *>(column->layout())->addWidget(editor, 1);
    editor->show();
    const auto refresh = [this, tab] { tab->schedulePanelChanged(); notifyTabs(); };
    connect(tab->storySource_, &node_editor::StoryDocumentSource::changed, tab, refresh);
    if (auto drafts = qobject_cast<StoryWorkspace *>(tab->storyWorkspace_)) { connect(drafts, &StoryWorkspace::changed, tab, refresh); }
    if (tab->storyEditor_ && tab->storyEditor_->metaObject()->indexOfSignal("hasPendingEditsChanged()") >= 0) {
        connect(tab->storyEditor_, SIGNAL(hasPendingEditsChanged()), tab, SLOT(schedulePanelChanged()));
        connect(tab->storyEditor_, SIGNAL(hasPendingEditsChanged()), this, SLOT(schedulePanelChanged()));
    }
    if (!tab->storySource_->load(id)) {
        notify(QStringLiteral("warning"), tr("Connect to a server to open this document."));
    }
    notifyTabs();
}
void EditorWindow::activateTab(int index) {
    auto owner = tabOwner_ ? tabOwner_ : this;
    const auto tab = owner->visibleTabs().value(index);
    if (!tab) {
        return;
    }
    auto shown = tab->shownSurface_ ? tab->shownSurface_.data() : tab;
    owner->activateSurface(owner->tabs_.indexOf(shown));
}
bool EditorWindow::closeTab(int index) {
    auto owner = tabOwner_ ? tabOwner_ : this;
    const auto tab = owner->visibleTabs().value(index);
    return tab && closeSurface(owner->tabs_.indexOf(tab));
}
QVariantList EditorWindow::canvasStrips() const {
    auto owner = tabOwner_ ? tabOwner_ : this;
    QList<EditorWindow *> chain;
    auto host = owner->activeEditor_;
    while (host) {
        chain.prepend(host);
        host = host->inlineChild_ ? host->childParent_.data() : nullptr;
    }
    QVariantList strips;
    for (int depth = 0; depth < chain.size(); ++depth) {
        host = chain[depth];
        QVariantList entries;
        entries.append(QVariantMap{{"title", host->inlineChild_ ? host->workflowName() : tr("Workflow")},
                                   {"surface", owner->tabs_.indexOf(host)},
                                   {"host", true},
                                   {"selected", depth == chain.size() - 1}});
        for (auto child : owner->tabs_) {
            if (!child->inlineChild_ || child->childParent_ != host) {
                continue;
            }
            entries.append(QVariantMap{{"title", child->workflowName()},
                                       {"surface", owner->tabs_.indexOf(child)},
                                       {"host", false},
                                       {"selected", chain.value(depth + 1) == child}});
        }
        if (entries.size() > 1) {
            strips.append(QVariantMap{{"entries", entries}, {"depth", depth}});
        }
    }
    return strips;
}
bool EditorWindow::flushChild() {
    bool ok = true;
    if (childWriteTimer_ && childWriteTimer_->isActive()) {
        childWriteTimer_->stop();
        ok = syncChild();
    } else if (hasUnsyncedChildGraph()) {
        ok = syncChild();
    }
    if (inlineChild_ && childParent_) {
        ok = childParent_->flushChild() && ok;
    }
    return ok;
}
bool EditorWindow::hasPendingChildWrite() const {
    for (const auto *level = this; level; level = level->inlineChild_ ? level->childParent_.data() : nullptr) {
        if ((level->childWriteTimer_ && level->childWriteTimer_->isActive()) || level->hasUnsyncedChildGraph()) {
            return true;
        }
    }
    return false;
}
bool EditorWindow::hasUnsyncedChildGraph() const {
    if (!inlineChild_ || !childParent_) {
        return false;
    }
    if (childParentEpoch_ != childParent_->documentEpoch_) {
        return false;
    }
    return document_.typedGraph() != syncedChildGraph_;
}
void EditorWindow::commitPendingStoryEdits() {
    if (storyEditor_ && storyEditor_->metaObject()->indexOfMethod("commitPendingEdits()") >= 0) {
        QMetaObject::invokeMethod(storyEditor_, "commitPendingEdits", Qt::DirectConnection);
    }
}
QList<QPointer<EditorWindow>> EditorWindow::inlineDescendantsOf(const EditorWindow *root) const {
    QList<QPointer<EditorWindow>> descendants;
    if (!root) {
        return descendants;
    }
    // Iterate in reverse tab order so deeper inline children appear before their parents.
    for (int i = tabs_.size() - 1; i >= 0; --i) {
        EditorWindow *candidate = tabs_[i];
        if (!candidate || !candidate->inlineChild_) {
            continue;
        }
        for (const EditorWindow *ancestor = candidate->childParent_.data(); ancestor;
             ancestor = ancestor->inlineChild_ ? ancestor->childParent_.data() : nullptr) {
            if (ancestor == root) {
                descendants.append(candidate);
                break;
            }
        }
    }
    return descendants;
}
bool EditorWindow::confirmInlineClose() {
    if (discardApproved_ || !inlineChild_) {
        return true;
    }
    while (hasUnsyncedChildGraph() && !flushChild()) {
        if (tabOwner_) {
            tabOwner_->activateSurfaceForConflict(tabOwner_->tabs_.indexOf(this));
        }
        const QString detail = message_.isEmpty()
            ? tr("The last changes to this subgraph could not be synchronized with its parent workflow. "
                 "Closing now loses them.")
            : tr("The last changes to this subgraph could not be synchronized with its parent workflow (%1). "
                 "Closing now loses them.").arg(message_);
        QMessageBox box(QMessageBox::Warning, tr("Subgraph changes not synchronized"), detail,
                        QMessageBox::NoButton, this);
        const auto retry = box.addButton(tr("Try Again"), QMessageBox::AcceptRole);
        const auto exportFile = box.addButton(tr("Save a Copy…"), QMessageBox::ActionRole);
        const auto discard = box.addButton(tr("Close Without Them"), QMessageBox::DestructiveRole);
        box.addButton(QMessageBox::Cancel);
        box.setDefaultButton(retry);
        box.exec();
        if (box.clickedButton() == discard) {
            return true;
        }
        if (box.clickedButton() == exportFile) {
            saveLocalCopyAs();
            return false;
        }
        if (box.clickedButton() != retry) {
            return false;
        }
    }
    return true;
}
void EditorWindow::documentHistory(bool redo) {
    if (!tabOwner_) {
        activeEditor_->documentHistory(redo);
        return;
    }
    const auto name = redo ? QStringLiteral("Redo") : QStringLiteral("Undo");
    if (!inlineChild_ || !childParent_) {
        action(name);
        return;
    }
    if (!flushChild()) {
        return;
    }
    workflowHost()->action(name);
    reloadChildChain();
}
void EditorWindow::reloadChildChain() {
    if (hasUnsyncedChildGraph()) {
        return;
    }
    QList<EditorWindow *> chain;
    for (auto *level = this; level->inlineChild_ && level->childParent_; level = level->childParent_) {
        chain.prepend(level);
    }
    bool parentReloaded = false;
    for (auto *level : chain) {
        if (level->hasUnsyncedChildGraph()) {
            return;
        }
        auto *parent = level->childParent_.data();
        if (parentReloaded) {
            // The parent's load started a new document epoch. Its open surfaces
            // follow it and rebuild from the stored graph when shown.
            for (auto *tab : tabOwner_->tabs_) {
                if (tab->childParent_ == parent) {
                    tab->childParentEpoch_ = parent->documentEpoch_;
                }
            }
        }
        if (level->childParentEpoch_ != parent->documentEpoch_) {
            return;
        }
        const auto node = parent->document_.typedNode(level->childNode_);
        if (!node) {
            // The history step removed the subgraph node, so its surface closes
            // only when this surface has no unsynchronized edits to preserve.
            closeSurface(tabOwner_->tabs_.indexOf(this));
            return;
        }
        const auto stored = node_editor::childGraph(*node);
        parentReloaded = stored != level->syncedChildGraph_;
        if (!parentReloaded) {
            continue;
        }
        if (level == this) {
            closeChildSurfaces();
        }
        auto snapshot = level->document_.typedSnapshot();
        snapshot.graph = node_editor::schema::Nullable<node_editor::schema::Box<node_editor::schema::Graph>>{
            node_editor::schema::Box<node_editor::schema::Graph>{stored}};
        level->childSyncing_ = true;
        (void)level->document_.loadTyped(snapshot);
        level->childSyncing_ = false;
        level->syncedChildGraph_ = stored;
    }
    schedulePanelChanged();
}
void EditorWindow::closeChildSurfaces() {
    if (!tabOwner_) {
        return;
    }
    auto owner = tabOwner_;
    for (int i = owner->tabs_.size() - 1; i >= 0; --i) {
        if (owner->tabs_[i]->inlineChild_ && owner->tabs_[i]->childParent_ == this) {
            owner->closeSurface(i);
        }
    }
}
void EditorWindow::activateSurfaceForConflict(int index) {
    if (tabOwner_) {
        tabOwner_->activateSurfaceForConflict(index);
        return;
    }
    if (index < 0 || index >= tabs_.size() ||
        (activeEditor_ == tabs_[index] && tabStack_->currentWidget() == activeEditor_)) {
        return;
    }
    if (activeEditor_) {
        activeEditor_->invalidateGesture();
        emit activeEditor_->documentEpochChanged();
    }
    auto target = tabs_[index];
    activeEditor_ = target;
    auto host = target;
    while (host->inlineChild_ && host->childParent_) {
        host = host->childParent_;
    }
    host->shownSurface_ = target;
    projectActive_.insert(host->projectKey(), host);
    target->syncPackSetup();
    packSetup_.activeEditorChanged();
    if (engine_) { node_editor::EditorHostContext::setHost(*engine_, target->currentHost()); }
    tabStack_->setCurrentWidget(activeEditor_);
    QToolTip::hideText();
    setWindowTitle(activeEditor_->windowTitle());
    setWindowModified(activeEditor_->isWindowModified());
    notifyTabs();
    schedulePanelChanged();
    emit mediaChanged();
    emit zoomChanged();
    emit catalogChanged();
}
void EditorWindow::activateSurface(int index) {
    if (tabOwner_) {
        tabOwner_->activateSurface(index);
        return;
    }
    if (index < 0 || index >= tabs_.size() ||
        (activeEditor_ == tabs_[index] && tabStack_->currentWidget() == activeEditor_)) {
        return;
    }
    if (activeEditor_) {
        if (!activeEditor_->flushChild()) {
            activeEditor_->schedulePanelChanged();
        }
        // A tab switch cancels editable drafts, but retains its graph and view.
        activeEditor_->invalidateGesture();
        emit activeEditor_->documentEpochChanged();
    }
    auto target = tabs_[index];
    const bool preserveTarget = target->hasUnsyncedChildGraph();
    if (!preserveTarget && target->childParent_ && target->childParentEpoch_ == target->childParent_->documentEpoch_) {
        const auto parentNode = target->childParent_->document_.typedNode(target->childNode_);
        if (parentNode) {
            const auto stored = node_editor::childGraph(*parentNode);
            if (stored != target->syncedChildGraph_) {
                target->closeChildSurfaces();
                auto snapshot = target->document_.typedSnapshot();
                snapshot.graph = node_editor::schema::Nullable<node_editor::schema::Box<node_editor::schema::Graph>>{
                    node_editor::schema::Box<node_editor::schema::Graph>{stored}};
                target->childSyncing_ = true;
                (void)target->document_.loadTyped(snapshot);
                target->childSyncing_ = false;
                target->syncedChildGraph_ = stored;
            }
        }
    }
    if (!preserveTarget && target->inlineChild_ && target->childParent_ &&
        !target->childParent_->document_.typedNode(target->childNode_)) {
        closeSurface(index);
        return;
    }
    activeEditor_ = target;
    auto host = target;
    while (host->inlineChild_ && host->childParent_) {
        host = host->childParent_;
    }
    host->shownSurface_ = target;
    projectActive_.insert(host->projectKey(), host);
    target->syncPackSetup();
    packSetup_.activeEditorChanged();
    if (engine_) { node_editor::EditorHostContext::setHost(*engine_, target->currentHost()); }
    tabStack_->setCurrentWidget(activeEditor_);
    // The previous strip's hover tooltip belongs to a hidden tab.
    QToolTip::hideText();
    setWindowTitle(activeEditor_->windowTitle());
    setWindowModified(activeEditor_->isWindowModified());
    notifyTabs();
    schedulePanelChanged();
    emit mediaChanged();
    emit zoomChanged();
    emit catalogChanged();
}
bool EditorWindow::confirmTabClose(bool closeAfterSave) {
    if (discardApproved_) {
        return true;
    }
    if (inlineChild_) {
        return confirmInlineClose();
    }
    commitPendingStoryEdits();
    if (childParent_ &&
        node_editor::childGraphKey(childParent_->document_.node(childNode_)) == "graph" &&
        document_.graph() == node_editor::childGraph(childParent_->document_.node(childNode_))) {
        return true;
    }
    // A cloud workflow keeps its edits in the local drafts. The close waits
    // for the last one to be written, and asks when it can't be.
    while (cloud_ && !cloud_->writeLocally()) {
        tabOwner_->activateSurface(tabOwner_->tabs_.indexOf(this));
        QMessageBox box(QMessageBox::Warning, tr("Changes not saved on this computer"),
                        tr("The last changes to this workflow could not be written on this computer, so they are "
                           "not sent to the cloud yet. Closing now loses them."),
                        QMessageBox::NoButton, this);
        const auto retry = box.addButton(tr("Try Again"), QMessageBox::AcceptRole);
        const auto exportFile = box.addButton(tr("Save a Copy…"), QMessageBox::ActionRole);
        const auto discard = box.addButton(tr("Close Without Them"), QMessageBox::DestructiveRole);
        box.addButton(QMessageBox::Cancel);
        box.setDefaultButton(retry);
        box.exec();
        if (box.clickedButton() == discard) {
            return true;
        }
        if (box.clickedButton() == exportFile) {
            saveLocalCopyAs();
            return false;
        }
        if (box.clickedButton() != retry) {
            return false;
        }
    }
    if (!hasUnsavedChanges()) {
        return true;
    }
    tabOwner_->activateSurface(tabOwner_->tabs_.indexOf(this));
    const auto title = !storySource_ ? tr("Unsaved workflow")
        : storySource_->kind() == "scripts" ? tr("Unsaved script") : tr("Unsaved storyboard");
    const auto choice = QMessageBox::warning(
        this, title, tr("Save changes before closing?"),
        QMessageBox::Save | QMessageBox::Discard | QMessageBox::Cancel, QMessageBox::Cancel);
    if (choice == QMessageBox::Discard) {
        return true;
    }
    if (choice != QMessageBox::Save) {
        return false;
    }
    if (storyEditor_ && storyEditor_->metaObject()->indexOfMethod("savePendingEdits()") >= 0) {
        // The save (or guarded Markdown apply/retry) confirms later, so the tab stays open with the draft.
        QMetaObject::invokeMethod(storyEditor_, "savePendingEdits", Qt::DirectConnection);
        return false;
    }
    if (storyWorkspace_) {
        // The save confirms later, so the tab stays open with the draft.
        QMetaObject::invokeMethod(storyWorkspace_, "save");
        return false;
    }
    if (!session_.serverBound() && !file_.isEmpty()) {
        action("Save");
        return !hasUnsavedChanges();
    }
    closeAfterServerSave_ = closeAfterSave;
    session_.save();
    return false;
}
bool EditorWindow::closeSurface(int index) {
    if (tabOwner_) {
        auto owner = tabOwner_;
        QPointer<EditorWindow> target = owner->tabs_.value(index);
        QTimer::singleShot(0, owner, [owner, target] {
            if (target) {
                owner->closeSurface(owner->tabs_.indexOf(target));
            }
        });
        return true;
    }
    if (index < 0 || index >= tabs_.size()) {
        return false;
    }
    QPointer<EditorWindow> tab = tabs_[index];
    if (!tab) {
        return true;
    }
    if (activeEditor_) {
        activeEditor_->flushChild();
    }
    if (!tab) {
        return true;
    }
    // Flush and confirm inline descendants deepest-first so unsynchronized subgraph
    // edits are written to their parent before confirming the parent close, and
    // failed syncs block closure instead of silently discarding edits.
    const auto descendants = inlineDescendantsOf(tab);
    QList<QPointer<EditorWindow>> approvedDescendants;
    for (const auto &desc : descendants) {
        if (!desc) {
            continue;
        }
        desc->flushChild();
        if (!desc) {
            continue;
        }
        if (!desc->confirmInlineClose()) {
            for (const auto &approved : approvedDescendants) {
                if (approved) {
                    approved->discardApproved_ = false;
                }
            }
            return false;
        }
        if (desc && desc->hasUnsyncedChildGraph()) {
            desc->discardApproved_ = true;
            approvedDescendants.append(desc);
        }
    }
    if (tab->inlineChild_) {
        tab->flushChild();
    }
    if (!tab) {
        return true;
    }
    if (!tab->confirmTabClose(true)) {
        for (const auto &approved : approvedDescendants) {
            if (approved) {
                approved->discardApproved_ = false;
            }
        }
        return false;
    }
    if (!tab || tabs_.indexOf(tab) < 0) {
        return true;
    }
    // Close inline descendants after synchronization or explicit discard approval.
    QList<QPointer<EditorWindow>> inlineChildren;
    for (int i = tabs_.size() - 1; i >= 0; --i) {
        if (const auto child = tabs_[i]; child && child->childParent_ == tab && child->inlineChild_) {
            inlineChildren.append(child);
        }
    }
    for (const auto &child : inlineChildren) {
        if (!child) {
            continue;
        }
        const int childIndex = tabs_.indexOf(child);
        if (childIndex < 0) {
            continue;
        }
        if (!closeSurface(childIndex)) {
            return false;
        }
    }
    if (!tab) {
        return true;
    }
    const int position = tabs_.indexOf(tab);
    if (position < 0) {
        return true;
    }
    QPointer<EditorWindow> fallback = tab->inlineChild_ ? tab->childParent_ : nullptr;
    if (fallback) {
        for (int i = position + 1; i < tabs_.size(); ++i) {
            if (tabs_[i]->inlineChild_ && tabs_[i]->childParent_ == tab->childParent_) {
                fallback = tabs_[i];
                break;
            }
        }
        if (fallback == tab->childParent_) {
            for (int i = position - 1; i >= 0; --i) {
                if (tabs_[i]->inlineChild_ && tabs_[i]->childParent_ == tab->childParent_) {
                    fallback = tabs_[i];
                    break;
                }
            }
        }
    }
    // The web activates the visible neighbour, right before left.
    QPointer<EditorWindow> neighbour;
    if (!tab->inlineChild_) {
        const auto visible = visibleTabs();
        const auto at = visible.indexOf(tab);
        if (at >= 0) {
            neighbour = visible.value(at + 1, visible.value(at - 1));
        }
        if (neighbour && neighbour->shownSurface_) {
            neighbour = neighbour->shownSurface_;
        }
    }
    index = tabs_.indexOf(tab);
    if (index < 0) {
        return true;
    }
    const bool wasActive = activeEditor_ == tab;
    // Keep the shared local/daemon host alive when replacing the last tab so
    // closing the last tab (or Close All Tabs) never drops the daemon session.
    const auto savedLocalHost = tabs_.size() == 1 ? tab->localHost_ : nullptr;
    const auto savedLocalDetail = tabs_.size() == 1 ? tab->localDetail_ : QString{};
    tabs_.removeAt(index);
    tabStack_->removeWidget(tab);
    if (wasActive) {
        activeEditor_ = nullptr;
    }
    // native-rules #2: naked delete on a Qt child that also has a parent or scene owner
    delete tab.data(); // NOLINT(cppcoreguidelines-owning-memory): detached from tabStack_, synchronous teardown required
    if (tabs_.isEmpty()) {
        newTab();
        if (savedLocalHost && activeEditor_ && !activeEditor_->localHost_) {
            activeEditor_->localHost_ = savedLocalHost;
            activeEditor_->localDetail_ = savedLocalDetail;
            activeEditor_->bindHost(savedLocalHost);
            activeEditor_->syncChrome();
            emit activeEditor_->localHostOpened(savedLocalHost);
            activeEditor_->syncPackSetup();
        }
    } else if (wasActive) {
        const auto next = fallback ? fallback : neighbour;
        const int nextIndex = next ? tabs_.indexOf(next) : -1;
        activateSurface(nextIndex >= 0 ? nextIndex : qMin(index, int(tabs_.size()) - 1));
    } else {
        notifyTabs();
    }
    return true;
}
void EditorWindow::persistTabs() const {
    if (tabOwner_) {
        tabOwner_->persistTabs();
        return;
    }
    QJsonArray entries; // json-boundary: QSettings tab persistence codec
    auto active = activeEditor_;
    while (active && active->childParent_) {
        active = active->childParent_;
    }
    int activeEntry = 0;
    for (auto tab : tabs_) {
        if (tab->childParent_) {
            continue;
        }
        if (tab == active) {
            activeEntry = entries.size();
        }
        // A cloud tab reopens from its server under the same account, never
        // as a workflow of the local server. Its drafts stay on that server.
        QJsonObject entry; // json-boundary: QSettings tab persistence codec
        if (!tab->cloudId_.isEmpty()) {
            entry = QJsonObject{{"cloud", tab->cloudId_}, // json-boundary: QSettings tab persistence codec
                                {"cloudServer", tab->cloudOrigin_},
                                {"role", tab->cloudRole_},
                                {"origin", tab->session_.serverUrl().toString()},
                                {"project", tab->projectKey()}};
        } else {
            entry = QJsonObject{{"file", tab->file_}, // json-boundary: QSettings tab persistence codec
                                {"workflow", tab->session_.serverBound()
                                                 ? tab->session_.workflow()["id"].toString()
                                                 : tab->requestedWorkflow_},
                                {"origin", tab->session_.serverUrl().toString()},
                                {"project", tab->projectKey()}};
        }
        // Written on every record, so a record without it is from a launch
        // before the key existed.
        entry["bundled"] = !bundledServer_.isEmpty() && tab->session_.serverUrl() == bundledServer_;
        entries.append(entry);
    }
    QSettings settings;
    settings.setValue("workflowTabs/documents",
                      QJsonDocument(entries).toJson(QJsonDocument::Compact)); // json-boundary: QSettings tab persistence codec
    settings.setValue("workflowTabs/active", activeEntry);
}
void EditorWindow::setBundledServer(const QUrl &url) {
    if (tabOwner_) {
        tabOwner_->setBundledServer(url);
        return;
    }
    bundledServer_ = url;
}
namespace {
// Whether a saved tab was connected to the bundled server, as the record's
// "bundled" key says. A record saved before the key existed names only an
// origin, and a loopback port says nothing about who started the server
// there, so it stays on the URL it names (review F54).
bool usedBundledServer(const QJsonObject &entry) { // json-boundary: QSettings tab persistence decode
    return entry["bundled"].toBool(false);
}
}  // namespace
EditorWindow::SavedTabServers EditorWindow::savedTabServers() {
    const auto entries =
        QJsonDocument::fromJson(QSettings().value("workflowTabs/documents").toByteArray()).array(); // json-boundary: QSettings tab persistence decode
    SavedTabServers servers;
    for (const auto &value : entries) {
        const auto entry = value.toObject();
        if (entry["origin"].toString().isEmpty()) {
            continue;
        }
        if (usedBundledServer(entry)) {
            servers.bundled = true;
        } else {
            servers.own = true;
        }
    }
    return servers;
}
void EditorWindow::restoreTabs(bool localOnly) {
    if (tabOwner_) {
        tabOwner_->restoreTabs(localOnly);
        return;
    }
    QSettings settings;
    const auto entries =
        QJsonDocument::fromJson(settings.value("workflowTabs/documents").toByteArray()).array(); // json-boundary: QSettings tab persistence decode
    if (entries.isEmpty()) {
        return;
    }
    QList<EditorWindow *> restored;
    for (int i = 0; i < entries.size(); ++i) {
        if (i)
            newTab();
        auto tab = activeEditor_;
        restored.append(tab);
        const auto entry = entries[i].toObject();
        tab->assignedProject_ = entry["project"].toString();
        tab->syncOpenProject();
        const auto path = entry["file"].toString();
        const auto id = entry["workflow"].toString();
        const auto cloudId = entry["cloud"].toString();
        // A tab of the bundled server reconnects to this launch's port, not
        // the port the last launch had.
        const QUrl origin = usedBundledServer(entry) && !bundledServer_.isEmpty()
                                ? bundledServer_
                                : QUrl(entry["origin"].toString());
        if (!cloudId.isEmpty()) {
            tab->restoreCloudDocument(origin, entry["cloudServer"].toString(), cloudId, entry["role"].toString());
        } else if (!path.isEmpty())
            tab->openFile(path);
        else if (!id.isEmpty()) {
            if (!localOnly && !origin.isEmpty()) {
                tab->session_.connectToServer(origin, qEnvironmentVariable("NODETOOL_TOKEN"));
            } else if (localOnly) {
                tab->session_.expectLocalHost();
            }
            tab->requestedWorkflow_ = id;
            tab->session_.openWorkflow(id);
        }
    }
    const auto active = restored.value(settings.value("workflowTabs/active", 0).toInt(), restored.first());
    activateSurface(tabs_.indexOf(active));
    notifyTabs();
}
QQuickWidget *EditorWindow::tabBarWidget() const {
    for (auto widget : findChildren<QQuickWidget *>()) {
        if (widget->source().fileName() == "TabBar.qml") {
            return widget;
        }
    }
    return nullptr;
}
void EditorWindow::dropTab(int source, int target, bool after) {
    auto owner = tabOwner_ ? tabOwner_ : this;
    const auto visible = owner->visibleTabs();
    if (source < 0 || target < 0 || source >= visible.size() || target >= visible.size() || source == target) {
        return;
    }
    // Tabs of other projects keep their places, as web gatherProjectTabs does.
    const auto moved = visible[source];
    owner->tabs_.removeOne(moved);
    owner->tabs_.insert(owner->tabs_.indexOf(visible[target]) + (after ? 1 : 0), moved);
    owner->notifyTabs();
    // The web store persists every reorder, so a restart restores the order.
    owner->persistTabs();
}
void EditorWindow::showTabMenu(int index, const QPointF &global) {
    auto owner = tabOwner_ ? tabOwner_ : this;
    QPointer<EditorWindow> target = owner->visibleTabs().value(index);
    if (!target) {
        return;
    }
    // The menu belongs to a tab that a choice may close, so choices run later.
    // web/src/components/workspace/WorkspaceTabItem.tsx lists these entries.
    MenuBuilder menu;
    if (!target->childParent_) {
        menu.item("rename", tr("Rename"), {}, [owner, target] {
            if (!target) {
                return;
            }
            auto shown = target->shownSurface_ ? target->shownSurface_.data() : target.data();
            owner->activateSurface(owner->tabs_.indexOf(shown));
            auto surface = owner->activeEditor_;
            if (auto bar = surface->tabBarWidget()) {
                bar->setFocus(Qt::OtherFocusReason);
            }
            surface->documentTabs_.beginRename(owner->visibleTabs().indexOf(target));
        });
    }
    menu.item("close", tr("Close tab"), {}, [owner, target] {
        if (target) {
            owner->closeSurface(owner->tabs_.indexOf(target));
        }
    });
    menu.item("close-others", tr("Close other tabs"), {}, [owner, target] {
        if (target) {
            owner->closeOtherTabs(owner->visibleTabs().indexOf(target));
        }
    });
    menu.item("close-all", tr("Close all tabs"), {}, [owner] { owner->closeAllTabs(); });
    EntryMenuRequest request;
    request.kind = "workflow-tab-menu";
    request.global = global.toPoint();
    request.entries = menu.entries();
    request.actions = menu.actions();
    request.guardDocument = false;
    request.deferChoice = true;
    // The owner window only stacks tabs and has no engine or scene, so a tab hosts the menu.
    if (auto host = tabOwner_ ? this : owner->activeEditor_) {
        host->showEntryMenu(request);
    }
}
void EditorWindow::closeOtherTabs(int index) {
    auto owner = tabOwner_ ? tabOwner_ : this;
    auto targets = owner->visibleTabs();
    const auto keep = targets.value(index);
    if (!keep) {
        return;
    }
    targets.removeOne(keep);
    owner->closeTabs(targets, keep);
}
void EditorWindow::closeAllTabs() {
    auto owner = tabOwner_ ? tabOwner_ : this;
    QList<EditorWindow *> targets;
    for (auto tab : owner->tabs_) {
        if (!tab->inlineChild_) {
            targets.append(tab);
        }
    }
    owner->closeTabs(targets, nullptr);
}
void EditorWindow::closeTabs(const QList<EditorWindow *> &targets, EditorWindow *keep) {
    const QList<QPointer<EditorWindow>> pending(targets.cbegin(), targets.cend());
    QPointer<EditorWindow> kept = keep;
    if (activeEditor_) {
        activeEditor_->flushChild();
    }
    QList<QPointer<EditorWindow>> approvedInline;
    for (const auto &tab : pending) {
        if (!tab) {
            continue;
        }
        for (const auto &desc : inlineDescendantsOf(tab)) {
            if (!desc) {
                continue;
            }
            desc->flushChild();
            if (!desc) {
                continue;
            }
            if (!desc->confirmInlineClose()) {
                for (const auto &approved : approvedInline) {
                    if (approved) {
                        approved->discardApproved_ = false;
                    }
                }
                return;
            }
            if (desc && desc->hasUnsyncedChildGraph()) {
                desc->discardApproved_ = true;
                approvedInline.append(desc);
            }
        }
        tab->commitPendingStoryEdits();
    }
    // The web asks about every unsaved document before it closes any of them.
    QList<EditorWindow *> approved;
    for (const auto &tab : pending) {
        if (!tab || !tab->hasUnsavedChanges()) {
            continue;
        }
        if (!tab->confirmTabClose(true)) {
            for (const auto &inlineTab : approvedInline) {
                if (inlineTab) {
                    inlineTab->discardApproved_ = false;
                }
            }
            return;
        }
        if (tab) {
            approved.append(tab);
        }
    }
    if (kept) {
        activateSurface(tabs_.indexOf(kept->shownSurface_ ? kept->shownSurface_.data() : kept.data()));
    }
    for (const auto &tab : pending) {
        if (!tab) {
            continue;
        }
        // A document that changed after the question was not approved.
        tab->discardApproved_ = approved.contains(tab.data());
        const auto closed = closeSurface(tabs_.indexOf(tab));
        if (tab) {
            tab->discardApproved_ = false;
        }
        if (!closed) {
            return;
        }
    }
}
void EditorWindow::renameTab(int index, const QString &name) {
    auto owner = tabOwner_ ? tabOwner_ : this;
    const auto target = owner->visibleTabs().value(index);
    const auto trimmed = name.trimmed();
    // A project folder's workflow file is named by its file name, which a rename would move.
    if (!target || target->childParent_ || target->projectWorkflowFile() || trimmed.isEmpty() || trimmed == target->workflowName()) {
        return;
    }
    // A viewer's cloud workflow cannot be renamed. An editor's rename below
    // changes the document, whose next draft carries the name to the cloud.
    if (target->cloud_ && target->cloud_->readOnly()) {
        return;
    }
    if (target->session_.serverBound()) {
        target->versions_.saveMetadata({{"name", trimmed}});
        target->schedulePanelChanged();
        return;
    }
    auto workflow = target->document_.snapshot();
    workflow.insert("name", trimmed);
    target->document_.reconcileMetadata(workflow);
    if (!target->file_.isEmpty()) {
        (void)target->saveFile(target->file_);
    }
    target->schedulePanelChanged();
}
void EditorWindow::showTabToolTip(const QString &text, const QPointF &global) {
    if (text.isEmpty()) {
        QToolTip::hideText();
        return;
    }
    // A hover that began in a strip that is now hidden shows nothing.
    if (tabOwner_ && tabOwner_->activeEditor_ != this) {
        return;
    }
    QToolTip::showText(global.toPoint(), text, this);
}
void EditorWindow::setTabStripOffset(qreal offset) {
    // Only the shown strip scrolls. Hidden strips keep stale widths.
    if (tabOwner_ && tabOwner_->activeEditor_ != this) {
        return;
    }
    auto owner = tabOwner_ ? tabOwner_ : this;
    owner->tabStripOffset_ = offset;
    for (auto tab : owner->tabs_) {
        tab->documentTabs_.setStripOffset(offset);
    }
}
void EditorWindow::syncDocumentTabs() {
    documentTabs_.setTabs(workflowTabs(), activeTab(), projectName(), canvasStrips());
    documentTabs_.setStripOffset(tabStripOffset());
}
qreal EditorWindow::tabStripOffset() const {
    return (tabOwner_ ? tabOwner_ : this)->tabStripOffset_;
}
void EditorWindow::selectAdjacentTab(int step) {
    const auto count = visibleTabs().size();
    if (count == 0) {
        return;
    }
    // web/src/hooks/useNodeEditorShortcuts.ts wraps at either end.
    const auto current = activeTab();
    if (step < 0) {
        activateTab(current <= 0 ? count - 1 : current - 1);
    } else {
        activateTab(current >= count - 1 ? 0 : current + 1);
    }
}
void EditorWindow::installTabShortcuts() {
    const auto bind = [this](const QString &keys, const std::function<void()> &work) {
        auto shortcut = new QShortcut(QKeySequence(keys), this);
        shortcut->setContext(Qt::WindowShortcut);
        connect(shortcut, &QShortcut::activated, this, work);
    };
    // web/src/config/shortcuts.ts: switchToTab1-9. The application menu holds
    // prevTab, nextTab, newWorkflow and closeWorkflow, because a second binding of
    // the same keys would make both ambiguous.
    for (int n = 1; n <= 9; ++n) {
        bind(QString("Ctrl+%1").arg(n), [this, n] { activateTab(n - 1); });
    }
    // web/src/components/menus/CommandMenuHost.tsx: Cmd+K (macOS) / Ctrl+K opens
    // or closes the command menu from any focused surface in the window.
    bind(QStringLiteral("Ctrl+K"), [this] {
        if (auto *editor = activeEditor()) {
            editor->userAction(QStringLiteral("Command menu"));
        }
    });
}
void EditorWindow::harvestProjects(const QVariantList &projects) {
    QVector<ProjectSummary> named;
    for (const auto &value : projects) {
        const auto row = value.toMap();
        const auto id = row["id"].toString();
        if (id.isEmpty() || id == "default" || id.startsWith("personal:") || row["isPersonal"].toBool()) {
            continue;
        }
        named.append(ProjectSummary{id, row["name"].toString()});
    }
    if (named.isEmpty() || named == projects_) {
        return;
    }
    projects_ = std::move(named);
    notifyTabs();
    populateProjectMenu();
}
void EditorWindow::showProjectMenu(const QPointF &global) {
    auto owner = tabOwner_ ? tabOwner_ : this;
    EntryMenuRequest request;
    request.kind = "project-menu";
    request.global = global.toPoint();
    request.entries = owner->projectEntries();
    request.guardDocument = false;
    request.deferChoice = true;
    request.choose = [owner = QPointer<EditorWindow>(owner)](const QString &id) {
        if (owner) {
            owner->selectProject(id.mid(QString("project:").size()));
        }
    };
    auto host = tabOwner_ ? this : owner->activeEditor_;
    if (!host) {
        return;
    }
    owner->projectMenu_ = host->showEntryMenu(request);
    auto active = owner->activeEditor_;
    if (active && (!active->session_.serverUrl().isEmpty() || active->host_.lock())) {
        active->browser_.loadProjects();
    }
}
void EditorWindow::showNewTabMenu(const QPointF &global) {
    auto owner = tabOwner_ ? tabOwner_ : this;
    auto host = tabOwner_ ? this : owner->activeEditor_;
    if (!host) {
        return;
    }
    EntryMenuRequest request;
    request.kind = "new-tab-menu";
    request.global = global.toPoint();
    request.entries = {QVariantMap{{"id", "new-workflow"}, {"label", tr("New Workflow")}},
                       QVariantMap{{"id", "new-comfy-workflow"}, {"label", tr("New Comfy Workflow")},
                                   {"enabled", owner->comfyBackend()->configured()}}};
    request.guardDocument = false;
    request.deferChoice = true;
    request.choose = [owner = QPointer<EditorWindow>(owner)](const QString &id) {
        if (!owner) {
            return;
        }
        if (id == QLatin1String("new-comfy-workflow")) {
            owner->newComfyWorkflow();
        } else {
            owner->newTab();
        }
    };
    host->showEntryMenu(request);
}
// Personal comes first, then the named projects and any project with an
// open document, as in web/src/components/projects/ProjectSelector.tsx.
QVariantList EditorWindow::projectEntries() const {
    QStringList keys{QString()};
    QHash<QString, QString> names;
    for (const auto &row : projects_) {
        keys.append(row.id);
        names.insert(row.id, row.name);
    }
    for (auto tab : tabs_) {
        const auto key = tab->projectKey();
        if (tab->inlineChild_ || keys.contains(key)) {
            continue;
        }
        keys.append(key);
        names.insert(key, tab->workflowName());
    }
    const auto active = activeProject();
    QVariantList entries;
    for (const auto &key : keys) {
        entries.append(QVariantMap{{"id", "project:" + key},
                                   {"label", key.isEmpty() ? tr("Personal") : names.value(key)},
                                   {"checked", key == active}});
    }
    return entries;
}
void EditorWindow::populateProjectMenu() {
    auto menu = projectMenu_.data();
    if (!menu || !menu->isVisible() || !menu->rootObject()) {
        return;
    }
    menu->rootObject()->setProperty("entries", projectEntries());
}
void EditorWindow::selectProject(const QString &project) {
    if (tabOwner_) {
        tabOwner_->selectProject(project);
        return;
    }
    if (project == activeProject()) {
        return;
    }
    QPointer<EditorWindow> target = projectActive_.value(project);
    if (!target || !tabs_.contains(target) || target->projectKey() != project) {
        target = nullptr;
        for (auto tab : tabs_) {
            if (!tab->inlineChild_ && tab->projectKey() == project) {
                target = tab;
                break;
            }
        }
    }
    if (target) {
        activateSurface(tabs_.indexOf(target->shownSurface_ ? target->shownSurface_.data() : target.data()));
        return;
    }
    // Native has no project home, so a project without open documents gets a
    // blank workflow.
    newTab();
    activeEditor_->assignedProject_ = project;
    activeEditor_->syncOpenProject();
    notifyTabs();
    activeEditor_->schedulePanelChanged();
}
} // namespace nodetool

namespace nodetool {
void EditorWindow::openChild() {
  if (!tabOwner_) {
    activeEditor_->openChild();
    return;
  }
  const auto node = document_.node(selected_);
  if (!node_editor::isChildNode(node)) {
    message_ = tr("Select a subgraph, workflow or app node.");
    schedulePanelChanged();
    return;
  }
  auto owner = tabOwner_;
  for (int i = 0; i < owner->tabs_.size(); ++i) {
    auto tab = owner->tabs_[i];
    if (tab->childParent_ == this && tab->childNode_ == selected_ &&
        tab->childParentEpoch_ == documentEpoch_) {
      owner->activateSurface(i);
      return;
    }
  }
  const auto key = node_editor::childGraphKey(node);
  const auto data = node["data"].toObject();
  const auto snapshot = data[key].toObject();
  const auto graph = node_editor::childGraph(node);
  const auto id = key == "workflow_json"
                      ? data["workflow_id"].toString(snapshot["id"].toString())
                      : snapshot["workflow_id"].toString();
  if (key == "app_json" && graph.isEmpty() && id.isEmpty() &&
      !data["app_id"].toString().isEmpty() && host_.lock()) {
    const auto epoch = documentEpoch_, credentials = credentialsEpoch_;
    const auto nodeId = selected_;
    message_ = tr("Loading app workflow…");
    schedulePanelChanged();
    // applications.get through the host (ChildSourceLoader, EditorRpc).
    childSources_.application(data["app_id"].toString(), [this, epoch, credentials, nodeId](nodetool::Result<QJsonObject> loaded) { // json-boundary: applications.get body
          if (epoch != documentEpoch_ || credentials != credentialsEpoch_ ||
              !document_.typedNode(nodeId)) {
            return;
          }
          if (!loaded) {
            message_ = tr(
                "App could not be loaded. Check the account and connection.");
            schedulePanelChanged();
            return;
          }
          const auto application = loaded.value();
          auto document = application["document"].toObject();
          if (application["document"].isString()) {
            document = QJsonDocument::fromJson( // json-boundary: opaque app document string decode
                           application["document"].toString().toUtf8())
                           .object();
          }
          const auto old =
              document_.node(nodeId)["data"].toObject()["app_json"].toObject();
          QJsonObject operation; // json-boundary: opaque app operation payload
          for (const auto &v : document["operations"].toArray()) {
            const auto op = v.toObject();
            if (!op["workflowId"].toString().isEmpty() &&
                (operation.isEmpty() || op["id"] == old["operation_id"])) {
              operation = op;
            }
          }
          if (operation.isEmpty()) {
            message_ = tr("App has no workflow operation.");
            schedulePanelChanged();
            return;
          }
          auto snapshot = old;
          snapshot["name"] = application["name"];
          snapshot["operation_id"] = operation["id"];
          snapshot["workflow_id"] = operation["workflowId"];
          QJsonObject constants; // json-boundary: opaque app_json constants payload
          // Input names are resolved once the workflow has loaded in the child.
          snapshot["input_bindings"] = operation["inputs"];
          snapshot["variables"] = document["variables"];
          snapshot["constants"] = constants;
          const auto result =
              document_.applyCommand({{"op", "setChildSnapshot"},
                                      {"id", nodeId},
                                      {"graph", QJsonObject{}}, // json-boundary: document command payload
                                      {"snapshot", snapshot}},
                                     tr("Load app workflow"));
          if (!result) {
            message_ = result.error;
            schedulePanelChanged();
            return;
          }
          selected_ = nodeId;
          openChild();
        });
    return;
  }
  if (key != "graph" && graph.isEmpty() && id.isEmpty()) {
    message_ =
        tr("Child workflow is missing. Select a workflow in the web editor.");
    schedulePanelChanged();
    return;
  }
  owner->newTab();
  auto child = owner->activeEditor_;
  child->childParent_ = this;
    child->inlineChild_ = key == "graph";
    if (child->inlineChild_) {
        connect(this, &EditorWindow::panelChanged, child, &EditorWindow::schedulePanelChanged);
        child->followHostRuns();
    }
  child->childNode_ = selected_;
  child->childParentEpoch_ = documentEpoch_;
  const auto typedGraph = node_editor::schema::Graph::fromJson(graph);
  child->syncedChildGraph_ = typedGraph;
  child->childSyncing_ = true;
  auto workflow = snapshot;
  workflow["name"] = node["ui_properties"].toObject()["title"].toString(
      snapshot["name"].toString(key == "graph" ? tr("Subgraph")
                                               : tr("Linked workflow")));
  workflow["graph"] =
      graph.isEmpty() ? QJsonObject{{"nodes", QJsonArray{}}, {"edges", QJsonArray{}}} : graph; // json-boundary: child workflow document payload
  // A subgraph of ComfyUI nodes runs as one Comfy job, so its surface edits
  // it as a Comfy workflow (buildSubgraphWorkflow in SubgraphTabsStore.ts).
  if (key == "graph" && node_editor::isComfyGraph(typedGraph)) {
    workflow["run_mode"] = QStringLiteral("comfy");
  }
  (void)child->document_.load(workflow);
  child->childSyncing_ = false;
    child->childWriteTimer_ = new QTimer(child);
    child->childWriteTimer_->setSingleShot(true);
    child->childWriteTimer_->setInterval(300);
    connect(child->childWriteTimer_, &QTimer::timeout, child, &EditorWindow::syncChild);
    connect(&child->document_, &node_editor::WorkflowDocument::changed, child, [child] {
        if (child->childSyncing_) {
            return;
        }
        if (child->inlineChild_) {
            child->childWriteTimer_->start();
        } else {
            child->syncChild();
        }
    });
    connect(&child->session_, &node_editor::WorkflowSession::serverChanged, child, [child] {
        if (!child->inlineChild_) {
            child->childParent_.clear();
        }
    });
  if (key != "graph" && !id.isEmpty() && (!session_.serverUrl().isEmpty() || host_.lock())) {
      child->requestedWorkflow_ = id;
      child->session_.openWorkflow(id);
  }
  child->fit();
    auto host = child;
    while (host->inlineChild_ && host->childParent_) {
        host = host->childParent_;
    }
    host->shownSurface_ = child;
    owner->notifyTabs();
}
bool EditorWindow::syncChild() {
    if (childSyncing_ || !childParent_ || childParentEpoch_ != childParent_->documentEpoch_) {
        return true;
    }
    const auto graph = document_.typedGraph();
    if (graph == syncedChildGraph_) {
        return true;
    }
    if (!childParent_->document_.typedNode(childNode_)) {
        message_ = tr("The parent node was removed. Child edits are retained in this tab.");
        schedulePanelChanged();
        return false;
    }
    const auto result = childParent_->document_.applyCommand(
        {{"op", "setChildGraph"}, {"id", childNode_}, {"graph", graph.toJson()}},
        tr("Edit child graph and synchronize ports"));
    if (!result) {
        message_ = result.error;
        schedulePanelChanged();
        return false;
    }
    syncedChildGraph_ = graph;
    return true;
}
void EditorWindow::showLinkedWorkflows() {
  MenuBuilder menu;
  for (const auto &v : document_.nodes()) {
    const auto node = v.toObject();
    const auto key = node_editor::childGraphKey(node);
    if (key != "workflow_json" && key != "app_json") {
      continue;
    }
    const auto title =
        node["ui_properties"].toObject()["title"].toString(
            node["data"].toObject()[key].toObject()["name"].toString(
                node["id"].toString()));
    const auto id = node["id"].toString();
    menu.item("linked:" + id, title, {}, [this, id] {
      selectNode(id);
      openChild();
    });
  }
  if (menu.entries().isEmpty()) {
    menu.item("none", tr("No linked workflows"), {}, [] {}, RowOptions{.enabled = false});
  }
  EntryMenuRequest request;
  request.kind = "linked-workflows-menu";
  request.global = mapToGlobal(rect().center());
  request.entries = menu.entries();
  request.actions = menu.actions();
  showEntryMenu(request);
}
} // namespace nodetool

void nodetool::EditorWindow::syncPackSetup() {
  if (!tabOwner_ || tabOwner_->activeEditor_ != this) {
    return;
  }
  QStringList types;
  for (const auto &value : document_.nodes()) {
    types.append(value.toObject()["type"].toString());
  }
  packSetup()->setHost(session_.host());
  comfyBackend()->setHost(session_.host());
  packSetup()->setNodeTypes(types);
}

namespace nodetool {
void EditorWindow::refreshChildReferences() {
  if (!tabOwner_ || !host_.lock()) {
    return;
  }
  const auto epoch = documentEpoch_, credentials = credentialsEpoch_;
  for (const auto &v : document_.nodes()) {
    const auto node = v.toObject();
    const auto key = node_editor::childGraphKey(node);
    if (key != "workflow_json" && key != "app_json") {
      continue;
    }
    const auto data = node["data"].toObject(), stored = data[key].toObject();
    const auto id = key == "workflow_json"
                        ? data["workflow_id"].toString(stored["id"].toString())
                        : stored["workflow_id"].toString();
    if (id.isEmpty() || id == document_.snapshot()["id"].toString()) {
      continue;
    }
    // Documents::load(Workflow) through the host (ChildSourceLoader).
    childSources_.workflow(id, [this, epoch, credentials, node, key, stored, id](nodetool::Result<QJsonObject> loaded) { // json-boundary: workflow body
          if (epoch != documentEpoch_ || credentials != credentialsEpoch_ ||
              document_.node(node["id"].toString())["data"] != node["data"]) {
            return;
          }
          const auto workflow = loaded ? loaded.value() : QJsonObject{}; // json-boundary: workflow body
          if (!loaded || workflow["id"] != id || !workflow["graph"].isObject()) {
            message_ = tr("Linked workflow %1 could not be loaded. The stored "
                          "child graph is retained.")
                           .arg(id);
            schedulePanelChanged();
            return;
          }
          auto snapshot = stored;
          snapshot["graph"] = workflow["graph"];
          if (key == "workflow_json") {
            snapshot["id"] = id;
            snapshot["name"] = workflow["name"];
          }
          const auto result =
              document_.applyCommand({{"op", "setChildSnapshot"},
                                      {"id", node["id"]},
                                      {"graph", workflow["graph"]},
                                      {"snapshot", snapshot}},
                                     tr("Synchronize linked workflow ports"));
          if (!result) {
            message_ = result.error;
            schedulePanelChanged();
          }
        });
  }
}
} // namespace nodetool
