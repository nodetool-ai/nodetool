#include "app/CliModes.h"
#include "server/BundledServer.h"
#include "server/TimelineList/TimelineListController.h"
#include "server/TimelineMediaHost.h"
#include <QCommandLineParser>
#include <QEventLoop>
#include <QGuiApplication>
#include <QPointer>
#include <QQuickView>
#include <QTimer>

#include <cstdio>

namespace {
nt::app::StartupResult showTimelines(QCoreApplication&, QCommandLineParser&) {
    auto activeHost = nt::server::activeTimelineHost();
    if (!activeHost || !activeHost->isLocal()) {
        QString serverError;
        if (nt::server::startBundledServer(&serverError).isEmpty() && !serverError.isEmpty()) {
            std::fprintf(stderr, "error: %s\n", qPrintable(serverError));
        }
    }
    nt::server::TimelineListController controller;
    if (activeHost && activeHost->isLocal()) {
        controller.setHost(std::move(activeHost));
    }
    QQuickView view;
    view.setTitle(QStringLiteral("Timelines"));
    view.setResizeMode(QQuickView::SizeRootObjectToView);
    view.setInitialProperties({{"controller", QVariant::fromValue(&controller)}});
    view.setSource(QUrl(QStringLiteral("qrc:/qt/qml/NodeTool/Timeline/qml/TimelineListPanel.qml")));
    if (view.status() != QQuickView::Ready) {
        return 1;
    }
    view.resize(320, 640);
    QString selected;
    QEventLoop loop;
    QObject::connect(&controller, &nt::server::TimelineListController::openRequested, &loop,
        [&selected, &loop, guard = QPointer<QQuickView>(&view)](const QString& source) {
            selected = source;
            if (guard) {
                guard->hide();
            }
            loop.quit();
        });
    QObject::connect(&view, &QQuickWindow::visibleChanged, &loop, [&loop](bool visible) {
        if (!visible) {
            loop.quit();
        }
    });
    const bool quitOnClose = QGuiApplication::quitOnLastWindowClosed();
    QGuiApplication::setQuitOnLastWindowClosed(false);
    view.show();
    loop.exec();
    view.hide();
    QGuiApplication::setQuitOnLastWindowClosed(quitOnClose);
    return selected.isEmpty() ? nt::app::StartupResult{0} : nt::app::StartupResult{selected};
}
const bool startup = nt::app::registerDefaultStartup(showTimelines);
}
