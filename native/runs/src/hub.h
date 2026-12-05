#pragma once

#include <nodetool/runs/runs.h>

#include <algorithm>
#include <functional>
#include <iterator>
#include <memory>
#include <mutex>
#include <tuple>
#include <type_traits>
#include <utility>
#include <vector>

namespace nodetool::runs::detail {

// Thread-safe. mutex guards the watcher list. Each Subscription owns a lifetime
// token; queued deliveries check it, so a dropped Subscription receives nothing.
// Publish from one thread at a time to keep each watcher's order.
template<class... A> class Hub {
public:
    Subscription add(std::shared_ptr<Receiver> on, std::function<void(A...)> fn) {
        auto life = std::make_shared<int>(0);
        auto watcher = std::make_shared<Watcher>(Watcher{life, std::move(on), std::move(fn)});
        std::lock_guard lock(mutex);
        if (!stopped) watchers.push_back(std::move(watcher));
        return Subscription(std::move(life));
    }

    // Posts to one new watcher only, for an initial state.
    Subscription addWith(std::shared_ptr<Receiver> on, std::function<void(A...)> fn, A... initial) {
        auto life = std::make_shared<int>(0);
        auto watcher = std::make_shared<Watcher>(Watcher{life, std::move(on), std::move(fn)});
        {
            std::lock_guard lock(mutex);
            if (stopped) return Subscription(std::move(life));
            watchers.push_back(watcher);
        }
        if (watcher->on) {
            watcher->on->post([watcher, initial...] {
                if (watcher->life.lock()) watcher->fn(initial...);
            });
        }
        return Subscription(std::move(life));
    }

    void publish(A... args) {
        std::vector<std::shared_ptr<Watcher>> live;
        // Expired watchers end after the unlock: their captures may call back into the backend.
        std::vector<std::shared_ptr<Watcher>> expired;
        {
            std::lock_guard lock(mutex);
            const auto split = std::stable_partition(watchers.begin(), watchers.end(), [](const auto& w) { return !w->life.expired(); });
            expired.assign(std::make_move_iterator(split), std::make_move_iterator(watchers.end()));
            watchers.erase(split, watchers.end());
            live = watchers;
        }
        // One shared payload, so copying a queued delivery copies two pointers and cannot throw.
        auto payload = std::make_shared<const std::tuple<std::decay_t<A>...>>(std::move(args)...);
        for (const auto& w : live) {
            if (!w->on) continue;
            w->on->post([w, payload] {
                if (w->life.lock()) std::apply(w->fn, *payload);
            });
        }
    }

    void stop() {
        std::vector<std::shared_ptr<Watcher>> dropped;
        std::lock_guard lock(mutex);
        stopped = true;
        dropped.swap(watchers);
    }

private:
    struct Watcher {
        std::weak_ptr<void> life;
        std::shared_ptr<Receiver> on;
        std::function<void(A...)> fn;
    };
    std::mutex mutex;
    std::vector<std::shared_ptr<Watcher>> watchers;  // guarded by mutex
    bool stopped = false;                            // guarded by mutex
};

inline Error cancelledError() { return {Errc::Cancelled, "runs backend is shut down", {}}; }

template<class T> Op<T> ready(Result<T> value) {
    Completion<T> out;
    auto op = out.operation();
    out.complete(std::move(value));
    return op;
}

} // namespace nodetool::runs::detail
