#include "ai/catalog/EntityReferenceController.h"
#include "ai/catalog/ModelCatalog.h"
#include "server/SessionRpc.h"
#include "server/ServerSource.h"
#include <QHash>
#include <QPointer>
#include <QSet>
#include <QThread>
#include <QTimer>

EntityReferenceController::EntityReferenceController(QObject* parent)
    : QObject(parent),
      m_receiver(nodetool::qt::Receiver::create(this)),
      m_workStop(std::make_shared<std::stop_source>()) {
    QTimer::singleShot(0, this, &EntityReferenceController::reload);
}
EntityReferenceController::~EntityReferenceController() {
    if (m_workStop) {
        m_workStop->request_stop();
    }
    m_receiver.reset();
}
void EntityReferenceController::configure(const QUrl& server, const QString& token) {
    m_server = server;
    m_token = token;
    clear();
    reload();
}
void EntityReferenceController::setProjectId(const QString& id) {
    if (id == m_projectId) return;
    m_projectId = id;
    clear();
    reload();
}
void EntityReferenceController::clear() {
    m_selectedIds.clear();
    emit changed();
}
QVariantList EntityReferenceController::selectedEntities() const {
    QHash<QString, QVariant> byId;
    for (const auto& entity : m_entities) byId.insert(entity.toMap().value("id").toString(), entity);
    QVariantList result;
    for (const auto& id : m_selectedIds) {
        if (byId.contains(id.toString())) result.append(byId.value(id.toString()));
    }
    return result;
}
void EntityReferenceController::toggleEntity(const QString& id) {
    if (m_selectedIds.contains(id)) {
        m_selectedIds.removeAll(id);
        emit changed();
        return;
    }
    for (const auto& entity : m_entities) {
        if (entity.toMap().value("id").toString() == id) {
            m_selectedIds.append(id);
            emit changed();
            return;
        }
    }
}
void EntityReferenceController::reload() {
    if (m_workStop) {
        m_workStop->request_stop();
    }
    m_workStop = std::make_shared<std::stop_source>();
    const auto revision = ++m_revision;
    auto server = m_server;
    auto token = m_token;
    QString timelineId;
    if (server.isEmpty()) {
        if (const auto target = nt::server::serverSaveTarget()) {
            server = target->server;
            token = target->token;
            timelineId = target->timelineId;
        }
    }
    m_error.clear();
    if (server.isEmpty()) {
        m_entities.clear();
        m_selectedIds.clear();
        m_loading = false;
        m_error = QStringLiteral("Open a server timeline to choose entities.");
        emit changed();
        return;
    }
    m_loading = true;
    emit changed();
    const auto project = m_projectId;
    const QPointer<EntityReferenceController> guard(this);
    const std::weak_ptr<nodetool::qt::Receiver> weakReceiver = m_receiver;
    const std::stop_token workStop = m_workStop->get_token();
    auto* worker = QThread::create([guard, weakReceiver, server, token, timelineId, project, revision, workStop] {
        if (workStop.stop_requested()) return;
        nt::server::SessionRpcClient client(server, token);
        QString scopedProject = project;
        QString error;
        if (scopedProject.isEmpty() && !timelineId.isEmpty()) {
            const auto timeline = client.getTimeline(timelineId, workStop);
            if (!timeline.ok()) error = timeline.describe();
            else scopedProject = timeline.data.toObject().value("projectId").toString();
        }
        if (scopedProject.isEmpty()) scopedProject = QStringLiteral("default");
        QVariantList entities;
        bool complete = false;
        if (error.isEmpty() && !workStop.stop_requested()) {
            QJsonArray allAssets;
            QSet<QString> seenAssetIds;
            QSet<QString> seenCursors;
            QString cursor;
            for (;;) {
                if (workStop.stop_requested()) break;
                QJsonObject query{{"query", ""}, {"page_size", 200}, {"project_id", scopedProject}, {"kind", "entity"}};
                if (!cursor.isEmpty()) query.insert("cursor", cursor);
                const auto result = client.query(QStringLiteral("assets.search"), query, workStop);
                if (!result.ok()) {
                    error = result.describe();
                    break;
                }
                const auto payload = result.data.toObject();
                for (const auto& entry : payload.value("assets").toArray()) {
                    const auto obj = entry.toObject();
                    const auto id = obj.value("id").toString();
                    if (!id.isEmpty() && seenAssetIds.contains(id)) continue;
                    if (!id.isEmpty()) seenAssetIds.insert(id);
                    allAssets.append(entry);
                }
                const auto nextCursor = payload.value("next_cursor").toString();
                if (nextCursor.isEmpty()) {
                    complete = true;
                    break;
                }
                if (seenCursors.contains(nextCursor)) {
                    // Repeated cursor indicates an incomplete listing; preserve selections.
                    break;
                }
                seenCursors.insert(nextCursor);
                cursor = nextCursor;
            }
            if (error.isEmpty() && !workStop.stop_requested()) {
                entities = nt::ai::catalogEntities(allAssets);
            }
        }
        if (workStop.stop_requested()) return;
        if (auto rx = weakReceiver.lock()) {
            rx->post([guard, revision, entities, error, complete] {
                if (!guard || guard->m_revision != revision) return;
                if (error.isEmpty()) {
                    guard->m_entities = entities;
                    if (complete) {
                        QSet<QString> available;
                        for (const auto& entity : entities) available.insert(entity.toMap().value("id").toString());
                        for (auto it = guard->m_selectedIds.begin(); it != guard->m_selectedIds.end();) {
                            if (!available.contains(it->toString())) it = guard->m_selectedIds.erase(it);
                            else ++it;
                        }
                    }
                }
                guard->m_error = error;
                guard->m_loading = false;
                emit guard->changed();
            });
        }
    });
    connect(worker, &QThread::finished, worker, &QObject::deleteLater);
    worker->start();
}
