#pragma once

// Worker-only document open. timeline.get and parsing finish before media
// resolution or downloads start. Model adoption binds pendingMedia, which
// resolves once and delivers readable leases through a Host Receiver.
// Picture uses a ready versioned proxy, otherwise the original. Legacy
// audio-less proxies leave audio on the original. Package media uses the
// Package variant. Pending clips draw placeholders.
//
// report records the document phase. currentReport() also includes per-clip
// ready, pending or error state and its Errc code, plus media progress counts.
// downloadsBeforeDocument stays zero. Probing happens in the decoder after
// lease delivery, so document-phase downloadMs and probeMs are zero.

#include "model/TimelineTypes.h"
#include "server/CacheRoot.h"
#include <nodetool/documents/documents.h>
#include <nodetool/media/media.h>
#include <nodetool/media/remote.h>

#include <QJsonObject>
#include <QString>
#include <QUrl>

#include <functional>
#include <memory>
#include <optional>
#include <string>
#include <vector>

namespace nodetool::session {
class ServerSession;
}

namespace nt::server {

struct ServerOpenOptions {
    QUrl server;
    QString timelineId;
    AssetCacheRoot cacheRoot;
    QString token;
    bool probeMedia = true;  // retained for callers. Decoders now probe after delivery.
    QString expectedInstance;
    // Set for a cloud timeline: each request is authorized through the account.
    RpcAuthorizer authorizer;
    QString accountKey = {};
    std::stop_token stop = {};
    // Supplies a fresh transport for document reads and for the media session.
    std::function<std::unique_ptr<nodetool::media::remote::Transport>()> transport = {};
    // Optional shared Host handles (Local Datastore or Remote ServerSession).
    // When supplied, openServerTimeline reads the document through `documents`
    // and binds clip media directly to `media`.
    std::shared_ptr<nodetool::documents::Documents> documents = {};
    std::shared_ptr<nodetool::MediaStore> media = {};
    std::shared_ptr<nodetool::session::ServerSession> session = {};
    // Optional relative backup namespace (e.g. "local/<dbHash>/<userId>") used for
    // the last-load raw document backup instead of "<serverKey>/<userKey>".
    QString rawBackupSubdir = {};
};

struct ServerOpenResult {
    std::optional<Timeline> timeline;
    QString error;        // a load error; the timeline is absent
    bool unsupportedColorSpaceVersion = false;
    QString unsupportedColorSpaceVersionText;
    QJsonObject report;   // the loader report, also on a load error
    QJsonObject currentReport() const { return timeline && timeline->pendingMedia ? timeline->pendingMedia->report() : report; }
    std::vector<AssetCacheRoot::Lease> mediaLeases; // compatibility field, empty for deferred loads
};

// Compatibility probe signature. Deferred loads leave probing to the decoder.
using MediaProbe = std::function<QString(const std::string& path)>;

// Blocking document read. Call on a worker with options.stop. Net owns its
// own event loop. This function never starts a nested Qt event loop.
ServerOpenResult openServerTimeline(const ServerOpenOptions& options, const MediaProbe& probe = {});
// Resolve a recovered local document's assets without fetching or replacing
// the current server timeline or its last-load raw backup.
ServerOpenResult resolveTimelineDocumentMedia(const ServerOpenOptions& options, const QJsonObject& raw,
                                              const MediaProbe& probe = {});

// Normalize a supported asset reference for assets.get.
QString assetIdForReference(const QString& reference);

// The D33 version of an original: a hash of `updated_at`, `size` and
// `content_type` from `assets.get`.
QString originalVersion(const QJsonObject& asset);

}  // namespace nt::server
