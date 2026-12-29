#include "EditorEntityLibrary.h"

#include "../host/EditorHost.h"
#include "../host/HostCall.h"
#include "../host/RowJson.h"
#include "../library/LibraryBrowser.h"

#include <nodetool/protocol/generated/assets_codecs.h>

#include <nlohmann/json.hpp>

#include <QFileInfo>
#include <QJsonArray>    // json-boundary: entity tags and asset arrays
#include <QJsonDocument> // json-boundary: asset row and metadata JSON codec
#include <QMimeDatabase>
#include <QPointer>
#include <QSet>

#include <algorithm>
#include <string>
#include <utility>

namespace nodetool::node_editor {
namespace {

constexpr auto kMarkerKey = "nodetool_entity";

bool isValidKind(const QString &kind) {
    return kind == QLatin1String("character") || kind == QLatin1String("location") ||
           kind == QLatin1String("style") || kind == QLatin1String("prop");
}

QVariantMap parseEntityRow(const QJsonObject &asset) { // json-boundary: asset row -> EntitySource row
    const QString id = asset.value(QLatin1String("id")).toString();
    const auto marker = asset.value(QLatin1String("metadata")).toObject().value(QLatin1String(kMarkerKey)).toObject();
    const QString kind = marker.value(QLatin1String("kind")).toString();
    const QString name = marker.value(QLatin1String("name")).toString().trimmed();
    const QString descriptor = marker.value(QLatin1String("descriptor")).toString().trimmed();
    if (id.isEmpty() || !isValidKind(kind) || name.isEmpty() || descriptor.isEmpty()) { return {}; }

    QStringList tags;
    for (const auto &entry : marker.value(QLatin1String("tags")).toArray()) {
        const QString tag = entry.toString().trimmed();
        if (!tag.isEmpty() && !tags.contains(tag)) { tags.append(tag); }
    }
    const QString refId = marker.value(QLatin1String("reference_asset_id")).toString();
    QVariantMap row{
        {QStringLiteral("id"), id},
        {QStringLiteral("kind"), kind},
        {QStringLiteral("name"), name},
        {QStringLiteral("descriptor"), descriptor},
        {QStringLiteral("tags"), tags},
        {QStringLiteral("referenceAssetId"), refId.isEmpty() ? id : refId},
    };
    if (marker.value(QLatin1String("voice_id")).isString()) {
        row.insert(QStringLiteral("voice_id"), marker.value(QLatin1String("voice_id")).toString());
    } else {
        row.insert(QStringLiteral("voice_id"), QString());
    }
    return row;
}

bool hasValidMarker(const QJsonObject &asset) {
    return !parseEntityRow(asset).isEmpty();
}

QString resolveAssetImageUrl(const QJsonObject &asset, const QUrl &baseUrl, bool isLocal) { // json-boundary: asset URL decode
    QString raw = asset.value(QLatin1String("thumb_url")).toString();
    if (raw.isEmpty()) { raw = asset.value(QLatin1String("get_url")).toString(); }
    if (!raw.isEmpty()) {
        const QUrl parsed(raw);
        if (parsed.isValid() &&
            (parsed.scheme() == QLatin1String("file") || parsed.scheme() == QLatin1String("http") ||
             parsed.scheme() == QLatin1String("https") || parsed.scheme() == QLatin1String("image"))) {
            return parsed.toString();
        }
        if (!baseUrl.isEmpty()) { return baseUrl.resolved(parsed).toString(); }
    }
    const QString id = asset.value(QLatin1String("id")).toString();
    if (isLocal && !id.isEmpty()) {
        return QStringLiteral("image://%1/%2?kind=image").arg(QString::fromLatin1(kLocalPreviewProvider), id);
    }
    return {};
}

QJsonArray decodeAssetsArray(const nodetool::Bytes &bytes) { // json-boundary: rows getMany payload
    QJsonArray out;
    const auto view = bytes.view();
    if (view.empty()) { return out; }
    const std::string_view text(reinterpret_cast<const char *>(view.data()), view.size()); // NOLINT(cppcoreguidelines-pro-type-reinterpret-cast): UTF-8 JSON bytes
    const nlohmann::json parsed = nlohmann::json::parse(text, nullptr, false);
    if (parsed.is_discarded() || !parsed.is_array()) { return out; }
    for (const auto &entry : parsed) {
        if (!entry.is_object()) { continue; }
        const auto typed = nodetool::protocol::assets::fromJson_AssetResponse(entry);
        const std::string dumped = nodetool::protocol::assets::toJson_AssetResponse(typed).dump();
        const auto obj = QJsonDocument::fromJson(QByteArray::fromStdString(dumped)).object();
        if (!obj.isEmpty()) { out.append(obj); }
    }
    return out;
}

QString errorOf(const nodetool::Error &err) {
    return err.message.empty() ? QStringLiteral("The server did not answer.") : QString::fromStdString(err.message);
}

} // namespace

// Shared across sequential UI-thread pagination callbacks for one list load.
struct EditorEntityLibrary::PageLoadState {
    quint64 revision = 0;
    quint64 epoch = 0;
    bool images = false;
    QString scope;
    Backend backend;
    QJsonArray assets; // json-boundary: accumulated asset rows
    QSet<QString> seenIds;
    QSet<QString> seenCursors;
};

// Shared across sequential UI-thread CAS retry callbacks for one write operation.
struct EditorEntityLibrary::WriteState {
    quint64 epoch = 0;
    QVariantMap draft;
    WriteMode mode = WriteMode::Save;
    bool creating = false;
    QString id;
    QString scope;
    QString prefix;
    bool hasBaseline = false;
    QJsonObject baseline;   // json-boundary: baseline marker
    QJsonObject restoring;  // json-boundary: restored marker
    QJsonValue firstMarker; // json-boundary: first observed marker
    int attempt = 0;
    Backend backend;
};

EditorEntityLibrary::EditorEntityLibrary(QObject *parent)
    : EntitySource(parent), m_receiver(nodetool::qt::Receiver::create(this)) {}

EditorEntityLibrary::~EditorEntityLibrary() {
    m_tasks.clear();
}

void EditorEntityLibrary::track(nodetool::Task task) {
    std::erase_if(m_tasks, [](const nodetool::Task &t) { return !t.pending(); });
    m_tasks.push_back(std::move(task));
}

void EditorEntityLibrary::setHost(const std::shared_ptr<EditorHost> &host) {
    if (!m_hasTestBackend && m_host.lock() == host) { return; }
    m_hasTestBackend = false;
    m_testBackend = {};
    m_host = host;
    const bool shouldReload = m_loaded;
    resetState();
    if (shouldReload && configured()) { reload(); }
}

void EditorEntityLibrary::setBackendForTest(Backend backend) {
    m_host.reset();
    m_hasTestBackend = true;
    m_testBackend = std::move(backend);
    resetState();
}

void EditorEntityLibrary::setProjectId(const QString &id) {
    if (m_projectId == id) { return; }
    m_projectId = id;
    emit projectIdChanged();
    const bool shouldReload = m_loaded;
    resetState();
    if (shouldReload && configured()) { reload(); }
}

QString EditorEntityLibrary::effectiveProjectId() const {
    return m_projectId.trimmed().isEmpty() ? QStringLiteral("default") : m_projectId.trimmed();
}

EditorEntityLibrary::Backend EditorEntityLibrary::activeBackend() const {
    if (m_hasTestBackend) { return m_testBackend; }
    const auto host = m_host.lock();
    if (!host) { return {}; }
    Backend out;
    out.isLocal = host->isLocal();
    out.baseUrl = host->baseUrl();
    out.rows = host->rows();
    out.assets = host->app().assets();
    std::weak_ptr<EditorHost> weak = host;
    if (!host->isLocal()) {
        out.trpc = [weak](const QString &procedure, const QJsonObject &input, bool mutation) -> nodetool::Op<QJsonValue> { // json-boundary: tRPC wire values
            const auto live = weak.lock();
            if (!live) { return rowjson::failedOp<QJsonValue>(nodetool::Error{nodetool::Errc::Cancelled, "host closed", {}}); }
            return mutation ? live->rpc().mutate(procedure, input) : live->rpc().query(procedure, input);
        };
    }
    out.upload = [weak](const QString &filePath, const QJsonObject &fields) -> nodetool::Op<QByteArray> { // json-boundary: asset upload metadata
        const auto live = weak.lock();
        if (!live) { return rowjson::failedOp<QByteArray>(nodetool::Error{nodetool::Errc::Cancelled, "host closed", {}}); }
        return uploadAsset(live, QStringLiteral("/api/assets"), filePath, fields);
    };
    out.assignProject = [weak](const QString &projectId, const QString &entityId) -> nodetool::Op<void> {
        const auto live = weak.lock();
        if (!live) { return rowjson::failedOp<void>(nodetool::Error{nodetool::Errc::Cancelled, "host closed", {}}); }
        const QJsonObject params{{QStringLiteral("projectId"), projectId},
                                 {QStringLiteral("type"), QStringLiteral("entity")},
                                 {QStringLiteral("ref"), entityId}}; // json-boundary: project assignment
        nodetool::Completion<void> done;
        auto op = done.operation();
        if (live->isLocal()) {
            (void)daemonCallBytes(live, QStringLiteral("projects.assignDocument"), params)
                .forward([done](nodetool::Result<QByteArray> reply) {
                    if (!reply) { done.complete(reply.error()); }
                    else { done.complete(nodetool::Result<void>{}); }
                });
        } else {
            (void)live->rpc().mutate(QStringLiteral("projects.assignDocument"), params)
                .forward([done](nodetool::Result<QJsonValue> reply) {
                    if (!reply) { done.complete(reply.error()); }
                    else { done.complete(nodetool::Result<void>{}); }
                });
        }
        return op;
    };
    return out;
}

bool EditorEntityLibrary::configured() const {
    if (m_hasTestBackend) {
        return static_cast<bool>(m_testBackend.rows) || static_cast<bool>(m_testBackend.trpc);
    }
    const auto host = m_host.lock();
    return host != nullptr && (host->rows() != nullptr || !host->isLocal());
}

QString EditorEntityLibrary::removedName() const {
    if (m_removed.isEmpty()) { return {}; }
    const QString name = m_removed.last().marker.value(QLatin1String("name")).toString();
    return name.isEmpty() ? QStringLiteral("Untitled") : name;
}

void EditorEntityLibrary::clearActionError() {
    if (m_actionError.isEmpty()) { return; }
    m_actionError.clear();
    emit changed();
}

void EditorEntityLibrary::resetState() {
    ++m_scopeEpoch;
    ++m_revision;
    ++m_imagesRevision;
    m_tasks.clear();
    m_loaded = false;
    m_loading = false;
    m_imagesLoading = false;
    m_saving = false;
    m_uploading = false;
    m_uploadRefreshPending = false;
    m_uploadedIds.clear();
    m_uploadError.clear();
    m_error.clear();
    m_imagesError.clear();
    m_saveError.clear();
    m_actionError.clear();
    m_listedMarkers.clear();
    m_removed.clear();
    m_removing.clear();
    if (!m_entities.isEmpty()) { m_entities.clear(); emit entitiesChanged(); }
    if (!m_images.isEmpty()) { m_images.clear(); emit imagesChanged(); }
    if (!m_imageUrls.isEmpty()) { m_imageUrls.clear(); emit imageUrlsChanged(); }
    emit changed();
}

void EditorEntityLibrary::ensureLoaded() {
    if (!m_loaded) { reload(); }
}

void EditorEntityLibrary::reload() {
    m_loaded = true;
    loadList(false);
}

void EditorEntityLibrary::loadImages() {
    loadList(true);
}

void EditorEntityLibrary::resetForDocument(bool reloadNow) {
    resetState();
    if (reloadNow) { reload(); }
}

void EditorEntityLibrary::loadList(bool images) {
    const quint64 revision = images ? ++m_imagesRevision : ++m_revision;
    auto &errorField = images ? m_imagesError : m_error;
    auto &loadingField = images ? m_imagesLoading : m_loading;
    errorField.clear();

    const Backend backend = activeBackend();
    const bool canLoad = static_cast<bool>(backend.trpc) || static_cast<bool>(backend.rows);
    if (!canLoad) {
        loadingField = false;
        errorField = tr("Connect to a server or local project to use entities.");
        emit changed();
        if (images) { finishUpload(); }
        return;
    }

    loadingField = true;
    emit changed();

    auto state = std::make_shared<PageLoadState>();
    state->revision = revision;
    state->epoch = m_scopeEpoch;
    state->images = images;
    state->scope = effectiveProjectId();
    state->backend = backend;
    fetchNextPage(state, {});
}

void EditorEntityLibrary::fetchNextPage(const std::shared_ptr<PageLoadState> &state, const QString &cursor) {
    const QPointer<EditorEntityLibrary> guard(this);
    if (state->backend.trpc && !state->backend.isLocal) {
        QJsonObject query{{QStringLiteral("query"), QString()},
                          {QStringLiteral("page_size"), 200},
                          {QStringLiteral("project_id"), state->scope}}; // json-boundary: assets.search input
        if (state->images) {
            query.insert(QStringLiteral("content_type"), QStringLiteral("image"));
        } else {
            query.insert(QStringLiteral("kind"), QStringLiteral("entity"));
        }
        if (!cursor.isEmpty()) { query.insert(QStringLiteral("cursor"), cursor); }
        track(state->backend.trpc(QStringLiteral("assets.search"), query, false)
                  .then(m_receiver, [guard, state](nodetool::Result<QJsonValue> reply) {
                      auto *self = guard.data();
                      if (!self || self->m_scopeEpoch != state->epoch ||
                          state->revision != (state->images ? self->m_imagesRevision : self->m_revision)) {
                          return;
                      }
                      if (!reply || !reply.value().isObject()) {
                          self->finishListLoad(state, reply ? tr("Invalid asset list response.") : errorOf(reply.error()));
                          return;
                      }
                      const auto obj = reply.value().toObject();
                      for (const auto &entry : obj.value(QLatin1String("assets")).toArray()) {
                          const auto asset = entry.toObject();
                          const QString id = asset.value(QLatin1String("id")).toString();
                          if (!id.isEmpty() && state->seenIds.contains(id)) { continue; }
                          if (!id.isEmpty()) { state->seenIds.insert(id); }
                          state->assets.append(asset);
                      }
                      QString next = obj.value(QLatin1String("next_cursor")).toString();
                      if (next.isEmpty()) { next = obj.value(QLatin1String("next")).toString(); }
                      if (!next.isEmpty() && !state->seenCursors.contains(next)) {
                          state->seenCursors.insert(next);
                          self->fetchNextPage(state, next);
                          return;
                      }
                      self->finishListLoad(state, {});
                  }));
        return;
    }

    if (!state->backend.rows) {
        finishListLoad(state, tr("No asset host available."));
        return;
    }
    QJsonObject query{{QStringLiteral("project_id"), state->scope},
                      {QStringLiteral("content_type"), QStringLiteral("image")}}; // json-boundary: list query
    if (!cursor.isEmpty()) { query.insert(QStringLiteral("cursor"), cursor); }
    nodetool::rows::ListOptions opts;
    opts.rawQueryJson = QJsonDocument(query).toJson(QJsonDocument::Compact).toStdString();
    track(state->backend.rows->listPage(nodetool::rows::Kind::Asset, std::move(opts), nodetool::Priority::Interactive)
              .then(m_receiver, [guard, state](nodetool::Result<nodetool::rows::RowPage> page) {
                  auto *self = guard.data();
                  if (!self || self->m_scopeEpoch != state->epoch ||
                      state->revision != (state->images ? self->m_imagesRevision : self->m_revision)) {
                      return;
                  }
                  if (!page) {
                      self->finishListLoad(state, errorOf(page.error()));
                      return;
                  }
                  const auto decoded = rowjson::assets(page.value());
                  if (!decoded) {
                      self->finishListLoad(state, errorOf(decoded.error()));
                      return;
                  }
                  for (const auto &entry : decoded.value()) {
                      const auto asset = entry.toObject();
                      const QString id = asset.value(QLatin1String("id")).toString();
                      if (!id.isEmpty() && state->seenIds.contains(id)) { continue; }
                      if (!id.isEmpty()) { state->seenIds.insert(id); }
                      state->assets.append(asset);
                  }
                  const QString next = page.value().hasMore ? QString::fromStdString(page.value().nextCursor) : QString();
                  if (!next.isEmpty() && !state->seenCursors.contains(next)) {
                      state->seenCursors.insert(next);
                      self->fetchNextPage(state, next);
                      return;
                  }
                  self->finishListLoad(state, {});
              }));
}

void EditorEntityLibrary::finishListLoad(const std::shared_ptr<PageLoadState> &state, const QString &error) {
    if (m_scopeEpoch != state->epoch ||
        state->revision != (state->images ? m_imagesRevision : m_revision)) {
        return;
    }
    const QString formattedError = error.isEmpty()
        ? QString()
        : ((state->images ? tr("Could not load images. ") : tr("Could not load entities. ")) + error);
    if (state->images) {
        m_imagesError = formattedError;
        m_imagesLoading = false;
    } else {
        m_error = formattedError;
        m_loading = false;
    }

    QStringList missingRefIds;
    if (formattedError.isEmpty()) {
        QVariantList rows;
        QVariantMap urls = m_imageUrls;
        QHash<QString, QJsonObject> markers;
        QSet<QString> seen;

        for (const auto &entry : state->assets) {
            const auto asset = entry.toObject();
            const QString id = asset.value(QLatin1String("id")).toString();
            if (id.isEmpty()) { continue; }
            seen.insert(id);
            const QString url = resolveAssetImageUrl(asset, state->backend.baseUrl, state->backend.isLocal);
            if (!url.isEmpty() || !urls.contains(id)) { urls.insert(id, url); }

            if (state->images) {
                if (asset.value(QLatin1String("content_type")).toString().startsWith(QLatin1String("image/"))) {
                    rows.append(QVariantMap{
                        {QStringLiteral("id"), id},
                        {QStringLiteral("name"), asset.value(QLatin1String("name")).toString()},
                        {QStringLiteral("url"), url},
                        {QStringLiteral("isEntity"), hasValidMarker(asset)},
                    });
                }
            } else {
                const auto entityRow = parseEntityRow(asset);
                if (!entityRow.isEmpty()) {
                    rows.append(entityRow);
                    markers.insert(id, asset.value(QLatin1String("metadata")).toObject()
                                            .value(QLatin1String(kMarkerKey)).toObject());
                    const QString refId = entityRow.value(QStringLiteral("referenceAssetId")).toString();
                    if (!refId.isEmpty() && !seen.contains(refId) && !urls.contains(refId)) {
                        missingRefIds.append(refId);
                    }
                }
            }
        }

        if (state->images) {
            if (m_images != rows) { m_images = rows; emit imagesChanged(); }
        } else {
            m_listedMarkers = std::move(markers);
            if (m_entities != rows) { m_entities = rows; emit entitiesChanged(); }
        }
        if (m_imageUrls != urls) { m_imageUrls = urls; emit imageUrlsChanged(); }
    }

    emit changed();
    if (!missingRefIds.isEmpty()) { resolveImages(missingRefIds); }
    if (state->images) { finishUpload(); }
}

void EditorEntityLibrary::resolveImages(const QStringList &ids) {
    QStringList wanted;
    for (const auto &id : ids) {
        if (!id.isEmpty() && !m_imageUrls.contains(id) && !wanted.contains(id)) { wanted.append(id); }
    }
    if (wanted.isEmpty()) { return; }

    const Backend backend = activeBackend();
    if (backend.isLocal && !backend.rows) {
        bool updated = false;
        for (const auto &id : wanted) {
            m_imageUrls.insert(id, QStringLiteral("image://%1/%2?kind=image")
                                       .arg(QString::fromLatin1(kLocalPreviewProvider), id));
            updated = true;
        }
        if (updated) { emit imageUrlsChanged(); }
        return;
    }
    if (!backend.rows) { return; }

    std::vector<std::string> wantedStd;
    wantedStd.reserve(static_cast<std::size_t>(wanted.size()));
    for (const auto &id : wanted) { wantedStd.push_back(id.toStdString()); }

    const quint64 epoch = m_scopeEpoch;
    const QUrl baseUrl = backend.baseUrl;
    const bool isLocal = backend.isLocal;
    const QPointer<EditorEntityLibrary> guard(this);
    track(backend.rows->getMany(nodetool::rows::Kind::Asset, wantedStd, nodetool::Priority::Default)
              .then(m_receiver, [guard, epoch, baseUrl, isLocal](nodetool::Result<nodetool::Bytes> reply) {
                  if (!guard || guard->m_scopeEpoch != epoch || !reply) { return; }
                  bool updated = false;
                  for (const auto &entry : decodeAssetsArray(reply.value())) {
                      const auto asset = entry.toObject();
                      const QString id = asset.value(QLatin1String("id")).toString();
                      if (id.isEmpty()) { continue; }
                      const QString url = resolveAssetImageUrl(asset, baseUrl, isLocal);
                      if (guard->m_imageUrls.contains(id) && guard->m_imageUrls.value(id).toString() == url) { continue; }
                      guard->m_imageUrls.insert(id, url);
                      updated = true;
                  }
                  if (updated) { emit guard->imageUrlsChanged(); }
              }));
}

void EditorEntityLibrary::save(const QVariantMap &draft) {
    if (m_saving) { return; }
    m_saveError.clear();
    const QString kind = draft.value(QStringLiteral("kind")).toString();
    if (draft.value(QStringLiteral("name")).toString().trimmed().isEmpty() ||
        draft.value(QStringLiteral("descriptor")).toString().trimmed().isEmpty() ||
        draft.value(QStringLiteral("referenceAssetId")).toString().isEmpty() ||
        !isValidKind(kind)) {
        m_saveError = tr("Choose an image, kind, name and descriptor.");
        emit changed();
        return;
    }
    startWrite(draft, WriteMode::Save);
}

void EditorEntityLibrary::remove(const QString &id) {
    if (id.isEmpty() || m_removing.contains(id)) { return; }
    startWrite({{QStringLiteral("id"), id}}, WriteMode::Remove);
}

void EditorEntityLibrary::undoRemove() {
    if (m_removed.isEmpty() || m_removing.contains(m_removed.last().id)) { return; }
    startWrite({{QStringLiteral("id"), m_removed.last().id}}, WriteMode::Restore);
}

void EditorEntityLibrary::dismissRemoved() {
    if (m_removed.isEmpty()) { return; }
    m_removed.clear();
    emit changed();
}

void EditorEntityLibrary::startWrite(const QVariantMap &draft, WriteMode mode) {
    const bool removing = mode != WriteMode::Save;
    auto &errorField = removing ? m_actionError : m_saveError;
    errorField.clear();

    const Backend backend = activeBackend();
    const bool localWritable = backend.isLocal && backend.assets &&
                               backend.assets->supports(nodetool::app::AssetWrite::Metadata);
    const bool remoteWritable = !backend.isLocal && static_cast<bool>(backend.trpc);
    if (!localWritable && !remoteWritable) {
        errorField = backend.isLocal
            ? tr("This project's data service cannot edit entities.")
            : tr("Connect to a server or local project to edit entities.");
        emit changed();
        return;
    }
    if (const auto host = m_host.lock(); host && host->readOnly()) {
        errorField = tr("This project is read-only (%1).").arg(host->writerLockError());
        emit changed();
        return;
    }

    const bool creating = draft.value(QStringLiteral("id")).toString().isEmpty();
    const QString id = creating ? draft.value(QStringLiteral("referenceAssetId")).toString()
                                : draft.value(QStringLiteral("id")).toString();
    if (removing) { m_removing.insert(id); }
    else { m_saving = true; }
    emit changed();

    auto state = std::make_shared<WriteState>();
    state->epoch = m_scopeEpoch;
    state->draft = draft;
    state->mode = mode;
    state->creating = creating;
    state->id = id;
    state->scope = effectiveProjectId();
    state->prefix = mode == WriteMode::Remove ? tr("Could not remove this entity. ")
                  : mode == WriteMode::Restore ? tr("Could not restore this entity. ")
                                               : tr("Could not save this entity. ");
    state->hasBaseline = mode == WriteMode::Save && !creating && m_listedMarkers.contains(id);
    if (state->hasBaseline) { state->baseline = m_listedMarkers.value(id); }
    if (mode == WriteMode::Restore && !m_removed.isEmpty()) { state->restoring = m_removed.last().marker; }
    state->backend = backend;
    runWriteAttempt(state);
}

void EditorEntityLibrary::runWriteAttempt(const std::shared_ptr<WriteState> &state) {
    const QPointer<EditorEntityLibrary> guard(this);
    const auto onAssetLoaded = [guard, state](nodetool::Result<QJsonObject> fresh) { // json-boundary: asset row
        if (!guard || guard->m_scopeEpoch != state->epoch) { return; }
        if (!fresh) {
            guard->finishWrite(state, {}, {}, {}, state->prefix + errorOf(fresh.error()), false);
            return;
        }
        const QJsonObject asset = fresh.value();
        const QJsonValue previous = asset.value(QLatin1String("metadata")).isObject()
            ? asset.value(QLatin1String("metadata"))
            : QJsonValue(QJsonValue::Null);
        QJsonObject metadata = previous.toObject();
        const QJsonValue marker = metadata.value(QLatin1String(kMarkerKey));
        if (state->attempt == 0) {
            state->firstMarker = state->hasBaseline ? QJsonValue(state->baseline) : marker;
        }
        if (marker != state->firstMarker) {
            guard->finishWrite(state, {}, {}, {},
                               tr("This entity changed elsewhere. Reload it and try again."), true);
            return;
        }
        const bool removing = state->mode != WriteMode::Save;
        if (!removing && state->creating && hasValidMarker(asset)) {
            guard->finishWrite(state, {}, {}, {}, tr("That image is already used by another entity."), false);
            return;
        }
        if (!removing && !state->creating && !hasValidMarker(asset)) {
            guard->finishWrite(state, {}, {}, {}, tr("This entity was removed. Reload and try again."), false);
            return;
        }
        if (state->mode == WriteMode::Restore && hasValidMarker(asset)) {
            guard->finishWrite(state, {}, {}, {}, tr("This image is already an entity again."), false);
            return;
        }

        QJsonObject removedMarker;
        if (state->mode == WriteMode::Remove) {
            removedMarker = marker.toObject();
            metadata.remove(QLatin1String(kMarkerKey));
        } else if (state->mode == WriteMode::Restore) {
            metadata.insert(QLatin1String(kMarkerKey), state->restoring);
        } else {
            QJsonObject next = marker.toObject();
            for (const auto *key : {"kind", "name", "descriptor"}) {
                next.insert(QLatin1String(key), state->draft.value(QLatin1String(key)).toString().trimmed());
            }
            QJsonArray tags;
            QSet<QString> seen;
            for (const auto &tag : state->draft.value(QStringLiteral("tags")).toStringList()) {
                const QString trimmed = tag.trimmed();
                if (!trimmed.isEmpty() && !seen.contains(trimmed)) {
                    seen.insert(trimmed);
                    tags.append(trimmed);
                }
            }
            next.insert(QStringLiteral("tags"), tags);
            const QString voice = state->draft.value(QStringLiteral("voiceId")).toString().trimmed();
            next.insert(QStringLiteral("voice_id"),
                        state->draft.value(QStringLiteral("kind")).toString() == QLatin1String("character") && !voice.isEmpty()
                            ? QJsonValue(voice)
                            : QJsonValue(QJsonValue::Null));
            const QString refId = state->draft.value(QStringLiteral("referenceAssetId")).toString();
            if (!refId.isEmpty() && refId != state->id) {
                next.insert(QStringLiteral("reference_asset_id"), refId);
            } else {
                next.remove(QLatin1String("reference_asset_id"));
            }
            metadata.insert(QLatin1String(kMarkerKey), next);
        }

        const auto onUpdated = [guard, state, previous, metadata, removedMarker](
                                   nodetool::Result<QJsonObject> updated, bool conflict) { // json-boundary: updated asset
            if (!guard || guard->m_scopeEpoch != state->epoch) { return; }
            if (!updated) {
                if (conflict && state->attempt < 2) {
                    ++state->attempt;
                    guard->runWriteAttempt(state);
                    return;
                }
                const QString msg = conflict
                    ? tr("Asset metadata changed repeatedly. Reload and try again.")
                    : (state->prefix + errorOf(updated.error()));
                guard->finishWrite(state, {}, {}, {}, msg, false);
                return;
            }
            QJsonObject updatedAsset = updated.value();
            updatedAsset.insert(QStringLiteral("id"), state->id);
            updatedAsset.insert(QStringLiteral("metadata"), metadata);
            const QJsonObject writtenMarker = metadata.value(QLatin1String(kMarkerKey)).toObject();
            const QVariantMap entity = parseEntityRow(updatedAsset);
            QString currentProject = updatedAsset.value(QLatin1String("project_id")).toString();
            if (currentProject.isEmpty()) { currentProject = QStringLiteral("default"); }

            if (state->creating && state->mode == WriteMode::Save &&
                state->scope != currentProject && state->backend.assignProject) {
                guard->track(
                    state->backend.assignProject(state->scope, state->id)
                        .then(guard->m_receiver,
                              [guard, state, previous, metadata, entity, writtenMarker, removedMarker](
                                  nodetool::Result<void> filed) {
                                  if (!guard || guard->m_scopeEpoch != state->epoch) { return; }
                                  if (filed) {
                                      guard->finishWrite(state, entity, writtenMarker, removedMarker, {}, false);
                                      return;
                                  }
                                  // Roll back the metadata marker when project assignment fails.
                                  const QString assignErr = state->prefix + errorOf(filed.error());
                                  if (!state->backend.isLocal && state->backend.trpc) {
                                      guard->track(
                                          state->backend.trpc(QStringLiteral("assets.update"),
                                                              QJsonObject{{QStringLiteral("id"), state->id},
                                                                          {QStringLiteral("expected_metadata"), metadata},
                                                                          {QStringLiteral("metadata"), previous.toObject()}},
                                                              true)
                                              .then(guard->m_receiver,
                                                    [guard, state, assignErr](nodetool::Result<QJsonValue>) {
                                                        if (guard && guard->m_scopeEpoch == state->epoch) {
                                                            guard->finishWrite(state, {}, {}, {}, assignErr, false);
                                                        }
                                                    }));
                                  } else if (state->backend.assets) {
                                      const std::string exp = QJsonDocument(metadata).toJson(QJsonDocument::Compact).toStdString();
                                      const std::string prev = previous.isNull()
                                          ? std::string("{}")
                                          : QJsonDocument(previous.toObject()).toJson(QJsonDocument::Compact).toStdString();
                                      guard->track(
                                          state->backend.assets->updateMetadata(state->id.toStdString(), exp, prev)
                                              .then(guard->m_receiver,
                                                    [guard, state, assignErr](nodetool::Result<std::string>) {
                                                        if (guard && guard->m_scopeEpoch == state->epoch) {
                                                            guard->finishWrite(state, {}, {}, {}, assignErr, false);
                                                        }
                                                    }));
                                  } else {
                                      guard->finishWrite(state, {}, {}, {}, assignErr, false);
                                  }
                              }));
                return;
            }
            guard->finishWrite(state, entity, writtenMarker, removedMarker, {}, false);
        };

        if (!state->backend.isLocal && state->backend.trpc) {
            const QJsonObject input{{QStringLiteral("id"), state->id},
                                    {QStringLiteral("expected_metadata"), previous},
                                    {QStringLiteral("metadata"), metadata}}; // json-boundary: assets.update input
            guard->track(
                state->backend.trpc(QStringLiteral("assets.update"), input, true)
                    .then(guard->m_receiver, [onUpdated](nodetool::Result<QJsonValue> reply) {
                        if (!reply) {
                            const bool conflict = reply.error().code == nodetool::Errc::Conflict;
                            onUpdated(reply.error(), conflict);
                            return;
                        }
                        onUpdated(reply.value().toObject(), false);
                    }));
            return;
        }

        if (!state->backend.assets) {
            guard->finishWrite(state, {}, {}, {}, state->prefix + tr("No asset host available."), false);
            return;
        }
        const std::string expected = previous.isNull()
            ? std::string("null")
            : QJsonDocument(previous.toObject()).toJson(QJsonDocument::Compact).toStdString();
        auto op = state->mode == WriteMode::Remove
            ? state->backend.assets->removeEntityMarker(state->id.toStdString(), expected)
            : state->backend.assets->updateMetadata(
                  state->id.toStdString(), expected,
                  QJsonDocument(metadata).toJson(QJsonDocument::Compact).toStdString());
        guard->track(
            std::move(op).then(guard->m_receiver, [onUpdated](nodetool::Result<std::string> reply) {
                if (!reply) {
                    const bool conflict = reply.error().code == nodetool::Errc::Conflict;
                    onUpdated(reply.error(), conflict);
                    return;
                }
                const auto obj = QJsonDocument::fromJson(QByteArray::fromStdString(reply.value())).object(); // json-boundary: asset row decode
                onUpdated(obj, false);
            }));
    };

    if (!state->backend.isLocal && state->backend.trpc) {
        track(state->backend.trpc(QStringLiteral("assets.get"), QJsonObject{{QStringLiteral("id"), state->id}}, false)
                  .then(m_receiver, [onAssetLoaded](nodetool::Result<QJsonValue> reply) {
                      if (!reply) { onAssetLoaded(reply.error()); return; }
                      onAssetLoaded(reply.value().toObject());
                  }));
        return;
    }
    if (!state->backend.rows) {
        finishWrite(state, {}, {}, {}, state->prefix + tr("No asset host available."), false);
        return;
    }
    track(state->backend.rows->get(nodetool::rows::Kind::Asset, state->id.toStdString(), nodetool::Priority::Interactive)
              .then(m_receiver, [onAssetLoaded](nodetool::Result<nodetool::Bytes> reply) {
                  if (!reply) { onAssetLoaded(reply.error()); return; }
                  const auto parsed = rowjson::asset(reply.value());
                  if (!parsed) { onAssetLoaded(parsed.error()); return; }
                  onAssetLoaded(parsed.value());
              }));
}

void EditorEntityLibrary::finishWrite(const std::shared_ptr<WriteState> &state, const QVariantMap &entity,
                                      const QJsonObject &writtenMarker, const QJsonObject &removedMarker,
                                      const QString &error, bool stale) {
    if (m_scopeEpoch != state->epoch) { return; }
    const bool removing = state->mode != WriteMode::Save;
    if (removing) {
        m_removing.remove(state->id);
        m_actionError = error;
    } else {
        m_saving = false;
        m_saveError = error;
    }

    if (error.isEmpty() && state->mode == WriteMode::Remove) {
        m_removed.append({state->id, removedMarker});
    } else if (error.isEmpty() && state->mode == WriteMode::Restore) {
        for (qsizetype i = m_removed.size(); i-- > 0;) {
            if (m_removed.at(i).id == state->id) {
                m_removed.removeAt(i);
                break;
            }
        }
    } else if (error.isEmpty() && state->mode == WriteMode::Save) {
        m_listedMarkers.insert(state->id, writtenMarker);
    }

    emit changed();
    if (stale) { reload(); }
    if (error.isEmpty()) {
        if (state->mode == WriteMode::Remove) { emit removed(state->id); }
        else if (state->mode == WriteMode::Save) { emit saved(entity); }
        reload();
    }
}

void EditorEntityLibrary::finishUpload() {
    if (!m_uploadRefreshPending) { return; }
    const QStringList ids = m_uploadedIds;
    m_uploadedIds.clear();
    m_uploadRefreshPending = false;
    m_uploading = false;
    emit changed();
    emit imagesUploaded(ids);
}

void EditorEntityLibrary::uploadImages(const QList<QUrl> &files) {
    if (m_uploading) { return; }
    m_uploadError.clear();
    const Backend backend = activeBackend();
    if (!backend.upload) {
        m_uploadError = tr("Connect to a server or local project to upload images.");
        emit changed();
        return;
    }
    if (const auto host = m_host.lock(); host && host->readOnly()) {
        m_uploadError = tr("This project is read-only (%1).").arg(host->writerLockError());
        emit changed();
        return;
    }
    m_uploading = true;
    emit changed();
    uploadNext(files, 0, {}, {}, m_scopeEpoch);
}

void EditorEntityLibrary::uploadNext(const QList<QUrl> &files, int index, const QStringList &uploaded,
                                     const QStringList &errors, quint64 epoch) {
    if (m_scopeEpoch != epoch) { return; }
    if (index >= files.size()) {
        m_uploadError = errors.join(QLatin1Char('\n'));
        emit changed();
        m_uploadedIds = uploaded;
        m_uploadRefreshPending = true;
        loadImages();
        return;
    }

    const QUrl url = files.at(index);
    const QString filePath = url.toLocalFile();
    const QString fileName = url.fileName();
    const QString mime = url.isLocalFile()
        ? QMimeDatabase().mimeTypeForFile(filePath, QMimeDatabase::MatchContent).name()
        : QString();
    if (!url.isLocalFile() || !mime.startsWith(QLatin1String("image/"))) {
        QStringList nextErrors = errors;
        nextErrors.append(tr("“%1” is not an image.").arg(fileName));
        uploadNext(files, index + 1, uploaded, nextErrors, epoch);
        return;
    }

    const Backend backend = activeBackend();
    if (!backend.upload) {
        QStringList nextErrors = errors;
        nextErrors.append(tr("Could not upload “%1”. No asset host available.").arg(fileName));
        uploadNext(files, index + 1, uploaded, nextErrors, epoch);
        return;
    }

    const QJsonObject fields{{QStringLiteral("name"), QFileInfo(filePath).fileName()},
                             {QStringLiteral("content_type"), mime},
                             {QStringLiteral("project_id"), effectiveProjectId()}}; // json-boundary: upload fields
    const QPointer<EditorEntityLibrary> guard(this);
    track(backend.upload(filePath, fields)
              .then(m_receiver, [guard, files, index, uploaded, errors, epoch, fileName](nodetool::Result<QByteArray> reply) {
                  if (!guard || guard->m_scopeEpoch != epoch) { return; }
                  QStringList nextUploaded = uploaded;
                  QStringList nextErrors = errors;
                  if (reply) {
                      const auto obj = QJsonDocument::fromJson(reply.value()).object(); // json-boundary: upload reply
                      const QString assetId = obj.value(QLatin1String("id")).toString();
                      if (!assetId.isEmpty()) {
                          nextUploaded.append(assetId);
                      } else {
                          nextErrors.append(tr("Could not upload “%1”. Server returned no asset id.").arg(fileName));
                      }
                  } else {
                      nextErrors.append(tr("Could not upload “%1”. %2").arg(fileName, errorOf(reply.error())));
                  }
                  guard->uploadNext(files, index + 1, nextUploaded, nextErrors, epoch);
              }));
}

} // namespace nodetool::node_editor
