#pragma once

#include <nodetool/host/media.h>
#include <optional>

struct AVIOContext;
struct AVFormatContext;

namespace nt {

using MediaInput = std::variant<std::string, nodetool::host::MediaLease>;

// Convert a local path once on the decode worker. Existing FFmpeg protocol
// inputs retain their interruptible protocol handler and have no local revision
// for the frame cache. A local lease requires a regular file. Streams use an
// explicit protocol (such as pipe:) instead of a FIFO path.
std::optional<nodetool::host::Error> acquireLocalInput(MediaInput& input, std::stop_token stop = {});

struct AvioCloser {
    void operator()(AVIOContext* context) const;
};
using AvioPtr = std::unique_ptr<AVIOContext, AvioCloser>;

AvioPtr makeReadIo(void* source, int (*read)(void*, uint8_t*, int),
                   int64_t (*seek)(void*, int64_t, int));

// Demuxer thread only. The format context borrows pb until it closes.
class LeaseIo {
public:
    explicit LeaseIo(const nodetool::host::MediaLease& lease, std::stop_token stop = {});
    LeaseIo(std::unique_ptr<nodetool::host::ByteReader> reader, std::stop_token stop, std::string filenameHint);
    ~LeaseIo() = default;
    LeaseIo(const LeaseIo&) = delete;
    LeaseIo& operator=(const LeaseIo&) = delete;
    int open(AVFormatContext** format);
    AVIOContext* context() const { return m_context.get(); }

private:
    static int read(void*, uint8_t*, int);
    static int64_t seek(void*, int64_t, int);
    std::unique_ptr<nodetool::host::ByteReader> m_reader;
    std::stop_token m_stop;
    std::string m_filenameHint;
    int (*m_interrupt)(void*) = nullptr;
    void* m_interruptContext = nullptr;
    int64_t m_offset = 0;
    AvioPtr m_context;
};

} // namespace nt
