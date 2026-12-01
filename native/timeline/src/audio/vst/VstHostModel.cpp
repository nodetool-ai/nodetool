#include "audio/vst/VstHostModel.h"
#include "audio/vst/VstLiveChannel.h"

#include "audio/NodeJson.h"
#include "model/TimelineModel.h"
#include <QJsonArray>
#include <QPointer>
#include <QUuid>

namespace nt::audio::vst {

VstHostModel::VstHostModel(QObject* parent) : QObject(parent), m_client(sharedVstHostClient()) {
    connect(m_client.get(), &VstHostClient::stateRestored, this, [this](const QString& instance, const QString& state, const QString& error, quint64 generation) {
        auto pending = m_restorations.find(instance);
        if (pending == m_restorations.end()) { return; }
        if (pending.value() != generation) { return; }
        m_restorations.erase(pending);
        setLastError(error);
        if (error.isEmpty()) {
            const auto slot = m_documentSlots.constFind(instance);
            sharedVstLivePool().noteStateFromEditor(instance,
                slot == m_documentSlots.cend() ? state : slot->value("state").toString());
        }
    });
    connect(m_client.get(), &VstHostClient::scanFinished, this, [this](const QVariantList& plugins, const QString& error) {
        m_scanning = false;
        emit scanningChanged();
        if (!error.isEmpty()) {
            setLastError(error);
            return;
        }
        setLastError({});
        m_allPlugins = plugins;
        m_instruments.clear();
        m_effects.clear();
        for (const QVariant& entry : plugins) {
            const QVariantMap map = entry.toMap();
            if (map.value(QStringLiteral("isInstrument")).toBool()) {
                m_instruments.append(map);
            } else {
                m_effects.append(map);
            }
        }
        m_scanned = true;
        emit pluginsChanged();
    });

    connect(m_client.get(), &VstHostClient::editorOpened, this, [this](const QString& instance, const QString& error) {
        if (!error.isEmpty()) {
            setLastError(error);
            if (m_openEditors.removeAll(instance) > 0) emit openEditorsChanged();
            return;
        }
        setLastError({});
        sharedVstLivePool().setEditorOpen(instance, true);
        if (!m_openEditors.contains(instance)) {
            m_openEditors.append(instance);
            emit openEditorsChanged();
        }
    });

    connect(m_client.get(), &VstHostClient::editorClosedReply, this, [this](const QString& instance) {
        sharedVstLivePool().setEditorOpen(instance, false);
        if (m_openEditors.removeAll(instance) > 0) emit openEditorsChanged();
    });

    connect(m_client.get(), &VstHostClient::pluginStateChanged, this, [this](const QString& instance, const QString& state, quint64 generation) {
        if (generation != m_generations.value(instance)) { return; }
        sharedVstLivePool().noteStateFromEditor(instance, state);
        noteEditorState(instance, state);
        emit pluginStateChanged(instance, state);
    });

    connect(m_client.get(), &VstHostClient::pluginEditorClosed, this, [this](const QString& instance, const QString& state, quint64 generation) {
        sharedVstLivePool().setEditorOpen(instance, false);
        if (m_openEditors.removeAll(instance) > 0) emit openEditorsChanged();
        if (generation != m_generations.value(instance)) { return; }
        sharedVstLivePool().noteStateFromEditor(instance, state);
        noteEditorState(instance, state);
        emit pluginEditorClosed(instance, state);
    });

    connect(m_client.get(), &VstHostClient::hostExited, this, [this]() {
        m_restorations.clear();
        sharedVstLivePool().evictAll(nullptr);
        if (!m_openEditors.isEmpty()) {
            m_openEditors.clear();
            emit openEditorsChanged();
        }
        if (m_scanning) {
            m_scanning = false;
            emit scanningChanged();
        }
    });
}

void VstHostModel::followTimeline(TimelineModel* timeline) {
    if (m_timeline == timeline) { return; }
    disconnect(m_documentConnection);
    m_timeline = timeline;
    m_documentSlots.clear();
    m_hasDocument = false;
    if (!timeline) { return; }
    synchronizeDocument();
    m_documentConnection = connect(timeline, &TimelineModel::changed, this, [self = QPointer<VstHostModel>(this)](const ChangeSet& changes) {
        if (self && (changes.fullReplacement || !changes.tracks.isEmpty() || changes.documentFields.contains("master"))) { self->synchronizeDocument(); }
    });
}

void VstHostModel::noteEditorState(const QString& instance, const QString& state) {
    auto slot = m_documentSlots.find(instance);
    if (slot != m_documentSlots.end()) { slot->insert("state", state); }
}

void VstHostModel::synchronizeDocument() {
    if (!m_timeline) { return; }
    QMap<QString, QJsonObject> nextSlots;
    const auto add = [&nextSlots](const QString& key, bool valid, const QJsonObject& slot) {
        if (valid) { nextSlots.insert(key, slot); }
    };
    for (const auto& track : m_timeline->timeline().tracks) {
        const auto& node = track.node.get();
        const auto id = node.idOr();
        const auto instrument = nt::audio::nodejson::vstInstrument(node);
        // json-boundary: the slot is stored and compared as JSON in m_documentSlots and sent to the host
        add("inst:" + id, instrument.isVst && !instrument.path.isEmpty(), nt::audio::nodejson::instrumentJson(node));
        for (const auto& effect : nt::audio::nodejson::trackEffects(node)) {
            const auto read = nt::audio::nodejson::effectRead(effect);
            // json-boundary: the slot is stored and compared as JSON in m_documentSlots and sent to the host
            add("fx:" + id + ":" + read.id, read.type == u"vst" && !read.path.isEmpty(),
                nt::schema::toJson_TrackEffect(effect).toObject());
        }
    }
    for (const auto& effect : nt::audio::nodejson::masterEffects(m_timeline->timeline())) {
        const auto read = nt::audio::nodejson::effectRead(effect);
        // json-boundary: the slot is stored and compared as JSON in m_documentSlots and sent to the host
        add("master-fx:" + read.id, read.type == u"vst" && !read.path.isEmpty(),
            nt::schema::toJson_TrackEffect(effect).toObject());
    }
    for (auto it = m_documentSlots.cbegin(); it != m_documentSlots.cend(); ++it) {
        if (!nextSlots.contains(it.key())) {
            closeEditor(it.key());
            m_client->disposeAsync(it.key());
        }
    }
    for (auto it = nextSlots.cbegin(); it != nextSlots.cend(); ++it) {
        const auto previous = m_documentSlots.constFind(it.key());
        if (m_hasDocument && (previous == m_documentSlots.cend() ||
            previous->value("plugin") != it->value("plugin") || previous->value("state") != it->value("state"))) {
            if (previous != m_documentSlots.cend() && previous->value("plugin") != it->value("plugin")) {
                closeEditor(it.key());
            }
            const auto generation = ++m_generations[it.key()];
            m_restorations.insert(it.key(), generation);
            m_client->restoreStateAsync(it.key(), it.value(), generation);
        }
    }
    m_documentSlots = std::move(nextSlots);
    m_hasDocument = true;
}

bool VstHostModel::available() const { return m_client && m_client->available(); }

QString VstHostModel::statusReason() const { return m_client ? m_client->unavailableReason() : QString(); }

void VstHostModel::scan(bool rescan) {
    if (!m_client || m_scanning) return;
    if (!available()) {
        emit statusChanged();
        setLastError(statusReason());
        return;
    }
    m_scanning = true;
    setLastError({});
    emit scanningChanged();
    m_client->scanAsync(rescan);
}

void VstHostModel::openEditor(const QString& instance, const QString& path, const QString& uid,
                              const QString& state, const QString& title) {
    if (!m_client || instance.isEmpty() || path.isEmpty() || uid.isEmpty()) return;
    setLastError({});
    m_client->openEditorAsync(instance, path, uid, state, title, m_generations.value(instance));
}

void VstHostModel::closeEditor(const QString& instance) {
    if (!m_client || instance.isEmpty()) return;
    m_client->closeEditorAsync(instance);
}

void VstHostModel::closeAllEditors() {
    const QStringList open = m_openEditors;
    for (const QString& instance : open) {
        closeEditor(instance);
    }
}

bool VstHostModel::isEditorOpen(const QString& instance) const { return m_openEditors.contains(instance); }

QVariantMap VstHostModel::makeVstEffect(const QVariantMap& plugin) const {
    QVariant pluginVal;
    if (!plugin.value(QStringLiteral("path")).toString().isEmpty() &&
        !plugin.value(QStringLiteral("uid")).toString().isEmpty()) {
        pluginVal = QVariantMap{
            {QStringLiteral("uid"), plugin.value(QStringLiteral("uid")).toString()},
            {QStringLiteral("name"), plugin.value(QStringLiteral("name")).toString()},
            {QStringLiteral("vendor"), plugin.value(QStringLiteral("vendor")).toString()},
            {QStringLiteral("path"), plugin.value(QStringLiteral("path")).toString()},
            {QStringLiteral("format"), plugin.value(QStringLiteral("format"), QStringLiteral("vst3")).toString()},
        };
    }
    return QVariantMap{
        {QStringLiteral("id"), QUuid::createUuid().toString(QUuid::Id128)},
        {QStringLiteral("type"), QStringLiteral("vst")},
        {QStringLiteral("enabled"), true},
        {QStringLiteral("plugin"), pluginVal},
        {QStringLiteral("state"), QVariant()},
        {QStringLiteral("wet"), 1.0},
    };
}

QVariantMap VstHostModel::makeVstInstrument(const QVariantMap& plugin, double gainDb) const {
    QVariant pluginVal;
    if (!plugin.value(QStringLiteral("path")).toString().isEmpty() &&
        !plugin.value(QStringLiteral("uid")).toString().isEmpty()) {
        pluginVal = QVariantMap{
            {QStringLiteral("uid"), plugin.value(QStringLiteral("uid")).toString()},
            {QStringLiteral("name"), plugin.value(QStringLiteral("name")).toString()},
            {QStringLiteral("vendor"), plugin.value(QStringLiteral("vendor")).toString()},
            {QStringLiteral("path"), plugin.value(QStringLiteral("path")).toString()},
            {QStringLiteral("format"), plugin.value(QStringLiteral("format"), QStringLiteral("vst3")).toString()},
        };
    }
    return QVariantMap{
        {QStringLiteral("type"), QStringLiteral("vst")},
        {QStringLiteral("plugin"), pluginVal},
        {QStringLiteral("state"), QVariant()},
        {QStringLiteral("gainDb"), gainDb},
    };
}

void VstHostModel::setLastError(const QString& error) {
    if (m_lastError == error) return;
    m_lastError = error;
    emit lastErrorChanged();
}

}  // namespace nt::audio::vst
