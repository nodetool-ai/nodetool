#pragma once

// Pure C++20 data model for loaded glTF 2.0 / GLB 3D assets (CPU only, no Qt Gui/QRhi).
// Every struct here is a plain value type: immutable once wrapped in
// std::shared_ptr<const LoadedModel3d>, safe for concurrent reads across threads.

#include <array>
#include <cstdint>
#include <string>
#include <vector>

namespace nt::render3d {

// Column-major 4x4 matrix (m[col * 4 + row]), matching glTF 2.0, Three.js, and GLSL.
using Mat4 = std::array<float, 16>;

inline constexpr Mat4 identityMat4() noexcept {
    return {
        1.0f, 0.0f, 0.0f, 0.0f,
        0.0f, 1.0f, 0.0f, 0.0f,
        0.0f, 0.0f, 1.0f, 0.0f,
        0.0f, 0.0f, 0.0f, 1.0f,
    };
}

// Standard glTF 2.0 sampler constants (WebGL / OpenGL enum values).
inline constexpr int kGltfWrapClampToEdge = 33071;
inline constexpr int kGltfWrapMirroredRepeat = 33648;
inline constexpr int kGltfWrapRepeat = 10497;
inline constexpr int kGltfFilterNearest = 9728;
inline constexpr int kGltfFilterLinear = 9729;
inline constexpr int kGltfFilterNearestMipmapNearest = 9984;
inline constexpr int kGltfFilterLinearMipmapNearest = 9985;
inline constexpr int kGltfFilterNearestMipmapLinear = 9986;
inline constexpr int kGltfFilterLinearMipmapLinear = 9987;

// Value type (immutable after load; thread-safe for concurrent reads).
struct Model3dVertex {
    std::array<float, 3> position{0.0f, 0.0f, 0.0f};
    std::array<float, 3> normal{0.0f, 0.0f, 1.0f};
    std::array<float, 4> tangent{1.0f, 0.0f, 0.0f, 1.0f};
    bool hasTangent = false;
    std::array<float, 2> uv{0.0f, 0.0f};
    std::array<float, 4> color{1.0f, 1.0f, 1.0f, 1.0f};
    std::array<std::uint16_t, 4> joints{0, 0, 0, 0};
    std::array<float, 4> weights{0.0f, 0.0f, 0.0f, 0.0f};
};

// Value type (immutable after load; thread-safe for concurrent reads).
struct Model3dSampler {
    int wrapS = kGltfWrapRepeat;
    int wrapT = kGltfWrapRepeat;
    int magFilter = kGltfFilterLinear;
    int minFilter = kGltfFilterLinearMipmapLinear;
};

// Value type (immutable after load; thread-safe for concurrent reads).
// Represents KHR_texture_transform UV parameters.
struct Model3dUvTransform {
    std::array<float, 2> offset{0.0f, 0.0f};
    std::array<float, 2> scale{1.0f, 1.0f};
    float rotation = 0.0f;
};

// Value type (immutable after load; thread-safe for concurrent reads).
struct Model3dTextureRef {
    int imageIndex = -1;
    int texCoord = 0;
    Model3dSampler sampler{};
    Model3dUvTransform uvTransform{};
    bool hasUvTransform = false;
};

enum class Model3dAlphaMode {
    Opaque,
    Mask,
    Blend,
};

// Value type (immutable after load; thread-safe for concurrent reads).
struct Model3dMaterial {
    std::string name;
    std::array<float, 4> baseColorFactor{1.0f, 1.0f, 1.0f, 1.0f};
    float metallicFactor = 1.0f;
    float roughnessFactor = 1.0f;
    std::array<float, 3> emissiveFactor{0.0f, 0.0f, 0.0f};
    float emissiveStrength = 1.0f;
    float normalScale = 1.0f;
    float occlusionStrength = 1.0f;
    Model3dAlphaMode alphaMode = Model3dAlphaMode::Opaque;
    float alphaCutoff = 0.5f;
    bool doubleSided = false;
    bool unlit = false;
    Model3dTextureRef baseColorTex{};
    Model3dTextureRef metallicRoughnessTex{};
    Model3dTextureRef normalTex{};
    Model3dTextureRef occlusionTex{};
    Model3dTextureRef emissiveTex{};
};

// Value type (immutable after load; thread-safe for concurrent reads).
// Encoded image bytes (PNG/JPEG/WebP); decoded to RGBA pixels in Phase 2 (nodetool_timeline_decode).
struct Model3dImage {
    std::vector<std::uint8_t> bytes;
    std::string mimeType;
    std::string name;
};

// Value type (immutable after load; thread-safe for concurrent reads).
struct Model3dPrimitive {
    std::vector<Model3dVertex> vertices;
    std::vector<std::uint32_t> indices;
    int materialIndex = -1;
    bool hasVertexColors = false;
    bool hasNormals = false;
    bool hasTangents = false;
    bool hasSkinning = false;
};

// Value type (immutable after load; thread-safe for concurrent reads).
struct Model3dMesh {
    std::string name;
    std::vector<Model3dPrimitive> primitives;
};

// Value type (immutable after load; thread-safe for concurrent reads).
struct Model3dCamera {
    std::string name;
    bool perspective = true;
    float yfovRad = 0.7853981633974483f;  // 45 degrees fallback
    float aspectRatio = 0.0f;             // 0 means inherit viewport aspect
    float znear = 0.1f;
    float zfar = 0.0f;                    // 0 means infinite far (glTF perspective)
    float xmag = 1.0f;
    float ymag = 1.0f;
};

// Value type (immutable after load; thread-safe for concurrent reads).
struct Model3dNode {
    std::string name;
    std::array<float, 3> translation{0.0f, 0.0f, 0.0f};
    std::array<float, 4> rotation{0.0f, 0.0f, 0.0f, 1.0f};  // xyzw unit quaternion
    std::array<float, 3> scale{1.0f, 1.0f, 1.0f};
    bool hasMatrix = false;
    Mat4 matrix = identityMat4();
    std::vector<int> children;
    int mesh = -1;
    int skin = -1;
    int camera = -1;
};

// Value type (immutable after load; thread-safe for concurrent reads).
struct Model3dSkin {
    std::string name;
    std::vector<int> joints;
    std::vector<Mat4> inverseBindMatrices;
};

enum class Model3dAnimPath {
    Translation,
    Rotation,
    Scale,
};

enum class Model3dAnimInterp {
    Step,
    Linear,
    CubicSpline,
};

// Value type (immutable after load; thread-safe for concurrent reads).
struct Model3dAnimChannel {
    int node = -1;
    Model3dAnimPath path = Model3dAnimPath::Translation;
    Model3dAnimInterp interpolation = Model3dAnimInterp::Linear;
    std::vector<float> times;
    std::vector<float> values;
};

// Value type (immutable after load; thread-safe for concurrent reads).
struct Model3dAnimation {
    std::string name;
    float duration = 0.0f;
    std::vector<Model3dAnimChannel> channels;
};

// Value type (immutable after load; thread-safe for concurrent reads).
// World-space bind-pose bounding box and bounding sphere (matching Three.js Box3::getBoundingSphere).
struct Model3dBounds {
    std::array<float, 3> min{0.0f, 0.0f, 0.0f};
    std::array<float, 3> max{0.0f, 0.0f, 0.0f};
    std::array<float, 3> center{0.0f, 0.0f, 0.0f};
    float radius = 0.0f;
    bool valid = false;
};

// Value type (immutable after load; safe for concurrent reads across threads when held by const).
struct LoadedModel3d {
    std::vector<Model3dMesh> meshes;
    std::vector<Model3dMaterial> materials;
    std::vector<Model3dImage> images;
    std::vector<Model3dNode> nodes;
    std::vector<int> roots;
    std::vector<Model3dCamera> cameras;
    std::vector<Model3dSkin> skins;
    std::vector<Model3dAnimation> animations;
    Model3dBounds bounds{};
    std::vector<std::string> animationNames;
    std::vector<std::string> cameraNames;
};

}  // namespace nt::render3d
