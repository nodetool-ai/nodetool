#pragma once
#include "ProviderSettingsSource.h"

#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QJsonValue>

#include <chrono>
#include <memory>
#include <optional>
#include <utility>

// A scripted ProviderSettingsSource. In server mode a test sets `handler`, and
// every tRPC call, including the ones of the Settings and Secrets server
// facades, runs it on a worker lane. In local mode a test passes its own
// facades to setLocal(). setKey() changes the context like a server switch.
//
// UI thread only. The handler runs on the lane thread, so the state it reads
// needs its own synchronization.
class FakeProviderSettingsSource : public ProviderSettingsSource {
    Q_OBJECT
public:
    struct Reply {
        QJsonValue data;
        std::optional<nodetool::Error> error;
    };
    using Handler = std::function<Reply(bool mutation, const QString& procedure, const QJsonObject& input)>;

    explicit FakeProviderSettingsSource(QObject* parent = nullptr) : ProviderSettingsSource(parent) {}
    ~FakeProviderSettingsSource() override {
        (void)m_lane->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(2));
    }

    Handler handler;

    void setKey(const QString& key) {
        m_key = key;
        emit contextChanged();
    }
    void setLocal(std::shared_ptr<nodetool::Settings> settings, std::shared_ptr<nodetool::Secrets> secrets) {
        m_settings = std::move(settings);
        m_secrets = std::move(secrets);
        setKey(QStringLiteral("local"));
    }

    QString contextKey() const override { return m_key; }
    ProviderBackends backends() override {
        if (m_settings && m_secrets) {
            return {m_settings, m_secrets, {}, true};
        }
        if (!handler) { return {}; }
        auto call = [lane = m_lane, handler = handler](std::string procedure, std::string input,
                                                       bool mutation) -> nodetool::Op<std::string> {
            return lane->submit<std::string>(nodetool::Priority::Interactive,
                [handler, procedure = std::move(procedure), input = std::move(input),
                 mutation](std::stop_token) -> nodetool::Result<std::string> {
                    const auto request = QJsonDocument::fromJson(QByteArray::fromStdString(input)).object();
                    const auto reply = handler(mutation, QString::fromStdString(procedure), request);
                    if (reply.error) { return *reply.error; }
                    const auto document = reply.data.isArray() ? QJsonDocument(reply.data.toArray())
                                                               : QJsonDocument(reply.data.toObject());
                    return document.toJson(QJsonDocument::Compact).toStdString();
                });
        };
        return {std::shared_ptr<nodetool::Settings>(nodetool::settings::server(call)),
                std::shared_ptr<nodetool::Secrets>(nodetool::secrets::server(call)), call, false};
    }

private:
    QString m_key = QStringLiteral("fake-server");
    // Shared with the call closures, which the facades can keep after the source is gone.
    std::shared_ptr<nodetool::Lane> m_lane = std::make_shared<nodetool::Lane>(1);
    std::shared_ptr<nodetool::Settings> m_settings;
    std::shared_ptr<nodetool::Secrets> m_secrets;
};
