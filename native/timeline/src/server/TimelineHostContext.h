#pragma once

// The Host that timeline readers acquire media through. Readers include this
// header and never the asset cache or the server client.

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

inline const QString kMediaHostProperty = QStringLiteral("timelineMediaHost");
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
    if (!context) { return [] { return std::shared_ptr<nodetool::host::Host>{}; }; }
    return context->source();
}


}  // namespace nt::server
