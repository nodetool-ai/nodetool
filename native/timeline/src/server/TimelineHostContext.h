#pragma once

// The Host that timeline readers acquire media, documents, rows, and sync
// through. Readers include this header and never the asset cache or the server
// client.

#include "server/TimelineHost.h"
#include "server/TimelineMediaHost.h"
#include <nodetool/secrets/secrets.h>
#include <nodetool/settings/settings.h>
#include <QQmlContext>
#include <QQmlEngine>
#include <QString>
#include <QVariant>
#include <functional>
#include <memory>

namespace nt::server {

using SettingsHostSource = std::function<std::shared_ptr<nodetool::Settings>()>;
using SecretsHostSource = std::function<std::shared_ptr<nodetool::Secrets>()>;

namespace detail {
// UI thread only. The engine's root context owns this object.
class MediaHostContext final : public QObject {
public:
    MediaHostContext(MediaHostSource source, QObject* parent) : QObject(parent), m_source(std::move(source)) {}
    const MediaHostSource& source() const { return m_source; }

private:
    const MediaHostSource m_source;
};

// UI thread only. The engine's root context owns this holder for Settings.
class SettingsHostContext final : public QObject {
public:
    SettingsHostContext(SettingsHostSource source, QObject* parent) : QObject(parent), m_source(std::move(source)) {}
    const SettingsHostSource& source() const { return m_source; }

private:
    const SettingsHostSource m_source;
};

// UI thread only. The engine's root context owns this holder for Secrets.
class SecretsHostContext final : public QObject {
public:
    SecretsHostContext(SecretsHostSource source, QObject* parent) : QObject(parent), m_source(std::move(source)) {}
    const SecretsHostSource& source() const { return m_source; }

private:
    const SecretsHostSource m_source;
};

// UI thread only. The engine's root context owns this holder for the unified
// TimelineHost (Local Datastore or Remote ServerSession).
class UnifiedHostContext final : public QObject {
public:
    UnifiedHostContext(std::shared_ptr<TimelineHost> host, QObject* parent)
        : QObject(parent), m_host(std::move(host)) {}
    const std::shared_ptr<TimelineHost>& host() const noexcept { return m_host; }

private:
    // Shared with controllers (AutosaveController, MediaHost, TimelineProviderSource) bound to this engine.
    std::shared_ptr<TimelineHost> m_host;
};

// Dynamic properties of the engine's root context. C++ reads them through the
// functions below. QML never sees them, so they are not context properties.
inline constexpr auto kMediaHostProperty = "timelineMediaHost";
inline constexpr auto kTimelineHostProperty = "timelineHost";
inline constexpr auto kSettingsHostProperty = "timelineSettingsHost";
inline constexpr auto kSecretsHostProperty = "timelineSecretsHost";

inline QObject* holder(const QQmlContext* context, const char* name) {
    return context->property(name).value<QObject*>();
}

// Replaces the holder that `name` keeps on `context`. `next` is parented to `context`.
inline void setHolder(QQmlContext* context, const char* name, QObject* next) {
    if (auto* old = holder(context, name)) { old->deleteLater(); }
    context->setProperty(name, QVariant::fromValue(next));
}
}  // namespace detail

// UI thread only. The engine's root context owns the holder. A second call
// replaces the source, so a test can install a fake Host after the cache.
inline void installMediaHost(QQmlEngine& engine, MediaHostSource source) {
    auto* context = engine.rootContext();
    // NOLINTNEXTLINE(cppcoreguidelines-owning-memory): parented to the engine's root context
    detail::setHolder(context, detail::kMediaHostProperty, new detail::MediaHostContext(std::move(source), context));
}

inline MediaHostSource mediaHost(QQmlEngine* engine) {
    auto* context = engine ? dynamic_cast<detail::MediaHostContext*>(
        detail::holder(engine->rootContext(), detail::kMediaHostProperty)) : nullptr;
    if (!context) { return [] { return std::shared_ptr<nodetool::MediaStore>{}; }; }
    return context->source();
}

inline void installSettingsHost(QQmlEngine& engine, SettingsHostSource source) {
    auto* context = engine.rootContext();
    // NOLINTNEXTLINE(cppcoreguidelines-owning-memory): parented to the engine's root context
    detail::setHolder(context, detail::kSettingsHostProperty, new detail::SettingsHostContext(std::move(source), context));
}

inline void installSecretsHost(QQmlEngine& engine, SecretsHostSource source) {
    auto* context = engine.rootContext();
    // NOLINTNEXTLINE(cppcoreguidelines-owning-memory): parented to the engine's root context
    detail::setHolder(context, detail::kSecretsHostProperty, new detail::SecretsHostContext(std::move(source), context));
}

inline std::shared_ptr<TimelineHost> timelineHost(QQmlEngine* engine) {
    auto* context = engine ? dynamic_cast<detail::UnifiedHostContext*>(
        detail::holder(engine->rootContext(), detail::kTimelineHostProperty)) : nullptr;
    return context ? context->host() : std::shared_ptr<TimelineHost>{};
}

inline SettingsHostSource settingsHost(QQmlEngine* engine) {
    auto* context = engine ? dynamic_cast<detail::SettingsHostContext*>(
        detail::holder(engine->rootContext(), detail::kSettingsHostProperty)) : nullptr;
    if (context) { return context->source(); }
    if (auto host = timelineHost(engine); host && host->isLocal()) {
        return [host = std::move(host)] { return host->settings(); };
    }
    return [] {
        auto host = activeTimelineHost();
        return host ? host->settings() : std::shared_ptr<nodetool::Settings>{};
    };
}

inline SecretsHostSource secretsHost(QQmlEngine* engine) {
    auto* context = engine ? dynamic_cast<detail::SecretsHostContext*>(
        detail::holder(engine->rootContext(), detail::kSecretsHostProperty)) : nullptr;
    if (context) { return context->source(); }
    if (auto host = timelineHost(engine); host && host->isLocal()) {
        return [host = std::move(host)] { return host->secrets(); };
    }
    return [] {
        auto host = activeTimelineHost();
        return host ? host->secrets() : std::shared_ptr<nodetool::Secrets>{};
    };
}

// UI thread only. Installs the unified TimelineHost (Local Datastore or Remote
// ServerSession) on `engine`'s root context. Pins MediaHost, Settings, and
// Secrets to `host` ONLY in Local mode; in Remote mode, dynamic serverMediaHost
// and target-based resolution remain active so in-place server switches take
// effect immediately.
inline void installTimelineHost(QQmlEngine& engine, std::shared_ptr<TimelineHost> host) {
    auto* context = engine.rootContext();
    // NOLINTNEXTLINE(cppcoreguidelines-owning-memory): parented to the engine's root context
    detail::setHolder(context, detail::kTimelineHostProperty, new detail::UnifiedHostContext(host, context));
    if (host && host->isLocal()) {
        installMediaHost(engine, mediaHostFor(host));
        installSettingsHost(engine, [host] { return host->settings(); });
        installSecretsHost(engine, [host] { return host->secrets(); });
    }
}

}  // namespace nt::server
