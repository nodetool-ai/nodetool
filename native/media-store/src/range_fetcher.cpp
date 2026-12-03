#include <nodetool/media/remote.h>

#include <mutex>

namespace nodetool::media::remote {
namespace {

// Thread-safe. mutex guards the URL, which refresh replaces.
class TransportRangeFetcher final : public cache::RangeFetcher {
public:
    TransportRangeFetcher(Send send, std::string url, std::map<std::string, std::string> headers,
                          std::function<Result<std::string>(std::stop_token)> refresh)
        : m_send(std::move(send)), m_url(std::move(url)), m_headers(std::move(headers)), m_refresh(std::move(refresh)) {}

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
        // Net runs head, data and reply in order for one transfer.
        auto shared = std::make_shared<cache::RangeHandlers>(std::move(handlers));
        auto headed = std::make_shared<bool>(false);
        auto refused = std::make_shared<bool>(false);
        request.accept = [shared, headed, refused](int status, const std::map<std::string, std::string>& headers) {
            *headed = true;
            *refused = !shared->head(cache::RangeHead{status, headers});
            return !*refused;
        };
        auto sink = [shared, refused](Bytes bytes, std::function<void(Result<void>)> ack) {
            if (*refused || !shared->data(bytes.view())) { *refused = true; ack(detail::cancelled()); return; }
            ack({});
        };
        auto reply = [shared, headed, refused](Result<Response> response) {
            if (response && !*headed) {
                *headed = true;
                if (!shared->head(cache::RangeHead{response.value().status, response.value().headers})) { shared->done({}); return; }
                if (!response.value().body.empty() && !shared->data(std::as_bytes(std::span(response.value().body)))) { shared->done({}); return; }
            }
            if (*refused) { shared->done({}); return; }
            if (!response) { shared->done(response.error()); return; }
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

private:
    const Send m_send;
    std::mutex m_mutex;
    std::string m_url;
    const std::map<std::string, std::string> m_headers;
    const std::function<Result<std::string>(std::stop_token)> m_refresh;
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

} // namespace nodetool::media::remote
