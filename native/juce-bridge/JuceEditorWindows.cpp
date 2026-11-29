#include "JuceEditorWindows.h"
#include <QGuiApplication>
#include <QPointer>
#include <functional>
#include <stdexcept>
#include <vector>

namespace nt::jucebridge {

// The track window. UI thread only. Shows the session's editor without owning it.
class JuceEditorWindows::EditorWindow final : public juce::DocumentWindow {
public:
    EditorWindow(const QString& title, bool onDesktop, std::function<void()> onClose)
        : DocumentWindow(juce::String(title.toStdString()), juce::Colours::black, DocumentWindow::closeButton, onDesktop),
          onClose_(std::move(onClose)) {
        setUsingNativeTitleBar(true);
    }
    void closeButtonPressed() override {
        setVisible(false);
        onClose_();
    }
private:
    std::function<void()> onClose_;
};

// Destruction order: window_ first, then session_ with its editor and processor.
struct JuceEditorWindows::Entry {
    std::unique_ptr<JuceEditorSession> session;
    std::unique_ptr<EditorWindow> window;
    ~Entry() {
        if (window) { window->clearContentComponent(); }
        window.reset();
        if (session) { session->destroyEditor(); }
        session.reset();
    }
};

JuceEditorWindows::JuceEditorWindows(bool onDesktop, QObject* parent) : QObject(parent), onDesktop_(onDesktop) {
    if (auto* app = qobject_cast<QGuiApplication*>(QCoreApplication::instance())) {
        connect(app, &QCoreApplication::aboutToQuit, this, &JuceEditorWindows::closeAll);
        connect(app, &QGuiApplication::applicationStateChanged, this, &JuceEditorWindows::updateOnTop);
    }
}
JuceEditorWindows::~JuceEditorWindows() {
    // No signals from a destructor: listeners may be gone.
    windows_.clear();
}

bool JuceEditorWindows::open(const QString& trackId, const JuceTrackInstrument& instrument, const QString& title) {
    if (auto found = windows_.find(trackId); found != windows_.end()) {
        if (found->second->session->device() == instrument.device) {
            if (onDesktop_) {
                found->second->window->setVisible(true);
                found->second->window->toFront(true);
            }
            return true;
        }
        close(trackId);
    }
    auto entry = std::make_unique<Entry>();
    try {
        entry->session = std::make_unique<JuceEditorSession>(instrument.device, instrument.state);
    } catch (const std::invalid_argument&) {
        return false;
    }
    auto* editor = entry->session->createEditor();
    if (!editor) { return false; }
    connect(entry->session.get(), &JuceEditorSession::parameterChanged, this,
            [this, trackId](int index, double value) { emit parameterChanged(trackId, index, value); });
    connect(entry->session.get(), &JuceEditorSession::stateCommitted, this,
            [this, trackId](const QString& state) { emit stateCommitted(trackId, state); });
    // The close button runs inside the window's own callback, so the window is
    // deleted later from the Qt event loop.
    QPointer<JuceEditorWindows> self(this);
    entry->window = std::make_unique<EditorWindow>(title, onDesktop_, [self, trackId] {
        QMetaObject::invokeMethod(self.data(), [self, trackId] { if (self) { self->close(trackId); } }, Qt::QueuedConnection);
    });
    auto& window = *entry->window;
    window.setContentNonOwned(editor, true);
    window.setResizable(editor->isResizable(), false);
    window.setAlwaysOnTop(QGuiApplication::applicationState() == Qt::ApplicationActive);
    if (onDesktop_) {
        window.centreWithSize(window.getWidth(), window.getHeight());
        window.setVisible(true);
        window.toFront(true);
    }
    windows_.emplace(trackId, std::move(entry));
    emit openChanged(trackId, true);
    return true;
}
void JuceEditorWindows::close(const QString& trackId) {
    auto found = windows_.find(trackId);
    if (found == windows_.end()) { return; }
    auto entry = std::move(found->second);
    windows_.erase(found);
    entry->session->flush();
    entry.reset();
    emit openChanged(trackId, false);
}
void JuceEditorWindows::closeAll() {
    std::vector<QString> ids;
    ids.reserve(windows_.size());
    for (const auto& [id, entry] : windows_) { ids.push_back(id); }
    for (const auto& id : ids) { close(id); }
}
void JuceEditorWindows::sync(const QHash<QString, JuceTrackInstrument>& tracks) {
    std::vector<QString> gone;
    for (const auto& [id, entry] : windows_) {
        const auto it = tracks.constFind(id);
        if (it == tracks.constEnd() || it->device != entry->session->device()) { gone.push_back(id); }
        else { entry->session->setState(it->state); }
    }
    for (const auto& id : gone) { close(id); }
}
juce::DocumentWindow* JuceEditorWindows::window(const QString& trackId) const {
    const auto found = windows_.find(trackId);
    return found == windows_.end() ? nullptr : found->second->window.get();
}
JuceEditorSession* JuceEditorWindows::session(const QString& trackId) const {
    const auto found = windows_.find(trackId);
    return found == windows_.end() ? nullptr : found->second->session.get();
}
void JuceEditorWindows::updateOnTop() {
    const bool active = QGuiApplication::applicationState() == Qt::ApplicationActive;
    for (const auto& [id, entry] : windows_) { entry->window->setAlwaysOnTop(active); }
}

} // namespace nt::jucebridge
