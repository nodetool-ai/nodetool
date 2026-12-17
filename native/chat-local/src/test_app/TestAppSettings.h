#pragma once
#include <QSettings>
#include <QString>
#include <memory>
namespace nt::chat {
// The test app keeps its settings apart from the real app's. The model picker
// writes an INI file under the user-scope INI path, so `root` replaces that
// path for this process. Appearance settings get their own INI file.
// Call once on the GUI thread before any QSettings is created.
inline const char *testAppOrganization() { return "NodeTool Chat Test"; }
inline void isolateTestAppSettings(const QString &root) {
  QSettings::setPath(QSettings::IniFormat, QSettings::UserScope, root);
}
inline std::unique_ptr<QSettings> testAppSettings() {
  return std::make_unique<QSettings>(QSettings::IniFormat, QSettings::UserScope,
                                     testAppOrganization(), "nodetool-chat-test");
}
} // namespace nt::chat
