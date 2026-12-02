#pragma once
#include "model/generated/NodeEditorSchema.h"
#include <QDateTime>
#include <QHash>
#include <QJsonObject> // json-boundary: legacy JSON overloads and credits HTTP response
#include <QList>
#include <QString>
#include <optional>

namespace nodetool::node_editor {

struct KieUnitPricing {
    QString modelId;
    double unitPrice = 0;
    QString billingUnit;
    QString source;
    QString checkedAt;
    std::optional<double> usdPrice;
    double tierCount = 1;
    QString pricingUrl;
    bool valid = false;

    static KieUnitPricing fromJson(const QJsonObject &obj); // json-boundary: bundled KIE pricing JSON
};

// The price chip a selected FAL or KIE node shows under its card, as
// FalPricingFooter.tsx and KieCreditsFooter.tsx build it, and the formatting
// of its popover. FAL nodes show it only with a list price. Every KIE node
// shows it, labeled "KIE credits" when no list price is bundled.
struct PriceLink {
    QString label;
    QString url;
};
struct PriceChipContent {
    QString provider; // "fal" or "kie"
    QString label;
    // success, warning (pricing varies) or info (a KIE node without a price).
    QString tone;
    bool live = false;
    QString heading;
    // The pricing lines, or the KIE note when no list price is bundled.
    QString details;
    bool detailsArePricing = true;
    // The FAL endpoint whose per-run estimate the popover loads, or empty.
    QString estimateEndpoint;
    QString keysUrl;
    QString keysLabel;
    QList<PriceLink> links;
};

// The bundled list prices by node type (packages/fal-nodes and kie-nodes
// generated/*-node-type-pricing.json, as attachBundle*UnitPricing.ts merges
// them into metadata). The files load on the first lookup.
// UI thread only. Its window owns it.
class PricingBundle {
public:
    std::optional<schema::FalUnitPricing> falPricing(const QString &nodeType, const schema::NodeMetadata &metadata);
    std::optional<KieUnitPricing> kiePricing(const QString &nodeType, const schema::NodeMetadata &metadata);
    // The metadata's own price when it has one, else the bundled price with
    // source "bundle" and the bundle's writtenAt as checked_at.
    QJsonObject pricing(const QString &provider, const QString &nodeType, const QJsonObject &metadata); // json-boundary: legacy JSON overload

private:
    void load();
    bool loaded_ = false;
    QHash<QString, schema::FalUnitPricing> fal_;
    QHash<QString, KieUnitPricing> kie_;
    QHash<QString, QJsonObject> falRaw_, kieRaw_; // json-boundary: legacy JSON pricing() bridge
    QString falWrittenAt_, kieWrittenAt_;
};

namespace provider_pricing {
bool isKieNodeTyped(const QString &nodeType, const schema::NodeMetadata &metadata);
bool isKieNode(const QString &nodeType, const QJsonObject &metadata); // json-boundary: legacy JSON overload
std::optional<PriceChipContent> chipTyped(const QString &nodeType, const schema::NodeMetadata &metadata, PricingBundle &bundle,
                                          const QDateTime &now = QDateTime::currentDateTimeUtc());
std::optional<PriceChipContent> chip(const QString &nodeType, const QJsonObject &metadata, PricingBundle &bundle, // json-boundary: legacy JSON overload
                                     const QDateTime &now = QDateTime::currentDateTimeUtc());
// formatMoney in formatFalUnitPricing.ts: two decimals, four below one cent.
QString money(double amount, const QString &currency);
QString falShortTyped(const schema::FalUnitPricing &pricing);
QString falDetailsTyped(const schema::FalUnitPricing &pricing, const QDateTime &now);
QString kieShortTyped(const KieUnitPricing &pricing);
QString kieDetailsTyped(const KieUnitPricing &pricing, const QDateTime &now);
QString falShort(const QJsonObject &pricing); // json-boundary: legacy JSON overload
QString falDetails(const QJsonObject &pricing, const QDateTime &now); // json-boundary: legacy JSON overload
QString kieShort(const QJsonObject &pricing); // json-boundary: legacy JSON overload
QString kieDetails(const QJsonObject &pricing, const QDateTime &now); // json-boundary: legacy JSON overload
// formatFalPerRunEstimate.
QString falEstimate(double totalCost, const QString &currency);
// formatCredits and formatKieCredits: the account balance from /api/<provider>/credits.
QString credits(const QString &provider, const QJsonObject &response); // json-boundary: HTTP credits response payload
// fal/kieCreditsDetailSuggestsKeysLink: an error that is not about the network.
bool detailSuggestsKeys(const QString &provider, const QString &detail);
} // namespace provider_pricing
} // namespace nodetool::node_editor
