#include "ProviderPricing.h"
#include "server/WorkflowVersions.h"
#include <QFile>
#include <QJsonDocument> // json-boundary: bundled pricing JSON resource
#include <QLocale>
#include <QRegularExpression>
#include <QStringList>
#include <cmath>

namespace nodetool::node_editor {
namespace {
QJsonObject readBundle(const QString &path, QString &writtenAt) { // json-boundary: bundled pricing JSON resource
    QFile file(path);
    if (!file.open(QIODevice::ReadOnly)) { return {}; }
    const auto root = QJsonDocument::fromJson(file.readAll()).object(); // json-boundary: bundled pricing JSON resource
    writtenAt = root.value("writtenAt").toString();
    return root.value("byNodeType").toObject();
}

bool isValidFalPricing(const schema::FalUnitPricing &p) {
    return p.has(schema::FalUnitPricing::Field::EndpointId) && p.has(schema::FalUnitPricing::Field::UnitPrice)
        && p.has(schema::FalUnitPricing::Field::BillingUnit) && p.has(schema::FalUnitPricing::Field::Currency);
}

// Intl.NumberFormat with a fraction range: the fixed digits, trimmed down to the minimum.
QString decimal(double amount, int minimumDigits, int maximumDigits) {
    auto text = QLocale(QLocale::English, QLocale::UnitedStates).toString(amount, 'f', maximumDigits);
    const auto point = text.indexOf('.');
    if (point < 0) { return text; }
    auto end = text.size();
    while (end > point + 1 + minimumDigits && text[end - 1] == '0') { --end; }
    if (end == point + 1) { --end; }
    return text.left(end);
}

// currencyDisplay: "narrowSymbol" for the currencies the providers bill in.
QString withCurrency(const QString &amount, const QString &currency) {
    const auto code = currency.toUpper();
    if (code == "USD") { return "$" + amount; }
    if (code == "EUR") { return QStringLiteral("€") + amount; }
    if (code == "GBP") { return QStringLiteral("£") + amount; }
    return code + QStringLiteral(" ") + amount;
}

QString ageLine(const QString &checkedRaw, const QDateTime &now) {
    const auto checked = checkedRaw.trimmed();
    const auto at = QDateTime::fromString(checked, Qt::ISODateWithMs);
    if (checked.isEmpty() || !at.isValid()) { return QStringLiteral("Price · date unknown"); }
    return "Price from " + WorkflowVersions::relativeTime(at, now);
}

bool falVague(const schema::FalUnitPricing &p) {
    static const QRegularExpression vague(QStringLiteral("\\bunits?\\b|\\bcredits?\\b"), QRegularExpression::CaseInsensitiveOption);
    return vague.match(p.billing_unit.trimmed()).hasMatch();
}

bool kieVague(const KieUnitPricing &p) {
    if (p.tierCount > 1) { return true; }
    static const QRegularExpression varies(QStringLiteral("\\bvaries\\b"), QRegularExpression::CaseInsensitiveOption);
    return varies.match(p.billingUnit.trimmed()).hasMatch();
}

// falUnitSuffix: "seconds" -> "s", "megapixels" -> "MP", "images" -> "image",
// "1000 characters" -> "1K chars". Empty for a blank unit or a bare count.
QString falUnitSuffix(const QString &billingUnit) {
    auto words = billingUnit.trimmed().toLower().split(QRegularExpression("\\s+"), Qt::SkipEmptyParts);
    static const QRegularExpression digits(QStringLiteral("^\\d+$"));
    if (words.isEmpty() || (words.size() == 1 && digits.match(words[0]).hasMatch())) { return {}; }
    const bool counted = words[0].front().isDigit();
    if (counted) {
        if (words[0] == "1000") { words[0] = "1K"; }
        if (words[0] == "1m") { words[0] = "1M"; }
    }
    static const QHash<QString, QString> units{{"second", "s"},      {"seconds", "s"},  {"megapixel", "MP"}, {"megapixels", "MP"},
                                               {"minute", "min"},    {"minutes", "min"}, {"characters", "chars"}};
    auto &last = words.last();
    if (const auto it = units.constFind(last); it != units.cend()) {
        last = *it;
    } else if (!counted && last.size() > 1 && last.endsWith('s') && !last.endsWith("ss")) {
        last.chop(1);
    }
    return words.join(' ');
}

QString creditAmount(double amount) {
    const bool whole = std::floor(amount) == amount;
    return decimal(amount, 0, whole ? 0 : 1) + " credits";
}

QString kieUnitSuffix(const KieUnitPricing &p) {
    const auto unit = p.billingUnit.trimmed();
    return unit.isEmpty() || unit == "run" || unit == "varies" ? QString() : unit;
}
} // namespace

KieUnitPricing KieUnitPricing::fromJson(const QJsonObject &obj) { // json-boundary: bundled KIE pricing JSON
    KieUnitPricing out;
    out.valid = obj.value("model_id").isString() && obj.value("unit_price").isDouble() && obj.value("billing_unit").isString();
    out.modelId = obj.value("model_id").toString();
    out.unitPrice = obj.value("unit_price").toDouble();
    out.billingUnit = obj.value("billing_unit").toString();
    out.source = obj.value("source").toString();
    out.checkedAt = obj.value("checked_at").toString();
    if (const auto usd = obj.value("usd_price"); usd.isDouble() && std::isfinite(usd.toDouble())) {
        out.usdPrice = usd.toDouble();
    }
    out.tierCount = obj.value("tier_count").toDouble(1);
    out.pricingUrl = obj.value("pricing_url").toString();
    return out;
}

void PricingBundle::load() {
    loaded_ = true;
    const auto falRoot = readBundle(QStringLiteral(":/editor/pricing/fal-nodes/src/generated/fal-node-type-pricing.json"), falWrittenAt_);
    for (auto it = falRoot.constBegin(); it != falRoot.constEnd(); ++it) {
        auto obj = it.value().toObject();
        obj.insert(QStringLiteral("source"), QStringLiteral("bundle"));
        if (!falWrittenAt_.isEmpty()) { obj.insert(QStringLiteral("checked_at"), falWrittenAt_); }
        falRaw_.insert(it.key(), obj);
        fal_.insert(it.key(), schema::FalUnitPricing::fromJson(obj));
    }
    const auto kieRoot = readBundle(QStringLiteral(":/editor/pricing/kie-nodes/src/generated/kie-node-type-pricing.json"), kieWrittenAt_);
    for (auto it = kieRoot.constBegin(); it != kieRoot.constEnd(); ++it) {
        auto obj = it.value().toObject();
        obj.insert(QStringLiteral("source"), QStringLiteral("bundle"));
        if (!kieWrittenAt_.isEmpty()) { obj.insert(QStringLiteral("checked_at"), kieWrittenAt_); }
        kieRaw_.insert(it.key(), obj);
        kie_.insert(it.key(), KieUnitPricing::fromJson(obj));
    }
}

std::optional<schema::FalUnitPricing> PricingBundle::falPricing(const QString &nodeType, const schema::NodeMetadata &metadata) {
    if (metadata.fal_unit_pricing.has_value() && metadata.fal_unit_pricing->value.has_value()) {
        return metadata.fal_unit_pricing->value->get();
    }
    if (!loaded_) { load(); }
    const auto found = fal_.constFind(nodeType);
    if (found != fal_.cend()) { return *found; }
    return std::nullopt;
}

std::optional<KieUnitPricing> PricingBundle::kiePricing(const QString &nodeType, const schema::NodeMetadata &metadata) {
    if (const auto own = metadata.extras.value(QLatin1String("kie_unit_pricing")).toObject(); !own.isEmpty()) {
        return KieUnitPricing::fromJson(own);
    }
    if (!loaded_) { load(); }
    const auto found = kie_.constFind(nodeType);
    if (found != kie_.cend()) { return *found; }
    return std::nullopt;
}

QJsonObject PricingBundle::pricing(const QString &provider, const QString &nodeType, const QJsonObject &metadata) { // json-boundary: legacy JSON overload
    const auto own = metadata.value(provider == "fal" ? "fal_unit_pricing" : "kie_unit_pricing").toObject();
    if (!own.isEmpty()) { return own; }
    if (!loaded_) { load(); }
    return (provider == "fal" ? falRaw_ : kieRaw_).value(nodeType);
}

namespace provider_pricing {
QString money(double amount, const QString &currency) {
    const int digits = amount > 0 && amount < 0.01 ? 4 : 2;
    return withCurrency(decimal(amount, digits, 4), currency);
}

QString falShortTyped(const schema::FalUnitPricing &p) {
    if (falVague(p)) { return QStringLiteral("pricing varies"); }
    const auto amount = money(p.unit_price, p.currency);
    const auto unit = falUnitSuffix(p.billing_unit);
    return unit.isEmpty() ? amount : amount + " / " + unit;
}

QString falDetailsTyped(const schema::FalUnitPricing &p, const QDateTime &now) {
    const bool vague = falVague(p);
    const auto line = money(p.unit_price, p.currency) + " per " + p.billing_unit;
    QStringList lines{vague ? line + " (SEE DETAILS)" : line};
    if (vague) { lines.append(QStringLiteral("\nVaries by resolution and quality.\nView on fal.ai to see detailed pricing.\n")); }
    lines.append(ageLine(p.extras.value(QLatin1String("checked_at")).toString(), now));
    lines.append("Endpoint: " + p.endpoint_id);
    return lines.join('\n');
}

QString kieShortTyped(const KieUnitPricing &p) {
    const auto base = creditAmount(p.unitPrice);
    const auto unit = kieUnitSuffix(p);
    if (kieVague(p)) { return unit.isEmpty() ? "from " + base : "from " + base + " / " + unit; }
    return unit.isEmpty() ? base : base + " / " + unit;
}

QString kieDetailsTyped(const KieUnitPricing &p, const QDateTime &now) {
    const bool vague = kieVague(p);
    const auto amount = creditAmount(p.unitPrice);
    const auto unit = kieUnitSuffix(p);
    auto perUnit = unit.isEmpty() ? amount : amount + " per " + unit;
    if (vague) { perUnit = "From " + perUnit; }
    QStringList lines{vague ? perUnit + QStringLiteral(" (lowest tier — see kie.ai for full pricing)") : perUnit};
    if (vague) { lines.append(QStringLiteral("Varies by resolution, duration, and quality.")); }
    if (p.usdPrice.has_value()) {
        lines.append(QStringLiteral("\n≈ $") + QString::number(*p.usdPrice, 'f', 4) + " USD");
    }
    lines.append(ageLine(p.checkedAt, now));
    lines.append("Model: " + p.modelId);
    return lines.join('\n');
}

QString falShort(const QJsonObject &p) { return falShortTyped(schema::FalUnitPricing::fromJson(p)); } // json-boundary: legacy JSON overload
QString falDetails(const QJsonObject &p, const QDateTime &now) { return falDetailsTyped(schema::FalUnitPricing::fromJson(p), now); } // json-boundary: legacy JSON overload
QString kieShort(const QJsonObject &p) { return kieShortTyped(KieUnitPricing::fromJson(p)); } // json-boundary: legacy JSON overload
QString kieDetails(const QJsonObject &p, const QDateTime &now) { return kieDetailsTyped(KieUnitPricing::fromJson(p), now); } // json-boundary: legacy JSON overload

QString falEstimate(double totalCost, const QString &currency) {
    return "~" + money(totalCost, currency) + " per run (historical avg)";
}

QString credits(const QString &provider, const QJsonObject &response) { // json-boundary: HTTP credits response payload
    const auto balance = response.value("credit_balance");
    if (provider == "kie") {
        const auto amount = balance.isDouble() ? balance.toDouble() : balance.toObject().value("amount").toDouble(NAN);
        return std::isfinite(amount) ? decimal(std::round(amount), 0, 0) + " credits" : QStringLiteral("N/A");
    }
    if (balance.isDouble()) { return "$" + QString::number(balance.toDouble(), 'f', 2); }
    const auto object = balance.toObject();
    if (!object.value("amount").isDouble()) { return QStringLiteral("N/A"); }
    return withCurrency(decimal(object.value("amount").toDouble(), 2, 4), object.value("currency").toString("USD"));
}

bool detailSuggestsKeys(const QString &provider, const QString &detail) {
    const auto text = detail.trimmed().toLower();
    if (text.isEmpty()) { return false; }
    return !text.contains("reach " + provider) && !text.contains("try again later");
}

bool isKieNodeTyped(const QString &nodeType, const schema::NodeMetadata &metadata) {
    const auto &ns = metadata.namespace_;
    return ns == "kie" || ns.startsWith("kie.") || nodeType.startsWith("kie.");
}

bool isKieNode(const QString &nodeType, const QJsonObject &metadata) { // json-boundary: legacy JSON overload
    return isKieNodeTyped(nodeType, schema::NodeMetadata::fromJson(metadata));
}

std::optional<PriceChipContent> chipTyped(const QString &nodeType, const schema::NodeMetadata &metadata, PricingBundle &bundle,
                                          const QDateTime &now) {
    if (const auto fal = bundle.falPricing(nodeType, metadata); fal.has_value() && isValidFalPricing(*fal)) {
        PriceChipContent content;
        content.provider = "fal";
        content.label = falShortTyped(*fal);
        content.tone = falVague(*fal) ? "warning" : "success";
        content.live = fal->extras.value(QLatin1String("source")).toString() == QLatin1String("live");
        content.heading = "FAL pricing";
        content.details = falDetailsTyped(*fal, now);
        content.estimateEndpoint = fal->endpoint_id;
        content.keysUrl = "https://fal.ai/dashboard/keys";
        content.keysLabel = "fal.ai API keys";
        content.links = {{"View on fal.ai", "https://fal.ai/models/" + content.estimateEndpoint}};
        return content;
    }
    if (!isKieNodeTyped(nodeType, metadata)) { return std::nullopt; }
    const auto kie = bundle.kiePricing(nodeType, metadata);
    const bool priced = kie.has_value() && kie->valid;
    PriceChipContent content;
    content.provider = "kie";
    content.label = priced ? kieShortTyped(*kie) : QStringLiteral("KIE credits");
    content.tone = !priced ? "info" : kieVague(*kie) ? "warning" : "success";
    content.live = priced && kie->source == "live";
    content.heading = "KIE pricing";
    content.detailsArePricing = priced;
    content.details = priced ? kieDetailsTyped(*kie, now)
                             : QStringLiteral("No bundled list price for this node. Check kie.ai pricing or run with your "
                                              "API key to see account credits.");
    content.keysUrl = "https://kie.ai/api-key";
    content.keysLabel = "kie.ai API keys";
    const auto pricingUrl = priced ? kie->pricingUrl.trimmed() : QString();
    content.links = {{"View pricing on kie.ai", pricingUrl.isEmpty() ? QStringLiteral("https://kie.ai/pricing") : pricingUrl},
                     {"Top up credits", "https://kie.ai/billing"}};
    return content;
}

std::optional<PriceChipContent> chip(const QString &nodeType, const QJsonObject &metadata, PricingBundle &bundle, // json-boundary: legacy JSON overload
                                     const QDateTime &now) {
    return chipTyped(nodeType, schema::NodeMetadata::fromJson(metadata), bundle, now);
}
} // namespace provider_pricing
} // namespace nodetool::node_editor
