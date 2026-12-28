#include "EditorHostContext.h"

#include "EditorHost.h"

#include <QQmlEngine>

namespace nodetool::node_editor {
namespace {
constexpr auto kContextObjectName = "nodetoolEditorHostContext";
} // namespace

EditorHostContext::EditorHostContext(QQmlEngine *engine) : QObject(engine) {
    setObjectName(QLatin1String(kContextObjectName));
}

EditorHostContext::~EditorHostContext() = default;

EditorHostContext *EditorHostContext::forEngine(QQmlEngine *engine) {
    if (!engine) { return nullptr; }
    return engine->findChild<EditorHostContext *>(QLatin1String(kContextObjectName), Qt::FindDirectChildrenOnly);
}

void EditorHostContext::setHost(QQmlEngine &engine, const std::shared_ptr<EditorHost> &host) {
    auto *ctx = forEngine(&engine);
    if (!ctx) {
        ctx = new EditorHostContext(&engine); // NOLINT(cppcoreguidelines-owning-memory): parented to QQmlEngine
    }
    ctx->setHost(host);
}

void EditorHostContext::setHost(const std::shared_ptr<EditorHost> &host) {
    const auto previous = m_host.lock();
    if (previous == host) { return; }
    m_host = host;
    emit hostChanged();
}

} // namespace nodetool::node_editor
