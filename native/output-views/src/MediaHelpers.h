#pragma once
#include <QClipboard>
#include <QGuiApplication>
#include <QImage>
#include <QObject>
#include <QQmlEngine>
#include <QQuickRenderControl>
#include <QQuickWindow>
#include <QtQmlIntegration/qqmlintegration.h>
namespace nodetool::outputviews {
// The render window of a QQuickWindow, for a native file dialog's parent.
// Stateless. UI thread only.
class MediaViewerHost : public QObject {
  Q_OBJECT
  QML_ELEMENT
public:
  using QObject::QObject;
  Q_INVOKABLE QWindow *windowFor(QQuickWindow *window) const {
    if (!window) { return nullptr; }
    auto native = QQuickRenderControl::renderWindowFor(window);
    if (!native) { native = window; }
    QQmlEngine::setObjectOwnership(native, QQmlEngine::CppOwnership);
    return native;
  }
};
// Web CopyAssetButton / AssetViewer "Copy image": desktop puts the decoded pixels on the clipboard.
class MediaClipboard : public QObject {
  Q_OBJECT
  QML_ELEMENT
public:
  using QObject::QObject;
  Q_INVOKABLE bool copyImage(const QByteArray &bytes) const {
    const auto image = QImage::fromData(bytes);
    auto *clipboard = QGuiApplication::clipboard();
    if (image.isNull() || !clipboard) { return false; }
    clipboard->setImage(image);
    return true;
  }
  Q_INVOKABLE bool copyText(const QString &text) const {
    auto *clipboard = QGuiApplication::clipboard();
    if (text.isEmpty() || !clipboard) { return false; }
    clipboard->setText(text);
    return true;
  }
};
}
