#include "TimelineListController.h"

#include "model/TimelineJson.h"
#include "music/MusicProject.h"
#include "server/TimelineMediaHost.h"

#include <nodetool/core/result.h>
#include <nodetool/documents/documents.h>
#include <nodetool/protocol/generated/projects_codecs.h>
#include <nodetool/protocol/generated/timeline_codecs.h>
#include <nodetool/rows/rows.h>
#include <nodetool/rows/typed.h>

#include <nlohmann/json.hpp>

#include <QDateTime>
#include <QEventLoop>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QMetaObject>
#include <QPointer>
#include <QTimer>
#include <QUuid>

#include <algorithm>
#include <chrono>
#include <cstring>
#include <mutex>
#include <optional>
#include <string>
#include <utility>
#include <vector>

namespace nt::server {
namespace {

// Thread-safe post onto the constructing UI thread via an owned QObject anchor.
// Workers never touch QPointer or stack-allocated QEventLoop objects directly.
class LoopReceiver final : public nodetool::Receiver {
public:
    LoopReceiver() : m_anchor(std::make_unique<QObject>().release()) {}  // released into m_anchor, freed by deleteLater
    ~LoopReceiver() override {
        if (m_anchor) {
            m_anchor->deleteLater();
        }
    }
    LoopReceiver(const LoopReceiver&) = delete;
    LoopReceiver& operator=(const LoopReceiver&) = delete;

    void close() {
        std::lock_guard lock(m_mutex);
        m_closed = true;
    }

    void post(std::function<void()> fn) override {
        {
            std::lock_guard lock(m_mutex);
            if (m_closed) { return; }
        }
        QMetaObject::invokeMethod(m_anchor, std::move(fn), Qt::QueuedConnection);
    }

private:
    QObject* m_anchor;  // owned: deleted through deleteLater on the UI thread in ~LoopReceiver()
    std::mutex m_mutex;
    bool m_closed = false;  // guarded by m_mutex
};

template <class T>
nodetool::Result<T> awaitOnUi(QObject* owner, QPointer<QEventLoop>* activeLoopSlot, nodetool::Op<T> op,
                              int timeoutMs = 30000) {
    struct AwaitState {
        QPointer<QEventLoop> loop;
        std::optional<nodetool::Result<T>> outcome;
    };
    const QPointer<QObject> ownerGuard(owner);
    QEventLoop loop;
    // Shared between the UI event loop and queued completion callbacks so late
    // deliveries after timeout/return never touch destroyed stack frames.
    auto state = std::make_shared<AwaitState>();
    state->loop = &loop;
    QPointer<QEventLoop> prevLoop;
    if (activeLoopSlot) {
        prevLoop = *activeLoopSlot;
        *activeLoopSlot = &loop;
    }
    if (owner) {
        QObject::connect(owner, &QObject::destroyed, &loop, [state] {
            if (state->loop) {
                state->loop->quit();
            }
        });
    }
    auto receiver = std::make_shared<LoopReceiver>();
    QTimer timer;
    timer.setSingleShot(true);
    QObject::connect(&timer, &QTimer::timeout, &loop, [state] {
        if (!state->outcome) {
            state->outcome.emplace(nodetool::Error{nodetool::Errc::Timeout, "request timed out", {}, true});
        }
        if (state->loop) {
            state->loop->quit();
        }
    });
    auto task = std::move(op).then(receiver, [state](nodetool::Result<T> res) mutable {
        if (!state->loop) { return; }
        if (!state->outcome) {
            state->outcome.emplace(std::move(res));
        }
        state->loop->quit();
    });
    if (!state->outcome) {
        timer.start(timeoutMs);
        loop.exec();
    }
    timer.stop();
    // Cancel in-flight task and detach receiver before destroying stack QEventLoop.
    task = {};
    receiver->close();
    state->loop.clear();
    if (ownerGuard && activeLoopSlot) {
        *activeLoopSlot = prevLoop;
    }
    if (!state->outcome) {
        return nodetool::Error{nodetool::Errc::Cancelled, "request cancelled", {}};
    }
    return std::move(*state->outcome);
}

nodetool::Bytes bytesOfJson(const QJsonObject& obj) {
    const QByteArray encoded = QJsonDocument(obj).toJson(QJsonDocument::Compact);
    std::vector<std::byte> raw(static_cast<std::size_t>(encoded.size()));
    if (!raw.empty()) {
        std::memcpy(raw.data(), encoded.constData(), raw.size());
    }
    return nodetool::Bytes(std::move(raw));
}

QByteArray bytesToQByteArray(const nodetool::Bytes& bytes) {
    const auto view = bytes.view();
    return QByteArray(reinterpret_cast<const char*>(view.data()), static_cast<qsizetype>(view.size()));
}

QJsonDocument parseBytes(const nodetool::Bytes& bytes, bool* ok = nullptr) {
    QJsonParseError err{};
    auto doc = QJsonDocument::fromJson(bytesToQByteArray(bytes), &err);
    if (ok) { *ok = (err.error == QJsonParseError::NoError && !doc.isNull()); }
    return doc;
}

QJsonDocument parseStdString(const std::string& text, bool* ok = nullptr) {
    QJsonParseError err{};
    auto doc = QJsonDocument::fromJson(QByteArray::fromStdString(text), &err);
    if (ok) { *ok = (err.error == QJsonParseError::NoError && !doc.isNull()); }
    return doc;
}

QString describeHostError(const nodetool::Error& error) {
    if (error.code == nodetool::Errc::WrongServer) {
        return error.message.empty()
                   ? QStringLiteral("WRONG_SERVER")
                   : QStringLiteral("%1 (WRONG_SERVER)").arg(QString::fromStdString(error.message));
    }
    if (!error.message.empty()) {
        return QString::fromStdString(error.message);
    }
    switch (error.code) {
    case nodetool::Errc::NotFound: return QStringLiteral("Not found");
    case nodetool::Errc::Conflict: return QStringLiteral("Conflict");
    case nodetool::Errc::Unauthorized: return QStringLiteral("Unauthorized");
    case nodetool::Errc::NotGranted: return QStringLiteral("Forbidden");
    case nodetool::Errc::WrongServer: return QStringLiteral("Wrong server");
    case nodetool::Errc::Timeout: return QStringLiteral("Request timed out");
    case nodetool::Errc::Offline: return QStringLiteral("Server unreachable");
    default: return QStringLiteral("Request failed");
    }
}

QVariantMap projectToVariantMap(const nodetool::rows::Project& project) {
    auto normalized = project;
    if (normalized.isPersonal || normalized.kind == "personal") {
        normalized.isPersonal = true;
        normalized.omittedFields_.reset(nodetool::protocol::projects::ProjectResponse::kOmitted_isPersonal);
    }
    const std::string dumped = nodetool::protocol::projects::toJson_ProjectResponse(normalized).dump();
    return QJsonDocument::fromJson(QByteArray::fromStdString(dumped)).object().toVariantMap();
}

QVariantMap timelineListItemToVariantMap(const nodetool::protocol::timeline::TimelineSequenceListItem& item) {
    using Item = nodetool::protocol::timeline::TimelineSequenceListItem;
    QVariantMap row;
    if (!item.extras.empty()) {
        nlohmann::json extraObj = nlohmann::json::object();
        for (const auto& [key, val] : item.extras) {
            extraObj[key] = nodetool::protocol::timeline::toJson(val);
        }
        row = QJsonDocument::fromJson(QByteArray::fromStdString(extraObj.dump())).object().toVariantMap();
    }
    if (!item.omittedFields_.test(Item::kOmitted_id)) {
        row.insert(QStringLiteral("id"), QString::fromStdString(item.id));
    }
    if (!item.omittedFields_.test(Item::kOmitted_projectId)) {
        row.insert(QStringLiteral("projectId"), QString::fromStdString(item.projectId));
    }
    if (!item.omittedFields_.test(Item::kOmitted_name)) {
        row.insert(QStringLiteral("name"), QString::fromStdString(item.name));
    }
    if (!item.omittedFields_.test(Item::kOmitted_updatedAt)) {
        row.insert(QStringLiteral("updatedAt"), QString::fromStdString(item.updatedAt));
    }
    return row;
}

std::vector<nodetool::protocol::timeline::TimelineSequenceListItem> decodeTimelineList(const nodetool::Bytes& bytes) {
    const auto view = bytes.view();
    if (view.empty()) { return {}; }
    const std::string_view text(reinterpret_cast<const char*>(view.data()), view.size());  // NOLINT(cppcoreguidelines-pro-type-reinterpret-cast): UTF-8 JSON bytes
    const nlohmann::json parsed = nlohmann::json::parse(text, nullptr, false);
    if (parsed.is_discarded()) { return {}; }
    const nlohmann::json* items = nullptr;
    if (parsed.is_array()) {
        items = &parsed;
    } else if (parsed.is_object()) {
        if (const auto it = parsed.find("timelines"); it != parsed.end() && it->is_array()) {
            items = &(*it);
        } else if (const auto itemsIt = parsed.find("items"); itemsIt != parsed.end() && itemsIt->is_array()) {
            items = &(*itemsIt);
        }
    }
    if (!items) { return {}; }
    std::vector<nodetool::protocol::timeline::TimelineSequenceListItem> out;
    out.reserve(items->size());
    for (const auto& entry : *items) {
        if (entry.is_object()) {
            out.push_back(nodetool::protocol::timeline::fromJson_TimelineSequenceListItem(entry));
        }
    }
    return out;
}

}  // namespace

TimelineListController::TimelineListController(QObject* parent) : QObject(parent) {
    if (auto active = activeTimelineHost(); active && active->isLocal()) {
        m_host = std::move(active);
        return;
    }
    const QUrl server(qEnvironmentVariable("NODETOOL_SERVER_URL", QStringLiteral("http://localhost:7777")));
    const QString token = qEnvironmentVariable("NODETOOL_API_TOKEN");
    const QString instance = qEnvironmentVariable("NODETOOL_TIMELINE_EXPECT_INSTANCE");
    m_server = server;
    if (m_server.isValid() && !m_server.host().isEmpty() &&
        (m_server.scheme() == u"http" || m_server.scheme() == u"https")) {
        if (auto active = activeTimelineHost();
            active && active->isRemote() && active->baseUrl() == m_server && active->token() == token &&
            active->expectedInstance() == instance) {
            m_host = std::move(active);
            return;
        }
        RemoteHostOptions opts;
        opts.baseUrl = m_server;
        opts.token = token;
        opts.expectedInstance = instance;
        if (auto opened = TimelineHost::openRemote(std::move(opts))) {
            m_host = std::move(opened).value();
            m_ownsHostShutdown = true;
        }
    }
}

TimelineListController::TimelineListController(std::shared_ptr<TimelineHost> host, QObject* parent)
    : QObject(parent), m_host(std::move(host)) {
    if (m_host && m_host->isRemote()) {
        m_server = m_host->baseUrl();
    }
}

TimelineListController::TimelineListController(QUrl server, QString token, QString instance, QObject* parent)
    : QObject(parent), m_server(std::move(server)) {
    if (m_server.isValid() && !m_server.host().isEmpty() &&
        (m_server.scheme() == u"http" || m_server.scheme() == u"https")) {
        RemoteHostOptions opts;
        opts.baseUrl = m_server;
        opts.token = std::move(token);
        opts.expectedInstance = std::move(instance);
        if (auto opened = TimelineHost::openRemote(std::move(opts))) {
            m_host = std::move(opened).value();
            m_ownsHostShutdown = true;
        }
    }
}

TimelineListController::~TimelineListController() {
    if (m_activeLoop) {
        m_activeLoop->quit();
    }
    if (m_host && m_ownsHostShutdown) {
        retireTimelineHostAsync(std::move(m_host));
    }
    m_host.reset();
}

void TimelineListController::setHost(std::shared_ptr<TimelineHost> host) {
    if (m_host == host) { return; }
    ++m_hostGeneration;
    if (m_activeLoop) {
        m_activeLoop->quit();
    }
    if (m_host && m_ownsHostShutdown) {
        retireTimelineHostAsync(std::move(m_host));
    }
    m_host = std::move(host);
    m_ownsHostShutdown = false;
    m_server = (m_host && m_host->isRemote()) ? m_host->baseUrl() : QUrl{};
    emit changed();
}

bool TimelineListController::hostStillValid(quint64 expectedGeneration) const {
    return m_hostGeneration == expectedGeneration && m_host && m_host->rows() && m_host->documents();
}

bool TimelineListController::canCreateTimeline() const {
    if (!m_host) { return false; }
    if (m_host->isRemote()) { return true; }
    return m_host->supports("documents.create");
}

bool TimelineListController::canDeleteTimeline() const {
    if (!m_host) { return false; }
    if (m_host->isRemote()) { return true; }
    return m_host->supports("documents.remove");
}

bool TimelineListController::canCreateProject() const {
    if (!m_host) { return false; }
    if (m_host->isRemote()) { return true; }
    return m_host->supports("projects.create");
}

bool TimelineListController::begin() {
    if (m_busy) {
        return false;
    }
    if (!m_host || !m_host->rows() || !m_host->documents()) {
        finish(QStringLiteral("Configure NODETOOL_SERVER_URL to load timelines."));
        return false;
    }
    const QPointer<TimelineListController> self(this);
    m_error.clear();
    m_busy = true;
    emit changed();
    if (!self) {
        return false;
    }
    if (!m_host || !m_host->rows() || !m_host->documents()) {
        finish(QStringLiteral("Configure NODETOOL_SERVER_URL to load timelines."));
        return false;
    }
    return true;
}

void TimelineListController::finish(const QString& error) {
    m_error = error;
    m_busy = false;
    emit changed();
}

QVariantMap TimelineListController::find(const QString& id) const {
    for (const auto& row : m_documents) {
        if (row.toMap().value(QStringLiteral("id")).toString() == id) {
            return row.toMap();
        }
    }
    return {};
}

QString TimelineListController::dateGroup(const QString& updatedAt) {
    const auto date = QDateTime::fromString(updatedAt, Qt::ISODateWithMs).toLocalTime().date();
    const auto now = QDateTime::currentDateTime().date();  // local days, as relativeDateGroup on the web
    const auto days = date.daysTo(now);
    if (!date.isValid()) {
        return {};
    }
    if (days == 0) {
        return QStringLiteral("Today");
    }
    if (days == 1) {
        return QStringLiteral("Yesterday");
    }
    if (days < 7) {
        return QStringLiteral("%1 days ago").arg(days);
    }
    // relativeTime uses completed calendar years/months, then whole weeks.
    const auto past = QDateTime::fromString(updatedAt, Qt::ISODateWithMs).toLocalTime();
    const auto current = QDateTime::currentDateTime();
    auto years = current.date().year() - past.date().year();
    if (past.addYears(years) > current) {
        --years;
    }
    auto months = (current.date().year() - past.date().year()) * 12 + current.date().month() - past.date().month();
    if (past.addMonths(months) > current) {
        --months;
    }
    const auto label = [](qint64 count, const QString& unit) {
        return QStringLiteral("%1 %2%3 ago").arg(count).arg(unit, count == 1 ? QString() : QStringLiteral("s"));
    };
    if (years >= 1) {
        return label(years, QStringLiteral("year"));
    }
    if (months >= 1) {
        return label(months, QStringLiteral("month"));
    }
    const auto wholeDays = past.date().daysTo(current.date()) - (current.time() < past.time() ? 1 : 0);
    return wholeDays >= 7 ? label(wholeDays / 7, QStringLiteral("week")) : label(wholeDays, QStringLiteral("day"));
}

void TimelineListController::reloadDocuments() {
    const QPointer<TimelineListController> self(this);
    const quint64 hostGen = m_hostGeneration;
    if (!m_host || !m_host->rows()) {
        m_error = QStringLiteral("Host unavailable.");
        return;
    }
    nodetool::rows::ListOptions listOpts;
    listOpts.projectId = m_projectId.toStdString();
    const std::string query = nodetool::rows::serializeListOptions(nodetool::rows::Kind::Timeline, listOpts);
    const auto result = awaitOnUi(
        this, &m_activeLoop,
        m_host->rows()->list(nodetool::rows::Kind::Timeline, query, nodetool::Priority::Interactive));
    if (!self) {
        return;
    }
    if (!hostStillValid(hostGen)) {
        m_error = QStringLiteral("Host changed during request.");
        return;
    }
    if (!result) {
        m_error = describeHostError(result.error());
        return;
    }
    m_documents.clear();
    const auto items = decodeTimelineList(result.value());
    m_documents.reserve(static_cast<qsizetype>(items.size()));
    for (const auto& item : items) {
        auto row = timelineListItemToVariantMap(item);
        row.insert(QStringLiteral("group"), dateGroup(QString::fromStdString(item.updatedAt)));
        m_documents.push_back(std::move(row));
    }
    std::stable_sort(m_documents.begin(), m_documents.end(), [](const QVariant& a, const QVariant& b) {
        return QDateTime::fromString(a.toMap().value(QStringLiteral("updatedAt")).toString(), Qt::ISODateWithMs) >
               QDateTime::fromString(b.toMap().value(QStringLiteral("updatedAt")).toString(), Qt::ISODateWithMs);
    });
}

void TimelineListController::refresh() {
    if (!begin()) {
        return;
    }
    const QPointer<TimelineListController> self(this);
    const quint64 hostGen = m_hostGeneration;
    // Listing projects also resolves the user's Personal project, as on the web.
    const auto projectsRes = awaitOnUi(
        this, &m_activeLoop,
        m_host->rows()->list(nodetool::rows::Kind::Project, "{}", nodetool::Priority::Interactive));
    if (!self) {
        return;
    }
    if (!hostStillValid(hostGen)) {
        finish(QStringLiteral("Host changed during request."));
        return;
    }
    if (!projectsRes) {
        finish(describeHostError(projectsRes.error()));
        return;
    }
    m_projects.clear();
    const auto decodedProjects = nodetool::rows::decodeProjectPage(projectsRes.value());
    if (!decodedProjects) {
        finish(describeHostError(decodedProjects.error()));
        return;
    }
    const QString desired = !m_projectId.isEmpty() ? m_projectId : m_preferredProjectId;
    const bool wantPersonal = desired.isEmpty() || desired == u"default";
    bool selected = false;
    QString personal;
    for (const auto& project : decodedProjects.value().projects) {
        const auto id = QString::fromStdString(project.id);
        const bool isPersonal = project.isPersonal || project.kind == "personal";
        if (isPersonal) {
            personal = id;
        }
        if (!wantPersonal && id == desired) {
            m_projectId = id;
            selected = true;
        }
        m_projects.push_back(projectToVariantMap(project));
    }
    if (!selected && !wantPersonal) {
        std::vector<nodetool::rows::Project> archivedProjects;
        if (auto sess = m_host->session()) {
            const auto archived =
                awaitOnUi(this, &m_activeLoop,
                          sess->callTrpc("projects.archived", "{}", false, nodetool::Priority::Interactive));
            if (!self) {
                return;
            }
            if (!hostStillValid(hostGen)) {
                finish(QStringLiteral("Host changed during request."));
                return;
            }
            if (archived) {
                if (auto decoded = nodetool::rows::decodeProjectPage(archived.value())) {
                    archivedProjects = std::move(decoded.value().projects);
                }
            }
        } else if (auto rows = m_host->rows()) {
            const auto archived =
                awaitOnUi(this, &m_activeLoop,
                          rows->list(nodetool::rows::Kind::Project, R"({"archived":true})",
                                     nodetool::Priority::Interactive));
            if (!self) {
                return;
            }
            if (!hostStillValid(hostGen)) {
                finish(QStringLiteral("Host changed during request."));
                return;
            }
            if (archived) {
                if (auto decoded = nodetool::rows::decodeProjectPage(archived.value())) {
                    archivedProjects = std::move(decoded.value().projects);
                }
            }
        }
        for (const auto& project : archivedProjects) {
            if (QString::fromStdString(project.id) == desired) {
                m_projects.push_back(projectToVariantMap(project));
                m_projectId = desired;
                selected = true;
                break;
            }
        }
    }
    if (!selected) {
        m_projectId = personal;
    }
    if (m_projectId.isEmpty()) {
        finish(QStringLiteral("Could not resolve the Personal project."));
        return;
    }
    reloadDocuments();
    if (!self) {
        return;
    }
    finish(m_error);
}

void TimelineListController::setPreferredProjectId(const QString& id) {
    m_preferredProjectId = (id == u"default") ? QString{} : id;
}

void TimelineListController::resetProjectSelection() {
    if (m_busy) {
        return;
    }
    if (m_projectId.isEmpty() && m_documents.isEmpty() && m_deleteTarget.isEmpty()) {
        return;
    }
    m_projectId.clear();
    m_documents.clear();
    m_deleteTarget.clear();
    emit changed();
}

void TimelineListController::setProjectId(const QString& id) {
    if (m_busy || id == m_projectId) {
        return;
    }
    const bool exists = std::any_of(m_projects.cbegin(), m_projects.cend(), [&id](const QVariant& project) {
        return project.toMap().value(QStringLiteral("id")).toString() == id;
    });
    if (!exists) {
        return;
    }
    m_projectId = id;
    m_documents.clear();
    m_deleteTarget.clear();
    refresh();
}

QVariantMap TimelineListController::createTimeline() {
    if (!canCreateTimeline()) {
        finish(QStringLiteral("Creating timelines is not supported in this local datastore."));
        return {};
    }
    if (m_projectId.isEmpty() || !begin()) {
        return {};
    }
    const QPointer<TimelineListController> self(this);
    const quint64 hostGen = m_hostGeneration;
    // The web sends only these fields. The server supplies size, rate and empty tracks.
    const auto id = QUuid::createUuid().toString(QUuid::Id128);
    const QJsonObject input{
        {QStringLiteral("id"), id},
        {QStringLiteral("name"), QStringLiteral("Untitled video")},
        {QStringLiteral("projectId"), m_projectId},
    };
    const auto result = awaitOnUi(
        this, &m_activeLoop,
        m_host->documents()->create(nodetool::documents::DocumentKind::Timeline, bytesOfJson(input)));
    if (!self) {
        return {};
    }
    if (!hostStillValid(hostGen)) {
        finish(QStringLiteral("Host changed during request."));
        return {};
    }
    if (!result) {
        finish(describeHostError(result.error()));
        return {};
    }
    reloadDocuments();
    if (!self) {
        return {};
    }
    finish(m_error);
    return parseBytes(result.value().body).object().toVariantMap();
}

QVariantMap TimelineListController::createProjectRecord(const QString& name, const QString& location) {
    const QPointer<TimelineListController> self(this);
    const quint64 hostGen = m_hostGeneration;
    if (!m_host) {
        finish(QStringLiteral("Could not create the project folder: no host backend."));
        return {};
    }
    QJsonObject input{{QStringLiteral("name"), name}};
    if (!location.isEmpty()) {
        input.insert(QStringLiteral("location"), location);
    }
    const std::string encoded = QJsonDocument(input).toJson(QJsonDocument::Compact).toStdString();
    nodetool::rows::Project created;
    if (m_host->session()) {
        const auto project = awaitOnUi(
            this, &m_activeLoop,
            m_host->session()->callTrpc("projects.create", encoded, true, nodetool::Priority::Interactive));
        if (!self) {
            return {};
        }
        if (!hostStillValid(hostGen)) {
            finish(QStringLiteral("Host changed during request."));
            return {};
        }
        if (!project) {
            finish(QStringLiteral("Could not create the project folder: %1").arg(describeHostError(project.error())));
            return {};
        }
        auto decoded = nodetool::rows::decodeProject(project.value());
        if (!decoded) {
            finish(QStringLiteral("Could not create the project folder: invalid server response."));
            return {};
        }
        created = std::move(decoded).value();
    } else if (m_host->supports("projects.create")) {
        const auto project = awaitOnUi(this, &m_activeLoop, m_host->call("projects.create", encoded));
        if (!self) {
            return {};
        }
        if (!hostStillValid(hostGen)) {
            finish(QStringLiteral("Host changed during request."));
            return {};
        }
        if (!project) {
            finish(QStringLiteral("Could not create the project folder: %1").arg(describeHostError(project.error())));
            return {};
        }
        auto decoded = nodetool::rows::decodeProject(project.value());
        if (!decoded) {
            finish(QStringLiteral("Could not create the project folder: invalid server response."));
            return {};
        }
        created = std::move(decoded).value();
    } else {
        finish(QStringLiteral("Could not create the project folder: no host backend."));
        return {};
    }
    if (created.id.empty()) {
        finish(QStringLiteral("Could not create the project folder: invalid server response."));
        return {};
    }
    return projectToVariantMap(created);
}

QString TimelineListController::createProject(const QString& name, const QString& location) {
    const QString trimmed = name.trimmed();
    if (trimmed.isEmpty()) {
        finish(QStringLiteral("Enter a name for the project."));
        return {};
    }
    if (!canCreateProject()) {
        finish(QStringLiteral("Creating projects is not supported in this library."));
        return {};
    }
    if (!begin()) {
        return {};
    }
    const QPointer<TimelineListController> self(this);
    const QVariantMap mapped = createProjectRecord(trimmed, location.trimmed());
    if (!self) {
        return {};
    }
    const QString createdId = mapped.value(QStringLiteral("id")).toString();
    if (createdId.isEmpty()) {
        return {};
    }
    m_projects.push_back(mapped);
    m_projectId = createdId;
    reloadDocuments();
    if (!self) {
        return {};
    }
    finish(m_error);
    return createdId;
}

QVariantMap TimelineListController::createMusicTimeline(const QVariantMap& values) {
    const auto settings = nt::music::musicProjectSettings(values);
    if (const auto refusal = nt::music::musicProjectRefusal(settings); !refusal.isEmpty()) {
        finish(refusal);
        return {};
    }
    // The project the timeline is created in: a new project folder, a chosen
    // project, or the selected one. The server writes the timeline's file into
    // that project's folder.
    const auto newProjectName = values.value(QStringLiteral("newProjectName")).toString().trimmed();
    const auto newProjectLocation = values.value(QStringLiteral("newProjectLocation")).toString().trimmed();
    if (!canCreateTimeline()) {
        finish(QStringLiteral("Creating timelines is not supported in this local datastore."));
        return {};
    }
    if (!newProjectName.isEmpty() && !canCreateProject()) {
        finish(QStringLiteral("Creating projects is not supported in this local datastore."));
        return {};
    }
    QString target = values.value(QStringLiteral("projectId")).toString();
    if (newProjectName.isEmpty() && !target.isEmpty() &&
        std::none_of(m_projects.cbegin(), m_projects.cend(),
                     [&target](const QVariant& project) { return project.toMap().value(QStringLiteral("id")).toString() == target; })) {
        finish(QStringLiteral("The chosen project is not in the project list. Choose another project."));
        return {};
    }
    if (target.isEmpty()) {
        target = m_projectId;
    }
    if ((newProjectName.isEmpty() && target.isEmpty()) || !begin()) {
        return {};
    }
    const QPointer<TimelineListController> self(this);
    const quint64 hostGen = m_hostGeneration;
    if (!newProjectName.isEmpty()) {
        const QVariantMap created = createProjectRecord(newProjectName, newProjectLocation);
        if (!self) {
            return {};
        }
        target = created.value(QStringLiteral("id")).toString();
        if (target.isEmpty()) {
            return {};
        }
        if (!hostStillValid(hostGen)) {
            finish(QStringLiteral("Host changed during request."));
            return {};
        }
        m_projects.push_back(created);
    }
    const auto id = QUuid::createUuid().toString(QUuid::Id128);
    const QJsonObject createInput{
        {QStringLiteral("id"), id},
        {QStringLiteral("name"), QStringLiteral("Untitled music")},
        {QStringLiteral("projectId"), target},
    };
    const auto created = awaitOnUi(
        this, &m_activeLoop,
        m_host->documents()->create(nodetool::documents::DocumentKind::Timeline, bytesOfJson(createInput)));
    if (!self) {
        return {};
    }
    if (!hostStillValid(hostGen)) {
        finish(QStringLiteral("Host changed during request."));
        return {};
    }
    if (!created) {
        finish(describeHostError(created.error()));
        return {};
    }
    const QJsonObject createdObj = parseBytes(created.value().body).object();
    // The create route takes no document, so the music fields follow as the first save.
    const auto document =
        nt::music::musicProjectDocument(settings, [] { return QUuid::createUuid().toString(QUuid::Id128); });
    nodetool::documents::SaveRequest saveReq;
    saveReq.kind = nodetool::documents::DocumentKind::Timeline;
    saveReq.id = id.toStdString();
    saveReq.mutationId = QUuid::createUuid().toString(QUuid::Id128).toStdString();
    saveReq.base = created.value().revision;
    if (saveReq.base.updatedAt.empty()) {
        saveReq.base.updatedAt = createdObj.value(u"updatedAt").toString().toStdString();
    }
    saveReq.body = bytesOfJson(QJsonObject{{QStringLiteral("document"), document}});
    const auto updated = awaitOnUi(this, &m_activeLoop, m_host->documents()->save(std::move(saveReq)));
    if (!self) {
        return {};
    }
    if (!hostStillValid(hostGen)) {
        finish(QStringLiteral("Host changed during request."));
        return {};
    }
    if (!updated) {
        finish(describeHostError(updated.error()));
        return {};
    }
    // The list follows the timeline into its project, so openTimeline finds it.
    m_projectId = target;
    reloadDocuments();
    if (!self) {
        return {};
    }
    finish(m_error);
    auto row = createdObj.toVariantMap();
    row.insert(QStringLiteral("projectId"), target);
    row.insert(QStringLiteral("updatedAt"), QString::fromStdString(updated.value().revision.updatedAt));
    return row;
}

bool TimelineListController::renameTimeline(const QString& id, const QString& name) {
    const auto trimmed = name.trimmed();
    const auto current = find(id);
    if (trimmed.isEmpty() || current.isEmpty() || trimmed == current.value(QStringLiteral("name")).toString() || !begin()) {
        return false;
    }
    const QPointer<TimelineListController> self(this);
    const quint64 hostGen = m_hostGeneration;
    const QJsonObject input{{QStringLiteral("id"), id}, {QStringLiteral("name"), trimmed}};
    const std::string encoded = QJsonDocument(input).toJson(QJsonDocument::Compact).toStdString();
    if (m_host->session()) {
        const auto result =
            awaitOnUi(this, &m_activeLoop,
                      m_host->session()->callTrpc("timeline.update", encoded, true, nodetool::Priority::Interactive));
        if (!self) {
            return false;
        }
        if (!hostStillValid(hostGen)) {
            finish(QStringLiteral("Host changed during request."));
            return false;
        }
        if (!result) {
            finish(describeHostError(result.error()));
            return false;
        }
    } else if (m_host->supports("documents.rename")) {
        const QJsonObject rename{{QStringLiteral("kind"), QStringLiteral("timeline")}, {QStringLiteral("id"), id}, {QStringLiteral("name"), trimmed}};
        const auto result =
            awaitOnUi(this, &m_activeLoop,
                      m_host->call("documents.rename", QJsonDocument(rename).toJson(QJsonDocument::Compact).toStdString()));
        if (!self) {
            return false;
        }
        if (!hostStillValid(hostGen)) {
            finish(QStringLiteral("Host changed during request."));
            return false;
        }
        if (!result) {
            finish(describeHostError(result.error()));
            return false;
        }
    } else {
        const auto loaded = awaitOnUi(
            this, &m_activeLoop,
            m_host->documents()->load(nodetool::documents::DocumentKind::Timeline, id.toStdString(),
                                      nodetool::Priority::Interactive));
        if (!self) {
            return false;
        }
        if (!hostStillValid(hostGen)) {
            finish(QStringLiteral("Host changed during request."));
            return false;
        }
        if (!loaded) {
            finish(describeHostError(loaded.error()));
            return false;
        }
        nodetool::documents::SaveRequest saveReq;
        saveReq.kind = nodetool::documents::DocumentKind::Timeline;
        saveReq.id = id.toStdString();
        saveReq.mutationId = QUuid::createUuid().toString(QUuid::Id128).toStdString();
        saveReq.base = loaded.value().revision;
        saveReq.body = bytesOfJson(QJsonObject{{QStringLiteral("name"), trimmed}});
        const auto saved = awaitOnUi(this, &m_activeLoop, m_host->documents()->save(std::move(saveReq)));
        if (!self) {
            return false;
        }
        if (!hostStillValid(hostGen)) {
            finish(QStringLiteral("Host changed during request."));
            return false;
        }
        if (!saved) {
            finish(describeHostError(saved.error()));
            return false;
        }
    }
    reloadDocuments();
    if (!self) {
        return false;
    }
    finish(m_error);
    if (!self) {
        return false;
    }
    emit timelineRenamed(id, trimmed);
    return true;
}

void TimelineListController::requestDelete(const QString& id) {
    if (m_busy || !canDeleteTimeline()) {
        return;
    }
    m_deleteTarget = find(id);
    emit changed();
}

void TimelineListController::cancelDelete() {
    if (!m_busy) {
        m_deleteTarget.clear();
        emit changed();
    }
}

bool TimelineListController::confirmDelete() {
    if (!canDeleteTimeline()) {
        m_deleteTarget.clear();
        finish(QStringLiteral("Deleting timelines is not supported in this local datastore."));
        return false;
    }
    const auto id = m_deleteTarget.value(QStringLiteral("id")).toString();
    if (id.isEmpty() || !begin()) {
        return false;
    }
    const QPointer<TimelineListController> self(this);
    const quint64 hostGen = m_hostGeneration;
    const auto result = awaitOnUi(
        this, &m_activeLoop,
        m_host->documents()->remove(nodetool::documents::DocumentKind::Timeline, id.toStdString()));
    if (!self) {
        return false;
    }
    if (!hostStillValid(hostGen)) {
        finish(QStringLiteral("Host changed during request."));
        return false;
    }
    if (!result) {
        finish(describeHostError(result.error()));
        return false;
    }
    m_deleteTarget.clear();
    reloadDocuments();
    if (!self) {
        return false;
    }
    finish(m_error);
    return true;
}

QString TimelineListController::openTimeline(const QString& id) {
    if (m_busy || find(id).isEmpty() || !begin()) {
        return {};
    }
    const QPointer<TimelineListController> self(this);
    const quint64 hostGen = m_hostGeneration;
    const auto fetched = awaitOnUi(
        this, &m_activeLoop,
        m_host->documents()->load(nodetool::documents::DocumentKind::Timeline, id.toStdString(),
                                  nodetool::Priority::Interactive));
    if (!self) {
        return {};
    }
    if (!hostStillValid(hostGen)) {
        finish(QStringLiteral("Host changed during request."));
        return {};
    }
    if (!fetched) {
        finish(QStringLiteral("Could not open timeline: %1").arg(describeHostError(fetched.error())));
        return {};
    }
    bool ok = false;
    const auto doc = parseBytes(fetched.value().body, &ok);
    if (!ok || !doc.isObject()) {
        finish(QStringLiteral("Could not open timeline: invalid server response."));
        return {};
    }
    const auto parsed = nt::parseTimeline(doc.object());
    if (!parsed.timeline && !parsed.unsupportedColorSpaceVersion) {
        finish(QStringLiteral("Could not open timeline: %1").arg(parsed.error));
        return {};
    }
    QString label;
    if (m_host->isLocal()) {
        label = QStringLiteral("local://timeline/") + id;
    } else {
        QUrl source = m_server;
        source.setFragment(QStringLiteral("timeline=") + id);
        label = source.toString();
    }
    finish();
    if (!self) {
        return label;
    }
    emit openRequested(label);
    return label;
}
}
