#pragma once

#include "JuceEditorSession.h"
#include <QHash>
#include <QObject>
#include <QString>
#include <memory>
#include <unordered_map>

namespace nt::jucebridge {

// The device and document state of one track's `juce` instrument.
struct JuceTrackInstrument {
    QString device;
    QString state;
};

// One top-level JUCE window per track that shows the synth's own editor.
// UI thread only, which is also the JUCE message thread.
// Each window has its own JuceEditorSession. The session owns the editor, and
// the window shows it without ownership. A window has the native title bar and
// a close button. It is resizable only when the editor is. It stays on top
// while the application is active. The close button closes the window and its
// editor, never the track instrument. Every close removes the window, then
// tells the processor and deletes the editor, then deletes the processor.
// With `onDesktop` false, windows never get a native peer, for headless tests.
class JuceEditorWindows final : public QObject {
    Q_OBJECT
public:
    explicit JuceEditorWindows(bool onDesktop = true, QObject* parent = nullptr);
    ~JuceEditorWindows() override;
    JuceEditorWindows(const JuceEditorWindows&) = delete;
    JuceEditorWindows& operator=(const JuceEditorWindows&) = delete;

    // Opens the track's window, or raises it when it is open. False when the
    // device is unknown or has no editor.
    bool open(const QString& trackId, const JuceTrackInstrument& instrument, const QString& title);
    // Opens a window that shows `content` and owns it, or raises the open
    // window when its kind matches. `kind` names the device. sync closes the
    // window when the track's kind changes. The content updates itself.
    bool openContent(const QString& trackId, const QString& kind, std::unique_ptr<juce::Component> content,
                     const QString& title);
    void close(const QString& trackId);
    void closeAll();
    // Applies the current document: closes the windows of removed tracks and of
    // tracks with a different device, and loads the state into the session
    // windows. For content windows, `device` holds the kind.
    void sync(const QHash<QString, JuceTrackInstrument>& tracks);
    [[nodiscard]] bool isOpen(const QString& trackId) const { return windows_.contains(trackId); }
    [[nodiscard]] int count() const { return static_cast<int>(windows_.size()); }
    // Borrowed. Valid until the window closes. Null when it is not open.
    [[nodiscard]] juce::DocumentWindow* window(const QString& trackId) const;
    [[nodiscard]] JuceEditorSession* session(const QString& trackId) const;
    // Borrowed. Null when the window is not open or has a session.
    [[nodiscard]] juce::Component* content(const QString& trackId) const;

signals:
    void openChanged(const QString& trackId, bool open);
    void parameterChanged(const QString& trackId, int index, double normalized);
    void stateCommitted(const QString& trackId, const QString& state);

private:
    class EditorWindow;
    struct Entry;
    void updateOnTop();
    void show(const QString& trackId, std::unique_ptr<Entry> entry, juce::Component& shown, bool resizable,
              const QString& title);

    bool onDesktop_;
    std::unordered_map<QString, std::unique_ptr<Entry>> windows_;
};

} // namespace nt::jucebridge
