#include "browser/BinaryFrame.h"
#include "core/Error.h"
#include <array>
#include <bit>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <limits>
#include <map>
#include <optional>
#include <span>
#include <string>
#include <string_view>
#include <unordered_map>
#include <utility>
#include <variant>
#include <vector>

namespace nodetool::game::browser {
namespace {

using namespace nodetool::game;

// Maximum collection bounds matching packages/protocol/src/native-game.ts.
constexpr std::uint32_t kMaxEntities = 20000u;
constexpr std::uint32_t kMaxParticles = 8192u;
constexpr std::uint32_t kMaxHud = 256u;
constexpr std::uint32_t kMaxEvents = 4096u;
constexpr std::uint32_t kMaxPresentationEvents = 8192u;
constexpr std::uint32_t kMaxMusic = 128u;
constexpr std::uint32_t kMaxHostRequests = 4u;
constexpr std::uint32_t kMaxQueryResults = 8192u;
constexpr std::uint32_t kMaxLogs = 256u;
constexpr std::uint32_t kMaxBackgrounds = 128u;
constexpr std::uint32_t kMaxUiNodes = 1024u;
constexpr std::uint32_t kMaxSubItems = 16384u;
constexpr std::uint32_t kMaxStrings = 262144u;
constexpr std::uint32_t kMaxInputActions = 256u;
constexpr std::uint32_t kMaxInputLoaded = 64u;
constexpr std::uint32_t kMaxInputExtras = 256u;

// 3D Entity flags
constexpr std::uint32_t kEnt3DHasVelocity = 1u << 0u;
constexpr std::uint32_t kEnt3DHasGrounded = 1u << 1u;
constexpr std::uint32_t kEnt3DGroundedVal = 1u << 2u;
constexpr std::uint32_t kEnt3DHasRuntimeAge = 1u << 3u;
constexpr std::uint32_t kEnt3DHasSpawnTick = 1u << 4u;
constexpr std::uint32_t kEnt3DHasVisualOverride = 1u << 5u;
constexpr std::uint32_t kEnt3DHasVisual = 1u << 6u;
constexpr std::uint32_t kEnt3DHasBody = 1u << 7u;
constexpr std::uint32_t kEnt3DHasCollider = 1u << 8u;
constexpr std::uint32_t kEnt3DHasCharacter = 1u << 9u;
constexpr std::uint32_t kEnt3DHasGameplay = 1u << 10u;
constexpr std::uint32_t kEnt3DHasCamera3d = 1u << 11u;
constexpr std::uint32_t kEnt3DHasAnimator3d = 1u << 12u;
constexpr std::uint32_t kEnt3DHasLight3d = 1u << 13u;
constexpr std::uint32_t kEnt3DHasDecal3d = 1u << 14u;
constexpr std::uint32_t kEnt3DHasParticles = 1u << 15u;
constexpr std::uint32_t kEnt3DHasProps = 1u << 16u;
constexpr std::uint32_t kEnt3DHasAssetIds = 1u << 17u;
constexpr std::uint32_t kEnt3DHasBehaviors = 1u << 18u;
constexpr std::uint32_t kEnt3DHasPrefabOverrides = 1u << 19u;
constexpr std::uint32_t kEnt3DHasPlayerSpawn = 1u << 20u;
constexpr std::uint32_t kEnt3DHasReplication = 1u << 21u;
constexpr std::uint32_t kEnt3DHasCharacterMotor = 1u << 22u;

// 2D Entity flags
constexpr std::uint32_t kEnt2DHasVelocity = 1u << 0u;
constexpr std::uint32_t kEnt2DHasTouching = 1u << 1u;
constexpr std::uint32_t kEnt2DTouchUp = 1u << 2u;
constexpr std::uint32_t kEnt2DTouchDown = 1u << 3u;
constexpr std::uint32_t kEnt2DTouchLeft = 1u << 4u;
constexpr std::uint32_t kEnt2DTouchRight = 1u << 5u;
constexpr std::uint32_t kEnt2DHasGrounded = 1u << 6u;
constexpr std::uint32_t kEnt2DGroundedVal = 1u << 7u;
constexpr std::uint32_t kEnt2DHasRuntimeAge = 1u << 8u;
constexpr std::uint32_t kEnt2DHasSpawnTick = 1u << 9u;
constexpr std::uint32_t kEnt2DHasAnimation = 1u << 10u;
constexpr std::uint32_t kEnt2DHasAnimationTick = 1u << 11u;
constexpr std::uint32_t kEnt2DHasVisualOverride = 1u << 12u;
constexpr std::uint32_t kEnt2DHasBody2d = 1u << 13u;
constexpr std::uint32_t kEnt2DHasCollider2d = 1u << 14u;
constexpr std::uint32_t kEnt2DHasSprite = 1u << 15u;
constexpr std::uint32_t kEnt2DHasAnimator = 1u << 16u;
constexpr std::uint32_t kEnt2DHasTilemap = 1u << 17u;
constexpr std::uint32_t kEnt2DHasCamera2d = 1u << 18u;
constexpr std::uint32_t kEnt2DHasLight2d = 1u << 19u;
constexpr std::uint32_t kEnt2DHasGameplay = 1u << 20u;
constexpr std::uint32_t kEnt2DHasProps = 1u << 21u;
constexpr std::uint32_t kEnt2DHasAssetIds = 1u << 22u;
constexpr std::uint32_t kEnt2DHasBehaviors = 1u << 23u;
constexpr std::uint32_t kEnt2DHasPrefabOverrides = 1u << 24u;
constexpr std::uint32_t kEnt2DHasPlayerSpawn = 1u << 25u;
constexpr std::uint32_t kEnt2DHasReplication = 1u << 26u;

void requireFinite(double v, const char *label) {
  if (!std::isfinite(v)) {
    throw Error("validation_error", std::string("Non-finite binary numeric value: ") + label);
  }
}

void requireWithinBudget(std::size_t size, std::size_t limit, const char *label) {
  if (size > limit) {
    throw Error("resource_limit", std::string("Binary buffer exceeds budget: ") + label);
  }
}

// Thread affinity: stack-local value used within one encode call.
class ByteWriter {
public:
  explicit ByteWriter(std::vector<std::uint8_t> &out, std::size_t maxBytes = kBinaryMaxFrameBytes)
      : out_(out), maxBytes_(maxBytes) {}

  std::size_t size() const noexcept { return out_.size(); }

  void reserve(std::size_t bytes) { out_.reserve(bytes); }

  void ensureSpace(std::size_t add) const {
    if (add > maxBytes_ || out_.size() > maxBytes_ - add) {
      throw Error("resource_limit", "Binary frame exceeds maximum byte budget");
    }
  }

  void writeU8(std::uint8_t v) {
    ensureSpace(1);
    out_.push_back(v);
  }

  void writeU16(std::uint16_t v) {
    ensureSpace(2);
    out_.push_back(static_cast<std::uint8_t>(v & 0xFFu));
    out_.push_back(static_cast<std::uint8_t>((v >> 8u) & 0xFFu));
  }

  void writeU32(std::uint32_t v) {
    ensureSpace(4);
    out_.push_back(static_cast<std::uint8_t>(v & 0xFFu));
    out_.push_back(static_cast<std::uint8_t>((v >> 8u) & 0xFFu));
    out_.push_back(static_cast<std::uint8_t>((v >> 16u) & 0xFFu));
    out_.push_back(static_cast<std::uint8_t>((v >> 24u) & 0xFFu));
  }

  void writeU64(std::uint64_t v) {
    ensureSpace(8);
    for (unsigned i = 0; i < 8u; ++i) {
      out_.push_back(static_cast<std::uint8_t>((v >> (i * 8u)) & 0xFFu));
    }
  }

  void writeI64(std::int64_t v) { writeU64(std::bit_cast<std::uint64_t>(v)); }

  void writeF64(double v, const char *label = "f64") {
    requireFinite(v, label);
    writeU64(std::bit_cast<std::uint64_t>(v));
  }

  void writeBytes(std::span<const std::uint8_t> data) {
    if (data.empty()) {
      return;
    }
    ensureSpace(data.size());
    out_.insert(out_.end(), data.begin(), data.end());
  }

  void writeStringBytes(std::string_view text) {
    if (text.empty()) {
      return;
    }
    ensureSpace(text.size());
    const auto *ptr = reinterpret_cast<const std::uint8_t *>(text.data());
    out_.insert(out_.end(), ptr, ptr + text.size());
  }

  void patchU32(std::size_t offset, std::uint32_t v) {
    if (offset + 4 > out_.size()) {
      throw Error("protocol_error", "Binary patch offset out of bounds");
    }
    out_[offset + 0] = static_cast<std::uint8_t>(v & 0xFFu);
    out_[offset + 1] = static_cast<std::uint8_t>((v >> 8u) & 0xFFu);
    out_[offset + 2] = static_cast<std::uint8_t>((v >> 16u) & 0xFFu);
    out_[offset + 3] = static_cast<std::uint8_t>((v >> 24u) & 0xFFu);
  }

private:
  std::vector<std::uint8_t> &out_;
  std::size_t maxBytes_;
};

// Thread affinity: stack-local value used within one decode call.
class ByteReader {
public:
  explicit ByteReader(std::span<const std::uint8_t> data) : data_(data) {}

  std::size_t position() const noexcept { return pos_; }
  std::size_t size() const noexcept { return data_.size(); }
  std::size_t remaining() const noexcept { return data_.size() - pos_; }

  void requireRemaining(std::size_t n, const char *label) const {
    if (n > remaining()) {
      throw Error("protocol_error", std::string("Truncated binary payload: ") + label);
    }
  }

  std::uint8_t readU8(const char *label = "u8") {
    requireRemaining(1, label);
    return data_[pos_++];
  }

  std::uint16_t readU16(const char *label = "u16") {
    requireRemaining(2, label);
    const auto v = static_cast<std::uint16_t>(
        static_cast<std::uint16_t>(data_[pos_]) |
        (static_cast<std::uint16_t>(data_[pos_ + 1]) << 8u));
    pos_ += 2;
    return v;
  }

  std::uint32_t readU32(const char *label = "u32") {
    requireRemaining(4, label);
    const std::uint32_t v =
        static_cast<std::uint32_t>(data_[pos_]) |
        (static_cast<std::uint32_t>(data_[pos_ + 1]) << 8u) |
        (static_cast<std::uint32_t>(data_[pos_ + 2]) << 16u) |
        (static_cast<std::uint32_t>(data_[pos_ + 3]) << 24u);
    pos_ += 4;
    return v;
  }

  std::uint64_t readU64(const char *label = "u64") {
    requireRemaining(8, label);
    std::uint64_t v = 0;
    for (unsigned i = 0; i < 8u; ++i) {
      v |= static_cast<std::uint64_t>(data_[pos_ + i]) << (i * 8u);
    }
    pos_ += 8;
    return v;
  }

  std::int64_t readI64(const char *label = "i64") {
    return std::bit_cast<std::int64_t>(readU64(label));
  }

  double readF64(const char *label = "f64") {
    const double v = std::bit_cast<double>(readU64(label));
    requireFinite(v, label);
    return v;
  }

  std::string readRawString(std::uint32_t len, const char *label = "string") {
    requireRemaining(len, label);
    std::string out(reinterpret_cast<const char *>(data_.data() + pos_), len);
    pos_ += len;
    return out;
  }

  ByteReader subSlice(std::uint32_t offset, std::uint32_t length, const char *label) const {
    const auto end = static_cast<std::uint64_t>(offset) + static_cast<std::uint64_t>(length);
    if (end > data_.size()) {
      throw Error("protocol_error", std::string("Binary slice out of bounds: ") + label);
    }
    return ByteReader(data_.subspan(offset, length));
  }

private:
  std::span<const std::uint8_t> data_;
  std::size_t pos_ = 0;
};

// Thread affinity: stack-local value used within one encode call.
class StringTableBuilder {
public:
  std::uint32_t intern(const std::string &value) {
    if (const auto it = lookup_.find(value); it != lookup_.end()) {
      return it->second;
    }
    if (entries_.size() >= kMaxStrings) {
      throw Error("resource_limit", "Binary string table entry limit exceeded");
    }
    if (value.size() > kBinaryMaxFrameBytes || data_.size() > kBinaryMaxFrameBytes - value.size()) {
      throw Error("resource_limit", "Binary string table byte budget exceeded");
    }
    const auto idx = static_cast<std::uint32_t>(entries_.size());
    const auto offset = static_cast<std::uint32_t>(data_.size());
    const auto len = static_cast<std::uint32_t>(value.size());
    entries_.push_back({offset, len});
    const auto *ptr = reinterpret_cast<const std::uint8_t *>(value.data());
    data_.insert(data_.end(), ptr, ptr + len);
    lookup_.emplace(value, idx);
    return idx;
  }

  std::uint32_t internOpt(const std::optional<std::string> &value) {
    return value.has_value() ? intern(*value) : kBinaryNoString;
  }

  const std::vector<std::pair<std::uint32_t, std::uint32_t>> &entries() const noexcept {
    return entries_;
  }
  const std::vector<std::uint8_t> &data() const noexcept { return data_; }

private:
  std::unordered_map<std::string, std::uint32_t> lookup_;
  std::vector<std::pair<std::uint32_t, std::uint32_t>> entries_;
  std::vector<std::uint8_t> data_;
};

// Thread affinity: stack-local value used within one decode call.
class StringTableView {
public:
  StringTableView(std::span<const std::uint8_t> indexBytes,
                  std::span<const std::uint8_t> dataBytes,
                  std::uint32_t count)
      : data_(dataBytes) {
    if (count > kMaxStrings) {
      throw Error("protocol_error", "Binary string table count exceeds limit");
    }
    if (static_cast<std::uint64_t>(count) * kStrideStringIndex != indexBytes.size()) {
      throw Error("protocol_error", "Binary string index size mismatch");
    }
    entries_.reserve(count);
    ByteReader reader(indexBytes);
    for (std::uint32_t i = 0; i < count; ++i) {
      const std::uint32_t off = reader.readU32("str.offset");
      const std::uint32_t len = reader.readU32("str.length");
      const auto end = static_cast<std::uint64_t>(off) + static_cast<std::uint64_t>(len);
      if (end > data_.size()) {
        throw Error("protocol_error", "Binary string entry exceeds string data bounds");
      }
      entries_.push_back({off, len});
    }
  }

  std::string at(std::uint32_t idx, const char *label = "string") const {
    if (idx >= entries_.size()) {
      throw Error("protocol_error", std::string("Binary string index out of range: ") + label);
    }
    const auto [off, len] = entries_[idx];
    return std::string(reinterpret_cast<const char *>(data_.data() + off), len);
  }

  std::optional<std::string> opt(std::uint32_t idx, const char *label = "optString") const {
    if (idx == kBinaryNoString) {
      return std::nullopt;
    }
    return at(idx, label);
  }

private:
  std::span<const std::uint8_t> data_;
  std::vector<std::pair<std::uint32_t, std::uint32_t>> entries_;
};

// --- Small shared binary encode/decode helpers ---

template <std::size_t N>
std::uint32_t bitsetToMask(const std::bitset<N> &bits) noexcept {
  return static_cast<std::uint32_t>(bits.to_ulong());
}

template <std::size_t N>
void maskToBitset(std::uint32_t mask, std::bitset<N> &bits) noexcept {
  bits.reset();
  for (std::size_t i = 0; i < N; ++i) {
    if ((mask & (1u << i)) != 0u) {
      bits.set(i);
    }
  }
}

void writeVec3(ByteWriter &w, const std::array<double, 3> &v, const char *label) {
  w.writeF64(v[0], label);
  w.writeF64(v[1], label);
  w.writeF64(v[2], label);
}

std::array<double, 3> readVec3(ByteReader &r, const char *label) {
  return {r.readF64(label), r.readF64(label), r.readF64(label)};
}

void writeVec4(ByteWriter &w, const std::array<double, 4> &v, const char *label) {
  w.writeF64(v[0], label);
  w.writeF64(v[1], label);
  w.writeF64(v[2], label);
  w.writeF64(v[3], label);
}

std::array<double, 4> readVec4(ByteReader &r, const char *label) {
  return {r.readF64(label), r.readF64(label), r.readF64(label), r.readF64(label)};
}

void writeSpriteFrame(ByteWriter &w, const schema::NativeGame2dEntitySpriteFrame &f) {
  w.writeI64(f.x);
  w.writeI64(f.y);
  w.writeI64(f.width);
  w.writeI64(f.height);
}

schema::NativeGame2dEntitySpriteFrame readSpriteFrame(ByteReader &r) {
  schema::NativeGame2dEntitySpriteFrame f;
  f.x = r.readI64("frame.x");
  f.y = r.readI64("frame.y");
  f.width = r.readI64("frame.width");
  f.height = r.readI64("frame.height");
  f.omittedFields_.reset();
  return f;
}

void writeOpaqueMap(ByteWriter &w, StringTableBuilder &strings,
                    const std::map<std::string, schema::OpaqueJson> &m) {
  requireWithinBudget(m.size(), kMaxSubItems, "opaqueMap");
  w.writeU32(static_cast<std::uint32_t>(m.size()));
  for (const auto &[k, v] : m) {
    w.writeU32(strings.intern(k));
    w.writeU32(strings.intern(v.raw));
  }
}

std::map<std::string, schema::OpaqueJson> readOpaqueMap(ByteReader &r, const StringTableView &strings) {
  const std::uint32_t count = r.readU32("opaqueMap.count");
  requireWithinBudget(count, kMaxSubItems, "opaqueMap");
  std::map<std::string, schema::OpaqueJson> out;
  for (std::uint32_t i = 0; i < count; ++i) {
    std::string k = strings.at(r.readU32("opaqueMap.k"), "opaqueMap.k");
    std::string raw = strings.at(r.readU32("opaqueMap.v"), "opaqueMap.v");
    out.emplace(std::move(k), schema::OpaqueJson{std::move(raw)});
  }
  return out;
}

void writeStringVec(ByteWriter &w, StringTableBuilder &strings,
                    const std::vector<std::string> &vec) {
  requireWithinBudget(vec.size(), kMaxSubItems, "stringVec");
  w.writeU32(static_cast<std::uint32_t>(vec.size()));
  for (const auto &s : vec) {
    w.writeU32(strings.intern(s));
  }
}

std::vector<std::string> readStringVec(ByteReader &r, const StringTableView &strings) {
  const std::uint32_t count = r.readU32("stringVec.count");
  requireWithinBudget(count, kMaxSubItems, "stringVec");
  std::vector<std::string> out;
  out.reserve(count);
  for (std::uint32_t i = 0; i < count; ++i) {
    out.push_back(strings.at(r.readU32("stringVec.item"), "stringVec.item"));
  }
  return out;
}

void writeBehaviors(ByteWriter &w, StringTableBuilder &strings,
                    const std::vector<schema::NativeGameBehavior> &behaviors) {
  requireWithinBudget(behaviors.size(), kMaxSubItems, "behaviors");
  w.writeU32(static_cast<std::uint32_t>(behaviors.size()));
  for (const auto &b : behaviors) {
    w.writeU32(strings.intern(b.id));
    w.writeU32(strings.intern(b.scriptId));
    w.writeI64(b.maxCommands);
    w.writeF64(b.maxTickMs, "behavior.maxTickMs");
    w.writeI64(b.maxStateBytes);
    w.writeI64(b.maxTimers);
    w.writeU8(static_cast<std::uint8_t>(bitsetToMask(b.omittedFields_)));
    writeOpaqueMap(w, strings, b.props);
  }
}

std::vector<schema::NativeGameBehavior> readBehaviors(ByteReader &r, const StringTableView &strings) {
  const std::uint32_t count = r.readU32("behaviors.count");
  requireWithinBudget(count, kMaxSubItems, "behaviors");
  std::vector<schema::NativeGameBehavior> out;
  out.reserve(count);
  for (std::uint32_t i = 0; i < count; ++i) {
    schema::NativeGameBehavior b;
    b.id = strings.at(r.readU32("behavior.id"), "behavior.id");
    b.scriptId = strings.at(r.readU32("behavior.scriptId"), "behavior.scriptId");
    b.maxCommands = r.readI64("behavior.maxCommands");
    b.maxTickMs = r.readF64("behavior.maxTickMs");
    b.maxStateBytes = r.readI64("behavior.maxStateBytes");
    b.maxTimers = r.readI64("behavior.maxTimers");
    maskToBitset(r.readU8("behavior.omitted"), b.omittedFields_);
    b.props = readOpaqueMap(r, strings);
    out.push_back(std::move(b));
  }
  return out;
}

void writeGameplay(ByteWriter &w, const schema::NativeGameGameplay &g) {
  std::uint8_t flags = 0;
  if (g.collectible) {
    flags |= 1u;
  }
  if (g.lifetimeTicks.has_value()) {
    flags |= 2u;
  }
  w.writeU8(flags);
  w.writeU8(static_cast<std::uint8_t>(bitsetToMask(g.omittedFields_)));
  w.writeF64(g.health, "gameplay.health");
  w.writeF64(g.scoreValue, "gameplay.scoreValue");
  if (g.lifetimeTicks.has_value()) {
    w.writeI64(*g.lifetimeTicks);
  }
}

schema::NativeGameGameplay readGameplay(ByteReader &r) {
  schema::NativeGameGameplay g;
  const std::uint8_t flags = r.readU8("gameplay.flags");
  maskToBitset(r.readU8("gameplay.omitted"), g.omittedFields_);
  g.collectible = (flags & 1u) != 0u;
  g.health = r.readF64("gameplay.health");
  g.scoreValue = r.readF64("gameplay.scoreValue");
  if ((flags & 2u) != 0u) {
    g.lifetimeTicks = r.readI64("gameplay.lifetimeTicks");
  }
  return g;
}

template <typename RangeVariant, typename RangeOpt>
void writeScalarOrRange(ByteWriter &w, const RangeVariant &val, const char *label) {
  if (const auto *d = std::get_if<double>(&val)) {
    w.writeU8(0);
    w.writeF64(*d, label);
  } else if (const auto *rng = std::get_if<RangeOpt>(&val)) {
    w.writeU8(1);
    w.writeF64(rng->min, label);
    w.writeF64(rng->max, label);
  } else {
    throw Error("validation_error", std::string("Unsupported particle range variant: ") + label);
  }
}

template <typename RangeVariant, typename RangeOpt>
RangeVariant readScalarOrRange(ByteReader &r, const char *label) {
  const std::uint8_t kind = r.readU8(label);
  if (kind == 0) {
    return r.readF64(label);
  }
  if (kind == 1) {
    RangeOpt opt;
    opt.min = r.readF64(label);
    opt.max = r.readF64(label);
    opt.omittedFields_.reset();
    return opt;
  }
  throw Error("protocol_error", std::string("Invalid particle range kind: ") + label);
}

void writeParticleRender(ByteWriter &w, StringTableBuilder &strings,
                         const schema::NativeGameParticleRender &render) {
  if (std::holds_alternative<schema::NativeGameParticleRenderBillboard>(render)) {
    w.writeU8(0);
  } else if (const auto *st = std::get_if<schema::NativeGameParticleRenderStretched>(&render)) {
    w.writeU8(1);
    w.writeF64(st->length, "particleRender.length");
    w.writeF64(st->speedScale, "particleRender.speedScale");
  } else if (const auto *ms = std::get_if<schema::NativeGameParticleRenderMesh>(&render)) {
    w.writeU8(2);
    w.writeU32(strings.intern(ms->shape));
    w.writeU32(strings.intern(ms->align));
  } else {
    throw Error("validation_error", "Unsupported particle render variant");
  }
}

schema::NativeGameParticleRender readParticleRender(ByteReader &r, const StringTableView &strings) {
  const std::uint8_t kind = r.readU8("particleRender.kind");
  if (kind == 0) {
    schema::NativeGameParticleRenderBillboard b;
    b.kind = "billboard";
    return b;
  }
  if (kind == 1) {
    schema::NativeGameParticleRenderStretched s;
    s.kind = "stretched";
    s.length = r.readF64("particleRender.length");
    s.speedScale = r.readF64("particleRender.speedScale");
    return s;
  }
  if (kind == 2) {
    schema::NativeGameParticleRenderMesh m;
    m.kind = "mesh";
    m.shape = strings.at(r.readU32("particleRender.shape"), "particleRender.shape");
    m.align = strings.at(r.readU32("particleRender.align"), "particleRender.align");
    return m;
  }
  throw Error("protocol_error", "Invalid particle render kind");
}

void writeParticlesComponent(ByteWriter &w, StringTableBuilder &strings,
                             const schema::NativeGameParticles &p) {
  requireWithinBudget(p.emitters.size(), kMaxSubItems, "particles.emitters");
  w.writeU8(static_cast<std::uint8_t>(bitsetToMask(p.omittedFields_)));
  w.writeU32(static_cast<std::uint32_t>(p.emitters.size()));
  for (const auto &em : p.emitters) {
    w.writeU32(strings.intern(em.id));
    std::uint16_t flags = 0;
    if (em.playOnStart) { flags |= 1u << 0u; }
    if (em.loop) { flags |= 1u << 1u; }
    if (em.space == schema::NativeGameParticleEmitterSpace::Local) { flags |= 1u << 2u; }
    if (em.sizeOverLifetime.has_value()) { flags |= 1u << 3u; }
    if (em.opacityOverLifetime.has_value()) { flags |= 1u << 4u; }
    if (em.colorOverLifetime.has_value()) { flags |= 1u << 5u; }
    if (em.blend.has_value()) {
      flags |= 1u << 6u;
      if (*em.blend == schema::NativeGameParticleEmitterBlend::Additive) { flags |= 1u << 7u; }
    }
    if (em.unlit.has_value()) {
      flags |= 1u << 8u;
      if (*em.unlit) { flags |= 1u << 9u; }
    }
    if (em.render.has_value()) { flags |= 1u << 10u; }
    if (em.softness.has_value()) { flags |= 1u << 11u; }
    w.writeU16(flags);
    w.writeU32(bitsetToMask(em.omittedFields_));
    w.writeF64(em.duration, "emitter.duration");
    w.writeF64(em.rate, "emitter.rate");
    w.writeI64(em.maxParticles);
    w.writeU32(strings.intern(em.color));
    w.writeF64(em.opacity, "emitter.opacity");
    w.writeF64(em.gravity.x, "emitter.gravity.x");
    w.writeF64(em.gravity.y, "emitter.gravity.y");
    w.writeF64(em.gravity.z, "emitter.gravity.z");
    w.writeF64(em.drag, "emitter.drag");
    // shape
    if (std::holds_alternative<schema::NativeGameParticleEmitterShapePoint>(em.shape)) {
      w.writeU8(0);
    } else if (const auto *sp = std::get_if<schema::NativeGameParticleEmitterShapeSphere>(&em.shape)) {
      w.writeU8(1);
      w.writeF64(sp->radius, "emitter.sphere.radius");
      w.writeU8(sp->fromSurface ? 1u : 0u);
    } else if (const auto *cn = std::get_if<schema::NativeGameParticleEmitterShapeCone>(&em.shape)) {
      w.writeU8(2);
      w.writeF64(cn->angle, "emitter.cone.angle");
      w.writeF64(cn->radius, "emitter.cone.radius");
    } else if (const auto *bx = std::get_if<schema::NativeGameParticleEmitterShapeBox>(&em.shape)) {
      w.writeU8(3);
      w.writeF64(bx->size.x, "emitter.box.x");
      w.writeF64(bx->size.y, "emitter.box.y");
      w.writeF64(bx->size.z, "emitter.box.z");
    } else {
      throw Error("validation_error", "Unsupported particle emitter shape");
    }
    writeScalarOrRange<schema::NativeGameParticleEmitterLifetime,
                       schema::NativeGameParticleEmitterLifetimeOption1>(w, em.lifetime, "emitter.lifetime");
    writeScalarOrRange<schema::NativeGameParticleEmitterSpeed,
                       schema::NativeGameParticleEmitterSpeedOption1>(w, em.speed, "emitter.speed");
    writeScalarOrRange<schema::NativeGameParticleEmitterSize,
                       schema::NativeGameParticleEmitterSizeOption1>(w, em.size, "emitter.size");
    writeScalarOrRange<schema::NativeGameParticleEmitterRotation,
                       schema::NativeGameParticleEmitterRotationOption1>(w, em.rotation, "emitter.rotation");
    writeScalarOrRange<schema::NativeGameParticleEmitterRotation,
                       schema::NativeGameParticleEmitterRotationOption1>(w, em.angularVelocity, "emitter.angularVelocity");
    // bursts
    requireWithinBudget(em.bursts.size(), kMaxSubItems, "emitter.bursts");
    w.writeU32(static_cast<std::uint32_t>(em.bursts.size()));
    for (const auto &b : em.bursts) {
      w.writeF64(b.time, "burst.time");
      w.writeI64(b.count);
      w.writeI64(b.cycles);
      w.writeF64(b.interval, "burst.interval");
    }
    if (em.sizeOverLifetime.has_value()) {
      requireWithinBudget(em.sizeOverLifetime->size(), kMaxSubItems, "emitter.sizeOverLifetime");
      w.writeU32(static_cast<std::uint32_t>(em.sizeOverLifetime->size()));
      for (const auto &it : *em.sizeOverLifetime) {
        w.writeF64(it.t, "sol.t");
        w.writeF64(it.value, "sol.v");
      }
    }
    if (em.opacityOverLifetime.has_value()) {
      requireWithinBudget(em.opacityOverLifetime->size(), kMaxSubItems, "emitter.opacityOverLifetime");
      w.writeU32(static_cast<std::uint32_t>(em.opacityOverLifetime->size()));
      for (const auto &it : *em.opacityOverLifetime) {
        w.writeF64(it.t, "ool.t");
        w.writeF64(it.value, "ool.v");
      }
    }
    if (em.colorOverLifetime.has_value()) {
      requireWithinBudget(em.colorOverLifetime->size(), kMaxSubItems, "emitter.colorOverLifetime");
      w.writeU32(static_cast<std::uint32_t>(em.colorOverLifetime->size()));
      for (const auto &it : *em.colorOverLifetime) {
        w.writeF64(it.t, "col.t");
        w.writeU32(strings.intern(it.color));
      }
    }
    if (em.render.has_value()) {
      writeParticleRender(w, strings, *em.render);
    }
    if (em.softness.has_value()) {
      w.writeF64(*em.softness, "emitter.softness");
    }
  }
}

schema::NativeGameParticles readParticlesComponent(ByteReader &r, const StringTableView &strings) {
  schema::NativeGameParticles p;
  maskToBitset(r.readU8("particles.omitted"), p.omittedFields_);
  const std::uint32_t count = r.readU32("particles.count");
  requireWithinBudget(count, kMaxSubItems, "particles.emitters");
  p.emitters.reserve(count);
  for (std::uint32_t i = 0; i < count; ++i) {
    schema::NativeGameParticleEmitter em;
    em.id = strings.at(r.readU32("emitter.id"), "emitter.id");
    const std::uint16_t flags = r.readU16("emitter.flags");
    maskToBitset(r.readU32("emitter.omitted"), em.omittedFields_);
    em.playOnStart = (flags & (1u << 0u)) != 0u;
    em.loop = (flags & (1u << 1u)) != 0u;
    em.space = (flags & (1u << 2u)) != 0u ? schema::NativeGameParticleEmitterSpace::Local
                                          : schema::NativeGameParticleEmitterSpace::World;
    em.duration = r.readF64("emitter.duration");
    em.rate = r.readF64("emitter.rate");
    em.maxParticles = r.readI64("emitter.maxParticles");
    em.color = strings.at(r.readU32("emitter.color"), "emitter.color");
    em.opacity = r.readF64("emitter.opacity");
    em.gravity.x = r.readF64("emitter.gravity.x");
    em.gravity.y = r.readF64("emitter.gravity.y");
    em.gravity.z = r.readF64("emitter.gravity.z");
    em.drag = r.readF64("emitter.drag");
    const std::uint8_t shapeKind = r.readU8("emitter.shapeKind");
    if (shapeKind == 0) {
      schema::NativeGameParticleEmitterShapePoint pt;
      pt.kind = "point";
      em.shape = pt;
    } else if (shapeKind == 1) {
      schema::NativeGameParticleEmitterShapeSphere sp;
      sp.kind = "sphere";
      sp.radius = r.readF64("emitter.sphere.radius");
      sp.fromSurface = r.readU8("emitter.sphere.fromSurface") != 0u;
      em.shape = sp;
    } else if (shapeKind == 2) {
      schema::NativeGameParticleEmitterShapeCone cn;
      cn.kind = "cone";
      cn.angle = r.readF64("emitter.cone.angle");
      cn.radius = r.readF64("emitter.cone.radius");
      em.shape = cn;
    } else if (shapeKind == 3) {
      schema::NativeGameParticleEmitterShapeBox bx;
      bx.kind = "box";
      bx.size.x = r.readF64("emitter.box.x");
      bx.size.y = r.readF64("emitter.box.y");
      bx.size.z = r.readF64("emitter.box.z");
      em.shape = bx;
    } else {
      throw Error("protocol_error", "Invalid particle emitter shape kind");
    }
    em.lifetime = readScalarOrRange<schema::NativeGameParticleEmitterLifetime,
                                    schema::NativeGameParticleEmitterLifetimeOption1>(r, "emitter.lifetime");
    em.speed = readScalarOrRange<schema::NativeGameParticleEmitterSpeed,
                                 schema::NativeGameParticleEmitterSpeedOption1>(r, "emitter.speed");
    em.size = readScalarOrRange<schema::NativeGameParticleEmitterSize,
                                schema::NativeGameParticleEmitterSizeOption1>(r, "emitter.size");
    em.rotation = readScalarOrRange<schema::NativeGameParticleEmitterRotation,
                                    schema::NativeGameParticleEmitterRotationOption1>(r, "emitter.rotation");
    em.angularVelocity = readScalarOrRange<schema::NativeGameParticleEmitterRotation,
                                           schema::NativeGameParticleEmitterRotationOption1>(r, "emitter.angularVelocity");
    const std::uint32_t burstCount = r.readU32("emitter.burstCount");
    requireWithinBudget(burstCount, kMaxSubItems, "emitter.bursts");
    em.bursts.reserve(burstCount);
    for (std::uint32_t b = 0; b < burstCount; ++b) {
      schema::NativeGameParticleEmitterBurstsItem bi;
      bi.time = r.readF64("burst.time");
      bi.count = r.readI64("burst.count");
      bi.cycles = r.readI64("burst.cycles");
      bi.interval = r.readF64("burst.interval");
      em.bursts.push_back(bi);
    }
    if ((flags & (1u << 3u)) != 0u) {
      const std::uint32_t n = r.readU32("sol.count");
      requireWithinBudget(n, kMaxSubItems, "sol");
      std::vector<schema::NativeGameParticleEmitterSizeOverLifetimeItem> items;
      items.reserve(n);
      for (std::uint32_t j = 0; j < n; ++j) {
        schema::NativeGameParticleEmitterSizeOverLifetimeItem it;
        it.t = r.readF64("sol.t");
        it.value = r.readF64("sol.v");
        items.push_back(it);
      }
      em.sizeOverLifetime = std::move(items);
    }
    if ((flags & (1u << 4u)) != 0u) {
      const std::uint32_t n = r.readU32("ool.count");
      requireWithinBudget(n, kMaxSubItems, "ool");
      std::vector<schema::NativeGameParticleEmitterOpacityOverLifetimeItem> items;
      items.reserve(n);
      for (std::uint32_t j = 0; j < n; ++j) {
        schema::NativeGameParticleEmitterOpacityOverLifetimeItem it;
        it.t = r.readF64("ool.t");
        it.value = r.readF64("ool.v");
        items.push_back(it);
      }
      em.opacityOverLifetime = std::move(items);
    }
    if ((flags & (1u << 5u)) != 0u) {
      const std::uint32_t n = r.readU32("col.count");
      requireWithinBudget(n, kMaxSubItems, "col");
      std::vector<schema::NativeGameParticleEmitterColorOverLifetimeItem> items;
      items.reserve(n);
      for (std::uint32_t j = 0; j < n; ++j) {
        schema::NativeGameParticleEmitterColorOverLifetimeItem it;
        it.t = r.readF64("col.t");
        it.color = strings.at(r.readU32("col.c"), "col.c");
        items.push_back(std::move(it));
      }
      em.colorOverLifetime = std::move(items);
    }
    if ((flags & (1u << 6u)) != 0u) {
      em.blend = (flags & (1u << 7u)) != 0u ? schema::NativeGameParticleEmitterBlend::Additive
                                            : schema::NativeGameParticleEmitterBlend::Normal;
    }
    if ((flags & (1u << 8u)) != 0u) {
      em.unlit = (flags & (1u << 9u)) != 0u;
    }
    if ((flags & (1u << 10u)) != 0u) {
      em.render = readParticleRender(r, strings);
    }
    if ((flags & (1u << 11u)) != 0u) {
      em.softness = r.readF64("emitter.softness");
    }
    p.emitters.push_back(std::move(em));
  }
  return p;
}

// --- Common sections encoding/decoding ---

void encodeCommonSections(
    const std::vector<schema::NativeGameHudWidget> &hud,
    const std::vector<schema::NativeGameEvent> &events,
    const std::vector<schema::NativePresentationEvent> &presentationEvents,
    const std::vector<schema::NativePresentationEvent> &music,
    const std::vector<schema::NativeSaveRequest> &hostRequests,
    const std::vector<schema::NativeFrame2DQueryResultsItem> &queryResults,
    const std::vector<schema::NativeFrame2DLogsItem> &logs,
    StringTableBuilder &strings,
    std::vector<std::uint8_t> &hudBuf,
    std::vector<std::uint8_t> &eventsBuf,
    std::vector<std::uint8_t> &presBuf,
    std::vector<std::uint8_t> &musicBuf,
    std::vector<std::uint8_t> &hostReqBuf,
    std::vector<std::uint8_t> &queryBuf,
    std::vector<std::uint8_t> &logsBuf) {
  requireWithinBudget(hud.size(), kMaxHud, "hud");
  requireWithinBudget(events.size(), kMaxEvents, "events");
  requireWithinBudget(presentationEvents.size(), kMaxPresentationEvents, "presentationEvents");
  requireWithinBudget(music.size(), kMaxMusic, "music");
  requireWithinBudget(hostRequests.size(), kMaxHostRequests, "hostRequests");
  requireWithinBudget(queryResults.size(), kMaxQueryResults, "queryResults");
  requireWithinBudget(logs.size(), kMaxLogs, "logs");

  {
    ByteWriter w(hudBuf);
    w.reserve(hud.size() * kStrideHud);
    for (const auto &item : hud) {
      if (const auto *t = std::get_if<schema::NativeGameHudWidgetText>(&item)) {
        w.writeU32(0u);
        w.writeU32(strings.intern(t->id));
        w.writeU32(strings.intern(t->text));
        w.writeU32(kBinaryNoString);
        writeVec4(w, t->bounds, "hud.bounds");
        w.writeU64(0u);
      } else if (const auto *b = std::get_if<schema::NativeGameHudWidgetButton>(&item)) {
        w.writeU32(1u);
        w.writeU32(strings.intern(b->id));
        w.writeU32(strings.intern(b->text));
        w.writeU32(strings.intern(b->action));
        writeVec4(w, b->bounds, "hud.bounds");
        w.writeU64(0u);
      } else {
        throw Error("validation_error", "Unsupported HUD widget variant");
      }
    }
  }

  {
    ByteWriter w(eventsBuf);
    w.reserve(events.size() * kStrideEvent);
    for (const auto &ev : events) {
      if (const auto *c = std::get_if<schema::NativeGameEventOption0>(&ev)) {
        std::uint32_t flags = 0;
        if (c->sensor) { flags |= 1u; }
        if (c->normalX.has_value()) { flags |= 2u; }
        if (c->normalY.has_value()) { flags |= 4u; }
        std::uint32_t phase = 0;
        if (c->phase == schema::NativeGameEventOption0Phase::Stay) { phase = 1u; }
        else if (c->phase == schema::NativeGameEventOption0Phase::Exit) { phase = 2u; }
        flags |= (phase << 4u);
        w.writeU32(0u);
        w.writeU32(flags);
        w.writeU32(strings.intern(c->a));
        w.writeU32(strings.intern(c->b));
        w.writeU32(kBinaryNoString);
        w.writeU32(0u);
        w.writeF64(c->normalX.value_or(0.0), "event.normalX");
        w.writeF64(c->normalY.value_or(0.0), "event.normalY");
      } else if (const auto *em = std::get_if<schema::NativeGameEventOption1>(&ev)) {
        std::uint32_t flags = 0;
        if (em->data.has_value()) { flags |= 1u; }
        if (em->entityId.has_value()) { flags |= 2u; }
        w.writeU32(1u);
        w.writeU32(flags);
        w.writeU32(strings.intern(em->name));
        w.writeU32(strings.internOpt(em->entityId));
        w.writeU32(em->data.has_value() ? strings.intern(em->data->raw) : kBinaryNoString);
        w.writeU32(0u);
        w.writeF64(0.0);
        w.writeF64(0.0);
      } else if (const auto *col = std::get_if<schema::NativeGameEventOption2>(&ev)) {
        w.writeU32(2u);
        w.writeU32(0u);
        w.writeU32(strings.intern(col->entityId));
        w.writeU32(kBinaryNoString);
        w.writeU32(kBinaryNoString);
        w.writeU32(0u);
        w.writeF64(0.0);
        w.writeF64(0.0);
      } else if (const auto *se = std::get_if<schema::NativeGameEventOption3>(&ev)) {
        w.writeU32(3u);
        w.writeU32(0u);
        w.writeU32(strings.intern(se->sceneId));
        w.writeU32(kBinaryNoString);
        w.writeU32(kBinaryNoString);
        w.writeU32(0u);
        w.writeF64(0.0);
        w.writeF64(0.0);
      } else {
        throw Error("validation_error", "Unsupported game event variant");
      }
    }
  }

  auto writePresList = [&](const std::vector<schema::NativePresentationEvent> &list,
                           std::vector<std::uint8_t> &buf) {
    ByteWriter w(buf);
    w.reserve(list.size() * kStridePresentationEvent);
    for (const auto &ev : list) {
      if (const auto *p0 = std::get_if<schema::NativePresentationEventOption0>(&ev)) {
        std::uint32_t flags = 0;
        if (p0->entityId.has_value()) { flags |= 1u << 0u; }
        if (p0->emitter.has_value()) { flags |= 1u << 1u; }
        if (p0->count.has_value()) { flags |= 1u << 2u; }
        w.writeU32(0u);
        w.writeU32(flags);
        w.writeI64(p0->generation);
        w.writeI64(p0->tick);
        w.writeU32(strings.intern(p0->id));
        w.writeU32(strings.internOpt(p0->entityId));
        w.writeU32(strings.internOpt(p0->emitter));
        w.writeU32(kBinaryNoString);
        w.writeI64(p0->count.value_or(0));
        w.writeF64(0.0);
        w.writeF64(0.0);
        w.writeF64(0.0);
        w.writeF64(0.0);
      } else if (const auto *p1 = std::get_if<schema::NativePresentationEventOption1>(&ev)) {
        std::uint32_t flags = 0;
        if (p1->entityId.has_value()) { flags |= 1u << 0u; }
        if (p1->loop) { flags |= 1u << 3u; }
        if (p1->music) { flags |= 1u << 4u; }
        std::array<double, 3> pos{0.0, 0.0, 0.0};
        if (p1->position.has_value()) {
          if (const auto *v3 = std::get_if<std::array<double, 3>>(&*p1->position)) {
            flags |= 1u << 5u;
            pos = *v3;
          } else if (const auto *v2 = std::get_if<schema::NativeGame2dVector>(&*p1->position)) {
            flags |= 1u << 6u;
            pos = {v2->x, v2->y, 0.0};
          } else {
            throw Error("validation_error", "Unsupported audio event position variant");
          }
        }
        if (p1->startTick.has_value()) { flags |= 1u << 7u; }
        w.writeU32(1u);
        w.writeU32(flags);
        w.writeI64(p1->generation);
        w.writeI64(p1->tick);
        w.writeU32(strings.intern(p1->id));
        w.writeU32(strings.internOpt(p1->entityId));
        w.writeU32(strings.intern(p1->assetId));
        w.writeU32(strings.intern(p1->bus));
        w.writeI64(p1->startTick.value_or(0));
        w.writeF64(p1->volume, "audio.volume");
        writeVec3(w, pos, "audio.position");
      } else if (const auto *p2 = std::get_if<schema::NativePresentationEventOption2>(&ev)) {
        std::uint32_t flags = 0;
        if (p2->entityId.has_value()) { flags |= 1u << 0u; }
        w.writeU32(2u);
        w.writeU32(flags);
        w.writeI64(p2->generation);
        w.writeI64(p2->tick);
        w.writeU32(strings.intern(p2->id));
        w.writeU32(strings.internOpt(p2->entityId));
        w.writeU32(strings.intern(p2->voiceId));
        w.writeU32(kBinaryNoString);
        w.writeI64(0);
        w.writeF64(0.0);
        w.writeF64(0.0);
        w.writeF64(0.0);
        w.writeF64(0.0);
      } else if (const auto *p3 = std::get_if<schema::NativePresentationEventOption3>(&ev)) {
        std::uint32_t flags = 0;
        if (p3->entityId.has_value()) { flags |= 1u << 0u; }
        std::array<double, 3> pos{0.0, 0.0, 0.0};
        if (p3->position.has_value()) {
          if (const auto *v3 = std::get_if<std::array<double, 3>>(&*p3->position)) {
            flags |= 1u << 5u;
            pos = *v3;
          } else if (const auto *v2 = std::get_if<schema::NativeGame2dVector>(&*p3->position)) {
            flags |= 1u << 6u;
            pos = {v2->x, v2->y, 0.0};
          } else {
            throw Error("validation_error", "Unsupported particle event position variant");
          }
        }
        w.writeU32(3u);
        w.writeU32(flags);
        w.writeI64(p3->generation);
        w.writeI64(p3->tick);
        w.writeU32(strings.intern(p3->id));
        w.writeU32(strings.internOpt(p3->entityId));
        w.writeU32(kBinaryNoString);
        w.writeU32(kBinaryNoString);
        w.writeI64(p3->count);
        w.writeF64(0.0);
        writeVec3(w, pos, "particles.position");
      } else {
        throw Error("validation_error", "Unsupported presentation event variant");
      }
    }
  };
  writePresList(presentationEvents, presBuf);
  writePresList(music, musicBuf);

  {
    ByteWriter w(hostReqBuf);
    for (const auto &req : hostRequests) {
      if (const auto *sv = std::get_if<schema::NativeSaveRequestSave>(&req)) {
        w.writeU8(0u);
        w.writeU8(sv->scope == schema::NativeSaveScope::Settings ? 1u : 0u);
        w.writeU32(strings.intern(sv->slot));
        w.writeI64(sv->generation);
        w.writeI64(sv->tick);
        w.writeI64(sv->sequence);
        writeOpaqueMap(w, strings, sv->data);
      } else if (const auto *ld = std::get_if<schema::NativeSaveRequestLoad>(&req)) {
        w.writeU8(1u);
        w.writeU8(ld->scope == schema::NativeSaveScope::Settings ? 1u : 0u);
        w.writeU32(strings.intern(ld->slot));
        w.writeI64(ld->generation);
        w.writeI64(ld->tick);
        w.writeI64(ld->sequence);
      } else {
        throw Error("validation_error", "Unsupported host request variant");
      }
    }
  }

  {
    ByteWriter w(queryBuf);
    w.reserve(queryResults.size() * kStrideQueryResult);
    for (const auto &q : queryResults) {
      std::uint32_t flags = 0;
      if (q.hit) { flags |= 1u << 0u; }
      if (q.fraction.has_value()) { flags |= 1u << 1u; }
      std::array<double, 3> pos{0.0, 0.0, 0.0};
      if (q.position.has_value()) {
        if (const auto *v3 = std::get_if<std::array<double, 3>>(&*q.position)) {
          flags |= 1u << 2u;
          pos = *v3;
        } else if (const auto *v2 = std::get_if<schema::NativeGame2dVector>(&*q.position)) {
          flags |= 1u << 3u;
          pos = {v2->x, v2->y, 0.0};
        } else {
          throw Error("validation_error", "Unsupported query position variant");
        }
      }
      std::array<double, 3> norm{0.0, 0.0, 0.0};
      if (q.normal.has_value()) {
        flags |= 1u << 4u;
        norm = *q.normal;
      }
      w.writeU32(strings.intern(q.queryId));
      w.writeU32(strings.intern(q.ownerId));
      w.writeU32(strings.internOpt(q.entityId));
      w.writeU32(flags);
      w.writeF64(q.fraction.value_or(0.0), "query.fraction");
      writeVec3(w, pos, "query.position");
      writeVec3(w, norm, "query.normal");
    }
  }

  {
    ByteWriter w(logsBuf);
    w.reserve(logs.size() * kStrideLog);
    for (const auto &log : logs) {
      w.writeU32(strings.intern(log.entityId));
      w.writeU32(strings.intern(log.behaviorId));
      w.writeU32(strings.intern(log.message));
      w.writeU32(0u);
      w.writeI64(log.tick);
    }
  }
}

void decodeCommonSections(
    ByteReader &hudR, std::uint32_t hudCount,
    ByteReader &eventsR, std::uint32_t eventsCount,
    ByteReader &presR, std::uint32_t presCount,
    ByteReader &musicR, std::uint32_t musicCount,
    ByteReader &hostReqR, std::uint32_t hostReqCount,
    ByteReader &queryR, std::uint32_t queryCount,
    ByteReader &logsR, std::uint32_t logsCount,
    const StringTableView &strings,
    std::vector<schema::NativeGameHudWidget> &hud,
    std::vector<schema::NativeGameEvent> &events,
    std::vector<schema::NativePresentationEvent> &presentationEvents,
    std::vector<schema::NativePresentationEvent> &music,
    std::vector<schema::NativeSaveRequest> &hostRequests,
    std::vector<schema::NativeFrame2DQueryResultsItem> &queryResults,
    std::vector<schema::NativeFrame2DLogsItem> &logs) {
  hud.reserve(hudCount);
  for (std::uint32_t i = 0; i < hudCount; ++i) {
    const std::uint32_t kind = hudR.readU32("hud.kind");
    const std::uint32_t idIdx = hudR.readU32("hud.id");
    const std::uint32_t textIdx = hudR.readU32("hud.text");
    const std::uint32_t actionIdx = hudR.readU32("hud.action");
    const auto bounds = readVec4(hudR, "hud.bounds");
    (void)hudR.readU64("hud.reserved");
    if (kind == 0u) {
      schema::NativeGameHudWidgetText t;
      t.kind = "text";
      t.id = strings.at(idIdx, "hud.id");
      t.text = strings.at(textIdx, "hud.text");
      t.bounds = bounds;
      hud.push_back(std::move(t));
    } else if (kind == 1u) {
      schema::NativeGameHudWidgetButton b;
      b.kind = "button";
      b.id = strings.at(idIdx, "hud.id");
      b.text = strings.at(textIdx, "hud.text");
      b.action = strings.at(actionIdx, "hud.action");
      b.bounds = bounds;
      hud.push_back(std::move(b));
    } else {
      throw Error("protocol_error", "Invalid HUD widget kind");
    }
  }

  events.reserve(eventsCount);
  for (std::uint32_t i = 0; i < eventsCount; ++i) {
    const std::uint32_t kind = eventsR.readU32("event.kind");
    const std::uint32_t flags = eventsR.readU32("event.flags");
    const std::uint32_t s0 = eventsR.readU32("event.s0");
    const std::uint32_t s1 = eventsR.readU32("event.s1");
    const std::uint32_t s2 = eventsR.readU32("event.s2");
    (void)eventsR.readU32("event.reserved");
    const double nx = eventsR.readF64("event.normalX");
    const double ny = eventsR.readF64("event.normalY");
    if (kind == 0u) {
      schema::NativeGameEventOption0 c;
      c.a = strings.at(s0, "event.a");
      c.b = strings.at(s1, "event.b");
      c.sensor = (flags & 1u) != 0u;
      const std::uint32_t phase = (flags >> 4u) & 3u;
      if (phase == 0u) { c.phase = schema::NativeGameEventOption0Phase::Enter; }
      else if (phase == 1u) { c.phase = schema::NativeGameEventOption0Phase::Stay; }
      else if (phase == 2u) { c.phase = schema::NativeGameEventOption0Phase::Exit; }
      else { throw Error("protocol_error", "Invalid contact event phase"); }
      if ((flags & 2u) != 0u) { c.normalX = nx; }
      if ((flags & 4u) != 0u) { c.normalY = ny; }
      events.push_back(std::move(c));
    } else if (kind == 1u) {
      schema::NativeGameEventOption1 em;
      em.kind = "emit";
      em.name = strings.at(s0, "event.name");
      if ((flags & 2u) != 0u) { em.entityId = strings.at(s1, "event.entityId"); }
      if ((flags & 1u) != 0u) { em.data = schema::OpaqueJson{strings.at(s2, "event.data")}; }
      events.push_back(std::move(em));
    } else if (kind == 2u) {
      schema::NativeGameEventOption2 col;
      col.kind = "collected";
      col.entityId = strings.at(s0, "event.entityId");
      events.push_back(std::move(col));
    } else if (kind == 3u) {
      schema::NativeGameEventOption3 se;
      se.kind = "sceneEnter";
      se.sceneId = strings.at(s0, "event.sceneId");
      events.push_back(std::move(se));
    } else {
      throw Error("protocol_error", "Invalid game event kind");
    }
  }

  auto readPresList = [&](ByteReader &r, std::uint32_t count,
                          std::vector<schema::NativePresentationEvent> &out) {
    out.reserve(count);
    for (std::uint32_t i = 0; i < count; ++i) {
      const std::uint32_t kind = r.readU32("pres.kind");
      const std::uint32_t flags = r.readU32("pres.flags");
      const std::int64_t gen = r.readI64("pres.generation");
      const std::int64_t tick = r.readI64("pres.tick");
      const std::uint32_t idIdx = r.readU32("pres.id");
      const std::uint32_t entIdx = r.readU32("pres.entityId");
      const std::uint32_t strA = r.readU32("pres.strA");
      const std::uint32_t strB = r.readU32("pres.strB");
      const std::int64_t countOrStart = r.readI64("pres.countOrStart");
      const double vol = r.readF64("pres.volume");
      const auto pos = readVec3(r, "pres.pos");
      if (kind == 0u) {
        schema::NativePresentationEventOption0 p;
        p.generation = gen;
        p.tick = tick;
        p.id = strings.at(idIdx, "pres.id");
        if ((flags & (1u << 0u)) != 0u) { p.entityId = strings.at(entIdx, "pres.entityId"); }
        p.presentationType = "emitter";
        p.kind = "particles";
        if ((flags & (1u << 1u)) != 0u) { p.emitter = strings.at(strA, "pres.emitter"); }
        if ((flags & (1u << 2u)) != 0u) { p.count = countOrStart; }
        out.push_back(std::move(p));
      } else if (kind == 1u) {
        schema::NativePresentationEventOption1 p;
        p.generation = gen;
        p.tick = tick;
        p.id = strings.at(idIdx, "pres.id");
        if ((flags & (1u << 0u)) != 0u) { p.entityId = strings.at(entIdx, "pres.entityId"); }
        p.presentationType = "audio";
        p.kind = "play";
        p.assetId = strings.at(strA, "pres.assetId");
        p.bus = strings.at(strB, "pres.bus");
        p.volume = vol;
        p.loop = (flags & (1u << 3u)) != 0u;
        p.music = (flags & (1u << 4u)) != 0u;
        if ((flags & (1u << 5u)) != 0u) {
          p.position = pos;
        } else if ((flags & (1u << 6u)) != 0u) {
          schema::NativeGame2dVector v2;
          v2.x = pos[0];
          v2.y = pos[1];
          p.position = v2;
        }
        if ((flags & (1u << 7u)) != 0u) { p.startTick = countOrStart; }
        out.push_back(std::move(p));
      } else if (kind == 2u) {
        schema::NativePresentationEventOption2 p;
        p.generation = gen;
        p.tick = tick;
        p.id = strings.at(idIdx, "pres.id");
        if ((flags & (1u << 0u)) != 0u) { p.entityId = strings.at(entIdx, "pres.entityId"); }
        p.presentationType = "audio";
        p.kind = "stop";
        p.voiceId = strings.at(strA, "pres.voiceId");
        out.push_back(std::move(p));
      } else if (kind == 3u) {
        schema::NativePresentationEventOption3 p;
        p.generation = gen;
        p.tick = tick;
        p.id = strings.at(idIdx, "pres.id");
        if ((flags & (1u << 0u)) != 0u) { p.entityId = strings.at(entIdx, "pres.entityId"); }
        p.presentationType = "particles";
        p.kind = "emit";
        p.count = countOrStart;
        if ((flags & (1u << 5u)) != 0u) {
          p.position = pos;
        } else if ((flags & (1u << 6u)) != 0u) {
          schema::NativeGame2dVector v2;
          v2.x = pos[0];
          v2.y = pos[1];
          p.position = v2;
        }
        out.push_back(std::move(p));
      } else {
        throw Error("protocol_error", "Invalid presentation event kind");
      }
    }
  };
  readPresList(presR, presCount, presentationEvents);
  readPresList(musicR, musicCount, music);

  hostRequests.reserve(hostReqCount);
  for (std::uint32_t i = 0; i < hostReqCount; ++i) {
    const std::uint8_t kind = hostReqR.readU8("hostReq.kind");
    const std::uint8_t scope = hostReqR.readU8("hostReq.scope");
    if (scope > 1u) {
      throw Error("protocol_error", "Invalid host request scope");
    }
    const auto scopeEnum = scope == 1u ? schema::NativeSaveScope::Settings
                                       : schema::NativeSaveScope::Progress;
    const std::string slot = strings.at(hostReqR.readU32("hostReq.slot"), "hostReq.slot");
    const std::int64_t gen = hostReqR.readI64("hostReq.generation");
    const std::int64_t tick = hostReqR.readI64("hostReq.tick");
    const std::int64_t seq = hostReqR.readI64("hostReq.sequence");
    if (kind == 0u) {
      schema::NativeSaveRequestSave sv;
      sv.kind = "save";
      sv.scope = scopeEnum;
      sv.slot = slot;
      sv.generation = gen;
      sv.tick = tick;
      sv.sequence = seq;
      sv.data = readOpaqueMap(hostReqR, strings);
      hostRequests.push_back(std::move(sv));
    } else if (kind == 1u) {
      schema::NativeSaveRequestLoad ld;
      ld.kind = "load";
      ld.scope = scopeEnum;
      ld.slot = slot;
      ld.generation = gen;
      ld.tick = tick;
      ld.sequence = seq;
      hostRequests.push_back(std::move(ld));
    } else {
      throw Error("protocol_error", "Invalid host request kind");
    }
  }
  if (hostReqR.remaining() != 0u) {
    throw Error("protocol_error", "Trailing bytes in binary hostRequests section");
  }

  queryResults.reserve(queryCount);
  for (std::uint32_t i = 0; i < queryCount; ++i) {
    schema::NativeFrame2DQueryResultsItem q;
    q.queryId = strings.at(queryR.readU32("query.id"), "query.id");
    q.ownerId = strings.at(queryR.readU32("query.ownerId"), "query.ownerId");
    q.entityId = strings.opt(queryR.readU32("query.entityId"), "query.entityId");
    const std::uint32_t flags = queryR.readU32("query.flags");
    q.hit = (flags & (1u << 0u)) != 0u;
    const double frac = queryR.readF64("query.fraction");
    const auto pos = readVec3(queryR, "query.position");
    const auto norm = readVec3(queryR, "query.normal");
    if ((flags & (1u << 1u)) != 0u) { q.fraction = frac; }
    if ((flags & (1u << 2u)) != 0u) {
      q.position = pos;
    } else if ((flags & (1u << 3u)) != 0u) {
      schema::NativeGame2dVector v2;
      v2.x = pos[0];
      v2.y = pos[1];
      q.position = v2;
    }
    if ((flags & (1u << 4u)) != 0u) { q.normal = norm; }
    queryResults.push_back(std::move(q));
  }

  logs.reserve(logsCount);
  for (std::uint32_t i = 0; i < logsCount; ++i) {
    schema::NativeFrame2DLogsItem l;
    l.entityId = strings.at(logsR.readU32("log.entityId"), "log.entityId");
    l.behaviorId = strings.at(logsR.readU32("log.behaviorId"), "log.behaviorId");
    l.message = strings.at(logsR.readU32("log.message"), "log.message");
    (void)logsR.readU32("log.reserved");
    l.tick = logsR.readI64("log.tick");
    logs.push_back(std::move(l));
  }
}

// --- 3D Scene/Camera/Environment/UI encoding & decoding ---

void writeUiNodeCommon(ByteWriter &w, StringTableBuilder &strings,
                       const std::string &id,
                       const std::optional<std::string> &parent,
                       const std::optional<schema::NativeGameUiTreeNodesItemPanelAnchor> &anchor,
                       const std::optional<schema::NativeGameUiTreeNodesItemPanelAnchor> &pivot,
                       const std::optional<schema::NativeGameUiTreeNodesItemPanelOffset> &offset,
                       const std::optional<double> &width,
                       const std::optional<double> &height,
                       const std::optional<bool> &visible,
                       const std::optional<double> &opacity) {
  w.writeU32(strings.intern(id));
  w.writeU32(strings.internOpt(parent));
  std::uint16_t flags = 0;
  if (anchor.has_value()) { flags |= 1u << 0u; }
  if (pivot.has_value()) { flags |= 1u << 1u; }
  if (offset.has_value()) { flags |= 1u << 2u; }
  if (width.has_value()) { flags |= 1u << 3u; }
  if (height.has_value()) { flags |= 1u << 4u; }
  if (visible.has_value()) {
    flags |= 1u << 5u;
    if (*visible) { flags |= 1u << 6u; }
  }
  if (opacity.has_value()) { flags |= 1u << 7u; }
  w.writeU16(flags);
  if (anchor.has_value()) { w.writeF64(anchor->x, "ui.anchor.x"); w.writeF64(anchor->y, "ui.anchor.y"); }
  if (pivot.has_value()) { w.writeF64(pivot->x, "ui.pivot.x"); w.writeF64(pivot->y, "ui.pivot.y"); }
  if (offset.has_value()) { w.writeF64(offset->x, "ui.offset.x"); w.writeF64(offset->y, "ui.offset.y"); }
  if (width.has_value()) { w.writeF64(*width, "ui.width"); }
  if (height.has_value()) { w.writeF64(*height, "ui.height"); }
  if (opacity.has_value()) { w.writeF64(*opacity, "ui.opacity"); }
}

template <typename NodeT>
void readUiNodeCommon(ByteReader &r, const StringTableView &strings, NodeT &n) {
  n.id = strings.at(r.readU32("ui.id"), "ui.id");
  n.parent = strings.opt(r.readU32("ui.parent"), "ui.parent");
  const std::uint16_t flags = r.readU16("ui.commonFlags");
  if ((flags & (1u << 0u)) != 0u) {
    schema::NativeGameUiTreeNodesItemPanelAnchor a;
    a.x = r.readF64("ui.anchor.x");
    a.y = r.readF64("ui.anchor.y");
    n.anchor = a;
  }
  if ((flags & (1u << 1u)) != 0u) {
    schema::NativeGameUiTreeNodesItemPanelAnchor p;
    p.x = r.readF64("ui.pivot.x");
    p.y = r.readF64("ui.pivot.y");
    n.pivot = p;
  }
  if ((flags & (1u << 2u)) != 0u) {
    schema::NativeGameUiTreeNodesItemPanelOffset o;
    o.x = r.readF64("ui.offset.x");
    o.y = r.readF64("ui.offset.y");
    n.offset = o;
  }
  if ((flags & (1u << 3u)) != 0u) { n.width = r.readF64("ui.width"); }
  if ((flags & (1u << 4u)) != 0u) { n.height = r.readF64("ui.height"); }
  if ((flags & (1u << 5u)) != 0u) { n.visible = (flags & (1u << 6u)) != 0u; }
  if ((flags & (1u << 7u)) != 0u) { n.opacity = r.readF64("ui.opacity"); }
}

void encodeScene3D(const schema::NativeFrame3D &frame, StringTableBuilder &strings,
                   std::uint32_t &frameFlags, std::vector<std::uint8_t> &sceneBuf) {
  ByteWriter w(sceneBuf);
  if (const auto *cam = std::get_if<schema::NativeGameFixedCamera>(&frame.camera)) {
    frameFlags |= kFrameFlagHasCamera;
    writeVec3(w, cam->position, "cam.position");
    writeVec3(w, cam->target, "cam.target");
    w.writeF64(cam->fov, "cam.fov");
    std::uint8_t opt = 0;
    if (cam->up.has_value()) { opt |= 1u; }
    if (cam->near.has_value()) { opt |= 2u; }
    if (cam->far.has_value()) { opt |= 4u; }
    w.writeU8(opt);
    w.writeU8(static_cast<std::uint8_t>(bitsetToMask(cam->omittedFields_)));
    if (cam->up.has_value()) { writeVec3(w, *cam->up, "cam.up"); }
    if (cam->near.has_value()) { w.writeF64(*cam->near, "cam.near"); }
    if (cam->far.has_value()) { w.writeF64(*cam->far, "cam.far"); }
  }
  if (frame.environment.has_value()) {
    frameFlags |= kFrameFlagHasEnvironment;
    const auto &env = *frame.environment;
    w.writeU32(strings.intern(env.background));
    w.writeU32(strings.intern(env.ambient.color));
    w.writeF64(env.ambient.intensity, "env.ambient.intensity");
    std::uint8_t envFlags = 0;
    if (env.fog.has_value()) { envFlags |= 1u << 0u; }
    if (env.shadows.enabled) { envFlags |= 1u << 1u; }
    if (env.shadows.cascades.has_value()) { envFlags |= 1u << 2u; }
    if (env.sky.has_value()) { envFlags |= 1u << 3u; }
    if (env.postProcessing.enabled) { envFlags |= 1u << 4u; }
    if (env.postProcessing.bloom.has_value()) { envFlags |= 1u << 5u; }
    if (env.postProcessing.vignette.has_value()) { envFlags |= 1u << 6u; }
    w.writeU8(envFlags);
    w.writeU8(static_cast<std::uint8_t>(bitsetToMask(env.omittedFields_)));
    const auto *mapSize = std::get_if<std::int64_t>(&env.shadows.mapSize);
    w.writeI64(mapSize ? *mapSize : 1024);
    w.writeF64(env.shadows.extent, "env.shadows.extent");
    if (env.shadows.cascades.has_value()) {
      w.writeI64(env.shadows.cascades->count);
      w.writeF64(env.shadows.cascades->split, "env.shadows.split");
      w.writeF64(env.shadows.cascades->maxDistance, "env.shadows.maxDistance");
    }
    if (env.fog.has_value()) {
      w.writeU32(strings.intern(env.fog->kind));
      w.writeU32(strings.intern(env.fog->color));
      w.writeF64(env.fog->density, "env.fog.density");
      w.writeF64(env.fog->baseHeight, "env.fog.baseHeight");
      w.writeF64(env.fog->heightFalloff, "env.fog.heightFalloff");
      w.writeF64(env.fog->maxOpacity, "env.fog.maxOpacity");
    }
    if (env.sky.has_value()) {
      if (std::holds_alternative<schema::NativeGameEnvironment3DSkyColor>(*env.sky)) {
        w.writeU8(0u);
      } else if (const auto *proc = std::get_if<schema::NativeGameEnvironment3DSkyProcedural>(&*env.sky)) {
        w.writeU8(1u);
        w.writeU32(strings.internOpt(proc->sunEntityId));
        w.writeF64(proc->turbidity, "env.sky.turbidity");
        w.writeF64(proc->rayleigh, "env.sky.rayleigh");
        w.writeU32(strings.intern(proc->groundColor));
        w.writeF64(proc->intensity, "env.sky.intensity");
      } else {
        throw Error("validation_error", "Unsupported environment sky variant");
      }
    }
    w.writeF64(env.postProcessing.exposure, "env.post.exposure");
    w.writeU32(strings.intern(env.postProcessing.toneMapping));
    w.writeU32(strings.intern(env.postProcessing.antialias));
    if (env.postProcessing.bloom.has_value()) {
      w.writeF64(env.postProcessing.bloom->threshold, "env.bloom.threshold");
      w.writeF64(env.postProcessing.bloom->softness, "env.bloom.softness");
      w.writeF64(env.postProcessing.bloom->radius, "env.bloom.radius");
      w.writeF64(env.postProcessing.bloom->intensity, "env.bloom.intensity");
    }
    if (env.postProcessing.vignette.has_value()) {
      w.writeF64(env.postProcessing.vignette->intensity, "env.vignette.intensity");
      w.writeF64(env.postProcessing.vignette->radius, "env.vignette.radius");
      w.writeF64(env.postProcessing.vignette->softness, "env.vignette.softness");
    }
  }
  if (frame.presentation.has_value()) {
    frameFlags |= kFrameFlagHasPresentation;
    w.writeF64(frame.presentation->aspectRatio, "pres.aspectRatio");
    w.writeF64(frame.presentation->hudWidth, "pres.hudWidth");
    w.writeF64(frame.presentation->hudHeight, "pres.hudHeight");
  }
  if (frame.ui.has_value()) {
    frameFlags |= kFrameFlagHasUi;
    const auto &ui = *frame.ui;
    requireWithinBudget(ui.nodes.size(), kMaxUiNodes, "ui.nodes");
    std::uint8_t uiFlags = 0;
    if (ui.safeArea) { uiFlags |= 1u << 0u; }
    if (ui.focusNavigation) { uiFlags |= 1u << 1u; }
    if (ui.focusId.has_value()) { uiFlags |= 1u << 2u; }
    if (ui.insets.has_value()) { uiFlags |= 1u << 3u; }
    w.writeU8(uiFlags);
    if (ui.focusId.has_value()) { w.writeU32(strings.intern(*ui.focusId)); }
    if (ui.insets.has_value()) {
      w.writeF64(ui.insets->top, "ui.insets.top");
      w.writeF64(ui.insets->right, "ui.insets.right");
      w.writeF64(ui.insets->bottom, "ui.insets.bottom");
      w.writeF64(ui.insets->left, "ui.insets.left");
    }
    w.writeU32(static_cast<std::uint32_t>(ui.nodes.size()));
    for (const auto &node : ui.nodes) {
      if (const auto *pn = std::get_if<schema::NativeGameUiTreeNodesItemPanel>(&node)) {
        w.writeU8(0u);
        writeUiNodeCommon(w, strings, pn->id, pn->parent, pn->anchor, pn->pivot, pn->offset,
                          pn->width, pn->height, pn->visible, pn->opacity);
        std::uint8_t pf = 0;
        if (pn->color.has_value()) { pf |= 1u; }
        if (pn->cornerRadius.has_value()) { pf |= 2u; }
        w.writeU8(pf);
        if (pn->color.has_value()) { w.writeU32(strings.intern(*pn->color)); }
        if (pn->cornerRadius.has_value()) { w.writeF64(*pn->cornerRadius, "ui.cornerRadius"); }
      } else if (const auto *tx = std::get_if<schema::NativeGameUiTreeNodesItemText>(&node)) {
        w.writeU8(1u);
        writeUiNodeCommon(w, strings, tx->id, tx->parent, tx->anchor, tx->pivot, tx->offset,
                          tx->width, tx->height, tx->visible, tx->opacity);
        std::uint8_t tf = 0;
        if (tx->size.has_value()) { tf |= 1u; }
        if (tx->color.has_value()) { tf |= 2u; }
        if (tx->fontId.has_value()) { tf |= 4u; }
        if (tx->align.has_value()) { tf |= 8u; }
        w.writeU8(tf);
        w.writeU32(strings.intern(tx->text));
        if (tx->size.has_value()) { w.writeF64(*tx->size, "ui.text.size"); }
        if (tx->color.has_value()) { w.writeU32(strings.intern(*tx->color)); }
        if (tx->fontId.has_value()) { w.writeU32(strings.intern(*tx->fontId)); }
        if (tx->align.has_value()) {
          std::uint8_t a = 0;
          if (*tx->align == schema::NativeGameUiTreeNodesItemTextAlign::Center) { a = 1u; }
          else if (*tx->align == schema::NativeGameUiTreeNodesItemTextAlign::Right) { a = 2u; }
          w.writeU8(a);
        }
      } else if (const auto *br = std::get_if<schema::NativeGameUiTreeNodesItemBar>(&node)) {
        w.writeU8(2u);
        writeUiNodeCommon(w, strings, br->id, br->parent, br->anchor, br->pivot, br->offset,
                          br->width, br->height, br->visible, br->opacity);
        std::uint8_t bf = 0;
        if (br->value.has_value()) { bf |= 1u; }
        if (br->max.has_value()) { bf |= 2u; }
        if (br->color.has_value()) { bf |= 4u; }
        if (br->background.has_value()) { bf |= 8u; }
        if (br->direction.has_value()) { bf |= 16u; }
        w.writeU8(bf);
        if (br->value.has_value()) { w.writeF64(*br->value, "ui.bar.value"); }
        if (br->max.has_value()) { w.writeF64(*br->max, "ui.bar.max"); }
        if (br->color.has_value()) { w.writeU32(strings.intern(*br->color)); }
        if (br->background.has_value()) { w.writeU32(strings.intern(*br->background)); }
        if (br->direction.has_value()) {
          std::uint8_t d = 0;
          if (*br->direction == schema::NativeGameUiTreeNodesItemBarDirection::RightToLeft) { d = 1u; }
          else if (*br->direction == schema::NativeGameUiTreeNodesItemBarDirection::BottomToTop) { d = 2u; }
          else if (*br->direction == schema::NativeGameUiTreeNodesItemBarDirection::TopToBottom) { d = 3u; }
          w.writeU8(d);
        }
      } else {
        throw Error("validation_error", "Unsupported UI node variant");
      }
    }
  }
}

void decodeScene3D(ByteReader &r, const StringTableView &strings, std::uint32_t frameFlags,
                   schema::NativeFrame3D &frame) {
  if ((frameFlags & kFrameFlagHasCamera) != 0u) {
    schema::NativeGameFixedCamera cam;
    cam.position = readVec3(r, "cam.position");
    cam.target = readVec3(r, "cam.target");
    cam.fov = r.readF64("cam.fov");
    const std::uint8_t opt = r.readU8("cam.opt");
    maskToBitset(r.readU8("cam.omitted"), cam.omittedFields_);
    if ((opt & 1u) != 0u) { cam.up = readVec3(r, "cam.up"); }
    if ((opt & 2u) != 0u) { cam.near = r.readF64("cam.near"); }
    if ((opt & 4u) != 0u) { cam.far = r.readF64("cam.far"); }
    frame.camera = cam;
  } else {
    frame.camera = schema::NativeFrame3DCameraOption1{};
  }
  if ((frameFlags & kFrameFlagHasEnvironment) != 0u) {
    schema::NativeGameEnvironment3D env;
    env.background = strings.at(r.readU32("env.background"), "env.background");
    env.ambient.color = strings.at(r.readU32("env.ambient.color"), "env.ambient.color");
    env.ambient.intensity = r.readF64("env.ambient.intensity");
    const std::uint8_t envFlags = r.readU8("env.flags");
    maskToBitset(r.readU8("env.omitted"), env.omittedFields_);
    env.shadows.enabled = (envFlags & (1u << 1u)) != 0u;
    env.shadows.mapSize = r.readI64("env.shadows.mapSize");
    env.shadows.extent = r.readF64("env.shadows.extent");
    if ((envFlags & (1u << 2u)) != 0u) {
      schema::NativeGameEnvironment3DShadowsCascades cas;
      cas.count = r.readI64("env.shadows.count");
      cas.split = r.readF64("env.shadows.split");
      cas.maxDistance = r.readF64("env.shadows.maxDistance");
      env.shadows.cascades = cas;
    }
    if ((envFlags & (1u << 0u)) != 0u) {
      schema::NativeGameEnvironment3DFog fog;
      fog.kind = strings.at(r.readU32("env.fog.kind"), "env.fog.kind");
      fog.color = strings.at(r.readU32("env.fog.color"), "env.fog.color");
      fog.density = r.readF64("env.fog.density");
      fog.baseHeight = r.readF64("env.fog.baseHeight");
      fog.heightFalloff = r.readF64("env.fog.heightFalloff");
      fog.maxOpacity = r.readF64("env.fog.maxOpacity");
      env.fog = std::move(fog);
    }
    if ((envFlags & (1u << 3u)) != 0u) {
      const std::uint8_t skyKind = r.readU8("env.sky.kind");
      if (skyKind == 0u) {
        schema::NativeGameEnvironment3DSkyColor sc;
        sc.kind = "color";
        env.sky = sc;
      } else if (skyKind == 1u) {
        schema::NativeGameEnvironment3DSkyProcedural sp;
        sp.kind = "procedural";
        sp.sunEntityId = strings.opt(r.readU32("env.sky.sun"), "env.sky.sun");
        sp.turbidity = r.readF64("env.sky.turbidity");
        sp.rayleigh = r.readF64("env.sky.rayleigh");
        sp.groundColor = strings.at(r.readU32("env.sky.ground"), "env.sky.ground");
        sp.intensity = r.readF64("env.sky.intensity");
        env.sky = std::move(sp);
      } else {
        throw Error("protocol_error", "Invalid environment sky kind");
      }
    }
    env.postProcessing.enabled = (envFlags & (1u << 4u)) != 0u;
    env.postProcessing.exposure = r.readF64("env.post.exposure");
    env.postProcessing.toneMapping = strings.at(r.readU32("env.post.tm"), "env.post.tm");
    env.postProcessing.antialias = strings.at(r.readU32("env.post.aa"), "env.post.aa");
    if ((envFlags & (1u << 5u)) != 0u) {
      schema::NativeGameEnvironment3DPostProcessingBloom b;
      b.threshold = r.readF64("env.bloom.threshold");
      b.softness = r.readF64("env.bloom.softness");
      b.radius = r.readF64("env.bloom.radius");
      b.intensity = r.readF64("env.bloom.intensity");
      env.postProcessing.bloom = b;
    }
    if ((envFlags & (1u << 6u)) != 0u) {
      schema::NativeGameEnvironment3DPostProcessingVignette v;
      v.intensity = r.readF64("env.vignette.intensity");
      v.radius = r.readF64("env.vignette.radius");
      v.softness = r.readF64("env.vignette.softness");
      env.postProcessing.vignette = v;
    }
    frame.environment = std::move(env);
  }
  if ((frameFlags & kFrameFlagHasPresentation) != 0u) {
    schema::NativeGamePresentation p;
    p.aspectRatio = r.readF64("pres.aspectRatio");
    p.hudWidth = r.readF64("pres.hudWidth");
    p.hudHeight = r.readF64("pres.hudHeight");
    frame.presentation = p;
  }
  if ((frameFlags & kFrameFlagHasUi) != 0u) {
    schema::NativeGameUiFrame ui;
    const std::uint8_t uiFlags = r.readU8("ui.flags");
    ui.safeArea = (uiFlags & (1u << 0u)) != 0u;
    ui.focusNavigation = (uiFlags & (1u << 1u)) != 0u;
    if ((uiFlags & (1u << 2u)) != 0u) { ui.focusId = strings.at(r.readU32("ui.focusId"), "ui.focusId"); }
    if ((uiFlags & (1u << 3u)) != 0u) {
      schema::NativeGameUiFrameInsets ins;
      ins.top = r.readF64("ui.insets.top");
      ins.right = r.readF64("ui.insets.right");
      ins.bottom = r.readF64("ui.insets.bottom");
      ins.left = r.readF64("ui.insets.left");
      ui.insets = ins;
    }
    const std::uint32_t nodeCount = r.readU32("ui.nodeCount");
    requireWithinBudget(nodeCount, kMaxUiNodes, "ui.nodes");
    ui.nodes.reserve(nodeCount);
    for (std::uint32_t i = 0; i < nodeCount; ++i) {
      const std::uint8_t kind = r.readU8("ui.nodeKind");
      if (kind == 0u) {
        schema::NativeGameUiTreeNodesItemPanel pn;
        pn.kind = "panel";
        readUiNodeCommon(r, strings, pn);
        const std::uint8_t pf = r.readU8("ui.panelFlags");
        if ((pf & 1u) != 0u) { pn.color = strings.at(r.readU32("ui.panel.color"), "ui.panel.color"); }
        if ((pf & 2u) != 0u) { pn.cornerRadius = r.readF64("ui.panel.cornerRadius"); }
        ui.nodes.push_back(std::move(pn));
      } else if (kind == 1u) {
        schema::NativeGameUiTreeNodesItemText tx;
        tx.kind = "text";
        readUiNodeCommon(r, strings, tx);
        const std::uint8_t tf = r.readU8("ui.textFlags");
        tx.text = strings.at(r.readU32("ui.text.text"), "ui.text.text");
        if ((tf & 1u) != 0u) { tx.size = r.readF64("ui.text.size"); }
        if ((tf & 2u) != 0u) { tx.color = strings.at(r.readU32("ui.text.color"), "ui.text.color"); }
        if ((tf & 4u) != 0u) { tx.fontId = strings.at(r.readU32("ui.text.fontId"), "ui.text.fontId"); }
        if ((tf & 8u) != 0u) {
          const std::uint8_t a = r.readU8("ui.text.align");
          if (a == 0u) { tx.align = schema::NativeGameUiTreeNodesItemTextAlign::Left; }
          else if (a == 1u) { tx.align = schema::NativeGameUiTreeNodesItemTextAlign::Center; }
          else if (a == 2u) { tx.align = schema::NativeGameUiTreeNodesItemTextAlign::Right; }
          else { throw Error("protocol_error", "Invalid UI text align"); }
        }
        ui.nodes.push_back(std::move(tx));
      } else if (kind == 2u) {
        schema::NativeGameUiTreeNodesItemBar br;
        br.kind = "bar";
        readUiNodeCommon(r, strings, br);
        const std::uint8_t bf = r.readU8("ui.barFlags");
        if ((bf & 1u) != 0u) { br.value = r.readF64("ui.bar.value"); }
        if ((bf & 2u) != 0u) { br.max = r.readF64("ui.bar.max"); }
        if ((bf & 4u) != 0u) { br.color = strings.at(r.readU32("ui.bar.color"), "ui.bar.color"); }
        if ((bf & 8u) != 0u) { br.background = strings.at(r.readU32("ui.bar.bg"), "ui.bar.bg"); }
        if ((bf & 16u) != 0u) {
          const std::uint8_t d = r.readU8("ui.bar.dir");
          if (d == 0u) { br.direction = schema::NativeGameUiTreeNodesItemBarDirection::LeftToRight; }
          else if (d == 1u) { br.direction = schema::NativeGameUiTreeNodesItemBarDirection::RightToLeft; }
          else if (d == 2u) { br.direction = schema::NativeGameUiTreeNodesItemBarDirection::BottomToTop; }
          else if (d == 3u) { br.direction = schema::NativeGameUiTreeNodesItemBarDirection::TopToBottom; }
          else { throw Error("protocol_error", "Invalid UI bar direction"); }
        }
        ui.nodes.push_back(std::move(br));
      } else {
        throw Error("protocol_error", "Invalid UI node kind");
      }
    }
    frame.ui = std::move(ui);
  }
  if (r.remaining() != 0u) {
    throw Error("protocol_error", "Trailing bytes in binary 3D sceneCamera section");
  }
}

// --- 2D Scene/Camera/Lighting/Backgrounds encoding & decoding ---

void encodeScene2D(const schema::NativeFrame2D &frame, StringTableBuilder &strings,
                   std::uint32_t &frameFlags, std::vector<std::uint8_t> &sceneBuf) {
  frameFlags |= kFrameFlagHasCamera;
  ByteWriter w(sceneBuf);
  w.writeF64(frame.camera.zoom, "cam2d.zoom");
  w.writeF64(frame.camera.width, "cam2d.width");
  w.writeF64(frame.camera.height, "cam2d.height");
  w.writeF64(frame.camera.x, "cam2d.x");
  w.writeF64(frame.camera.y, "cam2d.y");
  if (const auto *lit = std::get_if<schema::NativeGame2dSceneLighting>(&frame.lighting)) {
    frameFlags |= kFrameFlagHasLighting2D;
    std::uint8_t lf = 0;
    if (lit->required.has_value()) {
      lf |= 1u;
      if (*lit->required) { lf |= 2u; }
    }
    w.writeU8(lf);
    w.writeU32(strings.intern(lit->ambient.color));
    w.writeF64(lit->ambient.intensity, "lit2d.ambient.intensity");
    requireWithinBudget(lit->points.size(), kMaxSubItems, "lit2d.points");
    w.writeU32(static_cast<std::uint32_t>(lit->points.size()));
    for (const auto &pt : lit->points) {
      w.writeF64(pt.x, "lit2d.pt.x");
      w.writeF64(pt.y, "lit2d.pt.y");
      w.writeU32(strings.intern(pt.color));
      w.writeF64(pt.intensity, "lit2d.pt.intensity");
      w.writeF64(pt.radius, "lit2d.pt.radius");
      w.writeF64(pt.falloff, "lit2d.pt.falloff");
    }
  }
  requireWithinBudget(frame.backgrounds.size(), kMaxBackgrounds, "backgrounds");
  w.writeU32(static_cast<std::uint32_t>(frame.backgrounds.size()));
  for (const auto &bg : frame.backgrounds) {
    w.writeU32(strings.intern(bg.id));
    w.writeU32(strings.intern(bg.assetId));
    w.writeF64(bg.width, "bg.width");
    w.writeF64(bg.height, "bg.height");
    w.writeI64(bg.layer);
    w.writeF64(bg.origin.x, "bg.origin.x");
    w.writeF64(bg.origin.y, "bg.origin.y");
    w.writeF64(bg.parallax.x, "bg.parallax.x");
    w.writeF64(bg.parallax.y, "bg.parallax.y");
    w.writeF64(bg.scrollRate.x, "bg.scroll.x");
    w.writeF64(bg.scrollRate.y, "bg.scroll.y");
    std::uint8_t mode = 1u;
    if (bg.mode == schema::NativeGame2dSceneBackgroundsItemMode::None) { mode = 0u; }
    else if (bg.mode == schema::NativeGame2dSceneBackgroundsItemMode::RepeatX) { mode = 2u; }
    else if (bg.mode == schema::NativeGame2dSceneBackgroundsItemMode::Mirror) { mode = 3u; }
    w.writeU8(mode);
    std::uint8_t opt = 0;
    if (bg.frame.has_value()) { opt |= 1u; }
    if (bg.sampling.has_value()) {
      opt |= 2u;
      if (*bg.sampling == schema::NativeGame2dSceneBackgroundsItemSampling::Linear) { opt |= 4u; }
    }
    w.writeU8(opt);
    if (bg.frame.has_value()) { writeSpriteFrame(w, *bg.frame); }
  }
}

void decodeScene2D(ByteReader &r, const StringTableView &strings, std::uint32_t frameFlags,
                   schema::NativeFrame2D &frame) {
  frame.camera.zoom = r.readF64("cam2d.zoom");
  frame.camera.width = r.readF64("cam2d.width");
  frame.camera.height = r.readF64("cam2d.height");
  frame.camera.x = r.readF64("cam2d.x");
  frame.camera.y = r.readF64("cam2d.y");
  frame.camera.omittedFields_.reset();
  if ((frameFlags & kFrameFlagHasLighting2D) != 0u) {
    schema::NativeGame2dSceneLighting lit;
    const std::uint8_t lf = r.readU8("lit2d.flags");
    if ((lf & 1u) != 0u) { lit.required = (lf & 2u) != 0u; }
    lit.ambient.color = strings.at(r.readU32("lit2d.ambient.color"), "lit2d.ambient.color");
    lit.ambient.intensity = r.readF64("lit2d.ambient.intensity");
    const std::uint32_t ptCount = r.readU32("lit2d.ptCount");
    requireWithinBudget(ptCount, kMaxSubItems, "lit2d.points");
    lit.points.reserve(ptCount);
    for (std::uint32_t i = 0; i < ptCount; ++i) {
      schema::NativeGame2dSceneLightingPointsItem pt;
      pt.x = r.readF64("lit2d.pt.x");
      pt.y = r.readF64("lit2d.pt.y");
      pt.color = strings.at(r.readU32("lit2d.pt.color"), "lit2d.pt.color");
      pt.intensity = r.readF64("lit2d.pt.intensity");
      pt.radius = r.readF64("lit2d.pt.radius");
      pt.falloff = r.readF64("lit2d.pt.falloff");
      lit.points.push_back(std::move(pt));
    }
    frame.lighting = std::move(lit);
  } else {
    frame.lighting = schema::NativeFrame2DLightingOption1{};
  }
  const std::uint32_t bgCount = r.readU32("bg.count");
  requireWithinBudget(bgCount, kMaxBackgrounds, "backgrounds");
  frame.backgrounds.reserve(bgCount);
  for (std::uint32_t i = 0; i < bgCount; ++i) {
    schema::NativeGame2dSceneBackgroundsItem bg;
    bg.id = strings.at(r.readU32("bg.id"), "bg.id");
    bg.assetId = strings.at(r.readU32("bg.assetId"), "bg.assetId");
    bg.width = r.readF64("bg.width");
    bg.height = r.readF64("bg.height");
    bg.layer = r.readI64("bg.layer");
    bg.origin.x = r.readF64("bg.origin.x");
    bg.origin.y = r.readF64("bg.origin.y");
    bg.parallax.x = r.readF64("bg.parallax.x");
    bg.parallax.y = r.readF64("bg.parallax.y");
    bg.scrollRate.x = r.readF64("bg.scroll.x");
    bg.scrollRate.y = r.readF64("bg.scroll.y");
    const std::uint8_t mode = r.readU8("bg.mode");
    if (mode == 0u) { bg.mode = schema::NativeGame2dSceneBackgroundsItemMode::None; }
    else if (mode == 1u) { bg.mode = schema::NativeGame2dSceneBackgroundsItemMode::Repeat; }
    else if (mode == 2u) { bg.mode = schema::NativeGame2dSceneBackgroundsItemMode::RepeatX; }
    else if (mode == 3u) { bg.mode = schema::NativeGame2dSceneBackgroundsItemMode::Mirror; }
    else { throw Error("protocol_error", "Invalid 2D background mode"); }
    const std::uint8_t opt = r.readU8("bg.opt");
    if ((opt & 1u) != 0u) { bg.frame = readSpriteFrame(r); }
    if ((opt & 2u) != 0u) {
      bg.sampling = (opt & 4u) != 0u ? schema::NativeGame2dSceneBackgroundsItemSampling::Linear
                                     : schema::NativeGame2dSceneBackgroundsItemSampling::Nearest;
    }
    frame.backgrounds.push_back(std::move(bg));
  }
  if (r.remaining() != 0u) {
    throw Error("protocol_error", "Trailing bytes in binary 2D sceneCamera section");
  }
}

// --- 3D Entities & Particles encoding & decoding ---

void writePlayerSpawn(ByteWriter &w, StringTableBuilder &strings,
                      const schema::NativeGamePlayerSpawn &ps) {
  w.writeU8(static_cast<std::uint8_t>(bitsetToMask(ps.omittedFields_)));
  w.writeI64(ps.slot);
  w.writeU32(strings.internOpt(ps.team));
}

schema::NativeGamePlayerSpawn readPlayerSpawn(ByteReader &r, const StringTableView &strings) {
  schema::NativeGamePlayerSpawn ps;
  maskToBitset(r.readU8("ps.omit"), ps.omittedFields_);
  ps.slot = r.readI64("ps.slot");
  ps.team = strings.opt(r.readU32("ps.team"), "ps.team");
  return ps;
}

void writeReplication(ByteWriter &w, StringTableBuilder &strings,
                      const schema::NativeGameReplication &rep) {
  std::uint8_t rf = 0u;
  if (rep.replicated.has_value()) {
    rf |= 1u << 0u;
    if (*rep.replicated) { rf |= 1u << 1u; }
  }
  if (rep.ownerMode.has_value()) { rf |= 1u << 2u; }
  if (rep.priority.has_value()) { rf |= 1u << 3u; }
  if (rep.properties.has_value()) { rf |= 1u << 4u; }
  w.writeU8(rf);
  if (rep.ownerMode.has_value()) {
    std::uint8_t om = 0u;
    if (*rep.ownerMode == schema::NativeGameReplicationOwnerMode::Player) { om = 1u; }
    else if (*rep.ownerMode == schema::NativeGameReplicationOwnerMode::None) { om = 2u; }
    w.writeU8(om);
  }
  if (rep.priority.has_value()) {
    w.writeF64(*rep.priority, "rep.priority");
  }
  if (rep.properties.has_value()) {
    requireWithinBudget(rep.properties->size(), kMaxSubItems, "rep.properties");
    w.writeU32(static_cast<std::uint32_t>(rep.properties->size()));
    for (const auto &prop : *rep.properties) {
      w.writeU32(strings.intern(prop.key));
      std::uint8_t vt = 0u;
      if (prop.valueType == schema::NativeGameReplicationPropertyValueType::Number) { vt = 1u; }
      else if (prop.valueType == schema::NativeGameReplicationPropertyValueType::String) { vt = 2u; }
      w.writeU8(vt);
      const std::uint8_t aud =
          prop.audience == schema::NativeGameReplicationPropertyAudience::Owner ? 1u : 0u;
      w.writeU8(aud);
      w.writeU8(prop.maxBytes.has_value() ? 1u : 0u);
      w.writeU8(static_cast<std::uint8_t>(bitsetToMask(prop.omittedFields_)));
      if (prop.maxBytes.has_value()) {
        w.writeI64(*prop.maxBytes);
      }
    }
  }
}

schema::NativeGameReplication readReplication(ByteReader &r, const StringTableView &strings) {
  schema::NativeGameReplication rep;
  const std::uint8_t rf = r.readU8("rep.flags");
  if ((rf & (1u << 0u)) != 0u) { rep.replicated = (rf & (1u << 1u)) != 0u; }
  if ((rf & (1u << 2u)) != 0u) {
    const std::uint8_t om = r.readU8("rep.ownerMode");
    if (om == 0u) { rep.ownerMode = schema::NativeGameReplicationOwnerMode::Server; }
    else if (om == 1u) { rep.ownerMode = schema::NativeGameReplicationOwnerMode::Player; }
    else if (om == 2u) { rep.ownerMode = schema::NativeGameReplicationOwnerMode::None; }
    else { throw Error("protocol_error", "Invalid replication ownerMode"); }
  }
  if ((rf & (1u << 3u)) != 0u) { rep.priority = r.readF64("rep.priority"); }
  if ((rf & (1u << 4u)) != 0u) {
    const std::uint32_t pc = r.readU32("rep.propCount");
    requireWithinBudget(pc, kMaxSubItems, "rep.properties");
    std::vector<schema::NativeGameReplicationProperty> props;
    props.reserve(pc);
    for (std::uint32_t j = 0; j < pc; ++j) {
      schema::NativeGameReplicationProperty prop;
      prop.key = strings.at(r.readU32("rep.prop.key"), "rep.prop.key");
      const std::uint8_t vt = r.readU8("rep.prop.vt");
      if (vt == 0u) { prop.valueType = schema::NativeGameReplicationPropertyValueType::Bool; }
      else if (vt == 1u) { prop.valueType = schema::NativeGameReplicationPropertyValueType::Number; }
      else if (vt == 2u) { prop.valueType = schema::NativeGameReplicationPropertyValueType::String; }
      else { throw Error("protocol_error", "Invalid replication property valueType"); }
      const std::uint8_t aud = r.readU8("rep.prop.aud");
      if (aud == 0u) { prop.audience = schema::NativeGameReplicationPropertyAudience::All; }
      else if (aud == 1u) { prop.audience = schema::NativeGameReplicationPropertyAudience::Owner; }
      else { throw Error("protocol_error", "Invalid replication property audience"); }
      const std::uint8_t pf = r.readU8("rep.prop.flags");
      maskToBitset(r.readU8("rep.prop.omit"), prop.omittedFields_);
      if ((pf & 1u) != 0u) { prop.maxBytes = r.readI64("rep.prop.maxBytes"); }
      props.push_back(std::move(prop));
    }
    rep.properties = std::move(props);
  }
  return rep;
}

void encodeEntities3D(const std::vector<schema::NativeFrameEntity3D> &entities,
                      StringTableBuilder &strings,
                      std::vector<std::uint8_t> &entBuf,
                      std::vector<std::uint8_t> &auxBuf) {
  requireWithinBudget(entities.size(), kMaxEntities, "entities3d");
  ByteWriter ew(entBuf);
  ByteWriter aw(auxBuf);
  ew.reserve(entities.size() * kStrideEntity3D);
  for (const auto &e : entities) {
    std::uint32_t flags = 0;
    if (e.velocity.has_value()) { flags |= kEnt3DHasVelocity; }
    if (e.grounded.has_value()) {
      flags |= kEnt3DHasGrounded;
      if (*e.grounded) { flags |= kEnt3DGroundedVal; }
    }
    if (e.runtimeAge.has_value()) { flags |= kEnt3DHasRuntimeAge; }
    if (e.spawnTick.has_value()) { flags |= kEnt3DHasSpawnTick; }
    if (e.visualOverride.has_value()) { flags |= kEnt3DHasVisualOverride; }
    if (e.visual.has_value()) { flags |= kEnt3DHasVisual; }
    if (e.body.has_value()) { flags |= kEnt3DHasBody; }
    if (e.collider.has_value()) { flags |= kEnt3DHasCollider; }
    if (e.character.has_value()) {
      flags |= kEnt3DHasCharacter;
      if (e.character->motor.has_value()) { flags |= kEnt3DHasCharacterMotor; }
    }
    if (e.gameplay.has_value()) { flags |= kEnt3DHasGameplay; }
    if (e.camera3d.has_value()) { flags |= kEnt3DHasCamera3d; }
    if (e.animator3d.has_value()) { flags |= kEnt3DHasAnimator3d; }
    if (e.light3d.has_value()) { flags |= kEnt3DHasLight3d; }
    if (e.decal3d.has_value()) { flags |= kEnt3DHasDecal3d; }
    if (e.particles.has_value()) { flags |= kEnt3DHasParticles; }
    if (!e.props.empty()) { flags |= kEnt3DHasProps; }
    if (!e.assetIds.empty()) { flags |= kEnt3DHasAssetIds; }
    if (!e.behaviors.empty()) { flags |= kEnt3DHasBehaviors; }
    if (!e.prefabOverrides.empty()) { flags |= kEnt3DHasPrefabOverrides; }
    if (e.playerSpawn.has_value()) { flags |= kEnt3DHasPlayerSpawn; }
    if (e.replication.has_value()) { flags |= kEnt3DHasReplication; }

    const auto auxStart = static_cast<std::uint32_t>(aw.size());
    if (e.visual.has_value()) {
      if (const auto *prim = std::get_if<schema::NativeGameVisualPrimitive>(&*e.visual)) {
        aw.writeU8(0u);
        std::uint8_t shape = 0u;
        if (prim->shape == schema::NativeGameVisualPrimitiveShape::Sphere) { shape = 1u; }
        else if (prim->shape == schema::NativeGameVisualPrimitiveShape::Capsule) { shape = 2u; }
        aw.writeU8(shape);
        std::uint8_t opt = 0u;
        if (prim->material.has_value()) { opt |= 1u << 0u; }
        if (prim->castShadow.has_value()) {
          opt |= 1u << 1u;
          if (*prim->castShadow) { opt |= 1u << 2u; }
        }
        if (prim->receiveShadow.has_value()) {
          opt |= 1u << 3u;
          if (*prim->receiveShadow) { opt |= 1u << 4u; }
        }
        aw.writeU8(opt);
        aw.writeU8(static_cast<std::uint8_t>(bitsetToMask(prim->omittedFields_)));
        writeVec4(aw, prim->color, "prim.color");
        writeVec3(aw, prim->size, "prim.size");
        if (prim->material.has_value()) {
          const auto &m = *prim->material;
          aw.writeU32(strings.intern(m.color));
          aw.writeF64(m.metalness, "mat.metalness");
          aw.writeF64(m.roughness, "mat.roughness");
          aw.writeF64(m.opacity, "mat.opacity");
          aw.writeU32(strings.internOpt(m.emissive));
          std::uint8_t am = 0u;
          if (m.alphaMode == schema::NativeGameMaterial3DAlphaMode::Mask) { am = 1u; }
          else if (m.alphaMode == schema::NativeGameMaterial3DAlphaMode::Blend) { am = 2u; }
          aw.writeU8(am);
          aw.writeU8(static_cast<std::uint8_t>(bitsetToMask(m.omittedFields_)));
          aw.writeF64(m.alphaCutoff, "mat.alphaCutoff");
        }
      } else if (const auto *mod = std::get_if<schema::NativeFrameEntity3DVisualModel>(&*e.visual)) {
        aw.writeU8(1u);
        aw.writeU32(strings.intern(mod->assetId));
        std::uint16_t opt = 0u;
        if (mod->cameraRelative.has_value()) {
          opt |= 1u << 0u;
          if (*mod->cameraRelative) { opt |= 1u << 1u; }
        }
        if (mod->castShadow.has_value()) {
          opt |= 1u << 2u;
          if (*mod->castShadow) { opt |= 1u << 3u; }
        }
        if (mod->receiveShadow.has_value()) {
          opt |= 1u << 4u;
          if (*mod->receiveShadow) { opt |= 1u << 5u; }
        }
        if (mod->animation.has_value()) { opt |= 1u << 6u; }
        if (mod->animationTime.has_value()) { opt |= 1u << 7u; }
        if (mod->animationLoop.has_value()) {
          opt |= 1u << 8u;
          if (*mod->animationLoop) { opt |= 1u << 9u; }
        }
        aw.writeU16(opt);
        aw.writeU8(static_cast<std::uint8_t>(bitsetToMask(mod->omittedFields_)));
        if (mod->animation.has_value()) { aw.writeI64(*mod->animation); }
        if (mod->animationTime.has_value()) { aw.writeF64(*mod->animationTime, "mod.animTime"); }
      } else {
        throw Error("validation_error", "Unsupported 3D visual variant");
      }
    }
    if (e.body.has_value()) {
      std::uint8_t bt = 0u;
      if (e.body->type == schema::NativeGameBodyType::Dynamic) { bt = 1u; }
      else if (e.body->type == schema::NativeGameBodyType::Kinematic) { bt = 2u; }
      aw.writeU8(bt);
      aw.writeU8(static_cast<std::uint8_t>(bitsetToMask(e.body->omittedFields_)));
      aw.writeF64(e.body->mass, "body.mass");
      writeVec3(aw, e.body->velocity, "body.velocity");
    }
    if (e.collider.has_value()) {
      if (const auto *c0 = std::get_if<schema::NativeGameColliderOption0>(&*e.collider)) {
        aw.writeU8(0u);
        std::uint8_t sh = 0u;
        if (c0->shape == schema::NativeGameColliderOption0Shape::Sphere) { sh = 1u; }
        else if (c0->shape == schema::NativeGameColliderOption0Shape::Capsule) { sh = 2u; }
        aw.writeU8(sh);
        aw.writeU8(c0->sensor ? 1u : 0u);
        aw.writeU8(static_cast<std::uint8_t>(bitsetToMask(c0->omittedFields_)));
        writeVec3(aw, c0->halfExtents, "collider.halfExtents");
        aw.writeF64(c0->radius, "collider.radius");
        aw.writeF64(c0->halfHeight, "collider.halfHeight");
        aw.writeI64(c0->layer);
        aw.writeI64(c0->mask);
      } else if (const auto *c1 = std::get_if<schema::NativeGameColliderOption1>(&*e.collider)) {
        aw.writeU8(1u);
        aw.writeU8(c1->sensor ? 1u : 0u);
        aw.writeU8(static_cast<std::uint8_t>(bitsetToMask(c1->omittedFields_)));
        aw.writeI64(c1->layer);
        aw.writeI64(c1->mask);
        requireWithinBudget(c1->vertices.size(), 100000u, "collider.vertices");
        requireWithinBudget(c1->indices.size(), 300000u, "collider.indices");
        aw.writeU32(static_cast<std::uint32_t>(c1->vertices.size()));
        for (const auto &v : c1->vertices) { writeVec3(aw, v, "collider.vertex"); }
        aw.writeU32(static_cast<std::uint32_t>(c1->indices.size()));
        for (const auto idx : c1->indices) { aw.writeI64(idx); }
      } else {
        throw Error("validation_error", "Unsupported 3D collider variant");
      }
    }
    if (e.character.has_value()) {
      aw.writeU8(static_cast<std::uint8_t>(bitsetToMask(e.character->omittedFields_)));
      aw.writeF64(e.character->speed, "char.speed");
      aw.writeF64(e.character->jumpSpeed, "char.jumpSpeed");
      aw.writeF64(e.character->maxSlopeDegrees, "char.maxSlope");
      aw.writeF64(e.character->stepHeight, "char.stepHeight");
      if (e.character->motor.has_value()) {
        const auto &m = *e.character->motor;
        std::uint8_t mf = 0u;
        if (m.acceleration.has_value()) { mf |= 1u << 0u; }
        if (m.braking.has_value()) { mf |= 1u << 1u; }
        if (m.airControl.has_value()) { mf |= 1u << 2u; }
        if (m.maxSlopeDegrees.has_value()) { mf |= 1u << 3u; }
        if (m.inheritPlatformVelocity.has_value()) {
          mf |= 1u << 4u;
          if (*m.inheritPlatformVelocity) { mf |= 1u << 5u; }
        }
        aw.writeU8(mf);
        if (m.acceleration.has_value()) { aw.writeF64(*m.acceleration, "char.motor.accel"); }
        if (m.braking.has_value()) { aw.writeF64(*m.braking, "char.motor.braking"); }
        if (m.airControl.has_value()) { aw.writeF64(*m.airControl, "char.motor.airControl"); }
        if (m.maxSlopeDegrees.has_value()) { aw.writeF64(*m.maxSlopeDegrees, "char.motor.maxSlope"); }
      }
    }
    if (e.gameplay.has_value()) {
      writeGameplay(aw, *e.gameplay);
    }
    if (e.camera3d.has_value()) {
      aw.writeU32(strings.intern(e.camera3d->projection.kind));
      aw.writeU32(strings.intern(e.camera3d->behavior.kind));
      aw.writeU8(static_cast<std::uint8_t>(bitsetToMask(e.camera3d->projection.omittedFields_)));
      aw.writeU8(static_cast<std::uint8_t>(bitsetToMask(e.camera3d->behavior.omittedFields_)));
      aw.writeU8(static_cast<std::uint8_t>(bitsetToMask(e.camera3d->omittedFields_)));
      aw.writeF64(e.camera3d->projection.fov, "cam3d.fov");
      aw.writeF64(e.camera3d->projection.near, "cam3d.near");
      aw.writeF64(e.camera3d->projection.far, "cam3d.far");
    }
    if (e.animator3d.has_value()) {
      aw.writeU32(strings.intern(e.animator3d->initialClip));
      aw.writeU8(e.animator3d->loop ? 1u : 0u);
      aw.writeU8(static_cast<std::uint8_t>(bitsetToMask(e.animator3d->omittedFields_)));
      aw.writeF64(e.animator3d->playbackRate, "anim3d.rate");
      requireWithinBudget(e.animator3d->clips.size(), kMaxSubItems, "anim3d.clips");
      aw.writeU32(static_cast<std::uint32_t>(e.animator3d->clips.size()));
      for (const auto &[k, v] : e.animator3d->clips) {
        aw.writeU32(strings.intern(k));
        aw.writeU32(strings.intern(v));
      }
    }
    if (e.light3d.has_value()) {
      if (const auto *dl = std::get_if<schema::NativeGameLight3DDirectional>(&*e.light3d)) {
        aw.writeU8(0u);
        aw.writeU32(strings.intern(dl->color));
        aw.writeF64(dl->intensity, "light.intensity");
        std::uint8_t lf = dl->castShadow ? 3u : 1u;
        if (dl->shadowBias.has_value()) { lf |= 4u; }
        if (dl->shadowNormalBias.has_value()) { lf |= 8u; }
        aw.writeU8(lf);
        aw.writeU8(static_cast<std::uint8_t>(bitsetToMask(dl->omittedFields_)));
        if (dl->shadowBias.has_value()) { aw.writeF64(*dl->shadowBias, "light.bias"); }
        if (dl->shadowNormalBias.has_value()) { aw.writeF64(*dl->shadowNormalBias, "light.nbias"); }
      } else if (const auto *pl = std::get_if<schema::NativeGameLight3DPoint>(&*e.light3d)) {
        aw.writeU8(1u);
        aw.writeU32(strings.intern(pl->color));
        aw.writeF64(pl->intensity, "light.intensity");
        std::uint8_t lf = 0u;
        if (pl->castShadow.has_value()) {
          lf |= 1u;
          if (*pl->castShadow) { lf |= 2u; }
        }
        if (pl->shadowBias.has_value()) { lf |= 4u; }
        if (pl->shadowNormalBias.has_value()) { lf |= 8u; }
        aw.writeU8(lf);
        aw.writeU8(static_cast<std::uint8_t>(bitsetToMask(pl->omittedFields_)));
        aw.writeF64(pl->range, "light.range");
        aw.writeF64(pl->decay, "light.decay");
        if (pl->shadowBias.has_value()) { aw.writeF64(*pl->shadowBias, "light.bias"); }
        if (pl->shadowNormalBias.has_value()) { aw.writeF64(*pl->shadowNormalBias, "light.nbias"); }
      } else {
        throw Error("validation_error", "Unsupported 3D light variant");
      }
    }
    if (e.decal3d.has_value()) {
      aw.writeU32(strings.intern(e.decal3d->assetId));
      aw.writeU32(strings.intern(e.decal3d->receiverId));
      aw.writeF64(e.decal3d->size.x, "decal.sx");
      aw.writeF64(e.decal3d->size.y, "decal.sy");
      aw.writeF64(e.decal3d->size.z, "decal.sz");
      aw.writeF64(e.decal3d->opacity, "decal.opacity");
      aw.writeI64(e.decal3d->renderOrder);
      aw.writeU8(static_cast<std::uint8_t>(bitsetToMask(e.decal3d->omittedFields_)));
      aw.writeU8(static_cast<std::uint8_t>(bitsetToMask(e.decal3d->size.omittedFields_)));
    }
    if (e.particles.has_value()) {
      writeParticlesComponent(aw, strings, *e.particles);
    }
    if (!e.props.empty()) {
      writeOpaqueMap(aw, strings, e.props);
    }
    if (!e.assetIds.empty()) {
      writeStringVec(aw, strings, e.assetIds);
    }
    if (!e.behaviors.empty()) {
      writeBehaviors(aw, strings, e.behaviors);
    }
    if (!e.prefabOverrides.empty()) {
      requireWithinBudget(e.prefabOverrides.size(), kMaxSubItems, "prefabOverrides3d");
      aw.writeU32(static_cast<std::uint32_t>(e.prefabOverrides.size()));
      for (const auto &ov : e.prefabOverrides) {
        aw.writeU32(strings.intern(ov.entityId));
        std::uint8_t of = 0u;
        if (ov.name.has_value()) { of |= 1u << 0u; }
        if (ov.transform.has_value()) { of |= 1u << 1u; }
        if (ov.props.has_value()) { of |= 1u << 2u; }
        if (ov.behaviors.has_value()) { of |= 1u << 3u; }
        if (ov.assetIds.has_value()) { of |= 1u << 4u; }
        aw.writeU8(of);
        if (ov.name.has_value()) { aw.writeU32(strings.intern(*ov.name)); }
        if (ov.transform.has_value()) {
          aw.writeU8(static_cast<std::uint8_t>(bitsetToMask(ov.transform->omittedFields_)));
          writeVec3(aw, ov.transform->position, "ov.pos");
          writeVec4(aw, ov.transform->rotation, "ov.rot");
          writeVec3(aw, ov.transform->scale, "ov.scale");
        }
        if (ov.props.has_value()) { writeOpaqueMap(aw, strings, *ov.props); }
        if (ov.behaviors.has_value()) { writeBehaviors(aw, strings, *ov.behaviors); }
        if (ov.assetIds.has_value()) { writeStringVec(aw, strings, *ov.assetIds); }
      }
    }
    if (e.playerSpawn.has_value()) { writePlayerSpawn(aw, strings, *e.playerSpawn); }
    if (e.replication.has_value()) { writeReplication(aw, strings, *e.replication); }
    const auto auxLen = static_cast<std::uint32_t>(aw.size() - auxStart);

    const std::uint32_t omitted = bitsetToMask(e.omittedFields_) |
                                  (bitsetToMask(e.transform.omittedFields_) << 16u);
    ew.writeU32(strings.intern(e.id));
    ew.writeU32(strings.intern(e.name));
    ew.writeU32(strings.internOpt(e.parentId));
    ew.writeU32(strings.internOpt(e.prefabId));
    ew.writeU32(flags);
    ew.writeU32(omitted);
    writeVec3(ew, e.transform.position, "ent3d.pos");
    writeVec4(ew, e.transform.rotation, "ent3d.rot");
    writeVec3(ew, e.transform.scale, "ent3d.scale");
    writeVec3(ew, e.velocity.value_or(std::array<double, 3>{0.0, 0.0, 0.0}), "ent3d.vel");
    writeVec4(ew,
              e.visualOverride.has_value() ? e.visualOverride->rotation
                                           : std::array<double, 4>{0.0, 0.0, 0.0, 1.0},
              "ent3d.voRot");
    ew.writeI64(e.runtimeAge.value_or(0));
    ew.writeI64(e.spawnTick.value_or(0));
    ew.writeU32(auxStart);
    ew.writeU32(auxLen);
  }
}

void decodeEntities3D(ByteReader &entR, std::uint32_t count, const ByteReader &auxRoot,
                      const StringTableView &strings,
                      std::vector<schema::NativeFrameEntity3D> &entities) {
  entities.reserve(count);
  for (std::uint32_t i = 0; i < count; ++i) {
    schema::NativeFrameEntity3D e;
    e.id = strings.at(entR.readU32("ent3d.id"), "ent3d.id");
    e.name = strings.at(entR.readU32("ent3d.name"), "ent3d.name");
    e.parentId = strings.opt(entR.readU32("ent3d.parentId"), "ent3d.parentId");
    e.prefabId = strings.opt(entR.readU32("ent3d.prefabId"), "ent3d.prefabId");
    const std::uint32_t flags = entR.readU32("ent3d.flags");
    const std::uint32_t omitted = entR.readU32("ent3d.omitted");
    maskToBitset(omitted & 0xFFFFu, e.omittedFields_);
    maskToBitset((omitted >> 16u) & 0xFFFFu, e.transform.omittedFields_);
    e.transform.position = readVec3(entR, "ent3d.pos");
    e.transform.rotation = readVec4(entR, "ent3d.rot");
    e.transform.scale = readVec3(entR, "ent3d.scale");
    const auto vel = readVec3(entR, "ent3d.vel");
    const auto voRot = readVec4(entR, "ent3d.voRot");
    const std::int64_t runtimeAge = entR.readI64("ent3d.runtimeAge");
    const std::int64_t spawnTick = entR.readI64("ent3d.spawnTick");
    const std::uint32_t auxOff = entR.readU32("ent3d.auxOff");
    const std::uint32_t auxLen = entR.readU32("ent3d.auxLen");

    if ((flags & kEnt3DHasVelocity) != 0u) { e.velocity = vel; }
    if ((flags & kEnt3DHasGrounded) != 0u) { e.grounded = (flags & kEnt3DGroundedVal) != 0u; }
    if ((flags & kEnt3DHasRuntimeAge) != 0u) { e.runtimeAge = runtimeAge; }
    if ((flags & kEnt3DHasSpawnTick) != 0u) { e.spawnTick = spawnTick; }
    if ((flags & kEnt3DHasVisualOverride) != 0u) {
      schema::NativeGame3dVisualOverride vo;
      vo.rotation = voRot;
      e.visualOverride = vo;
    }

    ByteReader ar = auxRoot.subSlice(auxOff, auxLen, "ent3d.aux");
    if ((flags & kEnt3DHasVisual) != 0u) {
      const std::uint8_t vKind = ar.readU8("vis3d.kind");
      if (vKind == 0u) {
        schema::NativeGameVisualPrimitive prim;
        prim.kind = "primitive";
        const std::uint8_t sh = ar.readU8("prim.shape");
        if (sh == 0u) { prim.shape = schema::NativeGameVisualPrimitiveShape::Box; }
        else if (sh == 1u) { prim.shape = schema::NativeGameVisualPrimitiveShape::Sphere; }
        else if (sh == 2u) { prim.shape = schema::NativeGameVisualPrimitiveShape::Capsule; }
        else { throw Error("protocol_error", "Invalid primitive shape"); }
        const std::uint8_t opt = ar.readU8("prim.opt");
        maskToBitset(ar.readU8("prim.omitted"), prim.omittedFields_);
        prim.color = readVec4(ar, "prim.color");
        prim.size = readVec3(ar, "prim.size");
        if ((opt & (1u << 1u)) != 0u) { prim.castShadow = (opt & (1u << 2u)) != 0u; }
        if ((opt & (1u << 3u)) != 0u) { prim.receiveShadow = (opt & (1u << 4u)) != 0u; }
        if ((opt & (1u << 0u)) != 0u) {
          schema::NativeGameMaterial3D mat;
          mat.color = strings.at(ar.readU32("mat.color"), "mat.color");
          mat.metalness = ar.readF64("mat.metalness");
          mat.roughness = ar.readF64("mat.roughness");
          mat.opacity = ar.readF64("mat.opacity");
          mat.emissive = strings.opt(ar.readU32("mat.emissive"), "mat.emissive");
          const std::uint8_t am = ar.readU8("mat.alphaMode");
          if (am == 0u) { mat.alphaMode = schema::NativeGameMaterial3DAlphaMode::Opaque; }
          else if (am == 1u) { mat.alphaMode = schema::NativeGameMaterial3DAlphaMode::Mask; }
          else if (am == 2u) { mat.alphaMode = schema::NativeGameMaterial3DAlphaMode::Blend; }
          else { throw Error("protocol_error", "Invalid material alphaMode"); }
          maskToBitset(ar.readU8("mat.omitted"), mat.omittedFields_);
          mat.alphaCutoff = ar.readF64("mat.alphaCutoff");
          prim.material = std::move(mat);
        }
        e.visual = std::move(prim);
      } else if (vKind == 1u) {
        schema::NativeFrameEntity3DVisualModel mod;
        mod.kind = "model";
        mod.assetId = strings.at(ar.readU32("mod.assetId"), "mod.assetId");
        const std::uint16_t opt = ar.readU16("mod.opt");
        maskToBitset(ar.readU8("mod.omitted"), mod.omittedFields_);
        if ((opt & (1u << 0u)) != 0u) { mod.cameraRelative = (opt & (1u << 1u)) != 0u; }
        if ((opt & (1u << 2u)) != 0u) { mod.castShadow = (opt & (1u << 3u)) != 0u; }
        if ((opt & (1u << 4u)) != 0u) { mod.receiveShadow = (opt & (1u << 5u)) != 0u; }
        if ((opt & (1u << 6u)) != 0u) { mod.animation = ar.readI64("mod.anim"); }
        if ((opt & (1u << 7u)) != 0u) { mod.animationTime = ar.readF64("mod.animTime"); }
        if ((opt & (1u << 8u)) != 0u) { mod.animationLoop = (opt & (1u << 9u)) != 0u; }
        e.visual = std::move(mod);
      } else {
        throw Error("protocol_error", "Invalid 3D visual kind");
      }
    }
    if ((flags & kEnt3DHasBody) != 0u) {
      schema::NativeGameBody body;
      const std::uint8_t bt = ar.readU8("body.type");
      if (bt == 0u) { body.type = schema::NativeGameBodyType::Static; }
      else if (bt == 1u) { body.type = schema::NativeGameBodyType::Dynamic; }
      else if (bt == 2u) { body.type = schema::NativeGameBodyType::Kinematic; }
      else { throw Error("protocol_error", "Invalid 3D body type"); }
      maskToBitset(ar.readU8("body.omitted"), body.omittedFields_);
      body.mass = ar.readF64("body.mass");
      body.velocity = readVec3(ar, "body.velocity");
      e.body = body;
    }
    if ((flags & kEnt3DHasCollider) != 0u) {
      const std::uint8_t ck = ar.readU8("collider.variant");
      if (ck == 0u) {
        schema::NativeGameColliderOption0 c0;
        const std::uint8_t sh = ar.readU8("collider.shape");
        if (sh == 0u) { c0.shape = schema::NativeGameColliderOption0Shape::Box; }
        else if (sh == 1u) { c0.shape = schema::NativeGameColliderOption0Shape::Sphere; }
        else if (sh == 2u) { c0.shape = schema::NativeGameColliderOption0Shape::Capsule; }
        else { throw Error("protocol_error", "Invalid 3D collider shape"); }
        c0.sensor = ar.readU8("collider.sensor") != 0u;
        maskToBitset(ar.readU8("collider.omitted"), c0.omittedFields_);
        c0.halfExtents = readVec3(ar, "collider.halfExtents");
        c0.radius = ar.readF64("collider.radius");
        c0.halfHeight = ar.readF64("collider.halfHeight");
        c0.layer = ar.readI64("collider.layer");
        c0.mask = ar.readI64("collider.mask");
        e.collider = c0;
      } else if (ck == 1u) {
        schema::NativeGameColliderOption1 c1;
        c1.shape = "mesh";
        c1.sensor = ar.readU8("collider.sensor") != 0u;
        maskToBitset(ar.readU8("collider.omitted"), c1.omittedFields_);
        c1.layer = ar.readI64("collider.layer");
        c1.mask = ar.readI64("collider.mask");
        const std::uint32_t vc = ar.readU32("collider.vc");
        requireWithinBudget(vc, 100000u, "collider.vertices");
        c1.vertices.reserve(vc);
        for (std::uint32_t j = 0; j < vc; ++j) { c1.vertices.push_back(readVec3(ar, "collider.v")); }
        const std::uint32_t ic = ar.readU32("collider.ic");
        requireWithinBudget(ic, 300000u, "collider.indices");
        c1.indices.reserve(ic);
        for (std::uint32_t j = 0; j < ic; ++j) { c1.indices.push_back(ar.readI64("collider.i")); }
        e.collider = std::move(c1);
      } else {
        throw Error("protocol_error", "Invalid 3D collider variant");
      }
    }
    if ((flags & kEnt3DHasCharacter) != 0u) {
      schema::NativeGameCharacter ch;
      maskToBitset(ar.readU8("char.omitted"), ch.omittedFields_);
      ch.speed = ar.readF64("char.speed");
      ch.jumpSpeed = ar.readF64("char.jumpSpeed");
      ch.maxSlopeDegrees = ar.readF64("char.maxSlope");
      ch.stepHeight = ar.readF64("char.stepHeight");
      if ((flags & kEnt3DHasCharacterMotor) != 0u) {
        schema::NativeGameCharacterMotor m;
        const std::uint8_t mf = ar.readU8("char.motor.flags");
        if ((mf & (1u << 0u)) != 0u) { m.acceleration = ar.readF64("char.motor.accel"); }
        if ((mf & (1u << 1u)) != 0u) { m.braking = ar.readF64("char.motor.braking"); }
        if ((mf & (1u << 2u)) != 0u) { m.airControl = ar.readF64("char.motor.airControl"); }
        if ((mf & (1u << 3u)) != 0u) { m.maxSlopeDegrees = ar.readF64("char.motor.maxSlope"); }
        if ((mf & (1u << 4u)) != 0u) { m.inheritPlatformVelocity = (mf & (1u << 5u)) != 0u; }
        ch.motor = m;
      }
      e.character = ch;
    }
    if ((flags & kEnt3DHasGameplay) != 0u) {
      e.gameplay = readGameplay(ar);
    }
    if ((flags & kEnt3DHasCamera3d) != 0u) {
      schema::NativeGameCamera3D c;
      c.projection.kind = strings.at(ar.readU32("cam3d.pkind"), "cam3d.pkind");
      c.behavior.kind = strings.at(ar.readU32("cam3d.bkind"), "cam3d.bkind");
      maskToBitset(ar.readU8("cam3d.pomit"), c.projection.omittedFields_);
      maskToBitset(ar.readU8("cam3d.bomit"), c.behavior.omittedFields_);
      maskToBitset(ar.readU8("cam3d.omit"), c.omittedFields_);
      c.projection.fov = ar.readF64("cam3d.fov");
      c.projection.near = ar.readF64("cam3d.near");
      c.projection.far = ar.readF64("cam3d.far");
      e.camera3d = std::move(c);
    }
    if ((flags & kEnt3DHasAnimator3d) != 0u) {
      schema::NativeGameAnimator3D an;
      an.initialClip = strings.at(ar.readU32("anim3d.init"), "anim3d.init");
      an.loop = ar.readU8("anim3d.loop") != 0u;
      maskToBitset(ar.readU8("anim3d.omit"), an.omittedFields_);
      an.playbackRate = ar.readF64("anim3d.rate");
      const std::uint32_t cc = ar.readU32("anim3d.cc");
      requireWithinBudget(cc, kMaxSubItems, "anim3d.clips");
      for (std::uint32_t j = 0; j < cc; ++j) {
        std::string k = strings.at(ar.readU32("anim3d.k"), "anim3d.k");
        std::string v = strings.at(ar.readU32("anim3d.v"), "anim3d.v");
        an.clips.emplace(std::move(k), std::move(v));
      }
      e.animator3d = std::move(an);
    }
    if ((flags & kEnt3DHasLight3d) != 0u) {
      const std::uint8_t lk = ar.readU8("light.kind");
      const std::string color = strings.at(ar.readU32("light.color"), "light.color");
      const double intensity = ar.readF64("light.intensity");
      const std::uint8_t lf = ar.readU8("light.flags");
      const std::uint8_t lom = ar.readU8("light.omit");
      if (lk == 0u) {
        schema::NativeGameLight3DDirectional dl;
        dl.kind = "directional";
        dl.color = color;
        dl.intensity = intensity;
        dl.castShadow = (lf & 2u) != 0u;
        maskToBitset(lom, dl.omittedFields_);
        if ((lf & 4u) != 0u) { dl.shadowBias = ar.readF64("light.bias"); }
        if ((lf & 8u) != 0u) { dl.shadowNormalBias = ar.readF64("light.nbias"); }
        e.light3d = std::move(dl);
      } else if (lk == 1u) {
        schema::NativeGameLight3DPoint pl;
        pl.kind = "point";
        pl.color = color;
        pl.intensity = intensity;
        if ((lf & 1u) != 0u) { pl.castShadow = (lf & 2u) != 0u; }
        maskToBitset(lom, pl.omittedFields_);
        pl.range = ar.readF64("light.range");
        pl.decay = ar.readF64("light.decay");
        if ((lf & 4u) != 0u) { pl.shadowBias = ar.readF64("light.bias"); }
        if ((lf & 8u) != 0u) { pl.shadowNormalBias = ar.readF64("light.nbias"); }
        e.light3d = std::move(pl);
      } else {
        throw Error("protocol_error", "Invalid 3D light kind");
      }
    }
    if ((flags & kEnt3DHasDecal3d) != 0u) {
      schema::NativeGameDecal3D d;
      d.assetId = strings.at(ar.readU32("decal.assetId"), "decal.assetId");
      d.receiverId = strings.at(ar.readU32("decal.receiverId"), "decal.receiverId");
      d.size.x = ar.readF64("decal.sx");
      d.size.y = ar.readF64("decal.sy");
      d.size.z = ar.readF64("decal.sz");
      d.opacity = ar.readF64("decal.opacity");
      d.renderOrder = ar.readI64("decal.order");
      maskToBitset(ar.readU8("decal.omit"), d.omittedFields_);
      maskToBitset(ar.readU8("decal.somit"), d.size.omittedFields_);
      e.decal3d = std::move(d);
    }
    if ((flags & kEnt3DHasParticles) != 0u) {
      e.particles = readParticlesComponent(ar, strings);
    }
    if ((flags & kEnt3DHasProps) != 0u) {
      e.props = readOpaqueMap(ar, strings);
    }
    if ((flags & kEnt3DHasAssetIds) != 0u) {
      e.assetIds = readStringVec(ar, strings);
    }
    if ((flags & kEnt3DHasBehaviors) != 0u) {
      e.behaviors = readBehaviors(ar, strings);
    }
    if ((flags & kEnt3DHasPrefabOverrides) != 0u) {
      const std::uint32_t oc = ar.readU32("ov3d.count");
      requireWithinBudget(oc, kMaxSubItems, "prefabOverrides3d");
      e.prefabOverrides.reserve(oc);
      for (std::uint32_t j = 0; j < oc; ++j) {
        schema::NativeGamePrefabOverride ov;
        ov.entityId = strings.at(ar.readU32("ov.entityId"), "ov.entityId");
        const std::uint8_t of = ar.readU8("ov.flags");
        if ((of & (1u << 0u)) != 0u) { ov.name = strings.at(ar.readU32("ov.name"), "ov.name"); }
        if ((of & (1u << 1u)) != 0u) {
          schema::NativeGameTransform tr;
          maskToBitset(ar.readU8("ov.trOmit"), tr.omittedFields_);
          tr.position = readVec3(ar, "ov.pos");
          tr.rotation = readVec4(ar, "ov.rot");
          tr.scale = readVec3(ar, "ov.scale");
          ov.transform = tr;
        }
        if ((of & (1u << 2u)) != 0u) { ov.props = readOpaqueMap(ar, strings); }
        if ((of & (1u << 3u)) != 0u) { ov.behaviors = readBehaviors(ar, strings); }
        if ((of & (1u << 4u)) != 0u) { ov.assetIds = readStringVec(ar, strings); }
        e.prefabOverrides.push_back(std::move(ov));
      }
    }
    if ((flags & kEnt3DHasPlayerSpawn) != 0u) { e.playerSpawn = readPlayerSpawn(ar, strings); }
    if ((flags & kEnt3DHasReplication) != 0u) { e.replication = readReplication(ar, strings); }
    if (ar.remaining() != 0u) {
      throw Error("protocol_error", "Trailing bytes in binary 3D entity aux slice");
    }
    entities.push_back(std::move(e));
  }
}

void encodeParticles3D(const std::vector<schema::NativeGameParticleSample> &particles,
                       StringTableBuilder &strings, std::vector<std::uint8_t> &buf) {
  requireWithinBudget(particles.size(), kMaxParticles, "particles");
  ByteWriter w(buf);
  w.reserve(particles.size() * kStrideParticle3D);
  for (const auto &p : particles) {
    w.writeU32(strings.intern(p.entityId));
    w.writeU32(strings.intern(p.emitterId));
    writeVec3(w, p.position, "part.pos");
    writeVec3(w, p.velocity, "part.vel");
    writeVec3(w, p.color, "part.color");
    w.writeF64(p.opacity, "part.opacity");
    w.writeF64(p.life, "part.life");
    w.writeF64(p.size, "part.size");
    w.writeF64(p.rotation, "part.rotation");
    w.writeF64(p.age, "part.age");
    w.writeF64(p.lifetime, "part.lifetime");
    w.writeF64(p.softness, "part.softness");
    double rLen = 1.0;
    double rSpeed = 0.1;
    std::uint32_t rShape = kBinaryNoString;
    std::uint32_t rAlign = kBinaryNoString;
    std::uint8_t rKind = 0u;
    if (const auto *st = std::get_if<schema::NativeGameParticleRenderStretched>(&p.render)) {
      rKind = 1u;
      rLen = st->length;
      rSpeed = st->speedScale;
    } else if (const auto *ms = std::get_if<schema::NativeGameParticleRenderMesh>(&p.render)) {
      rKind = 2u;
      rShape = strings.intern(ms->shape);
      rAlign = strings.intern(ms->align);
    }
    w.writeF64(rLen, "part.rLen");
    w.writeF64(rSpeed, "part.rSpeed");
    w.writeU32(rShape);
    w.writeU32(rAlign);
    w.writeU8(p.blend == schema::NativeGameParticleSampleBlend::Additive ? 1u : 0u);
    w.writeU8(p.unlit ? 1u : 0u);
    w.writeU8(rKind);
    w.writeU8(0u);
    w.writeU32(0u);
  }
}

void decodeParticles3D(ByteReader &r, std::uint32_t count, const StringTableView &strings,
                       std::vector<schema::NativeGameParticleSample> &particles) {
  particles.reserve(count);
  for (std::uint32_t i = 0; i < count; ++i) {
    schema::NativeGameParticleSample p;
    p.entityId = strings.at(r.readU32("part.entityId"), "part.entityId");
    p.emitterId = strings.at(r.readU32("part.emitterId"), "part.emitterId");
    p.position = readVec3(r, "part.pos");
    p.velocity = readVec3(r, "part.vel");
    p.color = readVec3(r, "part.color");
    p.opacity = r.readF64("part.opacity");
    p.life = r.readF64("part.life");
    p.size = r.readF64("part.size");
    p.rotation = r.readF64("part.rotation");
    p.age = r.readF64("part.age");
    p.lifetime = r.readF64("part.lifetime");
    p.softness = r.readF64("part.softness");
    const double rLen = r.readF64("part.rLen");
    const double rSpeed = r.readF64("part.rSpeed");
    const std::uint32_t rShape = r.readU32("part.rShape");
    const std::uint32_t rAlign = r.readU32("part.rAlign");
    const std::uint8_t blend = r.readU8("part.blend");
    const std::uint8_t unlit = r.readU8("part.unlit");
    const std::uint8_t rKind = r.readU8("part.rKind");
    (void)r.readU8("part.pad");
    (void)r.readU32("part.pad2");
    if (blend > 1u) { throw Error("protocol_error", "Invalid particle blend mode"); }
    p.blend = blend == 1u ? schema::NativeGameParticleSampleBlend::Additive
                          : schema::NativeGameParticleSampleBlend::Normal;
    p.unlit = unlit != 0u;
    if (rKind == 0u) {
      schema::NativeGameParticleRenderBillboard b;
      b.kind = "billboard";
      p.render = b;
    } else if (rKind == 1u) {
      schema::NativeGameParticleRenderStretched s;
      s.kind = "stretched";
      s.length = rLen;
      s.speedScale = rSpeed;
      p.render = s;
    } else if (rKind == 2u) {
      schema::NativeGameParticleRenderMesh m;
      m.kind = "mesh";
      m.shape = strings.at(rShape, "part.shape");
      m.align = strings.at(rAlign, "part.align");
      p.render = std::move(m);
    } else {
      throw Error("protocol_error", "Invalid particle render kind");
    }
    particles.push_back(std::move(p));
  }
}

// --- 2D Entities encoding & decoding ---

void encodeEntities2D(const std::vector<schema::NativeFrameEntity2D> &entities,
                      StringTableBuilder &strings,
                      std::vector<std::uint8_t> &entBuf,
                      std::vector<std::uint8_t> &auxBuf) {
  requireWithinBudget(entities.size(), kMaxEntities, "entities2d");
  ByteWriter ew(entBuf);
  ByteWriter aw(auxBuf);
  ew.reserve(entities.size() * kStrideEntity2D);
  for (const auto &e : entities) {
    std::uint32_t flags = 0;
    if (e.velocity.has_value()) { flags |= kEnt2DHasVelocity; }
    if (e.touching.has_value()) {
      flags |= kEnt2DHasTouching;
      if (e.touching->up) { flags |= kEnt2DTouchUp; }
      if (e.touching->down) { flags |= kEnt2DTouchDown; }
      if (e.touching->left) { flags |= kEnt2DTouchLeft; }
      if (e.touching->right) { flags |= kEnt2DTouchRight; }
    }
    if (e.grounded.has_value()) {
      flags |= kEnt2DHasGrounded;
      if (*e.grounded) { flags |= kEnt2DGroundedVal; }
    }
    if (e.runtimeAge.has_value()) { flags |= kEnt2DHasRuntimeAge; }
    if (e.spawnTick.has_value()) { flags |= kEnt2DHasSpawnTick; }
    if (e.animation.has_value()) { flags |= kEnt2DHasAnimation; }
    if (e.animationTick.has_value()) { flags |= kEnt2DHasAnimationTick; }
    if (e.visualOverride.has_value()) { flags |= kEnt2DHasVisualOverride; }
    if (e.body2d.has_value()) { flags |= kEnt2DHasBody2d; }
    if (e.collider2d.has_value()) { flags |= kEnt2DHasCollider2d; }
    if (e.sprite.has_value()) { flags |= kEnt2DHasSprite; }
    if (e.animator.has_value()) { flags |= kEnt2DHasAnimator; }
    if (e.tilemap.has_value()) { flags |= kEnt2DHasTilemap; }
    if (e.camera2d.has_value()) { flags |= kEnt2DHasCamera2d; }
    if (e.light2d.has_value()) { flags |= kEnt2DHasLight2d; }
    if (e.gameplay.has_value()) { flags |= kEnt2DHasGameplay; }
    if (!e.props.empty()) { flags |= kEnt2DHasProps; }
    if (!e.assetIds.empty()) { flags |= kEnt2DHasAssetIds; }
    if (!e.behaviors.empty()) { flags |= kEnt2DHasBehaviors; }
    if (!e.prefabOverrides.empty()) { flags |= kEnt2DHasPrefabOverrides; }
    if (e.playerSpawn.has_value()) { flags |= kEnt2DHasPlayerSpawn; }
    if (e.replication.has_value()) { flags |= kEnt2DHasReplication; }

    const auto auxStart = static_cast<std::uint32_t>(aw.size());
    if (e.visualOverride.has_value()) {
      const auto &vo = *e.visualOverride;
      std::uint8_t vf = 0u;
      if (vo.frame.has_value()) { vf |= 1u << 0u; }
      if (vo.tint.has_value()) { vf |= 1u << 1u; }
      if (vo.opacity.has_value()) { vf |= 1u << 2u; }
      if (vo.flipX.has_value()) {
        vf |= 1u << 3u;
        if (*vo.flipX) { vf |= 1u << 4u; }
      }
      if (vo.rotation.has_value()) { vf |= 1u << 5u; }
      if (vo.scaleX.has_value()) { vf |= 1u << 6u; }
      if (vo.scaleY.has_value()) { vf |= 1u << 7u; }
      aw.writeU8(vf);
      if (vo.frame.has_value()) { writeSpriteFrame(aw, *vo.frame); }
      if (vo.tint.has_value()) { aw.writeU32(strings.intern(*vo.tint)); }
      if (vo.opacity.has_value()) { aw.writeF64(*vo.opacity, "vo2d.opacity"); }
      if (vo.rotation.has_value()) { aw.writeF64(*vo.rotation, "vo2d.rotation"); }
      if (vo.scaleX.has_value()) { aw.writeF64(*vo.scaleX, "vo2d.scaleX"); }
      if (vo.scaleY.has_value()) { aw.writeF64(*vo.scaleY, "vo2d.scaleY"); }
    }
    if (e.body2d.has_value()) {
      aw.writeU8(e.body2d->type == schema::NativeGame2dEntityBody2dType::Kinematic ? 1u : 0u);
      aw.writeU8(e.body2d->gravityScale.has_value() ? 1u : 0u);
      aw.writeU8(static_cast<std::uint8_t>(bitsetToMask(e.body2d->omittedFields_)));
      aw.writeF64(e.body2d->velocity.x, "body2d.vx");
      aw.writeF64(e.body2d->velocity.y, "body2d.vy");
      if (e.body2d->gravityScale.has_value()) { aw.writeF64(*e.body2d->gravityScale, "body2d.gs"); }
    }
    if (e.collider2d.has_value()) {
      aw.writeF64(e.collider2d->width, "col2d.w");
      aw.writeF64(e.collider2d->height, "col2d.h");
      std::uint8_t cf = e.collider2d->sensor ? 1u : 0u;
      if (e.collider2d->oneWay.has_value()) {
        cf |= 2u;
        if (*e.collider2d->oneWay) { cf |= 4u; }
      }
      aw.writeU8(cf);
      aw.writeU8(static_cast<std::uint8_t>(bitsetToMask(e.collider2d->omittedFields_)));
      aw.writeI64(e.collider2d->category);
      aw.writeI64(e.collider2d->mask);
    }
    if (e.sprite.has_value()) {
      const auto &sp = *e.sprite;
      aw.writeU32(strings.intern(sp.assetId));
      aw.writeF64(sp.width, "sp.w");
      aw.writeF64(sp.height, "sp.h");
      aw.writeI64(sp.layer);
      std::uint16_t sf = 0u;
      if (sp.frame.has_value()) { sf |= 1u << 0u; }
      if (sp.tint.has_value()) { sf |= 1u << 1u; }
      if (sp.opacity.has_value()) { sf |= 1u << 2u; }
      if (sp.blend.has_value()) {
        sf |= 1u << 3u;
        if (*sp.blend == schema::NativeGame2dEntitySpriteBlend::Additive) { sf |= 1u << 4u; }
      }
      if (sp.unlit.has_value()) {
        sf |= 1u << 5u;
        if (*sp.unlit) { sf |= 1u << 6u; }
      }
      if (sp.flipX.has_value()) {
        sf |= 1u << 7u;
        if (*sp.flipX) { sf |= 1u << 8u; }
      }
      if (sp.faceMotion.has_value()) {
        sf |= 1u << 9u;
        if (*sp.faceMotion == schema::NativeGame2dEntitySpriteFaceMotion::Right) { sf |= 1u << 10u; }
      }
      aw.writeU16(sf);
      aw.writeU8(static_cast<std::uint8_t>(bitsetToMask(sp.omittedFields_)));
      if (sp.frame.has_value()) { writeSpriteFrame(aw, *sp.frame); }
      if (sp.tint.has_value()) { aw.writeU32(strings.intern(*sp.tint)); }
      if (sp.opacity.has_value()) { aw.writeF64(*sp.opacity, "sp.opacity"); }
    }
    if (e.animator.has_value()) {
      const auto &an = *e.animator;
      aw.writeI64(an.ticksPerFrame);
      std::uint8_t af = an.loop ? 1u : 0u;
      if (an.clips.has_value()) { af |= 2u; }
      aw.writeU8(af);
      aw.writeU8(static_cast<std::uint8_t>(bitsetToMask(an.omittedFields_)));
      requireWithinBudget(an.frames.size(), kMaxSubItems, "anim2d.frames");
      aw.writeU32(static_cast<std::uint32_t>(an.frames.size()));
      for (const auto &fr : an.frames) { writeSpriteFrame(aw, fr); }
      if (an.clips.has_value()) {
        requireWithinBudget(an.clips->size(), kMaxSubItems, "anim2d.clips");
        aw.writeU32(static_cast<std::uint32_t>(an.clips->size()));
        for (const auto &[cn, cv] : *an.clips) {
          aw.writeU32(strings.intern(cn));
          aw.writeI64(cv.ticksPerFrame);
          aw.writeU8(cv.loop ? 1u : 0u);
          requireWithinBudget(cv.frames.size(), kMaxSubItems, "anim2d.clipFrames");
          aw.writeU32(static_cast<std::uint32_t>(cv.frames.size()));
          for (const auto &fr : cv.frames) { writeSpriteFrame(aw, fr); }
        }
      }
    }
    if (e.tilemap.has_value()) {
      const auto &tm = *e.tilemap;
      aw.writeU32(strings.intern(tm.assetId));
      aw.writeI64(tm.layer);
      std::uint8_t tf = 0u;
      if (tm.solid.has_value()) {
        tf |= 1u;
        if (*tm.solid) { tf |= 2u; }
      }
      if (tm.category.has_value()) { tf |= 4u; }
      if (tm.mask.has_value()) { tf |= 8u; }
      aw.writeU8(tf);
      aw.writeU8(static_cast<std::uint8_t>(bitsetToMask(tm.omittedFields_)));
      if (tm.category.has_value()) { aw.writeI64(*tm.category); }
      if (tm.mask.has_value()) { aw.writeI64(*tm.mask); }
      requireWithinBudget(tm.tiles.size(), kMaxSubItems, "tilemap.tiles");
      aw.writeU32(static_cast<std::uint32_t>(tm.tiles.size()));
      for (const auto &t : tm.tiles) {
        aw.writeF64(t.x, "tile.x");
        aw.writeF64(t.y, "tile.y");
        aw.writeF64(t.width, "tile.w");
        aw.writeF64(t.height, "tile.h");
        std::uint8_t itf = 0u;
        if (t.frame.has_value()) { itf |= 1u; }
        if (t.solid.has_value()) {
          itf |= 2u;
          if (*t.solid) { itf |= 4u; }
        }
        if (t.oneWay.has_value()) {
          itf |= 8u;
          if (*t.oneWay) { itf |= 16u; }
        }
        aw.writeU8(itf);
        if (t.frame.has_value()) { writeSpriteFrame(aw, *t.frame); }
      }
    }
    if (e.camera2d.has_value()) {
      aw.writeF64(e.camera2d->zoom, "cam2d.zoom");
      aw.writeF64(e.camera2d->width, "cam2d.w");
      aw.writeF64(e.camera2d->height, "cam2d.h");
      aw.writeU8(static_cast<std::uint8_t>(bitsetToMask(e.camera2d->omittedFields_)));
    }
    if (e.light2d.has_value()) {
      aw.writeU32(strings.intern(e.light2d->color));
      aw.writeF64(e.light2d->intensity, "l2d.int");
      aw.writeF64(e.light2d->radius, "l2d.rad");
      aw.writeF64(e.light2d->falloff, "l2d.fall");
      aw.writeU8(e.light2d->offset.has_value() ? 1u : 0u);
      aw.writeU8(static_cast<std::uint8_t>(bitsetToMask(e.light2d->omittedFields_)));
      if (e.light2d->offset.has_value()) {
        aw.writeF64(e.light2d->offset->x, "l2d.ox");
        aw.writeF64(e.light2d->offset->y, "l2d.oy");
      }
    }
    if (e.gameplay.has_value()) { writeGameplay(aw, *e.gameplay); }
    if (!e.props.empty()) { writeOpaqueMap(aw, strings, e.props); }
    if (!e.assetIds.empty()) { writeStringVec(aw, strings, e.assetIds); }
    if (!e.behaviors.empty()) { writeBehaviors(aw, strings, e.behaviors); }
    if (!e.prefabOverrides.empty()) {
      requireWithinBudget(e.prefabOverrides.size(), kMaxSubItems, "prefabOverrides2d");
      aw.writeU32(static_cast<std::uint32_t>(e.prefabOverrides.size()));
      for (const auto &ov : e.prefabOverrides) {
        aw.writeU32(strings.intern(ov.entityId));
        std::uint8_t of = 0u;
        if (ov.name.has_value()) { of |= 1u << 0u; }
        if (ov.transform.has_value()) { of |= 1u << 1u; }
        if (ov.props.has_value()) { of |= 1u << 2u; }
        if (ov.behaviors.has_value()) { of |= 1u << 3u; }
        if (ov.assetIds.has_value()) { of |= 1u << 4u; }
        aw.writeU8(of);
        if (ov.name.has_value()) { aw.writeU32(strings.intern(*ov.name)); }
        if (ov.transform.has_value()) {
          aw.writeU8(static_cast<std::uint8_t>(bitsetToMask(ov.transform->omittedFields_)));
          aw.writeF64(ov.transform->x, "ov2d.x");
          aw.writeF64(ov.transform->y, "ov2d.y");
          aw.writeF64(ov.transform->rotation, "ov2d.r");
          aw.writeF64(ov.transform->scaleX, "ov2d.sx");
          aw.writeF64(ov.transform->scaleY, "ov2d.sy");
        }
        if (ov.props.has_value()) { writeOpaqueMap(aw, strings, *ov.props); }
        if (ov.behaviors.has_value()) { writeBehaviors(aw, strings, *ov.behaviors); }
        if (ov.assetIds.has_value()) { writeStringVec(aw, strings, *ov.assetIds); }
      }
    }
    if (e.playerSpawn.has_value()) { writePlayerSpawn(aw, strings, *e.playerSpawn); }
    if (e.replication.has_value()) { writeReplication(aw, strings, *e.replication); }
    const auto auxLen = static_cast<std::uint32_t>(aw.size() - auxStart);

    const std::uint32_t omitted = bitsetToMask(e.omittedFields_) |
                                  (bitsetToMask(e.transform.omittedFields_) << 16u);
    ew.writeU32(strings.intern(e.id));
    ew.writeU32(strings.intern(e.name));
    ew.writeU32(strings.internOpt(e.parentId));
    ew.writeU32(strings.internOpt(e.prefabId));
    ew.writeU32(flags);
    ew.writeU32(omitted);
    ew.writeF64(e.transform.x, "ent2d.x");
    ew.writeF64(e.transform.y, "ent2d.y");
    ew.writeF64(e.transform.rotation, "ent2d.r");
    ew.writeF64(e.transform.scaleX, "ent2d.sx");
    ew.writeF64(e.transform.scaleY, "ent2d.sy");
    ew.writeF64(e.velocity.has_value() ? e.velocity->x : 0.0, "ent2d.vx");
    ew.writeF64(e.velocity.has_value() ? e.velocity->y : 0.0, "ent2d.vy");
    ew.writeI64(e.runtimeAge.value_or(0));
    ew.writeI64(e.spawnTick.value_or(0));
    ew.writeI64(e.animationTick.value_or(0));
    ew.writeU32(strings.internOpt(e.animation));
    ew.writeU32(auxStart);
    ew.writeU32(auxLen);
    ew.writeU32(0u);
  }
}

void decodeEntities2D(ByteReader &entR, std::uint32_t count, const ByteReader &auxRoot,
                      const StringTableView &strings,
                      std::vector<schema::NativeFrameEntity2D> &entities) {
  entities.reserve(count);
  for (std::uint32_t i = 0; i < count; ++i) {
    schema::NativeFrameEntity2D e;
    e.id = strings.at(entR.readU32("ent2d.id"), "ent2d.id");
    e.name = strings.at(entR.readU32("ent2d.name"), "ent2d.name");
    e.parentId = strings.opt(entR.readU32("ent2d.parentId"), "ent2d.parentId");
    e.prefabId = strings.opt(entR.readU32("ent2d.prefabId"), "ent2d.prefabId");
    const std::uint32_t flags = entR.readU32("ent2d.flags");
    const std::uint32_t omitted = entR.readU32("ent2d.omitted");
    maskToBitset(omitted & 0xFFFFu, e.omittedFields_);
    maskToBitset((omitted >> 16u) & 0xFFFFu, e.transform.omittedFields_);
    e.transform.x = entR.readF64("ent2d.x");
    e.transform.y = entR.readF64("ent2d.y");
    e.transform.rotation = entR.readF64("ent2d.r");
    e.transform.scaleX = entR.readF64("ent2d.sx");
    e.transform.scaleY = entR.readF64("ent2d.sy");
    const double vx = entR.readF64("ent2d.vx");
    const double vy = entR.readF64("ent2d.vy");
    const std::int64_t runtimeAge = entR.readI64("ent2d.runtimeAge");
    const std::int64_t spawnTick = entR.readI64("ent2d.spawnTick");
    const std::int64_t animTick = entR.readI64("ent2d.animTick");
    const std::uint32_t animIdx = entR.readU32("ent2d.anim");
    const std::uint32_t auxOff = entR.readU32("ent2d.auxOff");
    const std::uint32_t auxLen = entR.readU32("ent2d.auxLen");
    (void)entR.readU32("ent2d.pad");

    if ((flags & kEnt2DHasVelocity) != 0u) {
      schema::NativeGame2dVector v;
      v.x = vx;
      v.y = vy;
      e.velocity = v;
    }
    if ((flags & kEnt2DHasTouching) != 0u) {
      schema::NativeFrameEntity2DTouching t;
      t.up = (flags & kEnt2DTouchUp) != 0u;
      t.down = (flags & kEnt2DTouchDown) != 0u;
      t.left = (flags & kEnt2DTouchLeft) != 0u;
      t.right = (flags & kEnt2DTouchRight) != 0u;
      e.touching = t;
    }
    if ((flags & kEnt2DHasGrounded) != 0u) { e.grounded = (flags & kEnt2DGroundedVal) != 0u; }
    if ((flags & kEnt2DHasRuntimeAge) != 0u) { e.runtimeAge = runtimeAge; }
    if ((flags & kEnt2DHasSpawnTick) != 0u) { e.spawnTick = spawnTick; }
    if ((flags & kEnt2DHasAnimation) != 0u) { e.animation = strings.at(animIdx, "ent2d.anim"); }
    if ((flags & kEnt2DHasAnimationTick) != 0u) { e.animationTick = animTick; }

    ByteReader ar = auxRoot.subSlice(auxOff, auxLen, "ent2d.aux");
    if ((flags & kEnt2DHasVisualOverride) != 0u) {
      schema::NativeGame2dVisualOverride vo;
      const std::uint8_t vf = ar.readU8("vo2d.flags");
      if ((vf & (1u << 0u)) != 0u) { vo.frame = readSpriteFrame(ar); }
      if ((vf & (1u << 1u)) != 0u) { vo.tint = strings.at(ar.readU32("vo2d.tint"), "vo2d.tint"); }
      if ((vf & (1u << 2u)) != 0u) { vo.opacity = ar.readF64("vo2d.opacity"); }
      if ((vf & (1u << 3u)) != 0u) { vo.flipX = (vf & (1u << 4u)) != 0u; }
      if ((vf & (1u << 5u)) != 0u) { vo.rotation = ar.readF64("vo2d.rotation"); }
      if ((vf & (1u << 6u)) != 0u) { vo.scaleX = ar.readF64("vo2d.scaleX"); }
      if ((vf & (1u << 7u)) != 0u) { vo.scaleY = ar.readF64("vo2d.scaleY"); }
      e.visualOverride = std::move(vo);
    }
    if ((flags & kEnt2DHasBody2d) != 0u) {
      schema::NativeGame2dEntityBody2d b;
      const std::uint8_t bt = ar.readU8("body2d.type");
      if (bt > 1u) { throw Error("protocol_error", "Invalid 2D body type"); }
      b.type = bt == 1u ? schema::NativeGame2dEntityBody2dType::Kinematic
                        : schema::NativeGame2dEntityBody2dType::Static;
      const std::uint8_t bf = ar.readU8("body2d.flags");
      maskToBitset(ar.readU8("body2d.omit"), b.omittedFields_);
      b.velocity.x = ar.readF64("body2d.vx");
      b.velocity.y = ar.readF64("body2d.vy");
      if ((bf & 1u) != 0u) { b.gravityScale = ar.readF64("body2d.gs"); }
      e.body2d = b;
    }
    if ((flags & kEnt2DHasCollider2d) != 0u) {
      schema::NativeGame2dEntityCollider2d c;
      c.width = ar.readF64("col2d.w");
      c.height = ar.readF64("col2d.h");
      const std::uint8_t cf = ar.readU8("col2d.flags");
      c.sensor = (cf & 1u) != 0u;
      if ((cf & 2u) != 0u) { c.oneWay = (cf & 4u) != 0u; }
      maskToBitset(ar.readU8("col2d.omit"), c.omittedFields_);
      c.category = ar.readI64("col2d.cat");
      c.mask = ar.readI64("col2d.mask");
      e.collider2d = c;
    }
    if ((flags & kEnt2DHasSprite) != 0u) {
      schema::NativeGame2dEntitySprite sp;
      sp.assetId = strings.at(ar.readU32("sp.assetId"), "sp.assetId");
      sp.width = ar.readF64("sp.w");
      sp.height = ar.readF64("sp.h");
      sp.layer = ar.readI64("sp.layer");
      const std::uint16_t sf = ar.readU16("sp.flags");
      maskToBitset(ar.readU8("sp.omit"), sp.omittedFields_);
      if ((sf & (1u << 0u)) != 0u) { sp.frame = readSpriteFrame(ar); }
      if ((sf & (1u << 1u)) != 0u) { sp.tint = strings.at(ar.readU32("sp.tint"), "sp.tint"); }
      if ((sf & (1u << 2u)) != 0u) { sp.opacity = ar.readF64("sp.opacity"); }
      if ((sf & (1u << 3u)) != 0u) {
        sp.blend = (sf & (1u << 4u)) != 0u ? schema::NativeGame2dEntitySpriteBlend::Additive
                                           : schema::NativeGame2dEntitySpriteBlend::Normal;
      }
      if ((sf & (1u << 5u)) != 0u) { sp.unlit = (sf & (1u << 6u)) != 0u; }
      if ((sf & (1u << 7u)) != 0u) { sp.flipX = (sf & (1u << 8u)) != 0u; }
      if ((sf & (1u << 9u)) != 0u) {
        sp.faceMotion = (sf & (1u << 10u)) != 0u ? schema::NativeGame2dEntitySpriteFaceMotion::Right
                                                 : schema::NativeGame2dEntitySpriteFaceMotion::Left;
      }
      e.sprite = std::move(sp);
    }
    if ((flags & kEnt2DHasAnimator) != 0u) {
      schema::NativeGame2dEntityAnimator an;
      an.ticksPerFrame = ar.readI64("anim2d.tpf");
      const std::uint8_t af = ar.readU8("anim2d.flags");
      an.loop = (af & 1u) != 0u;
      maskToBitset(ar.readU8("anim2d.omit"), an.omittedFields_);
      const std::uint32_t fc = ar.readU32("anim2d.fc");
      requireWithinBudget(fc, kMaxSubItems, "anim2d.frames");
      an.frames.reserve(fc);
      for (std::uint32_t j = 0; j < fc; ++j) { an.frames.push_back(readSpriteFrame(ar)); }
      if ((af & 2u) != 0u) {
        const std::uint32_t cc = ar.readU32("anim2d.cc");
        requireWithinBudget(cc, kMaxSubItems, "anim2d.clips");
        std::map<std::string, schema::NativeGame2dEntityAnimatorClipsValue> clips;
        for (std::uint32_t j = 0; j < cc; ++j) {
          std::string cn = strings.at(ar.readU32("anim2d.cn"), "anim2d.cn");
          schema::NativeGame2dEntityAnimatorClipsValue cv;
          cv.ticksPerFrame = ar.readI64("anim2d.ctpf");
          cv.loop = ar.readU8("anim2d.cloop") != 0u;
          const std::uint32_t cfc = ar.readU32("anim2d.cfc");
          requireWithinBudget(cfc, kMaxSubItems, "anim2d.clipFrames");
          cv.frames.reserve(cfc);
          for (std::uint32_t k = 0; k < cfc; ++k) { cv.frames.push_back(readSpriteFrame(ar)); }
          clips.emplace(std::move(cn), std::move(cv));
        }
        an.clips = std::move(clips);
      }
      e.animator = std::move(an);
    }
    if ((flags & kEnt2DHasTilemap) != 0u) {
      schema::NativeGame2dEntityTilemap tm;
      tm.assetId = strings.at(ar.readU32("tm.assetId"), "tm.assetId");
      tm.layer = ar.readI64("tm.layer");
      const std::uint8_t tf = ar.readU8("tm.flags");
      maskToBitset(ar.readU8("tm.omit"), tm.omittedFields_);
      if ((tf & 1u) != 0u) { tm.solid = (tf & 2u) != 0u; }
      if ((tf & 4u) != 0u) { tm.category = ar.readI64("tm.cat"); }
      if ((tf & 8u) != 0u) { tm.mask = ar.readI64("tm.mask"); }
      const std::uint32_t tc = ar.readU32("tm.tc");
      requireWithinBudget(tc, kMaxSubItems, "tilemap.tiles");
      tm.tiles.reserve(tc);
      for (std::uint32_t j = 0; j < tc; ++j) {
        schema::NativeGame2dEntityTilemapTilesItem t;
        t.x = ar.readF64("tile.x");
        t.y = ar.readF64("tile.y");
        t.width = ar.readF64("tile.w");
        t.height = ar.readF64("tile.h");
        const std::uint8_t itf = ar.readU8("tile.flags");
        if ((itf & 1u) != 0u) { t.frame = readSpriteFrame(ar); }
        if ((itf & 2u) != 0u) { t.solid = (itf & 4u) != 0u; }
        if ((itf & 8u) != 0u) { t.oneWay = (itf & 16u) != 0u; }
        tm.tiles.push_back(std::move(t));
      }
      e.tilemap = std::move(tm);
    }
    if ((flags & kEnt2DHasCamera2d) != 0u) {
      schema::NativeGame2dEntityCamera2d c;
      c.zoom = ar.readF64("cam2d.zoom");
      c.width = ar.readF64("cam2d.w");
      c.height = ar.readF64("cam2d.h");
      maskToBitset(ar.readU8("cam2d.omit"), c.omittedFields_);
      e.camera2d = c;
    }
    if ((flags & kEnt2DHasLight2d) != 0u) {
      schema::NativeGame2dEntityLight2d l;
      l.color = strings.at(ar.readU32("l2d.color"), "l2d.color");
      l.intensity = ar.readF64("l2d.int");
      l.radius = ar.readF64("l2d.rad");
      l.falloff = ar.readF64("l2d.fall");
      const std::uint8_t lf = ar.readU8("l2d.flags");
      maskToBitset(ar.readU8("l2d.omit"), l.omittedFields_);
      if ((lf & 1u) != 0u) {
        schema::NativeGame2dEntityBody2dVelocity off;
        off.x = ar.readF64("l2d.ox");
        off.y = ar.readF64("l2d.oy");
        l.offset = off;
      }
      e.light2d = std::move(l);
    }
    if ((flags & kEnt2DHasGameplay) != 0u) { e.gameplay = readGameplay(ar); }
    if ((flags & kEnt2DHasProps) != 0u) { e.props = readOpaqueMap(ar, strings); }
    if ((flags & kEnt2DHasAssetIds) != 0u) { e.assetIds = readStringVec(ar, strings); }
    if ((flags & kEnt2DHasBehaviors) != 0u) { e.behaviors = readBehaviors(ar, strings); }
    if ((flags & kEnt2DHasPrefabOverrides) != 0u) {
      const std::uint32_t oc = ar.readU32("ov2d.count");
      requireWithinBudget(oc, kMaxSubItems, "prefabOverrides2d");
      e.prefabOverrides.reserve(oc);
      for (std::uint32_t j = 0; j < oc; ++j) {
        schema::NativeGame2dPrefabOverride ov;
        ov.entityId = strings.at(ar.readU32("ov2d.eid"), "ov2d.eid");
        const std::uint8_t of = ar.readU8("ov2d.flags");
        if ((of & (1u << 0u)) != 0u) { ov.name = strings.at(ar.readU32("ov2d.name"), "ov2d.name"); }
        if ((of & (1u << 1u)) != 0u) {
          schema::NativeGame2dTransform tr;
          maskToBitset(ar.readU8("ov2d.omit"), tr.omittedFields_);
          tr.x = ar.readF64("ov2d.x");
          tr.y = ar.readF64("ov2d.y");
          tr.rotation = ar.readF64("ov2d.r");
          tr.scaleX = ar.readF64("ov2d.sx");
          tr.scaleY = ar.readF64("ov2d.sy");
          ov.transform = tr;
        }
        if ((of & (1u << 2u)) != 0u) { ov.props = readOpaqueMap(ar, strings); }
        if ((of & (1u << 3u)) != 0u) { ov.behaviors = readBehaviors(ar, strings); }
        if ((of & (1u << 4u)) != 0u) { ov.assetIds = readStringVec(ar, strings); }
        e.prefabOverrides.push_back(std::move(ov));
      }
    }
    if ((flags & kEnt2DHasPlayerSpawn) != 0u) { e.playerSpawn = readPlayerSpawn(ar, strings); }
    if ((flags & kEnt2DHasReplication) != 0u) { e.replication = readReplication(ar, strings); }
    if (ar.remaining() != 0u) {
      throw Error("protocol_error", "Trailing bytes in binary 2D entity aux slice");
    }
    entities.push_back(std::move(e));
  }
}

void writeAuthoredOrder(const std::map<std::string, std::int64_t> &order,
                        StringTableBuilder &strings, std::vector<std::uint8_t> &buf) {
  requireWithinBudget(order.size(), kMaxEntities, "authoredOrder");
  ByteWriter w(buf);
  w.reserve(order.size() * kStrideAuthoredOrder);
  for (const auto &[k, v] : order) {
    w.writeU32(strings.intern(k));
    w.writeU32(0u);
    w.writeI64(v);
  }
}

std::map<std::string, std::int64_t> readAuthoredOrder(ByteReader &r, std::uint32_t count,
                                                      const StringTableView &strings) {
  std::map<std::string, std::int64_t> out;
  for (std::uint32_t i = 0; i < count; ++i) {
    std::string id = strings.at(r.readU32("ao.id"), "ao.id");
    (void)r.readU32("ao.pad");
    const std::int64_t ord = r.readI64("ao.val");
    out.emplace(std::move(id), ord);
  }
  return out;
}

void validateFixedSection(const BinarySectionDescriptor &d, std::uint32_t expectedStride,
                          std::uint32_t maxCount, std::size_t totalBytes, const char *label) {
  if (d.stride != expectedStride) {
    throw Error("protocol_error", std::string("Invalid binary section stride: ") + label);
  }
  if (d.count > maxCount) {
    throw Error("protocol_error", std::string("Binary section count exceeds cap: ") + label);
  }
  const auto expectedLen =
      static_cast<std::uint64_t>(d.stride) * static_cast<std::uint64_t>(d.count);
  if (expectedLen != d.length) {
    throw Error("protocol_error", std::string("Binary section length/stride mismatch: ") + label);
  }
  const auto end = static_cast<std::uint64_t>(d.offset) + static_cast<std::uint64_t>(d.length);
  if ((d.length > 0u && d.offset < kBinaryFrameHeaderBytes) || end > totalBytes) {
    throw Error("protocol_error", std::string("Binary section out of bounds: ") + label);
  }
}

void validateBlobSection(const BinarySectionDescriptor &d, std::uint32_t maxCount,
                         std::size_t totalBytes, const char *label) {
  if (d.stride != 0u && d.stride != 1u) {
    throw Error("protocol_error", std::string("Invalid binary blob section stride: ") + label);
  }
  if (d.count > maxCount) {
    throw Error("protocol_error", std::string("Binary blob section count exceeds cap: ") + label);
  }
  const auto end = static_cast<std::uint64_t>(d.offset) + static_cast<std::uint64_t>(d.length);
  if ((d.length > 0u && d.offset < kBinaryFrameHeaderBytes) || end > totalBytes) {
    throw Error("protocol_error", std::string("Binary blob section out of bounds: ") + label);
  }
}

} // namespace

void encodeBinaryFrame(const schema::NativeFrame &frame, std::uint64_t frameSeq,
                       std::vector<std::uint8_t> &out) {
  out.clear();
  StringTableBuilder strings;

  std::uint32_t dimension = 0;
  std::uint32_t flags = 0;
  std::int64_t tick = 0;
  std::int64_t generation = 0;
  double score = 0.0;
  double health = 0.0;
  std::uint32_t sceneIdIdx = kBinaryNoString;

  std::vector<std::uint8_t> sceneBuf;
  std::vector<std::uint8_t> orderBuf;
  std::vector<std::uint8_t> worldTrBuf;
  std::vector<std::uint8_t> entitiesBuf;
  std::vector<std::uint8_t> entityAuxBuf;
  std::vector<std::uint8_t> particlesBuf;
  std::vector<std::uint8_t> hudBuf;
  std::vector<std::uint8_t> eventsBuf;
  std::vector<std::uint8_t> presBuf;
  std::vector<std::uint8_t> musicBuf;
  std::vector<std::uint8_t> hostReqBuf;
  std::vector<std::uint8_t> queryBuf;
  std::vector<std::uint8_t> logsBuf;

  std::uint32_t orderCount = 0;
  std::uint32_t worldTrCount = 0;
  std::uint32_t worldTrStride = 0;
  std::uint32_t entityCount = 0;
  std::uint32_t entityStride = 0;
  std::uint32_t particleCount = 0;
  std::uint32_t hudCount = 0;
  std::uint32_t eventCount = 0;
  std::uint32_t presCount = 0;
  std::uint32_t musicCount = 0;
  std::uint32_t hostReqCount = 0;
  std::uint32_t queryCount = 0;
  std::uint32_t logCount = 0;

  if (const auto *f3 = std::get_if<schema::NativeFrame3D>(&frame)) {
    dimension = 3u;
    tick = f3->tick;
    generation = f3->generation;
    score = f3->score;
    health = f3->health;
    sceneIdIdx = strings.intern(f3->sceneId);

    encodeScene3D(*f3, strings, flags, sceneBuf);
    writeAuthoredOrder(f3->authoredOrder, strings, orderBuf);
    orderCount = static_cast<std::uint32_t>(f3->authoredOrder.size());

    requireWithinBudget(f3->worldTransforms.size(), kMaxEntities, "worldTransforms3d");
    worldTrStride = kStrideWorldTransform3D;
    worldTrCount = static_cast<std::uint32_t>(f3->worldTransforms.size());
    {
      ByteWriter w(worldTrBuf);
      w.reserve(f3->worldTransforms.size() * kStrideWorldTransform3D);
      for (const auto &[id, tr] : f3->worldTransforms) {
        w.writeU32(strings.intern(id));
        w.writeU32(bitsetToMask(tr.omittedFields_));
        writeVec3(w, tr.position, "wt3d.pos");
        writeVec4(w, tr.rotation, "wt3d.rot");
        writeVec3(w, tr.scale, "wt3d.scale");
      }
    }

    entityStride = kStrideEntity3D;
    entityCount = static_cast<std::uint32_t>(f3->entities.size());
    encodeEntities3D(f3->entities, strings, entitiesBuf, entityAuxBuf);

    particleCount = static_cast<std::uint32_t>(f3->particles.size());
    encodeParticles3D(f3->particles, strings, particlesBuf);

    hudCount = static_cast<std::uint32_t>(f3->hud.size());
    eventCount = static_cast<std::uint32_t>(f3->events.size());
    presCount = static_cast<std::uint32_t>(f3->presentationEvents.size());
    musicCount = static_cast<std::uint32_t>(f3->music.size());
    hostReqCount = static_cast<std::uint32_t>(f3->hostRequests.size());
    queryCount = static_cast<std::uint32_t>(f3->queryResults.size());
    logCount = static_cast<std::uint32_t>(f3->logs.size());
    encodeCommonSections(f3->hud, f3->events, f3->presentationEvents, f3->music, f3->hostRequests,
                         f3->queryResults, f3->logs, strings, hudBuf, eventsBuf, presBuf, musicBuf,
                         hostReqBuf, queryBuf, logsBuf);
  } else if (const auto *f2 = std::get_if<schema::NativeFrame2D>(&frame)) {
    dimension = 2u;
    tick = f2->tick;
    generation = f2->generation;
    score = f2->score;
    health = f2->health;
    sceneIdIdx = strings.intern(f2->sceneId);

    encodeScene2D(*f2, strings, flags, sceneBuf);
    writeAuthoredOrder(f2->authoredOrder, strings, orderBuf);
    orderCount = static_cast<std::uint32_t>(f2->authoredOrder.size());

    requireWithinBudget(f2->worldTransforms.size(), kMaxEntities, "worldTransforms2d");
    worldTrStride = kStrideWorldTransform2D;
    worldTrCount = static_cast<std::uint32_t>(f2->worldTransforms.size());
    {
      ByteWriter w(worldTrBuf);
      w.reserve(f2->worldTransforms.size() * kStrideWorldTransform2D);
      for (const auto &[id, tr] : f2->worldTransforms) {
        w.writeU32(strings.intern(id));
        w.writeU32(bitsetToMask(tr.omittedFields_));
        w.writeF64(tr.x, "wt2d.x");
        w.writeF64(tr.y, "wt2d.y");
        w.writeF64(tr.rotation, "wt2d.r");
        w.writeF64(tr.scaleX, "wt2d.sx");
        w.writeF64(tr.scaleY, "wt2d.sy");
      }
    }

    entityStride = kStrideEntity2D;
    entityCount = static_cast<std::uint32_t>(f2->entities.size());
    encodeEntities2D(f2->entities, strings, entitiesBuf, entityAuxBuf);

    hudCount = static_cast<std::uint32_t>(f2->hud.size());
    eventCount = static_cast<std::uint32_t>(f2->events.size());
    presCount = static_cast<std::uint32_t>(f2->presentationEvents.size());
    musicCount = static_cast<std::uint32_t>(f2->music.size());
    hostReqCount = static_cast<std::uint32_t>(f2->hostRequests.size());
    queryCount = static_cast<std::uint32_t>(f2->queryResults.size());
    logCount = static_cast<std::uint32_t>(f2->logs.size());
    encodeCommonSections(f2->hud, f2->events, f2->presentationEvents, f2->music, f2->hostRequests,
                         f2->queryResults, f2->logs, strings, hudBuf, eventsBuf, presBuf, musicBuf,
                         hostReqBuf, queryBuf, logsBuf);
  } else {
    throw Error("validation_error", "Cannot binary-encode opaque NativeFrame");
  }

  if (tick < 0 || generation < 0) {
    throw Error("validation_error", "Binary frame tick and generation must be non-negative");
  }
  requireFinite(score, "frame.score");
  requireFinite(health, "frame.health");

  // Build string index buffer now that all strings have been interned.
  std::vector<std::uint8_t> strIndexBuf;
  {
    ByteWriter w(strIndexBuf);
    w.reserve(strings.entries().size() * kStrideStringIndex);
    for (const auto &[off, len] : strings.entries()) {
      w.writeU32(off);
      w.writeU32(len);
    }
  }
  const auto &strDataBuf = strings.data();

  struct PendingSection {
    std::span<const std::uint8_t> bytes;
    std::uint32_t stride;
    std::uint32_t count;
  };
  const std::array<PendingSection, kBinarySectionCount> sections = {{
      {strIndexBuf, kStrideStringIndex, static_cast<std::uint32_t>(strings.entries().size())},
      {strDataBuf, 1u, static_cast<std::uint32_t>(strDataBuf.size())},
      {sceneBuf, 0u, static_cast<std::uint32_t>(sceneBuf.size())},
      {orderBuf, kStrideAuthoredOrder, orderCount},
      {worldTrBuf, worldTrStride, worldTrCount},
      {entitiesBuf, entityStride, entityCount},
      {entityAuxBuf, 0u, static_cast<std::uint32_t>(entityAuxBuf.size())},
      {particlesBuf, kStrideParticle3D, particleCount},
      {hudBuf, kStrideHud, hudCount},
      {eventsBuf, kStrideEvent, eventCount},
      {presBuf, kStridePresentationEvent, presCount},
      {musicBuf, kStridePresentationEvent, musicCount},
      {hostReqBuf, 0u, hostReqCount},
      {queryBuf, kStrideQueryResult, queryCount},
      {logsBuf, kStrideLog, logCount},
  }};

  std::size_t totalBytes = kBinaryFrameHeaderBytes;
  std::array<BinarySectionDescriptor, kBinarySectionCount> descriptors{};
  for (std::size_t i = 0; i < kBinarySectionCount; ++i) {
    // 8-byte align each non-empty section for clean DataView alignment.
    if (!sections[i].bytes.empty()) {
      const std::size_t pad = (8u - (totalBytes % 8u)) % 8u;
      if (pad > kBinaryMaxFrameBytes - totalBytes) {
        throw Error("resource_limit", "Binary frame exceeds maximum byte budget");
      }
      totalBytes += pad;
    }
    if (sections[i].bytes.size() > kBinaryMaxFrameBytes - totalBytes) {
      throw Error("resource_limit", "Binary frame exceeds maximum byte budget");
    }
    descriptors[i].offset = static_cast<std::uint32_t>(totalBytes);
    descriptors[i].length = static_cast<std::uint32_t>(sections[i].bytes.size());
    descriptors[i].stride = sections[i].stride;
    descriptors[i].count = sections[i].count;
    totalBytes += sections[i].bytes.size();
  }

  ByteWriter w(out);
  w.reserve(totalBytes);
  // Fixed header (64 bytes)
  w.writeU32(kBinaryFrameMagic);
  w.writeU32(kBinaryFrameVersion);
  w.writeU32(dimension);
  w.writeU32(flags);
  w.writeU64(frameSeq);
  w.writeU64(static_cast<std::uint64_t>(tick));
  w.writeU64(static_cast<std::uint64_t>(generation));
  w.writeF64(score, "frame.score");
  w.writeF64(health, "frame.health");
  w.writeU32(sceneIdIdx);
  w.writeU32(static_cast<std::uint32_t>(totalBytes));
  // Section directory (15 * 16 = 240 bytes)
  for (const auto &d : descriptors) {
    w.writeU32(d.offset);
    w.writeU32(d.length);
    w.writeU32(d.stride);
    w.writeU32(d.count);
  }
  // Section payloads
  for (std::size_t i = 0; i < kBinarySectionCount; ++i) {
    while (w.size() < descriptors[i].offset) {
      w.writeU8(0u);
    }
    w.writeBytes(sections[i].bytes);
  }
}

schema::NativeFrame decodeBinaryFrame(std::span<const std::uint8_t> bytes,
                                      std::uint64_t *outFrameSeq) {
  if (bytes.size() < kBinaryFrameHeaderBytes || bytes.size() > kBinaryMaxFrameBytes) {
    throw Error("protocol_error", "Binary frame size out of bounds");
  }
  ByteReader r(bytes);
  const std::uint32_t magic = r.readU32("header.magic");
  const std::uint32_t version = r.readU32("header.version");
  if (magic != kBinaryFrameMagic || version != kBinaryFrameVersion) {
    throw Error("protocol_error", "Unsupported binary frame magic or version");
  }
  const std::uint32_t dimension = r.readU32("header.dimension");
  if (dimension != 2u && dimension != 3u) {
    throw Error("protocol_error", "Invalid binary frame dimension");
  }
  const std::uint32_t flags = r.readU32("header.flags");
  const std::uint64_t frameSeq = r.readU64("header.frameSeq");
  const std::uint64_t tickU64 = r.readU64("header.tick");
  const std::uint64_t genU64 = r.readU64("header.generation");
  if (tickU64 > static_cast<std::uint64_t>(std::numeric_limits<std::int64_t>::max()) ||
      genU64 > static_cast<std::uint64_t>(std::numeric_limits<std::int64_t>::max())) {
    throw Error("protocol_error", "Binary frame tick or generation overflow");
  }
  const double score = r.readF64("header.score");
  const double health = r.readF64("header.health");
  const std::uint32_t sceneIdIdx = r.readU32("header.sceneId");
  const std::uint32_t totalBytes = r.readU32("header.totalBytes");
  if (totalBytes != bytes.size()) {
    throw Error("protocol_error", "Binary frame totalBytes does not match buffer length");
  }

  std::array<BinarySectionDescriptor, kBinarySectionCount> d{};
  for (std::size_t i = 0; i < kBinarySectionCount; ++i) {
    d[i].offset = r.readU32("sec.offset");
    d[i].length = r.readU32("sec.length");
    d[i].stride = r.readU32("sec.stride");
    d[i].count = r.readU32("sec.count");
  }

  auto sec = [&](BinarySection s) -> const BinarySectionDescriptor & {
    return d[static_cast<std::size_t>(s)];
  };

  validateFixedSection(sec(BinarySection::StringIndex), kStrideStringIndex, kMaxStrings,
                       bytes.size(), "stringIndex");
  validateFixedSection(sec(BinarySection::StringData), 1u,
                       static_cast<std::uint32_t>(kBinaryMaxFrameBytes), bytes.size(), "stringData");
  validateBlobSection(sec(BinarySection::SceneCamera),
                      static_cast<std::uint32_t>(kBinaryMaxFrameBytes), bytes.size(), "sceneCamera");
  validateFixedSection(sec(BinarySection::AuthoredOrder), kStrideAuthoredOrder, kMaxEntities,
                       bytes.size(), "authoredOrder");
  validateFixedSection(sec(BinarySection::WorldTransforms),
                       dimension == 3u ? kStrideWorldTransform3D : kStrideWorldTransform2D,
                       kMaxEntities, bytes.size(), "worldTransforms");
  validateFixedSection(sec(BinarySection::Entities),
                       dimension == 3u ? kStrideEntity3D : kStrideEntity2D, kMaxEntities,
                       bytes.size(), "entities");
  validateBlobSection(sec(BinarySection::EntityAux),
                      static_cast<std::uint32_t>(kBinaryMaxFrameBytes), bytes.size(), "entityAux");
  validateFixedSection(sec(BinarySection::Particles), kStrideParticle3D, kMaxParticles,
                       bytes.size(), "particles");
  validateFixedSection(sec(BinarySection::Hud), kStrideHud, kMaxHud, bytes.size(), "hud");
  validateFixedSection(sec(BinarySection::Events), kStrideEvent, kMaxEvents, bytes.size(), "events");
  validateFixedSection(sec(BinarySection::PresentationEvents), kStridePresentationEvent,
                       kMaxPresentationEvents, bytes.size(), "presentationEvents");
  validateFixedSection(sec(BinarySection::Music), kStridePresentationEvent, kMaxMusic,
                       bytes.size(), "music");
  validateBlobSection(sec(BinarySection::HostRequests), kMaxHostRequests, bytes.size(),
                      "hostRequests");
  validateFixedSection(sec(BinarySection::QueryResults), kStrideQueryResult, kMaxQueryResults,
                       bytes.size(), "queryResults");
  validateFixedSection(sec(BinarySection::Logs), kStrideLog, kMaxLogs, bytes.size(), "logs");

  const auto &si = sec(BinarySection::StringIndex);
  const auto &sd = sec(BinarySection::StringData);
  StringTableView strings(bytes.subspan(si.offset, si.length), bytes.subspan(sd.offset, sd.length),
                          si.count);

  auto slice = [&](BinarySection s, const char *label) {
    const auto &desc = sec(s);
    return r.subSlice(desc.offset, desc.length, label);
  };

  auto sceneR = slice(BinarySection::SceneCamera, "sceneCamera");
  auto orderR = slice(BinarySection::AuthoredOrder, "authoredOrder");
  auto wtR = slice(BinarySection::WorldTransforms, "worldTransforms");
  auto entR = slice(BinarySection::Entities, "entities");
  auto auxR = slice(BinarySection::EntityAux, "entityAux");
  auto partR = slice(BinarySection::Particles, "particles");
  auto hudR = slice(BinarySection::Hud, "hud");
  auto evR = slice(BinarySection::Events, "events");
  auto presR = slice(BinarySection::PresentationEvents, "presentationEvents");
  auto musicR = slice(BinarySection::Music, "music");
  auto hostReqR = slice(BinarySection::HostRequests, "hostRequests");
  auto queryR = slice(BinarySection::QueryResults, "queryResults");
  auto logsR = slice(BinarySection::Logs, "logs");

  if (outFrameSeq) {
    *outFrameSeq = frameSeq;
  }

  if (dimension == 3u) {
    schema::NativeFrame3D frame;
    frame.tick = static_cast<std::int64_t>(tickU64);
    frame.generation = static_cast<std::int64_t>(genU64);
    frame.sceneId = strings.at(sceneIdIdx, "frame.sceneId");
    frame.dimension = "3d";
    frame.score = score;
    frame.health = health;
    decodeScene3D(sceneR, strings, flags, frame);
    frame.authoredOrder =
        readAuthoredOrder(orderR, sec(BinarySection::AuthoredOrder).count, strings);
    const std::uint32_t wtCount = sec(BinarySection::WorldTransforms).count;
    for (std::uint32_t i = 0; i < wtCount; ++i) {
      std::string id = strings.at(wtR.readU32("wt3d.id"), "wt3d.id");
      schema::NativeGameTransform tr;
      maskToBitset(wtR.readU32("wt3d.omit"), tr.omittedFields_);
      tr.position = readVec3(wtR, "wt3d.pos");
      tr.rotation = readVec4(wtR, "wt3d.rot");
      tr.scale = readVec3(wtR, "wt3d.scale");
      frame.worldTransforms.emplace(std::move(id), tr);
    }
    decodeEntities3D(entR, sec(BinarySection::Entities).count, auxR, strings, frame.entities);
    decodeParticles3D(partR, sec(BinarySection::Particles).count, strings, frame.particles);
    decodeCommonSections(hudR, sec(BinarySection::Hud).count, evR, sec(BinarySection::Events).count,
                         presR, sec(BinarySection::PresentationEvents).count, musicR,
                         sec(BinarySection::Music).count, hostReqR,
                         sec(BinarySection::HostRequests).count, queryR,
                         sec(BinarySection::QueryResults).count, logsR,
                         sec(BinarySection::Logs).count, strings, frame.hud, frame.events,
                         frame.presentationEvents, frame.music, frame.hostRequests,
                         frame.queryResults, frame.logs);
    frame.omittedFields_.reset();
    return frame;
  }

  schema::NativeFrame2D frame;
  frame.tick = static_cast<std::int64_t>(tickU64);
  frame.generation = static_cast<std::int64_t>(genU64);
  frame.sceneId = strings.at(sceneIdIdx, "frame.sceneId");
  frame.dimension = "2d";
  frame.score = score;
  frame.health = health;
  decodeScene2D(sceneR, strings, flags, frame);
  frame.authoredOrder =
      readAuthoredOrder(orderR, sec(BinarySection::AuthoredOrder).count, strings);
  const std::uint32_t wtCount = sec(BinarySection::WorldTransforms).count;
  for (std::uint32_t i = 0; i < wtCount; ++i) {
    std::string id = strings.at(wtR.readU32("wt2d.id"), "wt2d.id");
    schema::NativeGame2dTransform tr;
    maskToBitset(wtR.readU32("wt2d.omit"), tr.omittedFields_);
    tr.x = wtR.readF64("wt2d.x");
    tr.y = wtR.readF64("wt2d.y");
    tr.rotation = wtR.readF64("wt2d.r");
    tr.scaleX = wtR.readF64("wt2d.sx");
    tr.scaleY = wtR.readF64("wt2d.sy");
    frame.worldTransforms.emplace(std::move(id), tr);
  }
  decodeEntities2D(entR, sec(BinarySection::Entities).count, auxR, strings, frame.entities);
  decodeCommonSections(hudR, sec(BinarySection::Hud).count, evR, sec(BinarySection::Events).count,
                       presR, sec(BinarySection::PresentationEvents).count, musicR,
                       sec(BinarySection::Music).count, hostReqR,
                       sec(BinarySection::HostRequests).count, queryR,
                       sec(BinarySection::QueryResults).count, logsR,
                       sec(BinarySection::Logs).count, strings, frame.hud, frame.events,
                       frame.presentationEvents, frame.music, frame.hostRequests,
                       frame.queryResults, frame.logs);
  frame.omittedFields_.reset();
  return frame;
}

// --- Binary TickInput codec (NGBI v1) ---

void encodeBinaryTickInput(std::string_view sessionId, const TickInput &input,
                           std::vector<std::uint8_t> &out) {
  out.clear();
  if (sessionId.empty() || sessionId.size() > 128u) {
    throw Error("validation_error", "Invalid binary input session id");
  }
  requireWithinBudget(input.actions.size(), kMaxInputActions, "input.actions");
  requireWithinBudget(input.loaded.size(), kMaxInputLoaded, "input.loaded");
  requireWithinBudget(input.extras.size(), kMaxInputExtras, "input.extras");

  std::uint32_t flags = 0;
  std::array<double, 3> move{0.0, 0.0, 0.0};
  if (input.move.has_value()) {
    flags |= kInputFlagHasMove;
    if (const auto *v3 = std::get_if<Vec3>(&*input.move)) {
      move = *v3;
    } else if (const auto *v2 = std::get_if<schema::NativeGame2dVector>(&*input.move)) {
      flags |= kInputFlagMoveIs2D;
      move = {v2->x, v2->y, 0.0};
    }
  }
  if (input.jump) {
    flags |= kInputFlagJump;
  }
  std::array<double, 2> look{0.0, 0.0};
  if (input.look.has_value()) {
    flags |= kInputFlagHasLook;
    look = {input.look->x, input.look->y};
  }

  ByteWriter w(out, kBinaryMaxInputBytes);
  // Fixed header (72 bytes)
  w.writeU32(kBinaryInputMagic);
  w.writeU32(kBinaryInputVersion);
  w.writeU32(0u); // totalBytes patched at end
  w.writeU32(flags);
  writeVec3(w, move, "input.move");
  w.writeF64(look[0], "input.look.x");
  w.writeF64(look[1], "input.look.y");
  w.writeU32(static_cast<std::uint32_t>(sessionId.size()));
  w.writeU32(static_cast<std::uint32_t>(input.actions.size()));
  w.writeU32(static_cast<std::uint32_t>(input.loaded.size()));
  w.writeU32(static_cast<std::uint32_t>(input.extras.size()));

  w.writeStringBytes(sessionId);
  for (const auto &[k, v] : input.actions) {
    if (k.empty() || k.size() > 128u) {
      throw Error("validation_error", "Invalid binary input action key");
    }
    w.writeU32(static_cast<std::uint32_t>(k.size()));
    w.writeU8(v ? 1u : 0u);
    w.writeStringBytes(k);
  }
  for (const auto &entry : input.loaded) {
    if (entry.scope.size() > 64u || entry.slot.size() > 64u || entry.data.raw.size() > 16384u) {
      throw Error("validation_error", "Binary input loaded entry exceeds bounds");
    }
    w.writeU32(static_cast<std::uint32_t>(entry.scope.size()));
    w.writeU32(static_cast<std::uint32_t>(entry.slot.size()));
    w.writeU32(static_cast<std::uint32_t>(entry.data.raw.size()));
    w.writeStringBytes(entry.scope);
    w.writeStringBytes(entry.slot);
    w.writeStringBytes(entry.data.raw);
  }
  for (const auto &[k, v] : input.extras) {
    if (k.empty() || k.size() > 128u || v.raw.size() > 65536u) {
      throw Error("validation_error", "Binary input extra exceeds bounds");
    }
    w.writeU32(static_cast<std::uint32_t>(k.size()));
    w.writeU32(static_cast<std::uint32_t>(v.raw.size()));
    w.writeStringBytes(k);
    w.writeStringBytes(v.raw);
  }
  w.patchU32(8u, static_cast<std::uint32_t>(w.size()));
}

DecodedBinaryTickInput decodeBinaryTickInput(std::span<const std::uint8_t> bytes) {
  if (bytes.size() < kBinaryInputHeaderBytes || bytes.size() > kBinaryMaxInputBytes) {
    throw Error("protocol_error", "Binary input size out of bounds");
  }
  ByteReader r(bytes);
  const std::uint32_t magic = r.readU32("input.magic");
  const std::uint32_t version = r.readU32("input.version");
  if (magic != kBinaryInputMagic || version != kBinaryInputVersion) {
    throw Error("protocol_error", "Unsupported binary input magic or version");
  }
  const std::uint32_t totalBytes = r.readU32("input.totalBytes");
  if (totalBytes != bytes.size()) {
    throw Error("protocol_error", "Binary input totalBytes does not match buffer length");
  }
  const std::uint32_t flags = r.readU32("input.flags");
  const auto move = readVec3(r, "input.move");
  const double lookX = r.readF64("input.look.x");
  const double lookY = r.readF64("input.look.y");
  const std::uint32_t sessionIdLen = r.readU32("input.sessionIdLen");
  const std::uint32_t actionCount = r.readU32("input.actionCount");
  const std::uint32_t loadedCount = r.readU32("input.loadedCount");
  const std::uint32_t extraCount = r.readU32("input.extraCount");

  if (sessionIdLen == 0u || sessionIdLen > 128u) {
    throw Error("validation_error", "Invalid binary input session id length");
  }
  requireWithinBudget(actionCount, kMaxInputActions, "input.actions");
  requireWithinBudget(loadedCount, kMaxInputLoaded, "input.loaded");
  requireWithinBudget(extraCount, kMaxInputExtras, "input.extras");

  DecodedBinaryTickInput out;
  out.sessionId = r.readRawString(sessionIdLen, "input.sessionId");
  if ((flags & kInputFlagHasMove) != 0u) {
    if ((flags & kInputFlagMoveIs2D) != 0u) {
      schema::NativeGame2dVector mv2;
      mv2.x = move[0];
      mv2.y = move[1];
      out.input.move = mv2;
    } else {
      out.input.move = move;
    }
  }
  out.input.jump = (flags & kInputFlagJump) != 0u;
  if ((flags & kInputFlagHasLook) != 0u) {
    schema::NativeGame2dVector lk;
    lk.x = lookX;
    lk.y = lookY;
    out.input.look = lk;
  }
  for (std::uint32_t i = 0; i < actionCount; ++i) {
    const std::uint32_t kLen = r.readU32("input.action.kLen");
    if (kLen == 0u || kLen > 128u) {
      throw Error("validation_error", "Invalid binary input action key length");
    }
    const std::uint8_t pressed = r.readU8("input.action.pressed");
    std::string key = r.readRawString(kLen, "input.action.key");
    out.input.actions.emplace(std::move(key), pressed != 0u);
  }
  out.input.loaded.reserve(loadedCount);
  for (std::uint32_t i = 0; i < loadedCount; ++i) {
    const std::uint32_t scLen = r.readU32("input.loaded.scLen");
    const std::uint32_t slLen = r.readU32("input.loaded.slLen");
    const std::uint32_t dtLen = r.readU32("input.loaded.dtLen");
    if (scLen > 64u || slLen > 64u || dtLen > 16384u) {
      throw Error("validation_error", "Binary input loaded entry length exceeds bounds");
    }
    LoadedSaveEntry entry;
    entry.scope = r.readRawString(scLen, "input.loaded.scope");
    entry.slot = r.readRawString(slLen, "input.loaded.slot");
    entry.data.raw = r.readRawString(dtLen, "input.loaded.data");
    out.input.loaded.push_back(std::move(entry));
  }
  for (std::uint32_t i = 0; i < extraCount; ++i) {
    const std::uint32_t kLen = r.readU32("input.extra.kLen");
    const std::uint32_t vLen = r.readU32("input.extra.vLen");
    if (kLen == 0u || kLen > 128u || vLen > 65536u) {
      throw Error("validation_error", "Binary input extra length exceeds bounds");
    }
    std::string key = r.readRawString(kLen, "input.extra.key");
    std::string raw = r.readRawString(vLen, "input.extra.val");
    out.input.extras.emplace(std::move(key), schema::OpaqueJson{std::move(raw)});
  }
  if (r.remaining() != 0u) {
    throw Error("protocol_error", "Trailing bytes in binary input payload");
  }
  return out;
}

} // namespace nodetool::game::browser
