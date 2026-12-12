#include <nodetool/media/remote.h>

#include <atomic>
#include <mutex>

namespace nodetool::media::remote {
namespace {

// Thread-safe. mutex guards the URL, which refresh replaces.
class TransportRangeFetcher final : public cache::RangeFetcher, public std::enable_shared_from_this<TransportRangeFetcher> {
public:
    TransportRangeFetcher(Send send, std::string url, std::map<std::string, std::string> headers,
                          std::function<Result<std::string>(std::stop_token)> refresh,
                          AsyncRefresh refreshAsync = {})
        : m_send(std::move(send)),
          m_url(std::move(url)),
          m_headers(std::move(headers)),
          m_refresh(std::move(refresh)),
          m_refreshAsync(std::move(refreshAsync)) {}

    void fetch(cache::RangeCall call, cache::RangeHandlers handlers, std::stop_token stop) override {
        Request request;
        {
            std::lock_guard lock(m_mutex);
            request.url = m_url;
        }
        request.headers = m_headers;
        request.priority = call.priority;
        request.headers["Accept-Encoding"] = "identity";
        if (call.last) request.headers["Range"] = "bytes=" + std::to_string(call.start) + "-" + std::to_string(*call.last);
        if (!call.ifMatch.empty()) request.headers["If-Match"] = call.ifMatch;
        // Net runs head, data and reply in order for one transfer; dataAsync may ack on Work.
        auto shared = std::make_shared<cache::RangeHandlers>(std::move(handlers));
        auto headed = std::make_shared<std::atomic<bool>>(false);
        auto refused = std::make_shared<std::atomic<bool>>(false);
        request.accept = [shared, headed, refused](int status, const std::map<std::string, std::string>& headers) {
            headed->store(true, std::memory_order_release);
            const bool accepted = shared->head(cache::RangeHead{status, headers});
            if (!accepted) refused->store(true, std::memory_order_release);
            return accepted;
        };
        auto sink = [shared, refused](Bytes bytes, std::function<void(Result<void>)> ack) {
            if (refused->load(std::memory_order_acquire)) {
                ack(detail::cancelled());
                return;
            }
            if (shared->dataAsync) {
                // Defer chunk acknowledgement until the disk write job completes (back-pressure).
                shared->dataAsync(std::move(bytes), [refused, ack = std::move(ack)](Result<void> written) mutable {
                    if (!written) refused->store(true, std::memory_order_release);
                    ack(std::move(written));
                });
                return;
            }
            if (!shared->data(bytes.view())) {
                refused->store(true, std::memory_order_release);
                ack(detail::cancelled());
                return;
            }
            ack({});
        };
        auto reply = [shared, headed, refused](Result<Response> response) {
            const auto unframedUnknown200 = [](const Response& value) {
                if (value.status != 200 || value.framed) return false;
                const auto it = value.headers.find("content-length");
                return it == value.headers.end() || it->second.empty();
            };
            if (response && !headed->load(std::memory_order_acquire)) {
                headed->store(true, std::memory_order_release);
                if (!shared->head(cache::RangeHead{response.value().status, response.value().headers})) {
                    shared->done({});
                    return;
                }
                const Result<void> finalResult = unframedUnknown200(response.value())
                    ? Result<void>(Error{Errc::Corrupt, "download length unknown", {}})
                    : Result<void>{};
                if (!response.value().body.empty()) {
                    const auto span = std::as_bytes(std::span(response.value().body));
                    if (shared->dataAsync) {
                        shared->dataAsync(Bytes(std::vector<std::byte>(span.begin(), span.end())),
                                          [shared, finalResult](Result<void> written) {
                                              shared->done(written ? finalResult : std::move(written));
                                          });
                        return;
                    }
                    if (!shared->data(span)) {
                        shared->done({});
                        return;
                    }
                }
                shared->done(finalResult);
                return;
            }
            if (refused->load(std::memory_order_acquire)) {
                shared->done({});
                return;
            }
            if (!response) {
                shared->done(response.error());
                return;
            }
            if (unframedUnknown200(response.value())) {
                shared->done(Error{Errc::Corrupt, "download length unknown", {}});
                return;
            }
            shared->done({});
        };
        m_send(std::move(request), std::move(sink), std::move(reply), std::move(stop));
    }

    Result<void> refresh(std::stop_token stop) override {
        if (!m_refresh) return Error{Errc::Unauthorized, "media URL cannot be refreshed", {}};
        auto url = m_refresh(stop);
        if (!url) return url.error();
        std::lock_guard lock(m_mutex);
        m_url = std::move(url).value();
        return {};
    }

    void refreshAsync(std::stop_token stop, std::function<void(Result<void>)> done) override {
        if (m_refreshAsync) {
            std::weak_ptr<TransportRangeFetcher> weak = weak_from_this();
            m_refreshAsync(std::move(stop), [weak, done = std::move(done)](Result<std::string> url) mutable {
                if (!url) {
                    done(url.error());
                    return;
                }
                if (auto self = weak.lock()) {
                    std::lock_guard lock(self->m_mutex);
                    self->m_url = std::move(url).value();
                }
                done({});
            });
            return;
        }
        done(refresh(std::move(stop)));
    }

private:
    const Send m_send;
    std::mutex m_mutex;
    std::string m_url;
    const std::map<std::string, std::string> m_headers;
    const std::function<Result<std::string>(std::stop_token)> m_refresh;
    const AsyncRefresh m_refreshAsync;
};

} // namespace

std::shared_ptr<cache::RangeFetcher> makeRangeFetcher(Transport& transport, std::string url,
    std::map<std::string, std::string> headers, std::function<Result<std::string>(std::stop_token)> refresh) {
    return makeRangeFetcher([&transport](Request request, Sink sink, Reply reply, std::stop_token stop) {
        transport.send(std::move(request), std::move(sink), std::move(reply), std::move(stop));
    }, std::move(url), std::move(headers), std::move(refresh));
}

std::shared_ptr<cache::RangeFetcher> makeRangeFetcher(Send send, std::string url, std::map<std::string, std::string> headers,
    std::function<Result<std::string>(std::stop_token)> refresh) {
    return std::make_shared<TransportRangeFetcher>(std::move(send), std::move(url), std::move(headers), std::move(refresh));
}

std::shared_ptr<cache::RangeFetcher> makeRangeFetcherAsync(Send send, std::string url,
    std::map<std::string, std::string> headers, AsyncRefresh refreshAsync) {
    return std::make_shared<TransportRangeFetcher>(
        std::move(send), std::move(url), std::move(headers),
        std::function<Result<std::string>(std::stop_token)>{}, std::move(refreshAsync));
}

} // namespace nodetool::media::remote
