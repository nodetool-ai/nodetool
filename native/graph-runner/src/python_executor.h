#pragma once

#include "host/paths.h"
#include "nodetool/context_options.h"
#include "nodetool/graph_runner.h"

#include <nlohmann/json.hpp>

#include <cstdint>
#include <map>
#include <optional>
#include <stop_token>
#include <string>
#include <string_view>
#include <vector>

namespace gr::python {

// Host directories, secrets, and asset resolvers snapshotted for
// PythonNodeExecutor at installPythonBridge() time.
//
// Thread affinity: immutable after construction (thread-safe to read from any
// thread; assetLocalPath callback is thread-safe per HostOptions contract).
struct ExecutorHostConfig {
  std::string workspaceDir;
  std::vector<std::string> readRoots;
  std::string assetDir;
  std::string packageAssetsDir;
  std::string packageMediaCacheDir;
  std::string userId;
  std::map<std::string, std::string> secrets;
  HostOptions::AssetLocalPath assetLocalPath;
};

// Prepared wire payload ready to send in a Python worker `execute` /
// `execute.stream` frame.
struct PreparedExecution {
  nlohmann::json fields = nlohmann::json::object();
  nlohmann::json blobs = nlohmann::json::object();
  nlohmann::json secrets = nlohmann::json::object();
};

// Materialized outputs ready to cross the C++/QuickJS ContextResult boundary.
struct MaterializedOutputs {
  nlohmann::json outputs = nlohmann::json::object();
  std::vector<host::ContextBlob> blobs;
};

// Normalized media kind from a NodeTool type alias ("ImageRef" -> "image", etc.).
[[nodiscard]] std::optional<std::string> normalizeMediaOutputType(std::string_view outputType);
[[nodiscard]] std::string extensionForMediaType(std::string_view mediaType);
[[nodiscard]] std::string mimeForMediaType(std::string_view mediaType);
[[nodiscard]] std::optional<std::string> mimeForFormat(std::string_view format);
[[nodiscard]] std::optional<std::string> refFormat(const nlohmann::json* ref);

// Prototype-pollution guard: rejects "__proto__", "constructor", "prototype".
[[nodiscard]] bool isForbiddenObjectKey(std::string_view key) noexcept;
void stripForbiddenKeys(nlohmann::json& value);

// Implicit secrets automatically injected for specific node namespaces
// (e.g. "huggingface.*" -> {"HF_TOKEN"}).
[[nodiscard]] std::vector<std::string> implicitSecrets(std::string_view nodeType);

// Replaces `{"__blob__": idx}` markers with native nlohmann::json::binary values.
void attachContextBlobs(nlohmann::json& root, const std::vector<host::ContextBlob>& blobs);

// Extracts nlohmann::json::binary values into `blobs` and replaces each with
// `{"__blob__": idx}` so QuickJS restores Uint8Array without base64 overhead.
void extractContextBlobs(nlohmann::json& root, std::vector<host::ContextBlob>& blobs);

// Native C++ implementation of PythonNodeExecutor input loading, secret
// resolution, and output asset materialization.
//
// Thread affinity: thread-safe. All configuration and canonical roots are
// immutable after construction.
class PythonNodeExecutor {
public:
  explicit PythonNodeExecutor(ExecutorHostConfig config);

  // Prepares `fields`, `blobs`, and `secrets` for a Python worker execute call.
  // Loads MediaRef inputs directly in C++ (asset://, asset_id, file:// confined
  // to workspaceDir+readRoots, package:// confined to packageAssetsDir, data:,
  // or inline ContextBlob) and resolves requiredSettings + implicitSecrets from
  // HostOptions::secrets.
  [[nodiscard]] PreparedExecution prepareExecution(
      std::string_view nodeType,
      const nlohmann::json& inputs,
      const std::vector<host::ContextBlob>& inputBlobs,
      const std::vector<std::string>& requiredSettings,
      std::stop_token stop) const;

  // Loads bytes for a single MediaRef JSON object directly in C++, or returns
  // std::nullopt when the ref has no readable byte source.
  [[nodiscard]] std::optional<std::vector<std::uint8_t>> loadMediaRefBytes(
      const nlohmann::json& ref,
      std::stop_token stop) const;

  // Materializes output blobs into `assetDir` (`<32-hex><ext>`, returning
  // `{type, uri: "asset://<id>", asset_id: "<id>", format?}`), or keeps inline
  // `{"__blob__": idx}` when `assetDir` is empty. Reattaches nested `blob://<key>`
  // references and strips forbidden prototype keys.
  [[nodiscard]] MaterializedOutputs materializeOutputs(
      const nlohmann::json& rawOutputs,
      const std::map<std::string, std::vector<std::uint8_t>>& rawBlobs,
      const std::map<std::string, std::string>& outputTypes) const;

private:
  [[nodiscard]] std::optional<std::vector<std::uint8_t>> loadAssetBytes(
      std::string_view uriOrKey,
      std::string_view assetId,
      std::string_view mediaType,
      std::stop_token stop) const;

  [[nodiscard]] std::optional<std::vector<std::uint8_t>> loadPackageAssetBytes(
      std::string_view packageUri) const;

  [[nodiscard]] std::optional<std::vector<std::uint8_t>> loadConfinedLocalFile(
      std::string_view uriOrPath,
      const std::vector<host::Root>& roots,
      const std::string& cwd,
      bool noSymlinks) const;

  [[nodiscard]] nlohmann::json storeOrInlineBlob(
      const std::vector<std::uint8_t>& bytes,
      const nlohmann::json* carriedRef,
      const std::optional<std::string>& mediaType) const;

  ExecutorHostConfig config_;
  std::vector<host::Root> fileReadRoots_;
  std::vector<host::Root> assetReadRoots_;
  std::vector<host::Root> assetWriteRoots_;
  std::vector<host::Root> assetLocalPathRoots_;
  std::vector<host::Root> packageAssetRoots_;
  std::vector<host::Root> packageMediaCacheRoots_;
};

}  // namespace gr::python
