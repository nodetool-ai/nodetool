#include "NodeCatalog.h"

#include "graph/CatalogCategories.h"
#include "graph/NodeDocumentation.h"
#include "graph/TypeStyle.h"
#include "interfaces/Assign.h"

namespace nodetool::node_editor {

namespace {

QVariantList inputEntries(const schema::List<schema::Property> &properties) {
    QVariantList items;
    items.reserve(properties.size());
    for (const auto &prop : properties) {
        const auto typeName = prop.has(schema::Property::Field::Type)
            ? prop.type.type
            : prop.extras.value(QLatin1String("type")).toString();
        items.append(QVariantMap{
            {"name", prop.name},
            {"type", typeName.isEmpty() ? QStringLiteral("any") : typeName},
            {"color", typeColor(typeName)},
            {"description", prop.descriptionOr()},
        });
    }
    return items;
}

QVariantList outputEntries(const schema::List<schema::OutputSlot> &outputs) {
    QVariantList items;
    items.reserve(outputs.size());
    for (const auto &slot : outputs) {
        const auto typeName = slot.has(schema::OutputSlot::Field::Type)
            ? slot.type.type
            : slot.extras.value(QLatin1String("type")).toString();
        items.append(QVariantMap{
            {"name", slot.name},
            {"type", typeName.isEmpty() ? QStringLiteral("any") : typeName},
            {"color", typeColor(typeName)},
        });
    }
    return items;
}

}  // namespace

NodeCatalog::NodeCatalog(QObject *parent) : QObject(parent) {}

NodeCatalog::~NodeCatalog() = default;

QVariantList NodeCatalog::entriesFromMetadata(const QList<schema::NodeMetadata> &metadata) {
    QVariantList entries;
    entries.reserve(metadata.size());
    for (const auto &m : metadata) {
        // Hidden nodes stay runnable but never appear in the web node library.
        if (m.hiddenOr(false)) {
            continue;
        }
        const auto type = m.node_typeOr(m.extras.value(QLatin1String("type")).toString());
        const auto ns = m.namespace_Or(type.section('.', 0, -2));
        QString outputType;
        if (m.outputs.has_value() && !m.outputs->empty()) {
            const auto &first = m.outputs->front();
            outputType = first.has(schema::OutputSlot::Field::Type)
                ? first.type.type
                : first.extras.value(QLatin1String("type")).toString();
        }
        const auto provider = catalogProviderId(ns);
        const auto rawDescription = m.descriptionOr();
        const auto doc = splitNodeDocumentation(rawDescription);
        entries.append(QVariantMap{
            {"type", type},
            {"label", m.titleOr(type)},
            {"namespace", ns},
            {"categories", catalogCategoryIds(m)},
            {"description", rawDescription},
            {"summary", doc.description},
            {"tags", doc.tags},
            {"useCases", doc.useCases},
            {"deprecated", m.deprecatedOr(false)},
            {"inputTypes", m.properties ? catalogTypeNames(*m.properties) : QStringList{}},
            {"outputTypes", m.outputs ? catalogTypeNames(*m.outputs) : QStringList{}},
            {"inputs", m.properties ? inputEntries(*m.properties) : QVariantList{}},
            {"outputs", m.outputs ? outputEntries(*m.outputs) : QVariantList{}},
            {"primaryOutputType", outputType},
            {"provider", provider},
            {"providerKind", provider == QLatin1String("local") ? QStringLiteral("local") : QStringLiteral("api")},
            {"providerName", catalogProviderName(provider)},
            {"keyGate", catalogKeyGate(ns)},
            {"icon", typeIcon(outputType)},
            {"color", typeColor(outputType)},
        });
    }
    return entries;
}

QVariantList NodeCatalog::entriesFromMetadata(const QJsonArray &metadata) { // json-boundary: decode wire catalog array
    QList<schema::NodeMetadata> decoded;
    decoded.reserve(metadata.size());
    for (const auto &value : metadata) {
        decoded.append(schema::NodeMetadata::fromJson(value.toObject()));
    }
    return entriesFromMetadata(decoded);
}

QVariantList NodeCatalog::categories() const {
    return nodetool::catalogCategories();
}

QVariantList NodeCatalog::quickActions() const {
    return nodetool::catalogQuickActionSections();
}

void NodeCatalog::setNodes(const QVariantList &nodes) {
    if (nodes_ == nodes) {
        return;
    }
    nodes_ = nodes;
    emit nodesChanged();
}

void NodeCatalog::setRecent(const QStringList &recent) {
    if (recent_ == recent) {
        return;
    }
    recent_ = recent;
    emit recentChanged();
}

void NodeCatalog::setFavorites(const QStringList &favorites) {
    if (favorites_ == favorites) {
        return;
    }
    favorites_ = favorites;
    emit favoritesChanged();
}

void NodeCatalog::setReadOnly(bool readOnly) {
    if (readOnly_ == readOnly) {
        return;
    }
    readOnly_ = readOnly;
    emit readOnlyChanged();
}

void NodeCatalog::setWindowHeight(int height) {
    if (assign(windowHeight_, height)) { emit windowHeightChanged(); }
}

QVariantList NodeCatalog::rank(const QVariantList &nodes, const QString &query) const {
    QList<CatalogSearchNode> searchNodes;
    searchNodes.reserve(nodes.size());
    for (const auto &value : nodes) {
        const auto node = value.toMap();
        searchNodes.append({node["type"].toString(), node["label"].toString(), node["namespace"].toString(),
                            node["description"].toString(), node["deprecated"].toBool()});
    }
    QVariantList order;
    for (const int index : ranker_.rank(searchNodes, query, recent_)) {
        order.append(index);
    }
    return order;
}

}  // namespace nodetool::node_editor
