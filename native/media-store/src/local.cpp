#include <nodetool/media/local.h>

#include <algorithm>
#include <map>
#include <mutex>
#include <vector>

namespace nodetool::media::local {
namespace {
namespace fs = std::filesystem;

// Thread-safe wrapper attaching local variant and contentType to an opened file source.
class LocalLeaseSource final : public detail::LeaseSource {
public:
    LocalLeaseSource(std::shared_ptr<const detail::LeaseSource> inner, MediaVariant variant, std::string contentType)
        : m_inner(std::move(inner)), m_variant(variant), m_contentType(std::move(contentType)) {}
    std::uint64_t size() const noexcept override { return m_inner->size(); }
    std::string_view cacheKey() const noexcept override { return m_inner->cacheKey(); }
    MediaVariant variant() const noexcept override { return m_variant; }
    std::string_view contentType() const noexcept override { return m_contentType; }
    bool complete() const noexcept override { return m_inner->complete(); }
    std::unique_ptr<ByteReader> openReader() const override { return m_inner->openReader(); }
    Op<void> whenComplete() const override { return m_inner->whenComplete(); }
private:
    // Lease clones and readers independently pin the underlying file descriptor.
    std::shared_ptr<const detail::LeaseSource> m_inner;
    const MediaVariant m_variant;
    const std::string m_contentType;
};

// Receiver thread only during delivery. Store mutex guards the weak listener list.
struct Watch {
    std::weak_ptr<void> lifetime;
    std::weak_ptr<Receiver> receiver;
    std::function<void(const MediaProgress&)> callback;
};

// Thread-safe. mutex guards grants, compatibility paths, and watch listeners.
struct State {
    State(Options opts, MediaGrants initial)
        : options(std::move(opts)),
          grants(std::move(initial)),
          work(options.work ? options.work : std::make_shared<Lane>(options.workThreads ? options.workThreads : Lane::workThreads())) {}
    const Options options;
    mutable std::mutex mutex;
    MediaGrants grants;
    std::stop_source stop;
    // Admitted jobs and store facade have independent lifetimes.
    std::shared_ptr<Lane> work;
    std::map<std::string, fs::path> compatibilityPaths;
    std::vector<std::weak_ptr<Watch>> watches;

    std::optional<Error> denied(const MediaRef& ref) const {
        MediaGrants snapshot;
        {
            std::lock_guard lock(mutex);
            snapshot = grants;
        }
        return detail::checkMediaGrant(snapshot, ref, true);
    }

    void publish(const std::string& cacheKey, std::uint64_t size) {
        if (stop.stop_requested()) return;
        std::vector<std::shared_ptr<Watch>> listeners;
        {
            std::lock_guard lock(mutex);
            std::erase_if(watches, [](const auto& weak) { return weak.expired(); });
            for (auto& weak : watches) {
                if (auto live = weak.lock()) listeners.push_back(std::move(live));
            }
        }
        const MediaProgress progress{cacheKey, size, size};
        for (auto& watch : listeners) {
            if (auto receiver = watch->receiver.lock()) {
                receiver->post([weak = std::weak_ptr<Watch>(watch), progress, token = stop.get_token()] {
                    if (token.stop_requested()) return;
                    if (auto live = weak.lock(); live && !live->lifetime.expired() && !live->receiver.expired()) {
                        live->callback(progress);
                    }
                });
            }
        }
    }

    Result<MediaLease> openRef(const MediaRef& ref, MediaUse use, std::stop_token opStop, bool notify) {
        if (stop.stop_requested() || opStop.stop_requested()) return detail::cancelled();
        if (auto error = denied(ref)) return *error;

        std::stop_source combined;
        std::stop_callback callerStop(opStop, [combined]() mutable { combined.request_stop(); });
        std::stop_callback storeStop(stop.get_token(), [combined]() mutable { combined.request_stop(); });
        const auto token = combined.get_token();

        ResolvedFile resolved;
        if (ref.kind == MediaRef::Kind::File) {
            resolved.path = fs::path(ref.id);
            resolved.variant = MediaVariant::Original;
        } else if (ref.kind == MediaRef::Kind::Asset) {
            if (!options.resolveAsset) {
                return Error{Errc::Unsupported, "local asset resolver not configured", ref.id};
            }
            auto found = options.resolveAsset(ref, use, token);
            if (!found) return found.error();
            resolved = std::move(found).value();
        } else {
            if (!options.resolvePackage) {
                return Error{Errc::Unsupported, "local package resolver not configured", ref.id};
            }
            auto found = options.resolvePackage(ref, token);
            if (!found) return found.error();
            resolved = std::move(found).value();
            resolved.variant = MediaVariant::Package;
        }

        auto opened = detail::openFile(resolved.path, token);
        if (!opened) return opened.error();

        if (ref.kind == MediaRef::Kind::File) {
            // Re-verify the opened descriptor's canonical path to prevent TOCTOU symlink escapes.
            if (auto error = denied(MediaRef{MediaRef::Kind::File, opened.value().canonicalPath.string()})) {
                return *error;
            }
        }

        auto source = std::make_shared<LocalLeaseSource>(
            std::move(opened.value().source), resolved.variant, std::move(resolved.contentType));
        const std::string key(source->cacheKey());
        const auto size = source->size();
        {
            std::lock_guard lock(mutex);
            if (stop.stop_requested()) return detail::cancelled();
            compatibilityPaths[key] = std::move(opened.value().canonicalPath);
        }
        if (notify) publish(key, size);
        return MediaLease(std::move(source));
    }
};

// Thread-safe facade. Jobs run on Lane and retain State independently.
class LocalMediaStore final : public MediaStore {
public:
    explicit LocalMediaStore(std::shared_ptr<State> state) : m_state(std::move(state)) {}
    LocalMediaStore(const LocalMediaStore&) = delete;
    LocalMediaStore& operator=(const LocalMediaStore&) = delete;
    ~LocalMediaStore() override { (void)shutdown(std::chrono::steady_clock::now() + std::chrono::milliseconds(20)); }

    Op<void> resolve(std::span<const MediaRef> refs, Priority priority) override {
        std::vector<MediaRef> copied(refs.begin(), refs.end());
        return m_state->work->submit<void>(priority,
            [state = m_state, copied = std::move(copied)](std::stop_token stop) -> Result<void> {
                // Per-reference errors or denials fail only their own acquire, never the batch.
                for (const auto& ref : copied) {
                    if (stop.stop_requested() || state->stop.stop_requested()) return detail::cancelled();
                    (void)state->denied(ref);
                }
                return {};
            });
    }

    Op<MediaLease> acquire(MediaRef ref, MediaRequest request) override {
        return m_state->work->submit<MediaLease>(request.priority,
            [state = m_state, ref = std::move(ref), use = request.use](std::stop_token stop) -> Result<MediaLease> {
                return state->openRef(ref, use, stop, true);
            });
    }

    void prefetch(MediaRef ref, MediaRequest request) override {
        (void)m_state->work->post(request.priority,
            [state = m_state, ref = std::move(ref), use = request.use](std::stop_token stop) {
                (void)state->openRef(ref, use, stop, false);
            });
    }

    Subscription watchProgress(std::shared_ptr<Receiver> on, std::function<void(const MediaProgress&)> fn) override {
        auto watch = std::make_shared<Watch>(Watch{{}, std::move(on), std::move(fn)});
        // Publishers retain callback data, but cannot prolong subscription delivery.
        auto lifetime = std::make_shared<std::shared_ptr<Watch>>(watch);
        watch->lifetime = lifetime;
        std::lock_guard lock(m_state->mutex);
        m_state->watches.push_back(watch);
        return Subscription(std::move(lifetime));
    }

    MediaGrants grants() const override {
        std::lock_guard lock(m_state->mutex);
        return m_state->grants;
    }

    void setProject(std::string projectId) override {
        std::lock_guard lock(m_state->mutex);
        m_state->grants.projectId = std::move(projectId);
    }

    void grantMediaRoot(fs::path root) override {
        std::lock_guard lock(m_state->mutex);
        m_state->grants.mediaRoots.push_back(std::move(root));
    }

    void requestStop() override {
        m_state->stop.request_stop();
        std::lock_guard lock(m_state->mutex);
        m_state->compatibilityPaths.clear();
    }

    fs::path compatibilityPath(const MediaLease& lease) const override {
        std::lock_guard lock(m_state->mutex);
        if (m_state->stop.stop_requested()) return {};
        const auto found = m_state->compatibilityPaths.find(std::string(lease.cacheKey()));
        return found == m_state->compatibilityPaths.end() ? fs::path{} : found->second;
    }

    ShutdownStatus shutdown(std::chrono::steady_clock::time_point deadline) override {
        requestStop();
        return m_state->work->shutdown(deadline);
    }

private:
    // Admitted jobs can outlive this facade on TimedOut shutdown.
    std::shared_ptr<State> m_state;
};

} // namespace

Result<std::unique_ptr<MediaStore>> open(Options options, MediaGrants grants) {
    auto state = std::make_shared<State>(std::move(options), std::move(grants));
    return std::unique_ptr<MediaStore>(std::make_unique<LocalMediaStore>(std::move(state)));
}

} // namespace nodetool::media::local
