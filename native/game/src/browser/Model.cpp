#include "Model.h"
#include <limits>
#include <utility>

namespace nodetool::game {
namespace {

constexpr std::size_t MaxManifestEntries = 10000;

std::uint64_t readUnsignedInteger(const Json &value, const char *message) {
  if (value.is_number_unsigned()) {
    return value.get<std::uint64_t>();
  }
  if (value.is_number_integer()) {
    const auto signedValue = value.get<std::int64_t>();
    if (signedValue >= 0) {
      return static_cast<std::uint64_t>(signedValue);
    }
  }
  throw Error("validation_error", message);
}

std::optional<std::size_t> readOptionalLimit(const Json &settings,
                                             const char *key) {
  const auto found = settings.find(key);
  if (found == settings.end()) {
    return std::nullopt;
  }
  const auto limit = readUnsignedInteger(
      *found, "Manifest import setting must be a non-negative integer");
  if (limit > std::numeric_limits<std::size_t>::max()) {
    throw Error("validation_error",
                "Manifest import setting exceeds platform limits");
  }
  return static_cast<std::size_t>(limit);
}

AssetJson serializeManifest(
    const std::vector<BrowserAssetManifestEntry> &manifest) {
  AssetJson array = AssetJson::array();
  for (const auto &entry : manifest) {
    AssetJson item{
        {"id", entry.id},
        {"kind", entry.kind},
        {"digest", entry.digest},
        {"path", entry.path},
        {"size", entry.size},
        {"dependencies", entry.dependencies},
    };
    if (entry.importSettings) {
      AssetJson settings = AssetJson::object();
      if (entry.importSettings->maxVertices) {
        settings["maxVertices"] = *entry.importSettings->maxVertices;
      }
      if (entry.importSettings->maxIndices) {
        settings["maxIndices"] = *entry.importSettings->maxIndices;
      }
      if (entry.importSettings->maxNodes) {
        settings["maxNodes"] = *entry.importSettings->maxNodes;
      }
      item["importSettings"] = std::move(settings);
    }
    array.push_back(std::move(item));
  }
  return array;
}

Json encodeSampler(const ModelSampler &value) {
  return Json{{"wrapS", value.wrapS},
              {"wrapT", value.wrapT},
              {"magFilter", value.magFilter},
              {"minFilter", value.minFilter}};
}

} // namespace

BrowserModelResult buildBrowserModelResult(const PreparedModel &model) {
  BrowserModelResult result;
  result.meshes = model.meshes;
  result.materials = model.materials;
  result.images.reserve(model.images.size());
  for (const auto &image : model.images) {
    if (!image.source) {
      throw Error("validation_error", "Prepared image has no verified source");
    }
    result.images.push_back(
        BrowserPreparedImage{image.mimeType, *image.source});
  }
  result.nodes = model.nodes;
  result.roots = model.roots;
  result.skins = model.skins;
  result.animations = model.animations;
  result.source = model.source;
  return result;
}

BrowserModelResult prepareBrowserModelTyped(
    const BrowserModelRequest &request,
    const std::filesystem::path &assetRoot,
    AssetLimits limits) {
  PreparedAssets assets(assetRoot, serializeManifest(request.manifest), limits);
  const auto model = assets.model(request.id);
  return buildBrowserModelResult(*model);
}

BrowserModelResult prepareBrowserModelTyped(
    const BrowserModelRequest &request) {
#ifndef __EMSCRIPTEN__
  (void)request;
  throw Error("unavailable_capability",
              "Model preparation requires the isolated browser filesystem");
#else
  return prepareBrowserModelTyped(request, "/assets", BrowserModelLimits);
#endif
}

BrowserModelRequest browserModelRequestFromJson(const Json &envelope) {
  if (!envelope.is_object()) {
    throw Error("protocol_error", "Model preparation request must be an object");
  }
  const auto &idValue = envelope.at("id");
  if (!idValue.is_string()) {
    throw Error("protocol_error",
                "Model preparation request id must be a string");
  }
  const auto &manifestValue = envelope.at("manifest");
  if (!manifestValue.is_array() || manifestValue.size() > MaxManifestEntries) {
    throw Error("validation_error", "Model manifest must be a bounded array");
  }

  BrowserModelRequest request;
  request.id = idValue.get<std::string>();
  request.manifest.reserve(manifestValue.size());
  for (const auto &entryValue : manifestValue) {
    if (!entryValue.is_object()) {
      throw Error("validation_error", "Manifest entry must be an object");
    }
    BrowserAssetManifestEntry entry;
    entry.id = entryValue.at("id").get<std::string>();
    entry.kind = entryValue.at("kind").get<std::string>();
    entry.digest = entryValue.at("digest").get<std::string>();
    entry.path = entryValue.at("path").get<std::string>();
    entry.size = readUnsignedInteger(
        entryValue.at("size"),
        "Manifest entry size must be a non-negative integer");

    if (const auto deps = entryValue.find("dependencies");
        deps != entryValue.end()) {
      if (!deps->is_array()) {
        throw Error("validation_error",
                    "Manifest entry dependencies must be an array");
      }
      entry.dependencies.reserve(deps->size());
      for (const auto &dep : *deps) {
        entry.dependencies.push_back(dep.get<std::string>());
      }
    }

    if (const auto settings = entryValue.find("importSettings");
        settings != entryValue.end()) {
      if (!settings->is_object()) {
        throw Error("validation_error",
                    "Manifest entry importSettings must be an object");
      }
      BrowserAssetImportSettings parsed;
      parsed.maxVertices = readOptionalLimit(*settings, "maxVertices");
      parsed.maxIndices = readOptionalLimit(*settings, "maxIndices");
      parsed.maxNodes = readOptionalLimit(*settings, "maxNodes");
      entry.importSettings = parsed;
    }

    request.manifest.push_back(std::move(entry));
  }
  return request;
}

Json browserModelResultToJson(const BrowserModelResult &result) {
  Json meshes = Json::array();
  for (const auto &mesh : result.meshes) {
    Json primitives = Json::array();
    for (const auto &primitive : mesh) {
      Json vertices = Json::array();
      for (const auto &vertex : primitive.vertices) {
        Json preparedVertex{{"position", vertex.position},
                            {"normal", vertex.normal},
                            {"uv", vertex.uv},
                            {"joints", vertex.joints},
                            {"weights", vertex.weights}};
        if (primitive.hasVertexColors) {
          preparedVertex["color"] = vertex.color;
        }
        vertices.push_back(std::move(preparedVertex));
      }
      primitives.push_back({{"vertices", std::move(vertices)},
                            {"indices", primitive.indices},
                            {"material", primitive.material}});
    }
    meshes.push_back(std::move(primitives));
  }

  Json materials = Json::array();
  for (const auto &material : result.materials) {
    Json entry{{"color", material.color},
               {"metallic", material.metallic},
               {"roughness", material.roughness},
               {"image", material.image},
               {"doubleSided", material.doubleSided},
               {"emissive", material.emissive},
               {"normalImage", material.normalImage},
               {"normalScale", material.normalScale},
               {"alphaMode", material.alphaMode},
               {"alphaCutoff", material.alphaCutoff},
               {"baseColorSampler", encodeSampler(material.baseColorSampler)},
               {"normalSampler", encodeSampler(material.normalSampler)}};
    if (material.emissiveStrength != 1) {
      entry["emissiveStrength"] = material.emissiveStrength;
    }
    if (material.metallicRoughnessImage >= 0) {
      entry["metallicRoughnessImage"] = material.metallicRoughnessImage;
      entry["metallicRoughnessSampler"] =
          encodeSampler(material.metallicRoughnessSampler);
    }
    materials.push_back(std::move(entry));
  }

  Json images = Json::array();
  for (const auto &image : result.images) {
    images.push_back(
        {{"mimeType", image.mimeType},
         {"source",
          {{"assetId", image.source.assetId},
           {"offset", image.source.offset},
           {"length", image.source.length},
           {"digest", image.source.digest}}}});
  }

  Json nodes = Json::array();
  for (const auto &node : result.nodes) {
    nodes.push_back({{"local", node.local},
                     {"children", node.children},
                     {"mesh", node.mesh},
                     {"skin", node.skin}});
  }

  Json skins = Json::array();
  for (const auto &skin : result.skins) {
    skins.push_back({{"joints", skin.joints},
                     {"inverseBind", skin.inverseBind}});
  }

  Json animations = Json::array();
  for (const auto &animation : result.animations) {
    Json channels = Json::array();
    for (const auto &channel : animation.channels) {
      channels.push_back({{"node", channel.node},
                          {"path", channel.path},
                          {"interpolation", channel.interpolation},
                          {"times", channel.times},
                          {"values", channel.values}});
    }
    animations.push_back({{"name", animation.name},
                          {"duration", animation.duration},
                          {"channels", std::move(channels)}});
  }

  return {{"meshes", std::move(meshes)},
          {"materials", std::move(materials)},
          {"images", std::move(images)},
          {"nodes", std::move(nodes)},
          {"roots", result.roots},
          {"skins", std::move(skins)},
          {"animations", std::move(animations)},
          {"source", result.source}};
}

Json prepareBrowserModel(const Json &envelope) {
#ifndef __EMSCRIPTEN__
  (void)envelope;
  throw Error("unavailable_capability",
              "Model preparation requires the isolated browser filesystem");
#else
  return browserModelResultToJson(
      prepareBrowserModelTyped(browserModelRequestFromJson(envelope)));
#endif
}

} // namespace nodetool::game
