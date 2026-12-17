#pragma once

#include "DockLayoutStore.h"

#include <QtQmlIntegration/qqmlintegration.h>

// UI thread only. The timeline editor's DockLayoutStore: the timeline dock policy,
// persisted in the timeline preferences under nodetool.timeline-layout.v1.
class TimelineDockStore : public DockLayoutStore {
    Q_OBJECT
    QML_ELEMENT
public:
    explicit TimelineDockStore(QObject* parent = nullptr);
};
