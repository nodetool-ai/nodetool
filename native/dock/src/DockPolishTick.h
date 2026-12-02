#pragma once

#include <QQuickItem>
#include <QtQmlIntegration/qqmlintegration.h>

// UI thread only.
// Coalesces multiple geometry-change notifications into a single tick in the
// window polish pass, which runs before frame sync so hosted panels update once.
class DockPolishTick : public QQuickItem {
    Q_OBJECT
    QML_ELEMENT

public:
    using QQuickItem::QQuickItem;

    Q_INVOKABLE void request() {
        if (window() != nullptr) {
            polish();
        } else {
            emit tick();
        }
    }

signals:
    void tick();

protected:
    void updatePolish() override {
        emit tick();
    }
};
