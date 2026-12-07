#include "mcp/TimelineMcpUi.h"

#include "nodetool/mcp/commands.h"

#include <QBuffer>
#include <QByteArray>
#include <QColor>
#include <QCoreApplication>
#include <QDateTime>
#include <QDebug>
#include <QDir>
#include <QFile>
#include <QFileInfo>
#include <QFont>
#include <QGuiApplication>
#include <QHash>
#include <QImage>
#include <QJSEngine>
#include <QJSValue>
#include <QJSValueIterator>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonValue>
#include <QKeySequence>
#include <QMetaMethod>
#include <QMetaProperty>
#include <QPointF>
#include <QPointer>
#include <QQmlEngine>
#include <QQuickItem>
#include <QQuickWindow>
#include <QRectF>
#include <QStringList>
#include <QStyleHints>
#include <QUrl>
#include <QVariant>
#include <QWindow>
#include <qpa/qwindowsysteminterface.h>

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <exception>
#include <optional>
#include <utility>
#include <variant>

namespace nt::mcp {

namespace {

using nodetool::mcp::Json;
namespace core = nodetool::mcp;

constexpr int kMaxImageSide = 1568;
constexpr int kDefaultTreeLimit = 200;
constexpr int kMaxTreeLimit = 1000;
constexpr int kMaxLabelChars = 80;
constexpr int kDefaultWaitMs = 5000;
constexpr int kMaxWaitMs = 120000;
constexpr int kPollMs = 50;
constexpr int kMaxNearMatches = 8;
constexpr int kMaxChildrenListed = 30;
constexpr int kMaxValueDepth = 4;
constexpr int kMaxValueItems = 100;
constexpr int kValueBudget = 2000;
constexpr int kWheelStep = 120;

std::string utf8(const QString& text) { return text.toStdString(); }

Json fail(const std::string& message) { return core::errorResult(message); }

std::optional<double> numberArg(const Json& args, const char* key) {
    const auto it = args.find(key);
    if (it == args.end() || !it->is_number()) return std::nullopt;
    return it->get<double>();
}

int intArg(const Json& args, const char* key, int fallback) {
    const auto value = numberArg(args, key);
    return value ? static_cast<int>(std::lround(*value)) : fallback;
}

QString textArg(const Json& args, const char* key) {
    const auto it = args.find(key);
    return it != args.end() && it->is_string() ? QString::fromStdString(it->get<std::string>()) : QString();
}

bool flagArg(const Json& args, const char* key) {
    const auto it = args.find(key);
    return it != args.end() && it->is_boolean() && it->get<bool>();
}

std::string quoted(const QString& text) { return "\"" + utf8(text) + "\""; }

// One line of text, at most kMaxLabelChars characters.
std::string label(const QString& text) {
    QString line = text.simplified();
    if (line.size() > kMaxLabelChars) line = line.left(kMaxLabelChars - 1) + QChar(0x2026);
    return utf8(line);
}

// ---- Names and paths ---------------------------------------------------------

// The QML type of an object: Button for Button_QMLTYPE_12 or QQuickButton,
// Rectangle for QQuickRectangle_QML_45.
QString typeName(const QObject& object) {
    QString name = QString::fromLatin1(object.metaObject()->className());
    for (const QLatin1StringView marker : {QLatin1StringView("_QMLTYPE_"), QLatin1StringView("_QML_")}) {
        const qsizetype at = name.indexOf(marker);
        if (at > 0) name.truncate(at);
    }
    if (name.startsWith(QLatin1StringView("QQuick")) && name.size() > 6) name.remove(0, 6);
    return name;
}

// The Popup whose item `item` is (a popup item is a child object of its
// Popup), or null.
QObject* popupOf(const QQuickItem& item) {
    QObject* parent = item.parent();
    return item.inherits("QQuickPopupItem") && parent != nullptr && parent->inherits("QQuickPopup") ? parent : nullptr;
}

// The name a path uses for an item: for a popup item the objectName of its
// Popup, else its own objectName. Qt names a popup item after the Popup's
// type and a control's content item after the control's class, so those
// names never count.
QString ownName(const QQuickItem& item) {
    if (const QObject* popup = popupOf(item); popup != nullptr) return popup->objectName();
    if (item.inherits("QQuickContentItem")) return {};
    return item.objectName();
}

// A string property, or empty when the object has none or it holds another type.
QString stringProperty(const QObject& object, const char* name) {
    const QVariant value = object.property(name);
    return value.metaType().id() == QMetaType::QString ? value.toString() : QString();
}

// A property of an attached object of `item`, such as Accessible.name. An
// attached object is a child object of the item it is attached to.
QString attachedText(const QQuickItem& item, const char* className, const char* property) {
    for (const QObject* child : item.children()) {
        if (child->inherits(className)) return stringProperty(*child, property);
    }
    return {};
}

// The texts a person reads on an item. Value.
struct Labels {
    QString text;
    QString title;
    QString placeholder;
    QString a11y;  // Accessible.name
    QString tip;   // ToolTip.text

    std::vector<const QString*> all() const { return {&text, &title, &placeholder, &a11y, &tip}; }
    bool any() const {
        return std::ranges::any_of(all(), [](const QString* value) { return !value->isEmpty(); });
    }
    bool equals(const QString& wanted, Qt::CaseSensitivity cs) const {
        return std::ranges::any_of(all(), [&](const QString* value) { return !value->isEmpty() && value->compare(wanted, cs) == 0; });
    }
    bool contains(const QString& wanted) const {
        return std::ranges::any_of(all(), [&](const QString* value) { return value->contains(wanted, Qt::CaseInsensitive); });
    }
};

Labels labelsOf(const QQuickItem& item) {
    return Labels{stringProperty(item, "text"), stringProperty(item, "title"), stringProperty(item, "placeholderText"),
                  attachedText(item, "QQuickAccessibleAttached", "name"), attachedText(item, "QQuickToolTipAttached", "text")};
}

// Controls a person acts on, which the tree lists without a name or a label.
bool isControl(const QQuickItem& item) {
    static constexpr const char* kinds[] = {"QQuickAbstractButton", "QQuickTextInput", "QQuickTextEdit", "QQuickComboBox",
                                            "QQuickSlider",         "QQuickRangeSlider", "QQuickSpinBox", "QQuickDial",
                                            "QQuickFlickable",      "QQuickPopupItem",  "QQuickTabBar"};
    return std::ranges::any_of(kinds, [&](const char* kind) { return item.inherits(kind); });
}

// The visible Qt Quick windows at the start of one call, and how many items
// carry each name. Value for one call: the raw pointers are borrowed while
// the call runs on the UI thread.
struct Scene {
    std::vector<QQuickWindow*> windows;
    QHash<QString, int> nameCounts;
};

Scene scanScene() {
    Scene scene;
    for (QWindow* window : QGuiApplication::topLevelWindows()) {
        auto* quick = qobject_cast<QQuickWindow*>(window);
        if (quick != nullptr && quick->isVisible() && quick->contentItem() != nullptr) scene.windows.push_back(quick);
    }
    for (QQuickWindow* window : scene.windows) {
        std::vector<QQuickItem*> stack{window->contentItem()};
        while (!stack.empty()) {
            QQuickItem* item = stack.back();
            stack.pop_back();
            if (const QString name = ownName(*item); !name.isEmpty()) ++scene.nameCounts[name];
            const auto children = item->childItems();
            stack.insert(stack.end(), children.begin(), children.end());
        }
    }
    return scene;
}

int windowIndex(const QQuickWindow* window, const Scene& scene) {
    const auto it = std::ranges::find(scene.windows, window);
    return it == scene.windows.end() ? -1 : static_cast<int>(it - scene.windows.begin());
}

bool uniqueName(const QString& name, const Scene& scene) { return !name.isEmpty() && scene.nameCounts.value(name) == 1; }

// One child's segment: base, or base[index] when `count` siblings share the base. Value.
struct Segment {
    QString base;
    int index = 0;
    int count = 1;
    QString text() const { return count > 1 ? QStringLiteral("%1[%2]").arg(base).arg(index) : base; }
};

// The segment of each child of `parent`, in childItems() order. Linear in the children.
std::vector<Segment> childSegments(const QQuickItem& parent) {
    const auto children = parent.childItems();
    std::vector<Segment> segments;
    segments.reserve(static_cast<std::size_t>(children.size()));
    QHash<QString, int> counts;
    for (const QQuickItem* child : children) {
        QString base = ownName(*child);
        if (base.isEmpty()) base = typeName(*child);
        segments.push_back(Segment{base, counts[base]++, 1});
    }
    for (Segment& segment : segments) segment.count = counts.value(segment.base);
    return segments;
}

// The path of one item: from its nearest uniquely named ancestor (#name), or
// from its window's root (@k/ for window k > 0).
QString pathOf(const QQuickItem& item, const Scene& scene) {
    QStringList segments;
    const QQuickItem* current = &item;
    const QQuickItem* root = item.window() != nullptr ? item.window()->contentItem() : nullptr;
    while (current != nullptr && current != root) {
        if (const QString name = ownName(*current); uniqueName(name, scene)) {
            segments.prepend(QLatin1Char('#') + name);
            return segments.join(QLatin1Char('/'));
        }
        const QQuickItem* parent = current->parentItem();
        if (parent == nullptr) {
            segments.prepend(typeName(*current));
            break;
        }
        const auto children = parent->childItems();
        const auto segs = childSegments(*parent);
        for (qsizetype i = 0; i < children.size(); ++i) {
            if (children[i] == current) segments.prepend(segs[static_cast<std::size_t>(i)].text());
        }
        current = parent;
    }
    if (const int index = windowIndex(item.window(), scene); index > 0) segments.prepend(QStringLiteral("@%1").arg(index));
    return segments.join(QLatin1Char('/'));
}

QRectF sceneRect(const QQuickItem& item) { return item.mapRectToScene(QRectF(0, 0, item.width(), item.height())); }

// The part of an item a person can see: inside its window and its clipping ancestors.
QRectF visibleRect(const QQuickItem& item) {
    QRectF rect = sceneRect(item);
    if (item.window() != nullptr) rect &= QRectF(QPointF(0, 0), QSizeF(item.window()->size()));
    for (const QQuickItem* ancestor = item.parentItem(); ancestor != nullptr; ancestor = ancestor->parentItem()) {
        if (ancestor->clip()) rect &= sceneRect(*ancestor);
    }
    return rect;
}

bool shown(const QQuickItem& item) { return item.isVisible() && item.opacity() > 0.0 && !visibleRect(item).isEmpty(); }

Json geometry(const QRectF& rect) {
    return Json::array({std::lround(rect.x()), std::lround(rect.y()), std::lround(rect.width()), std::lround(rect.height())});
}

// One item of a depth-first walk. Value; the pointer is borrowed for the visit.
struct Node {
    QQuickItem* item = nullptr;
    int depth = 1;
    bool visible = true;
    QRectF rect;   // window coordinates
    QRectF shown;  // the part inside the window and its clipping ancestors
    QString path;
};

// Visits the children of `parent` depth first, parents before children. A
// visit that returns false skips the node's children. Hidden items and the
// children of an item that clips everything away are skipped unless `all`.
template <typename Visit>
void walkItems(const Scene& scene, QQuickItem& parent, const QString& parentPath, int depth, const QRectF& clip, bool all, Visit& visit) {
    const auto children = parent.childItems();
    const auto segments = childSegments(parent);
    for (qsizetype i = 0; i < children.size(); ++i) {
        QQuickItem* child = children[i];
        const bool visible = child->isVisible() && child->opacity() > 0.0;
        if (!all && !visible) continue;
        Node node{child, depth, visible, sceneRect(*child), {}, {}};
        node.shown = node.rect & clip;
        const QString name = ownName(*child);
        const QString segment = segments[static_cast<std::size_t>(i)].text();
        node.path = uniqueName(name, scene) ? QLatin1Char('#') + name : parentPath.isEmpty() ? segment : parentPath + QLatin1Char('/') + segment;
        if (!visit(node)) continue;
        const QRectF childClip = child->clip() ? clip & node.rect : clip;
        if (!all && child->clip() && childClip.isEmpty()) continue;
        walkItems(scene, *child, node.path, depth + 1, childClip, all, visit);
    }
}

QRectF windowRect(const QQuickWindow& window) { return QRectF(QPointF(0, 0), QSizeF(window.size())); }

// Walks every window of the scene.
template <typename Visit>
void walkScene(const Scene& scene, bool all, Visit& visit) {
    for (std::size_t k = 0; k < scene.windows.size(); ++k) {
        QQuickWindow& window = *scene.windows[k];
        const QString prefix = k > 0 ? QStringLiteral("@%1").arg(k) : QString();
        walkItems(scene, *window.contentItem(), prefix, 1, windowRect(window), all, visit);
    }
}

// ---- Targets -------------------------------------------------------------------

// What a target names: an item, or a non-visual object found by its
// objectName. For a popup item, `object` is its Popup, whose properties
// ui_get, ui_set and ui_invoke reach, and `item` the item that shows it. Value.
struct Found {
    QObject* object = nullptr;
    QQuickItem* item = nullptr;  // null for a non-visual object
};
using Resolved = std::variant<Found, std::string>;

Found foundFor(QQuickItem* item) {
    QObject* popup = popupOf(*item);
    return Found{popup != nullptr ? popup : item, item};
}

int editDistance(const QString& a, const QString& b) {
    std::vector<int> row(static_cast<std::size_t>(b.size()) + 1);
    for (std::size_t j = 0; j < row.size(); ++j) row[j] = static_cast<int>(j);
    for (qsizetype i = 1; i <= a.size(); ++i) {
        int diagonal = row[0];
        row[0] = static_cast<int>(i);
        for (qsizetype j = 1; j <= b.size(); ++j) {
            const int above = row[static_cast<std::size_t>(j)];
            const int cost = a[i - 1] == b[j - 1] ? 0 : 1;
            row[static_cast<std::size_t>(j)] = std::min({above + 1, row[static_cast<std::size_t>(j - 1)] + 1, diagonal + cost});
            diagonal = above;
        }
    }
    return row.back();
}

// " Near matches: ..." for a name or a text that matched nothing, or empty.
std::string nearMatches(const Scene& scene, const QString& wanted) {
    const QString needle = wanted.toLower().left(64);
    if (needle.isEmpty()) return {};
    struct Candidate {
        int score;
        std::string text;
    };
    std::vector<Candidate> found;
    QHash<QString, bool> seen;
    const auto consider = [&](const QString& value, const std::string& shownAs) {
        const QString candidate = value.toLower().left(64);
        if (candidate.isEmpty() || seen.contains(candidate)) return;
        int score = -1;
        if (candidate.contains(needle) || (candidate.size() >= 3 && needle.contains(candidate))) {
            score = 0;
        } else if (const int distance = editDistance(needle, candidate); distance <= std::max<qsizetype>(2, needle.size() / 3)) {
            score = distance;
        }
        if (score < 0) return;
        seen.insert(candidate, true);
        found.push_back(Candidate{score, shownAs});
    };
    auto visit = [&](const Node& node) {
        if (node.shown.isEmpty()) return true;
        if (const QString name = ownName(*node.item); !name.isEmpty()) consider(name, "#" + utf8(name) + " (" + utf8(node.path) + ")");
        const Labels labels = labelsOf(*node.item);
        for (const QString* value : labels.all()) {
            if (!value->isEmpty()) consider(*value, "{\"text\": " + quoted(QString::fromStdString(label(*value))) + "} (" + utf8(node.path) + ")");
        }
        return true;
    };
    walkScene(scene, false, visit);
    if (found.empty()) return {};
    std::ranges::stable_sort(found, {}, &Candidate::score);
    std::string out = " Near matches: ";
    for (std::size_t i = 0; i < found.size() && i < static_cast<std::size_t>(kMaxNearMatches); ++i) out += (i > 0 ? "; " : "") + found[i].text;
    return out + ".";
}

// The items whose name is `name`, all windows, depth first.
std::vector<QQuickItem*> itemsNamed(const Scene& scene, const QString& name) {
    std::vector<QQuickItem*> out;
    auto visit = [&](const Node& node) {
        if (ownName(*node.item) == name) out.push_back(node.item);
        return true;
    };
    walkScene(scene, true, visit);
    return out;
}

// The first shown item named `name`, else the first one, else a non-visual
// object with that objectName, such as a Timer or a closed Popup (Qt takes a
// closed popup's item out of the scene): first a child object of a scene
// item, then any object in a window's object tree.
std::optional<Found> findByName(const Scene& scene, const QString& name) {
    const auto items = itemsNamed(scene, name);
    if (const auto it = std::ranges::find_if(items, [](const QQuickItem* item) { return shown(*item); }); it != items.end()) {
        return foundFor(*it);
    }
    if (!items.empty()) return foundFor(items.front());
    QObject* object = nullptr;
    auto visit = [&](const Node& node) {
        if (object == nullptr) object = node.item->findChild<QObject*>(name, Qt::FindDirectChildrenOnly);
        return object == nullptr;
    };
    walkScene(scene, true, visit);
    for (std::size_t k = 0; object == nullptr && k < scene.windows.size(); ++k) object = scene.windows[k]->findChild<QObject*>(name);
    if (object == nullptr) return std::nullopt;
    return Found{object, qobject_cast<QQuickItem*>(object)};
}

// True when what a target names shows: an item on screen, or a non-visual
// object such as a Popup whose visible property is true.
bool foundShown(const Found& found) {
    if (found.item != nullptr) return shown(*found.item);
    const QVariant visible = found.object->property("visible");
    return !visible.isValid() || visible.toBool();
}

Resolved resolvePath(const Scene& scene, const QString& path) {
    if (scene.windows.empty()) return std::string("No window is visible. The app may still be starting: retry with ui_wait.");
    QStringList parts = path.split(QLatin1Char('/'), Qt::SkipEmptyParts);
    if (parts.isEmpty()) return std::string("The path is empty.");
    QQuickItem* current = nullptr;
    QString walked;
    if (parts.front().startsWith(QLatin1Char('#'))) {
        const QString name = parts.takeFirst().mid(1);
        const auto found = findByName(scene, name);
        if (!found || found->item == nullptr) return "No item has the objectName " + quoted(name) + "." + nearMatches(scene, name);
        current = found->item;
        walked = QLatin1Char('#') + name;
    } else if (parts.front().startsWith(QLatin1Char('@'))) {
        bool ok = false;
        const int index = parts.front().mid(1).toInt(&ok);
        if (!ok || index < 0 || index >= static_cast<int>(scene.windows.size())) {
            return "No window " + utf8(parts.front()) + ": " + std::to_string(scene.windows.size()) + " windows are visible.";
        }
        walked = parts.takeFirst();
        current = scene.windows[static_cast<std::size_t>(index)]->contentItem();
    } else {
        current = scene.windows.front()->contentItem();
    }
    for (const QString& part : std::as_const(parts)) {
        QString base = part;
        int index = 0;
        if (part.endsWith(QLatin1Char(']')) && part.contains(QLatin1Char('['))) {
            const qsizetype open = part.lastIndexOf(QLatin1Char('['));
            bool ok = false;
            index = part.mid(open + 1, part.size() - open - 2).toInt(&ok);
            if (ok) base = part.left(open);
            else index = 0;
        }
        const auto children = current->childItems();
        const auto segments = childSegments(*current);
        QQuickItem* next = nullptr;
        for (std::size_t i = 0; i < segments.size(); ++i) {
            if (segments[i].base == base && segments[i].index == index) next = children[static_cast<qsizetype>(i)];
        }
        if (next == nullptr) {
            QStringList listed;
            for (std::size_t i = 0; i < segments.size() && i < static_cast<std::size_t>(kMaxChildrenListed); ++i) listed << segments[i].text();
            if (segments.size() > static_cast<std::size_t>(kMaxChildrenListed)) listed << QStringLiteral("…");
            return "No child " + quoted(part) + " under " + quoted(walked.isEmpty() ? QStringLiteral("the window root") : walked) +
                   ". Its children: " + (listed.isEmpty() ? std::string("none") : utf8(listed.join(QStringLiteral(", ")))) + ".";
        }
        current = next;
        walked = walked.isEmpty() ? part : walked + QLatin1Char('/') + part;
    }
    return foundFor(current);
}

// The first shown item whose label is `text`: exact, then any case, then a part of it.
Resolved findByText(const Scene& scene, const QString& text, const QString& type) {
    if (text.isEmpty()) return std::string("The target's text is empty.");
    QQuickItem* exact = nullptr;
    QQuickItem* anyCase = nullptr;
    QQuickItem* part = nullptr;
    auto visit = [&](const Node& node) {
        if (exact != nullptr) return false;
        if (node.shown.isEmpty() || (!type.isEmpty() && typeName(*node.item) != type)) return true;
        const Labels labels = labelsOf(*node.item);
        if (labels.equals(text, Qt::CaseSensitive)) exact = node.item;
        else if (anyCase == nullptr && labels.equals(text, Qt::CaseInsensitive)) anyCase = node.item;
        else if (part == nullptr && labels.contains(text)) part = node.item;
        return true;
    };
    walkScene(scene, false, visit);
    QQuickItem* item = exact != nullptr ? exact : anyCase != nullptr ? anyCase : part;
    if (item == nullptr) {
        return "No visible item shows the text " + quoted(text) + (type.isEmpty() ? std::string() : " as a " + utf8(type)) + "." +
               nearMatches(scene, text);
    }
    return foundFor(item);
}

Resolved resolveTarget(const Scene& scene, const Json& target) {
    if (target.is_string()) {
        const QString text = QString::fromStdString(target.get<std::string>()).trimmed();
        if (text.isEmpty()) return std::string("The target is empty.");
        const bool path = text.startsWith(QLatin1Char('#')) || text.startsWith(QLatin1Char('@')) || text.contains(QLatin1Char('/')) ||
                          text.contains(QLatin1Char('['));
        if (path) return resolvePath(scene, text);
        if (auto found = findByName(scene, text)) return *found;
        auto asPath = resolvePath(scene, text);
        if (std::holds_alternative<Found>(asPath)) return asPath;
        return "No item has the objectName " + quoted(text) + " and no root item is named so." + nearMatches(scene, text);
    }
    if (target.is_object()) {
        if (const QString text = textArg(target, "text"); !text.isEmpty()) return findByText(scene, text, textArg(target, "type"));
        if (const QString path = textArg(target, "path"); !path.isEmpty()) return resolvePath(scene, path);
        if (const QString name = textArg(target, "objectName"); !name.isEmpty()) {
            if (auto found = findByName(scene, name)) return *found;
            return "No item has the objectName " + quoted(name) + "." + nearMatches(scene, name);
        }
    }
    return std::string("The target must be a path from ui_tree, an objectName, or {\"text\": \"...\"}.");
}

// The target of a call as an item, with the reason when there is none.
std::variant<QQuickItem*, std::string> targetItem(const Scene& scene, const Json& args, const char* key = "target") {
    const auto it = args.find(key);
    if (it == args.end()) return "Pass `" + std::string(key) + "`.";
    auto resolved = resolveTarget(scene, *it);
    if (auto* text = std::get_if<std::string>(&resolved)) return *text;
    const Found found = std::get<Found>(resolved);
    if (found.item == nullptr) return "The target " + core::dumpJson(*it) + " is a non-visual " + utf8(typeName(*found.object)) + ", not an item.";
    return found.item;
}

// ---- Values --------------------------------------------------------------------

Json describe(QObject* object, const Scene& scene) {
    if (object == nullptr) return nullptr;
    Json out{{"type", utf8(typeName(*object))}};
    auto* item = qobject_cast<QQuickItem*>(object);
    if (const QString name = item != nullptr ? ownName(*item) : object->objectName(); !name.isEmpty()) out["name"] = utf8(name);
    if (item != nullptr) out["path"] = utf8(pathOf(*item, scene));
    return out;
}

Json numberJson(double value) {
    if (!std::isfinite(value)) return utf8(QString::number(value));
    if (value == std::floor(value) && std::abs(value) < 9.0e15) return static_cast<std::int64_t>(value);
    return value;
}

std::optional<Json> valueTypeJson(const QVariant& value) {
    switch (value.metaType().id()) {
    case QMetaType::QColor: {
        const QColor color = value.value<QColor>();
        return utf8(color.name(color.alpha() < 255 ? QColor::HexArgb : QColor::HexRgb));
    }
    case QMetaType::QRectF:
    case QMetaType::QRect: {
        const QRectF rect = value.toRectF();
        return Json{{"x", rect.x()}, {"y", rect.y()}, {"width", rect.width()}, {"height", rect.height()}};
    }
    case QMetaType::QPointF:
    case QMetaType::QPoint: {
        const QPointF point = value.toPointF();
        return Json{{"x", point.x()}, {"y", point.y()}};
    }
    case QMetaType::QSizeF:
    case QMetaType::QSize: {
        const QSizeF size = value.toSizeF();
        return Json{{"width", size.width()}, {"height", size.height()}};
    }
    case QMetaType::QUrl: return utf8(value.toUrl().toString());
    case QMetaType::QFont: {
        const QFont font = value.value<QFont>();
        return Json{{"family", utf8(font.family())}, {"pointSize", font.pointSizeF()}, {"pixelSize", font.pixelSize()}, {"weight", font.weight()}};
    }
    case QMetaType::QDateTime: return utf8(value.toDateTime().toString(Qt::ISODateWithMs));
    case QMetaType::QDate: return utf8(value.toDate().toString(Qt::ISODate));
    case QMetaType::QTime: return utf8(value.toTime().toString(Qt::ISODateWithMs));
    default: return std::nullopt;
    }
}

Json jsonOf(const QJSValue& value, const Scene& scene, int depth, int& budget) {
    if (--budget < 0) return "…";
    if (value.isUndefined() || value.isNull()) return nullptr;
    if (value.isBool()) return value.toBool();
    if (value.isNumber()) return numberJson(value.toNumber());
    if (value.isString()) return utf8(value.toString());
    if (value.isQObject()) return describe(value.toQObject(), scene);
    if (value.isCallable()) return "[function]";
    if (value.isError()) return utf8(value.toString());
    if (value.isDate()) return utf8(value.toDateTime().toString(Qt::ISODateWithMs));
    if (value.isUrl()) return utf8(value.toString());
    if (value.isArray()) {
        const int length = value.property(QStringLiteral("length")).toInt();
        Json out = Json::array();
        for (int i = 0; i < length && i < kMaxValueItems; ++i) {
            out.push_back(depth >= kMaxValueDepth ? Json("[…]") : jsonOf(value.property(static_cast<quint32>(i)), scene, depth + 1, budget));
        }
        if (length > kMaxValueItems) out.push_back("… " + std::to_string(length - kMaxValueItems) + " more");
        return out;
    }
    const QVariant variant = value.toVariant();
    if (auto typed = valueTypeJson(variant)) return *typed;
    if (value.isObject()) {
        if (depth >= kMaxValueDepth) return "[object]";
        Json out = Json::object();
        QJSValueIterator it(value);
        for (int count = 0; it.hasNext() && count < kMaxValueItems; ++count) {
            it.next();
            out[utf8(it.name())] = jsonOf(it.value(), scene, depth + 1, budget);
        }
        return out;
    }
    if (variant.canConvert<QString>()) return utf8(variant.toString());
    return "[" + std::string(variant.typeName() != nullptr ? variant.typeName() : "value") + "]";
}

Json jsonOf(const QJSValue& value, const Scene& scene) {
    int budget = kValueBudget;
    return jsonOf(value, scene, 0, budget);
}

QVariant variantOf(const Json& value) {
    const QJsonDocument document = QJsonDocument::fromJson(QByteArray::fromStdString(core::dumpJson(Json::array({value}))));
    return document.array().at(0).toVariant();
}

bool sameJson(const Json& a, const Json& b) {
    if (a.is_number() && b.is_number()) return std::abs(a.get<double>() - b.get<double>()) < 1e-9;
    return a == b;
}

// The JavaScript engine that can reach `object`.
QJSEngine* engineFor(QObject& object) {
    if (QQmlEngine* engine = qmlEngine(&object)) return engine;
    // A C++ item, such as a window's content item: the engine of its window's QML items.
    if (auto* item = qobject_cast<QQuickItem*>(&object); item != nullptr && item->window() != nullptr) {
        for (QQuickItem* child : item->window()->contentItem()->childItems()) {
            if (QQmlEngine* engine = qmlEngine(child)) return engine;
        }
    }
    return nullptr;
}

// A member of an object by a dotted path, such as "model.count". Value.
struct Member {
    QJSValue holder;
    QJSValue value;
    QString name;
};

std::string takeJsError(QJSEngine& engine) {
    if (!engine.hasError()) return {};
    return utf8(engine.catchError().toString());
}

std::variant<Member, std::string> memberOf(QJSEngine& engine, QObject& object, const QString& path) {
    const QStringList parts = path.split(QLatin1Char('.'), Qt::SkipEmptyParts);
    if (parts.isEmpty()) return std::string("The property name is empty.");
    QJSValue holder = engine.toScriptValue(&object);
    for (qsizetype i = 0; i + 1 < parts.size(); ++i) {
        QJSValue next = holder.property(parts[i]);
        if (next.isUndefined() || next.isNull()) {
            return quoted(parts.mid(0, i + 1).join(QLatin1Char('.'))) + " is " + (next.isNull() ? "null" : "undefined") + ".";
        }
        holder = next;
    }
    QJSValue value = holder.property(parts.last());
    if (std::string error = takeJsError(engine); !error.empty()) return error;
    return Member{holder, value, parts.last()};
}

// The property or method names of an object near `wanted`.
std::string memberNames(const QObject* object, const QString& wanted, bool methods) {
    if (object == nullptr) return {};
    const QMetaObject* meta = object->metaObject();
    QStringList near;
    QStringList all;
    const auto consider = [&](const QString& name) {
        if (name.startsWith(QLatin1Char('_')) || all.contains(name)) return;
        all << name;
        if (name.contains(wanted, Qt::CaseInsensitive) || wanted.contains(name, Qt::CaseInsensitive) || editDistance(name.toLower(), wanted.toLower()) <= 2) {
            near << name;
        }
    };
    if (methods) {
        for (int i = 0; i < meta->methodCount(); ++i) {
            const QMetaMethod method = meta->method(i);
            if (method.access() == QMetaMethod::Public && method.methodType() != QMetaMethod::Signal) consider(QString::fromLatin1(method.name()));
        }
    } else {
        for (int i = 0; i < meta->propertyCount(); ++i) consider(QString::fromLatin1(meta->property(i).name()));
    }
    const QStringList& shownNames = near.isEmpty() ? all : near;
    return " " + std::string(near.isEmpty() ? (methods ? "Its methods: " : "Its properties: ") : "Near: ") +
           utf8(shownNames.mid(0, kMaxChildrenListed).join(QStringLiteral(", "))) + ".";
}

// ---- Input ---------------------------------------------------------------------

using Stamp = std::function<unsigned long(unsigned long gap)>;

std::variant<Qt::KeyboardModifiers, std::string> parseModifiers(const Json& args) {
    Qt::KeyboardModifiers mods;
    const auto it = args.find("modifiers");
    if (it == args.end() || it->is_null()) return mods;
    QStringList names;
    if (it->is_string()) {
        names = QString::fromStdString(it->get<std::string>()).split(QLatin1Char('+'), Qt::SkipEmptyParts);
    } else if (it->is_array()) {
        for (const auto& entry : *it) {
            if (entry.is_string()) names << QString::fromStdString(entry.get<std::string>());
        }
    }
    for (const QString& raw : std::as_const(names)) {
        const QString name = raw.trimmed().toLower();
        if (name == u"ctrl" || name == u"control" || name == u"cmd" || name == u"command") mods |= Qt::ControlModifier;
        else if (name == u"shift") mods |= Qt::ShiftModifier;
        else if (name == u"alt" || name == u"option") mods |= Qt::AltModifier;
        else if (name == u"meta") mods |= Qt::MetaModifier;
        else return "Unknown modifier " + quoted(raw) + ". Use ctrl, shift, alt or meta.";
    }
    return mods;
}

// Where an input event goes. Value; the window is borrowed for the call.
struct Point {
    QQuickWindow* window = nullptr;
    QPointF pos;
    std::string target;  // the path, or empty for x and y
};

std::variant<Point, std::string> pointFor(const Scene& scene, const Json& args, bool requireEnabled) {
    if (args.contains("target")) {
        auto item = targetItem(scene, args);
        if (auto* text = std::get_if<std::string>(&item)) return *text;
        QQuickItem& found = *std::get<QQuickItem*>(item);
        const QString path = pathOf(found, scene);
        if (!found.isVisible() || found.opacity() <= 0.0) return "Item " + utf8(path) + " is hidden.";
        const QRectF rect = visibleRect(found);
        if (rect.isEmpty()) return "Item " + utf8(path) + " is outside its window or clipped away. Scroll it into view first.";
        if (requireEnabled && !found.isEnabled()) return "Item " + utf8(path) + " is disabled. Pass x and y to click it anyway.";
        return Point{found.window(), rect.center(), utf8(path)};
    }
    const auto x = numberArg(args, "x");
    const auto y = numberArg(args, "y");
    if (!x || !y) return std::string("Pass `target`, or both `x` and `y` in window coordinates.");
    const int index = intArg(args, "window", 0);
    if (index < 0 || index >= static_cast<int>(scene.windows.size())) {
        return "No window " + std::to_string(index) + ": " + std::to_string(scene.windows.size()) + " windows are visible.";
    }
    return Point{scene.windows[static_cast<std::size_t>(index)], QPointF(*x, *y), {}};
}

// The topmost visible item at a point, as QQuickItem::childAt finds it at
// each level. The popup overlay counts only where a popup covers the point.
QQuickItem* itemAt(QQuickWindow& window, const QPointF& pos) {
    QQuickItem* current = window.contentItem();
    for (;;) {
        QQuickItem* next = nullptr;
        const auto children = current->childItems();
        for (auto it = children.rbegin(); it != children.rend() && next == nullptr; ++it) {
            QQuickItem* child = *it;
            if (!child->isVisible() || child->opacity() <= 0.0 || !child->contains(child->mapFromScene(pos))) continue;
            if (child->inherits("QQuickOverlay") && child->childAt(child->mapFromScene(pos).x(), child->mapFromScene(pos).y()) == nullptr) continue;
            next = child;
        }
        if (next == nullptr) return current;
        current = next;
    }
}

QQuickItem* flickableOf(QQuickItem* item) {
    for (QQuickItem* current = item; current != nullptr; current = current->parentItem()) {
        if (current->inherits("QQuickFlickable")) return current;
    }
    return nullptr;
}

void sendMouse(QQuickWindow& window, unsigned long timestamp, const QPointF& pos, Qt::MouseButtons state, Qt::MouseButton button,
               QEvent::Type type, Qt::KeyboardModifiers mods) {
    QWindowSystemInterface::handleMouseEvent<QWindowSystemInterface::SynchronousDelivery>(&window, timestamp, pos, window.mapToGlobal(pos), state,
                                                                                          button, type, mods);
}

// Sends one key event as a platform plugin does. On macOS, QGuiApplication
// leaves shortcuts to the platform plugin, so a key press offers itself to
// the shortcut map first, as QTest does there.
void sendKey(QQuickWindow& window, unsigned long timestamp, QEvent::Type type, int key, Qt::KeyboardModifiers mods, const QString& text) {
#if defined(Q_OS_MACOS)
    if (type == QEvent::KeyPress && QWindowSystemInterface::handleShortcutEvent(&window, timestamp, key, mods, 0, 0, 0, text)) return;
#endif
    QWindowSystemInterface::handleKeyEvent<QWindowSystemInterface::SynchronousDelivery>(&window, timestamp, type, key, mods, text);
}

QString keyText(int key, Qt::KeyboardModifiers mods) {
    if (mods & (Qt::ControlModifier | Qt::MetaModifier)) return {};
    switch (key) {
    case Qt::Key_Return:
    case Qt::Key_Enter: return QStringLiteral("\r");
    case Qt::Key_Tab: return QStringLiteral("\t");
    case Qt::Key_Backspace: return QString(QChar(0x08));
    case Qt::Key_Escape: return QString(QChar(0x1b));
    case Qt::Key_Delete: return QString(QChar(0x7f));
    default: break;
    }
    if (key >= Qt::Key_Space && key <= Qt::Key_AsciiTilde) {
        const QChar character(key);
        return (mods & Qt::ShiftModifier) ? QString(character) : QString(character.toLower());
    }
    return {};
}

// The window keys go to: the target's, else the focus window, else the first.
// Offscreen, the window becomes the focus window, so its focus item takes the keys.
std::variant<QQuickWindow*, std::string> keyWindow(const Scene& scene, const Json& args) {
    QQuickWindow* window = nullptr;
    if (args.contains("target")) {
        auto item = targetItem(scene, args);
        if (auto* text = std::get_if<std::string>(&item)) return *text;
        QQuickItem* found = std::get<QQuickItem*>(item);
        found->forceActiveFocus(Qt::OtherFocusReason);
        window = found->window();
    } else if (auto* focus = qobject_cast<QQuickWindow*>(QGuiApplication::focusWindow()); focus != nullptr && windowIndex(focus, scene) >= 0) {
        window = focus;
    } else if (!scene.windows.empty()) {
        window = scene.windows.front();
    }
    if (window == nullptr) return std::string("No window is visible.");
    if (QGuiApplication::platformName() == u"offscreen" && QGuiApplication::focusWindow() != window) {
        window->requestActivate();
        QWindowSystemInterface::flushWindowSystemEvents();
    }
    return window;
}

Json focusJson(QQuickWindow& window, const Scene& scene) {
    QQuickItem* focus = window.activeFocusItem();
    if (focus == nullptr || focus == window.contentItem()) return nullptr;
    Json out{{"path", utf8(pathOf(*focus, scene))}, {"type", utf8(typeName(*focus))}};
    if (const QString text = stringProperty(*focus, "text"); !text.isEmpty()) out["text"] = label(text);
    return out;
}

// ---- Tools ---------------------------------------------------------------------

Json treeRow(const Node& node, const Labels& labels, bool all) {
    QQuickItem& item = *node.item;
    Json row{{"path", utf8(node.path)}, {"type", utf8(typeName(item))}};
    if (const QString name = ownName(item); !name.isEmpty()) row["name"] = utf8(name);
    if (!labels.text.isEmpty()) row["text"] = label(labels.text);
    if (!labels.title.isEmpty()) row["title"] = label(labels.title);
    if (!labels.placeholder.isEmpty()) row["placeholder"] = label(labels.placeholder);
    if (!labels.a11y.isEmpty() && labels.a11y != labels.text) row["a11y"] = label(labels.a11y);
    if (!labels.tip.isEmpty() && labels.tip != labels.text && labels.tip != labels.a11y) row["tip"] = label(labels.tip);
    row["geo"] = geometry(node.rect);
    if (!item.isEnabled()) row["disabled"] = true;
    const QVariant checked = item.property("checked");
    if (checked.metaType().id() == QMetaType::Bool && (item.property("checkable").toBool() || checked.toBool())) row["checked"] = checked.toBool();
    if (item.hasActiveFocus()) row["focus"] = true;
    if (all && !node.visible) row["hidden"] = true;
    if (all && node.visible && node.shown.isEmpty()) row["offscreen"] = true;
    return row;
}

Json uiTree(const Json& args) {
    const Scene scene = scanScene();
    if (scene.windows.empty()) return fail("No window is visible. The app may still be starting: retry with ui_wait.");
    const bool all = flagArg(args, "all");
    const int maxDepth = intArg(args, "depth", 0);
    const int limit = std::clamp(intArg(args, "limit", kDefaultTreeLimit), 1, kMaxTreeLimit);
    const QString match = textArg(args, "match");
    std::vector<Json> rows;
    int total = 0;
    // The labels of the listed ancestor at each depth, so the label item of a
    // control that repeats its control's text is not listed twice.
    std::vector<QStringList> inherited;
    auto visit = [&](const Node& node) {
        if (maxDepth > 0 && node.depth > maxDepth) return false;
        inherited.resize(static_cast<std::size_t>(std::max(0, node.depth - 1)));
        const Labels labels = labelsOf(*node.item);
        const QString name = ownName(*node.item);
        bool listed = false;
        if (all || !node.shown.isEmpty()) {
            // A control's own label item, such as the label of a Button or the PlaceholderText of a TextField.
            const bool repeat = !all && !uniqueName(name, scene) && !isControl(*node.item) && !labels.text.isEmpty() &&
                                std::ranges::any_of(inherited, [&](const QStringList& texts) { return texts.contains(labels.text); });
            if (!match.isEmpty()) {
                listed = !repeat && (name.contains(match, Qt::CaseInsensitive) || labels.contains(match));
            } else {
                listed = all || (!repeat && (!name.isEmpty() || labels.any() || isControl(*node.item)));
            }
        }
        if (listed) {
            ++total;
            if (static_cast<int>(rows.size()) < limit) rows.push_back(treeRow(node, labels, all));
        }
        inherited.push_back(listed ? QStringList{labels.text, labels.title, labels.placeholder, labels.a11y} : QStringList());
        return maxDepth <= 0 || node.depth < maxDepth;
    };
    QString rootPath;
    Json rootRow;
    if (args.contains("root")) {
        auto root = targetItem(scene, args, "root");
        if (auto* text = std::get_if<std::string>(&root)) return fail(*text);
        QQuickItem& item = *std::get<QQuickItem*>(root);
        rootPath = pathOf(item, scene);
        const Node node{&item, 0, item.isVisible(), sceneRect(item), visibleRect(item), rootPath};
        rootRow = treeRow(node, labelsOf(item), all);
        QRectF clip = item.window() != nullptr ? windowRect(*item.window()) : QRectF();
        for (const QQuickItem* ancestor = &item; ancestor != nullptr; ancestor = ancestor->parentItem()) {
            if (ancestor->clip()) clip &= sceneRect(*ancestor);
        }
        walkItems(scene, item, rootPath, 1, clip, all, visit);
    } else {
        walkScene(scene, all, visit);
    }
    Json windows = Json::array();
    for (std::size_t k = 0; k < scene.windows.size(); ++k) {
        QQuickWindow& window = *scene.windows[k];
        Json entry{{"index", k}, {"title", utf8(window.title())}, {"size", Json::array({window.width(), window.height()})},
                   {"active", QGuiApplication::focusWindow() == &window}};
        if (Json focus = focusJson(window, scene); !focus.is_null()) entry["focus"] = std::move(focus);
        windows.push_back(std::move(entry));
    }
    Json header{{"windows", std::move(windows)}, {"listed", rows.size()}};
    if (!rootPath.isEmpty()) header["root"] = utf8(rootPath);
    if (total > static_cast<int>(rows.size())) {
        header["truncated"] = "Listed " + std::to_string(rows.size()) + " of " + std::to_string(total) +
                              " items. Narrow it with root, depth or match, or raise limit (at most " + std::to_string(kMaxTreeLimit) + ").";
    }
    std::string text = core::dumpJson(header);
    if (!rootRow.is_null()) text += "\n" + core::dumpJson(rootRow);
    for (const Json& row : rows) text += "\n" + core::dumpJson(row);
    return Json{{"content", Json::array({Json{{"type", "text"}, {"text", std::move(text)}}})}};
}

Json uiScreenshot(const Json& args) {
    const Scene scene = scanScene();
    if (scene.windows.empty()) return fail("No window is visible. The app may still be starting: retry with ui_wait.");
    QQuickWindow* window = nullptr;
    QRectF crop;
    std::string itemPath;
    if (args.contains("item")) {
        auto item = targetItem(scene, args, "item");
        if (auto* text = std::get_if<std::string>(&item)) return fail(*text);
        QQuickItem& found = *std::get<QQuickItem*>(item);
        itemPath = utf8(pathOf(found, scene));
        crop = visibleRect(found);
        if (!found.isVisible() || crop.isEmpty()) return fail("Item " + itemPath + " is not on screen: hidden, clipped or outside its window.");
        window = found.window();
    } else {
        const int index = intArg(args, "window", 0);
        if (index < 0 || index >= static_cast<int>(scene.windows.size())) {
            return fail("No window " + std::to_string(index) + ": " + std::to_string(scene.windows.size()) + " windows are visible.");
        }
        window = scene.windows[static_cast<std::size_t>(index)];
    }
    QImage image = window->grabWindow();
    if (image.isNull()) return fail("The window grab returned no image.");
    if (!crop.isEmpty()) {
        const qreal ratio = image.devicePixelRatio();
        const QRect pixels =
            QRectF(crop.x() * ratio, crop.y() * ratio, crop.width() * ratio, crop.height() * ratio).toAlignedRect() & image.rect();
        image = image.copy(pixels);
    }
    image.setDevicePixelRatio(1.0);
    if (std::max(image.width(), image.height()) > kMaxImageSide) {
        image = image.scaled(kMaxImageSide, kMaxImageSide, Qt::KeepAspectRatio, Qt::SmoothTransformation);
    }
    QByteArray png;
    QBuffer buffer(&png);
    buffer.open(QIODevice::WriteOnly);
    if (!image.save(&buffer, "PNG") || png.isEmpty()) return fail("The window grab could not be encoded as PNG.");
    Json facts{{"width", image.width()}, {"height", image.height()}, {"window", Json::array({window->width(), window->height()})}};
    if (!itemPath.empty()) facts["item"] = itemPath;
    if (const QString path = textArg(args, "path"); !path.isEmpty()) {
        if (QDir::isRelativePath(path)) return fail("`path` must be absolute: " + utf8(path));
        QDir().mkpath(QFileInfo(path).absolutePath());
        QFile file(path);
        if (!file.open(QIODevice::WriteOnly) || file.write(png) != png.size()) return fail("The screenshot could not be written to " + utf8(path) + ".");
        facts["saved"] = utf8(path);
    }
    return Json{{"content", Json::array({Json{{"type", "image"}, {"data", png.toBase64().toStdString()}, {"mimeType", "image/png"}},
                                         Json{{"type", "text"}, {"text", core::dumpJson(facts)}}})}};
}

Json uiClick(const Json& args, const Stamp& stamp) {
    const Scene scene = scanScene();
    auto point = pointFor(scene, args, true);
    if (auto* text = std::get_if<std::string>(&point)) return fail(*text);
    const Point at = std::get<Point>(point);
    auto mods = parseModifiers(args);
    if (auto* text = std::get_if<std::string>(&mods)) return fail(*text);
    const QString buttonName = textArg(args, "button").toLower();
    Qt::MouseButton button = Qt::LeftButton;
    if (buttonName == u"right") button = Qt::RightButton;
    else if (buttonName == u"middle") button = Qt::MiddleButton;
    else if (!buttonName.isEmpty() && buttonName != u"left") return fail("Unknown button " + quoted(buttonName) + ". Use left, right or middle.");
    const bool twice = flagArg(args, "double");
    const auto keys = std::get<Qt::KeyboardModifiers>(mods);
    QQuickItem* hit = itemAt(*at.window, at.pos);
    Json result{{"ok", true}, {"at", Json::array({std::lround(at.pos.x()), std::lround(at.pos.y())})}, {"window", windowIndex(at.window, scene)}};
    if (!at.target.empty()) result["target"] = at.target;
    if (hit != nullptr) result["hit"] = utf8(pathOf(*hit, scene));
    // A handler can close the window: each event checks it first.
    const QPointer<QQuickWindow> window(at.window);
    // The first press waits a double-click interval after the last one, so
    // two calls never read as one double click.
    const auto interval = static_cast<unsigned long>(QGuiApplication::styleHints()->mouseDoubleClickInterval());
    sendMouse(*window, stamp(interval + 50), at.pos, Qt::NoButton, Qt::NoButton, QEvent::MouseMove, keys);
    for (int round = 0; round < (twice ? 2 : 1) && window; ++round) {
        sendMouse(*window, stamp(1), at.pos, button, button, QEvent::MouseButtonPress, keys);
        if (window) sendMouse(*window, stamp(1), at.pos, Qt::NoButton, button, QEvent::MouseButtonRelease, keys);
    }
    return core::jsonResult(result);
}

Json uiType(const Json& args, const Stamp& stamp) {
    const QString text = textArg(args, "text");
    if (text.isEmpty()) return fail("Pass `text`: the characters to type.");
    const Scene scene = scanScene();
    auto target = keyWindow(scene, args);
    if (auto* error = std::get_if<std::string>(&target)) return fail(*error);
    const QPointer<QQuickWindow> window(std::get<QQuickWindow*>(target));
    for (qsizetype i = 0; i < text.size() && window; ++i) {
        QString character(text[i]);
        if (text[i].isHighSurrogate() && i + 1 < text.size()) character += text[++i];
        int key = Qt::Key_unknown;
        if (character == u"\n") {
            key = Qt::Key_Return;
            character = QStringLiteral("\r");
        } else if (character.size() == 1 && character[0].unicode() >= 0x20 && character[0].unicode() < 0x7f) {
            key = character[0].toUpper().unicode();
        }
        sendKey(*window, stamp(1), QEvent::KeyPress, key, Qt::NoModifier, character);
        if (window) sendKey(*window, stamp(1), QEvent::KeyRelease, key, Qt::NoModifier, character);
    }
    if (!window) return core::jsonResult(Json{{"ok", true}, {"typed", text.size()}, {"note", "The window closed while typing."}});
    return core::jsonResult(Json{{"ok", true}, {"typed", text.size()}, {"focus", focusJson(*window, scanScene())}});
}

Json uiKey(const Json& args, const Stamp& stamp) {
    const QString spec = textArg(args, "key");
    if (spec.isEmpty()) return fail("Pass `key`, such as \"Return\", \"Escape\", \"Ctrl+Z\" or \"Shift+Tab\".");
    const QKeySequence sequence = QKeySequence::fromString(spec, QKeySequence::PortableText);
    if (sequence.isEmpty() || sequence[0].key() == Qt::Key_unknown) return fail("Unknown key " + quoted(spec) + ". Use Qt key names: Return, Escape, Tab, Space, Left, F5, Ctrl+Z.");
    auto extra = parseModifiers(args);
    if (auto* text = std::get_if<std::string>(&extra)) return fail(*text);
    const Scene scene = scanScene();
    auto target = keyWindow(scene, args);
    if (auto* error = std::get_if<std::string>(&target)) return fail(*error);
    const QPointer<QQuickWindow> window(std::get<QQuickWindow*>(target));
    const int key = sequence[0].key();
    const Qt::KeyboardModifiers mods = sequence[0].keyboardModifiers() | std::get<Qt::KeyboardModifiers>(extra);
    const QString text = keyText(key, mods);
    sendKey(*window, stamp(1), QEvent::KeyPress, key, mods, text);
    if (window) sendKey(*window, stamp(1), QEvent::KeyRelease, key, mods, text);
    Json result{{"ok", true}, {"key", utf8(QKeySequence(sequence[0].key() | mods).toString(QKeySequence::PortableText))}};
    if (window) result["focus"] = focusJson(*window, scanScene());
    return core::jsonResult(result);
}

Json uiScroll(const Json& args, const Stamp& stamp) {
    const Scene scene = scanScene();
    auto point = pointFor(scene, args, false);
    if (auto* text = std::get_if<std::string>(&point)) return fail(*text);
    const Point at = std::get<Point>(point);
    auto mods = parseModifiers(args);
    if (auto* text = std::get_if<std::string>(&mods)) return fail(*text);
    double dx = numberArg(args, "dx").value_or(0.0);
    double dy = numberArg(args, "dy").value_or(0.0);
    if (dx == 0.0 && dy == 0.0) dy = 1.0;
    QQuickItem* flickable = flickableOf(itemAt(*at.window, at.pos));
    const QPointer<QQuickItem> watched(flickable);
    const auto offset = [](const QQuickItem* item) { return Json::array({item->property("contentX").toDouble(), item->property("contentY").toDouble()}); };
    Json result{{"ok", true}, {"at", Json::array({std::lround(at.pos.x()), std::lround(at.pos.y())})}};
    if (flickable != nullptr) {
        result["flickable"] = utf8(pathOf(*flickable, scene));
        result["before"] = offset(flickable);
    }
    const QPointer<QQuickWindow> window(at.window);
    const auto keys = std::get<Qt::KeyboardModifiers>(mods);
    sendMouse(*window, stamp(1), at.pos, Qt::NoButton, Qt::NoButton, QEvent::MouseMove, keys);
    // Positive dy scrolls down, so the wheel turns towards the person.
    const QPoint angle(static_cast<int>(std::lround(-dx * kWheelStep)), static_cast<int>(std::lround(-dy * kWheelStep)));
    if (window) {
        QWindowSystemInterface::handleWheelEvent(window, stamp(1), at.pos, window->mapToGlobal(at.pos), QPoint(), angle, keys);
        QWindowSystemInterface::flushWindowSystemEvents();
    }
    if (watched) result["after"] = offset(watched);
    return core::jsonResult(result);
}

// Resolves the target of ui_get, ui_set and ui_invoke and its JavaScript engine.
struct Reached {
    QObject* object = nullptr;
    QJSEngine* engine = nullptr;
};

std::variant<Reached, std::string> reach(const Scene& scene, const Json& args) {
    const auto it = args.find("target");
    if (it == args.end()) return std::string("Pass `target`.");
    auto resolved = resolveTarget(scene, *it);
    if (auto* text = std::get_if<std::string>(&resolved)) return *text;
    QObject* object = std::get<Found>(resolved).object;
    QJSEngine* engine = engineFor(*object);
    if (engine == nullptr) return "The target " + core::dumpJson(*it) + " has no QML engine.";
    return Reached{object, engine};
}

Json uiGet(const Json& args) {
    const Scene scene = scanScene();
    const QString property = textArg(args, "property");
    if (property.isEmpty()) return fail("Pass `property`, such as \"text\", \"checked\" or \"model.count\".");
    auto reached = reach(scene, args);
    if (auto* text = std::get_if<std::string>(&reached)) return fail(*text);
    const Reached target = std::get<Reached>(reached);
    auto member = memberOf(*target.engine, *target.object, property);
    if (auto* text = std::get_if<std::string>(&member)) return fail(*text);
    const Member& found = std::get<Member>(member);
    if (found.value.isUndefined() && found.holder.isQObject() && found.holder.toQObject()->metaObject()->indexOfProperty(found.name.toUtf8().constData()) < 0) {
        return fail(utf8(typeName(*found.holder.toQObject())) + " has no property " + quoted(found.name) + "." +
                    memberNames(found.holder.toQObject(), found.name, false));
    }
    return core::jsonResult(Json{{"value", jsonOf(found.value, scene)}});
}

Json uiSet(const Json& args) {
    const Scene scene = scanScene();
    const QString property = textArg(args, "property");
    if (property.isEmpty()) return fail("Pass `property`.");
    if (!args.contains("value")) return fail("Pass `value`.");
    auto reached = reach(scene, args);
    if (auto* text = std::get_if<std::string>(&reached)) return fail(*text);
    const Reached target = std::get<Reached>(reached);
    auto member = memberOf(*target.engine, *target.object, property);
    if (auto* text = std::get_if<std::string>(&member)) return fail(*text);
    Member found = std::get<Member>(member);
    if (QObject* holder = found.holder.toQObject(); holder != nullptr) {
        const int index = holder->metaObject()->indexOfProperty(found.name.toUtf8().constData());
        if (index < 0) return fail(utf8(typeName(*holder)) + " has no property " + quoted(found.name) + "." + memberNames(holder, found.name, false));
        if (!holder->metaObject()->property(index).isWritable()) return fail("Property " + quoted(found.name) + " of " + utf8(typeName(*holder)) + " is read-only.");
    }
    found.holder.setProperty(found.name, target.engine->toScriptValue(variantOf(args["value"])));
    if (std::string error = takeJsError(*target.engine); !error.empty()) return fail(error);
    return core::jsonResult(Json{{"ok", true}, {"value", jsonOf(found.holder.property(found.name), scene)}});
}

Json uiInvoke(const Json& args) {
    const Scene scene = scanScene();
    const QString method = textArg(args, "method");
    if (method.isEmpty()) return fail("Pass `method`: an invokable method or a QML function of the target.");
    auto reached = reach(scene, args);
    if (auto* text = std::get_if<std::string>(&reached)) return fail(*text);
    const Reached target = std::get<Reached>(reached);
    auto member = memberOf(*target.engine, *target.object, method);
    if (auto* text = std::get_if<std::string>(&member)) return fail(*text);
    const Member& found = std::get<Member>(member);
    if (!found.value.isCallable()) {
        QObject* holder = found.holder.toQObject();
        return fail((holder != nullptr ? utf8(typeName(*holder)) : std::string("The object")) + " has no method " + quoted(found.name) + "." +
                    memberNames(holder, found.name, true));
    }
    QJSValueList jsArgs;
    if (const auto it = args.find("args"); it != args.end() && it->is_array()) {
        for (const auto& value : *it) jsArgs << target.engine->toScriptValue(variantOf(value));
    }
    const QJSValue result = found.value.callWithInstance(found.holder, jsArgs);
    if (std::string error = takeJsError(*target.engine); !error.empty()) return fail(error);
    if (result.isError()) return fail(utf8(result.toString()));
    return core::jsonResult(Json{{"ok", true}, {"result", jsonOf(result, scanScene())}});
}

// What ui_wait saw on one check. Value.
struct WaitCheck {
    bool met = false;
    std::string state;  // what the last check saw
    Json value;
};

WaitCheck checkWait(const Json& args) {
    const Scene scene = scanScene();
    WaitCheck check;
    auto resolved = resolveTarget(scene, args.value("target", Json()));
    const auto visibleWanted = args.find("visible");
    const bool wantsVisible = visibleWanted != args.end() && visibleWanted->is_boolean();
    if (auto* text = std::get_if<std::string>(&resolved)) {
        // An item that is not there is not visible.
        check.met = wantsVisible && !visibleWanted->get<bool>() && !args.contains("property");
        check.state = *text;
        return check;
    }
    const Found found = std::get<Found>(resolved);
    const bool isShown = foundShown(found);
    const std::string where = found.item != nullptr ? utf8(pathOf(*found.item, scene)) : utf8(typeName(*found.object));
    bool met = wantsVisible ? isShown == visibleWanted->get<bool>() : (args.contains("property") || isShown);
    check.state = where + (isShown ? " is visible" : " is not visible");
    if (const QString property = textArg(args, "property"); !property.isEmpty()) {
        QJSEngine* engine = engineFor(*found.object);
        if (engine == nullptr) {
            check.state = where + " has no QML engine";
            return check;
        }
        auto member = memberOf(*engine, *found.object, property);
        if (auto* text = std::get_if<std::string>(&member)) {
            check.state = *text;
            return check;
        }
        check.value = jsonOf(std::get<Member>(member).value, scene);
        const auto equals = args.find("equals");
        met = met && (equals != args.end() ? sameJson(check.value, *equals) : std::get<Member>(member).value.toBool());
        check.state += ", " + utf8(property) + " = " + core::dumpJson(check.value);
    }
    check.met = met;
    return check;
}

std::string waitCondition(const Json& args) {
    std::string condition = core::dumpJson(args.value("target", Json()));
    if (const auto it = args.find("visible"); it != args.end() && it->is_boolean()) condition += it->get<bool>() ? " visible" : " not visible";
    if (const QString property = textArg(args, "property"); !property.isEmpty()) {
        condition += "." + utf8(property) + (args.contains("equals") ? " == " + core::dumpJson(args["equals"]) : std::string(" truthy"));
    }
    if (!args.contains("visible") && !args.contains("property")) condition += " visible";
    return condition;
}

Json prop(const char* type, const char* description) { return Json{{"type", type}, {"description", description}}; }

Json targetProp(const char* description) {
    return Json{{"description", description},
                {"anyOf", Json::array({Json{{"type", "string"}},
                                       Json{{"type", "object"},
                                            {"properties", Json{{"text", prop("string", "A text the item shows.")},
                                                                {"type", prop("string", "Only items of this QML type, such as Button.")}}},
                                            {"required", Json::array({"text"})}}})}};
}

Json schema(Json properties, Json required = Json::array()) {
    Json out{{"type", "object"}, {"properties", std::move(properties)}};
    if (!required.empty()) out["required"] = std::move(required);
    return out;
}

Json annotations(bool readOnly) {
    // An input tool acts as the person at the keyboard: it can run any
    // command of the app, paid generation included.
    return Json{{"readOnlyHint", readOnly}, {"destructiveHint", !readOnly}, {"openWorldHint", !readOnly}};
}

const char* const kTargetHelp =
    "A path from ui_tree, an objectName, or {\"text\": \"...\"} for the first visible item that shows that text.";

Json buildTools() {
    const Json modifiers = prop("array", "Modifier keys held: ctrl (Command on macOS, as Qt shortcuts), shift, alt, meta.");
    Json modifierList = modifiers;
    modifierList["items"] = Json{{"type", "string"}};
    return Json::array({
        Json{{"name", "ui_tree"},
             {"description",
              "List the visible Qt Quick items of the app's windows, depth first, one JSON object per line after a header line. "
              "Each item has a path, its QML type, name (objectName), text, title, placeholder, a11y (Accessible.name), tip "
              "(ToolTip.text), geo [x, y, width, height] in window coordinates, and disabled, checked and focus when they apply. By "
              "default only items with a name, a label or a control role are listed; all: true lists every item, hidden ones too. A "
              "path starts at a uniquely named ancestor (#name) or at the window root (@k/ for window k > 0) and names each child by "
              "objectName or type, with [k] when siblings share it. Lists at most `limit` items and says how many it left out."},
             {"inputSchema", schema({{"root", targetProp("List only this item and the items below it.")},
                                     {"depth", prop("integer", "Levels below the root to walk. 0 or absent: all.")},
                                     {"match", prop("string", "List only items whose objectName or text contains this, any case.")},
                                     {"all", prop("boolean", "List every item, also unnamed containers and hidden items.")},
                                     {"limit", prop("integer", "Most items to list (default 200, at most 1000).")}})},
             {"annotations", annotations(true)}},
        Json{{"name", "ui_screenshot"},
             {"description",
              "See the app: a PNG grab of a window or of one item, at most 1568 pixels on its long side. Saves the PNG to `path` too "
              "when given."},
             {"inputSchema", schema({{"item", targetProp(kTargetHelp)},
                                     {"window", prop("integer", "The window index from ui_tree (default 0). Ignored with item.")},
                                     {"path", prop("string", "Absolute file path to save the PNG to.")}})},
             {"annotations", annotations(true)}},
        Json{{"name", "ui_click"},
             {"description",
              "Click as a mouse does: move, press and release at the centre of the target's visible part, or at x and y in window "
              "coordinates. Refuses a hidden, clipped or disabled target. Returns the point and the topmost item there."},
             {"inputSchema", schema({{"target", targetProp(kTargetHelp)},
                                     {"x", prop("number", "Window x, with y, in place of target.")},
                                     {"y", prop("number", "Window y.")},
                                     {"window", prop("integer", "The window of x and y (default 0).")},
                                     {"button", prop("string", "left (default), right or middle.")},
                                     {"double", prop("boolean", "Click twice, as a double click.")},
                                     {"modifiers", modifierList}})},
             {"annotations", annotations(false)}},
        Json{{"name", "ui_type"},
             {"description",
              "Type text as key presses into the item with the keyboard focus, or into `target`, which gets the focus first. A "
              "newline presses Return. Returns the focus item and its text."},
             {"inputSchema", schema({{"text", prop("string", "The characters to type.")}, {"target", targetProp(kTargetHelp)}},
                                    Json::array({"text"}))},
             {"annotations", annotations(false)}},
        Json{{"name", "ui_key"},
             {"description",
              "Press and release one key, with modifiers, as the keyboard does: shortcuts of the app react. Qt key names: Return, "
              "Escape, Tab, Space, Backspace, Delete, Left, Up, F5, A, Ctrl+Z, Shift+Tab."},
             {"inputSchema", schema({{"key", prop("string", "The key, such as \"Return\" or \"Ctrl+Shift+Z\".")},
                                     {"modifiers", modifierList},
                                     {"target", targetProp("An item that gets the keyboard focus first.")}},
                                    Json::array({"key"}))},
             {"annotations", annotations(false)}},
        Json{{"name", "ui_scroll"},
             {"description",
              "Turn the mouse wheel over the target or at x and y. dy and dx count wheel steps: positive dy scrolls down, positive dx "
              "right. Returns the content offset of the scroll view there before and after."},
             {"inputSchema", schema({{"target", targetProp(kTargetHelp)},
                                     {"x", prop("number", "Window x, with y, in place of target.")},
                                     {"y", prop("number", "Window y.")},
                                     {"window", prop("integer", "The window of x and y (default 0).")},
                                     {"dx", prop("number", "Steps to the right (negative: left).")},
                                     {"dy", prop("number", "Steps down (negative: up). Default 1 when dx and dy are absent.")},
                                     {"modifiers", modifierList}})},
             {"annotations", annotations(false)}},
        Json{{"name", "ui_get"},
             {"description", "Read a QML property of the target. `property` can be a dotted path, such as \"model.count\"."},
             {"inputSchema", schema({{"target", targetProp(kTargetHelp)}, {"property", prop("string", "The property name or dotted path.")}},
                                    Json::array({"target", "property"}))},
             {"annotations", annotations(true)}},
        Json{{"name", "ui_set"},
             {"description", "Write a QML property of the target, as a JavaScript assignment does: it replaces a binding. Returns the new value."},
             {"inputSchema", schema({{"target", targetProp(kTargetHelp)},
                                     {"property", prop("string", "The property name or dotted path.")},
                                     {"value", Json{{"description", "The JSON value to write."}}}},
                                    Json::array({"target", "property", "value"}))},
             {"annotations", annotations(false)}},
        Json{{"name", "ui_invoke"},
             {"description", "Call an invokable method or a QML function of the target with JSON arguments. Returns its result."},
             {"inputSchema", schema({{"target", targetProp(kTargetHelp)},
                                     {"method", prop("string", "The method name or dotted path, such as \"controller.refresh\".")},
                                     {"args", Json{{"type", "array"}, {"description", "The arguments, in order."}}}},
                                    Json::array({"target", "method"}))},
             {"annotations", annotations(false)}},
        Json{{"name", "ui_wait"},
             {"description",
              "Wait until a condition holds, without blocking the app: the target is there and visible (default), visible true or "
              "false (an absent item is not visible), or `property` equals `equals` (truthy when equals is absent). Answers at once "
              "when it already holds. A timeout is an error that says what the last check saw."},
             {"inputSchema", schema({{"target", targetProp(kTargetHelp)},
                                     {"property", prop("string", "A property name or dotted path to watch.")},
                                     {"equals", Json{{"description", "The JSON value the property must have."}}},
                                     {"visible", prop("boolean", "Wait until the target is visible (true) or not (false).")},
                                     {"timeout_ms", prop("integer", "Longest wait in ms (default 5000, at most 120000).")}},
                                    Json::array({"target"}))},
             {"annotations", annotations(true)}},
    });
}

}  // namespace

// ---- TimelineMcpUi -----------------------------------------------------------

struct TimelineMcpUi::Wait {
    Json arguments;
    qint64 startedMs = 0;
    qint64 deadlineMs = 0;
    CallDone done;
};

bool TimelineMcpUi::enabled() { return qEnvironmentVariable("NT_UI_CONTROL") == u"1"; }

QString TimelineMcpUi::appName(const QString& app) { return enabled() ? app + QStringLiteral("ui") : app; }

const Json& TimelineMcpUi::tools() {
    // Built once and never changed.
    static const Json list = buildTools();
    return list;
}

bool TimelineMcpUi::handles(const std::string& name) {
    return std::ranges::any_of(tools(), [&](const Json& tool) { return tool.value("name", std::string()) == name; });
}

TimelineMcpUi::TimelineMcpUi(QObject* parent) : QObject(parent) {
    m_clock.start();
    m_poll.setInterval(kPollMs);
    connect(&m_poll, &QTimer::timeout, this, &TimelineMcpUi::poll);
}

TimelineMcpUi::~TimelineMcpUi() = default;

unsigned long TimelineMcpUi::nextTimestamp(unsigned long gap) {
    const auto now = static_cast<unsigned long>(m_clock.elapsed());
    m_lastTimestamp = std::max(now, m_lastTimestamp + gap);
    return m_lastTimestamp;
}

void TimelineMcpUi::listTools(ToolsDone done) { done(tools()); }

void TimelineMcpUi::callTool(const std::string& name, Json arguments, CallDone done) {
    if (!arguments.is_object()) arguments = Json::object();
    if (name == "ui_wait") {
        wait(arguments, std::move(done));
        return;
    }
    const Stamp stamp = [this](unsigned long gap) { return nextTimestamp(gap); };
    Json result;
    try {
        if (name == "ui_tree") result = uiTree(arguments);
        else if (name == "ui_screenshot") result = uiScreenshot(arguments);
        else if (name == "ui_click") result = uiClick(arguments, stamp);
        else if (name == "ui_type") result = uiType(arguments, stamp);
        else if (name == "ui_key") result = uiKey(arguments, stamp);
        else if (name == "ui_scroll") result = uiScroll(arguments, stamp);
        else if (name == "ui_get") result = uiGet(arguments);
        else if (name == "ui_set") result = uiSet(arguments);
        else if (name == "ui_invoke") result = uiInvoke(arguments);
        else {
            done(core::RpcError{core::rpc::kInvalidParams, "Unknown tool: " + name + "."});
            return;
        }
    } catch (const std::exception& error) {
        result = fail(name + " failed: " + error.what());
    }
    done(std::move(result));
}

void TimelineMcpUi::wait(const Json& arguments, CallDone done) {
    if (!arguments.contains("target")) {
        done(fail("Pass `target`."));
        return;
    }
    const int timeout = std::clamp(arguments.contains("timeout_ms") ? intArg(arguments, "timeout_ms", kDefaultWaitMs)
                                                                    : intArg(arguments, "timeoutMs", kDefaultWaitMs),
                                   0, kMaxWaitMs);
    const qint64 now = m_clock.elapsed();
    m_waits.push_back(std::make_unique<Wait>(Wait{arguments, now, now + timeout, std::move(done)}));
    poll();
}

void TimelineMcpUi::poll() {
    // Settle every wait first and answer after, so an answer never sees the list half changed.
    std::vector<std::pair<CallDone, Json>> answers;
    const qint64 now = m_clock.elapsed();
    for (auto it = m_waits.begin(); it != m_waits.end();) {
        Wait& wait = **it;
        WaitCheck check;
        try {
            check = checkWait(wait.arguments);
        } catch (const std::exception& error) {
            check.state = std::string("the check failed: ") + error.what();
        }
        if (check.met) {
            Json result{{"ok", true}, {"waitedMs", now - wait.startedMs}, {"state", check.state}};
            if (!check.value.is_null()) result["value"] = check.value;
            answers.emplace_back(std::move(wait.done), core::jsonResult(result));
        } else if (now >= wait.deadlineMs) {
            answers.emplace_back(std::move(wait.done), fail("ui_wait timed out after " + std::to_string(now - wait.startedMs) + " ms waiting for " +
                                                            waitCondition(wait.arguments) + ". Last check: " + check.state));
        } else {
            ++it;
            continue;
        }
        it = m_waits.erase(it);
    }
    if (m_waits.empty()) m_poll.stop();
    else if (!m_poll.isActive()) m_poll.start();
    for (auto& [done, result] : answers) done(std::move(result));
}

// ---- TimelineMcpUiServer -----------------------------------------------------

std::unique_ptr<TimelineMcpUiServer> TimelineMcpUiServer::startIfEnabled(const QString& app) {
    if (!TimelineMcpUi::enabled()) return nullptr;
    auto server = std::make_unique<TimelineMcpUiServer>(TimelineMcpUi::appName(app));
    if (!server->listening()) return nullptr;
    return server;
}

TimelineMcpUiServer::TimelineMcpUiServer(const QString& app, QObject* parent) : QObject(parent) {
    auto folder = core::privateFolder(true);
    if (!folder) {
        qWarning().noquote() << "MCP UI control: no private folder:" << QString::fromStdString(folder.error().message);
        return;
    }
    const std::string name = app.toStdString();
    const Json cache{{"tools", TimelineMcpUi::tools()}, {"resources", Json::array()}, {"contents", Json::object()}};
    if (auto cached = core::writeToolsCache(folder.value(), name, cache); !cached) {
        qWarning().noquote() << "MCP UI control: the tools cache was not written:" << QString::fromStdString(cached.error().message);
    }
    const std::string instance = core::processInstance(name);
    const core::Endpoint endpoint = core::endpointIn(folder.value(), instance);
    auto sessions = std::make_unique<core::LocalSessions>(
        core::ServerInfo{"nodetool-" + name, QCoreApplication::applicationVersion().toStdString(),
                         "No timeline editor is open yet. Call ui_tree to see the window, then open or create a timeline with "
                         "ui_click. execute_code and the other tools come when the editor opens."},
        m_ui, [this](std::function<void()> task) { post(std::move(task)); });
    if (auto listened = sessions->listen(endpoint); !listened) {
        qWarning().noquote() << "MCP UI control: the endpoint does not listen:" << QString::fromStdString(listened.error().message);
        return;
    }
    m_sessions = std::move(sessions);
    m_presence = std::make_unique<core::AppPresence>(folder.value(), instance, endpoint);
    const Json info{{"project_id", ""}, {"project_name", ""}, {"timeline_ids", Json::array()}, {"focused", false}, {"focused_at_ms", 0}};
    if (auto written = m_presence->update(info); !written) {
        qWarning().noquote() << "MCP UI control: the app record was not written:" << QString::fromStdString(written.error().message);
    }
}

TimelineMcpUiServer::~TimelineMcpUiServer() = default;

void TimelineMcpUiServer::post(std::function<void()> task) {
    // Called from the endpoint's IO thread. Safe: invokeMethod only posts an
    // event, and m_sessions joins that thread in its destructor, which runs
    // before ~QObject. ~QObject then removes the events still queued.
    QMetaObject::invokeMethod(this, std::move(task), Qt::QueuedConnection);
}

}  // namespace nt::mcp
