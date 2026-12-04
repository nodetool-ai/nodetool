#pragma once

// The Host that timeline readers acquire media, documents, rows, and sync
// through. Readers include this header and never the asset cache or the server
// client.

#include "server/TimelineHost.h"
#include "server/TimelineMediaHost.h"
#include <QQmlContext>
#include <QQmlEngine>
#include <QString>
#include <functional>
#include <memory>

namespace nt::server {

namespace detail {
// UI thread only. The engine's root context owns this object.
class MediaHostContext final : public QObject {
public:
    MediaHostContext(MediaHostSource source, QObject* parent) : QObject(parent), m_source(std::move(source)) {}
    const MediaHostSource& source() const { return m_source; }

private:
    const MediaHostSource m_source;
};

// UI thread only. The engine's root context owns this holder for the unified
// TimelineHost (Local Datastore or Remote ServerSession).
class UnifiedHostContext final : public QObject {
public:
    UnifiedHostContext(std::shared_ptr<TimelineHost> host, QObject* parent)
        : QObject(parent), m_host(std::move(host)) {}
    const std::shared_ptr<TimelineHost>& host() const noexcept { return m_host; }

private:
    // Shared with controllers (AutosaveController, MediaHost) bound to this engine.
    std::shared_ptr<TimelineHost> m_host;
};

inline const QString kMediaHostProperty = QStringLiteral("timelineMediaHost");
inline constexpr QLatin1StringView kTimelineHostProperty("timelineHost");
}  // namespace detail

// UI thread only. The engine's root context owns the holder. A second call
// replaces the source, so a test can install a fake Host after the cache.
inline void installMediaHost(QQmlEngine& engine, MediaHostSource source) {
    auto* context = engine.rootContext();
    if (auto* old = context->contextProperty(detail::kMediaHostProperty).value<QObject*>()) { old->deleteLater(); }
    // NOLINTNEXTLINE(cppcoreguidelines-owning-memory): parented to the engine's root context
    context->setContextProperty(detail::kMediaHostProperty, new detail::MediaHostContext(std::move(source), context));
}

inline MediaHostSource mediaHost(QQmlEngine* engine) {
    auto* context = engine ? dynamic_cast<detail::MediaHostContext*>(
        engine->rootContext()->contextProperty(detail::kMediaHostProperty).value<QObject*>()) : nullptr;
    if (!context) { return [] { return std::shared_ptr<nodetool::MediaStore>{}; }; }
    return context->source();
}

// UI thread only. Installs the unified TimelineHost (Local Datastore or Remote
// ServerSession) on `engine`'s root context and updates the MediaHost source to
// read from it when `host` is non-null.
inline void installTimelineHost(QQmlEngine& engine, std::shared_ptr<TimelineHost> host) {
    auto* context = engine.rootContext();
    const QString key(detail::kTimelineHostProperty);
    if (auto* old = context->contextProperty(key).value<QObject*>()) { old->deleteLater(); }
    // NOLINTNEXTLINE(cppcoreguidelines-owning-memory): parented to the engine's root context
    context->setContextProperty(key, new detail::UnifiedHostContext(host, context));
    if (host) {
        installMediaHost(engine, mediaHostFor(std::move(host)));
    }
}

inline std::shared_ptr<TimelineHost> timelineHost(QQmlEngine* engine) {
    auto* context = engine ? dynamic_cast<detail::UnifiedHostContext*>(
        engine->rootContext()->contextProperty(QString(detail::kTimelineHostProperty)).value<QObject*>()) : nullptr;
    return context ? context->host() : std::shared_ptr<TimelineHost>{};
}

}  // namespace nt::server
