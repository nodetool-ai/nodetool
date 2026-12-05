// Opt-in real-application driver. Window activation is confined to check mode.
#include "app/Menus/ShellMenus.h"
#include "model/TimelineModel.h"
#include "server/AutosaveController.h"
#include "server/ServerSource.h"
#include "server/TimelineHost.h"
#include "server/TimelineMediaHost.h"
#include <QCoreApplication>
#include <QElapsedTimer>
#include <QFile>
#include <QGuiApplication>
#include <QJsonArray>
#include <QJsonDocument>
#include <QKeyEvent>
#include <QMouseEvent>
#include <QPointer>
#include <QQmlContext>
#include <QQmlEngine>
#include <QQmlExpression>
#include <QQuickItem>
#include <QQuickWindow>
#include <QTimer>

namespace {
QQuickItem *findItem(QQuickItem *root, const QString &name) {
    if (root->objectName() == name) {
        return root;
    }
    for (auto *child : root->childItems()) {
        if (auto *found = findItem(child, name)) {
            return found;
        }
    }
    return nullptr;
}
void key(QQuickWindow *window, Qt::Key code, Qt::KeyboardModifiers modifiers = {}) {
    const auto text =
        code >= Qt::Key_A && code <= Qt::Key_Z ? QString(QChar(static_cast<char16_t>(code))).toLower() : QString();
    QKeyEvent press(QEvent::KeyPress, code, modifiers, text);
    QKeyEvent release(QEvent::KeyRelease, code, modifiers, text);
    QCoreApplication::sendEvent(window, &press);
    QCoreApplication::sendEvent(window, &release);
}
void click(QQuickWindow *window, QPointF point) {
    const auto global = window->mapToGlobal(point.toPoint());
    QMouseEvent press(QEvent::MouseButtonPress, point, point, global, Qt::LeftButton, Qt::LeftButton, {});
    QMouseEvent release(QEvent::MouseButtonRelease, point, point, global, Qt::LeftButton, Qt::NoButton, {});
    QCoreApplication::sendEvent(window, &press);
    QCoreApplication::sendEvent(window, &release);
}
bool require(bool ok, const char *message) {
    if (!ok) {
        qCritical("DOCUMENT CHECK FAIL: %s", message);
        QCoreApplication::exit(91);
    }
    return ok;
}
void drive(QQuickWindow *window, QQuickItem *editor, const QString &mode) {
    auto *model = editor->property("timeline").value<TimelineModel *>();
    auto *shell = findItem(editor, "appShell");
    auto *menu = shell ? shell->findChild<nt::app::ShellMenus *>() : nullptr;
    if (!require(model && menu, "real editor and AppShell menus must exist")) {
        return;
    }
    const auto finish = [window, model, menu] {
        const auto menus =
            nt::app::shellMenuDescription(menu->keyboardPreset(), menu->preferences()->recentTimelines());
        QJsonObject result{{"id", model->timeline().document().idOr()},
                           {"width", model->canvasWidth()},
                           {"height", model->canvasHeight()},
                           {"fps", model->fps()},
                           {"windowTitle", window->title()},
                           {"recent", QJsonArray::fromVariantList(menu->preferences()->recentTimelines())},
                           {"recentMenuEntries", static_cast<int>(menus.front().items.front().children.size())}};
        QFile file(qEnvironmentVariable("NT_TIMELINE_DOCUMENT_RESULT"));
        if (require(file.open(QIODevice::WriteOnly), "result file must open")) {
            file.write(QJsonDocument(result).toJson());
            file.close();
            window->close();
            QCoreApplication::quit();
        }
    };
    if (mode == "opened") {
        finish();
        return;
    }
    const QPointer<QQuickItem> previousFocus = window->activeFocusItem();
    const auto invokeButton = [window](const QString &name) {
        auto *button = findItem(window->contentItem(), name);
        if (!require(button && button->isVisible() && button->isEnabled(), "document action button must be mounted")) {
            return false;
        }
        click(window, button->mapToScene({button->width() / 2, button->height() / 2}));
        return true;
    };
    const auto edit = [model, editor] {
        auto *save = qobject_cast<nt::server::AutosaveController *>(editor->property("saver").value<QObject *>());
        return require(save &&
                           model->applyEdit("setProjectSettings", {{"width", 1280}, {"height", 720}, {"fps", 24}}) &&
                           save->dirty(),
                       "switch must start with an edit pending inside autosave debounce");
    };
    const auto waitForSwitch = [window, editor, model, finish](const QString &beforeId,
                                                               const QString &expectedId) {
        auto *poll = new QTimer(window);
        poll->setInterval(25);
        QElapsedTimer elapsed;
        elapsed.start();
        const int configuredTimeout = qEnvironmentVariableIntValue("NT_TIMELINE_DOCUMENT_TIMEOUT_MS");
        const int switchTimeoutMs = configuredTimeout > 0 ? configuredTimeout / 2 : 10000;
        auto *context = QQmlEngine::contextForObject(editor);
        QObject *session = context ? context->contextProperty(QStringLiteral("nativeSession")).value<QObject *>() : nullptr;
        QObject::connect(poll, &QTimer::timeout, window,
                         [poll, elapsed, switchTimeoutMs, window, editor, model, session, beforeId,
                          expectedId, finish]() mutable {
                             const QString currentId = model->timelineId();
                             const bool idReady = expectedId.isEmpty() ? (!currentId.isEmpty() && currentId != beforeId)
                                                                       : (currentId == expectedId);
                             const bool switching = session && session->property("switching").toBool();
                             auto *currentSaver = qobject_cast<nt::server::AutosaveController *>(
                                 editor->property("saver").value<QObject *>());
                             auto *panel = findItem(window->contentItem(), "TimelineListPanel");
                             const bool listClosed = !panel || !panel->isVisible();
                             if (idReady && !switching && currentSaver && !currentSaver->dirty() && listClosed) {
                                 poll->stop();
                                 finish();
                                 return;
                             }
                             if (elapsed.hasExpired(switchTimeoutMs)) {
                                 poll->stop();
                                 require(false, "in-place timeline switch timed out");
                             }
                         });
        poll->start();
    };
    const bool newTimeline = mode.startsWith("new-");
    const QString beforeId = model->timelineId();
    if (newTimeline && !edit()) {
        return;
    }
    if (mode == "new-menu" || mode == "controls-new-menu") {
        if (!require(menu->trigger("newTimeline"), "New Timeline menu action must route")) {
            return;
        }
    } else if ((mode == "open-menu" || mode == "controls-menu")) {
        if (!require(menu->trigger("openTimeline"), "Open Timeline menu action must route")) {
            return;
        }
    } else if ((mode == "open-button" || mode == "controls-button")) {
        if (!invokeButton("openTimelineButton")) {
            return;
        }
    } else {
        key(window, Qt::Key_O, Qt::ControlModifier);
    }
    if (newTimeline) {
        waitForSwitch(beforeId, {});
        return;
    }
    QTimer::singleShot(200, window, [window, editor, mode, finish, edit, previousFocus, waitForSwitch, beforeId] {
        auto *panel = findItem(window->contentItem(), "TimelineListPanel");
        if (!require(panel && panel->isVisible(), "Ctrl+O/menu/button must open the list over the document")) {
            return;
        }
        if (!require(editor->isVisible(), "current editor must remain mounted behind the list")) {
            return;
        }
        if (mode.startsWith("dismiss-") || mode == "keyboard" || mode.startsWith("controls-")) {
            if (mode == "dismiss-outside") {
                click(window, {window->width() - 4.0, window->height() - 4.0});
            } else {
                if (mode == "dismiss-escape") {
                    auto *search = findItem(panel, "searchInput");
                    if (!require(search && search->setProperty("text", "a search"),
                                 "search must accept text before Escape")) {
                        return;
                    }
                }
                key(window, Qt::Key_Escape);
            }
            QTimer::singleShot(200, window, [window, editor, mode, finish, previousFocus] {
                auto *panel = findItem(window->contentItem(), "TimelineListPanel");
                if (!require(!panel || !panel->isVisible(), "dismissal must close the list")) {
                    return;
                }
                if (mode == "controls-button" &&
                    !require(window->activeFocusItem() == previousFocus,
                             "mouse dismissal must return focus to the editor shortcut path")) {
                    return;
                }
                if (mode == "keyboard") {
                    for (const auto &name : {"openTimelineButton"}) {
                        auto *button = findItem(window->contentItem(), name);
                        if (!require(button && button->activeFocusOnTab(),
                                     "buttons must participate in Tab navigation")) {
                            return;
                        }
                        QQmlExpression accessible(
                            QQmlEngine::contextForObject(button), button,
                            "Accessible.role === Accessible.Button && Accessible.name.length > 0");
                        if (!require(accessible.evaluate().toBool(), "buttons need accessible names")) {
                            return;
                        }
                        editor->forceActiveFocus();
                        for (int i = 0; i < 80 && !button->hasActiveFocus(); ++i) {
                            key(window, Qt::Key_Tab);
                        }
                        QQmlExpression ring(QQmlEngine::contextForObject(button), button, "border.width > 0");
                        if (!require(button->hasActiveFocus() && ring.evaluate().toBool(),
                                     "Tab must reach button with focus border")) {
                            return;
                        }
                        for (auto code : {Qt::Key_Return, Qt::Key_Enter, Qt::Key_Space}) {
                            button->forceActiveFocus(Qt::TabFocusReason);
                            key(window, code);
                            auto *list = findItem(window->contentItem(), "TimelineListPanel");
                            if (!require(list && list->isVisible(),
                                         "Return/Enter/Space must activate each document action")) {
                                return;
                            }
                            key(window, Qt::Key_Escape);
                        }
                    }
                }
                finish();
            });
            return;
        }
        if (mode == "flush-failure") {
            const auto target = nt::server::serverSaveTarget();
            if (!require(target.has_value(), "scratch save target must exist")) {
                return;
            }
            nt::server::RemoteHostOptions opts;
            opts.baseUrl = target->server;
            opts.token = target->token;
            opts.expectedInstance = target->expectedInstance;
            auto opened = nt::server::TimelineHost::openRemote(std::move(opts));
            bool deleted = false;
            if (opened) {
                auto host = std::move(opened).value();
                QEventLoop loop;
                struct LoopRecv final : nodetool::Receiver {
                    QPointer<QEventLoop> loop;
                    explicit LoopRecv(QEventLoop* l) : loop(l) {}
                    void post(std::function<void()> fn) override {
                        if (!loop) { return; }
                        QMetaObject::invokeMethod(loop, [l = loop, fn = std::move(fn)]() mutable {
                            if (l) { fn(); }
                        }, Qt::QueuedConnection);
                    }
                };
                auto recv = std::make_shared<LoopRecv>(&loop);
                auto task = host->documents()
                                ->remove(nodetool::documents::DocumentKind::Timeline, target->timelineId.toStdString())
                                .then(recv, [&loop, &deleted](nodetool::Result<void> res) {
                                    deleted = res.has_value();
                                    loop.quit();
                                });
                loop.exec();
                (void)host->shutdown();
            }
            if (!require(deleted,
                         "delete only the scratch current document to force a save failure")) {
                return;
            }
        }
        if (!edit()) {
            return;
        }
        auto *row =
            findItem(window->contentItem(), "TimelineListItem_" + qEnvironmentVariable("NT_TIMELINE_DOCUMENT_CHOOSE"));
        if (!require(row, "chosen scratch timeline must appear in the list")) {
            return;
        }
        click(window, row->mapToScene({row->width() / 2, row->height() / 2}));
        if (mode == "flush-failure") {
            auto *save = qobject_cast<nt::server::AutosaveController *>(editor->property("saver").value<QObject *>());
            if (!require(save && !save->lastError().isEmpty() && editor->isVisible(),
                         "failed flush must keep editor and error")) {
                return;
            }
            auto *actions = findItem(window->contentItem(), "TimelineDocumentActions");
            if (!require(actions && !actions->property("error").toString().isEmpty(),
                         "flush error must be shown by document actions")) {
                return;
            }
            finish();
        } else {
            waitForSwitch(beforeId, qEnvironmentVariable("NT_TIMELINE_DOCUMENT_CHOOSE"));
        }
    });
}
void installCheck() {
    const auto mode = qEnvironmentVariable("NT_TIMELINE_DOCUMENT_CHECK");
    if (mode.isEmpty()) {
        return;
    }
    auto *timer = new QTimer(QCoreApplication::instance());
    timer->setInterval(50);
    QObject::connect(timer, &QTimer::timeout, timer, [timer, mode, activationWait = QElapsedTimer{}]() mutable {
        for (auto *candidate : QGuiApplication::allWindows()) {
            auto *window = qobject_cast<QQuickWindow *>(candidate);
            if (!window || !window->isVisible()) {
                continue;
            }
            for (auto *editor : window->contentItem()->childItems()) {
                if (!editor->property("timeline").isValid()) {
                    continue;
                }
                if (QGuiApplication::focusWindow() != window) {
                    if (!activationWait.isValid()) {
                        qInfo("DOCUMENT CHECK: requesting editor activation (focusWindow null=%d)",
                              QGuiApplication::focusWindow() == nullptr);
                        activationWait.start();
                        window->requestActivate();
                    } else if (activationWait.hasExpired(5000)) {
                        timer->stop();
                        require(false, "editor window must activate before driving input");
                    }
                    return;
                }
                timer->stop();
                QTimer::singleShot(100, window, [window, editor = QPointer(editor), mode] {
                    if (require(QGuiApplication::focusWindow() == window && editor,
                                "editor window must retain focus before driving input")) {
                        drive(window, editor, mode);
                    }
                });
                return;
            }
        }
    });
    timer->start();
    // The sanitize build runs the app several times slower, so its checks pass a longer bound.
    const int timeoutMs = qEnvironmentVariableIntValue("NT_TIMELINE_DOCUMENT_TIMEOUT_MS");
    QTimer::singleShot(timeoutMs > 0 ? timeoutMs : 20000, timer, [] { require(false, "application driver timed out"); });
}
Q_COREAPP_STARTUP_FUNCTION(installCheck)
} // namespace
