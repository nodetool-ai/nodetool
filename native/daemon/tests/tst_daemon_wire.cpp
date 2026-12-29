// tst_daemon_wire (daemon.md section 12): the frame codec, its bounds, the
// incremental decoder, the message headers and the endpoint paths. The
// `fixtures` case is the oracle of the TypeScript client (sidecar.md 4.3):
// fixtures/wire/cpp-frames.json holds frames of this codec, which
// packages/daemon-client decodes, and fixtures/wire/ts-frames.json holds
// frames of the TypeScript codec, which this case decodes.
#include "nodetool/daemon/wire/errors.h"
#include "nodetool/daemon/wire/frame.h"
#include "nodetool/daemon/wire/messages.h"
#include "nodetool/daemon/wire/paths.h"

#include <cstdlib>
#if defined(_WIN32)
#include <process.h>
#else
#include <unistd.h>
#endif
#include <filesystem>
#include <fstream>
#include <functional>
#include <iostream>
#include <sstream>
#include <stdexcept>
#include <string>
#include <utility>
#include <vector>

using namespace nodetool;
using namespace nodetool::daemon::wire;
using nlohmann::json;

namespace {

int processId() {
#if defined(_WIN32)
    return _getpid();
#else
    return static_cast<int>(::getpid());
#endif
}


void require(bool ok, const std::string& message) { if (!ok) throw std::runtime_error(message); }

std::vector<std::byte> bytesOf(std::initializer_list<int> values) {
    std::vector<std::byte> out;
    for (int v : values) out.push_back(static_cast<std::byte>(v));
    return out;
}

std::vector<std::byte> filler(std::size_t size) { return std::vector<std::byte>(size, std::byte{0x5a}); }

void putU32(std::vector<std::byte>& out, std::size_t at, std::uint32_t value) {
    for (unsigned i = 0; i < 4; ++i) out[at + i] = static_cast<std::byte>((value >> (8U * i)) & 0xFFU);
}

// A raw frame prefix: frameLen, type, flags, reserved, headerLen.
std::vector<std::byte> prefix(std::uint32_t frameLen, std::uint32_t headerLen, int type = 3, int flags = 0,
                              int reserved = 0) {
    std::vector<std::byte> out(12, std::byte{0});
    putU32(out, 0, frameLen);
    out[4] = static_cast<std::byte>(type);
    out[5] = static_cast<std::byte>(flags);
    out[6] = static_cast<std::byte>(reserved);
    putU32(out, 8, headerLen);
    return out;
}

std::vector<std::byte> encodeOk(const Frame& frame, FrameBounds bounds) {
    auto encoded = encodeFrame(frame, bounds);
    require(encoded.has_value(), "encode failed: " + (encoded ? std::string() : encoded.error().message));
    return std::move(encoded).value();
}

std::vector<Frame> decodeOk(FrameDecoder& decoder, const std::vector<std::byte>& bytes) {
    auto frames = decoder.feed(bytes);
    require(frames.has_value(), "decode failed: " + (frames ? std::string() : frames.error().message));
    return std::move(frames).value();
}

void expectDecodeError(FrameBounds bounds, const std::vector<std::byte>& bytes, FrameErrc code, const std::string& what) {
    FrameDecoder decoder(bounds);
    auto frames = decoder.feed(bytes);
    require(!frames.has_value(), what + ": decoder accepted the frame");
    require(frames.error().code == code,
            what + ": expected " + std::string(toString(code)) + ", got " + std::string(toString(frames.error().code)));
    require(decoder.failed() && decoder.buffered() == 0, what + ": decoder kept bytes after the error");
    auto again = decoder.feed(bytesOf({}));
    require(!again.has_value() && again.error().code == code, what + ": the error is not final");
}

void expectEncodeError(const Frame& frame, FrameBounds bounds, FrameErrc code, const std::string& what) {
    auto encoded = encodeFrame(frame, bounds);
    require(!encoded.has_value(), what + ": encoder accepted the frame");
    require(encoded.error().code == code, what + ": wrong encode error " + std::string(toString(encoded.error().code)));
}

// A header object whose compact JSON is exactly `size` bytes: {"p":"xxx..."}.
json headerOfSize(std::size_t size) {
    const std::size_t overhead = std::string(R"({"p":""})").size();
    require(size >= overhead, "header size too small");
    return json{{"p", std::string(size - overhead, 'x')}};
}

// A frame whose frameLen is exactly `frameLen`, with header `{}` and filler payload.
Frame frameOfLen(std::uint32_t frameLen) {
    return Frame{FrameType::Request, json::object(), filler(frameLen - kFrameFixedBytes - 2)};
}

void roundTrip() {
    Frame frame{FrameType::Request, json{{"id", 1}, {"method", "documents.save"}}, bytesOf({0, 1, 2, 255})};
    auto bytes = encodeOk(frame, FrameBounds::afterWelcome());
    FrameDecoder decoder(FrameBounds::afterWelcome());
    auto frames = decodeOk(decoder, bytes);
    require(frames.size() == 1, "one frame");
    require(frames[0].type == frame.type && frames[0].header == frame.header && frames[0].payload == frame.payload,
            "frame changed in the round trip");
    require(decoder.buffered() == 0 && decoder.finish().has_value(), "clean EOF after a frame");

    // The byte-level cancel frame of 4.11.
    auto cancel = encodeOk(Frame{FrameType::Cancel, toJson(Cancel{7}), {}}, FrameBounds::beforeWelcome());
    const auto expected = bytesOf({0x10, 0, 0, 0, 0x06, 0, 0, 0, 0x08, 0, 0, 0,
                                   0x7b, 0x22, 0x69, 0x64, 0x22, 0x3a, 0x37, 0x7d});
    require(cancel == expected, "cancel frame bytes differ from 4.11");

    // Every frame type, an empty payload and a payload with no header fields.
    for (int t = 1; t <= 8; ++t) {
        Frame f{static_cast<FrameType>(t), json::object(), {}};
        FrameDecoder d;
        auto out = decodeOk(d, encodeOk(f, FrameBounds::beforeWelcome()));
        require(out.size() == 1 && out[0].type == f.type && out[0].payload.empty(), "type round trip");
    }
}

void frameBounds() {
    const auto before = FrameBounds::beforeWelcome();
    const auto after = FrameBounds::afterWelcome();
    require(before.maxFrameLen == 64U * 1024U, "bound before welcome");
    require(after.maxFrameLen == 8U + 1024U * 1024U + 64U * 1024U * 1024U, "bound after welcome");
    require(FrameBounds::afterWelcome(UINT64_MAX).maxFrameLen == 0xFFFFFFFFU, "bound clamps to u32");

    // frameLen minimum: 7 is a transport violation. 8 passes step 1 (see "empty header").
    expectDecodeError(before, prefix(7, 0), FrameErrc::FrameTooShort, "frameLen 7");
    expectDecodeError(before, prefix(0, 0), FrameErrc::FrameTooShort, "frameLen 0");
    {
        auto bytes = prefix(10, 2);
        FrameDecoder d;
        auto r = d.feed(bytes);
        require(r.has_value() && r.value().empty() && d.buffered() == 12, "a valid prefix waits for its header");
        auto header = bytesOf({'{', '}'});
        bytes.insert(bytes.end(), header.begin(), header.end());
        FrameDecoder d2;
        auto frames = decodeOk(d2, bytes);
        require(frames.size() == 1 && frames[0].header == json::object(), "smallest frame decodes");
    }

    // Bound before welcome: at the limit and one past it, both directions.
    {
        auto bytes = encodeOk(frameOfLen(before.maxFrameLen), before);
        require(bytes.size() == 4U + before.maxFrameLen, "encoded size at the bound");
        FrameDecoder d(before);
        require(decodeOk(d, bytes).size() == 1, "frame at the bound decodes");
        expectEncodeError(frameOfLen(before.maxFrameLen + 1), before, FrameErrc::FrameTooLong, "encode bound + 1");
        // The decoder refuses from the 4-byte prefix alone, before any body arrives.
        auto over = prefix(before.maxFrameLen + 1, 2);
        over.resize(4);
        expectDecodeError(before, over, FrameErrc::FrameTooLong, "decode bound + 1 before welcome");
    }

    // Bound after welcome, at the default maxPayloadBytes. The decoder decides
    // from the prefix, so the test needs no 65 MiB buffer for the refusal.
    {
        FrameDecoder d(after);
        auto r = d.feed(prefix(after.maxFrameLen, 2));
        require(r.has_value() && r.value().empty(), "prefix at the bound after welcome waits for the body");
        expectDecodeError(after, prefix(after.maxFrameLen + 1, 2), FrameErrc::FrameTooLong, "decode bound + 1 after welcome");
        // A bound from a smaller maxPayloadBytes, with full frames in both directions.
        const auto small = FrameBounds::afterWelcome(4096);
        Frame atLimit{FrameType::Response, headerOfSize(kMaxHeaderBytes), filler(4096)};
        auto bytes = encodeOk(atLimit, small);
        require(bytes.size() == 4U + small.maxFrameLen, "header and payload at their limits fill the bound");
        FrameDecoder ds(small);
        auto frames = decodeOk(ds, bytes);
        require(frames.size() == 1 && frames[0].payload.size() == 4096, "payload at the limit decodes");
        Frame overLimit{FrameType::Response, headerOfSize(kMaxHeaderBytes), filler(4097)};
        expectEncodeError(overLimit, small, FrameErrc::FrameTooLong, "encode payload + 1");
        auto overBytes = encodeOk(overLimit, FrameBounds::afterWelcome(4097));
        expectDecodeError(small, overBytes, FrameErrc::FrameTooLong, "decode payload + 1");
    }

    // Header bound: 1 MiB decodes and encodes, 1 MiB + 1 fails in both directions.
    {
        Frame atLimit{FrameType::Request, headerOfSize(kMaxHeaderBytes), {}};
        auto bytes = encodeOk(atLimit, after);
        FrameDecoder d(after);
        auto frames = decodeOk(d, bytes);
        require(frames.size() == 1 && frames[0].header == atLimit.header, "1 MiB header decodes");
        Frame overLimit{FrameType::Request, headerOfSize(kMaxHeaderBytes + 1), {}};
        expectEncodeError(overLimit, after, FrameErrc::HeaderTooLong, "encode header + 1");
        expectDecodeError(after, prefix(kFrameFixedBytes + kMaxHeaderBytes + 1, kMaxHeaderBytes + 1),
                          FrameErrc::HeaderTooLong, "decode header + 1");
        // At the limit the decoder accepts the prefix and waits.
        FrameDecoder d2(after);
        auto r = d2.feed(prefix(kFrameFixedBytes + kMaxHeaderBytes, kMaxHeaderBytes));
        require(r.has_value() && r.value().empty(), "header prefix at the limit waits");
    }
}

void headerAboveFrame() {
    // headerLen = frameLen - 8 is the largest legal value. One more fails before any subtraction.
    {
        auto bytes = prefix(10, 2);
        auto header = bytesOf({'{', '}'});
        bytes.insert(bytes.end(), header.begin(), header.end());
        FrameDecoder d;
        require(decodeOk(d, bytes).size() == 1, "headerLen = frameLen - 8 decodes");
    }
    expectDecodeError(FrameBounds::beforeWelcome(), prefix(10, 3), FrameErrc::HeaderTooLong, "headerLen = frameLen - 7");
    expectDecodeError(FrameBounds::beforeWelcome(), prefix(8, 1), FrameErrc::HeaderTooLong, "headerLen 1 in an 8-byte frame");
    expectDecodeError(FrameBounds::beforeWelcome(), prefix(16, 0xFFFFFFFFU), FrameErrc::HeaderTooLong, "headerLen u32 max");
    expectDecodeError(FrameBounds::beforeWelcome(), prefix(16, 0xFFFFFFF9U), FrameErrc::HeaderTooLong, "headerLen wraps with + 8");

    // Step 3: type, flags, reserved and the header JSON.
    auto withBody = [](std::vector<std::byte> p, std::string body) {
        for (char c : body) p.push_back(static_cast<std::byte>(c));
        return p;
    };
    const auto b = FrameBounds::beforeWelcome();
    expectDecodeError(b, withBody(prefix(10, 2, 0), "{}"), FrameErrc::UnknownType, "type 0");
    expectDecodeError(b, withBody(prefix(10, 2, 9), "{}"), FrameErrc::UnknownType, "type 9");
    expectDecodeError(b, withBody(prefix(10, 2, 3, 1), "{}"), FrameErrc::BadFlags, "flags 1");
    expectDecodeError(b, withBody(prefix(10, 2, 3, 0, 1), "{}"), FrameErrc::BadReserved, "reserved 1");
    expectDecodeError(b, withBody(prefix(10, 2), "[]"), FrameErrc::HeaderNotObject, "array header");
    expectDecodeError(b, withBody(prefix(8, 0), ""), FrameErrc::HeaderNotJson, "empty header");
    expectDecodeError(b, withBody(prefix(12, 4), "{}{}"), FrameErrc::HeaderNotJson, "two JSON values");
    expectDecodeError(b, withBody(prefix(16, 8), "{\"a\":\"\xff\"}"), FrameErrc::HeaderNotJson, "invalid UTF-8");
    // The order of 4.2: a length failure wins over a bad type in the same prefix.
    expectDecodeError(b, prefix(10, 3, 0), FrameErrc::HeaderTooLong, "length before type");
}

void oneByteAtATime() {
    auto a = encodeOk(Frame{FrameType::Hello, json{{"x", "one"}}, bytesOf({9, 8, 7})}, FrameBounds::beforeWelcome());
    auto c = encodeOk(Frame{FrameType::Goodbye, json{{"reason", "client_exit"}}, {}}, FrameBounds::beforeWelcome());
    std::vector<std::byte> stream = a;
    stream.insert(stream.end(), c.begin(), c.end());
    FrameDecoder decoder;
    std::vector<Frame> frames;
    for (std::size_t i = 0; i < stream.size(); ++i) {
        auto out = decoder.feed(std::span<const std::byte>(&stream[i], 1));
        require(out.has_value(), "byte feed failed at " + std::to_string(i));
        const bool completesFirst = i + 1 == a.size();
        const bool completesSecond = i + 1 == stream.size();
        require(out.value().size() == ((completesFirst || completesSecond) ? 1U : 0U),
                "frame delivered at the wrong byte " + std::to_string(i));
        for (auto& f : out.value()) frames.push_back(std::move(f));
        if (!completesFirst && !completesSecond) require(decoder.buffered() > 0, "partial frame not buffered");
    }
    require(frames.size() == 2 && frames[0].payload == bytesOf({9, 8, 7}) && frames[1].type == FrameType::Goodbye,
            "frames from single bytes");
    require(decoder.finish().has_value(), "no partial frame left");

    // A bad length is caught as soon as its 4 bytes arrive.
    FrameDecoder bad;
    auto p = prefix(5, 0);
    for (std::size_t i = 0; i < 3; ++i) require(bad.feed(std::span<const std::byte>(&p[i], 1)).has_value(), "short prefix waits");
    auto r = bad.feed(std::span<const std::byte>(&p[3], 1));
    require(!r.has_value() && r.error().code == FrameErrc::FrameTooShort, "length checked at byte 4");
}

void twoFramesOneRead() {
    auto a = encodeOk(Frame{FrameType::Response, json{{"id", 1}}, bytesOf({1})}, FrameBounds::afterWelcome());
    auto b = encodeOk(Frame{FrameType::Event, json{{"sub", 1}}, bytesOf({2, 2})}, FrameBounds::afterWelcome());
    std::vector<std::byte> read = a;
    read.insert(read.end(), b.begin(), b.end());
    // A third frame's first 5 bytes ride the same read.
    auto c = encodeOk(Frame{FrameType::Response, json{{"id", 2}}, {}}, FrameBounds::afterWelcome());
    read.insert(read.end(), c.begin(), c.begin() + 5);
    FrameDecoder decoder(FrameBounds::afterWelcome());
    auto frames = decodeOk(decoder, read);
    require(frames.size() == 2, "two frames from one read");
    require(frames[0].header["id"] == 1 && frames[1].header["sub"] == 1 && frames[1].payload.size() == 2, "frame order");
    require(decoder.buffered() == 5, "the partial third frame stays buffered");
    std::vector<std::byte> rest(c.begin() + 5, c.end());
    auto third = decodeOk(decoder, rest);
    require(third.size() == 1 && third[0].header["id"] == 2, "third frame completes");
}

void eofInsideFrame() {
    auto bytes = encodeOk(Frame{FrameType::Request, json{{"id", 3}}, filler(32)}, FrameBounds::afterWelcome());
    for (std::size_t cut : {std::size_t{1}, std::size_t{4}, std::size_t{11}, std::size_t{12}, bytes.size() - 1}) {
        FrameDecoder decoder(FrameBounds::afterWelcome());
        std::vector<std::byte> part(bytes.begin(), bytes.begin() + static_cast<std::ptrdiff_t>(cut));
        require(decodeOk(decoder, part).empty(), "partial frame yields nothing");
        auto end = decoder.finish();
        require(!end.has_value() && end.error().code == FrameErrc::Truncated, "EOF inside a frame at " + std::to_string(cut));
        require(!decoder.feed(bytesOf({})).has_value(), "truncation is final");
    }
    FrameDecoder empty;
    require(empty.finish().has_value(), "EOF between frames is clean");
}

void reserveCapAndZeroCopyEncode() {
    constexpr std::size_t kKiB = 1024;
    // D-PERF-1: a 12-byte prefix claiming a 64 MiB frame must not eagerly reserve 64 MiB.
    {
        FrameDecoder decoder(FrameBounds::afterWelcome());
        auto r = decoder.feed(prefix(64U * 1024U * 1024U, 64));
        require(r.has_value() && r.value().empty(), "64 MiB prefix waits for body");
        require(decoder.buffered() == 12, "12 bytes buffered");
        require(decoder.bufferedPayloadBytes() == 0, "0 payload bytes buffered");
        require(decoder.bufferCapacity() <= 512 * kKiB,
                "eager reserve capped near 256 KiB, got " + std::to_string(decoder.bufferCapacity()));
    }
    // D-PERF-1: bufferedPayloadBytes tracks only payload bytes and capacity shrinks after a large frame completes.
    {
        const auto largePayload = filler(512 * kKiB);
        const json hdr = {{"id", 1}, {"method", "rows.write"}};
        const auto encodedSpan = encodeFrame(FrameType::Request, hdr, largePayload, FrameBounds::afterWelcome());
        require(encodedSpan.has_value(), "span encodeFrame ok");
        const auto encodedStruct = encodeFrame(Frame{FrameType::Request, hdr, largePayload}, FrameBounds::afterWelcome());
        require(encodedStruct.has_value() && encodedSpan.value() == encodedStruct.value(),
                "D-PERF-5: span encodeFrame produces identical bytes");

        const auto& bytes = encodedSpan.value();
        FrameDecoder decoder(FrameBounds::afterWelcome());
        const std::size_t headerLen = hdr.dump().size();
        const std::size_t cut = kLengthPrefixBytes + kFrameFixedBytes + headerLen + (300 * kKiB);
        auto partial = decoder.feed(std::span(bytes).first(cut));
        require(partial.has_value() && partial.value().empty(), "partial large frame waits");
        require(decoder.buffered() == cut, "buffered tracks full partial frame");
        require(decoder.bufferedPayloadBytes() == 300 * kKiB, "bufferedPayloadBytes excludes prefix and header");

        auto done = decoder.feed(std::span(bytes).subspan(cut));
        require(done.has_value() && done.value().size() == 1, "large frame completes");
        require(done.value()[0].payload.size() == largePayload.size(), "payload preserved");
        require(decoder.buffered() == 0 && decoder.bufferedPayloadBytes() == 0, "decoder empty after frame");
        require(decoder.bufferCapacity() <= 256 * kKiB,
                "decoder released >256 KiB capacity after frame completion: " + std::to_string(decoder.bufferCapacity()));
    }
}

void messages() {
    Hello hello;
    hello.client = {"nodetool-timeline", "0.9.0", 4211, "0.9.0"};
    hello.database = "/Users/me/.local/share/nodetool/nodetool.sqlite3";
    hello.instance = "5b1e0c9a7d2f4e6a8c3b1d0f9e8a7b6c";
    hello.userId = "1";
    hello.app = {AppIdentity::Kind::Trusted, "nodetool-timeline", {}, {}, {}};
    hello.want = {std::string(capability::kStoreGeneric), std::string(capability::kChanges)};
    auto parsedHello = parseHello(toJson(hello));
    require(parsedHello.has_value() && toJson(parsedHello.value()) == toJson(hello), "hello round trip");
    require(parsedHello.value().protocol.min == 2U && parsedHello.value().protocol.max == 2U, "v2 default protocol range");
    auto badHello = toJson(hello);
    badHello["instance"] = "XYZ";
    require(!parseHello(badHello).has_value() && parseHello(badHello).error().code == Errc::Invalid, "bad instance refused");
    require(!parseHello(json::array()).has_value(), "array hello refused");

    // The welcome of 4.11, updated for protocol v2.
    const auto welcomeJson = json::parse(R"({"protocol":2,
        "daemon":{"version":"0.9.0","pid":4188,"instanceId":"c0ffee00c0ffee00c0ffee00c0ffee00"},
        "database":"/Users/me/.local/share/nodetool/nodetool.sqlite3","dataDir":"/Users/me/.local/share/nodetool",
        "session":3,"schemaVersion":"20261210_000001",
        "capabilities":["store.generic.v1","rows.read.v1","sql.v1","changes.v1"],
        "grants":{"trusted":true},
        "limits":{"maxPayloadBytes":67108864,"maxRequests":64,"maxInboundBytes":100663296,
                  "maxOutboundBytes":100663296,"eventQueue":1024},
        "idleTimeoutMs":30000})");
    auto welcome = parseWelcome(welcomeJson);
    require(welcome.has_value() && toJson(welcome.value()) == welcomeJson, "welcome of 4.11 round trip");
    // Q11: schemaVersion is null before the first migration is recorded.
    auto nullSchema = welcomeJson;
    nullSchema["schemaVersion"] = nullptr;
    auto beforeMigration = parseWelcome(nullSchema);
    require(beforeMigration.has_value() && toJson(beforeMigration.value()) == nullSchema, "a welcome with a null schemaVersion round trip");
    auto numberSchema = welcomeJson;
    numberSchema["schemaVersion"] = 7;
    require(!parseWelcome(numberSchema).has_value(), "a schemaVersion that is a number is refused");
    require(validate(welcome.value().limits).has_value(), "default limits are valid");
    Limits small;
    small.maxInboundBytes = small.maxPayloadBytes - 1;
    require(!validate(small).has_value(), "maxInboundBytes below maxPayloadBytes refused");
    require(negotiate({1, 3}, {2, 5}) == 3U && !negotiate({1, 1}, {2, 2}).has_value(), "protocol negotiation");

    auto request = parseRequest(json::parse(R"({"id":1,"method":"documents.save","priority":0,"params":{"kind":"timeline"}})"));
    require(request.has_value() && request.value().priority == Priority::Interactive, "request parse");
    require(parseRequest(json{{"id", 1}, {"method", "x"}}).value().priority == Priority::Default, "default priority");
    require(!parseRequest(json{{"id", 1}, {"method", "x"}, {"priority", 3}}).has_value(), "priority 3 refused");
    require(!parseRequest(json{{"id", -1}, {"method", "x"}}).has_value(), "negative id refused");
    require(!parseRequest(json{{"id", 0}, {"method", "x"}}).has_value(), "id 0 refused");

    const auto conflictJson = json::parse(R"({"id":1,"ok":false,"error":{"code":"conflict",
        "message":"The document changed since it was loaded.","retryable":false,
        "data":{"currentUpdatedAt":"2026-12-05T10:00:04.512Z"}}})");
    auto conflict = parseResponse(conflictJson);
    require(conflict.has_value() && !conflict.value().ok() && toJson(conflict.value()) == conflictJson, "conflict response");
    auto coreError = toCoreError(conflict.value().error.value_or(WireError{}));
    require(coreError.code == Errc::Conflict && coreError.subject == "2026-12-05T10:00:04.512Z", "conflict to Error");
    auto invalid = toCoreError(WireError::make(ErrorCode::Validation, "bad", json{{"unknownFields", {"a.b"}}}));
    require(invalid.code == Errc::Invalid && invalid.unknownFields == std::vector<std::string>{"a.b"}, "unknown fields");
    auto unknown = parseWireError(json{{"code", "from_the_future"}});
    require(unknown.has_value() && unknown.value().code == ErrorCode::Internal, "unknown code maps to internal");

    for (int i = 0; i <= static_cast<int>(ErrorCode::Internal); ++i) {
        const auto code = static_cast<ErrorCode>(i);
        require(parseErrorCode(toString(code)) == code, "error code spelling round trip");
    }
    require(toErrc(ErrorCode::Protocol) == Errc::Internal && toErrc(ErrorCode::InUse) == Errc::Conflict, "Errc column");
    require(toErrc(ErrorCode::FileChanged) == Errc::Conflict && toString(ErrorCode::FileChanged) == "file_changed"
            && !defaultRetryable(ErrorCode::FileChanged), "file_changed error code");
    require(toErrc(ErrorCode::SqlError) == Errc::Invalid && toString(ErrorCode::SqlError) == "sql_error"
            && !defaultRetryable(ErrorCode::SqlError), "sql_error error code");
    require(capability::kStoreGeneric == "store.generic.v1" && capability::kSql == "sql.v1", "new capability constants");
    require(defaultRetryable(ErrorCode::ShuttingDown) && defaultRetryable(ErrorCode::Busy)
            && defaultRetryable(ErrorCode::ManifestMismatch) && !defaultRetryable(ErrorCode::Conflict), "retryable column");

    // Shared write-event envelope (T1): validates event arrays and ignores session-stamped fields.
    const auto writeEventsJson = json::parse(R"([
        {"kind":"timeline","id":"doc-1","projectId":"proj-1","change":"updated",
         "revision":{"updatedAt":"2026-12-10T00:00:00.000Z","schemaVersion":2},
         "ops":[{"tool":"add_clip"}]},
        {"kind":"asset","id":"asset-1","projectId":null,"change":"created"}
    ])");
    auto parsedWriteEvents = parseWriteEvents(writeEventsJson);
    require(parsedWriteEvents.has_value() && parsedWriteEvents.value().size() == 2, "valid write events parse");
    require(parsedWriteEvents.value()[0].kind == "timeline" && parsedWriteEvents.value()[0].id == "doc-1"
            && parsedWriteEvents.value()[0].projectId == "proj-1" && parsedWriteEvents.value()[0].change == Change::Updated
            && parsedWriteEvents.value()[0].revision.has_value() && parsedWriteEvents.value()[0].revision->schemaVersion == 2
            && parsedWriteEvents.value()[0].ops.has_value() && parsedWriteEvents.value()[0].ops->is_array()
            && parsedWriteEvents.value()[0].ownerId.empty() && parsedWriteEvents.value()[0].writerInstance.empty(),
            "first write event fields");
    require(parsedWriteEvents.value()[1].kind == "asset" && !parsedWriteEvents.value()[1].projectId.has_value()
            && parsedWriteEvents.value()[1].change == Change::Created && !parsedWriteEvents.value()[1].ops.has_value(),
            "second write event fields");
    require(!parseWriteEvents(json::object()).has_value(), "non-array write events refused");
    require(!parseWriteEvent(json{{"kind", ""}, {"id", "a"}, {"change", "updated"}}).has_value(), "empty kind refused");
    require(!parseWriteEvent(json{{"kind", "script"}, {"id", "a"}, {"change", "bogus"}}).has_value(), "unknown change refused");
    require(!parseWriteEvent(json{{"kind", "script"}, {"id", "a"}, {"change", "updated"}, {"ops", "not-array"}}).has_value(), "non-array ops refused");
    require(!parseWriteEvent(json{{"kind", "script"}, {"change", "updated"}}).has_value(), "missing id refused");

    auto goodbye = parseGoodbye(json{{"code", "protocol"}});
    require(goodbye.has_value() && goodbye.value().error.value_or(WireError{}).code == ErrorCode::Protocol
            && goodbye.value().error.has_value(), "goodbye protocol");
    auto bye = parseGoodbye(json{{"reason", "client_exit"}});
    require(bye.has_value() && bye.value().reason == "client_exit" && !bye.value().error && !bye.value().successorVersion,
            "goodbye reason");
    auto upgradeBye = parseGoodbye(toJson(Goodbye{std::string("upgrade"), std::nullopt, std::string("0.3.0")}));
    require(upgradeBye.has_value() && upgradeBye.value().reason == std::optional<std::string>("upgrade") &&
                upgradeBye.value().successorVersion == std::optional<std::string>("0.3.0") && !upgradeBye.value().error,
            "goodbye upgrade successorVersion round-trip");

    const auto eventJson = json::parse(R"({"sub":1,"seq":42,"prev":41,
        "event":{"kind":"timeline","id":"9f3c2a1b4d5e6f708192a3b4c5d6e7f8","projectId":"personal:1",
        "change":"updated","revision":{"updatedAt":"2026-12-05T10:00:09.870Z","schemaVersion":7},
        "writerInstance":"77aa77aa77aa77aa77aa77aa77aa77aa","ownerId":"1"}})");
    auto event = parseEventFrame(eventJson);
    require(event.has_value() && event.value().event && toJson(event.value()) == eventJson, "event of 4.11 round trip");
    // G2: the ops of a timeline save travel in its event. An event with no ops has no `ops` key.
    auto withOps = eventJson;
    withOps["event"]["ops"] = json::array({{{"tool", "add_clip"}, {"input", {{"trackId", "t1"}, {"startMs", 0}}}}});
    auto opsEvent = parseEventFrame(withOps);
    require(opsEvent.has_value(), "an event with ops parses");
    const std::optional<ChangeEvent>& parsedOps = opsEvent.value().event;
    require(parsedOps.has_value() && parsedOps->ops == withOps["event"]["ops"] && toJson(opsEvent.value()) == withOps,
            "event with ops round trip");
    const std::optional<ChangeEvent>& parsedPlain = event.value().event;
    require(parsedPlain.has_value() && !parsedPlain->ops && !toJson(event.value()).at("event").contains("ops"), "an event without ops has none");
    auto badOps = eventJson;
    badOps["event"]["ops"] = "add_clip";
    require(!parseEventFrame(badOps).has_value(), "ops that are no list are refused");
    auto mark = parseEventFrame(json{{"sub", 1}, {"seq", 45}, {"prev", 40}, {"event", nullptr}});
    require(mark.has_value() && !mark.value().event, "mark frame");

    auto sub = parseSubscribeParams(json::parse(R"({"kinds":["timeline"],"id":"x","since":{"epoch":"e","seq":41}})"));
    require(sub.has_value() && sub.value().since.value_or(Cursor{}).seq == 41, "subscribe params");
    auto subResult = parseSubscribeResult(json::parse(R"({"sub":1,"epoch":"e","head":41,"resync":false})"));
    require(subResult.has_value() && subResult.value().head == 41, "subscribe result");
    require(parseRetire(toJson(Retire{"upgrade", "1.0.0"})).value().successorVersion == "1.0.0", "retire");
}

void paths() {
    // Reference keys from `printf '<input>' | shasum -a 256`, covering the
    // one-block, two-block (56..63 bytes of tail) and 64+ byte paths of SHA-256.
    require(endpointKey({1, 2}) == "b598b3a62a3f7ced", "key of 1\\n2");
    require(endpointKey({18446744073709551615ULL, 42}, "S-1-5-21-3623811015-3361044348-30300820-1013")
                == "a46c8e2bf8ad1727", "key with a SID, 68 input bytes");
    require(endpointKey({1, 2}, "S-1-5-21-3623811015-3361044348-30300820-1013-1111111111-2222222222-33")
                == "e24754f0babc566e", "key with a long SID, 74 input bytes");
    require(endpointKey({1, 2}, "S-1-5-21-3623811015-3361044348-30300820-1013-1111111111")
                == "bc54bc1752295807", "key with a SID, 59 input bytes");
    require(endpointKey({1, 2}) != endpointKey({2, 1}), "key depends on the order");

    const auto rt = std::filesystem::path("/run/user/501");
    auto sock = socketPath(rt, "3fa9c1d2e4b5a697");
    require(sock.has_value() && sock.value() == "/run/user/501/nodetool-daemon/3fa9c1d2e4b5a697.sock", "socket path");
    require(!socketPath(std::filesystem::path(std::string(120, 'a')), "3fa9c1d2e4b5a697").has_value(), "long socket path refused");
    require(pipeName("3fa9c1d2e4b5a697") == R"(\\.\pipe\nodetool-daemon-3fa9c1d2e4b5a697)", "pipe name");
    const auto db = std::filesystem::path("/data");
    require(writerLockPath(db) == "/data/writer.lock" && daemonRecordPath(db) == "/data/daemon.json"
            && daemonLogPath(db) == "/data/logs/daemon.log", "record paths");

    require(sameFileName("nodetool.sqlite3", "Nodetool.sqlite3", CaseRule::Fold), "fold compare");
    require(!sameFileName("nodetool.sqlite3", "Nodetool.sqlite3", CaseRule::Exact), "exact compare");
    // Q9: the fold is Unicode, not only ASCII.
    require(sameFileName("\xC3\x84rger.sqlite3", "\xC3\xA4rger.sqlite3", CaseRule::Fold), "fold of a non-ASCII name");
    require(sameFileName("\xD0\x91\xD0\xB0\xD0\xB7\xD0\xB0.db", "\xD0\xB1\xD0\x90\xD0\x97\xD0\x90.db", CaseRule::Fold),
            "fold of a Cyrillic name");
    require(!sameFileName("\xC3\x84rger.sqlite3", "\xC3\xA4rger.sqlite3", CaseRule::Exact), "exact non-ASCII compare");
    require(!sameFileName("\xC3\x84rger.sqlite3", "\xC3\x96rger.sqlite3", CaseRule::Fold), "two letters stay different");
    require(!sameFileName("a.sqlite3", "a.sqlite", CaseRule::Fold), "a prefix is not equal");
    require(!sameDatabase({1, 2}, "a", {1, 3}, "a", CaseRule::Exact), "other folder");

    // A fresh folder: created, identified, stable across two reads.
    const auto dir = std::filesystem::temp_directory_path() / ("tst_daemon_wire_" + std::to_string(processId())) / "db";
    std::filesystem::remove_all(dir.parent_path());
    auto first = readFolderIdentity(dir);
    require(first.has_value() && std::filesystem::is_directory(dir), "folder created and identified");
    auto second = readFolderIdentity(dir);
    require(second.has_value() && first.value() == second.value(), "folder identity is stable");
    require(caseRuleFor(dir).has_value(), "case rule");
#if defined(_WIN32)
    // Windows has a pipe name and no runtime folder. The key starts with the user's SID.
    const auto sid = currentUserSid();
    require(sid.has_value() && sid.value().rfind("S-1-", 0) == 0, "the user's SID");
    require(endpointKey(first.value(), sid.value()) != endpointKey(first.value()), "the SID is part of the key");
    require(!existingFolderIdentity(dir / "missing").has_value(), "a missing folder has no identity");
    const auto userRt = userRuntimeDir();
    require(userRt.has_value() && userRt.value().filename() == kEndpointFolderName, "user runtime folder");
#else
    auto rtDir = runtimeDir();
    require(rtDir.has_value() && !rtDir.value().empty(), "runtime folder");
    auto userRt = userRuntimeDir();
    require(userRt.has_value() && userRt.value() == endpointDir(rtDir.value()), "user runtime folder");
#endif
    auto fromKnown = resolveUserRuntimeDir(std::filesystem::path("/known/local"), std::filesystem::path("/env/local"));
    require(fromKnown.has_value() && fromKnown.value() == std::filesystem::path("/known/local") / kEndpointFolderName,
            "known folder wins over LOCALAPPDATA fallback");
    auto fromFallback = resolveUserRuntimeDir({}, std::filesystem::path("/env/local"));
    require(fromFallback.has_value() && fromFallback.value() == std::filesystem::path("/env/local") / kEndpointFolderName,
            "LOCALAPPDATA fallback when known folder is missing");
    auto missingRuntime = resolveUserRuntimeDir({}, {});
    require(!missingRuntime.has_value() && missingRuntime.error().code == Errc::Internal,
            "empty known folder and LOCALAPPDATA fails");
    require(existingFolderIdentity(dir) == first.value(), "the identity of an existing folder");
    std::filesystem::remove_all(dir.parent_path());

    DaemonRecord record{1, 4188, 1796464800000, "c0ffee00c0ffee00c0ffee00c0ffee00",
                        "/var/folders/ab/x1/T/nodetool-daemon/3fa9c1d2e4b5a697.sock", {2, 2}, "0.9.0",
                        "/Users/me/.local/share/nodetool", "/Users/me/.local/share/nodetool/nodetool.sqlite3"};
    auto parsed = parseDaemonRecord(toJson(record));
    require(parsed.has_value() && toJson(parsed.value()) == toJson(record), "daemon.json round trip");
    auto future = toJson(record);
    future["record"] = 2;
    require(!parseDaemonRecord(future).has_value(), "unknown record version refused");
}


// ---- the TypeScript oracle (sidecar.md 4.3) ---------------------------------

std::string toHex(const std::vector<std::byte>& bytes) {
    static constexpr char kHex[] = "0123456789abcdef";
    std::string out;
    out.reserve(bytes.size() * 2);
    for (const std::byte b : bytes) {
        out.push_back(kHex[std::to_integer<unsigned>(b) >> 4U]);
        out.push_back(kHex[std::to_integer<unsigned>(b) & 0x0FU]);
    }
    return out;
}

std::vector<std::byte> fromHex(const std::string& text) {
    require(text.size() % 2 == 0, "odd hex length");
    const auto nibble = [](char c) -> unsigned {
        if (c >= '0' && c <= '9') return static_cast<unsigned>(c - '0');
        if (c >= 'a' && c <= 'f') return static_cast<unsigned>(c - 'a' + 10);
        throw std::runtime_error(std::string("not a hex digit: ") + c);
    };
    std::vector<std::byte> out;
    out.reserve(text.size() / 2);
    for (std::size_t i = 0; i < text.size(); i += 2) out.push_back(static_cast<std::byte>((nibble(text[i]) << 4U) | nibble(text[i + 1])));
    return out;
}

std::vector<std::byte> bytesOfText(std::string_view text) {
    std::vector<std::byte> out;
    for (const char c : text) out.push_back(static_cast<std::byte>(c));
    return out;
}

std::vector<std::byte> concat(std::vector<std::byte> a, const std::vector<std::byte>& b) {
    a.insert(a.end(), b.begin(), b.end());
    return a;
}

// The folder of the fixture files, beside this source file.
std::filesystem::path wireFixtureDir() {
    std::filesystem::path source(__FILE__);
    if (source.is_relative()) source = std::filesystem::current_path() / source;
    return source.parent_path() / "fixtures" / "wire";
}

json readJsonFile(const std::filesystem::path& path) {
    std::ifstream in(path, std::ios::binary);
    require(in.good(), "cannot read " + path.string());
    std::stringstream text;
    text << in.rdbuf();
    json value = json::parse(text.str(), nullptr, false);
    require(!value.is_discarded(), path.string() + " is not JSON");
    return value;
}

FrameBounds boundsNamed(const std::string& name) {
    if (name == "before_welcome") return FrameBounds::beforeWelcome();
    if (name == "after_welcome") return FrameBounds::afterWelcome();
    throw std::runtime_error("unknown bounds " + name);
}

json frameCase(const std::string& name, const std::string& bounds, const Frame& frame) {
    return {{"name", name}, {"bounds", bounds}, {"type", static_cast<int>(frame.type)}, {"header", frame.header},
            {"payload", toHex(frame.payload)}, {"bytes", toHex(encodeOk(frame, boundsNamed(bounds)))}};
}

// The error the C++ decoder gives for `bytes`, fed as one read, then EOF when `eof`.
json errorCase(const std::string& name, const std::string& bounds, const std::vector<std::byte>& bytes, bool eof) {
    FrameDecoder decoder(boundsNamed(bounds));
    auto fed = decoder.feed(bytes);
    std::string code;
    if (!fed) {
        code = std::string(toString(fed.error().code));
    } else {
        require(eof, name + ": the decoder accepted the bytes");
        auto end = decoder.finish();
        require(!end.has_value(), name + ": the decoder accepted EOF");
        code = std::string(toString(end.error().code));
    }
    return {{"name", name}, {"bounds", bounds}, {"bytes", toHex(bytes)}, {"eof", eof}, {"error", code}};
}

// Every frame a tier 1 client reads, as the daemon encodes it, and the
// transport violations of 4.2 with the error the C++ decoder gives.
json cppFixture() {
    json frames = json::array();
    const auto welcome = json::parse(R"({"protocol":2,
        "daemon":{"version":"0.9.0","pid":4188,"instanceId":"c0ffee00c0ffee00c0ffee00c0ffee00"},
        "database":"/Users/me/.local/share/nodetool/nodetool.sqlite3","dataDir":"/Users/me/.local/share/nodetool",
        "session":3,"schemaVersion":"20261210_000001",
        "capabilities":["store.generic.v1","rows.read.v1","sql.v1","changes.v1"],
        "grants":{"trusted":true},
        "limits":{"maxPayloadBytes":67108864,"maxRequests":64,"maxInboundBytes":100663296,
                  "maxOutboundBytes":100663296,"eventQueue":1024},
        "idleTimeoutMs":30000})");
    frames.push_back(frameCase("welcome", "before_welcome", {FrameType::Welcome, welcome, {}}));
    frames.push_back(frameCase("goodbye-incompatible", "before_welcome",
        {FrameType::Goodbye, toJson(Goodbye{std::nullopt, WireError::make(ErrorCode::Incompatible, "wire protocol 1..1 is not supported",
                                                                    json{{"protocol", {{"min", 2}, {"max", 2}}}})}), {}}));
    frames.push_back(frameCase("goodbye-wrong-database", "before_welcome",
        {FrameType::Goodbye, toJson(Goodbye{std::nullopt, WireError::make(ErrorCode::WrongDatabase, "this daemon serves another database",
                                                                    json{{"database", "/Users/me/data/other.sqlite3"}})}), {}}));
    frames.push_back(frameCase("goodbye-missing-capability", "before_welcome",
        {FrameType::Goodbye, toJson(Goodbye{std::nullopt, WireError::make(ErrorCode::Unsupported, "this daemon lacks rows.generic.v1",
                                                                    json{{"capability", "rows.generic.v1"}})}), {}}));
    frames.push_back(frameCase("goodbye-upgrade", "after_welcome", {FrameType::Goodbye, toJson(Goodbye{std::string("upgrade"), std::nullopt}), {}}));
    Response page;
    page.id = 1;
    page.result = json{{"nextCursor", nullptr}, {"hasMore", false}, {"cursor", {{"epoch", "c0ffee00c0ffee00c0ffee00c0ffee00"}, {"seq", 3}}}};
    frames.push_back(frameCase("response-page", "after_welcome", {FrameType::Response, toJson(page), bytesOfText("[]")}));
    const auto conflict = json::parse(R"({"id":2,"ok":false,"error":{"code":"conflict",
        "message":"The document changed since it was loaded.","retryable":false,
        "data":{"currentUpdatedAt":"2026-12-05T10:00:04.512Z"}}})");
    frames.push_back(frameCase("response-conflict", "after_welcome", {FrameType::Response, conflict, {}}));
    Response busy;
    busy.id = 3;
    busy.error = WireError::make(ErrorCode::Busy, "the database stayed busy");
    frames.push_back(frameCase("response-busy", "after_welcome", {FrameType::Response, toJson(busy), {}}));
    std::vector<std::byte> everyByte;
    for (int i = 0; i < 256; ++i) everyByte.push_back(static_cast<std::byte>(i));
    Response binary;
    binary.id = 4;
    binary.result = json{{"replayed", true}};
    frames.push_back(frameCase("response-binary-payload", "after_welcome", {FrameType::Response, toJson(binary), everyByte}));
    Response text;
    text.id = 5;
    text.result = json{{"name", "\xC3\x84rger \xE6\x97\xA5\xE6\x9C\xAC \"q\" \\ \n\t\x01 \xF0\x9F\x98\x80"}};
    frames.push_back(frameCase("response-unicode", "after_welcome", {FrameType::Response, toJson(text), {}}));
    Response largeId;
    largeId.id = 9007199254740991ULL;
    frames.push_back(frameCase("response-large-id", "after_welcome", {FrameType::Response, toJson(largeId), {}}));
    const auto event = json::parse(R"({"sub":1,"seq":42,"prev":41,
        "event":{"kind":"timeline","id":"9f3c2a1b4d5e6f708192a3b4c5d6e7f8","projectId":"personal:1",
        "change":"updated","revision":{"updatedAt":"2026-12-05T10:00:09.870Z","schemaVersion":7},
        "writerInstance":"77aa77aa77aa77aa77aa77aa77aa77aa","ownerId":"1"}})");
    frames.push_back(frameCase("event", "after_welcome", {FrameType::Event, event, {}}));
    frames.push_back(frameCase("event-mark", "after_welcome", {FrameType::Event, toJson(EventFrame{1, 45, 40, std::nullopt}), {}}));
    frames.push_back(frameCase("cancel", "before_welcome", {FrameType::Cancel, toJson(Cancel{7}), {}}));
    frames.push_back(frameCase("retire", "before_welcome", {FrameType::Retire, toJson(Retire{"upgrade", "1.0.0"}), {}}));

    const auto withBody = [](std::vector<std::byte> p, std::string_view body) { return concat(std::move(p), bytesOfText(body)); };
    const auto valid = encodeOk(Frame{FrameType::Response, json{{"id", 1}}, {}}, FrameBounds::afterWelcome());
    json errors = json::array();
    errors.push_back(errorCase("frame-len-7", "before_welcome", prefix(7, 0), false));
    errors.push_back(errorCase("frame-len-0", "before_welcome", prefix(0, 0), false));
    {
        auto over = prefix(kMaxFrameLenBeforeWelcome + 1, 2);
        over.resize(4);
        errors.push_back(errorCase("frame-above-bound-before-welcome", "before_welcome", over, false));
    }
    errors.push_back(errorCase("frame-above-bound-after-welcome", "after_welcome", prefix(FrameBounds::afterWelcome().maxFrameLen + 1, 2), false));
    errors.push_back(errorCase("header-above-frame", "before_welcome", prefix(10, 3), false));
    errors.push_back(errorCase("header-u32-max", "before_welcome", prefix(16, 0xFFFFFFFFU), false));
    errors.push_back(errorCase("header-above-1mib", "after_welcome", prefix(kFrameFixedBytes + kMaxHeaderBytes + 1, kMaxHeaderBytes + 1), false));
    errors.push_back(errorCase("length-before-type", "before_welcome", prefix(10, 3, 0), false));
    errors.push_back(errorCase("type-0", "before_welcome", withBody(prefix(10, 2, 0), "{}"), false));
    errors.push_back(errorCase("type-9", "before_welcome", withBody(prefix(10, 2, 9), "{}"), false));
    errors.push_back(errorCase("flags-1", "before_welcome", withBody(prefix(10, 2, 3, 1), "{}"), false));
    errors.push_back(errorCase("reserved-1", "before_welcome", withBody(prefix(10, 2, 3, 0, 1), "{}"), false));
    errors.push_back(errorCase("array-header", "before_welcome", withBody(prefix(10, 2), "[]"), false));
    errors.push_back(errorCase("empty-header", "before_welcome", prefix(8, 0), false));
    errors.push_back(errorCase("two-json-values", "before_welcome", withBody(prefix(12, 4), "{}{}"), false));
    errors.push_back(errorCase("invalid-utf8", "before_welcome", withBody(prefix(16, 8), "{\"a\":\"\xff\"}"), false));
    errors.push_back(errorCase("truncated", "after_welcome", std::vector<std::byte>(valid.begin(), valid.begin() + 11), true));
    errors.push_back(errorCase("valid-then-bad", "after_welcome", concat(valid, withBody(prefix(10, 2, 9), "{}")), false));
    return {{"about", "Frames of the C++ codec (native/daemon/wire), decoded by the tests of packages/daemon-client. "
                      "Regenerate with: tst_daemon_wire write-fixtures"},
            {"frames", std::move(frames)},
            {"errors", std::move(errors)}};
}

// Frames of the TypeScript codec: one frame each, with the header and payload
// the file names, and a header the C++ parser of its message reads in full.
void decodeTypeScriptFrames(const json& file) {
    require(file.contains("frames") && file.at("frames").is_array() && file.at("frames").size() >= 8,
            "ts-frames.json holds at least 8 frames of the TypeScript codec");
    for (const auto& c : file.at("frames")) {
        const std::string name = c.at("name").get<std::string>();
        FrameDecoder decoder(boundsNamed(c.at("bounds").get<std::string>()));
        auto frames = decodeOk(decoder, fromHex(c.at("bytes").get<std::string>()));
        require(frames.size() == 1 && decoder.finish().has_value(), name + ": one whole frame");
        const Frame& frame = frames[0];
        require(static_cast<int>(frame.type) == c.at("type").get<int>(), name + ": frame type");
        require(frame.header == c.at("header"), name + ": header " + frame.header.dump());
        require(frame.payload == fromHex(c.at("payload").get<std::string>()), name + ": payload");
        const std::string message = c.at("message").get<std::string>();
        json again;
        if (message == "hello") {
            auto parsed = parseHello(frame.header);
            require(parsed.has_value(), name + ": parseHello: " + (parsed ? std::string() : parsed.error().message));
            again = toJson(parsed.value());
        } else if (message == "request") {
            auto parsed = parseRequest(frame.header);
            require(parsed.has_value(), name + ": parseRequest: " + (parsed ? std::string() : parsed.error().message));
            again = toJson(parsed.value());
        } else if (message == "cancel") {
            auto parsed = parseCancel(frame.header);
            require(parsed.has_value(), name + ": parseCancel");
            again = toJson(parsed.value());
        } else if (message == "goodbye") {
            auto parsed = parseGoodbye(frame.header);
            require(parsed.has_value(), name + ": parseGoodbye");
            again = toJson(parsed.value());
        } else if (message == "retire") {
            auto parsed = parseRetire(frame.header);
            require(parsed.has_value(), name + ": parseRetire");
            again = toJson(parsed.value());
        } else {
            throw std::runtime_error(name + ": unknown message " + message);
        }
        require(again == frame.header, name + ": the C++ message has other fields: " + again.dump());
    }
}

void fixtures(bool write) {
    const auto dir = wireFixtureDir();
    const json cpp = cppFixture();
    if (write) {
        std::filesystem::create_directories(dir);
        std::ofstream out(dir / "cpp-frames.json", std::ios::binary | std::ios::trunc);
        out << cpp.dump(2) << '\n';
        require(out.good(), "cannot write " + (dir / "cpp-frames.json").string());
        std::cout << "wrote " << (dir / "cpp-frames.json").string() << '\n';
        return;
    }
    require(readJsonFile(dir / "cpp-frames.json") == cpp,
            "cpp-frames.json is not the output of this codec. Regenerate it with: tst_daemon_wire write-fixtures");
    decodeTypeScriptFrames(readJsonFile(dir / "ts-frames.json"));

    // Validate shared cross-language retirement/drain/cold-start-env fixture file structure and wire headers.
    const json parity = readJsonFile(dir / "retirement-drain-cases.json");
    require(parity.at("maxRetireAttempts").get<int>() == 2, "shared fixture maxRetireAttempts == 2");
    require(parity.at("versionOrdering").is_array() && parity.at("versionOrdering").size() >= 25,
            "shared fixture carries strict SemVer 2.0.0 versionOrdering cases");
    bool sawNumericPrerelease = false;
    bool sawIncompleteCore = false;
    for (const auto& vc : parity.at("versionOrdering")) {
        const std::string vname = vc.at("name").get<std::string>();
        if (vname == "prerelease-numeric-10-newer-than-2") {
            require(vc.at("expectedNewer").get<bool>(), "1.2.3-rc.10 > 1.2.3-rc.2 must be true (ASTRA2-17)");
            sawNumericPrerelease = true;
        }
        if (vname == "incomplete-two-part-candidate-rejected") {
            require(!vc.at("expectedNewer").get<bool>(), "incomplete core 1.2 must be rejected (ASTRA2-17)");
            sawIncompleteCore = true;
        }
    }
    require(sawNumericPrerelease && sawIncompleteCore,
            "shared fixture covers numeric prerelease ordering and incomplete core rejection");
    require(parity.at("retireHandoff").is_array() && parity.at("retireHandoff").size() >= 10,
            "shared fixture carries retireHandoff cases");
    bool sawUnknownVersionZeroRetire = false;
    for (const auto& tc : parity.at("retireHandoff")) {
        const std::string name = tc.at("name").get<std::string>();
        const std::string ver = tc.at("clientDaemonVersion").get<std::string>();
        const auto parsedRetire = parseRetire(toJson(Retire{"upgrade", ver}));
        require(parsedRetire.has_value() && parsedRetire.value().successorVersion == ver,
                "fixture retire frame round-trips for " + name);
        if (name == "incompatible-unknown-version-never-retires") {
            require(tc.at("expected").at("retireCount").get<int>() == 0,
                    "unknown-version incompatible fixture must expect 0 retire requests (F17 / SOL-13)");
            sawUnknownVersionZeroRetire = true;
        }
    }
    require(sawUnknownVersionZeroRetire, "shared fixture includes incompatible-unknown-version-never-retires");
    const auto& coldEnv = parity.at("coldStartEnv");
    const auto& wmi = coldEnv.at("windowsWmiAllowlist");
    require(wmi.is_array() && wmi.size() == 12, "shared fixture defines exact 12-var Windows WMI allowlist");
    require(coldEnv.at("devModeEnvVar").get<std::string>() == "NODETOOL_DAEMON_ALLOW_DEV_ENV",
            "shared fixture names NODETOOL_DAEMON_ALLOW_DEV_ENV");
    require(coldEnv.at("devModeExpectedPreserved").is_array() && coldEnv.at("devModeExpectedStripped").is_array(),
            "shared fixture carries both production and dev-loader env matrices");
    require(coldEnv.at("windowsWmiWhitespaceSampleEnv").is_object() &&
                coldEnv.at("windowsWmiWhitespaceExpected").is_array(),
            "shared fixture carries Windows WMI whitespace rejection matrix (ASTRA2-18)");
}

} // namespace

int main(int argc, char** argv) {
    try {
        const std::string test = argc == 2 ? argv[1] : "all";
        if (test == "write-fixtures") {
            fixtures(true);
            return EXIT_SUCCESS;
        }
        const std::vector<std::pair<std::string, std::function<void()>>> tests = {
            {"round-trip", roundTrip}, {"bounds", frameBounds}, {"header-above-frame", headerAboveFrame},
            {"one-byte", oneByteAtATime}, {"two-frames", twoFramesOneRead}, {"eof", eofInsideFrame},
            {"reserve-cap-and-span-encode", reserveCapAndZeroCopyEncode},
            {"messages", messages}, {"paths", paths}, {"fixtures", [] { fixtures(false); }}};
        bool ran = false;
        for (const auto& [name, run] : tests) {
            if (test == "all" || test == name) { run(); ran = true; std::cout << "PASS " << name << '\n'; }
        }
        if (!ran) throw std::runtime_error("unknown test " + test);
        return EXIT_SUCCESS;
    } catch (const std::exception& e) {
        std::cerr << "FAIL: " << e.what() << '\n';
        return EXIT_FAILURE;
    }
}
