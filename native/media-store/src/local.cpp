#include <nodetool/media/local.h>

#include <algorithm>
#include <condition_variable>
#include <map>
#include <mutex>
#include <optional>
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

// Permanent local resolution errors safe to cache across acquire() calls.
bool isPermanentResolutionError(const Error& error) noexcept {
    return error.code == Errc::NotGranted ||
           error.code == Errc::Invalid ||
           error.code == Errc::Unsupported;
}

// Cancels a Completion if its queued Lane job is destroyed without running (e.g. external Lane shutdown).
template<class T>
struct CompletionCancelGuard {
    explicit CompletionCancelGuard(Completion<T> c) : completion(std::move(c)) {}
    CompletionCancelGuard(const CompletionCancelGuard&) = delete;
    CompletionCancelGuard& operator=(const CompletionCancelGuard&) = delete;
    ~CompletionCancelGuard() noexcept {
        try {
            completion.complete(detail::cancelled());
        } catch (...) {
            return;
        }
    }
    Completion<T> completion;
};

// Cached per-asset resolution entries across MediaUse variants (guarded by State::mutex).
struct CachedAsset {
    std::map<MediaUse, Result<ResolvedFile>> byUse;
};

// Thread-safe. mutex guards grants, resolution caches, compatibility paths, activeJobs, and watch listeners.
struct State {
    State(Options opts, MediaGrants initial)
        : options(std::move(opts)),
          grants(std::move(initial)),
          ownsLane(!options.work),
          work(options.work ? options.work : std::make_shared<Lane>(options.workThreads ? options.workThreads : Lane::workThreads())) {}
    const Options options;
    mutable std::mutex mutex;
    std::condition_variable idleCv;
    MediaGrants grants;
    std::stop_source stop;
    const bool ownsLane;
    // Admitted jobs and store facade have independent lifetimes.
    std::shared_ptr<Lane> work;
    std::size_t activeJobs = 0;
    std::vector<std::weak_ptr<detail::TaskState>> cancellations;
    std::size_t nextPrune = 256;
    std::map<std::string, CachedAsset> resolvedAssets;
    std::map<std::string, Result<ResolvedFile>> resolvedPackages;
    std::map<std::string, fs::path> compatibilityPaths;
    std::vector<std::weak_ptr<Watch>> watches;

    // RAII counter tracking in-flight jobs belonging to this store on an external Lane.
    struct JobGuard {
        std::shared_ptr<State> state;
        explicit JobGuard(std::shared_ptr<State> s) : state(std::move(s)) {
            if (state) {
                std::lock_guard lock(state->mutex);
                ++state->activeJobs;
            }
        }
        ~JobGuard() {
            if (state) {
                std::lock_guard lock(state->mutex);
                if (state->activeJobs > 0) {
                    --state->activeJobs;
                    if (state->activeJobs == 0) state->idleCv.notify_all();
                }
            }
        }
        JobGuard(const JobGuard&) = delete;
        JobGuard& operator=(const JobGuard&) = delete;
    };

    template<class T> void track(const Completion<T>& completion) {
        std::lock_guard lock(mutex);
        if (stop.stop_requested()) {
            completion.cancel();
        } else {
            if (cancellations.size() >= nextPrune) {
                std::erase_if(cancellations, [](const auto& weak) { return weak.expired(); });
                nextPrune = std::max<std::size_t>(256, cancellations.size() * 2);
            }
            cancellations.push_back(completion.weakState());
        }
    }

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

    // The asset resolver. The store's own lane runs only this store's I/O jobs, so
    // a resolver call there may wait on an Op: the thread is a worker for the call.
    // A lane passed in Options::work is shared and keeps its HostLane role.
    Result<ResolvedFile> resolveAssetFile(const MediaRef& ref, MediaUse use, std::stop_token token) {
        if (!options.resolveAsset) {
            return Error{Errc::Unsupported, "local asset resolver not configured", ref.id};
        }
        if (!ownsLane) return options.resolveAsset(ref, use, token);
        const ThreadRole previous = detail::threadRole();
        setThreadRole(ThreadRole::Worker);
        struct RestoreRole {
            explicit RestoreRole(ThreadRole r) : role(r) {}
            ~RestoreRole() { setThreadRole(role); }
            RestoreRole(const RestoreRole&) = delete;
            RestoreRole& operator=(const RestoreRole&) = delete;
            ThreadRole role;
        };
        const RestoreRole restore(previous);
        return options.resolveAsset(ref, use, token);
    }

    // Resolves a single reference and updates the in-memory resolution cache.
    // Per-reference errors are stored in the cache for subsequent acquire() calls.
    void resolveOne(const MediaRef& ref, std::stop_token token) {
        if (stop.stop_requested() || token.stop_requested()) return;
        if (denied(ref)) return;
        if (ref.kind == MediaRef::Kind::Asset) {
            Result<ResolvedFile> result = resolveAssetFile(ref, MediaUse::Picture, token);
            if (stop.stop_requested() || token.stop_requested()) return;
            std::lock_guard lock(mutex);
            CachedAsset entry;
            entry.byUse.insert_or_assign(MediaUse::Picture, std::move(result));
            resolvedAssets.insert_or_assign(ref.id, std::move(entry));
        } else if (ref.kind == MediaRef::Kind::Package) {
            Result<ResolvedFile> result = options.resolvePackage
                ? options.resolvePackage(ref, token)
                : Result<ResolvedFile>(Error{Errc::Unsupported, "local package resolver not configured", ref.id});
            if (stop.stop_requested() || token.stop_requested()) return;
            if (result) result.value().variant = MediaVariant::Package;
            std::lock_guard lock(mutex);
            resolvedPackages.insert_or_assign(ref.id, std::move(result));
        }
    }

    std::optional<Result<ResolvedFile>> lookupCached(const MediaRef& ref, MediaUse use) const {
        std::lock_guard lock(mutex);
        if (ref.kind == MediaRef::Kind::Asset) {
            const auto it = resolvedAssets.find(ref.id);
            if (it == resolvedAssets.end()) return std::nullopt;
            if (const auto exact = it->second.byUse.find(use); exact != it->second.byUse.end()) {
                return exact->second;
            }
            if (const auto def = it->second.byUse.find(MediaUse::Picture); def != it->second.byUse.end()) {
                if (def->second &&
                    def->second.value().variant == MediaVariant::Original &&
                    (use == MediaUse::Audio || use == MediaUse::Export)) {
                    return def->second;
                }
            }
            return std::nullopt;
        }
        if (ref.kind == MediaRef::Kind::Package) {
            const auto it = resolvedPackages.find(ref.id);
            if (it != resolvedPackages.end()) return it->second;
        }
        return std::nullopt;
    }

    void cacheResolution(const MediaRef& ref, MediaUse use, const Result<ResolvedFile>& value) {
        if (stop.stop_requested()) return;
        std::lock_guard lock(mutex);
        if (ref.kind == MediaRef::Kind::Asset) {
            resolvedAssets[ref.id].byUse.insert_or_assign(use, value);
        } else if (ref.kind == MediaRef::Kind::Package) {
            resolvedPackages.insert_or_assign(ref.id, value);
        }
    }

    void invalidateCached(const MediaRef& ref) {
        std::lock_guard lock(mutex);
        if (ref.kind == MediaRef::Kind::Asset) {
            resolvedAssets.erase(ref.id);
        } else if (ref.kind == MediaRef::Kind::Package) {
            resolvedPackages.erase(ref.id);
        }
    }

    void evictCachedUse(const MediaRef& ref, MediaUse use) {
        std::lock_guard lock(mutex);
        if (ref.kind == MediaRef::Kind::Asset) {
            if (const auto it = resolvedAssets.find(ref.id); it != resolvedAssets.end()) {
                it->second.byUse.erase(use);
                if (it->second.byUse.empty()) resolvedAssets.erase(it);
            }
        } else if (ref.kind == MediaRef::Kind::Package) {
            resolvedPackages.erase(ref.id);
        }
    }

    Result<ResolvedFile> resolveUncached(const MediaRef& ref, MediaUse use, std::stop_token token) {
        if (detail::isWorkspaceRef(ref)) {
            // A local host names project files by absolute path under a media root.
            return Error{Errc::Unsupported, "local store has no server workspace", ref.id};
        }
        if (ref.kind == MediaRef::Kind::File) {
            return ResolvedFile{fs::path(ref.id), MediaVariant::Original, {}};
        }
        if (ref.kind == MediaRef::Kind::Asset) {
            auto found = resolveAssetFile(ref, use, token);
            if (!stop.stop_requested() && !token.stop_requested() &&
                (found || isPermanentResolutionError(found.error()))) {
                cacheResolution(ref, use, found);
            }
            return found;
        }
        if (!options.resolvePackage) {
            return Error{Errc::Unsupported, "local package resolver not configured", ref.id};
        }
        auto found = options.resolvePackage(ref, token);
        if (found) found.value().variant = MediaVariant::Package;
        if (!stop.stop_requested() && !token.stop_requested() &&
            (found || isPermanentResolutionError(found.error()))) {
            cacheResolution(ref, use, found);
        }
        return found;
    }

    Result<MediaLease> openRef(const MediaRef& ref, MediaUse use, std::stop_token opStop, bool notify) {
        if (stop.stop_requested() || opStop.stop_requested()) return detail::cancelled();
        if (auto error = denied(ref)) return *error;

        std::stop_source combined;
        std::stop_callback callerStop(opStop, [combined]() mutable { combined.request_stop(); });
        std::stop_callback storeStop(stop.get_token(), [combined]() mutable { combined.request_stop(); });
        const auto token = combined.get_token();

        bool fromCache = false;
        ResolvedFile resolved;
        if (auto cached = lookupCached(ref, use)) {
            if (!*cached) {
                if (!isPermanentResolutionError(cached->error())) {
                    evictCachedUse(ref, use);
                }
                return cached->error();
            }
            resolved = cached->value();
            fromCache = true;
        } else {
            auto found = resolveUncached(ref, use, token);
            if (!found) return found.error();
            resolved = std::move(found).value();
        }

        auto opened = detail::openFile(resolved.path, token);
        if (!opened && fromCache && ref.kind != MediaRef::Kind::File) {
            // Cached path became stale on disk: invalidate once and re-resolve.
            invalidateCached(ref);
            auto found = resolveUncached(ref, use, token);
            if (!found) return found.error();
            resolved = std::move(found).value();
            opened = detail::openFile(resolved.path, token);
        }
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
        Completion<void> completion;
        auto op = completion.operation();
        m_state->track(completion);
        std::vector<MediaRef> copied(refs.begin(), refs.end());
        auto guard = std::make_shared<State::JobGuard>(m_state);
        // Shared ownership required because Lane::post stores copyable std::function callables.
        auto cancelGuard = std::make_shared<CompletionCancelGuard<void>>(completion);
        auto queued = m_state->work->post(priority,
            [state = m_state, copied = std::move(copied), completion, guard, cancelGuard](std::stop_token laneStop) {
                std::stop_source combined;
                std::stop_callback c1(completion.stopToken(), [combined]() mutable { combined.request_stop(); });
                std::stop_callback c2(laneStop, [combined]() mutable { combined.request_stop(); });
                std::stop_callback c3(state->stop.get_token(), [combined]() mutable { combined.request_stop(); });
                const auto token = combined.get_token();
                // Per-reference errors or denials fail only their own acquire, never the batch.
                for (const auto& ref : copied) {
                    if (token.stop_requested()) {
                        completion.complete(detail::cancelled());
                        return;
                    }
                    state->resolveOne(ref, token);
                }
                completion.complete({});
            });
        if (!queued) {
            completion.complete(queued.error());
            guard.reset();
            cancelGuard.reset();
        }
        return op;
    }

    Op<MediaLease> acquire(MediaRef ref, MediaRequest request) override {
        Completion<MediaLease> completion;
        auto op = completion.operation();
        m_state->track(completion);
        auto guard = std::make_shared<State::JobGuard>(m_state);
        // Shared ownership required because Lane::post stores copyable std::function callables.
        auto cancelGuard = std::make_shared<CompletionCancelGuard<MediaLease>>(completion);
        auto queued = m_state->work->post(request.priority,
            [state = m_state, ref = std::move(ref), use = request.use, completion, guard, cancelGuard](std::stop_token laneStop) {
                std::stop_source combined;
                std::stop_callback c1(completion.stopToken(), [combined]() mutable { combined.request_stop(); });
                std::stop_callback c2(laneStop, [combined]() mutable { combined.request_stop(); });
                completion.complete(state->openRef(ref, use, combined.get_token(), true));
            });
        if (!queued) {
            completion.complete(queued.error());
            guard.reset();
            cancelGuard.reset();
        }
        return op;
    }

    void prefetch(MediaRef ref, MediaRequest request) override {
        auto guard = std::make_shared<State::JobGuard>(m_state);
        auto queued = m_state->work->post(request.priority,
            [state = m_state, ref = std::move(ref), use = request.use, guard](std::stop_token stop) {
                (void)state->openRef(ref, use, stop, false);
            });
        if (!queued) guard.reset();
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
        m_state->resolvedAssets.clear();
        m_state->resolvedPackages.clear();
    }

    void grantMediaRoot(fs::path root) override {
        std::lock_guard lock(m_state->mutex);
        m_state->grants.mediaRoots.push_back(std::move(root));
        m_state->resolvedAssets.clear();
        m_state->resolvedPackages.clear();
    }

    void requestStop() override {
        m_state->stop.request_stop();
        std::vector<std::weak_ptr<detail::TaskState>> cancel;
        {
            std::lock_guard lock(m_state->mutex);
            cancel.swap(m_state->cancellations);
            m_state->compatibilityPaths.clear();
            m_state->resolvedAssets.clear();
            m_state->resolvedPackages.clear();
        }
        for (auto& weak : cancel) {
            if (auto task = weak.lock()) task->cancel(false);
        }
    }

    fs::path compatibilityPath(const MediaLease& lease) const override {
        std::lock_guard lock(m_state->mutex);
        if (m_state->stop.stop_requested()) return {};
        const auto found = m_state->compatibilityPaths.find(std::string(lease.cacheKey()));
        return found == m_state->compatibilityPaths.end() ? fs::path{} : found->second;
    }

    ShutdownStatus shutdown(std::chrono::steady_clock::time_point deadline) override {
        requestStop();
        if (m_state->ownsLane) {
            return m_state->work->shutdown(deadline);
        }
        // External Lane: drain only this store's own tracked jobs and never shut down the shared lane.
        std::unique_lock lock(m_state->mutex);
        if (deadline == std::chrono::steady_clock::time_point::max()) {
            m_state->idleCv.wait(lock, [&] { return m_state->activeJobs == 0; });
            return ShutdownStatus::Complete;
        }
        return m_state->idleCv.wait_until(lock, deadline, [&] { return m_state->activeJobs == 0; })
            ? ShutdownStatus::Complete
            : ShutdownStatus::TimedOut;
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
