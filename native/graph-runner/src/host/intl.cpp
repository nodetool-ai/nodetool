#include "host/intl.h"
#include "kernel/json.h"
#include <unicode/brkiter.h>
#include <unicode/bytestream.h>
#include <unicode/coll.h>
#include <unicode/currunit.h>
#include <unicode/formattedvalue.h>
#include <unicode/locid.h>
#include <unicode/measunit.h>
#include <unicode/numberformatter.h>
#include <unicode/plurrule.h>
#include <unicode/strenum.h>
#include <unicode/ubrk.h>
#include <unicode/ucurr.h>
#include <unicode/udat.h>
#include <unicode/udatpg.h>
#include <unicode/ulistformatter.h>
#include <unicode/uloc.h>
#include <unicode/unistr.h>
#include <unicode/unum.h>
#include <unicode/ureldatefmt.h>
#include <unicode/ustring.h>
#include <unicode/uvernum.h>
#include <algorithm>
#include <array>
#include <cctype>
#include <cmath>
#include <cstdint>
#include <limits>
#include <map>
#include <memory>
#include <set>
#include <stdexcept>
#include <string>
#include <string_view>
#include <unordered_set>
#include <vector>

namespace gr::host {
namespace {
void status(UErrorCode error) {
  if (U_FAILURE(error)) throw std::runtime_error(std::string("Intl: ") + u_errorName(error));
}

bool isValidBcp47Tag(std::string_view tag) {
  if (tag.empty() || tag.size() > 128) return false;
  // Reject non-ASCII, underscores, leading/trailing/empty subtags.
  for (size_t i = 0; i < tag.size();) {
    size_t j = tag.find('-', i);
    if (j == std::string_view::npos) j = tag.size();
    const size_t len = j - i;
    if (len == 0 || len > 8) return false;
    for (size_t k = i; k < j; ++k) {
      const unsigned char c = static_cast<unsigned char>(tag[k]);
      if (!std::isalnum(c)) return false;
    }
    if (i == 0) {
      // Primary language subtag: 2-3 or 5-8 ASCII letters.
      if (len < 2 || len == 4) return false;
      for (size_t k = 0; k < len; ++k) {
        if (!std::isalpha(static_cast<unsigned char>(tag[k]))) return false;
      }
    }
    if (j == tag.size()) break;
    i = j + 1;
    if (i == tag.size()) return false;
  }
  return true;
}

std::string canonicalizeLocaleTag(const std::string& tag) {
  if (!isValidBcp47Tag(tag)) throw std::runtime_error("Intl: invalid locale " + tag);
  UErrorCode error = U_ZERO_ERROR;
  int32_t parsed = 0;
  char locBuf[192] = {};
  uloc_forLanguageTag(tag.c_str(), locBuf, static_cast<int32_t>(sizeof(locBuf)), &parsed, &error);
  if (error == U_BUFFER_OVERFLOW_ERROR || U_FAILURE(error) || parsed != static_cast<int32_t>(tag.size())) {
    throw std::runtime_error("Intl: invalid locale " + tag);
  }
  // Canonicalize via ICU and round-trip back to BCP 47.
  char canonLoc[192] = {};
  uloc_canonicalize(locBuf, canonLoc, static_cast<int32_t>(sizeof(canonLoc)), &error);
  status(error);
  char bcp47[192] = {};
  const int32_t len =
      uloc_toLanguageTag(canonLoc, bcp47, static_cast<int32_t>(sizeof(bcp47)), /*strict=*/1, &error);
  if (error == U_BUFFER_OVERFLOW_ERROR || U_FAILURE(error) || len <= 0) {
    throw std::runtime_error("Intl: invalid locale " + tag);
  }
  return std::string(bcp47, static_cast<size_t>(len));
}

bool isSupportedIcuLocale(const std::string& canonicalTag) {
  // Check whether ICU has locale data for this language (matching the base
  // language subtag against ICU's available locales rather than accepting any
  // syntactically valid tag via silent root/default fallback).
  const size_t dash = canonicalTag.find('-');
  const std::string lang = dash == std::string::npos ? canonicalTag : canonicalTag.substr(0, dash);
  const int32_t count = uloc_countAvailable();
  for (int32_t i = 0; i < count; ++i) {
    const char* avail = uloc_getAvailable(i);
    if (avail == nullptr) continue;
    const std::string_view sv(avail);
    if (sv == lang || (sv.size() > lang.size() && sv.starts_with(lang) && sv[lang.size()] == '_')) {
      return true;
    }
  }
  return false;
}

icu::Locale locale(const std::string& tag) {
  const std::string canonical = canonicalizeLocaleTag(tag);
  UErrorCode error = U_ZERO_ERROR;
  auto result = icu::Locale::forLanguageTag(canonical, error);
  status(error);
  if (result.isBogus()) throw std::runtime_error("Intl: invalid locale " + tag);
  return result;
}

// Decodes QuickJS WTF-8 / CESU-8 bytes into exact UTF-16 code units so lone
// surrogates (\uD800..\uDFFF) occupy exactly one UTF-16 code unit, preserving
// 1:1 index alignment with JavaScript strings (ASTRA-F-CPP-13).
icu::UnicodeString wtf8ToUnicodeString(std::string_view bytes) {
  std::u16string out;
  out.reserve(bytes.size());
  const size_t n = bytes.size();
  size_t i = 0;
  while (i < n) {
    const uint8_t b0 = static_cast<uint8_t>(bytes[i]);
    if (b0 < 0x80u) {
      out.push_back(static_cast<char16_t>(b0));
      ++i;
    } else if ((b0 & 0xE0u) == 0xC0u && i + 1 < n) {
      const uint8_t b1 = static_cast<uint8_t>(bytes[i + 1]);
      if ((b1 & 0xC0u) == 0x80u) {
        const uint32_t cp = ((uint32_t{b0} & 0x1Fu) << 6u) | (uint32_t{b1} & 0x3Fu);
        if (cp >= 0x80u) {
          out.push_back(static_cast<char16_t>(cp));
          i += 2;
          continue;
        }
      }
      out.push_back(u'\uFFFD');
      ++i;
    } else if ((b0 & 0xF0u) == 0xE0u && i + 2 < n) {
      const uint8_t b1 = static_cast<uint8_t>(bytes[i + 1]);
      const uint8_t b2 = static_cast<uint8_t>(bytes[i + 2]);
      if ((b1 & 0xC0u) == 0x80u && (b2 & 0xC0u) == 0x80u) {
        const uint32_t cp =
            ((uint32_t{b0} & 0x0Fu) << 12u) | ((uint32_t{b1} & 0x3Fu) << 6u) | (uint32_t{b2} & 0x3Fu);
        // Intentionally preserve lone surrogates (0xD800..0xDFFF) as single UTF-16 code units.
        if (cp >= 0x800u) {
          out.push_back(static_cast<char16_t>(cp));
          i += 3;
          continue;
        }
      }
      out.push_back(u'\uFFFD');
      ++i;
    } else if ((b0 & 0xF8u) == 0xF0u && i + 3 < n) {
      const uint8_t b1 = static_cast<uint8_t>(bytes[i + 1]);
      const uint8_t b2 = static_cast<uint8_t>(bytes[i + 2]);
      const uint8_t b3 = static_cast<uint8_t>(bytes[i + 3]);
      if ((b1 & 0xC0u) == 0x80u && (b2 & 0xC0u) == 0x80u && (b3 & 0xC0u) == 0x80u) {
        const uint32_t cp = ((uint32_t{b0} & 0x07u) << 18u) | ((uint32_t{b1} & 0x3Fu) << 12u) |
                            ((uint32_t{b2} & 0x3Fu) << 6u) | (uint32_t{b3} & 0x3Fu);
        if (cp >= 0x10000u && cp <= 0x10FFFFu) {
          const uint32_t adj = cp - 0x10000u;
          out.push_back(static_cast<char16_t>(0xD800u + (adj >> 10u)));
          out.push_back(static_cast<char16_t>(0xDC00u + (adj & 0x3FFu)));
          i += 4;
          continue;
        }
      }
      out.push_back(u'\uFFFD');
      ++i;
    } else {
      out.push_back(u'\uFFFD');
      ++i;
    }
  }
  return icu::UnicodeString(out.data(), static_cast<int32_t>(out.size()));
}

bool isSanctionedSimpleUnit(std::string_view unit) {
  static const std::unordered_set<std::string_view> kSanctioned = {
      "acre",       "bit",          "byte",       "celsius",           "centimeter",
      "day",        "degree",       "fahrenheit", "fluid-ounce",       "foot",
      "gallon",     "gigabit",      "gigabyte",   "gram",              "hectare",
      "hour",       "inch",         "kilobit",    "kilobyte",          "kilogram",
      "kilometer",  "liter",        "megabit",    "megabyte",          "meter",
      "microsecond","mile",         "mile-scandinavian", "milliliter", "millimeter",
      "millisecond","minute",       "month",      "nanosecond",        "ounce",
      "percent",    "petabyte",     "pound",      "second",            "stone",
      "terabit",    "terabyte",     "week",       "yard",              "year",
  };
  return kSanctioned.contains(unit);
}

bool isValidEcma402Unit(std::string_view unitId) {
  if (isSanctionedSimpleUnit(unitId)) return true;
  constexpr std::string_view kPer = "-per-";
  const size_t pos = unitId.find(kPer);
  if (pos == std::string_view::npos) return false;
  // Must have exactly one "-per-" separating two sanctioned simple units.
  if (unitId.find(kPer, pos + kPer.size()) != std::string_view::npos) return false;
  return isSanctionedSimpleUnit(unitId.substr(0, pos)) &&
         isSanctionedSimpleUnit(unitId.substr(pos + kPer.size()));
}

struct Collation {
  std::unique_ptr<icu::Collator> value;
};

// Validates finiteness, integrality, and [lo, hi] range before narrowing to int
// (ASTRA-F-CPP-14).
int intOption(const Json& options, const char* key, int lo, int hi) {
  const auto& v = options.at(key);
  if (!v.is_number()) throw std::runtime_error(std::string("Intl: invalid ") + key);
  if (v.is_number_unsigned()) {
    const uint64_t u = v.get<uint64_t>();
    if ((lo > 0 && u < static_cast<uint64_t>(lo)) || hi < 0 || u > static_cast<uint64_t>(hi)) {
      throw std::runtime_error(std::string("Intl: invalid ") + key);
    }
    return static_cast<int>(u);
  }
  if (v.is_number_integer()) {
    const int64_t s = v.get<int64_t>();
    if (s < static_cast<int64_t>(lo) || s > static_cast<int64_t>(hi)) {
      throw std::runtime_error(std::string("Intl: invalid ") + key);
    }
    return static_cast<int>(s);
  }
  const double d = v.get<double>();
  if (!std::isfinite(d) || std::floor(d) != d || d < static_cast<double>(lo) || d > static_cast<double>(hi)) {
    throw std::runtime_error(std::string("Intl: invalid ") + key);
  }
  return static_cast<int>(d);
}

bool isNegativeNumberInput(std::string_view input) {
  return !input.empty() && input.front() == '-';
}

UNumberFormatRoundingMode parseRoundingMode(const Json& options, bool isNegative = false) {
  (void)isNegative;
  const auto mode = options.value("roundingMode", std::string("halfExpand"));
  if (mode == "halfExpand") return UNUM_ROUND_HALFUP;
  if (mode == "ceil") return UNUM_ROUND_CEILING;
  if (mode == "floor") return UNUM_ROUND_FLOOR;
  if (mode == "expand") return UNUM_ROUND_UP;
  if (mode == "trunc") return UNUM_ROUND_DOWN;
#if U_ICU_VERSION_MAJOR_NUM >= 69
  if (mode == "halfCeil") return UNUM_ROUND_HALF_CEILING;
  if (mode == "halfFloor") return UNUM_ROUND_HALF_FLOOR;
#else
  // ICU < 69 lacks UNUM_ROUND_HALF_CEILING / UNUM_ROUND_HALF_FLOOR.
  // Ties toward +inf equal HALFUP for non-negative values and HALFDOWN for
  // negative values; ties toward -inf are the mirror image.
  if (mode == "halfCeil") return isNegative ? UNUM_ROUND_HALFDOWN : UNUM_ROUND_HALFUP;
  if (mode == "halfFloor") return isNegative ? UNUM_ROUND_HALFUP : UNUM_ROUND_HALFDOWN;
#endif
  if (mode == "halfTrunc") return UNUM_ROUND_HALFDOWN;
  if (mode == "halfEven") return UNUM_ROUND_HALFEVEN;
  throw std::runtime_error("Intl: invalid roundingMode " + mode);
}

struct ResolvedNumberConfig {
  int minimumIntegerDigits = 1;
  bool hasFractionDigits = false;
  int minimumFractionDigits = 0;
  int maximumFractionDigits = 3;
  bool hasSignificantDigits = false;
  int minimumSignificantDigits = 1;
  int maximumSignificantDigits = 21;
  std::string roundingPriority = "auto";
  std::string currency;
  std::string useGrouping = "auto";
  std::string notation = "standard";
  std::string compactDisplay;
  std::string signDisplay = "auto";
  std::string roundingMode = "halfExpand";
  std::string style = "decimal";
  std::string currencyDisplay = "symbol";
  std::string currencySign = "standard";
  std::string unit;
  std::string unitDisplay = "short";
};

icu::number::UnlocalizedNumberFormatter applyPrecisionAndIntegerWidth(
    icu::number::UnlocalizedNumberFormatter nf,
    const Json& options,
    int defaultMinFrac,
    int defaultMaxFrac,
    bool allowImplicitDefaultPrecision,
    bool isCompact = false,
    ResolvedNumberConfig* resolvedOut = nullptr) {
  int minInt = 1;
  if (options.contains("minimumIntegerDigits")) {
    minInt = intOption(options, "minimumIntegerDigits", 1, 21);
    nf = std::move(nf).integerWidth(icu::number::IntegerWidth::zeroFillTo(minInt));
  }
  if (resolvedOut) resolvedOut->minimumIntegerDigits = minInt;

  const bool hasMinSig = options.contains("minimumSignificantDigits");
  const bool hasMaxSig = options.contains("maximumSignificantDigits");
  const bool hasMinFrac = options.contains("minimumFractionDigits");
  const bool hasMaxFrac = options.contains("maximumFractionDigits");
  if (hasMinSig || hasMaxSig) {
    const int minSig = hasMinSig ? intOption(options, "minimumSignificantDigits", 1, 21) : 1;
    const int maxSig = hasMaxSig ? intOption(options, "maximumSignificantDigits", 1, 21) : 21;
    if (minSig > maxSig) {
      throw std::runtime_error("Intl: maximumSignificantDigits is below minimumSignificantDigits");
    }
    nf = std::move(nf).precision(icu::number::Precision::minMaxSignificantDigits(minSig, maxSig));
    if (resolvedOut) {
      resolvedOut->hasSignificantDigits = true;
      resolvedOut->minimumSignificantDigits = minSig;
      resolvedOut->maximumSignificantDigits = maxSig;
    }
  } else if (hasMinFrac || hasMaxFrac) {
    // ASTRA-F-CPP-15: when explicit fraction digits are supplied (even under
    // compact notation), use the style's standard fraction defaults rather than
    // compact notation's 0-fraction implicit default.
    const int minFrac = hasMinFrac ? intOption(options, "minimumFractionDigits", 0, 100)
                                   : std::min(defaultMinFrac, intOption(options, "maximumFractionDigits", 0, 100));
    const int maxFrac = hasMaxFrac ? intOption(options, "maximumFractionDigits", 0, 100)
                                   : std::max(defaultMaxFrac, minFrac);
    if (minFrac > maxFrac) {
      throw std::runtime_error("Intl: maximumFractionDigits is below minimumFractionDigits");
    }
    nf = std::move(nf).precision(icu::number::Precision::minMaxFraction(minFrac, maxFrac));
    if (resolvedOut) {
      resolvedOut->hasFractionDigits = true;
      resolvedOut->minimumFractionDigits = minFrac;
      resolvedOut->maximumFractionDigits = maxFrac;
    }
  } else if (isCompact) {
    // ECMA-402 compact default precision: min/max frac 0..0 combined with
    // min/max sig 1..2 (morePrecision), matching ICU's default compact behavior.
    if (resolvedOut) {
      resolvedOut->hasFractionDigits = true;
      resolvedOut->minimumFractionDigits = 0;
      resolvedOut->maximumFractionDigits = 0;
      resolvedOut->hasSignificantDigits = true;
      resolvedOut->minimumSignificantDigits = 1;
      resolvedOut->maximumSignificantDigits = 2;
      resolvedOut->roundingPriority = "morePrecision";
    }
  } else {
    if (allowImplicitDefaultPrecision) {
      nf = std::move(nf).precision(icu::number::Precision::minMaxFraction(defaultMinFrac, defaultMaxFrac));
    }
    if (resolvedOut) {
      resolvedOut->hasFractionDigits = true;
      resolvedOut->minimumFractionDigits = defaultMinFrac;
      resolvedOut->maximumFractionDigits = defaultMaxFrac;
    }
  }
  return nf;
}

icu::number::LocalizedNumberFormatter buildNumberFormatter(const icu::Locale& loc, const Json& options,
                                                           ResolvedNumberConfig* resolvedOut = nullptr,
                                                           bool isNegative = false) {
  UErrorCode error = U_ZERO_ERROR;
  auto nf = icu::number::NumberFormatter::with();

  const auto style = options.value("style", std::string("decimal"));
  const auto notation = options.value("notation", std::string("standard"));
  const bool isCompact = (notation == "compact");

  // Standard ECMA-402 SetNumberFormatDigitOptions defaults for explicit fraction options:
  // currency+standard uses currency digits; percent uses 0..0; all others use 0..3.
  int defaultMinFrac = 0;
  int defaultMaxFrac = 3;
  bool allowImplicitDefaultPrecision = !isCompact;

  if (resolvedOut) {
    resolvedOut->style = style;
    resolvedOut->notation = notation;
  }

  if (style == "decimal") {
    // defaults apply
  } else if (style == "percent") {
    nf = std::move(nf).unit(icu::MeasureUnit::getPercent()).scale(icu::number::Scale::powerOfTen(2));
    defaultMaxFrac = 0;
  } else if (style == "currency") {
    if (!options.contains("currency") || !options.at("currency").is_string()) {
      throw std::runtime_error("Intl: currency is required");
    }
    std::string currencyStr = options.at("currency").get<std::string>();
    if (currencyStr.size() != 3 ||
        !std::all_of(currencyStr.begin(), currencyStr.end(),
                     [](unsigned char c) { return std::isalpha(c) != 0; })) {
      throw std::runtime_error("Intl: invalid currency");
    }
    std::transform(currencyStr.begin(), currencyStr.end(), currencyStr.begin(),
                   [](unsigned char c) { return static_cast<char>(std::toupper(c)); });
    const auto currencyU = icu::UnicodeString::fromUTF8(currencyStr);
    const icu::CurrencyUnit currencyUnit(currencyU.getBuffer(), error);
    status(error);
    nf = std::move(nf).unit(currencyUnit);

    const auto currencyDisplay = options.value("currencyDisplay", std::string("symbol"));
    UNumberUnitWidth width = UNUM_UNIT_WIDTH_SHORT;
    if (currencyDisplay == "symbol") width = UNUM_UNIT_WIDTH_SHORT;
    else if (currencyDisplay == "narrowSymbol") width = UNUM_UNIT_WIDTH_NARROW;
    else if (currencyDisplay == "code") width = UNUM_UNIT_WIDTH_ISO_CODE;
    else if (currencyDisplay == "name") width = UNUM_UNIT_WIDTH_FULL_NAME;
    else throw std::runtime_error("Intl: invalid currencyDisplay " + currencyDisplay);
    nf = std::move(nf).unitWidth(width);

    const int32_t digits = ucurr_getDefaultFractionDigits(currencyUnit.getISOCurrency(), &error);
    status(error);
    if (notation == "standard") {
      defaultMinFrac = std::max<int>(0, digits);
      defaultMaxFrac = std::max<int>(0, digits);
    }
    allowImplicitDefaultPrecision = false;
    if (resolvedOut) {
      resolvedOut->currency = currencyStr;
      resolvedOut->currencyDisplay = currencyDisplay;
    }
  } else if (style == "unit") {
    if (!options.contains("unit") || !options.at("unit").is_string()) {
      throw std::runtime_error("Intl: unit is required");
    }
    const std::string unitId = options.at("unit").get<std::string>();
    // ASTRA-F-CPP-16: restrict to ECMA-402 sanctioned simple and `-per-` compound units.
    if (!isValidEcma402Unit(unitId)) throw std::runtime_error("Intl: invalid unit " + unitId);
    const icu::MeasureUnit measureUnit =
        icu::MeasureUnit::forIdentifier(icu::StringPiece(unitId.data(), static_cast<int32_t>(unitId.size())), error);
    status(error);
    nf = std::move(nf).unit(measureUnit);

    const auto unitDisplay = options.value("unitDisplay", std::string("short"));
    UNumberUnitWidth width = UNUM_UNIT_WIDTH_SHORT;
    if (unitDisplay == "short") width = UNUM_UNIT_WIDTH_SHORT;
    else if (unitDisplay == "narrow") width = UNUM_UNIT_WIDTH_NARROW;
    else if (unitDisplay == "long") width = UNUM_UNIT_WIDTH_FULL_NAME;
    else throw std::runtime_error("Intl: invalid unitDisplay " + unitDisplay);
    nf = std::move(nf).unitWidth(width);
    if (resolvedOut) {
      resolvedOut->unit = unitId;
      resolvedOut->unitDisplay = unitDisplay;
    }
  } else {
    throw std::runtime_error("Intl: unsupported number style " + style);
  }

  if (notation == "standard") {
    nf = std::move(nf).notation(icu::number::Notation::simple());
  } else if (notation == "scientific") {
    nf = std::move(nf).notation(icu::number::Notation::scientific());
  } else if (notation == "engineering") {
    nf = std::move(nf).notation(icu::number::Notation::engineering());
  } else if (notation == "compact") {
    const auto compactDisplay = options.value("compactDisplay", std::string("short"));
    if (compactDisplay == "short") nf = std::move(nf).notation(icu::number::Notation::compactShort());
    else if (compactDisplay == "long") nf = std::move(nf).notation(icu::number::Notation::compactLong());
    else throw std::runtime_error("Intl: invalid compactDisplay " + compactDisplay);
    if (resolvedOut) resolvedOut->compactDisplay = compactDisplay;
  } else {
    throw std::runtime_error("Intl: invalid notation " + notation);
  }

  nf = applyPrecisionAndIntegerWidth(std::move(nf), options, defaultMinFrac, defaultMaxFrac,
                                     allowImplicitDefaultPrecision, isCompact, resolvedOut);

  UNumberGroupingStrategy groupingStrategy = isCompact ? UNUM_GROUPING_MIN2 : UNUM_GROUPING_AUTO;
  std::string resolvedGrouping = isCompact ? "min2" : "auto";
  if (options.contains("useGrouping")) {
    const auto& grouping = options.at("useGrouping");
    if (grouping.is_boolean()) {
      groupingStrategy = grouping.get<bool>() ? UNUM_GROUPING_ON_ALIGNED : UNUM_GROUPING_OFF;
      resolvedGrouping = grouping.get<bool>() ? "always" : "false";
    } else if (grouping.is_string()) {
      const auto g = grouping.get<std::string>();
      if (g == "min2") { groupingStrategy = UNUM_GROUPING_MIN2; resolvedGrouping = "min2"; }
      else if (g == "auto") { groupingStrategy = UNUM_GROUPING_AUTO; resolvedGrouping = "auto"; }
      else if (g == "always") { groupingStrategy = UNUM_GROUPING_ON_ALIGNED; resolvedGrouping = "always"; }
      else throw std::runtime_error("Intl: invalid useGrouping");
    } else {
      throw std::runtime_error("Intl: invalid useGrouping");
    }
  }
  if (resolvedOut) resolvedOut->useGrouping = resolvedGrouping;
  nf = std::move(nf).grouping(groupingStrategy);

  const auto signDisplay = options.value("signDisplay", std::string("auto"));
  const auto currencySign = options.value("currencySign", std::string("standard"));
  if (currencySign != "standard" && currencySign != "accounting") {
    throw std::runtime_error("Intl: invalid currencySign " + currencySign);
  }
  const bool accounting = (style == "currency" && currencySign == "accounting");
  UNumberSignDisplay sign = UNUM_SIGN_AUTO;
  if (signDisplay == "auto") sign = accounting ? UNUM_SIGN_ACCOUNTING : UNUM_SIGN_AUTO;
  else if (signDisplay == "always") sign = accounting ? UNUM_SIGN_ACCOUNTING_ALWAYS : UNUM_SIGN_ALWAYS;
  else if (signDisplay == "never") sign = UNUM_SIGN_NEVER;
  else if (signDisplay == "exceptZero") sign = accounting ? UNUM_SIGN_ACCOUNTING_EXCEPT_ZERO : UNUM_SIGN_EXCEPT_ZERO;
#if U_ICU_VERSION_MAJOR_NUM >= 69
  else if (signDisplay == "negative") sign = accounting ? UNUM_SIGN_ACCOUNTING_NEGATIVE : UNUM_SIGN_NEGATIVE;
#else
  // ICU < 69 lacks UNUM_SIGN_NEGATIVE / UNUM_SIGN_ACCOUNTING_NEGATIVE;
  // format with AUTO/ACCOUNTING and suppress negative zero in formatNumberInput.
  else if (signDisplay == "negative") sign = accounting ? UNUM_SIGN_ACCOUNTING : UNUM_SIGN_AUTO;
#endif
  else throw std::runtime_error("Intl: invalid signDisplay " + signDisplay);
  nf = std::move(nf).sign(sign);

  const auto roundingModeStr = options.value("roundingMode", std::string("halfExpand"));
  nf = std::move(nf).roundingMode(parseRoundingMode(options, isNegative));
  if (resolvedOut) {
    resolvedOut->signDisplay = signDisplay;
    resolvedOut->currencySign = currencySign;
    resolvedOut->roundingMode = roundingModeStr;
  }
  return std::move(nf).locale(loc);
}

const char* numberFieldPartType(int32_t field, bool isNan, bool isInf, const icu::UnicodeString& substr) {
  switch (field) {
    case UNUM_INTEGER_FIELD:
      if (isNan) return "nan";
      if (isInf) return "infinity";
      return "integer";
    case UNUM_FRACTION_FIELD: return "fraction";
    case UNUM_DECIMAL_SEPARATOR_FIELD: return "decimal";
    case UNUM_EXPONENT_SYMBOL_FIELD: return "exponentSeparator";
    case UNUM_EXPONENT_SIGN_FIELD: {
      std::string s;
      substr.toUTF8String(s);
      return (s == "+") ? "plusSign" : "exponentMinusSign";
    }
    case UNUM_EXPONENT_FIELD: return "exponentInteger";
    case UNUM_GROUPING_SEPARATOR_FIELD: return "group";
    case UNUM_CURRENCY_FIELD: return "currency";
    case UNUM_PERCENT_FIELD: return "percentSign";
    case UNUM_SIGN_FIELD: {
      std::string s;
      substr.toUTF8String(s);
      return (s == "+") ? "plusSign" : "minusSign";
    }
    case UNUM_MEASURE_UNIT_FIELD: return "unit";
    case UNUM_COMPACT_FIELD: return "compact";
    default: return nullptr;
  }
}

#if U_ICU_VERSION_MAJOR_NUM < 69
bool isDecimalNumberZero(std::string_view decimal) {
  for (char c : decimal) {
    if (c == 'E' || c == 'e') break;
    if (c >= '1' && c <= '9') return false;
  }
  return true;
}
#endif

icu::number::FormattedNumber formatNumberInput(const icu::number::LocalizedNumberFormatter& formatter,
                                               const std::string& input, UErrorCode& error,
                                               bool suppressNegativeZero = false) {
  (void)suppressNegativeZero;
  const bool special = input == "NaN" || input == "Infinity" || input == "-Infinity";
  if (special) {
    const double value = input == "NaN"         ? std::numeric_limits<double>::quiet_NaN()
                         : input == "-Infinity" ? -std::numeric_limits<double>::infinity()
                                                : std::numeric_limits<double>::infinity();
    return formatter.formatDouble(value, error);
  }
  auto formatted = formatter.formatDecimal(icu::StringPiece(input.data(), static_cast<int32_t>(input.size())), error);
#if U_ICU_VERSION_MAJOR_NUM < 69
  if (suppressNegativeZero && U_SUCCESS(error) && isNegativeNumberInput(input)) {
    const auto decimal = formatted.toDecimalNumber<std::string>(error);
    if (U_SUCCESS(error) && isDecimalNumberZero(decimal)) {
      return formatter.sign(UNUM_SIGN_NEVER)
          .formatDecimal(icu::StringPiece(input.data(), static_cast<int32_t>(input.size())), error);
    }
  }
#endif
  return formatted;
}

UPluralType parsePluralType(const std::string& type) {
  if (type == "cardinal") return UPLURAL_TYPE_CARDINAL;
  if (type == "ordinal") return UPLURAL_TYPE_ORDINAL;
  throw std::runtime_error("Intl: invalid plural type " + type);
}
}  // namespace

void installIntl(js::Engine& engine, const js::Value& object) {
  engine.set(object, "canonicalizeLocale",
             engine.function("canonicalizeLocale", 1, [](js::Engine& e, const std::vector<js::Value>& args) {
               return e.string(canonicalizeLocaleTag(e.toString(args.at(0))));
             }));
  engine.set(object, "isLocaleSupported",
             engine.function("isLocaleSupported", 1, [](js::Engine& e, const std::vector<js::Value>& args) {
               const std::string canonical = canonicalizeLocaleTag(e.toString(args.at(0)));
               return e.boolean(isSupportedIcuLocale(canonical));
             }));
  engine.set(object, "number", engine.function("number", 3, [](js::Engine& e, const std::vector<js::Value>& args) {
    const auto tag = locale(e.toString(args.at(0)));
    const auto options = Json::parse(e.toString(args.at(1)));
    const auto input = e.toString(args.at(2));
    const auto formatter = buildNumberFormatter(tag, options, nullptr, isNegativeNumberInput(input));
    const bool suppressNegativeZero = options.value("signDisplay", std::string("auto")) == "negative";
    UErrorCode error = U_ZERO_ERROR;
    const auto formatted = formatNumberInput(formatter, input, error, suppressNegativeZero);
    status(error);
    const icu::UnicodeString text = formatted.toString(error);
    status(error);
    std::string result;
    text.toUTF8String(result);
    return e.string(result);
  }));
  engine.set(object, "numberResolved",
             engine.function("numberResolved", 2, [](js::Engine& e, const std::vector<js::Value>& args) {
               const std::string canonical = canonicalizeLocaleTag(e.toString(args.at(0)));
               const auto tag = locale(canonical);
               const auto options = Json::parse(e.toString(args.at(1)));
               ResolvedNumberConfig cfg;
               (void)buildNumberFormatter(tag, options, &cfg);
               Json out = {
                   {"locale", canonical},
                   {"numberingSystem", "latn"},
                   {"style", cfg.style},
                   {"minimumIntegerDigits", cfg.minimumIntegerDigits},
                   {"notation", cfg.notation},
                   {"signDisplay", cfg.signDisplay},
                   {"roundingIncrement", 1},
                   {"roundingMode", cfg.roundingMode},
                   {"roundingPriority", cfg.roundingPriority},
                   {"trailingZeroDisplay", "auto"},
               };
               if (cfg.style == "currency") {
                 out["currency"] = cfg.currency;
                 out["currencyDisplay"] = cfg.currencyDisplay;
                 out["currencySign"] = cfg.currencySign;
               } else if (cfg.style == "unit") {
                 out["unit"] = cfg.unit;
                 out["unitDisplay"] = cfg.unitDisplay;
               }
               if (cfg.hasFractionDigits) {
                 out["minimumFractionDigits"] = cfg.minimumFractionDigits;
                 out["maximumFractionDigits"] = cfg.maximumFractionDigits;
               }
               if (cfg.hasSignificantDigits) {
                 out["minimumSignificantDigits"] = cfg.minimumSignificantDigits;
                 out["maximumSignificantDigits"] = cfg.maximumSignificantDigits;
               }
               if (cfg.useGrouping == "false") {
                 out["useGrouping"] = false;
               } else {
                 out["useGrouping"] = cfg.useGrouping;
               }
               if (cfg.notation == "compact") {
                 out["compactDisplay"] = cfg.compactDisplay;
               }
               return e.string(out.dump());
             }));
  engine.set(object, "numberParts",
             engine.function("numberParts", 3, [](js::Engine& e, const std::vector<js::Value>& args) {
               const auto tag = locale(e.toString(args.at(0)));
               const auto options = Json::parse(e.toString(args.at(1)));
               const auto input = e.toString(args.at(2));
               const auto formatter = buildNumberFormatter(tag, options, nullptr, isNegativeNumberInput(input));
               const bool suppressNegativeZero = options.value("signDisplay", std::string("auto")) == "negative";
               UErrorCode error = U_ZERO_ERROR;
               const auto formatted = formatNumberInput(formatter, input, error, suppressNegativeZero);
               status(error);
               const icu::UnicodeString text = formatted.toString(error);
               status(error);
               const int32_t totalLen = text.length();
               const bool isNan = (input == "NaN");
               const bool isInf = (input == "Infinity" || input == "-Infinity");

               // Assign the narrowest matching ICU number field to each UTF-16 code unit
               // so nested fields (such as group separators inside an integer span) split cleanly.
               struct Span {
                 int32_t start = 0;
                 int32_t limit = 0;
                 const char* type = nullptr;
               };
               std::vector<Span> spans;
               icu::ConstrainedFieldPosition cfp;
               cfp.constrainCategory(UFIELD_CATEGORY_NUMBER);
               while (formatted.nextPosition(cfp, error)) {
                 const int32_t s = cfp.getStart();
                 const int32_t l = cfp.getLimit();
                 if (s < 0 || l <= s || l > totalLen) continue;
                 const char* partType = numberFieldPartType(cfp.getField(), isNan, isInf, text.tempSubStringBetween(s, l));
                 if (partType != nullptr) {
                   spans.push_back({s, l, partType});
                 }
               }
               status(error);

               // Sort wider spans first so narrower inner spans overwrite them per code unit.
               std::stable_sort(spans.begin(), spans.end(), [](const Span& a, const Span& b) {
                 return (a.limit - a.start) > (b.limit - b.start);
               });
               std::vector<const char*> perChar(static_cast<size_t>(totalLen), "literal");
               for (const auto& sp : spans) {
                 for (int32_t i = sp.start; i < sp.limit; ++i) {
                   perChar[static_cast<size_t>(i)] = sp.type;
                 }
               }

               js::Value out = e.array();
               size_t outIdx = 0;
               int32_t pos = 0;
               while (pos < totalLen) {
                 const char* curType = perChar[static_cast<size_t>(pos)];
                 int32_t end = pos + 1;
                 while (end < totalLen && perChar[static_cast<size_t>(end)] == curType) ++end;
                 std::string valUtf8;
                 text.tempSubStringBetween(pos, end).toUTF8String(valUtf8);
                 js::Value part = e.object();
                 e.set(part, "type", e.string(curType));
                 e.set(part, "value", e.string(valUtf8));
                 e.setIndex(out, outIdx++, part);
                 pos = end;
               }
               return out;
             }));
  engine.set(object, "segment", engine.function("segment", 3, [](js::Engine& e, const std::vector<js::Value>& args) {
    const auto tag = locale(e.toString(args.at(0)));
    const auto granularity = e.toString(args.at(1));
    const auto input = e.toString(args.at(2));
    UErrorCode error = U_ZERO_ERROR;
    std::unique_ptr<icu::BreakIterator> bi;
    if (granularity == "grapheme") {
      bi.reset(icu::BreakIterator::createCharacterInstance(tag, error));
    } else if (granularity == "word") {
      bi.reset(icu::BreakIterator::createWordInstance(tag, error));
    } else if (granularity == "sentence") {
      bi.reset(icu::BreakIterator::createSentenceInstance(tag, error));
    } else {
      throw std::runtime_error("Intl: invalid granularity " + granularity);
    }
    status(error);
    const auto text = wtf8ToUnicodeString(input);
    bi->setText(text);
    const bool checkWordLike = (granularity == "word");
    js::Value out = e.array();
    size_t idx = 0;
    int32_t start = bi->first();
    for (int32_t end = bi->next(); end != icu::BreakIterator::DONE; start = end, end = bi->next()) {
      const int wordLike = checkWordLike && bi->getRuleStatus() >= UBRK_WORD_NONE_LIMIT ? 1 : 0;
      e.setIndex(out, idx++, e.number(static_cast<double>(start)));
      e.setIndex(out, idx++, e.number(static_cast<double>(end)));
      e.setIndex(out, idx++, e.number(static_cast<double>(wordLike)));
    }
    return out;
  }));
  engine.set(object, "plural", engine.function("plural", 3, [](js::Engine& e, const std::vector<js::Value>& args) {
    const auto tag = locale(e.toString(args.at(0)));
    const auto options = Json::parse(e.toString(args.at(1)));
    const auto input = e.toString(args.at(2));
    const UPluralType pluralType = parsePluralType(options.value("type", std::string("cardinal")));
    auto nf = applyPrecisionAndIntegerWidth(icu::number::NumberFormatter::with(), options, 0, 3, true);
    nf = std::move(nf).roundingMode(parseRoundingMode(options, isNegativeNumberInput(input)));
    const auto formatter = std::move(nf).locale(tag);
    UErrorCode error = U_ZERO_ERROR;
    std::unique_ptr<icu::PluralRules> rules(icu::PluralRules::forLocale(tag, pluralType, error));
    status(error);
    if (input == "NaN" || input == "Infinity" || input == "-Infinity") {
      return e.string("other");
    }
    const auto formatted =
        formatter.formatDecimal(icu::StringPiece(input.data(), static_cast<int32_t>(input.size())), error);
    status(error);
    const icu::UnicodeString keyword = rules->select(formatted, error);
    status(error);
    std::string result;
    keyword.toUTF8String(result);
    return e.string(result);
  }));
  engine.set(object, "pluralCategories",
             engine.function("pluralCategories", 2, [](js::Engine& e, const std::vector<js::Value>& args) {
               const auto tag = locale(e.toString(args.at(0)));
               const UPluralType pluralType = parsePluralType(e.toString(args.at(1)));
               UErrorCode error = U_ZERO_ERROR;
               std::unique_ptr<icu::PluralRules> rules(icu::PluralRules::forLocale(tag, pluralType, error));
               status(error);
               std::unique_ptr<icu::StringEnumeration> keywords(rules->getKeywords(error));
               status(error);
               std::set<std::string> present;
               while (const char* kw = keywords->next(nullptr, error)) {
                 status(error);
                 present.emplace(kw);
               }
               status(error);
               js::Value out = e.array();
               size_t idx = 0;
               for (const char* cat : {"zero", "one", "two", "few", "many", "other"}) {
                 if (present.contains(cat)) e.setIndex(out, idx++, e.string(cat));
               }
               return out;
             }));
  engine.set(object,"date",engine.function("date",3,[](js::Engine& e,const std::vector<js::Value>& args) {
    const auto tag = locale(e.toString(args.at(0)));
    const auto options = Json::parse(e.toString(args.at(1)));
    UErrorCode error = U_ZERO_ERROR;
    auto style = [&](const char* key) -> UDateFormatStyle {
      const auto value = options.value(key,std::string());
      if (value.empty()) return UDAT_NONE;
      if (value == "full") return UDAT_FULL;
      if (value == "long") return UDAT_LONG;
      if (value == "medium") return UDAT_MEDIUM;
      if (value == "short") return UDAT_SHORT;
      throw std::runtime_error(std::string("Intl: invalid ") + key);
    };
    auto date = style("dateStyle"), time = style("timeStyle");
    icu::UnicodeString pattern;
    if (date == UDAT_NONE && time == UDAT_NONE) {
      std::string skeleton;
      const std::map<std::string,std::map<std::string,std::string>> fields = {
        {"year",{{"numeric","y"},{"2-digit","yy"}}},
        {"month",{{"numeric","M"},{"2-digit","MM"},{"short","MMM"},{"long","MMMM"},{"narrow","MMMMM"}}},
        {"day",{{"numeric","d"},{"2-digit","dd"}}},
        {"weekday",{{"short","EEE"},{"long","EEEE"},{"narrow","EEEEE"}}},
        {"hour",{{"numeric","j"},{"2-digit","jj"}}},
        {"minute",{{"numeric","m"},{"2-digit","mm"}}},
        {"second",{{"numeric","s"},{"2-digit","ss"}}}
      };
      for (const auto& [field,values] : fields) if (options.contains(field)) {
        const auto value = options.at(field).get<std::string>();
        const auto it = values.find(value);
        if (it == values.end()) throw std::runtime_error("Intl: invalid " + field);
        skeleton += it->second;
      }
      if (skeleton.empty()) skeleton = "yMd";
      if (options.contains("hour12")) {
        const auto replacement = options.at("hour12").get<bool>() ? 'h' : 'H';
        std::replace(skeleton.begin(),skeleton.end(),'j',replacement);
      }
      std::unique_ptr<UDateTimePatternGenerator,decltype(&udatpg_close)> generator(udatpg_open(tag.getName(),&error),udatpg_close); status(error);
      const auto input = icu::UnicodeString::fromUTF8(skeleton);
      UChar buffer[256];
      const auto length = udatpg_getBestPattern(generator.get(),input.getBuffer(),input.length(),buffer,256,&error); status(error);
      pattern = icu::UnicodeString(buffer,length); date = time = UDAT_PATTERN;
    }
    icu::UnicodeString zone;
    if (options.contains("timeZone")) zone = icu::UnicodeString::fromUTF8(options.at("timeZone").get<std::string>());
    else { UChar buffer[128]; const auto length=ucal_getDefaultTimeZone(buffer,128,&error); status(error); zone=icu::UnicodeString(buffer,length); }
    UChar canonical[128]; UBool system = false;
    ucal_getCanonicalTimeZoneID(zone.getBuffer(),zone.length(),canonical,128,&system,&error); status(error);
    if (!system && zone != icu::UnicodeString("UTC")) throw std::runtime_error("Intl: invalid timeZone");
    std::unique_ptr<UDateFormat,decltype(&udat_close)> format(udat_open(time,date,tag.getName(),zone.getBuffer(),zone.length(),pattern.isEmpty() ? nullptr : pattern.getBuffer(),pattern.length(),&error),udat_close); status(error);
    const auto value = e.toNumber(args.at(2));
    int length = udat_format(format.get(),value,nullptr,0,nullptr,&error);
    if (error == U_BUFFER_OVERFLOW_ERROR) error = U_ZERO_ERROR; status(error);
    std::vector<UChar> output(length+1);
    udat_format(format.get(),value,output.data(),output.size(),nullptr,&error); status(error);
    std::string result; icu::UnicodeString(output.data(),length).toUTF8String(result);
    // Match ECMA-402's regular-space day-period pattern handling.
    for (size_t pos = 0; (pos = result.find("\xe2\x80\xaf",pos)) != std::string::npos;) result.replace(pos,3," ");
    return e.string(result);
  }));

  engine.set(object,"relative",engine.function("relative",4,[](js::Engine& e,const std::vector<js::Value>& args) {
    const auto tag = locale(e.toString(args.at(0)));
    const auto options = Json::parse(e.toString(args.at(1)));
    const auto unit = e.toString(args.at(3));
    const std::map<std::string,URelativeDateTimeUnit> units = {{"year",UDAT_REL_UNIT_YEAR},{"quarter",UDAT_REL_UNIT_QUARTER},{"month",UDAT_REL_UNIT_MONTH},{"week",UDAT_REL_UNIT_WEEK},{"day",UDAT_REL_UNIT_DAY},{"hour",UDAT_REL_UNIT_HOUR},{"minute",UDAT_REL_UNIT_MINUTE},{"second",UDAT_REL_UNIT_SECOND}};
    const auto it = units.find(unit.ends_with("s") ? unit.substr(0,unit.size()-1) : unit);
    if (it == units.end()) throw std::runtime_error("Intl: invalid relative time unit");
    const auto style = options.value("style",std::string("long"));
    UDateRelativeDateTimeFormatterStyle formatStyle;
    if (style == "long") formatStyle = UDAT_STYLE_LONG;
    else if (style == "short") formatStyle = UDAT_STYLE_SHORT;
    else if (style == "narrow") formatStyle = UDAT_STYLE_NARROW;
    else throw std::runtime_error("Intl: invalid relative time style");
    const auto numeric = options.value("numeric",std::string("always"));
    if (numeric != "always" && numeric != "auto") throw std::runtime_error("Intl: invalid numeric");
    UErrorCode error = U_ZERO_ERROR;
    std::unique_ptr<URelativeDateTimeFormatter,decltype(&ureldatefmt_close)> format(ureldatefmt_open(tag.getName(),nullptr,formatStyle,UDISPCTX_CAPITALIZATION_NONE,&error),ureldatefmt_close); status(error);
    auto render = numeric == "auto" ? ureldatefmt_format : ureldatefmt_formatNumeric;
    int length = render(format.get(),e.toNumber(args.at(2)),it->second,nullptr,0,&error);
    if (error == U_BUFFER_OVERFLOW_ERROR) error = U_ZERO_ERROR; status(error);
    std::vector<UChar> output(length+1);
    render(format.get(),e.toNumber(args.at(2)),it->second,output.data(),output.size(),&error); status(error);
    std::string result; icu::UnicodeString(output.data(),length).toUTF8String(result);
    return e.string(result);
  }));
  engine.set(object,"list",engine.function("list",3,[](js::Engine& e,const std::vector<js::Value>& args) {
    const auto tag = locale(e.toString(args.at(0)));
    const auto options = Json::parse(e.toString(args.at(1)));
    const auto values = Json::parse(e.toString(args.at(2)));
    const auto type = options.value("type",std::string("conjunction"));
    UListFormatterType formatType;
    if (type == "conjunction") formatType = ULISTFMT_TYPE_AND;
    else if (type == "disjunction") formatType = ULISTFMT_TYPE_OR;
    else if (type == "unit") formatType = ULISTFMT_TYPE_UNITS;
    else throw std::runtime_error("Intl: invalid list type");
    const auto style = options.value("style",std::string("long"));
    UListFormatterWidth width;
    if (style == "long") width = ULISTFMT_WIDTH_WIDE;
    else if (style == "short") width = ULISTFMT_WIDTH_SHORT;
    else if (style == "narrow") width = ULISTFMT_WIDTH_NARROW;
    else throw std::runtime_error("Intl: invalid list style");
    UErrorCode error = U_ZERO_ERROR;
    std::unique_ptr<UListFormatter,decltype(&ulistfmt_close)> format(ulistfmt_openForType(tag.getName(),formatType,width,&error),ulistfmt_close); status(error);
    std::vector<icu::UnicodeString> strings;
    for (const auto& value : values) strings.push_back(icu::UnicodeString::fromUTF8(value.get<std::string>()));
    std::vector<const UChar*> buffers; std::vector<int32_t> lengths;
    for (const auto& value : strings) { buffers.push_back(value.getBuffer()); lengths.push_back(value.length()); }
    int length = ulistfmt_format(format.get(),buffers.data(),lengths.data(),strings.size(),nullptr,0,&error);
    if (error == U_BUFFER_OVERFLOW_ERROR) error = U_ZERO_ERROR; status(error);
    std::vector<UChar> output(length+1);
    ulistfmt_format(format.get(),buffers.data(),lengths.data(),strings.size(),output.data(),output.size(),&error); status(error);
    std::string result; icu::UnicodeString(output.data(),length).toUTF8String(result);
    return e.string(result);
  }));
  engine.set(object,"collator",engine.function("collator",2,[](js::Engine& e,const std::vector<js::Value>& args) {
    const auto tag = e.toString(args.at(0));
    const auto options = Json::parse(e.toString(args.at(1)));
    UErrorCode error = U_ZERO_ERROR;
    // native-rules #1: state shared by the collator host functions, no justification
    auto state = std::make_shared<Collation>();
    state->value.reset(icu::Collator::createInstance(locale(tag),error)); status(error);
    auto set = [&](UColAttribute key,UColAttributeValue value) { state->value->setAttribute(key,value,error); status(error); };
    const auto sensitivity = options.value("sensitivity",std::string("variant"));
    if (sensitivity == "base") state->value->setStrength(icu::Collator::PRIMARY);
    else if (sensitivity == "accent") state->value->setStrength(icu::Collator::SECONDARY);
    else if (sensitivity == "case") { state->value->setStrength(icu::Collator::PRIMARY); set(UCOL_CASE_LEVEL,UCOL_ON); }
    else if (sensitivity != "variant") throw std::runtime_error("Intl: invalid sensitivity");
    set(UCOL_NORMALIZATION_MODE,UCOL_ON);
    if (options.contains("numeric")) set(UCOL_NUMERIC_COLLATION,options.at("numeric").get<bool>() ? UCOL_ON : UCOL_OFF);
    if (options.value("ignorePunctuation",false)) set(UCOL_ALTERNATE_HANDLING,UCOL_SHIFTED);
    const auto first = options.value("caseFirst",std::string("false"));
    if (first == "upper") set(UCOL_CASE_FIRST,UCOL_UPPER_FIRST);
    else if (first == "lower") set(UCOL_CASE_FIRST,UCOL_LOWER_FIRST);
    else if (first != "false") throw std::runtime_error("Intl: invalid caseFirst");
    return e.function("compare",2,[state](js::Engine& en,const std::vector<js::Value>& a) {
      UErrorCode error = U_ZERO_ERROR;
      const auto left = icu::UnicodeString::fromUTF8(en.toString(a.at(0)));
      const auto right = icu::UnicodeString::fromUTF8(en.toString(a.at(1)));
      const auto result = state->value->compare(left,right,error); status(error);
      return en.number(result < 0 ? -1 : result > 0 ? 1 : 0);
    });
  }));
}
} // namespace gr::host
