#pragma once
#include <QObject>
#include <QThread>
#include <functional>
#include <nodetool/core/result.h>

namespace nodetool::game {

// Runs posted functions on the thread that constructed it, through the Qt
// event loop. This is the smallest stand-in for nodetool::qt::Receiver, which
// native/game cannot reach yet (nodetool_qt_bridge is not in this tree). Swap
// it for that class when the game editor links nodetool_qt_bridge (step A4a).
//
// Thread affinity: constructed and owned on the callback thread. post is
// thread-safe. The anchor QObject lives on the callback thread. A posted
// function that arrives after the anchor is gone is dropped by Qt.
class UiReceiver final : public nodetool::Receiver {
public:
  UiReceiver() : anchor_(new QObject) {}
  ~UiReceiver() override {
    // The last reference can drop on a lane worker while it posts. Delete the
    // anchor on its own thread then.
    if (anchor_->thread() == QThread::currentThread()) {
      delete anchor_;
    } else {
      anchor_->deleteLater();
    }
  }
  UiReceiver(const UiReceiver &) = delete;
  UiReceiver &operator=(const UiReceiver &) = delete;

  void post(std::function<void()> fn) override {
    QMetaObject::invokeMethod(anchor_, std::move(fn), Qt::QueuedConnection);
  }

private:
  // Owned. Not parented, so its destruction follows this object.
  QObject *anchor_;
};

} // namespace nodetool::game
