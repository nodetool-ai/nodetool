#pragma once
#include "ActivitySource.h"

#include <QStringList>

// A scripted ActivitySource. A test sets the state fields, calls update(), and
// reads the calls the model or the panel made. UI thread only.
class FakeActivitySource : public ActivitySource {
    Q_OBJECT
public:
    using ActivitySource::ActivitySource;
    QVariantList rowsValue;
    bool busyValue = false;
    bool connectedValue = true;
    bool hasMoreValue = false;
    QString errorValue;
    QString scopeValue;
    QString lastUpdatedValue;
    QStringList cancelled;
    QStringList cancelledSources;
    int refreshes = 0;
    int loads = 0;
    QVariantList rows() const override { return rowsValue; }
    bool busy() const override { return busyValue; }
    bool connected() const override { return connectedValue; }
    bool hasMore() const override { return hasMoreValue; }
    QString error() const override { return errorValue; }
    QString scopeLabel() const override { return scopeValue; }
    QString lastUpdated() const override { return lastUpdatedValue; }
    void refresh() override { ++refreshes; }
    void loadMore() override { ++loads; }
    void cancel(const QString& id, const QString& source) override { cancelled.append(id); cancelledSources.append(source); }
    void update() { emit changed(); }
    static QVariantMap row(const QString& id, const QString& source, const QString& status, bool cancellable) {
        return {{"id", id}, {"source", source}, {"title", "A render with a long descriptive name that wraps"},
            {"kind", "Render"}, {"status", status}, {"detail", "Provider state: processing"}, {"progress", -1.0},
            {"cost", "0.125 USD / generation"}, {"cancellable", cancellable}};
    }
};
