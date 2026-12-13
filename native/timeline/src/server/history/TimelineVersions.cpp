#include "server/history/TimelineVersions.h"

#include "model/TimelineModel.h"
#include "server/TimelineHost.h"
#include "server/TimelineMediaHost.h"

#include <nodetool/app_host/app_host.h>
#include <nodetool/daemon/client.h>
#include <nodetool/daemon/document_versions.h>
#include <nodetool/session/session.h>

#include <QJsonDocument>
#include <QJsonObject>
#include <QPointer>
#include <QUuid>

#include <algorithm>

namespace nt::server {
namespace {

using nodetool::documents::DocumentKind;

QByteArray bytesOf(const nodetool::Bytes& bytes) {
    const auto view = bytes.view();
    return {reinterpret_cast<const char*>(view.data()), static_cast<qsizetype>(view.size())};
}

QString textOf(const std::string& text) { return QString::fromStdString(text); }

// A row's field under either spelling.
QJsonValue field(const QJsonObject& row, QStringView camel, QStringView snake) {
    const auto value = row.value(camel);
    return value.isUndefined() || value.isNull() ? row.value(snake) : value;
}

// A writer id that is not this app's, so the open document takes the restore
// as an outside change instead of an echo of its own save.
std::string restoreWriter() { return QUuid::createUuid().toString(QUuid::Id128).toStdString(); }

}  // namespace

QList<TimelineVersionRow> timelineVersionRows(const QJsonArray& items) {
    QList<TimelineVersionRow> rows;
    for (const auto& item : items) {
        const auto row = item.toObject();
        const auto version = row.value(u"version");
        if (!version.isDouble()) continue;
        const auto name = row.value(u"name");
        rows.append({version.toInt(), name.isString() ? name.toString() : QString(),
                     field(row, u"saveType", u"save_type").toString(QStringLiteral("autosave")),
                     field(row, u"createdAt", u"created_at").toString(),
                     field(row, u"durationMs", u"duration_ms").toDouble(0)});
    }
    std::ranges::stable_sort(rows, [](const TimelineVersionRow& a, const TimelineVersionRow& b) { return a.version > b.version; });
    return rows;
}

TimelineVersions::TimelineVersions(QObject* parent) : QObject(parent), m_receiver(nodetool::qt::Receiver::create(this)) {
    // NOLINTNEXTLINE(cppcoreguidelines-owning-memory): parented to this
    m_versionModel = new NamedRowsModel({QStringLiteral("version"), QStringLiteral("name"), QStringLiteral("saveType"),
                                         QStringLiteral("createdAt"), QStringLiteral("durationMs")}, this);
    if (auto* hosts = activeHostSignals()) {
        connect(hosts, &ActiveHostSignals::servicesChanged, this, [this] {
            m_loaded = false;
            emit changed();
        });
    }
}

TimelineVersions::~TimelineVersions() = default;

void TimelineVersions::setTimeline(TimelineModel* timeline) {
    if (m_timeline == timeline) return;
    if (m_timeline) disconnect(m_timeline, nullptr, this, nullptr);
    m_timeline = timeline;
    if (timeline) {
        connect(timeline, &TimelineModel::timelineIdChanged, this, [this] {
            if (timelineId() != m_listedFor) {
                setVersions({});
                m_loaded = false;
                emit changed();
            }
        });
    }
    emit timelineChanged();
    emit changed();
}

void TimelineVersions::setVersions(QList<TimelineVersionRow> rows) {
    m_versions = std::move(rows);
    QList<QVariantList> table;
    table.reserve(m_versions.size());
    for (const auto& row : std::as_const(m_versions)) table.append({row.version, row.name, row.saveType, row.createdAt, row.durationMs});
    m_versionModel->setRows(std::move(table));
}

QString TimelineVersions::timelineId() const {
    return m_timeline ? m_timeline->timeline().document().idOr() : QString();
}

bool TimelineVersions::available() const {
    if (timelineId().isEmpty() || !m_timeline || !m_timeline->sourcePath().isEmpty()) return false;
    const auto host = activeTimelineHost();
    if (!host) return false;
    return host->isLocal() ? host->appHost()->daemonClient() != nullptr : host->session() != nullptr;
}

void TimelineVersions::refresh() { run(Call::List, 0, {}); }
void TimelineVersions::save(const QString& name) { run(Call::Create, 0, name.trimmed()); }
void TimelineVersions::restore(int version) { run(Call::Restore, version, {}); }
void TimelineVersions::remove(int version) { run(Call::Delete, version, {}); }

void TimelineVersions::run(Call call, int version, const QString& name) {
    if (m_busy || !available()) return;
    if (call != Call::List && version < 1 && call != Call::Create) return;
    const auto host = activeTimelineHost();
    const std::string id = timelineId().toStdString();
    m_busy = true;
    m_error.clear();
    emit changed();
    QPointer<TimelineVersions> self(this);

    if (host->isLocal()) {
        auto& daemon = *host->appHost()->daemonClient();
        if (call == Call::List) {
            m_task = nodetool::daemon::documentVersions(daemon, DocumentKind::Timeline, id)
                         .then(m_receiver, [self](nodetool::Result<nodetool::Bytes> listed) {
                             if (!self) return;
                             if (!listed) {
                                 self->finish(listed.error());
                                 return;
                             }
                             self->finish(QJsonDocument::fromJson(bytesOf(listed.value())).object().value(u"versions").toArray());
                         });
            return;
        }
        auto op = call == Call::Create ? nodetool::daemon::createDocumentVersion(
                                             daemon, DocumentKind::Timeline, id,
                                             name.isEmpty() ? std::nullopt : std::optional<std::string>(name.toStdString()))
                  : call == Call::Restore ? nodetool::daemon::restoreDocumentVersion(daemon, DocumentKind::Timeline, id, version, restoreWriter())
                                          : nodetool::daemon::deleteDocumentVersion(daemon, DocumentKind::Timeline, id, version);
        m_task = std::move(op).then(m_receiver, [self, call, version](nodetool::Result<nodetool::daemon::Reply> written) {
            if (!self) return;
            if (!written) {
                self->finishWrite(call, version, written.error());
                return;
            }
            self->finishWrite(call, version, true);
        });
        return;
    }

    QJsonObject input{{QStringLiteral("id"), QString::fromStdString(id)}};
    const char* procedure = "timeline.versions.list";
    switch (call) {
    case Call::List: input.insert(QStringLiteral("limit"), 100); break;
    case Call::Create:
        procedure = "timeline.versions.create";
        if (!name.isEmpty()) input.insert(QStringLiteral("name"), name);
        break;
    case Call::Restore:
        procedure = "timeline.versions.restore";
        input.insert(QStringLiteral("version"), version);
        input.insert(QStringLiteral("editingInstance"), QString::fromStdString(restoreWriter()));
        break;
    case Call::Delete:
        procedure = "timeline.versions.delete";
        input.insert(QStringLiteral("version"), version);
        break;
    }
    const auto encoded = QJsonDocument(input).toJson(QJsonDocument::Compact).toStdString();
    m_task = host->session()
                 ->callTrpc(procedure, encoded, call != Call::List, nodetool::Priority::Interactive)
                 .then(m_receiver, [self, call, version](nodetool::Result<std::string> answer) {
                     if (!self) return;
                     if (call == Call::List) {
                         if (!answer) {
                             self->finish(answer.error());
                             return;
                         }
                         self->finish(QJsonDocument::fromJson(QByteArray::fromStdString(answer.value())).array());
                         return;
                     }
                     if (!answer) {
                         self->finishWrite(call, version, answer.error());
                         return;
                     }
                     self->finishWrite(call, version, true);
                 });
}

void TimelineVersions::finish(nodetool::Result<QJsonArray> listed) {
    m_busy = false;
    m_loaded = true;
    m_listedFor = timelineId();
    if (listed) {
        setVersions(timelineVersionRows(listed.value()));
    } else {
        m_error = textOf(listed.error().message);
    }
    emit changed();
}

void TimelineVersions::finishWrite(Call call, int version, nodetool::Result<bool> written) {
    m_busy = false;
    if (!written) {
        m_error = textOf(written.error().message);
        emit changed();
        return;
    }
    if (call == Call::Restore) emit restored(version);
    emit changed();
    refresh();
}

}  // namespace nt::server
