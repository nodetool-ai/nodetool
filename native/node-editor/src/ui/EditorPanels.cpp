#include "ui/CanvasOverlay.h"
// The tab bar notifications and settings, the inspector footer and its cost
// estimate, and the status bar tabs. Web sources: components/panels/NotificationButton.tsx,
// SettingsHeaderButton.tsx, inspector/RunSelectedNodesSection.tsx,
// costs/WorkflowCostEstimatePanel.tsx and panels/PanelBottom.tsx.
#include "EditorWindow.h"
#include "nodetool/account/qt/QtHttpTransport.h"
#include "nodetool/account/crypto.h"
#include <QtMath>
#include <QSettings>
#include "graph/CanvasDropController.h"
#include "host/HostCall.h"
#include "host/WorkerFleetBinding.h"
#include "ProviderSettingsSource.h"
#include <nodetool/app_host/services.h>
#include <QApplication>
#include <QClipboard>
#include <QDesktopServices>
#include <QDialog>
#include <QEvent>
#include <QKeyEvent>
#include <QMouseEvent>
#include <QVBoxLayout>
#include <QGuiApplication>
#include <QDateTime>
#include <QDockWidget>
#include "ui/CanvasSurface.h"
#include <QJsonDocument> // json-boundary: cloud draft and document wire codec
#include <QQmlEngine>
#include <QQuickItem>
#include <QQuickWidget>
#include <QScreen>
#include <QSysInfo>
#include <QTimer>
#include <algorithm>
#include <cmath>

namespace nodetool {
namespace {
// formatUsd in packages/node-sdk/src/cost-estimate.ts: three decimals from a
// cent up, enough decimals to show a sub-cent figure, trailing zeros removed.
QString formatUsd(double usd) {
  const auto trim = [](QString text) {
    if (text.contains('.')) {
      while (text.endsWith('0')) { text.chop(1); }
      if (text.endsWith('.')) { text.chop(1); }
    }
    return text;
  };
  if (!std::isfinite(usd) || usd <= 0) { return QStringLiteral("$0"); }
  if (usd >= 0.01) { return '$' + trim(QString::number(usd, 'f', 3)); }
  const int places = std::min(12, int(std::ceil(-std::log10(usd))) + 2);
  return '$' + trim(QString::number(usd, 'f', places));
}

// The compact caption of WorkflowCostEstimatePanel.tsx, read from the
// preflight cost summary. The summary has no per-node rows, so a lower bound
// ("≥") cannot be told apart and an estimate reads as approximate ("~").
QString costCaption(const QJsonObject &cost) { // json-boundary: REST preflight cost summary decode
  const auto unknown = cost["unknown_cost_nodes"].toArray().size();
  const auto confidence = cost["confidence"].toString();
  const bool priced = cost["amount"].isDouble() && confidence != "unknown";
  const double amount = cost["amount"].toDouble();
  if (cost.isEmpty() || (unknown == 0 && confidence == "exact" && amount <= 0)) {
    return QObject::tr("Per run");
  }
  const auto total = (confidence == "estimate" ? QStringLiteral("~") : QString()) + (priced ? formatUsd(amount) : QStringLiteral("—"));
  return unknown > 0 ? QObject::tr("%1 · incomplete").arg(total) : QObject::tr("%1 / run").arg(total);
}

bool terminalStatus(const QString &status) {
  return status == "completed" || status == "finished" || status == "failed" || status == "cancelled" || status == "error";
}
} // namespace

void EditorWindow::initializePanels() {
  costTimer_ = new QTimer(this);
  costTimer_->setSingleShot(true);
  costTimer_->setInterval(300);
  connect(costTimer_, &QTimer::timeout, this, &EditorWindow::requestCostEstimate);
  connect(&session_, &node_editor::WorkflowSession::workflowOpened, costTimer_, qOverload<>(&QTimer::start));
  connect(&session_, &node_editor::WorkflowSession::saved, costTimer_, qOverload<>(&QTimer::start));
  connect(&session_, &node_editor::WorkflowSession::serverChanged, this, [this] {
    costTimer_->stop();
    costEstimate_.clear();
    emit costEstimateChanged();
  });
  connect(&session_, &node_editor::WorkflowSession::errorOccurred, this, [this](const QString &message) {
    notify(QStringLiteral("error"), message);
  });
  if (canvasDrops_) {
    connect(canvasDrops_, &CanvasDropController::errorOccurred, this, [this](const QString &message) {
      notify(QStringLiteral("error"), message);
    });
    connect(canvasDrops_, &CanvasDropController::warningOccurred, this, [this](const QString &message) {
      notify(QStringLiteral("warning"), message);
    });
  }
  connect(&session_, &node_editor::WorkflowSession::runEvent, this, [this](const QString &id, const QJsonObject &event) { // json-boundary: runEvent wire signal
    const auto status = event["status"].toString();
    if (event["type"] != "job_update" || !terminalStatus(status)) { return; }
    if (status == "failed" && !event["error"].toString().isEmpty()) {
      notify(QStringLiteral("error"), event["error"].toString());
    }
    if (id != runsJob_ || runsTotal_ == 0) { return; }
    // The web sequence stops at the first run that does not end idle.
    if ((status == "completed" || status == "finished") && runsCurrent_ < runsTotal_) {
      ++runsCurrent_;
      runsJob_.clear();
      QTimer::singleShot(0, this, [this] {
        const auto previous = run_;
        action(QStringLiteral("Run selected"));
        if (run_ != previous && !run_.isEmpty()) { runsJob_ = run_; } else { runsTotal_ = runsCurrent_ = 0; }
        schedulePanelChanged();
      });
    } else {
      runsTotal_ = runsCurrent_ = 0;
      runsJob_.clear();
    }
    schedulePanelChanged();
  });
  // The server watches the folder of the tab's project for this socket and
  // pushes what changes in it.
  connect(&session_, &node_editor::WorkflowSession::stateChanged, this, &EditorWindow::syncOpenProject);
  connect(&session_, &node_editor::WorkflowSession::workflowChanged, this, &EditorWindow::syncOpenProject);
  connect(&session_, &node_editor::WorkflowSession::workspaceFilesChanged, &library_, &node_editor::LibraryBrowser::workspaceFilesChanged);
  connect(&session_, &node_editor::WorkflowSession::documentFileChanged, &browser_, &node_editor::WorkflowBrowser::documentFileChanged);
  connect(&session_, &node_editor::WorkflowSession::documentFileChanged, &projectFolder_, &node_editor::ProjectFolder::documentFileChanged);
  connect(&session_, &node_editor::WorkflowSession::workspaceFilesChanged, &projectFiles_, &files::ProjectFiles::workspaceFilesChanged);
  connect(&projectFolder_, &node_editor::ProjectFolder::changed, this, [this] {
    library_.setProject(projectFolder_.projectId());
    library_.setProjectWorkspace(projectFolder_.workspaceId());
    entities_.setProjectId(projectFolder_.projectId());
    // Reveal needs the folder on this machine, as ProjectFolder::revealable says.
    projectFiles_.setProject(projectFolder_.projectId());
    projectFiles_.setProjectName(projectFolder_.projectName());
    const auto host = host_.lock();
    if (host && host->isLocal() && projectFolder_.revealable()) {
      projectFiles_.setLocalFolder(projectFolder_.folderPath());
    } else {
      projectFiles_.setFolder(projectFolder_.workspaceId(), projectFolder_.revealable() ? projectFolder_.folderPath() : QString());
    }
    // The project lock decides whether the tab is read-only.
    versions_.setLockReason(projectFolder_.lock()->readOnly() ? projectFolder_.lock()->message() : QString());
    schedulePanelChanged();
  });
  connect(&projectFiles_, &files::ProjectFiles::changeFailed, this, [this](const QString &message) { notify("error", message); });
  connect(&projectFiles_, &files::ProjectFiles::openFileRequested, this, [this](const QString &relativePath) {
    if (relativePath.isEmpty()) { return; }
    const auto host = host_.lock();
    const auto localPath = projectFiles_.resolveLocalFile(relativePath);
    const auto fallbackOpen = [this, localPath] {
      if (localPath.isEmpty()) { return; }
      if (localPath.endsWith(QStringLiteral(".workflow.json"), Qt::CaseInsensitive) ||
          localPath.endsWith(QStringLiteral(".json"), Qt::CaseInsensitive)) {
        openFile(localPath);
      } else {
        QDesktopServices::openUrl(QUrl::fromLocalFile(localPath));
      }
    };
    const auto projectId = projectFolder_.projectId();
    if (host && host->isLocal() && node_editor::hasDaemon(host) && !projectId.isEmpty()) {
      auto op = node_editor::daemonCallJson(host, QStringLiteral("projects.documentByFile"),
                                            QJsonObject{{"id", projectId}, {"path", relativePath}}); // json-boundary: daemon RPC params
      std::weak_ptr<EditorWindow> unused;
      Q_UNUSED(unused);
      auto *self = this;
      auto task = std::make_shared<nodetool::Task>();
      *task = std::move(op).then(localReceiver_, [self = QPointer<EditorWindow>(self), task, fallbackOpen](nodetool::Result<QJsonValue> reply) {
        Q_UNUSED(task);
        if (!self) { return; }
        if (reply && reply.value().isObject()) {
          const auto doc = reply.value().toObject();
          const auto type = doc.value(QLatin1String("type")).toString();
          const auto ref = doc.value(QLatin1String("ref")).toString();
          if (!ref.isEmpty()) {
            if (type == QLatin1String("workflow")) {
              self->openWorkflow(ref);
              return;
            }
            if (type == QLatin1String("script")) {
              self->openStoryDocument(QStringLiteral("scripts"), ref);
              return;
            }
            if (type == QLatin1String("storyboard")) {
              self->openStoryDocument(QStringLiteral("storyboards"), ref);
              return;
            }
          }
        }
        fallbackOpen();
      });
      return;
    }
    fallbackOpen();
  });
  syncOpenProject();
  connect(this, &EditorWindow::documentEpochChanged, this, [this] {
    runsTotal_ = runsCurrent_ = 0;
    runsJob_.clear();
    costEstimate_.clear();
    emit costEstimateChanged();
  });
}

QVariantList EditorWindow::notifications() const {
  const auto *owner = tabOwner_ ? tabOwner_ : this;
  return owner->notifications_;
}

int EditorWindow::unreadNotifications() const {
  const auto *owner = tabOwner_ ? tabOwner_ : this;
  return int(std::count_if(owner->notifications_.cbegin(), owner->notifications_.cend(), [owner](const QVariant &entry) {
    return !owner->notificationsSeen_.isValid() || entry.toMap()["timestamp"].toDateTime() > owner->notificationsSeen_;
  }));
}

void EditorWindow::notify(const QString &type, const QString &content) {
  if (content.trimmed().isEmpty()) { return; }
  auto *owner = tabOwner_ ? tabOwner_ : this;
  owner->notifications_.append(QVariantMap{{"type", type}, {"content", content}, {"timestamp", QDateTime::currentDateTime()}});
  // A long session keeps the newest entries.
  while (owner->notifications_.size() > 200) { owner->notifications_.removeFirst(); }
  emit owner->notificationsChanged();
  for (auto *tab : owner->tabs_) { emit tab->notificationsChanged(); }
}

void EditorWindow::syncNotifications() {
  notificationList_.setEntries(notifications());
  notificationList_.setUnread(unreadNotifications());
}

namespace {
// Dismisses the frameless notifications popover on outside click, Escape, or
// focus loss (macOS QQuickWidget popups do not reliably self-dismiss).
class NotificationPopupFilter final : public QObject {
public:
  NotificationPopupFilter(QQuickWidget *popup, std::function<void()> onClosed)
      : QObject(popup), popup_(popup), onClosed_(std::move(onClosed)) {
    qApp->installEventFilter(this);
  }
  NotificationPopupFilter(const NotificationPopupFilter &) = delete;
  NotificationPopupFilter &operator=(const NotificationPopupFilter &) = delete;
  NotificationPopupFilter(NotificationPopupFilter &&) = delete;
  NotificationPopupFilter &operator=(NotificationPopupFilter &&) = delete;
  ~NotificationPopupFilter() override {
    try {
      if (qApp) { qApp->removeEventFilter(this); }
      notifyClosed();
    } catch (...) {
      qWarning("NotificationPopupFilter::~NotificationPopupFilter caught exception");
    }
  }
protected:
  bool eventFilter(QObject *object, QEvent *event) override {
    if (!popup_ || !popup_->isVisible()) { return false; }
    if (event->type() == QEvent::KeyPress) {
      if (static_cast<QKeyEvent *>(event)->key() == Qt::Key_Escape) {
        dismiss();
        return true;
      }
    } else if (event->type() == QEvent::MouseButtonPress) {
      const auto pos = static_cast<QMouseEvent *>(event)->globalPosition().toPoint();
      if (!popup_->frameGeometry().contains(pos)) {
        dismiss();
      }
    } else if ((object == popup_ && event->type() == QEvent::WindowDeactivate) ||
               (event->type() == QEvent::ApplicationStateChange && qApp && qApp->applicationState() != Qt::ApplicationActive)) {
      dismiss();
    }
    return false;
  }
private:
  void notifyClosed() {
    if (auto cb = std::exchange(onClosed_, {})) { cb(); }
  }
  void dismiss() {
    notifyClosed();
    if (popup_) { popup_->close(); }
  }
  QPointer<QQuickWidget> popup_;
  std::function<void()> onClosed_;
};
} // namespace

void EditorWindow::showNotifications(const QPointF &global) {
  auto *owner = tabOwner_ ? tabOwner_ : this;
  if (notificationPopup_ && notificationPopup_->isVisible()) {
    notificationPopup_->close();
    return;
  }
  // Clicking the bell while open dismisses the popup on mouse-press, then
  // fires onClicked on mouse-release: treat that as toggling closed.
  if (notificationsClosedAtMs_ > 0 && QDateTime::currentMSecsSinceEpoch() - notificationsClosedAtMs_ < 250) {
    notificationsClosedAtMs_ = 0;
    return;
  }
  owner->notificationsSeen_ = QDateTime::currentDateTime();
  emit owner->notificationsChanged();
  for (auto *tab : owner->tabs_) { emit tab->notificationsChanged(); }
  if (!engine_) { return; }
  if (!notificationPopup_) {
    auto *popup = new QQuickWidget(engine_, this);
    popup->setWindowFlags(Qt::Popup | Qt::FramelessWindowHint);
    // The QML panel draws its own rounded border, so the window stays transparent.
    popup->setAttribute(Qt::WA_TranslucentBackground);
    popup->setClearColor(Qt::transparent);
    popup->setAttribute(Qt::WA_DeleteOnClose);
    popup->setResizeMode(QQuickWidget::SizeRootObjectToView);
    popup->setInitialProperties({{"notifications", QVariant::fromValue(&notificationList_)}});
    popup->setSource(QUrl(QStringLiteral("qrc:/qt/qml/NodeTool/NodeEditor/NotificationsPanel.qml")));
    if (auto *root = popup->rootObject()) {
      connect(root, SIGNAL(closeRequested()), popup, SLOT(close()));
    }
    new NotificationPopupFilter(popup, [self = QPointer<EditorWindow>(this)] {
      if (self) { self->notificationsClosedAtMs_ = QDateTime::currentMSecsSinceEpoch(); }
    });
    notificationPopup_ = popup;
  }
  auto *popup = notificationPopup_.data();
  const auto size = popup->rootObject() ? QSize(qCeil(popup->rootObject()->implicitWidth()), qCeil(popup->rootObject()->implicitHeight())) : QSize(600, 160);
  // The web popover hangs from the bell's right edge (placement="bottom-right").
  QPoint origin(qRound(global.x()) - size.width(), qRound(global.y()));
  if (const auto *screen = this->screen()) {
    const auto area = screen->availableGeometry();
    origin.setX(std::clamp(origin.x(), area.left(), std::max(area.left(), area.right() - size.width())));
  }
  popup->setGeometry(QRect(origin, size));
  popup->show();
  popup->raise();
  popup->activateWindow();
  popup->setFocus(Qt::PopupFocusReason);
}

class EditorProviderSettingsSource final : public ProviderSettingsSource {
public:
  explicit EditorProviderSettingsSource(std::weak_ptr<node_editor::EditorHost> host, QObject *parent = nullptr)
      : ProviderSettingsSource(parent), m_host(std::move(host)) {}

  QString contextKey() const override {
    const auto live = m_host.lock();
    if (!live) { return {}; }
    return live->isLocal() ? QStringLiteral("local:") + live->userId()
                           : live->baseUrl().toString() + QLatin1Char('|') + live->userId();
  }

  ProviderBackends backends() override {
    ProviderBackends out;
    const auto live = m_host.lock();
    if (!live) { return out; }
    out.settings = live->settings();
    out.secrets = live->secrets();
    out.localMode = live->isLocal();
    if (const auto services = live->app().services()) {
      if (const auto providers = services->providers()) {
        std::weak_ptr<nodetool::app::Providers> weakProviders = providers;
        out.call = [weakProviders](std::string procedure, std::string input, bool mutation) -> nodetool::Op<std::string> {
          const auto p = weakProviders.lock();
          if (!p) {
            nodetool::Completion<std::string> done;
            auto op = done.operation();
            done.complete(nodetool::Error{nodetool::Errc::Cancelled, "host closed", {}});
            return op;
          }
          return p->call(std::move(procedure), std::move(input), mutation);
        };
      }
    }
    return out;
  }

private:
  std::weak_ptr<node_editor::EditorHost> m_host;
};

void EditorWindow::openSettings() {
  if (!tabOwner_) { activeEditor_->openSettings(); return; }
  if (!session_.serverUrl().isEmpty()) {
    QDesktopServices::openUrl(session_.serverUrl().resolved(QUrl(QStringLiteral("/settings"))));
    return;
  }
  const auto host = host_.lock();
  if (!host || !host->isLocal()) {
    message_ = tr("Connect to a server to open settings.");
    schedulePanelChanged();
    return;
  }
  EditorProviderSettingsSource source(host_);
  QDialog dialog(this);
  dialog.setWindowTitle(tr("Provider Settings"));
  dialog.setModal(true);
  dialog.resize(680, 620);
  auto *layout = new QVBoxLayout(&dialog); // NOLINT(cppcoreguidelines-owning-memory): parented to dialog
  layout->setContentsMargins(0, 0, 0, 0);
  auto *view = new QQuickWidget(engine_, &dialog); // NOLINT(cppcoreguidelines-owning-memory): parented to dialog
  view->setResizeMode(QQuickWidget::SizeRootObjectToView);
  view->setInitialProperties({{"source", QVariant::fromValue<ProviderSettingsSource *>(&source)}});
  view->setSource(QUrl(QStringLiteral("qrc:/qt/qml/NodeTool/NodeEditor/ProviderSettingsHost.qml")));
  layout->addWidget(view);
  if (auto *root = view->rootObject()) {
    connect(root, SIGNAL(finished()), &dialog, SLOT(accept()));
  }
  dialog.exec();
  // Refresh local secret badges, model pickers, and Comfy catalog after settings edits.
  packSetup()->refreshSecrets();
  if (auto live = host_.lock()) { modelPicker_.setHost(live); }
  comfyBackend()->refresh();
  if (comfyWorkflow_ && !comfyCatalogLoading_) { reloadComfyCatalog(); }
}

void EditorWindow::copyText(const QString &text) {
  QGuiApplication::clipboard()->setText(text);
}

void EditorWindow::reportBug(node_editor::BugReportContext context) {
  if (context.workflowId.isEmpty()) { context.workflowId = document_.workflowId(); }
  if (context.jobId.isEmpty()) { context.jobId = run_; }
  const auto system = QStringLiteral("NodeTool native editor\nQt %1\n%2 (%3)")
                          .arg(QString::fromLatin1(qVersion()), QSysInfo::prettyProductName(), QSysInfo::currentCpuArchitecture());
  QDesktopServices::openUrl(node_editor::bugReportUrl(context, system));
}

void EditorWindow::reportError(const QString &source, const QString &text) {
  reportBug({.source = source, .errorText = text});
}

QVariantMap EditorWindow::costEstimate() const {
  if (!tabOwner_) { return activeEditor_->costEstimate(); }
  return costEstimate_;
}

void EditorWindow::requestCostEstimate() {
  if (!session_.serverBound()) { return; }
  const auto documentEpoch = documentEpoch_, credentialsEpoch = credentialsEpoch_;
  session_.preflightCost([this, documentEpoch, credentialsEpoch](const QJsonObject &cost, const QString &error) { // json-boundary: REST preflight wire response
    if (documentEpoch != documentEpoch_ || credentialsEpoch != credentialsEpoch_) { return; }
    costEstimate_ = error.isEmpty() ? QVariantMap{{"available", true}, {"caption", costCaption(cost)}} : QVariantMap{};
    emit costEstimateChanged();
  });
}

void EditorWindow::runSelectedNodes(int runs) {
  if (!tabOwner_) { activeEditor_->runSelectedNodes(runs); return; }
  // MIN_RUNS and MAX_RUNS in web/src/hooks/nodes/useRunSelectedNodes.ts.
  const int total = std::clamp(runs, 1, 32);
  const auto previous = run_;
  runsJob_.clear();
  runsTotal_ = runsCurrent_ = 0;
  action(QStringLiteral("Run selected"));
  if (run_ != previous && !run_.isEmpty()) {
    runsTotal_ = total;
    runsCurrent_ = 1;
    runsJob_ = run_;
  }
  schedulePanelChanged();
}

QVariantMap EditorWindow::runProgress() const {
  if (!tabOwner_) { return activeEditor_->runProgress(); }
  if (runsTotal_ == 0) { return {}; }
  return {{"current", runsCurrent_}, {"total", runsTotal_}};
}

bool EditorWindow::traceVisible() const {
  if (!tabOwner_) { return activeEditor_->traceVisible(); }
  const auto *dock = findChild<QDockWidget *>(QStringLiteral("run-trace-dock"));
  return dock && !dock->isHidden();
}

bool EditorWindow::versionsVisible() const {
  if (!tabOwner_) { return activeEditor_->versionsVisible(); }
  const auto *dock = findChild<QDockWidget *>(QStringLiteral("workflow-versions-dock"));
  return dock && !dock->isHidden();
}

bool EditorWindow::queueVisible() const {
  if (!tabOwner_) { return activeEditor_->queueVisible(); }
  const auto *dock = findChild<QDockWidget *>(QStringLiteral("queue-dock"));
  return dock && !dock->isHidden();
}

QRect EditorWindow::queueArea() const {
  const auto &host = canvas_->hostWidget();
  return host.rect();
}

QSize EditorWindow::queueSize(const QRect &area) const {
  using node_editor::docked_overlay::margin;
  constexpr int width = 304;
  const auto *root = queueOverlay_ ? queueOverlay_->rootObject() : nullptr;
  const int desired = root ? qCeil(root->property("contentHeight").toReal()) : 0;
  return {std::clamp(area.width() - 2 * margin, 0, width), std::clamp(area.height() - 2 * margin, 0, desired)};
}

void EditorWindow::moveQueue(double dx, double dy) {
  if (!queueOverlay_) { return; }
  using namespace node_editor::docked_overlay;
  const auto area = queueArea();
  const auto size = queueSize(area);
  const auto from = queueDragPoint_.value_or(queueOverlay_->pos());
  const QPoint to = from + QPoint(qRound(dx), qRound(dy));
  // Clamped at each step, so a pointer that went past an edge moves the
  // overlay again as soon as it comes back toward it.
  queueDragPoint_ = place({false, false, to.x() - area.left(), to.y() - area.top()}, area, size);
  queueOverlay_->move(*queueDragPoint_);
}

void EditorWindow::finishQueueMove() {
  if (!queueDragPoint_) { return; }
  const auto area = queueArea();
  const auto position = node_editor::docked_overlay::dockAt(*queueDragPoint_, area, queueSize(area));
  queueDragPoint_.reset();
  setQueuePosition(position);
}

void EditorWindow::nudgeQueue(double dx, double dy) {
  if (!queueOverlay_) { return; }
  const auto area = queueArea();
  setQueuePosition(node_editor::docked_overlay::dockAt(queueOverlay_->pos() + QPoint(qRound(dx), qRound(dy)), area, queueSize(area)));
}

void EditorWindow::resetQueuePosition() { setQueuePosition(std::nullopt); }

void EditorWindow::setQueuePosition(std::optional<node_editor::docked_overlay::Position> position) {
  QSettings settings;
  if (position) {
    settings.setValue("queueOverlay/position", node_editor::docked_overlay::toVariant(*position));
  } else {
    settings.remove("queueOverlay/position");
  }
  // The position holds for every workflow tab, as the web keeps one per user.
  const auto tabs = tabOwner_ ? tabOwner_->tabs_ : QList<EditorWindow *>{this};
  for (auto *tab : tabs) {
    tab->queuePosition_ = position;
    tab->layoutOverlays();
  }
  if (!tabs.contains(this)) {
    queuePosition_ = position;
    layoutOverlays();
  }
}

void EditorWindow::toggleQueue() {
  if (!tabOwner_) { activeEditor_->toggleQueue(); return; }
  // The web Queue tab opens QueuePanel in the bottom panel at any time and closes
  // it when it is the open view. The canvas QueueOverlay still shows while jobs run.
  if (auto *dock = findChild<QDockWidget *>(QStringLiteral("queue-dock")); dock && !dock->isHidden()) {
    dock->close();
  } else {
    showQueue();
  }
  schedulePanelChanged();
}

void EditorWindow::showQueue() {
  for (auto *existing : findChildren<QDockWidget *>(QStringLiteral("queue-dock"))) { existing->close(); }
  // Parented to the dock host and deleted when it closes.
  auto *dock = new QDockWidget(tr("Queue"), dockHost_);
  dock->setObjectName(QStringLiteral("queue-dock"));
  dock->setAttribute(Qt::WA_DeleteOnClose);
  dock->setTitleBarWidget(new QWidget(dock));
  dock->setAllowedAreas(Qt::BottomDockWidgetArea);
  if (outputDock_) { outputDock_->hide(); }
  auto *content = new QQuickWidget(engine_, dock);
  content->setResizeMode(QQuickWidget::SizeRootObjectToView);
  content->setInitialProperties({{"runs", QVariant::fromValue(&runState_)},
                                 {"resolver", QVariant::fromValue<QObject *>(&mediaResolver_)}});
  content->setSource(QUrl(QStringLiteral("qrc:/qt/qml/NodeTool/NodeEditor/QueuePanel.qml")));
  dock->setWidget(content);
  if (content->rootObject()) { connect(content->rootObject(), SIGNAL(closeRequested()), dock, SLOT(close())); }
  // The status bar Queue tab shows whether the panel is open.
  connect(dock, &QDockWidget::visibilityChanged, this, &EditorWindow::schedulePanelChanged);
  connect(dock, &QObject::destroyed, this, &EditorWindow::schedulePanelChanged);
  dockHost_->addDockWidget(Qt::BottomDockWidgetArea, dock);
  dockHost_->resizeDocks({dock}, {height() / 2}, Qt::Vertical);
  dock->show();
}

bool EditorWindow::generationsVisible() const {
  if (!tabOwner_) { return activeEditor_->generationsVisible(); }
  const auto *dock = findChild<QDockWidget *>(QStringLiteral("generations-dock"));
  return dock && !dock->isHidden();
}

void EditorWindow::showGenerations() {
  for (auto *existing : findChildren<QDockWidget *>(QStringLiteral("generations-dock"))) { existing->close(); }
  // Parented to the dock host and deleted when it closes.
  auto *dock = new QDockWidget(tr("Generations"), dockHost_);
  dock->setObjectName(QStringLiteral("generations-dock"));
  dock->setAttribute(Qt::WA_DeleteOnClose);
  dock->setTitleBarWidget(new QWidget(dock));
  dock->setAllowedAreas(Qt::BottomDockWidgetArea);
  if (outputDock_) { outputDock_->hide(); }
  auto *content = new QQuickWidget(engine_, dock);
  content->setResizeMode(QQuickWidget::SizeRootObjectToView);
  content->setInitialProperties({{"activity", QVariant::fromValue(generationActivity())},
                                 {"resolver", QVariant::fromValue<QObject *>(&mediaResolver_)}});
  content->setSource(QUrl(QStringLiteral("qrc:/qt/qml/NodeTool/NodeEditor/GenerationsPanel.qml")));
  dock->setWidget(content);
  if (content->rootObject()) { connect(content->rootObject(), SIGNAL(closeRequested()), dock, SLOT(close())); }
  connect(this, &EditorWindow::credentialsEpochChanged, dock, &QDockWidget::close);
  // The status bar Generations tab shows whether the panel is open.
  connect(dock, &QDockWidget::visibilityChanged, this, &EditorWindow::schedulePanelChanged);
  connect(dock, &QObject::destroyed, this, &EditorWindow::schedulePanelChanged);
  dockHost_->addDockWidget(Qt::BottomDockWidgetArea, dock);
  dockHost_->resizeDocks({dock}, {height() / 2}, Qt::Vertical);
  dock->show();
}

bool EditorWindow::workersVisible() const {
  if (!tabOwner_) { return activeEditor_->workersVisible(); }
  const auto *dock = findChild<QDockWidget *>(QStringLiteral("workers-dock"));
  return dock && !dock->isHidden();
}

void EditorWindow::showWorkers() {
  for (auto *existing : findChildren<QDockWidget *>(QStringLiteral("workers-dock"))) { existing->close(); }
  auto *fleet = &tabOwner_->workers_;
  // The tab's host. A tab with no host shows the empty state until one opens.
  node_editor::bindWorkerFleet(*fleet, session_.host());
  // Parented to the dock host and deleted when it closes.
  auto *dock = new QDockWidget(tr("Workers"), dockHost_);
  dock->setObjectName(QStringLiteral("workers-dock"));
  dock->setAttribute(Qt::WA_DeleteOnClose);
  dock->setTitleBarWidget(new QWidget(dock));
  dock->setAllowedAreas(Qt::BottomDockWidgetArea);
  if (outputDock_) { outputDock_->hide(); }
  auto *content = new QQuickWidget(engine_, dock);
  content->setResizeMode(QQuickWidget::SizeRootObjectToView);
  content->setInitialProperties({{"fleet", QVariant::fromValue(fleet)}});
  content->setSource(QUrl(QStringLiteral("qrc:/qt/qml/NodeTool/Workers/WorkersPanel.qml")));
  dock->setWidget(content);
  if (content->rootObject()) { connect(content->rootObject(), SIGNAL(closeRequested()), dock, SLOT(close())); }
  connect(this, &EditorWindow::credentialsEpochChanged, dock, &QDockWidget::close);
  connect(&session_, &node_editor::WorkflowSession::hostChanged, dock, [fleet](const std::shared_ptr<node_editor::EditorHost> &host) { node_editor::bindWorkerFleet(*fleet, host); });
  // The status bar Workers tab shows whether the panel is open.
  connect(dock, &QDockWidget::visibilityChanged, this, &EditorWindow::schedulePanelChanged);
  connect(dock, &QObject::destroyed, this, &EditorWindow::schedulePanelChanged);
  dockHost_->addDockWidget(Qt::BottomDockWidgetArea, dock);
  dockHost_->resizeDocks({dock}, {height() / 2}, Qt::Vertical);
  dock->show();
}

void EditorWindow::refreshGenerations() {
  if (!tabOwner_) { activeEditor_->refreshGenerations(); return; }
  auto *activity = generationActivity();
  // Open tabs name their workflows on the tiles.
  QHash<QString, QString> names;
  for (const auto *tab : tabOwner_->tabs_) {
    const auto workflow = tab->session_.workflow();
    if (!workflow["id"].toString().isEmpty()) { names.insert(workflow["id"].toString(), workflow["name"].toString(QStringLiteral("Untitled"))); }
  }
  activity->setWorkflowNames(names);
  activity->setLoading(true);
  const QPointer<nodetool::activity::GenerationActivity> target(activity);
  session_.listGenerations([target](const QJsonArray &records, const QString &error) { // json-boundary: tRPC generations.list wire response
    if (!target) { return; }
    target->setLoading(false, error);
    if (error.isEmpty()) { target->replaceHistory(records, QDateTime::currentMSecsSinceEpoch()); }
  });
}

void EditorWindow::openWorkflowDocument(const QJsonObject &workflow) { // json-boundary: wire workflow document payload
  if (!tabOwner_) { activeEditor_->openWorkflowDocument(workflow); return; }
  auto *owner = tabOwner_;
  if (!file_.isEmpty() || !document_.typedNodes().empty() || hasUnsavedChanges() || session_.serverBound()) { owner->newTab(); }
  // An unsaved tab: Save asks for a file, as for an opened example.
  owner->activeEditor_->openDocument(QJsonDocument(workflow).toJson(QJsonDocument::Compact), {}); // json-boundary: wire workflow document codec
}

void EditorWindow::openCloudDocument(const QString &documentId, const QString &role) {
  if (!tabOwner_) { activeEditor_->openCloudDocument(documentId, role); return; }
  auto *owner = tabOwner_;
  auto *account = owner->accountServers_ ? owner->accountServers_->current() : nullptr;
  const auto session = account && account->state() == nodetool::account::qt::AccountController::State::SignedIn
                           ? account->session()
                           : nullptr;
  if (!session) {
    notify("error", tr("Sign in to open cloud workflows."));
    return;
  }
  // A tab is the same document only on the same server and account: the
  // same id on another server is another workflow, and another account's
  // tab holds that account's edits.
  const auto origin = QString::fromStdString(nodetool::account::serverKey(session->serverOrigin()));
  const auto accountId = QString::fromStdString(session->accountId());
  for (int i = 0; i < owner->tabs_.size(); ++i) {
    const auto *tab = owner->tabs_[i];
    if (tab->cloud_ && tab->cloudId_ == documentId && tab->cloudServerKey_ == origin && tab->cloudAccountId_ == accountId) {
      owner->activateSurface(i);
      return;
    }
  }
  // The drafts live in the local server's store, so a tab without it cannot keep the edits.
  if (session_.serverUrl().isEmpty()) {
    notify("error", tr("Connect to the local server to open cloud workflows. It keeps their edits on this computer."));
    return;
  }
  if (!file_.isEmpty() || document_.nodeCount() > 0 || hasUnsavedChanges() || session_.serverBound() || cloud_ ||
      !cloudId_.isEmpty()) { owner->newTab(); }
  owner->activeEditor_->startCloudDocument(session, documentId, role);
}

void EditorWindow::restoreCloudDocument(const QUrl &localServer, const QString &cloudServer,
                                        const QString &documentId, const QString &role) {
  // Kept while the document cannot open, so the tab is restored again.
  cloudId_ = documentId;
  cloudOrigin_ = cloudServer;
  cloudRole_ = role;
  if (!localServer.isEmpty()) {
    session_.connectToServer(localServer, qEnvironmentVariable("NODETOOL_TOKEN"));
  }
  auto *owner = tabOwner_ ? tabOwner_ : this;
  auto *account = owner->accountServers_ ? owner->accountServers_->controllerFor(cloudServer) : nullptr;
  // The start-up read: the controller has not read the keychain yet.
  const auto session = account ? account->readSession() : nullptr;
  if (!session) {
    message_ = tr("Sign in to %1 to reopen this cloud workflow.").arg(QUrl(cloudServer).host());
    schedulePanelChanged();
    return;
  }
  if (session_.serverUrl().isEmpty()) {
    message_ = tr("Connect to the local server to reopen this cloud workflow. It keeps its edits on this computer.");
    schedulePanelChanged();
    return;
  }
  startCloudDocument(session, documentId, role);
}

void EditorWindow::startCloudDocument(std::shared_ptr<nodetool::account::AccountSession> session,
                                      const QString &documentId, const QString &role) {
  namespace account = nodetool::account;
  std::vector<std::pair<std::string, std::string>> headers;
  if (!session_.token().isEmpty()) { headers.emplace_back("Authorization", ("Bearer " + session_.token()).toStdString()); }
  const auto local = session_.serverUrl().adjusted(QUrl::RemovePath | QUrl::RemoveQuery | QUrl::RemoveFragment);
  cloudOrigin_ = QString::fromStdString(session->serverOrigin());
  cloudServerKey_ = QString::fromStdString(account::serverKey(session->serverOrigin()));
  cloudAccountId_ = QString::fromStdString(session->accountId());
  cloudRole_ = role;
  account::qt::CloudDocumentServices services;
  services.session = std::move(session);
  services.store = account::makeLocalServerDraftStore(std::make_unique<account::qt::QtHttpTransport>(),
                                                      local.toString(QUrl::StripTrailingSlash).toStdString(),
                                                      std::move(headers));
  services.kind = "workflow";
  services.documentId = documentId.toStdString();
  services.role = role.toStdString();
  cloud_ = std::make_unique<account::qt::CloudDocument>(std::move(services));
  cloudId_ = documentId;
  connect(cloud_.get(), &account::qt::CloudDocument::stateChanged, this, [this] {
    // The document replaces a kept role with the server's current one, and
    // the tab keeps that one for the next restore (review F4).
    if (cloud_) { cloudRole_ = cloud_->role(); }
    schedulePanelChanged();
  });
  connect(cloud_.get(), &account::qt::CloudDocument::opened, this, [this](const QString &revision, const QString &draft) {
    auto workflow = QJsonDocument::fromJson(revision.toUtf8()).object(); // json-boundary: cloud revision wire decode
    // A draft this account left on this computer opens over the revision.
    // It is {graph, name}, or the graph alone when kept by an earlier version.
    const auto kept = QJsonDocument::fromJson(draft.toUtf8()).object(); // json-boundary: cloud draft wire decode
    if (kept.value("graph").isObject()) {
      workflow["graph"] = kept.value("graph");
      if (!kept.value("name").toString().isEmpty()) { workflow["name"] = kept.value("name"); }
    } else if (!kept.isEmpty()) {
      workflow["graph"] = kept;
    }
    cloudLoading_ = true;
    openDocument(QJsonDocument(workflow).toJson(QJsonDocument::Compact), {}); // json-boundary: wire workflow document codec
    cloudLoading_ = false;
    schedulePanelChanged();
  });
  connect(cloud_.get(), &account::qt::CloudDocument::openFailed, this, [this](const QString &reason) {
    message_ = tr("Cloud workflow not opened: %1").arg(reason);
    schedulePanelChanged();
  });
  cloud_->open();
}

void EditorWindow::reportJob(const QString &jobId) {
  for (const auto &value : session_.queue()) {
    const auto job = value.toMap();
    if (job["jobId"].toString() != jobId) { continue; }
    // ReportBugButton on a failed JobItem.tsx.
    const auto name = job["name"].toString().isEmpty() ? QStringLiteral("Untitled") : job["name"].toString();
    const auto error = job["error"].toString();
    reportBug({.source = QStringLiteral("Job failure"),
               .summary = QStringLiteral("Job failed: %1").arg(name),
               .errorText = error.isEmpty() ? QStringLiteral("Job failed") : error,
               .workflowId = job["workflow_id"].toString(),
               .jobId = jobId});
    return;
  }
}

void EditorWindow::openJobOutput(const QString &url) {
  if (url.isEmpty()) { return; }
  if (url.startsWith(QStringLiteral("file://"))) {
    QDesktopServices::openUrl(QUrl(url));
    return;
  }
  const auto host = host_.lock();
  if (host && host->isLocal() && node_editor::hasDaemon(host)) {
    QString assetId;
    if (url.startsWith(QStringLiteral("asset://"))) {
      assetId = url.mid(8);
    } else if (url.startsWith(QStringLiteral("/api/content/"))) {
      assetId = url.mid(13).section('?', 0, 0);
    }
    if (!assetId.isEmpty()) {
      auto task = std::make_shared<nodetool::Task>();
      *task = node_editor::daemonCallJson(host, QStringLiteral("assets.localPath"), QJsonObject{{"id", assetId}}) // json-boundary: daemon RPC params
                  .then(localReceiver_, [task](nodetool::Result<QJsonValue> reply) {
                    Q_UNUSED(task);
                    if (reply && reply.value().isObject()) {
                      const auto path = reply.value().toObject().value(QLatin1String("path")).toString();
                      if (!path.isEmpty()) { QDesktopServices::openUrl(QUrl::fromLocalFile(path)); }
                    }
                  });
      return;
    }
  }
  // AssetThumb in JobItem.tsx opens the asset's get_url in a new browser tab.
  const auto target = session_.serverUrl().resolved(QUrl(url));
  if (target.scheme() != QLatin1String("http") && target.scheme() != QLatin1String("https")) { return; }
  QDesktopServices::openUrl(target);
}

void EditorWindow::toggleStatusView(const QString &view) {
  if (!tabOwner_) { activeEditor_->toggleStatusView(view); return; }
  if (view == "logs") {
    action(QStringLiteral("Output"));
  } else if (view == "queue") {
    toggleQueue();
  } else if (view == "generations") {
    if (auto *dock = findChild<QDockWidget *>(QStringLiteral("generations-dock")); dock && !dock->isHidden()) { dock->close(); }
    else { showGenerations(); }
  } else if (view == "workers") {
    if (auto *dock = findChild<QDockWidget *>(QStringLiteral("workers-dock")); dock && !dock->isHidden()) { dock->close(); }
    else { showWorkers(); }
  } else if (view == "trace") {
    if (auto *dock = findChild<QDockWidget *>(QStringLiteral("run-trace-dock")); dock && !dock->isHidden()) { dock->close(); }
    else { action(QStringLiteral("Run trace")); }
  } else if (view == "versions") {
    if (auto *dock = findChild<QDockWidget *>(QStringLiteral("workflow-versions-dock")); dock && !dock->isHidden()) { dock->close(); }
    else { action(QStringLiteral("Version history")); }
  }
  schedulePanelChanged();
}
} // namespace nodetool
