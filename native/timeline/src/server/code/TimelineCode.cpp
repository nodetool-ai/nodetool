#include "server/code/TimelineCode.h"

#include "model/TimelineModel.h"
#include "server/TimelineHost.h"
#include "server/TimelineMediaHost.h"

#include <nodetool/session/session.h>

#include <QJsonDocument>
#include <QJsonObject>
#include <QPointer>

namespace nt::server {
namespace {

QStringList stringsOf(const QJsonValue& value) {
    QStringList out;
    for (const auto& item : value.toArray()) {
        if (item.isString()) out.append(item.toString());
    }
    return out;
}

QList<TimelineCodeConflict> conflictsOf(const QJsonValue& value) {
    QList<TimelineCodeConflict> out;
    for (const auto& item : value.toArray()) {
        const auto row = item.toObject();
        out.append({row.value(u"scene").toString(), row.value(u"reason").toString()});
    }
    return out;
}

}  // namespace

QList<TimelineCodeScene> timelineCodeScenes(const QJsonArray& scenes) {
    QList<TimelineCodeScene> out;
    for (const auto& item : scenes) {
        const auto row = item.toObject();
        const auto name = row.value(u"name").toString();
        if (name.isEmpty()) continue;
        out.append({name, row.value(u"groupId").toString(), row.value(u"edited").toBool()});
    }
    return out;
}

LocalTimelineCode localTimelineCode(const nt::schema::Document& document) {
    LocalTimelineCode out;
    const auto& stored = document.source();
    if (!stored || !stored->value) return out;
    const auto& source = stored->value->get();
    out.code = source.code;
    out.bakedAt = source.bakedAt;
    // A scene's group is the clip that records it as its sourceScene.
    QHash<QString, QString> groups;
    for (const auto& clip : document.clips) {
        const auto scene = clip->sourceSceneOr();
        if (!scene.isEmpty()) groups.insert(scene, clip->idOr());
    }
    const auto recorded = source.scenes.toObject();
    for (auto it = recorded.begin(); it != recorded.end(); ++it) {
        const auto group = groups.value(it.key());
        // Without the server's hash only a missing group is known to be edited.
        out.scenes.append({it.key(), group, group.isEmpty()});
    }
    return out;
}

TimelineCode::TimelineCode(QObject* parent) : QObject(parent), m_receiver(nodetool::qt::Receiver::create(this)) {
    m_sceneModel = new NamedRowsModel({QStringLiteral("name"), QStringLiteral("groupId"), QStringLiteral("edited")}, this);  // NOLINT(cppcoreguidelines-owning-memory): parented to this
    m_conflictModel = new NamedRowsModel({QStringLiteral("scene"), QStringLiteral("reason")}, this);  // NOLINT(cppcoreguidelines-owning-memory): parented to this
    if (auto* hosts = activeHostSignals()) {
        connect(hosts, &ActiveHostSignals::servicesChanged, this, [this] {
            m_loaded = false;
            publish();
            emit changed();
        });
    }
}

TimelineCode::~TimelineCode() = default;

void TimelineCode::setTimeline(TimelineModel* timeline) {
    if (m_timeline == timeline) return;
    if (m_timeline) disconnect(m_timeline, nullptr, this, nullptr);
    m_timeline = timeline;
    if (timeline) {
        connect(timeline, &TimelineModel::timelineIdChanged, this, [this] {
            if (timelineId() != m_loadedFor) {
                m_code.clear();
                m_bakedAt.clear();
                m_scenes.clear();
                m_conflicts.clear();
                m_loaded = false;
                publish();
                emit changed();
            }
        });
    }
    emit timelineChanged();
    publish();
    emit changed();
}

QString TimelineCode::timelineId() const {
    return m_timeline ? m_timeline->timeline().document().idOr() : QString();
}

bool TimelineCode::available() const {
    return !timelineId().isEmpty() && m_timeline && m_timeline->sourcePath().isEmpty() && activeTimelineHost();
}

bool TimelineCode::canBake() const {
    const auto host = activeTimelineHost();
    return available() && host && !host->isLocal() && host->session() != nullptr;
}

void TimelineCode::refresh() {
    if (m_busy || !available()) return;
    if (!canBake()) {
        readLocal();
        return;
    }
    run(Call::Get, {});
}

void TimelineCode::bake(const QString& code) {
    if (!code.trimmed().isEmpty()) run(Call::Set, code);
}
void TimelineCode::overwriteScene(const QString& scene) {
    if (!scene.isEmpty()) run(Call::Rebake, scene);
}
void TimelineCode::detachScene(const QString& scene) {
    if (!scene.isEmpty()) run(Call::Detach, scene);
}

void TimelineCode::publish() {
    QList<QVariantList> scenes;
    for (const auto& scene : std::as_const(m_scenes)) scenes.append({scene.name, scene.groupId, scene.edited});
    m_sceneModel->setRows(std::move(scenes));
    QList<QVariantList> conflicts;
    for (const auto& conflict : std::as_const(m_conflicts)) conflicts.append({conflict.scene, conflict.reason});
    m_conflictModel->setRows(std::move(conflicts));
}

void TimelineCode::readLocal() {
    const auto local = localTimelineCode(m_timeline->timeline().document());
    m_code = local.code;
    m_bakedAt = local.bakedAt;
    m_scenes = local.scenes;
    m_error.clear();
    m_loaded = true;
    m_loadedFor = timelineId();
    publish();
    emit changed();
}

void TimelineCode::run(Call call, const QString& argument) {
    if (m_busy || (call == Call::Get ? !available() : !canBake())) return;
    const auto host = activeTimelineHost();
    QJsonObject input{{QStringLiteral("id"), timelineId()}};
    const char* procedure = "timeline.code.get";
    switch (call) {
    case Call::Get: break;
    case Call::Set:
        procedure = "timeline.code.set";
        input.insert(QStringLiteral("code"), argument);
        break;
    case Call::Rebake:
        procedure = "timeline.code.rebake";
        input.insert(QStringLiteral("force"), QJsonArray{argument});
        break;
    case Call::Detach:
        procedure = "timeline.code.detach";
        input.insert(QStringLiteral("scenes"), QJsonArray{argument});
        break;
    }
    m_busy = true;
    m_error.clear();
    publish();
    emit changed();
    QPointer<TimelineCode> self(this);
    const auto encoded = QJsonDocument(input).toJson(QJsonDocument::Compact).toStdString();
    m_task = host->session()
                 ->callTrpc(procedure, encoded, call != Call::Get, nodetool::Priority::Interactive)
                 .then(m_receiver, [self, call, argument](nodetool::Result<std::string> answer) {
                     if (!self) return;
                     nodetool::Result<QJsonObject> parsed =
                         answer ? nodetool::Result<QJsonObject>(
                                      QJsonDocument::fromJson(QByteArray::fromStdString(answer.value())).object())
                                : nodetool::Result<QJsonObject>(answer.error());
                     if (call == Call::Get) {
                         self->finishGet(std::move(parsed));
                     } else {
                         self->finishWrite(call, argument, std::move(parsed));
                     }
                 });
}

void TimelineCode::finishGet(nodetool::Result<QJsonObject> got) {
    m_busy = false;
    m_loaded = true;
    m_loadedFor = timelineId();
    if (!got) {
        m_error = QString::fromStdString(got.error().message);
        publish();
        emit changed();
        return;
    }
    const auto& data = got.value();
    m_code = data.value(u"code").toString();
    m_bakedAt = data.value(u"bakedAt").toString();
    m_scenes = timelineCodeScenes(data.value(u"scenes").toArray());
    publish();
    emit changed();
}

void TimelineCode::finishWrite(Call call, const QString& argument, nodetool::Result<QJsonObject> response) {
    m_busy = false;
    if (!response) {
        m_error = QString::fromStdString(response.error().message);
        publish();
        emit changed();
        return;
    }
    const auto& data = response.value();
    if (call == Call::Detach) {
        // The detached scene no longer conflicts.
        QList<TimelineCodeConflict> kept;
        for (const auto& conflict : std::as_const(m_conflicts)) {
            if (conflict.scene != argument) kept.append(conflict);
        }
        m_conflicts = kept;
    } else {
        m_conflicts = conflictsOf(data.value(u"conflicts"));
        m_bakeErrors = stringsOf(data.value(u"errors"));
        m_bakeWarnings = stringsOf(data.value(u"warnings"));
    }
    emit written();
    publish();
    emit changed();
    run(Call::Get, {});
}

}  // namespace nt::server
