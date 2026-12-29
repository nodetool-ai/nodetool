#include "server/GenerationTarget.h"
#include "TimelineProviderSource.h"

#include "server/TimelineHostContext.h"

#include <QJsonArray>
#include <QJsonDocument>
#include <QQmlEngine>

#include <chrono>
#include <string>
#include <utility>

namespace {

QString targetFingerprint(const nt::server::SaveTarget& target) {
    return target.server.toString() + u'\n' + target.token + u'\n' + target.expectedInstance;
}

QString hostFingerprint(const QString& prefix, const nt::server::TimelineHost& host) {
    if (host.isLocal()) {
        const auto dirUtf8 = host.dataDir().u8string();
        const QString dir = QString::fromUtf8(reinterpret_cast<const char*>(dirUtf8.data()),
                                              static_cast<qsizetype>(dirUtf8.size()));
        return QStringLiteral("local%1:%2:%3").arg(prefix, dir, host.userId());
    }
    return QStringLiteral("remote%1:%2\n%3\n%4")
        .arg(prefix, host.baseUrl().toString(), host.token(), host.expectedInstance());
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

ProviderBackends backendsOf(const std::shared_ptr<nt::server::TimelineHost>& host) {
    ProviderBackends out;
    if (!host) { return out; }
    out.settings = host->settings();
    out.secrets = host->secrets();
    out.localMode = host->isLocal();
    // The Providers group of the host's Services: the server, or the provider
    // sidecar of a local project. Local mode reads its catalog from the
    // settings and secrets above and does not call it yet.
    if (const auto services = host->appHost()->services(); services && services->providers()) {
        out.call = [providers = services->providers()](std::string procedure, std::string input, bool mutation) {
            return providers->call(std::move(procedure), std::move(input), mutation);
        };
    }
    return out;
}

}  // namespace

TimelineProviderSource::TimelineProviderSource(QObject* parent) : ProviderSettingsSource(parent) {}

TimelineProviderSource::~TimelineProviderSource() {
    if (m_testLane) {
        (void)m_testLane->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(2));
        m_testLane.reset();
    }
    retireRemoteHost();
}

void TimelineProviderSource::retireRemoteHost() {
    if (m_remoteHost) {
        nt::server::retireTimelineHostAsync(std::move(m_remoteHost));
        m_remoteHost.reset();
    }
    m_remoteHostKey.clear();
}

void TimelineProviderSource::setHostForTest(std::shared_ptr<nt::server::TimelineHost> host) {
    m_testHost = std::move(host);
    emit contextChanged();
}

void TimelineProviderSource::setBackendsForTest(std::shared_ptr<nodetool::Settings> settings,
                                                std::shared_ptr<nodetool::Secrets> secrets) {
    m_testSettings = std::move(settings);
    m_testSecrets = std::move(secrets);
    emit contextChanged();
}

void TimelineProviderSource::setCallForTest(Call call) {
    m_call = std::move(call);
    if (m_call && !m_testLane) {
        m_testLane = std::make_shared<nodetool::Lane>(1);
    }
}

void TimelineProviderSource::setTargetForTest(const nt::server::SaveTarget& target) {
    m_testTarget = target;
    emit contextChanged();
}

QString TimelineProviderSource::unavailableMessage() const {
    return QStringLiteral("Open a local datastore, a server timeline, or configure NODETOOL_SERVER_URL to edit providers.");
}

std::optional<nt::server::SaveTarget> TimelineProviderSource::currentTarget() const {
    if (m_testTarget) { return m_testTarget; }
    if (const auto target = nt::server::generationTarget()) { return target; }
    const QUrl url(qEnvironmentVariable("NODETOOL_SERVER_URL"));
    if (!url.isValid() || url.host().isEmpty() || (url.scheme() != u"http" && url.scheme() != u"https")) {
        return std::nullopt;
    }
    return nt::server::SaveTarget{url, qEnvironmentVariable("NODETOOL_API_TOKEN"), {}, {},
                                  qEnvironmentVariable("NODETOOL_TIMELINE_EXPECT_INSTANCE")};
}

QString TimelineProviderSource::contextKey() const {
    if (m_testSettings && m_testSecrets) {
        return QStringLiteral("injected:%1:%2")
            .arg(reinterpret_cast<quintptr>(m_testSettings.get()))
            .arg(reinterpret_cast<quintptr>(m_testSecrets.get()));
    }
    if (m_testHost) {
        return hostFingerprint(QStringLiteral("-test"), *m_testHost);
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
        return hostFingerprint({}, *host);
    }
    if (auto host = nt::server::activeTimelineHost(); hostMatchesCurrent(host)) {
        return hostFingerprint({}, *host);
    }
    if (target) {
        return QStringLiteral("target:%1").arg(targetFingerprint(*target));
    }
    return {};
}

ProviderBackends TimelineProviderSource::backends() {
    ProviderBackends out;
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
        out.call = [lane = m_testLane, call = m_call](std::string procedure, std::string inputJson,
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
        out.settings = std::shared_ptr<nodetool::Settings>(nodetool::settings::server(out.call));
        out.secrets = std::shared_ptr<nodetool::Secrets>(nodetool::secrets::server(out.call));
        out.localMode = false;
        return out;
    }
    if (m_testHost) {
        return backendsOf(m_testHost);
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
                retireRemoteHost();
                return backendsOf(host);
            }
            if (!target) {
                auto settingsSrc = nt::server::settingsHost(engine);
                auto secretsSrc = nt::server::secretsHost(engine);
                auto s = settingsSrc ? settingsSrc() : nullptr;
                auto k = secretsSrc ? secretsSrc() : nullptr;
                if (s && k) {
                    retireRemoteHost();
                    out.settings = std::move(s);
                    out.secrets = std::move(k);
                    out.localMode = true;
                    return out;
                }
            }
        }
        if (auto host = nt::server::activeTimelineHost(); hostMatchesCurrent(host)) {
            retireRemoteHost();
            return backendsOf(host);
        }
    }

    if (!target) {
        retireRemoteHost();
        return out;
    }
    const QString key = targetFingerprint(*target);
    if (!m_remoteHost || m_remoteHostKey != key) {
        retireRemoteHost();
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
    return backendsOf(m_remoteHost);
}
