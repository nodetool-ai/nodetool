#pragma once
#include <QObject>
#include <QThread>
#include <deque>
#include <functional>
#include <mutex>
#include <nodetool/core/result.h>

namespace nodetool::game {

// The UI-thread end of UiReceiver. Functions cross threads through a queue
// under a std::mutex, and the Qt event only says "drain". TSan sees the
// mutex, but not Qt's event queue lock, so no handed-off data travels in the
// Qt event itself.
//
// Thread affinity: lives on the callback thread. enqueue is thread-safe.
class UiReceiverAnchor final : public QObject {
  Q_OBJECT
public:
  void enqueue(std::function<void()> fn) {
    {
      std::lock_guard lock(mutex_);
      queue_.push_back(std::move(fn));
    }
    QMetaObject::invokeMethod(this, "drain", Qt::QueuedConnection);
  }
  Q_INVOKABLE void drain() {
    for (;;) {
      std::function<void()> fn;
      {
        std::lock_guard lock(mutex_);
        if (queue_.empty()) {
          return;
        }
        fn = std::move(queue_.front());
        queue_.pop_front();
      }
      fn();
    }
  }

private:
  std::mutex mutex_;
  std::deque<std::function<void()>> queue_;
};

// Runs posted functions on the thread that constructed it, through the Qt
// event loop. This is the smallest stand-in for nodetool::qt::Receiver, which
// native/game cannot reach yet (nodetool_qt_bridge is not in this tree). Swap
// it for that class when the game editor links nodetool_qt_bridge (step A4a).
//
// Thread affinity: constructed and owned on the callback thread. post is
// thread-safe. Functions still queued when the anchor dies are dropped.
class UiReceiver final : public nodetool::Receiver {
public:
  UiReceiver() : anchor_(new UiReceiverAnchor) {}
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

  void post(std::function<void()> fn) override { anchor_->enqueue(std::move(fn)); }

private:
  // Owned. Not parented, so its destruction follows this object.
  UiReceiverAnchor *anchor_;
};

} // namespace nodetool::game
