#include "ProjectFiles.h"

#include <QDesktopServices>
#include <QDir>
#include <QFile>
#include <QFileInfo>
#include <QHttpMultiPart>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QLocale>
#include <QMetaObject>
#include <QMimeDatabase>
#include <QNetworkCookieJar>
#include <QNetworkReply>
#include <QPointer>
#include <QUrlQuery>
#include <algorithm>
#include <memory>

namespace nodetool::files {
namespace {
constexpr qint64 ResponseLimit = 16 * 1024 * 1024;
// A timeline larger than this shows no summary rather than parse on the UI thread.
constexpr qint64 TimelineLimit = 2 * 1024 * 1024;
constexpr auto Root = ".";
// NodeTool's own data at the folder root (isReservedProjectEntry in
// the web projectFolderPaths.ts).
constexpr auto Reserved = ".nodetool";

// workspaceFileKind.ts and the languages of the web assetLanguage.ts.
const QHash<QString, QString> &mediaKinds() {
  static const QHash<QString, QString> kinds = [] {
    QHash<QString, QString> map;
    for (const auto *ext : {"png", "jpg", "jpeg", "gif", "webp", "bmp", "avif", "ico", "tif", "tiff", "svg"}) { map.insert(ext, "image"); }
    for (const auto *ext : {"mp3", "wav", "ogg", "oga", "flac", "m4a", "aac", "opus"}) { map.insert(ext, "audio"); }
    for (const auto *ext : {"mp4", "webm", "mov", "m4v", "mkv", "avi"}) { map.insert(ext, "video"); }
    map.insert("pdf", "pdf");
    for (const auto *ext : {"glb", "gltf", "obj", "fbx", "stl", "ply", "usdz"}) { map.insert(ext, "model3d"); }
    return map;
  }();
  return kinds;
}
// Extensions with a Monaco language other than plain text.
const QSet<QString> &codeExtensions() {
  static const QSet<QString> extensions{
      "js", "jsx", "mjs", "cjs", "ts", "tsx", "py", "json", "jsonc", "css", "scss", "less", "html", "htm", "xml",
      "yaml", "yml", "sh", "bash", "zsh", "sql", "toml", "ini", "cfg", "conf", "env", "rs", "go", "java", "kt",
      "c", "h", "cpp", "cc", "hpp", "cs", "rb", "php", "swift", "graphql", "gql"};
  return extensions;
}
const QSet<QString> &textBasenames() {
  static const QSet<QString> names{"license", "licence", "readme", "changelog", "authors", "contributing",
                                   "notice", "copying", "makefile", "dockerfile", "procfile"};
  return names;
}
QString resolveEntryUnderRoot(const QString &rootCanonical, const QString &relativePath, bool requireDir) {
  if (rootCanonical.isEmpty()) { return {}; }
  if (relativePath.contains('\\') || relativePath.contains(QChar('\0')) || relativePath.startsWith('/')
      || QDir::isAbsolutePath(relativePath)) {
    return {};
  }
  const QString cleaned = QDir::cleanPath(relativePath.isEmpty() ? QStringLiteral(".") : relativePath);
  if (cleaned == QLatin1String(Root)) {
    return requireDir && QFileInfo(rootCanonical).isDir() ? rootCanonical : QString();
  }
  const auto segments = cleaned.split('/', Qt::SkipEmptyParts);
  if (segments.isEmpty()) { return {}; }
  const QString rootPrefix = rootCanonical.endsWith('/') ? rootCanonical : rootCanonical + '/';
  QString current = rootCanonical;
  for (qsizetype i = 0; i < segments.size(); ++i) {
    const auto &segment = segments.at(i);
    if (segment == QLatin1String(".") || segment == QLatin1String("..") || segment == QLatin1String(Reserved)) {
      return {};
    }
    const QFileInfo info(QDir(current).filePath(segment));
    // Qt treats a Windows .lnk shortcut as a link and reports its target's
    // properties, so a shortcut is never resolved, listed or opened.
    if (!info.exists() || info.isShortcut()) { return {}; }
    const QString canonical = info.canonicalFilePath();
    if (canonical.isEmpty() || !canonical.startsWith(rootPrefix)) { return {}; }
    const QString rel = canonical.mid(rootPrefix.size());
    for (const auto &part : rel.split('/', Qt::SkipEmptyParts)) {
      if (part == QLatin1String(Reserved)) { return {}; }
    }
    const bool isLast = i + 1 == segments.size();
    if (info.isDir()) {
      if (QFileInfo::exists(QDir(canonical).filePath(QStringLiteral(".nodetool")))) { return {}; }
      current = canonical;
    } else {
      if (!isLast || requireDir || !info.isFile()) { return {}; }
      return canonical;
    }
  }
  return requireDir ? current : QString();
}

QString parentOf(const QString &path) {
  const auto slash = path.lastIndexOf('/');
  return slash > 0 ? path.left(slash) : QString();
}
// The asset API spells the root "", the tree ".".
QString assetDirectory(const QString &path) { return path == QLatin1String(Root) ? QString() : path; }
QString replyError(QNetworkReply *reply) {
  const auto status = reply->attribute(QNetworkRequest::HttpStatusCodeAttribute).toInt();
  if (reply->error() == QNetworkReply::NoError && status >= 200 && status < 300) { return {}; }
  return QObject::tr("HTTP %1").arg(status);
}
QString iconOf(const QString &kind) {
  static const QHash<QString, QString> icons{
      {"folder", "folderOutlined"}, {"image", "image"}, {"audio", "audiotrack"}, {"video", "movie"},
      {"pdf", "article"}, {"model3d", "viewInAr"}, {"markdown", "editNote"}, {"csv", "dataArray"},
      {"code", "code"}, {"text", "descriptionOutlined"}, {"binary", "dataObject"}};
  return icons.value(kind, "descriptionOutlined");
}
}  // namespace

ProjectFiles::ProjectFiles(QObject *parent)
    : QAbstractListModel(parent), m_network(this), m_watcher(this), m_watchDebounce(this) {
  m_watchDebounce.setSingleShot(true);
  m_watchDebounce.setInterval(200);
  connect(this, &ProjectFiles::selectionChanged, this, &ProjectFiles::updatePreview);
  connect(&m_watcher, &QFileSystemWatcher::directoryChanged, this, [this] {
    if (m_localOnly) { m_watchDebounce.start(); }
  });
  connect(&m_watchDebounce, &QTimer::timeout, this, [this] {
    if (m_localOnly) { refresh(); }
  });
}

ProjectFiles::~ProjectFiles() {
  stopLocalWatch();
  clearRequests();
}

void ProjectFiles::configure(const QUrl &origin, const QString &token, const QString &userId) {
  stopLocalWatch();
  clearRequests();
  m_localOnly = false;
  m_localRootCanonical.clear();
  m_network.clearAccessCache();
  m_network.setCookieJar(new QNetworkCookieJar(&m_network));  // m_network owns the jar.
  m_origin = origin;
  m_token = token;
  m_user = userId;
  const auto workspace = m_workspace;
  m_workspace.clear();
  setFolder(workspace, m_localPath);
}

void ProjectFiles::setFolder(const QString &workspaceId, const QString &localPath) {
  const bool wasLocalOnly = m_localOnly;
  const bool pathChanged = localPath != m_localPath;
  m_localPath = localPath;
  if (!wasLocalOnly && workspaceId == m_workspace) {
    if (pathChanged) { emit folderChanged(); }
    return;
  }
  stopLocalWatch();
  clearRequests();
  m_localOnly = false;
  m_localRootCanonical.clear();
  m_workspace = workspaceId;
  m_listings.clear();
  m_staged.clear();
  m_expanded.clear();
  m_rootError.clear();
  m_selected.clear();
  m_refreshAgain = false;
  beginResetModel();
  m_rows.clear();
  endResetModel();
  if (hasFolder() && connected()) {
    m_listings.insert(Root, {});
    m_rootTicket = list(Root);
  }
  emit folderChanged();
  emit countChanged();
  emit selectionChanged();
  emit stateChanged();
}

void ProjectFiles::setLocalFolder(const QString &localPath) {
  QString canonical;
  if (!localPath.isEmpty()) {
    const QFileInfo info(localPath);
    if (info.isDir()) { canonical = info.canonicalFilePath(); }
  }
  const bool nextLocalOnly = !canonical.isEmpty();
  if (m_workspace.isEmpty() && m_localOnly == nextLocalOnly && canonical == m_localRootCanonical && localPath == m_localPath) {
    return;
  }
  stopLocalWatch();
  clearRequests();
  m_workspace.clear();
  m_localPath = nextLocalOnly ? localPath : QString();
  m_localRootCanonical = canonical;
  m_localOnly = nextLocalOnly;
  m_listings.clear();
  m_staged.clear();
  m_expanded.clear();
  m_rootError.clear();
  m_selected.clear();
  m_refreshAgain = false;
  beginResetModel();
  m_rows.clear();
  endResetModel();
  if (m_localOnly) {
    syncLocalWatch();
    m_listings.insert(Root, {});
    m_rootTicket = list(Root);
  }
  emit folderChanged();
  emit countChanged();
  emit selectionChanged();
  emit stateChanged();
}

void ProjectFiles::setProjectName(const QString &projectName) {
  if (projectName == m_projectName) { return; }
  m_projectName = projectName;
  emit folderChanged();
}

void ProjectFiles::setFolderResolving(bool resolving) {
  if (resolving == m_folderResolving) { return; }
  m_folderResolving = resolving;
  emit stateChanged();
}

void ProjectFiles::setFolderUnavailable(bool unavailable) {
  if (unavailable == m_folderUnavailable) { return; }
  m_folderUnavailable = unavailable;
  emit stateChanged();
}

void ProjectFiles::setFolderError(const QString &error) {
  if (error == m_folderError) { return; }
  m_folderError = error;
  emit stateChanged();
}

bool ProjectFiles::revealable() const {
  return hasFolder() && !m_localPath.isEmpty() && QFileInfo(m_localPath).isDir();
}

QString ProjectFiles::revealLabel() {
#if defined(Q_OS_MACOS)
  return tr("Reveal in Finder");
#elif defined(Q_OS_WIN)
  return tr("Show in File Explorer");
#else
  return tr("Show in file manager");
#endif
}

bool ProjectFiles::loading() const {
  if (m_folderResolving) { return true; }
  if (!hasFolder() || !connected()) { return false; }
  const auto root = m_listings.constFind(Root);
  return root == m_listings.cend() || root->state == Listing::Loading;
}

QString ProjectFiles::error() const {
  if (!m_folderError.isEmpty()) { return m_folderError; }
  const auto root = m_listings.constFind(Root);
  return root != m_listings.cend() && root->state == Listing::Failed ? m_rootError : QString();
}

bool ProjectFiles::empty() const {
  const auto root = m_listings.constFind(Root);
  return root != m_listings.cend() && root->state == Listing::Loaded && root->entries.isEmpty();
}

int ProjectFiles::rowCount(const QModelIndex &parent) const { return parent.isValid() ? 0 : int(m_rows.size()); }

QVariant ProjectFiles::data(const QModelIndex &index, int role) const {
  if (!index.isValid() || index.row() < 0 || index.row() >= m_rows.size()) { return {}; }
  const auto &row = m_rows.at(index.row());
  switch (role) {
  case PathRole: return row.path;
  case Qt::DisplayRole:
  case NameRole: return row.name;
  case DepthRole: return row.depth;
  case IsDirRole: return row.isDir;
  case ExpandedRole: return row.isDir && m_expanded.contains(row.path);
  case PlaceholderRole: return row.placeholder;
  case KindRole: return row.kind;
  case IconRole: return row.icon;
  // Only image rows load a picture. The others leave the Image source empty.
  case ThumbnailUrlRole:
    if (row.kind != QLatin1String("image")) { return QUrl(); }
    return pictureUrl(row.path);
  case SelectedRole: return !row.placeholder && row.path == m_selected;
  default: return {};
  }
}

QHash<int, QByteArray> ProjectFiles::roleNames() const {
  return {{PathRole, "path"},           {NameRole, "name"},   {DepthRole, "depth"},
          {IsDirRole, "isDir"},         {ExpandedRole, "expanded"}, {PlaceholderRole, "placeholder"},
          {KindRole, "kind"},           {IconRole, "iconName"},   {ThumbnailUrlRole, "thumbnailUrl"},
          {SelectedRole, "selected"}};
}

int ProjectFiles::naturalCompare(QStringView a, QStringView b) {
  // Runs of digits compare by value, so "2" sorts before "10". Other text
  // compares case-insensitively. QCollator's numeric mode does neither in the
  // C locale, so the order is computed here.
  qsizetype i = 0, j = 0;
  while (i < a.size() && j < b.size()) {
    if (a.at(i).isDigit() && b.at(j).isDigit()) {
      const auto si = i, sj = j;
      while (i < a.size() && a.at(i).isDigit()) { ++i; }
      while (j < b.size() && b.at(j).isDigit()) { ++j; }
      auto left = a.mid(si, i - si), right = b.mid(sj, j - sj);
      while (left.size() > 1 && left.front() == u'0') { left = left.mid(1); }
      while (right.size() > 1 && right.front() == u'0') { right = right.mid(1); }
      if (left.size() != right.size()) { return left.size() < right.size() ? -1 : 1; }
      if (const int order = left.compare(right); order != 0) { return order < 0 ? -1 : 1; }
      continue;
    }
    const auto si = i, sj = j;
    while (i < a.size() && !a.at(i).isDigit()) { ++i; }
    while (j < b.size() && !b.at(j).isDigit()) { ++j; }
    if (const int order = a.mid(si, i - si).compare(b.mid(sj, j - sj), Qt::CaseInsensitive); order != 0) { return order < 0 ? -1 : 1; }
  }
  return a.size() - i == b.size() - j ? 0 : (a.size() - i < b.size() - j ? -1 : 1);
}

QString ProjectFiles::kindOf(const QString &name) {
  const auto base = name.section('/', -1).toLower();
  const auto dot = base.lastIndexOf('.');
  const auto media = dot > 0 ? mediaKinds().value(base.mid(dot + 1)) : QString();
  if (!media.isEmpty()) { return media; }
  // assetLanguage.ts takes the text after the last dot even for a dotfile.
  const auto language = base.contains('.') ? base.section('.', -1) : QString();
  if (language == QLatin1String("md") || language == QLatin1String("markdown")) { return "markdown"; }
  if (base.endsWith(".csv") || base.endsWith(".tsv")) { return "csv"; }
  if (base == QLatin1String("dockerfile") || codeExtensions().contains(language)) { return "code"; }
  const auto ext = dot > 0 ? base.mid(dot + 1) : QString();
  return ext == QLatin1String("txt") || ext == QLatin1String("log") || base.startsWith('.') || textBasenames().contains(base)
             ? QStringLiteral("text")
             : QStringLiteral("binary");
}

QString ProjectFiles::previewKindOf(const QString &name) {
  const auto base = name.section('/', -1).toLower();
  if (base.endsWith(QLatin1String(".timeline.json"))) { return QStringLiteral("timeline"); }
  if (base.endsWith(QLatin1String(".workflow.json"))) { return QStringLiteral("workflow"); }
  const auto kind = kindOf(base);
  static const QSet<QString> media{"image", "video", "audio", "model3d"};
  return media.contains(kind) ? kind : QString();
}

QString ProjectFiles::formatSize(qint64 bytes) {
  if (bytes < 1024) { return QStringLiteral("%1 B").arg(std::max<qint64>(0, bytes)); }
  static const char *units[] = {"KB", "MB", "GB", "TB"};
  double value = double(bytes);
  int unit = -1;
  while (value >= 1024 && unit < 3) {
    value /= 1024;
    ++unit;
  }
  return QStringLiteral("%1 %2").arg(QString::number(value, 'f', 1), QLatin1String(units[unit]));
}

QString ProjectFiles::formatDuration(qint64 ms) {
  const qint64 total = std::max<qint64>(0, (ms + 500) / 1000);
  return QStringLiteral("%1:%2").arg(total / 60).arg(total % 60, 2, 10, QLatin1Char('0'));
}

QString ProjectFiles::timelineSummary(const QJsonObject &timeline) {
  const auto document = timeline.value("document").toObject();
  const auto tracks = document.value("tracks").toArray().size();
  const auto clips = document.value("clips").toArray().size();
  return tr("%1 · %2 %3 · %4 %5")
      .arg(formatDuration(qint64(timeline.value("duration_ms").toDouble())))
      .arg(tracks)
      .arg(tracks == 1 ? tr("track") : tr("tracks"))
      .arg(clips)
      .arg(clips == 1 ? tr("clip") : tr("clips"));
}

QUrl ProjectFiles::previewImageUrl() const {
  if (m_preview.kind != QLatin1String("image")) { return {}; }
  return pictureUrl(m_preview.path);
}

QUrl ProjectFiles::pictureUrl(const QString &relativePath) const {
  // An Image request carries no Authorization header, so a file on this
  // machine loads from disk and only the others from the server.
  if (m_localOnly) { return localFileUrl(relativePath); }
  if (const auto file = localFileOnDisk(relativePath); !file.isEmpty()) { return QUrl::fromLocalFile(file); }
  return downloadUrl(m_origin, m_workspace, relativePath);
}

QUrl ProjectFiles::previewMediaUrl() const {
  static const QSet<QString> playable{"video", "audio", "model3d"};
  if (!playable.contains(m_preview.kind)) { return {}; }
  if (m_localOnly) { return localFileUrl(m_preview.path); }
  if (const auto file = localFileOnDisk(m_preview.path); !file.isEmpty()) { return QUrl::fromLocalFile(file); }
  return downloadUrl(m_origin, m_workspace, m_preview.path);
}

void ProjectFiles::updatePreview() {
  Preview next;
  const int row = indexOfPath(m_selected);
  const auto kind = row >= 0 && !m_rows.at(row).isDir ? previewKindOf(m_rows.at(row).name) : QString();
  if (!kind.isEmpty()) {
    const auto &entry = m_rows.at(row);
    next.path = entry.path;
    next.kind = kind;
    next.name = entry.name;
    next.size = entry.size;
    next.icon = kind == QLatin1String("timeline") ? QStringLiteral("movie")
                : kind == QLatin1String("workflow") ? QStringLiteral("accountTree")
                                                    : iconOf(kind);
    QString type;
    if (kind == QLatin1String("timeline")) {
      type = tr("Timeline");
    } else if (kind == QLatin1String("workflow")) {
      type = tr("Workflow");
    } else {
      type = QMimeDatabase().mimeTypeForFile(entry.name, QMimeDatabase::MatchExtension).name();
    }
    next.details = formatSize(entry.size) + QStringLiteral(" · ") + type;
    // The same file at the same size keeps the summary it has.
    if (next.path == m_preview.path && next.size == m_preview.size) { next.summary = m_preview.summary; }
  }
  if (next == m_preview) { return; }
  const bool reread = next.kind == QLatin1String("timeline") && (next.path != m_preview.path || next.size != m_preview.size);
  m_preview = next;
  m_timelineTicket = 0;
  if (reread && next.size <= TimelineLimit && connected()) {
    m_timelineTicket = ++m_nextTicket;
    requestTimeline(m_timelineTicket, next.path);
  }
  emit previewChanged();
}

void ProjectFiles::receiveTimeline(quint64 ticket, const QJsonObject &timeline, const QString &error) {
  if (ticket == 0 || ticket != m_timelineTicket) { return; }
  m_timelineTicket = 0;
  if (!error.isEmpty() || timeline.isEmpty()) { return; }
  m_preview.summary = timelineSummary(timeline);
  emit previewChanged();
}

QUrl ProjectFiles::downloadUrl(const QUrl &origin, const QString &workspaceId, const QString &path) {
  if (origin.isEmpty() || workspaceId.isEmpty() || path.isEmpty()) { return {}; }
  const QString decodedWorkspace = QUrl::fromPercentEncoding(workspaceId.toUtf8());
  if (workspaceId == QLatin1String(".") || workspaceId == QLatin1String("..")
      || workspaceId.contains('/') || workspaceId.contains('\\') || workspaceId.contains(QChar('\0'))
      || decodedWorkspace == QLatin1String(".") || decodedWorkspace == QLatin1String("..")
      || decodedWorkspace.contains('/') || decodedWorkspace.contains('\\')
      || decodedWorkspace.contains(QChar('\0'))) {
    return {};
  }
  if (path.contains('\\') || path.contains(QChar('\0')) || path.startsWith('/') || QDir::isAbsolutePath(path)) {
    return {};
  }
  QByteArray encoded = "/api/workspaces/" + QUrl::toPercentEncoding(workspaceId) + "/download";
  bool hasSegment = false;
  for (const auto &segment : path.split('/', Qt::SkipEmptyParts)) {
    if (segment == QLatin1String(".")) { continue; }
    if (segment == QLatin1String("..")) { return {}; }
    const QString decoded = QUrl::fromPercentEncoding(segment.toUtf8());
    if (decoded == QLatin1String(".") || decoded == QLatin1String("..")
        || decoded.contains('/') || decoded.contains('\\') || decoded.contains(QChar('\0'))) {
      return {};
    }
    encoded += '/' + QUrl::toPercentEncoding(segment);
    hasSegment = true;
  }
  if (!hasSegment) { return {}; }
  auto url = origin;
  url.setPath(QString::fromLatin1(encoded), QUrl::StrictMode);
  if (!url.isValid()) { return {}; }
  url.setQuery(QString());
  url.setFragment(QString());
  return url;
}

QVector<ProjectFiles::Entry> ProjectFiles::entriesOf(const QJsonArray &entries, bool root) const {
  QVector<Entry> result;
  result.reserve(entries.size());
  for (const auto &value : entries) {
    const auto object = value.toObject();
    Entry entry;
    entry.path = object.value("path").toString();
    entry.name = object.value("name").toString();
    if (entry.path.isEmpty() || (root && entry.path == QLatin1String(Reserved))) { continue; }
    if (entry.name.isEmpty()) { entry.name = entry.path.section('/', -1); }
    entry.isDir = object.value("is_dir").toBool();
    entry.size = qint64(object.value("size").toDouble());
    entry.kind = entry.isDir ? QStringLiteral("folder") : kindOf(entry.name);
    entry.icon = iconOf(entry.kind);
    result.append(std::move(entry));
  }
  // Folders first, then names in natural, case-insensitive order: 2 before 10.
  std::sort(result.begin(), result.end(), [](const Entry &a, const Entry &b) {
    if (a.isDir != b.isDir) { return a.isDir; }
    const int order = naturalCompare(a.name, b.name);
    return order != 0 ? order < 0 : a.name < b.name;
  });
  return result;
}

void ProjectFiles::appendChildren(QVector<Row> &rows, const QString &dir, int depth) const {
  const auto listing = m_listings.constFind(dir);
  if (listing == m_listings.cend() || listing->state == Listing::Loading) {
    rows.append({dir + "/", tr("Loading…"), "loading", {}, depth, false, true});
    return;
  }
  if (listing->state == Listing::Failed) {
    rows.append({dir + "/", tr("Access denied"), "error", "warning", depth, false, true});
    return;
  }
  for (const auto &entry : listing->entries) {
    rows.append({entry.path, entry.name, entry.kind, entry.icon, depth, entry.isDir, false, entry.size});
    if (entry.isDir && m_expanded.contains(entry.path)) { appendChildren(rows, entry.path, depth + 1); }
  }
}

QVector<ProjectFiles::Row> ProjectFiles::buildRows() const {
  QVector<Row> rows;
  const auto root = m_listings.constFind(Root);
  if (root == m_listings.cend() || root->state != Listing::Loaded) { return rows; }
  appendChildren(rows, Root, 0);
  return rows;
}

void ProjectFiles::resetRows() {
  beginResetModel();
  m_rows = buildRows();
  endResetModel();
  emit countChanged();
  emit selectionChanged();
}

int ProjectFiles::childEnd(int row) const {
  const int depth = m_rows.at(row).depth;
  int end = row + 1;
  while (end < m_rows.size() && m_rows.at(end).depth > depth) { ++end; }
  return end;
}

int ProjectFiles::indexOfPath(const QString &path) const {
  if (path.isEmpty()) { return -1; }
  for (int i = 0; i < m_rows.size(); ++i) {
    if (!m_rows.at(i).placeholder && m_rows.at(i).path == path) { return i; }
  }
  return -1;
}

void ProjectFiles::replaceChildren(int row) {
  const auto path = m_rows.at(row).path;
  const int end = childEnd(row);
  if (end > row + 1) {
    beginRemoveRows({}, row + 1, end - 1);
    m_rows.remove(row + 1, end - row - 1);
    endRemoveRows();
  }
  QVector<Row> children;
  appendChildren(children, path, m_rows.at(row).depth + 1);
  if (!children.isEmpty()) {
    beginInsertRows({}, row + 1, row + int(children.size()));
    m_rows.insert(row + 1, children.size(), {});
    std::move(children.begin(), children.end(), m_rows.begin() + row + 1);
    endInsertRows();
  }
  emit countChanged();
  emit selectionChanged();
}

void ProjectFiles::emitRowChanged(int row, const QList<int> &roles) {
  if (row < 0 || row >= m_rows.size()) { return; }
  const auto at = index(row);
  emit dataChanged(at, at, roles);
}

void ProjectFiles::setSelected(const QString &path) {
  if (path == m_selected) { return; }
  const int previous = indexOfPath(m_selected);
  m_selected = path;
  emitRowChanged(previous, {SelectedRole});
  emitRowChanged(indexOfPath(path), {SelectedRole});
  emit selectionChanged();
}

void ProjectFiles::select(int row) {
  if (row < 0 || row >= m_rows.size() || m_rows.at(row).placeholder) { return; }
  setSelected(m_rows.at(row).path);
}

void ProjectFiles::click(int row) {
  if (row < 0 || row >= m_rows.size() || m_rows.at(row).placeholder) { return; }
  select(row);
  if (m_rows.at(row).isDir) { toggle(row); }
}

void ProjectFiles::activate(int row) {
  if (row < 0 || row >= m_rows.size() || m_rows.at(row).placeholder) { return; }
  const auto &target = m_rows.at(row);
  if (target.isDir) {
    setExpanded(row, true);
    return;
  }
  emit openFileRequested(target.path);
}

void ProjectFiles::toggle(int row) {
  if (row < 0 || row >= m_rows.size()) { return; }
  setExpanded(row, !m_expanded.contains(m_rows.at(row).path));
}

void ProjectFiles::setExpanded(int row, bool expanded) {
  if (row < 0 || row >= m_rows.size() || !m_rows.at(row).isDir || m_rows.at(row).placeholder) { return; }
  const auto path = m_rows.at(row).path;
  if (expanded == m_expanded.contains(path)) { return; }
  if (!expanded) {
    m_expanded.remove(path);
    if (m_localOnly) { syncLocalWatch(); }
    emitRowChanged(row, {ExpandedRole});
    const int end = childEnd(row);
    if (end > row + 1) {
      beginRemoveRows({}, row + 1, end - 1);
      m_rows.remove(row + 1, end - row - 1);
      endRemoveRows();
      emit countChanged();
      emit selectionChanged();
    }
    return;
  }
  m_expanded.insert(path);
  if (m_localOnly) { syncLocalWatch(); }
  emitRowChanged(row, {ExpandedRole});
  // The first expand lists the folder. A failed one tries again.
  const auto listing = m_listings.constFind(path);
  if (listing == m_listings.cend() || listing->state == Listing::Failed) {
    m_listings.insert(path, {});
    list(path);
  }
  replaceChildren(row);
}

void ProjectFiles::moveSelection(int delta) {
  if (m_rows.isEmpty() || delta == 0) { return; }
  const int step = delta > 0 ? 1 : -1;
  int row = selectedRow();
  row = row < 0 ? (step > 0 ? 0 : int(m_rows.size()) - 1) : row + delta;
  row = std::clamp(row, 0, int(m_rows.size()) - 1);
  // Placeholder rows take no selection.
  while (row >= 0 && row < m_rows.size() && m_rows.at(row).placeholder) { row += step; }
  if (row >= 0 && row < m_rows.size()) { select(row); }
}

void ProjectFiles::expandSelected() {
  const int row = selectedRow();
  if (row < 0 || !m_rows.at(row).isDir) { return; }
  if (!m_expanded.contains(m_rows.at(row).path)) {
    setExpanded(row, true);
  } else if (row + 1 < m_rows.size() && m_rows.at(row + 1).depth > m_rows.at(row).depth) {
    select(row + 1);
  }
}

void ProjectFiles::collapseSelected() {
  const int row = selectedRow();
  if (row < 0) { return; }
  if (m_rows.at(row).isDir && m_expanded.contains(m_rows.at(row).path)) {
    setExpanded(row, false);
    return;
  }
  for (int parent = row - 1; parent >= 0; --parent) {
    if (m_rows.at(parent).depth < m_rows.at(row).depth) {
      select(parent);
      return;
    }
  }
}

void ProjectFiles::reveal(const QString &path) {
  if (!revealable()) { return; }
  const QDir root(m_localPath);
  const auto relative = QDir::cleanPath(path.isEmpty() ? QStringLiteral(".") : path);
  if (QDir::isAbsolutePath(relative) || relative == QLatin1String("..") || relative.startsWith(QLatin1String("../"))) { return; }
  const QFileInfo target(root.filePath(relative));
  const QString rootCanonical = QFileInfo(m_localPath).canonicalFilePath();
  const QString targetCanonical = target.canonicalFilePath();
  if (rootCanonical.isEmpty() || targetCanonical.isEmpty()
      || (targetCanonical != rootCanonical && !targetCanonical.startsWith(rootCanonical + '/'))) {
    return;
  }
  QDesktopServices::openUrl(QUrl::fromLocalFile(target.isDir() ? targetCanonical : QFileInfo(targetCanonical).absolutePath()));
}

void ProjectFiles::refresh() {
  if (!hasFolder() || !connected()) { return; }
  if (!m_refreshTickets.isEmpty()) {
    m_refreshAgain = true;
    return;
  }
  m_refreshAgain = false;
  m_staged.clear();
  // The root listing a refresh replaces needs no answer of its own.
  if (m_rootTicket != 0) {
    m_pending.remove(m_rootTicket);
    m_rootTicket = 0;
  }
  m_refreshTickets.insert(list(Root));
  for (const auto &path : std::as_const(m_expanded)) { m_refreshTickets.insert(list(path)); }
  emit stateChanged();
}

void ProjectFiles::workspaceFilesChanged(const QString &workspaceId) {
  if (!workspaceId.isEmpty() && workspaceId != m_workspace) { return; }
  refresh();
}

quint64 ProjectFiles::list(const QString &path) {
  const auto ticket = ++m_nextTicket;
  m_pending.insert(ticket, path);
  requestListing(ticket, path);
  return ticket;
}

void ProjectFiles::clearRequests() {
  m_pending.clear();
  m_timelineTicket = 0;
  m_refreshTickets.clear();
  m_rootTicket = 0;
  for (auto *reply : m_network.findChildren<QNetworkReply *>()) {
    reply->disconnect(this);
    reply->abort();
    reply->deleteLater();
  }
}

void ProjectFiles::receiveListing(quint64 ticket, const QJsonArray &entries, const QString &error) {
  const auto found = m_pending.constFind(ticket);
  if (found == m_pending.cend()) { return; }
  const auto path = *found;
  m_pending.erase(found);
  const bool root = path == QLatin1String(Root);
  Listing listing;
  listing.state = error.isEmpty() ? Listing::Loaded : Listing::Failed;
  if (error.isEmpty()) { listing.entries = entriesOf(entries, root); }
  if (root) { m_rootError = error; }

  if (m_refreshTickets.remove(ticket)) {
    m_staged.insert(path, std::move(listing));
    if (!m_refreshTickets.isEmpty()) { return; }
    // Every listing of the refresh is back: apply them at once. A folder still
    // loading for its first expand keeps its request.
    for (auto it = m_listings.cbegin(); it != m_listings.cend(); ++it) {
      if (it->state == Listing::Loading && !m_staged.contains(it.key())) { m_staged.insert(it.key(), *it); }
    }
    m_listings = std::move(m_staged);
    m_staged.clear();
    resetRows();
    // A folder that is gone is no longer expanded. One under a closed parent keeps its state.
    QSet<QString> present;
    for (const auto &kept : std::as_const(m_listings)) {
      for (const auto &entry : kept.entries) {
        if (entry.isDir && m_expanded.contains(entry.path)) { present.insert(entry.path); }
      }
    }
    m_expanded = present;
    if (m_localOnly) { syncLocalWatch(); }
    if (indexOfPath(m_selected) < 0) { setSelected({}); }
    emit stateChanged();
    if (m_refreshAgain) { refresh(); }
    return;
  }
  m_listings.insert(path, std::move(listing));
  if (ticket == m_rootTicket) {
    m_rootTicket = 0;
    resetRows();
    emit stateChanged();
    return;
  }
  const int row = indexOfPath(path);
  if (row >= 0 && m_expanded.contains(path)) { replaceChildren(row); }
}

void ProjectFiles::stopLocalWatch() {
  m_watchDebounce.stop();
  const auto dirs = m_watcher.directories();
  if (!dirs.isEmpty()) { m_watcher.removePaths(dirs); }
}

void ProjectFiles::syncLocalWatch() {
  if (!m_localOnly || m_localRootCanonical.isEmpty()) {
    stopLocalWatch();
    return;
  }
  QSet<QString> desired;
  desired.insert(m_localRootCanonical);
  constexpr int MaxWatchedDirs = 64;
  for (const auto &path : std::as_const(m_expanded)) {
    if (desired.size() >= MaxWatchedDirs) { break; }
    const auto resolved = resolveLocalEntry(path, true);
    if (!resolved.isEmpty()) { desired.insert(resolved); }
  }
  const auto current = m_watcher.directories();
  QStringList toRemove;
  for (const auto &dir : current) {
    if (!desired.contains(dir)) { toRemove.append(dir); }
  }
  if (!toRemove.isEmpty()) { m_watcher.removePaths(toRemove); }
  QStringList toAdd;
  for (const auto &dir : std::as_const(desired)) {
    if (!current.contains(dir)) { toAdd.append(dir); }
  }
  if (!toAdd.isEmpty()) { m_watcher.addPaths(toAdd); }
}

QString ProjectFiles::resolveLocalEntry(const QString &relativePath, bool requireDir) const {
  if (!m_localOnly || m_localRootCanonical.isEmpty()) { return {}; }
  return resolveEntryUnderRoot(m_localRootCanonical, relativePath, requireDir);
}

QUrl ProjectFiles::localFileUrl(const QString &relativePath) const {
  const QString resolved = resolveLocalEntry(relativePath, false);
  return resolved.isEmpty() ? QUrl() : QUrl::fromLocalFile(resolved);
}

QString ProjectFiles::localFileOnDisk(const QString &relativePath) const {
  if (m_localOnly) {
    return resolveLocalEntry(relativePath, false);
  }
  if (m_localPath.isEmpty()) { return {}; }
  const QFileInfo root(m_localPath);
  if (!root.isDir()) { return {}; }
  return resolveEntryUnderRoot(root.canonicalFilePath(), relativePath, false);
}

QJsonArray ProjectFiles::listLocalDirectory(const QString &relativePath, QString &error) const {
  const QString dirPath = resolveLocalEntry(relativePath, true);
  if (dirPath.isEmpty()) {
    error = tr("Directory not found");
    return {};
  }
  const QDir dir(dirPath);
  if (!dir.isReadable()) {
    error = tr("Access denied");
    return {};
  }
  QJsonArray result;
  const auto entries = dir.entryInfoList(QDir::AllEntries | QDir::NoDotAndDotDot | QDir::Hidden | QDir::System);
  const bool isRoot = relativePath.isEmpty() || relativePath == QLatin1String(Root);
  for (const auto &info : entries) {
    const QString name = info.fileName();
    if (name.isEmpty() || name == QLatin1String(Reserved) || info.isShortcut()) { continue; }
    const QString canonical = info.canonicalFilePath();
    if (canonical.isEmpty() || !canonical.startsWith(m_localRootCanonical + '/')) { continue; }
    const QString canonicalRel = canonical.mid(m_localRootCanonical.size() + 1);
    if (canonicalRel == QLatin1String(Reserved) || canonicalRel.startsWith(QLatin1String(".nodetool/"))
        || canonicalRel.contains(QLatin1String("/.nodetool/")) || canonicalRel.endsWith(QLatin1String("/.nodetool"))) {
      continue;
    }
    const bool isDir = info.isDir();
    if (isDir && QFileInfo::exists(QDir(canonical).filePath(QStringLiteral(".nodetool")))) { continue; }
    if (!isDir && !info.isFile()) { continue; }
    const QString entryPath = isRoot ? name : relativePath + '/' + name;
    result.append(QJsonObject{
        {"name", name},
        {"path", entryPath},
        {"is_dir", isDir},
        {"size", isDir ? 0 : qint64(info.size())},
    });
  }
  return result;
}

void ProjectFiles::requestListing(quint64 ticket, const QString &path) {
  if (m_localOnly) {
    QString error;
    const QJsonArray entries = listLocalDirectory(path, error);
    QMetaObject::invokeMethod(
        this,
        [guard = QPointer<ProjectFiles>(this), ticket, entries, error] {
          if (guard) { guard->receiveListing(ticket, entries, error); }
        },
        Qt::QueuedConnection);
    return;
  }
  auto url = m_origin.resolved(QUrl("/trpc/workspace.listFiles"));
  QUrlQuery query;
  query.addQueryItem("input", QString::fromUtf8(QJsonDocument(QJsonObject{{"id", m_workspace}, {"path", path}})
                                                    .toJson(QJsonDocument::Compact)));
  url.setQuery(query);
  QNetworkRequest request(url);
  request.setTransferTimeout(30000);
  request.setAttribute(QNetworkRequest::RedirectPolicyAttribute, QNetworkRequest::ManualRedirectPolicy);
  if (!m_token.isEmpty()) { request.setRawHeader("Authorization", "Bearer " + m_token.toUtf8()); }
  if (!m_user.isEmpty()) { request.setRawHeader("x-user-id", m_user.toUtf8()); }
  auto *reply = m_network.get(request);  // m_network owns the reply until deleteLater.
  connect(reply, &QNetworkReply::readyRead, reply, [reply] {
    if (reply->bytesAvailable() > ResponseLimit) { reply->abort(); }
  });
  connect(reply, &QNetworkReply::finished, this, [this, reply, ticket] {
    reply->deleteLater();
    const auto status = reply->attribute(QNetworkRequest::HttpStatusCodeAttribute).toInt();
    const auto envelope = QJsonDocument::fromJson(reply->readAll()).object();
    if (reply->error() != QNetworkReply::NoError || status < 200 || status >= 300) {
      auto failure = envelope["error"].toObject();
      if (failure["json"].isObject()) { failure = failure["json"].toObject(); }
      const auto message = failure["message"].toString();
      receiveListing(ticket, {}, message.isEmpty() ? tr("HTTP %1").arg(status) : message);
      return;
    }
    QJsonValue data = envelope["result"].toObject()["data"];
    if (data.isObject() && data.toObject().contains("json")) { data = data.toObject()["json"]; }
    receiveListing(ticket, data.toArray(), data.isArray() ? QString() : tr("Invalid response"));
  });
}

void ProjectFiles::requestTimeline(quint64 ticket, const QString &path) {
  if (m_localOnly) {
    QJsonObject timeline;
    QString error;
    const QString resolved = resolveLocalEntry(path, false);
    if (resolved.isEmpty()) {
      error = tr("File not found");
    } else {
      QFile file(resolved);
      if (!file.open(QIODevice::ReadOnly)) {
        error = file.errorString();
      } else if (file.size() > TimelineLimit) {
        error = tr("File too large");
      } else {
        timeline = QJsonDocument::fromJson(file.readAll()).object();
      }
    }
    QMetaObject::invokeMethod(
        this,
        [guard = QPointer<ProjectFiles>(this), ticket, timeline, error] {
          if (guard) { guard->receiveTimeline(ticket, timeline, error); }
        },
        Qt::QueuedConnection);
    return;
  }
  const QUrl url = downloadUrl(m_origin, m_workspace, path);
  if (!url.isValid() || url.isEmpty()) {
    QMetaObject::invokeMethod(
        this,
        [guard = QPointer<ProjectFiles>(this), ticket] {
          if (guard) { guard->receiveTimeline(ticket, {}, tr("Invalid path")); }
        },
        Qt::QueuedConnection);
    return;
  }
  QNetworkRequest request(url);
  request.setTransferTimeout(30000);
  request.setAttribute(QNetworkRequest::RedirectPolicyAttribute, QNetworkRequest::ManualRedirectPolicy);
  if (!m_token.isEmpty()) { request.setRawHeader("Authorization", "Bearer " + m_token.toUtf8()); }
  if (!m_user.isEmpty()) { request.setRawHeader("x-user-id", m_user.toUtf8()); }
  auto *reply = m_network.get(request);  // m_network owns the reply until deleteLater.
  connect(reply, &QNetworkReply::readyRead, reply, [reply] {
    if (reply->bytesAvailable() > TimelineLimit) { reply->abort(); }
  });
  connect(reply, &QNetworkReply::finished, this, [this, reply, ticket] {
    reply->deleteLater();
    const auto status = reply->attribute(QNetworkRequest::HttpStatusCodeAttribute).toInt();
    if (reply->error() != QNetworkReply::NoError || status < 200 || status >= 300) {
      receiveTimeline(ticket, {}, tr("HTTP %1").arg(status));
      return;
    }
    receiveTimeline(ticket, QJsonDocument::fromJson(reply->readAll()).object(), {});
  });
}

QString ProjectFiles::projectDirectoryId(const QString &projectId, const QString &path) {
  // encodeURIComponent leaves these marks as they are.
  const QByteArray keep("!'()*");
  return "dir:" + QString::fromLatin1(QUrl::toPercentEncoding(projectId, keep)) + ':'
         + QString::fromLatin1(QUrl::toPercentEncoding(assetDirectory(path), keep));
}

QVariantMap ProjectFiles::dragData(int row) const {
  if (row < 0 || row >= m_rows.size() || m_rows.at(row).placeholder) { return {}; }
  const auto &entry = m_rows.at(row);
  QVariantMap data{{EntryMime, entry.path}};
  if (!entry.isDir && !m_project.isEmpty()) {
    const QJsonObject payload{{"projectId", m_project},
                              {"path", entry.path},
                              {"directoryId", projectDirectoryId(m_project, parentOf(entry.path))}};
    data.insert(DragMime, QString::fromUtf8(QJsonDocument(QJsonObject{{"type", "project-file"}, {"payload", payload}})
                                                .toJson(QJsonDocument::Compact)));
  }
  if (!entry.isDir) {
    // RFC 2483: one URL per line, each line ends with CRLF.
    if (const auto file = localFileOnDisk(entry.path); !file.isEmpty()) {
      data.insert(UriListMime, QString::fromUtf8(QUrl::fromLocalFile(file).toEncoded()) + QStringLiteral("\r\n"));
    }
  }
  return data;
}

QString ProjectFiles::dropDirectory(int row) const {
  if (row < 0 || row >= m_rows.size()) { return Root; }
  const auto &entry = m_rows.at(row);
  if (entry.isDir && !entry.placeholder) { return entry.path; }
  if (entry.placeholder) { return Root; }
  const auto parent = parentOf(entry.path);
  return parent.isEmpty() ? QString(Root) : parent;
}

bool ProjectFiles::canMoveInto(const QString &source, const QString &directory) const {
  if (source.isEmpty() || source == QLatin1String(Root)) { return false; }
  const auto to = assetDirectory(directory);
  if (parentOf(source) == to) { return false; }
  const int row = indexOfPath(source);
  const bool isDir = row >= 0 && m_rows.at(row).isDir;
  return !(isDir && (to == source || to.startsWith(source + '/')));
}

bool ProjectFiles::moveEntry(const QString &source, const QString &directory) {
  if (!canChangeFiles() || m_project.isEmpty() || !canMoveInto(source, directory)) { return false; }
  const int row = indexOfPath(source);
  if (row < 0 || m_rows.at(row).placeholder) { return false; }
  requestMove(source, m_rows.at(row).isDir, directory);
  return true;
}

int ProjectFiles::copyIn(const QList<QUrl> &urls, const QString &directory) {
  if (!canChangeFiles() || m_project.isEmpty()) { return 0; }
  int started = 0;
  for (const auto &url : urls) {
    if (!url.isLocalFile() || !QFileInfo(url.toLocalFile()).isFile()) { continue; }
    requestUpload(url.toLocalFile(), directory);
    ++started;
  }
  return started;
}

bool ProjectFiles::connected() const { return m_localOnly || !m_origin.isEmpty(); }

bool ProjectFiles::canChangeFiles() const { return !m_localOnly && !m_origin.isEmpty(); }

void ProjectFiles::changeFinished(const QString &workspaceId, const QString &error) {
  if (workspaceId != m_workspace) { return; }
  if (!error.isEmpty()) { emit changeFailed(error); }
  refresh();
}

void ProjectFiles::requestMove(const QString &source, bool isDirectory, const QString &directory) {
  const auto workspace = m_workspace;
  const auto project = m_project;
  const auto authorize = [this](QNetworkRequest &request) {
    request.setTransferTimeout(30000);
    request.setAttribute(QNetworkRequest::RedirectPolicyAttribute, QNetworkRequest::ManualRedirectPolicy);
    if (!m_token.isEmpty()) { request.setRawHeader("Authorization", "Bearer " + m_token.toUtf8()); }
    if (!m_user.isEmpty()) { request.setRawHeader("x-user-id", m_user.toUtf8()); }
  };
  // assets.update with the target directory as the parent (moveEntry in the
  // web workspaceTreeActions.ts).
  const auto update = [this, workspace, project, directory, authorize](const QString &id) {
    QNetworkRequest request(m_origin.resolved(QUrl("/trpc/assets.update")));
    authorize(request);
    request.setHeader(QNetworkRequest::ContentTypeHeader, "application/json");
    const QJsonObject input{{"id", id}, {"parent_id", projectDirectoryId(project, directory)}};
    auto *reply = m_network.post(request, QJsonDocument(input).toJson(QJsonDocument::Compact));
    connect(reply, &QNetworkReply::finished, this, [this, reply, workspace] {
      reply->deleteLater();
      const auto error = replyError(reply);
      changeFinished(workspace, error.isEmpty() ? QString() : tr("Could not move the entry (%1).").arg(error));
    });
  };
  if (isDirectory) {
    update(projectDirectoryId(project, source));
    return;
  }
  // A file is the asset whose workspace_path it is (assetOfFile on the web).
  auto url = m_origin.resolved(QUrl("/trpc/assets.list"));
  QUrlQuery query;
  query.addQueryItem("input", QString::fromUtf8(QJsonDocument(QJsonObject{{"project_id", project},
                                                                           {"parent_id", projectDirectoryId(project, parentOf(source))}})
                                                    .toJson(QJsonDocument::Compact)));
  url.setQuery(query);
  QNetworkRequest request(url);
  authorize(request);
  auto *reply = m_network.get(request);
  connect(reply, &QNetworkReply::readyRead, reply, [reply] {
    if (reply->bytesAvailable() > ResponseLimit) { reply->abort(); }
  });
  connect(reply, &QNetworkReply::finished, this, [this, reply, workspace, source, update] {
    reply->deleteLater();
    if (workspace != m_workspace) { return; }
    if (const auto error = replyError(reply); !error.isEmpty()) {
      changeFinished(workspace, tr("Could not move the entry (%1).").arg(error));
      return;
    }
    auto data = QJsonDocument::fromJson(reply->readAll()).object()["result"].toObject()["data"].toObject();
    if (data["json"].isObject()) { data = data["json"].toObject(); }
    for (const auto &value : data["assets"].toArray()) {
      const auto asset = value.toObject();
      if (asset["workspace_path"].toString() == source) {
        update(asset["id"].toString());
        return;
      }
    }
    emit changeFailed(tr("%1 is not an asset, so it cannot move.").arg(source));
  });
}

void ProjectFiles::requestUpload(const QString &localFile, const QString &directory) {
  // POST /api/assets as the web createAsset does: the server writes the file
  // into the project's folder at `directory`.
  auto multipart = std::make_unique<QHttpMultiPart>(QHttpMultiPart::FormDataType);
  auto *file = new QFile(localFile, multipart.get());
  if (!file->open(QIODevice::ReadOnly)) {
    emit changeFailed(tr("Could not read %1.").arg(QFileInfo(localFile).fileName()));
    return;
  }
  const auto mime = QMimeDatabase{}.mimeTypeForFile(localFile).name();
  QHttpPart metadata;
  metadata.setHeader(QNetworkRequest::ContentDispositionHeader, "form-data; name=\"json\"");
  metadata.setBody(QJsonDocument(QJsonObject{{"name", QFileInfo(localFile).fileName()},
                                             {"content_type", mime},
                                             {"project_id", m_project},
                                             {"directory", directory}})
                       .toJson(QJsonDocument::Compact));
  multipart->append(metadata);
  QHttpPart data;
  data.setHeader(QNetworkRequest::ContentTypeHeader, mime);
  // The file name is metadata. A fixed multipart filename avoids header injection.
  data.setHeader(QNetworkRequest::ContentDispositionHeader, "form-data; name=\"file\"; filename=\"upload\"");
  data.setBodyDevice(file);
  multipart->append(data);
  QNetworkRequest request(m_origin.resolved(QUrl("/api/assets")));
  request.setAttribute(QNetworkRequest::RedirectPolicyAttribute, QNetworkRequest::ManualRedirectPolicy);
  if (!m_token.isEmpty()) { request.setRawHeader("Authorization", "Bearer " + m_token.toUtf8()); }
  if (!m_user.isEmpty()) { request.setRawHeader("x-user-id", m_user.toUtf8()); }
  auto *reply = m_network.post(request, multipart.get());
  multipart.release()->setParent(reply);  // The reply owns the multipart from here.
  const auto workspace = m_workspace;
  const auto name = QFileInfo(localFile).fileName();
  connect(reply, &QNetworkReply::finished, this, [this, reply, workspace, name] {
    reply->deleteLater();
    const auto error = replyError(reply);
    changeFinished(workspace, error.isEmpty() ? QString() : tr("Could not copy %1 into the project (%2).").arg(name, error));
  });
}
}  // namespace nodetool::files
