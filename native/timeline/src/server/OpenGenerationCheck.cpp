#include "server/OpenGenerationCheck.h"

#include "server/BundledServer.h"
#include "server/TimelineHost.h"

#if defined(NODETOOL_APP_HOST_DAEMON)
#include <nodetool/daemon/client.h>
#endif

#include <QDir>
#include <QMetaObject>
#include <QObject>
#include <QPointer>
#include <QString>
#include <QtGlobal>

#include <cstdint>
#include <functional>
#include <memory>
#include <utility>

namespace nt::server {

#if defined(NODETOOL_APP_HOST_DAEMON)
namespace {

struct DeleteLater {
    void operator()(QObject* obj) const noexcept {
        if (obj) obj->deleteLater();
    }
};

// Thread-safe post onto the UI thread through an owned anchor, which
// deleteLater() frees on the UI thread.
class UiReceiver final : public nodetool::Receiver {
public:
    UiReceiver() : m_anchor(std::make_unique<QObject>().release()) {}
    ~UiReceiver() override = default;
    UiReceiver(const UiReceiver&) = delete;
    UiReceiver& operator=(const UiReceiver&) = delete;
    void post(std::function<void()> fn) override {
        QMetaObject::invokeMethod(m_anchor.get(), std::move(fn), Qt::QueuedConnection);
    }

private:
    std::unique_ptr<QObject, DeleteLater> m_anchor;
};

// The two lists of the check. An attempt keeps its submission_status after it
// ends, so provider_status is the status that ends. Both lists take only the
// attempts the sidecar's recovery polls: fal attempts with an open submission,
// as listDueGenerationAttempts of packages/daemon-store/src/generations.ts.
enum class Step : std::uint8_t {
    // The provider has not finished (UNFINISHED_PROVIDER_STATUSES of
    // packages/daemon-store/src/generations.ts).
    Unfinished,
    // The provider succeeded and the save of the output is still due: a set
    // next_check_at. The filters have no "is not null", and every set text is
    // above "".
    SaveDue,
};

nlohmann::json attemptsQuery(Step step) {
    using nlohmann::json;
    json where = json::array({{{"column", "provider"}, {"op", "="}, {"value", "fal_ai"}},
                              {{"column", "submission_status"}, {"op", "in"},
                               {"value", {"accepted", "submitting", "submitted", "submission_unknown"}}}});
    if (step == Step::Unfinished) {
        where.push_back({{"column", "provider_status"}, {"op", "in"}, {"value", {"unknown", "queued", "running"}}});
    } else {
        where.push_back({{"column", "provider_status"}, {"op", "="}, {"value", "succeeded"}});
        where.push_back({{"column", "next_check_at"}, {"op", ">"}, {"value", ""}});
    }
    return {{"kind", "generation_attempt"}, {"where", where}, {"limit", 1}, {"columns", {"id"}}};
}

// True when the payload of rows.list holds a row.
bool hasRow(const nodetool::Bytes& payload) {
    const auto bytes = payload.view();
    const auto* text = reinterpret_cast<const char*>(bytes.data());
    const auto body = nlohmann::json::parse(text, text + bytes.size(), nullptr, false);
    if (!body.is_object()) return false;
    const auto rows = body.find("rows");
    return rows != body.end() && rows->is_array() && !rows->empty();
}

// UI thread only. One check of one open. Owned by its Qt parent, the context
// of checkOpenGenerations(), until the last answer arrives, then it deletes
// itself with deleteLater(). The list's Task and its receiver are members, so
// destroying the check silences the answer and cancels the request. It holds
// the daemon client weakly, so the host's shutdown is never delayed by it.
class OpenGenerationCheck final : public QObject {
public:
    OpenGenerationCheck(std::weak_ptr<nodetool::daemon::Client> client, QString dataDir,
                        std::function<void(bool)> answered, QObject* parent)
        : QObject(parent), m_client(std::move(client)), m_dataDir(std::move(dataDir)),
          m_answered(std::move(answered)), m_receiver(std::make_shared<UiReceiver>()) {}
    ~OpenGenerationCheck() override = default;
    OpenGenerationCheck(const OpenGenerationCheck&) = delete;
    OpenGenerationCheck& operator=(const OpenGenerationCheck&) = delete;

    void send(Step step) {
        const auto client = m_client.lock();
        if (!client) {
            finish(false);
            return;
        }
        nodetool::daemon::CallOptions options;
        // The open's own reads go first.
        options.priority = nodetool::Priority::Background;
        const QPointer<OpenGenerationCheck> self(this);
        m_list = client->call("rows.list", attemptsQuery(step), {}, options)
                     .then(m_receiver, [self, step](nodetool::Result<nodetool::daemon::Reply> reply) {
                         if (self) self->answer(step, reply);
                     });
    }

private:
    void answer(Step step, const nodetool::Result<nodetool::daemon::Reply>& reply) {
        if (!reply) {
            if (reply.error().code != nodetool::Errc::Cancelled) {
                qWarning("The check for unfinished generations failed: %s", reply.error().message.c_str());
            }
            finish(false);
            return;
        }
        if (hasRow(reply.value().payload)) {
            // The sidecar outlives this check: its start is dropped only with the context.
            requestSidecar(m_dataDir, parent(), [](const SidecarEndpoint&, const QString& error) {
                if (!error.isEmpty()) qWarning("The provider sidecar for recovery did not start: %s", qPrintable(error));
            });
            finish(true);
            return;
        }
        if (step == Step::Unfinished) {
            send(Step::SaveDue);
            return;
        }
        finish(false);
    }

    void finish(bool open) {
        if (m_answered) m_answered(open);
        deleteLater();
    }

    std::weak_ptr<nodetool::daemon::Client> m_client;
    QString m_dataDir;
    std::function<void(bool)> m_answered;
    // Shared weakly with the list operation, which posts its answer through it.
    std::shared_ptr<nodetool::Receiver> m_receiver;
    nodetool::Task m_list;
};

}  // namespace
#endif

bool checkOpenGenerations(const TimelineHost& host, QObject* context, std::function<void(bool open)> answered) {
    Q_ASSERT(context);
#if defined(NODETOOL_APP_HOST_DAEMON)
    if (!context || !host.isLocal() || !host.appHost()->usesDaemon()) return false;
    const auto client = host.appHost()->daemonClient();
    if (!client || !client->supports(nodetool::daemon::wire::capability::kRowsGeneric)) return false;
    // A manifest cannot name generation_attempt (daemon/server/grants.cpp), so only a trusted session reads it.
    if (const auto grants = client->welcome().grants; !grants.is_object() || !grants.value("trusted", false)) return false;
    // The folder string of GenerationTransport, so its later call finds this sidecar running.
    const QString dataDir = QDir(QString::fromStdU16String(host.dataDir().u16string())).absolutePath();
    auto* check = new OpenGenerationCheck(client, dataDir, std::move(answered), context);  // NOLINT(cppcoreguidelines-owning-memory): parented to context
    check->send(Step::Unfinished);
    return true;
#else
    (void)host;
    (void)context;
    (void)answered;
    return false;
#endif
}

}  // namespace nt::server
