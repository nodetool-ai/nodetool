#pragma once

// Pure C++20 + Qt6::Core glTF 2.0 / GLB loader (CPU only, no Qt Gui/QRhi).
// Supports GLB and .gltf (with jailed relative external buffers/images),
// EXT_meshopt_compression, KHR_materials_unlit, KHR_materials_emissive_strength,
// KHR_texture_transform, sparse accessors, cameras, skins, and animations.
// All functions are stateless and thread-safe.

#include "render3d/Model3dTypes.h"

#include <QString>

#include <cstddef>
#include <cstdint>
#include <memory>
#include <span>
#include <string>

namespace nt::render3d {

// Safety limits enforced on untrusted glTF/GLB inputs.
inline constexpr std::size_t kMaxModel3dFileBytes = 128u * 1024u * 1024u;
inline constexpr std::size_t kMaxModel3dVertices = 2'000'000u;
inline constexpr std::size_t kMaxModel3dIndices = 6'000'000u;
inline constexpr std::size_t kMaxModel3dNodes = 16'384u;

// Result of loading a glTF/GLB model.
// Thread affinity: caller-owned value type; `model` is uniquely owned until moved or
// promoted to std::shared_ptr<const LoadedModel3d> by the caller.
struct LoadModel3dResult {
    std::unique_ptr<LoadedModel3d> model;
    std::string error;

    bool ok() const noexcept { return model != nullptr && error.empty(); }
};

// Load a glTF 2.0 (.glb or .gltf JSON) from memory.
// If `baseDir` is non-empty, relative external buffer/image URIs are resolved and jailed
// strictly inside `baseDir` (escaping symlinks and `..` traversals are rejected).
LoadModel3dResult loadModel3dFromBytes(std::span<const std::uint8_t> bytes,
                                       const QString& baseDir = {});

// Load a glTF 2.0 (.glb or .gltf) from disk, jailing any external URIs inside the file's directory.
LoadModel3dResult loadModel3dFromFile(const QString& filePath);

}  // namespace nt::render3d
