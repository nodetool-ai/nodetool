#include "TimelineDockStore.h"

#include "TimelineDockPolicy.h"
#include "app/Preferences/PreferencesSettings.h"

TimelineDockStore::TimelineDockStore(QObject* parent) : DockLayoutStore(parent) {
    DockHostPolicy policy = nt::dock::makeTimelineDockPolicy();
    // Each call opens the preferences file, so the store holds no settings object.
    policy.loadPersisted = [](const QString& key) { return nt::app::openTimelinePreferences()->value(key).toByteArray(); };
    policy.savePersisted = [](const QString& key, const QByteArray& data) {
        auto settings = nt::app::openTimelinePreferences();
        settings->setValue(key, data);
        settings->sync();
    };
    setPolicy(std::move(policy));
}
