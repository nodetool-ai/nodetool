#pragma once

#include <QObject>

#include <memory>

class QQmlEngine;

namespace nodetool::node_editor {

class EditorHost;

// Engine-scoped holder for the active EditorHost so QML-instantiated helpers
// (such as ModelCatalogController inside NodeTool.Storyboard's ShotRenderDialog)
// can observe host changes without global or static mutable state.
//
// Thread affinity: UI thread only.
// Ownership: parented to its QQmlEngine and destroyed with it. Holds a weak
// reference to EditorHost so it never extends host shutdown lifetime.
class EditorHostContext final : public QObject {
    Q_OBJECT
public:
    explicit EditorHostContext(QQmlEngine *engine);
    ~EditorHostContext() override;

    static EditorHostContext *forEngine(QQmlEngine *engine);
    static void setHost(QQmlEngine &engine, const std::shared_ptr<EditorHost> &host);

    std::shared_ptr<EditorHost> host() const { return m_host.lock(); }
    void setHost(const std::shared_ptr<EditorHost> &host);

signals:
    void hostChanged();

private:
    std::weak_ptr<EditorHost> m_host;
};

} // namespace nodetool::node_editor
