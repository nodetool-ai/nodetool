#include "ProviderSettings.h"

#include "server/TimelineHostContext.h"
#include "server/TimelineMediaHost.h"

#include <QJsonDocument>
#include <QMetaObject>
#include <QPointer>
#include <QQmlEngine>

#include <algorithm>
#include <chrono>
#include <map>
#include <mutex>
#include <set>
#include <string>
#include <utility>

namespace {

struct LocalProviderMeta {
    const char* envVar;
    const char* providerId;
    const char* providerName;
    const char* description;
    bool requireAllSecrets = false;
};

constexpr LocalProviderMeta kLocalProviders[] = {
    {"OPENAI_API_KEY", "openai", "OpenAI", "API key for OpenAI models.", false},
    {"ANTHROPIC_API_KEY", "anthropic", "Anthropic", "API key for Anthropic Claude models.", false},
    {"GEMINI_API_KEY", "gemini", "Google Gemini", "API key for Google Gemini models.", false},
    {"FAL_KEY", "fal", "Fal", "API key for Fal media generation.", false},
    {"REPLICATE_API_TOKEN", "replicate", "Replicate", "API token for Replicate models.", false},
    {"ELEVENLABS_API_KEY", "elevenlabs", "ElevenLabs", "API key for ElevenLabs voice and audio.", false},
    {"HF_TOKEN", "huggingface", "Hugging Face", "Access token for Hugging Face models.", false},
    {"OPENROUTER_API_KEY", "openrouter", "OpenRouter", "API key for OpenRouter.", false},
    {"GROQ_API_KEY", "groq", "Groq", "API key for Groq.", false},
    {"DEEPSEEK_API_KEY", "deepseek", "DeepSeek", "API key for DeepSeek.", false},
    {"MISTRAL_API_KEY", "mistral", "Mistral", "API key for Mistral.", false},
    {"XAI_API_KEY", "xai", "xAI", "API key for xAI Grok models.", false},
    {"KIE_API_KEY", "kie", "Kie", "API key for Kie media models.", false},
    {"HIGGSFIELD_API_KEY_ID", "higgsfield", "Higgsfield", "API key ID for Higgsfield.", true},
    {"HIGGSFIELD_API_KEY_SECRET", "higgsfield", "Higgsfield", "API key secret for Higgsfield.", true},
    {"RUNPOD_API_KEY", "runpod", "Runpod", "API key for Runpod.", false},
};

const LocalProviderMeta* findLocalMeta(const QString& key) {
    for (const auto& entry : kLocalProviders) {
        if (key == QLatin1StringView(entry.envVar)) {
            return &entry;
        }
    }
    return nullptr;
}

QString targetFingerprint(const nt::server::SaveTarget& target) {
    return target.server.toString() + u'\n' + target.token + u'\n' + target.expectedInstance;
}

nodetool::Error mapTestCallError(const nt::server::RpcError& err) {
    if (err.code == u"WRONG_SERVER") {
        return {nodetool::Errc::WrongServer, err.message.toStdString(), "WRONG_SERVER"};
    }
    if (err.code == u"UNAUTHORIZED") {
        return {nodetool::Errc::Unauthorized, err.message.toStdString(), "UNAUTHORIZED"};
    }
    if (err.code == u"FORBIDDEN") {
        return {nodetool::Errc::NotGranted, err.message.toStdString(), "FORBIDDEN"};
    }
    if (err.code == u"NOT_FOUND") {
        return {nodetool::Errc::NotFound, err.message.toStdString(), "NOT_FOUND"};
    }
    if (err.code == u"BAD_REQUEST") {
        return {nodetool::Errc::Invalid, err.message.toStdString(), "BAD_REQUEST"};
    }
    return {nodetool::Errc::Internal, err.message.toStdString(), err.code.toStdString()};
}

QByteArray toQByteArray(const nodetool::Bytes& bytes) {
    const auto view = bytes.view();
    return QByteArray(reinterpret_cast<const char*>(view.data()), static_cast<qsizetype>(view.size()));
}

QString encodeJsonObject(const QJsonObject& obj) {
    return QString::fromUtf8(QJsonDocument(obj).toJson(QJsonDocument::Compact));
}

QJsonValue parseJsonValue(const std::string& text, bool* ok) {
    QJsonParseError err{};
    const auto doc = QJsonDocument::fromJson(QByteArray::fromStdString(text), &err);
    if (err.error != QJsonParseError::NoError || doc.isNull()) {
        if (ok) { *ok = false; }
        return {};
    }
    if (ok) { *ok = true; }
    if (doc.isArray()) { return doc.array(); }
    return doc.object();
}

}  // namespace

// Thread-safe receiver that marshals backend lane completions onto ProviderSettings's UI thread
// via a receiver-owned QObject anchor. Workers never read QPointer or touch ProviderSettings*.
class ProviderSettings::UiReceiver final : public nodetool::Receiver {
public:
    UiReceiver() : m_anchor(std::make_unique<QObject>().release()) {}  // released into m_anchor, freed by deleteLater
    ~UiReceiver() override {
        if (m_anchor) {
            m_anchor->deleteLater();
        }
    }
    UiReceiver(const UiReceiver&) = delete;
    UiReceiver& operator=(const UiReceiver&) = delete;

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
    QObject* m_anchor;  // owned: deleted through deleteLater on the UI thread in ~UiReceiver()
    std::mutex m_mutex;
    bool m_closed = false;  // guarded by m_mutex
};

ProviderSettings::ProviderSettings(QObject* parent)
    : QObject(parent), m_receiver(std::make_shared<UiReceiver>()) {
    m_contextTimer.setInterval(250);
    connect(&m_contextTimer, &QTimer::timeout, this, [this] { syncContext(); });
    m_contextTimer.start();
}

ProviderSettings::~ProviderSettings() {
    m_contextTimer.stop();
    cancelTasks();
    if (m_receiver) {
        m_receiver->close();
    }
    if (m_testLane) {
        (void)m_testLane->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(2));
        m_testLane.reset();
    }
    if (m_remoteHost) {
        nt::server::retireTimelineHostAsync(std::move(m_remoteHost));
        m_remoteHost.reset();
    }
}

void ProviderSettings::cancelTasks() {
    m_tasks.clear();
}

void ProviderSettings::setHostForTest(std::shared_ptr<nt::server::TimelineHost> host) {
    m_testHost = std::move(host);
    syncContext();
}

void ProviderSettings::setBackendsForTest(std::shared_ptr<nodetool::Settings> settings,
                                          std::shared_ptr<nodetool::Secrets> secrets) {
    m_testSettings = std::move(settings);
    m_testSecrets = std::move(secrets);
    syncContext();
}

void ProviderSettings::setCallForTest(Call call) {
    m_call = std::move(call);
    if (m_call && !m_testLane) {
        m_testLane = std::make_shared<nodetool::Lane>(1);
    }
}

void ProviderSettings::setTargetForTest(const nt::server::SaveTarget& target) {
    m_testTarget = target;
    syncContext();
}

std::optional<nt::server::SaveTarget> ProviderSettings::currentTarget() const {
    if (m_testTarget) { return m_testTarget; }
    if (const auto target = nt::server::serverSaveTarget()) { return target; }
    const QUrl url(qEnvironmentVariable("NODETOOL_SERVER_URL"));
    if (!url.isValid() || url.host().isEmpty() || (url.scheme() != u"http" && url.scheme() != u"https")) {
        return std::nullopt;
    }
    return nt::server::SaveTarget{url, qEnvironmentVariable("NODETOOL_API_TOKEN"), {}, {},
                                  qEnvironmentVariable("NODETOOL_TIMELINE_EXPECT_INSTANCE")};
}

QString ProviderSettings::contextFingerprint() const {
    if (m_testSettings && m_testSecrets) {
        return QStringLiteral("injected:%1:%2")
            .arg(reinterpret_cast<quintptr>(m_testSettings.get()))
            .arg(reinterpret_cast<quintptr>(m_testSecrets.get()));
    }
    if (m_testHost) {
        if (m_testHost->isLocal()) {
            const auto dirUtf8 = m_testHost->dataDir().u8string();
            const QString dir = QString::fromUtf8(reinterpret_cast<const char*>(dirUtf8.data()),
                                                  static_cast<qsizetype>(dirUtf8.size()));
            return QStringLiteral("local-test:%1:%2").arg(dir, m_testHost->userId());
        }
        return QStringLiteral("remote-test:%1\n%2\n%3")
            .arg(m_testHost->baseUrl().toString(), m_testHost->token(), m_testHost->expectedInstance());
    }
    if (m_testTarget) {
        return QStringLiteral("target:%1").arg(targetFingerprint(*m_testTarget));
    }
    const auto target = currentTarget();
    auto hostMatchesCurrent = [&target](const std::shared_ptr<nt::server::TimelineHost>& host) {
        if (!host) { return false; }
        if (host->isLocal()) { return true; }
        return !target || nt::server::matchesTarget(*host, *target);
    };
    if (auto host = nt::server::timelineHost(qmlEngine(this)); hostMatchesCurrent(host)) {
        if (host->isLocal()) {
            const auto dirUtf8 = host->dataDir().u8string();
            const QString dir = QString::fromUtf8(reinterpret_cast<const char*>(dirUtf8.data()),
                                                  static_cast<qsizetype>(dirUtf8.size()));
            return QStringLiteral("local:%1:%2").arg(dir, host->userId());
        }
        return QStringLiteral("remote:%1\n%2\n%3")
            .arg(host->baseUrl().toString(), host->token(), host->expectedInstance());
    }
    if (auto host = nt::server::activeTimelineHost(); hostMatchesCurrent(host)) {
        if (host->isLocal()) {
            const auto dirUtf8 = host->dataDir().u8string();
            const QString dir = QString::fromUtf8(reinterpret_cast<const char*>(dirUtf8.data()),
                                                  static_cast<qsizetype>(dirUtf8.size()));
            return QStringLiteral("local:%1:%2").arg(dir, host->userId());
        }
        return QStringLiteral("remote:%1\n%2\n%3")
            .arg(host->baseUrl().toString(), host->token(), host->expectedInstance());
    }
    if (target) {
        return QStringLiteral("target:%1").arg(targetFingerprint(*target));
    }
    return {};
}

bool ProviderSettings::syncContext() {
    const QString nextKey = contextFingerprint();
    if (nextKey == m_contextKey) { return false; }
    ++m_epoch;
    cancelTasks();
    if (m_remoteHost) {
        nt::server::retireTimelineHostAsync(std::move(m_remoteHost));
        m_remoteHost.reset();
        m_remoteHostKey.clear();
    }
    m_contextKey = nextKey;
    m_busy = false;
    m_settings = {};
    m_secrets = {};
    m_providers.clear();
    m_groupKeys.clear();
    m_providerIds.clear();
    m_groups.clear();
    m_group.clear();
    discard();
    m_message = QStringLiteral("Server changed. Reload providers to continue.");
    emit fieldsChanged();
    emit changed();
    return true;
}

ProviderSettings::ActiveBackends ProviderSettings::resolveBackends() {
    ActiveBackends out;
    if (m_testSettings && m_testSecrets) {
        out.settings = m_testSettings;
        out.secrets = m_testSecrets;
        out.localMode = true;
        return out;
    }
    if (m_call) {
        if (!m_testLane) {
            m_testLane = std::make_shared<nodetool::Lane>(1);
        }
        auto lane = m_testLane;
        auto call = m_call;
        auto trpcBridge = [lane, call](std::string procedure, std::string inputJson,
                                       bool mutation) -> nodetool::Op<std::string> {
            return lane->submit<std::string>(
                nodetool::Priority::Interactive,
                [call, procedure = std::move(procedure), inputJson = std::move(inputJson),
                 mutation](std::stop_token) -> nodetool::Result<std::string> {
                    const auto input = QJsonDocument::fromJson(QByteArray::fromStdString(inputJson)).object();
                    const auto res = call(mutation, QString::fromStdString(procedure), input);
                    if (!res.ok()) {
                        return mapTestCallError(res.error);
                    }
                    if (res.data.isArray()) {
                        return QJsonDocument(res.data.toArray()).toJson(QJsonDocument::Compact).toStdString();
                    }
                    return QJsonDocument(res.data.toObject()).toJson(QJsonDocument::Compact).toStdString();
                });
        };
        out.settings = std::shared_ptr<nodetool::Settings>(nodetool::settings::server(trpcBridge));
        out.secrets = std::shared_ptr<nodetool::Secrets>(nodetool::secrets::server(trpcBridge));
        out.testCall = call;
        out.localMode = false;
        return out;
    }

    auto resolveFromHost = [](const std::shared_ptr<nt::server::TimelineHost>& host) -> ActiveBackends {
        ActiveBackends res;
        if (!host) { return res; }
        res.settings = host->settings();
        res.secrets = host->secrets();
        res.session = host->session();
        res.localMode = host->isLocal();
        return res;
    };

    if (m_testHost) {
        return resolveFromHost(m_testHost);
    }

    const auto target = currentTarget();
    auto hostMatchesCurrent = [&target](const std::shared_ptr<nt::server::TimelineHost>& host) {
        if (!host) { return false; }
        if (host->isLocal()) { return true; }
        return !target || nt::server::matchesTarget(*host, *target);
    };

    if (!m_testTarget) {
        if (auto* engine = qmlEngine(this)) {
            if (auto host = nt::server::timelineHost(engine); hostMatchesCurrent(host)) {
                return resolveFromHost(host);
            }
            if (!target) {
                auto settingsSrc = nt::server::settingsHost(engine);
                auto secretsSrc = nt::server::secretsHost(engine);
                auto s = settingsSrc ? settingsSrc() : nullptr;
                auto k = secretsSrc ? secretsSrc() : nullptr;
                if (s && k) {
                    out.settings = std::move(s);
                    out.secrets = std::move(k);
                    out.localMode = true;
                    return out;
                }
            }
        }
        if (auto host = nt::server::activeTimelineHost(); hostMatchesCurrent(host)) {
            return resolveFromHost(host);
        }
    }

    if (!target) {
        return out;
    }
    const QString key = targetFingerprint(*target);
    if (!m_remoteHost || m_remoteHostKey != key) {
        if (m_remoteHost) {
            nt::server::retireTimelineHostAsync(std::move(m_remoteHost));
            m_remoteHost.reset();
        }
        nt::server::RemoteHostOptions opts;
        opts.baseUrl = target->server;
        opts.token = target->token;
        opts.expectedInstance = target->expectedInstance;
        auto opened = nt::server::TimelineHost::openRemote(std::move(opts));
        if (!opened) {
            return out;
        }
        m_remoteHost = std::move(opened).value();
        m_remoteHostKey = key;
    }
    return resolveFromHost(m_remoteHost);
}

nodetool::Op<std::string> ProviderSettings::callTrpc(const ActiveBackends& backends, std::string procedure,
                                                     std::string inputJson, bool mutation) {
    if (backends.testCall) {
        if (!m_testLane) {
            m_testLane = std::make_shared<nodetool::Lane>(1);
        }
        auto call = backends.testCall;
        return m_testLane->submit<std::string>(
            nodetool::Priority::Interactive,
            [call, procedure = std::move(procedure), inputJson = std::move(inputJson),
             mutation](std::stop_token) -> nodetool::Result<std::string> {
                const auto input = QJsonDocument::fromJson(QByteArray::fromStdString(inputJson)).object();
                const auto res = call(mutation, QString::fromStdString(procedure), input);
                if (!res.ok()) {
                    return mapTestCallError(res.error);
                }
                if (res.data.isArray()) {
                    return QJsonDocument(res.data.toArray()).toJson(QJsonDocument::Compact).toStdString();
                }
                return QJsonDocument(res.data.toObject()).toJson(QJsonDocument::Compact).toStdString();
            });
    }
    if (backends.session) {
        return backends.session->callTrpc(std::move(procedure), std::move(inputJson), mutation);
    }
    nodetool::Completion<std::string> done;
    auto op = done.operation();
    done.complete(nodetool::Error{nodetool::Errc::Unsupported, "no remote session", {}});
    return op;
}

void ProviderSettings::failError(const nodetool::Error& error, const QString& procedure) {
    // Errors may echo a submitted credential. Never surface raw bodies/messages.
    m_testMessage.clear();
    if (error.code == nodetool::Errc::WrongServer) {
        m_message = QStringLiteral("The server identity check failed. Reconnect to the expected server before saving.");
    } else if (error.code == nodetool::Errc::Unauthorized || error.code == nodetool::Errc::NotGranted) {
        m_message = QStringLiteral("This account cannot update provider settings. Check your sign-in and permissions, then retry.");
    } else if (error.code == nodetool::Errc::NotFound && procedure == u"settings.providerCatalog") {
        m_message = QStringLiteral("This server does not support provider setup. Update NodeTool on the server and retry.");
    } else if (error.code == nodetool::Errc::Unsupported && error.subject == "keychain") {
        m_message = QStringLiteral(
            "The OS keychain is unavailable. Provider credentials cannot be saved durably on this computer.");
    } else {
        m_message = QStringLiteral("Provider request failed. Check the server connection and permissions, then retry.");
    }
}

QVariantList ProviderSettings::fields() const {
    QVariantList rows;
    for (const auto& item : m_settings) {
        const auto row = item.toObject();
        const auto key = row.value(u"env_var").toString();
        if (!m_groupKeys.value(m_group).contains(key)) { continue; }
        const bool secret = row.value(u"is_secret").toBool();
        const auto state = m_secrets.value(key).toObject();
        rows.append(QVariantMap{
            {QStringLiteral("key"), key},
            {QStringLiteral("group"), m_group},
            {QStringLiteral("description"), row.value(u"description").toString()},
            {QStringLiteral("secret"), secret},
            {QStringLiteral("configured"),
             secret ? state.value(u"is_configured").toBool() : !row.value(u"value").toString().isEmpty()},
            {QStringLiteral("removable"), secret && state.value(u"removable").toBool()},
            {QStringLiteral("unreadable"), state.value(u"is_unreadable").toBool()},
            {QStringLiteral("value"), secret ? QString{} : row.value(u"value").toVariant().toString()},
            {QStringLiteral("options"), row.value(u"enum").toArray().toVariantList()},
        });
    }
    return rows;
}

QJsonObject ProviderSettings::definition(const QString& key) const {
    for (const auto& item : m_settings) {
        const auto row = item.toObject();
        if (row.value(u"env_var") == key && m_groupKeys.value(m_group).contains(key)) {
            return row;
        }
    }
    return {};
}

void ProviderSettings::applyLoadedCatalog(const QJsonArray& settingsRows,
                                          const std::vector<nodetool::SecretInfo>& secretInfos,
                                          const std::optional<QJsonArray>& providerCatalog,
                                          const std::optional<QJsonArray>& rawSecretRows,
                                          bool localMode) {
    m_settings = settingsRows;
    m_secrets = {};

    std::set<QString> existingSettingKeys;
    for (const auto& item : m_settings) {
        existingSettingKeys.insert(item.toObject().value(u"env_var").toString());
    }

    // Build secret metadata map from nodetool::Secrets::list() and optional remote detail rows.
    QHash<QString, QJsonObject> rawByKey;
    if (rawSecretRows) {
        for (const auto& item : *rawSecretRows) {
            auto row = item.toObject();
            row.remove(u"value");
            rawByKey.insert(row.value(u"key").toString(), row);
        }
    }

    for (const auto& info : secretInfos) {
        const QString key = QString::fromStdString(info.name);
        QJsonObject row = rawByKey.value(key);
        row.insert(QStringLiteral("key"), key);
        row.insert(QStringLiteral("is_configured"), info.configured);
        if (!localMode && rawSecretRows) {
            row.insert(QStringLiteral("removable"), !row.value(u"id").toString().isEmpty());
        } else {
            // Local secrets (or server rows without an explicit id list) are removable whenever configured.
            row.insert(QStringLiteral("removable"), info.configured);
        }
        m_secrets.insert(key, row);

        // In local mode without a full JS settings catalog, synthesize setting definitions
        // for every secret exposed by Secrets::list().
        if (localMode && !existingSettingKeys.contains(key)) {
            const auto* meta = findLocalMeta(key);
            QJsonObject synthetic{
                {QStringLiteral("env_var"), key},
                {QStringLiteral("group"), meta ? QString::fromLatin1(meta->providerName) : QStringLiteral("Custom")},
                {QStringLiteral("description"),
                 meta ? QString::fromLatin1(meta->description) : QStringLiteral("Stored provider credential.")},
                {QStringLiteral("is_secret"), true},
            };
            m_settings.append(synthetic);
            existingSettingKeys.insert(key);
        }
    }

    m_groups.clear();
    m_groupKeys.clear();
    m_providerIds.clear();
    m_providers.clear();

    if (providerCatalog) {
        for (const auto& item : *providerCatalog) {
            const auto provider = item.toObject();
            const auto name = provider.value(u"name").toString(provider.value(u"provider").toString());
            QStringList keys;
            for (const auto& key : provider.value(u"keys").toArray()) {
                keys.append(key.toString());
            }
            if (!keys.isEmpty()) {
                const auto group =
                    m_groupKeys.contains(name) ? name + QStringLiteral(" (") + provider.value(u"provider").toString() + u')' : name;
                m_groups.append(group);
                m_groupKeys.insert(group, keys);
                m_providerIds.insert(group, provider.value(u"provider").toString());
            }
            m_providers.append(QVariantMap{
                {QStringLiteral("name"), name},
                {QStringLiteral("provider"), provider.value(u"provider").toString()},
                {QStringLiteral("configured"), provider.value(u"configured").toBool()},
            });
        }
    } else {
        // Derive groups from settings rows and local provider metadata (Local Datastore mode).
        struct GroupEntry {
            QString providerId;
            QStringList keys;
            bool requireAllSecrets = false;
            int totalSecrets = 0;
            int configuredSecrets = 0;
            bool anyConfigured = false;
        };
        QMap<QString, GroupEntry> grouped;
        for (const auto& item : m_settings) {
            const auto row = item.toObject();
            const QString key = row.value(u"env_var").toString();
            if (key.isEmpty()) { continue; }
            const auto* meta = findLocalMeta(key);
            QString groupName = row.value(u"group").toString();
            if (groupName.isEmpty()) {
                groupName = meta ? QString::fromLatin1(meta->providerName) : QStringLiteral("General");
            }
            auto& entry = grouped[groupName];
            if (entry.providerId.isEmpty()) {
                entry.providerId = meta ? QString::fromLatin1(meta->providerId) : groupName.toLower();
            }
            if (meta && meta->requireAllSecrets) {
                entry.requireAllSecrets = true;
            }
            if (!entry.keys.contains(key)) {
                entry.keys.append(key);
            }
            const bool isSecret = row.value(u"is_secret").toBool();
            const bool isConfigured = isSecret ? m_secrets.value(key).toObject().value(u"is_configured").toBool()
                                               : !row.value(u"value").toString().isEmpty();
            if (isSecret) {
                ++entry.totalSecrets;
                if (isConfigured) {
                    ++entry.configuredSecrets;
                }
            }
            entry.anyConfigured = entry.anyConfigured || isConfigured;
        }
        for (auto it = grouped.cbegin(); it != grouped.cend(); ++it) {
            const bool configured = it.value().requireAllSecrets
                                        ? (it.value().totalSecrets > 0 &&
                                           it.value().configuredSecrets == it.value().totalSecrets)
                                        : it.value().anyConfigured;
            m_groups.append(it.key());
            m_groupKeys.insert(it.key(), it.value().keys);
            m_providerIds.insert(it.key(), it.value().providerId);
            m_providers.append(QVariantMap{
                {QStringLiteral("name"), it.key()},
                {QStringLiteral("provider"), it.value().providerId},
                {QStringLiteral("configured"), configured},
            });
        }
    }

    m_groups.sort(Qt::CaseInsensitive);
    if (!m_groups.contains(m_group)) {
        m_group = m_groups.value(0);
    }
    emit fieldsChanged();
}

void ProviderSettings::reload() {
    syncContext();
    if (dirty() || m_busy) { return; }
    m_message.clear();
    m_testMessage.clear();

    auto backends = resolveBackends();
    if (!backends.settings || !backends.secrets) {
        m_message = QStringLiteral("Open a local datastore, a server timeline, or configure NODETOOL_SERVER_URL to edit providers.");
        emit changed();
        return;
    }

    m_busy = true;
    emit changed();
    const quint64 epoch = m_epoch;
    const QPointer<ProviderSettings> guard(this);

    m_tasks.push_back(backends.settings->list().then(
        m_receiver, [guard, epoch, backends](nodetool::Result<nodetool::Bytes> settingsRes) mutable {
            if (!guard) { return; }
            guard->syncContext();
            if (guard->m_epoch != epoch) { return; }
            if (!settingsRes) {
                guard->m_busy = false;
                guard->failError(settingsRes.error(), QStringLiteral("settings.list"));
                emit guard->changed();
                return;
            }
            QJsonParseError parseErr{};
            const auto doc = QJsonDocument::fromJson(toQByteArray(settingsRes.value()), &parseErr);
            const auto data = doc.object();
            if (parseErr.error != QJsonParseError::NoError || !data.value(u"settings").isArray()) {
                guard->m_busy = false;
                guard->m_message = QStringLiteral("The server returned an invalid settings catalog. Retry loading.");
                emit guard->changed();
                return;
            }
            const QJsonArray settingsRows = data.value(u"settings").toArray();

            guard->m_tasks.push_back(backends.secrets->list().then(
                guard->m_receiver,
                [guard, epoch, backends, settingsRows](nodetool::Result<std::vector<nodetool::SecretInfo>> secretsRes) mutable {
                    if (!guard) { return; }
                    guard->syncContext();
                    if (guard->m_epoch != epoch) { return; }
                    if (!secretsRes) {
                        guard->m_busy = false;
                        guard->failError(secretsRes.error(), QStringLiteral("settings.secrets.list"));
                        emit guard->changed();
                        return;
                    }
                    auto secretInfos = std::move(secretsRes).value();

                    if (backends.localMode) {
                        guard->m_busy = false;
                        guard->applyLoadedCatalog(settingsRows, secretInfos, std::nullopt, std::nullopt, true);
                        emit guard->changed();
                        return;
                    }

                    // Remote mode: fetch providerCatalog and raw secret row ids (to distinguish env-only secrets).
                    guard->m_tasks.push_back(
                        guard->callTrpc(backends, "settings.providerCatalog", "{}", false)
                            .then(guard->m_receiver,
                                  [guard, epoch, backends, settingsRows, secretInfos = std::move(secretInfos)](
                                      nodetool::Result<std::string> catalogRes) mutable {
                                      if (!guard) { return; }
                                      guard->syncContext();
                                      if (guard->m_epoch != epoch) { return; }
                                      if (!catalogRes) {
                                          guard->m_busy = false;
                                          guard->failError(catalogRes.error(), QStringLiteral("settings.providerCatalog"));
                                          emit guard->changed();
                                          return;
                                      }
                                      bool ok = false;
                                      const auto catalogVal = parseJsonValue(catalogRes.value(), &ok);
                                      if (!ok || !catalogVal.isArray()) {
                                          guard->m_busy = false;
                                          guard->m_message =
                                              QStringLiteral("The server returned an invalid provider catalog. Retry loading.");
                                          emit guard->changed();
                                          return;
                                      }
                                      const QJsonArray catalogArray = catalogVal.toArray();
                                      guard->m_tasks.push_back(
                                          guard->callTrpc(backends, "settings.secrets.list", "{}", false)
                                              .then(guard->m_receiver,
                                                    [guard, epoch, settingsRows, secretInfos = std::move(secretInfos),
                                                     catalogArray](nodetool::Result<std::string> rawSecretsRes) mutable {
                                                        if (!guard) { return; }
                                                        guard->syncContext();
                                                        if (guard->m_epoch != epoch) { return; }
                                                        guard->m_busy = false;
                                                        if (!rawSecretsRes) {
                                                            guard->failError(rawSecretsRes.error(),
                                                                             QStringLiteral("settings.secrets.list"));
                                                            emit guard->changed();
                                                            return;
                                                        }
                                                        bool rawOk = false;
                                                        const auto rawVal = parseJsonValue(rawSecretsRes.value(), &rawOk);
                                                        const auto rawArray = rawVal.toObject().value(u"secrets");
                                                        if (!rawOk || !rawArray.isArray()) {
                                                            guard->m_message = QStringLiteral(
                                                                "The server returned invalid credential metadata. Retry loading.");
                                                            emit guard->changed();
                                                            return;
                                                        }
                                                        guard->applyLoadedCatalog(settingsRows, secretInfos,
                                                                                  catalogArray, rawArray.toArray(), false);
                                                        emit guard->changed();
                                                    }));
                                  }));
                }));
        }));
}

void ProviderSettings::draft(const QString& key, const QString& value) {
    if (m_busy || syncContext()) { return; }
    const auto row = definition(key);
    if (row.isEmpty()) { return; }
    if ((row.value(u"is_secret").toBool() && value.isEmpty()) ||
        (!row.value(u"is_secret").toBool() && row.value(u"value").toVariant().toString() == value)) {
        m_drafts.remove(key);
    } else {
        m_drafts.insert(key, value);
    }
    m_message.clear();
    m_testMessage.clear();
    emit changed();
}

void ProviderSettings::selectGroup(const QString& group) {
    if (m_busy || dirty() || !m_groups.contains(group)) { return; }
    ++m_epoch;
    cancelTasks();
    m_group = group;
    m_message.clear();
    m_testMessage.clear();
    emit draftsCleared();
    emit fieldsChanged();
    emit changed();
}

void ProviderSettings::discard() {
    m_drafts.clear();
    m_testMessage.clear();
    emit draftsCleared();
    emit changed();
}

void ProviderSettings::save() {
    if (syncContext() || m_busy || !dirty()) { return; }

    std::map<std::string, std::string> settingUpdates;
    std::vector<std::pair<std::string, std::string>> secretUpdates;
    for (auto it = m_drafts.cbegin(); it != m_drafts.cend(); ++it) {
        const auto row = definition(it.key());
        if (row.isEmpty()) { continue; }
        const auto options = row.value(u"enum").toArray();
        if (!options.isEmpty() && !options.contains(it.value())) {
            m_message = QStringLiteral("Choose one of the allowed values.");
            emit changed();
            return;
        }
        if (row.value(u"is_secret").toBool()) {
            if (it.value() == u"****") {
                m_message = QStringLiteral(
                    "The server reserves four asterisks as its unchanged-key marker. Enter a replacement credential.");
                emit changed();
                return;
            }
            secretUpdates.emplace_back(it.key().toStdString(), it.value().toStdString());
        } else {
            settingUpdates.emplace(it.key().toStdString(), it.value().toStdString());
        }
    }

    auto backends = resolveBackends();
    if (!backends.settings || !backends.secrets) {
        m_message = QStringLiteral("Open a local datastore, a server timeline, or configure NODETOOL_SERVER_URL to edit providers.");
        emit changed();
        return;
    }

    m_busy = true;
    emit changed();
    const quint64 epoch = m_epoch;
    const QPointer<ProviderSettings> guard(this);

    // Shared only across the active continuation chain; the stored lambda captures a weak_ptr
    // so plaintext secrets and backend handles are released immediately on completion, error, or cancel.
    auto runSecrets = std::make_shared<std::function<void(std::size_t)>>();
    const std::weak_ptr<std::function<void(std::size_t)>> weakRunSecrets = runSecrets;
    *runSecrets = [guard, epoch, backends, secretUpdates = std::move(secretUpdates),
                   weakRunSecrets](std::size_t index) mutable {
        auto self = weakRunSecrets.lock();
        if (!self || !guard) { return; }
        guard->syncContext();
        if (guard->m_epoch != epoch) { return; }
        if (index >= secretUpdates.size()) {
            guard->m_busy = false;
            guard->discard();
            guard->reload();
            guard->m_message = QStringLiteral("Provider settings saved.");
            emit guard->changed();
            return;
        }
        auto [key, value] = secretUpdates[index];
        guard->m_tasks.push_back(backends.secrets->set(std::move(key), std::move(value))
                                     .then(guard->m_receiver,
                                           [guard, epoch, index, next = std::move(self)](nodetool::Result<void> res) mutable {
                                               if (!guard) { return; }
                                               guard->syncContext();
                                               if (guard->m_epoch != epoch) { return; }
                                               if (!res) {
                                                   guard->m_busy = false;
                                                   guard->failError(res.error(), QStringLiteral("settings.secrets.upsert"));
                                                   emit guard->changed();
                                                   return;
                                               }
                                               (*next)(index + 1);
                                           }));
    };

    if (!settingUpdates.empty()) {
        m_tasks.push_back(backends.settings->update(std::move(settingUpdates))
                              .then(m_receiver, [guard, epoch, next = std::move(runSecrets)](nodetool::Result<void> res) mutable {
                                  if (!guard) { return; }
                                  guard->syncContext();
                                  if (guard->m_epoch != epoch) { return; }
                                  if (!res) {
                                      guard->m_busy = false;
                                      guard->failError(res.error(), QStringLiteral("settings.update"));
                                      emit guard->changed();
                                      return;
                                  }
                                  (*next)(0);
                              }));
    } else {
        auto entry = std::move(runSecrets);
        (*entry)(0);
    }
}

void ProviderSettings::remove(const QString& key) {
    if (syncContext() || m_busy || dirty() || definition(key).isEmpty() ||
        !m_secrets.value(key).toObject().value(u"removable").toBool()) {
        return;
    }

    auto backends = resolveBackends();
    if (!backends.secrets) {
        m_message = QStringLiteral("Open a local datastore, a server timeline, or configure NODETOOL_SERVER_URL to edit providers.");
        emit changed();
        return;
    }

    m_busy = true;
    emit changed();
    const quint64 epoch = m_epoch;
    const QPointer<ProviderSettings> guard(this);
    const bool localMode = backends.localMode;

    m_tasks.push_back(backends.secrets->remove(key.toStdString())
                          .then(m_receiver, [guard, epoch, localMode](nodetool::Result<void> res) {
                              if (!guard) { return; }
                              guard->syncContext();
                              if (guard->m_epoch != epoch) { return; }
                              guard->m_busy = false;
                              if (!res) {
                                  guard->failError(res.error(), QStringLiteral("settings.secrets.delete"));
                                  emit guard->changed();
                                  return;
                              }
                              guard->discard();
                              guard->reload();
                              guard->m_message = localMode
                                  ? QStringLiteral("Stored credential removed.")
                                  : QStringLiteral("Stored credential removed. A server environment credential may still apply.");
                              emit guard->changed();
                          }));
}

void ProviderSettings::test(const QString& key) {
    if (syncContext() || m_busy || !definition(key).value(u"is_secret").toBool()) { return; }

    auto backends = resolveBackends();
    if (!backends.secrets) {
        m_message = QStringLiteral("Open a local datastore, a server timeline, or configure NODETOOL_SERVER_URL to edit providers.");
        emit changed();
        return;
    }

    m_message.clear();
    m_testMessage = QStringLiteral("Testing credential…");
    m_busy = true;
    emit changed();

    const quint64 epoch = m_epoch;
    const QPointer<ProviderSettings> guard(this);

    // Unsaved draft validation on a remote server validates without persisting.
    if (m_drafts.contains(key) && !backends.localMode) {
        const QJsonObject input{{QStringLiteral("key"), key}, {QStringLiteral("value"), m_drafts.value(key)}};
        m_tasks.push_back(
            callTrpc(backends, "settings.secrets.validate", encodeJsonObject(input).toStdString(), true)
                .then(m_receiver, [guard, epoch](nodetool::Result<std::string> res) {
                    if (!guard) { return; }
                    guard->syncContext();
                    if (guard->m_epoch != epoch) { return; }
                    guard->m_busy = false;
                    if (!res) {
                        guard->failError(res.error(), QStringLiteral("settings.secrets.validate"));
                        emit guard->changed();
                        return;
                    }
                    bool ok = false;
                    const auto status = parseJsonValue(res.value(), &ok).toObject().value(u"status").toString();
                    // Fixed text prevents upstream errors reflecting credentials into the UI.
                    if (status == u"valid") {
                        guard->m_testMessage = QStringLiteral("Credential accepted.");
                    } else if (status == u"invalid") {
                        guard->m_testMessage = QStringLiteral("Credential was rejected. Check the key and try again.");
                    } else {
                        guard->m_testMessage = QStringLiteral("This credential cannot be verified by the server.");
                    }
                    emit guard->changed();
                }));
        return;
    }

    if (m_drafts.contains(key) && backends.localMode) {
        m_busy = false;
        m_testMessage = QStringLiteral("Save the credential before testing it locally.");
        emit changed();
        return;
    }

    m_tasks.push_back(backends.secrets->check(key.toStdString())
                          .then(m_receiver, [guard, epoch](nodetool::Result<nodetool::SecretCheck> res) {
                              if (!guard) { return; }
                              guard->syncContext();
                              if (guard->m_epoch != epoch) { return; }
                              guard->m_busy = false;
                              if (!res) {
                                  if (res.error().code == nodetool::Errc::Unsupported) {
                                      guard->m_testMessage =
                                          QStringLiteral("This credential cannot be verified by the server.");
                                  } else {
                                      guard->failError(res.error(), QStringLiteral("settings.secrets.validate"));
                                  }
                                  emit guard->changed();
                                  return;
                              }
                              // Fixed text prevents upstream errors reflecting credentials into the UI.
                              switch (res.value().status) {
                              case nodetool::SecretCheck::Status::Valid:
                                  guard->m_testMessage = QStringLiteral("Credential accepted.");
                                  break;
                              case nodetool::SecretCheck::Status::Invalid:
                                  guard->m_testMessage =
                                      QStringLiteral("Credential was rejected. Check the key and try again.");
                                  break;
                              case nodetool::SecretCheck::Status::Unverifiable:
                                  guard->m_testMessage =
                                      QStringLiteral("This credential cannot be verified by the server.");
                                  break;
                              }
                              emit guard->changed();
                          }));
}

void ProviderSettings::checkModels() {
    if (syncContext() || m_busy || dirty() || !m_providerIds.contains(m_group)) { return; }

    auto backends = resolveBackends();
    if (!backends.settings || !backends.secrets) {
        m_message = QStringLiteral("Open a local datastore, a server timeline, or configure NODETOOL_SERVER_URL to edit providers.");
        emit changed();
        return;
    }
    if (backends.localMode) {
        m_message.clear();
        m_testMessage = QStringLiteral("Model availability check requires a connected server.");
        emit changed();
        return;
    }

    m_message.clear();
    m_testMessage = QStringLiteral("Checking saved model availability…");
    m_busy = true;
    emit changed();

    const quint64 epoch = m_epoch;
    const QPointer<ProviderSettings> guard(this);
    const QJsonObject input{{QStringLiteral("provider"), m_providerIds.value(m_group)}};

    m_tasks.push_back(
        callTrpc(backends, "models.llmByProvider", encodeJsonObject(input).toStdString(), false)
            .then(m_receiver, [guard, epoch](nodetool::Result<std::string> res) {
                if (!guard) { return; }
                guard->syncContext();
                if (guard->m_epoch != epoch) { return; }
                guard->m_busy = false;
                if (!res) {
                    guard->failError(res.error(), QStringLiteral("models.llmByProvider"));
                    emit guard->changed();
                    return;
                }
                bool ok = false;
                const auto val = parseJsonValue(res.value(), &ok);
                if (!ok || !val.isArray()) {
                    guard->m_testMessage = QStringLiteral("The server returned an invalid model list. Try again.");
                    emit guard->changed();
                    return;
                }
                const auto count = val.toArray().size();
                guard->m_testMessage =
                    count > 0
                        ? QStringLiteral("The server reports %1 language %2 for the saved settings. A model catalog does not confirm connectivity.")
                              .arg(count)
                              .arg(count == 1 ? QStringLiteral("model") : QStringLiteral("models"))
                        : QStringLiteral("The server reported no language models. Check the saved endpoint and credentials. This provider may not offer language models.");
                emit guard->changed();
            }));
}
