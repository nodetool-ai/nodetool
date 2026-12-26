#pragma once

// The asset writes of a host: the Library's import, rename, move, favorite,
// tags, folders, delete and relink. One interface with two implementations,
// as Providers in services.h:
// - assets::server: the server's tRPC procedures and POST /api/assets, for a
//   Remote host.
// - assets::local: the daemon's assets.* methods, for a local host.
// A panel calls the group and never asks which host it has. A write that
// the host cannot do answers Unsupported, with a message to show as-is and
// the missing method in Error::subject.
//
// A local host renames, moves, marks favorites, makes folders, deletes and
// relinks through the daemon's assets.manage.v1 (gap C1 of
// docs/plans/native-apps/daemon-native-store.md). A daemon from before that
// capability imports and writes metadata only.

#include <nodetool/core/result.h>
#include <nodetool/rows/rows.h>

#include <cstdint>
#include <functional>
#include <memory>
#include <optional>
#include <string>
#include <string_view>
#include <utility>

namespace nodetool::session {
class ServerSession;
}

namespace nodetool::app {

enum class AssetWrite : std::uint8_t { Import, Rename, Move, Favorite, Metadata, CreateFolder, Delete, Relink, Replace };

// One local file to import. Immutable value.
struct AssetImport {
    std::string file;         // absolute path on this computer
    std::string name;         // empty: the file's name
    std::string contentType;  // empty: from the file's name and bytes
    std::string projectId;    // empty: the server's default, Personal on a local host
    std::string parentId;     // empty: the root of the library
    std::string workflowId;   // empty: none
    std::string metadata;     // a JSON object as text, such as the generation-context mark. Empty: none.
    std::optional<double> duration;  // media duration in seconds when known
};

// The answer of an import. Immutable value.
struct ImportedAsset {
    std::string asset;    // the asset row as JSON text
    std::string warning;  // a step after the import failed, such as the video proxy. Empty: none.
};

// Thread affinity: thread-safe. No method blocks, except that importFile
// reads the file's type and size on the calling thread. Each Op completes on
// a network or daemon thread: deliver it with Op::then(receiver), or wait on
// a Worker thread. Dropping the Op cancels the call. Every answer that is an
// asset row is its JSON text.
class Assets {
public:
    explicit Assets(std::weak_ptr<rows::Rows> rows = {}) : m_rows(std::move(rows)) {}
    virtual ~Assets() = default;
    Op<rows::RowPage> list(rows::ListOptions options = {}, Priority priority = Priority::Default);
    // A case-insensitive literal name substring across the selected folders.
    Op<rows::RowPage> search(std::string text, rows::ListOptions options = {}, Priority priority = Priority::Interactive);
    Subscription watch(std::shared_ptr<Receiver> on, std::function<void(const rows::RowEvent&)> fn);
    // Clears the marker using metadata CAS. The asset and its bytes are retained.
    Op<std::string> removeEntityMarker(std::string id, std::string expectedMetadata);
    // Replace bytes in place, keeping the asset id and metadata.
    virtual Op<std::string> replaceFile(std::string id, AssetImport file);
    virtual bool supports(AssetWrite write) const = 0;
    virtual Op<ImportedAsset> importFile(AssetImport file) = 0;
    virtual Op<std::string> rename(std::string id, std::string name) = 0;
    // `parentId` is a folder's id, or the owner's id for the root.
    virtual Op<std::string> move(std::string id, std::string parentId) = 0;
    virtual Op<std::string> setFavorite(std::string id, bool favorite) = 0;
    // Replaces the metadata when the stored metadata still equals `expected`.
    // Both are JSON text, `expected` is "null" for none. Conflict otherwise.
    virtual Op<std::string> updateMetadata(std::string id, std::string expected, std::string metadata) = 0;
    // `parentId` empty: the root of the library.
    virtual Op<std::string> createFolder(std::string name, std::string projectId, std::string parentId) = 0;
    virtual Op<void> remove(std::string id) = 0;
    // Points an offline asset at its file's new place.
    virtual Op<std::string> relink(std::string id, std::string path) = 0;

private:
    // Borrow the host's read facade without extending its shutdown lifetime.
    const std::weak_ptr<rows::Rows> m_rows;
};

namespace assets {

// One tRPC call: `input` and the answer are JSON text, as
// ServerSession::callTrpc answers `result.data`.
using Call = std::function<Op<std::string>(std::string procedure, std::string input, bool mutation)>;
// POST /api/assets. With a `file`, the body is multipart: `fields` as the
// `json` part and the file as the `file` part, typed `contentType`. Without
// one, the body is `fields`. The answer is the reply's JSON text.
using Post = std::function<Op<std::string>(std::string fields, std::string file, std::string contentType)>;
// One daemon method, such as AppHost::call: the params as JSON text, the
// answer the payload, or the result object when there is no payload.
using DaemonCall = std::function<Op<Bytes>(std::string method, std::string params)>;
// Whether the daemon serves `method`, such as AppHost::supports.
using Serves = std::function<bool(std::string_view method)>;

// The Remote group.
std::shared_ptr<Assets> server(Call call, Post post, std::weak_ptr<rows::Rows> rows = {}, Post replace = {});
// The Remote group over a shared session: its tRPC calls, and a streaming
// upload that checks the server's instance as the session does.
std::shared_ptr<Assets> server(std::shared_ptr<session::ServerSession> session, std::weak_ptr<rows::Rows> rows = {});
// The Local group: assets.stage, assets.import, assets.discard,
// assets.updateMetadata, and with assets.manage.v1 assets.createFolder,
// assets.delete and assets.relinkExternal. A write the daemon does not
// serve answers Unsupported.
std::shared_ptr<Assets> local(DaemonCall call, Serves serves, std::weak_ptr<rows::Rows> rows = {});

// The MIME type of a file to import: from its name and its first bytes,
// with glTF named. Reads the file.
std::string contentTypeOf(const std::string& file);

}  // namespace assets

}  // namespace nodetool::app
