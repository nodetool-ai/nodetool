// ICU owns collation data, locale tailoring, segmentation, plural rules and formatting on the host.
import { IntlUnsupportedError } from "./intl.mjs";
const installed = new WeakSet();
export function installIcu(target = globalThis) {
  if (installed.has(target)) return;
  const LegacyNumberFormat = target.Intl?.NumberFormat;
  const host = target.__host?.intl;
  if (!host) throw new Error("Intl requires the native ICU capability");
  const canonicalizeLocaleList = (locales) => {
    if (locales === undefined) return [];
    if (locales === null) throw new TypeError("Cannot convert undefined or null to object");
    const rawList = typeof locales === "string" ? [locales] : Array.from(locales);
    const seen = new Set();
    const out = [];
    for (const item of rawList) {
      if (item === null || (typeof item !== "string" && typeof item !== "object")) {
        throw new TypeError("Language ID should be string or object");
      }
      const tag = String(item);
      let canonical;
      try {
        canonical = host.canonicalizeLocale(tag);
      } catch (error) {
        throw new RangeError(error.message);
      }
      if (!seen.has(canonical)) {
        seen.add(canonical);
        out.push(canonical);
      }
    }
    return out;
  };
  const localeOf = (locales) => {
    const requested = canonicalizeLocaleList(locales);
    for (const tag of requested) {
      if (host.isLocaleSupported(tag)) return tag;
    }
    return "en-US";
  };
  const supportedLocalesOf = (locales, options = {}) => {
    if (options === null) throw new TypeError("Cannot convert undefined or null to object");
    const matcher = options.localeMatcher ?? "best fit";
    if (matcher !== "lookup" && matcher !== "best fit") {
      throw new RangeError(`Value ${matcher} out of range for localeMatcher`);
    }
    return canonicalizeLocaleList(locales).filter((tag) => host.isLocaleSupported(tag));
  };
  const toDecimalString = (value) => {
    if (typeof value === "string") {
      const decimal = value.trim();
      if (!decimal || !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(decimal)) return String(Number(value));
      return decimal;
    }
    return Object.is(value, -0) ? "-0" : String(typeof value === "bigint" ? value : Number(value));
  };
  const DIGIT_KEYS = [
    "minimumIntegerDigits",
    "minimumFractionDigits",
    "maximumFractionDigits",
    "minimumSignificantDigits",
    "maximumSignificantDigits"
  ];
  const NUMBER_ALLOWED = new Set([
    "localeMatcher",
    "style",
    "currency",
    "currencyDisplay",
    "currencySign",
    "unit",
    "unitDisplay",
    "notation",
    "compactDisplay",
    "minimumIntegerDigits",
    "minimumFractionDigits",
    "maximumFractionDigits",
    "minimumSignificantDigits",
    "maximumSignificantDigits",
    "useGrouping",
    "signDisplay",
    "roundingMode"
  ]);
  function NumberFormat(locales, options = {}) {
    if (!new.target) return new NumberFormat(locales, options);
    if (options === null) throw new TypeError("Cannot convert undefined or null to object");
    const locale = localeOf(locales);
    for (const key of Object.keys(options)) {
      if (!NUMBER_ALLOWED.has(key)) throw new IntlUnsupportedError(`Intl.NumberFormat option ${key}`);
    }
    const opts = {};
    for (const [key, value] of Object.entries(options)) {
      if (value !== undefined) opts[key] = value;
    }
    for (const key of DIGIT_KEYS) {
      if (opts[key] !== undefined) {
        const n = Number(opts[key]);
        if (!Number.isFinite(n)) throw new RangeError(`Invalid ${key}`);
        opts[key] = Math.floor(n);
      }
    }
    if (opts.currency !== undefined && !/^[a-z]{3}$/i.test(String(opts.currency))) {
      throw new RangeError("Invalid currency code");
    }
    if (opts.style === "currency" && opts.currency === undefined) {
      throw new TypeError("Currency code is required with currency style.");
    }
    if (opts.style === "unit" && opts.unit === undefined) {
      throw new TypeError("Unit is required with unit style.");
    }
    const optsJson = JSON.stringify(opts);
    let resolvedMeta;
    try {
      const m = JSON.parse(host.numberResolved(locale, optsJson));
      // Preserve ECMA-402 property insertion order in resolvedOptions().
      resolvedMeta = {
        locale: m.locale,
        numberingSystem: m.numberingSystem,
        style: m.style,
        ...(m.style === "currency"
          ? {
              currency: m.currency,
              currencyDisplay: m.currencyDisplay,
              currencySign: m.currencySign
            }
          : {}),
        ...(m.style === "unit"
          ? {
              unit: m.unit,
              unitDisplay: m.unitDisplay
            }
          : {}),
        minimumIntegerDigits: m.minimumIntegerDigits,
        ...(m.minimumFractionDigits !== undefined
          ? {
              minimumFractionDigits: m.minimumFractionDigits,
              maximumFractionDigits: m.maximumFractionDigits
            }
          : {}),
        ...(m.minimumSignificantDigits !== undefined
          ? {
              minimumSignificantDigits: m.minimumSignificantDigits,
              maximumSignificantDigits: m.maximumSignificantDigits
            }
          : {}),
        useGrouping: m.useGrouping,
        notation: m.notation,
        ...(m.notation === "compact" ? { compactDisplay: m.compactDisplay } : {}),
        signDisplay: m.signDisplay,
        roundingIncrement: m.roundingIncrement,
        roundingMode: m.roundingMode,
        roundingPriority: m.roundingPriority,
        trailingZeroDisplay: m.trailingZeroDisplay
      };
    } catch (error) {
      throw new RangeError(error.message);
    }
    const render = (value) => {
      const decimal = toDecimalString(value);
      try {
        return host.number(locale, optsJson, decimal);
      } catch (error) {
        throw new RangeError(error.message);
      }
    };
    render(0);
    this.format = render;
    this.formatToParts = (value) => {
      const decimal = toDecimalString(value);
      try {
        return host.numberParts(locale, optsJson, decimal);
      } catch (error) {
        throw new RangeError(error.message);
      }
    };
    this.formatRange = () => {
      throw new IntlUnsupportedError("Intl.NumberFormat.formatRange");
    };
    this.resolvedOptions = () => ({ ...resolvedMeta });
  }
  Object.defineProperty(NumberFormat.prototype, Symbol.toStringTag, { value: "Intl.NumberFormat" });
  NumberFormat.supportedLocalesOf = (locales, options) => supportedLocalesOf(locales, options);
  class DateTimeFormat {
    constructor(locales, options = {}) {
      const locale = localeOf(locales);
      this.format = (value = Date.now()) => host.date(locale, JSON.stringify(options), Number(value));
    }
  }
  class RelativeTimeFormat {
    constructor(locales, options = {}) {
      const locale = localeOf(locales);
      this.format = (value, unit) => host.relative(locale, JSON.stringify(options), Number(value), String(unit));
    }
  }
  class ListFormat {
    constructor(locales, options = {}) {
      const locale = localeOf(locales);
      this.format = (value = []) => {
        const values = Array.from(value);
        if (values.some((item) => typeof item !== "string")) throw new TypeError("Iterable yielded a non-string");
        return host.list(locale, JSON.stringify(options), JSON.stringify(values));
      };
    }
  }
  class Segmenter {
    #locale;
    #granularity;
    constructor(locales, options = {}) {
      if (options === null) throw new TypeError("Cannot convert undefined or null to object");
      const locale = localeOf(locales);
      const matcher = options.localeMatcher ?? "best fit";
      if (matcher !== "lookup" && matcher !== "best fit") {
        throw new RangeError(`Value ${matcher} out of range for Intl.Segmenter options property localeMatcher`);
      }
      const granularity = options.granularity === undefined ? "grapheme" : String(options.granularity);
      if (granularity !== "grapheme" && granularity !== "word" && granularity !== "sentence") {
        throw new RangeError(`Value ${granularity} out of range for Intl.Segmenter options property granularity`);
      }
      try {
        host.segment(locale, granularity, "");
      } catch (error) {
        throw new RangeError(error.message);
      }
      this.#locale = locale;
      this.#granularity = granularity;
    }
    segment(input) {
      const str = String(input);
      const granularity = this.#granularity;
      const isWord = granularity === "word";
      const raw = host.segment(this.#locale, granularity, str);
      const makeEntry = (i) => {
        const start = raw[i];
        const end = raw[i + 1];
        const entry = { segment: str.slice(start, end), index: start, input: str };
        if (isWord) entry.isWordLike = Boolean(raw[i + 2]);
        return entry;
      };
      return {
        containing(codeUnitIndex) {
          let idx = codeUnitIndex === undefined ? 0 : Math.trunc(Number(codeUnitIndex));
          if (Number.isNaN(idx)) idx = 0;
          if (idx < 0 || idx >= str.length || raw.length === 0) return undefined;
          let lo = 0;
          let hi = raw.length / 3 - 1;
          while (lo <= hi) {
            const mid = (lo + hi) >> 1;
            const base = mid * 3;
            if (idx < raw[base]) hi = mid - 1;
            else if (idx >= raw[base + 1]) lo = mid + 1;
            else return makeEntry(base);
          }
          return undefined;
        },
        *[Symbol.iterator]() {
          for (let i = 0; i < raw.length; i += 3) yield makeEntry(i);
        }
      };
    }
    resolvedOptions() {
      return { locale: this.#locale, granularity: this.#granularity };
    }
    static supportedLocalesOf(locales, options) {
      return supportedLocalesOf(locales, options);
    }
  }
  Object.defineProperty(Segmenter.prototype, Symbol.toStringTag, { value: "Intl.Segmenter" });
  class PluralRules {
    #locale;
    #type;
    #opts;
    #optsJson;
    #categories;
    constructor(locales, options = {}) {
      if (options === null) throw new TypeError("Cannot convert undefined or null to object");
      const locale = localeOf(locales);
      const matcher = options.localeMatcher ?? "best fit";
      if (matcher !== "lookup" && matcher !== "best fit") {
        throw new RangeError(`Value ${matcher} out of range for Intl.PluralRules options property localeMatcher`);
      }
      const type = options.type === undefined ? "cardinal" : String(options.type);
      if (type !== "cardinal" && type !== "ordinal") {
        throw new RangeError(`Value ${type} out of range for Intl.PluralRules options property type`);
      }
      const opts = { type };
      for (const key of DIGIT_KEYS) {
        if (options[key] !== undefined) {
          const n = Number(options[key]);
          if (!Number.isFinite(n)) throw new RangeError(`Invalid ${key}`);
          opts[key] = Math.floor(n);
        }
      }
      if (options.roundingMode !== undefined) opts.roundingMode = String(options.roundingMode);
      const optsJson = JSON.stringify(opts);
      let categories;
      try {
        host.plural(locale, optsJson, "0");
        categories = host.pluralCategories(locale, type);
      } catch (error) {
        throw new RangeError(error.message);
      }
      this.#locale = locale;
      this.#type = type;
      this.#opts = opts;
      this.#optsJson = optsJson;
      this.#categories = categories;
    }
    select(value) {
      const n = Number(value);
      const decimal = Object.is(n, -0) ? "-0" : String(n);
      try {
        return host.plural(this.#locale, this.#optsJson, decimal);
      } catch (error) {
        throw new RangeError(error.message);
      }
    }
    resolvedOptions() {
      const resolved = {
        locale: this.#locale,
        type: this.#type,
        minimumIntegerDigits: this.#opts.minimumIntegerDigits ?? 1
      };
      if (
        this.#opts.minimumSignificantDigits !== undefined ||
        this.#opts.maximumSignificantDigits !== undefined
      ) {
        resolved.minimumSignificantDigits = this.#opts.minimumSignificantDigits ?? 1;
        resolved.maximumSignificantDigits = this.#opts.maximumSignificantDigits ?? 21;
      } else {
        const minFrac = this.#opts.minimumFractionDigits ?? 0;
        resolved.minimumFractionDigits = minFrac;
        resolved.maximumFractionDigits = this.#opts.maximumFractionDigits ?? Math.max(3, minFrac);
      }
      resolved.pluralCategories = [...this.#categories];
      resolved.roundingIncrement = 1;
      resolved.roundingMode = this.#opts.roundingMode ?? "halfExpand";
      resolved.roundingPriority = "auto";
      resolved.trailingZeroDisplay = "auto";
      return resolved;
    }
    static supportedLocalesOf(locales, options) {
      return supportedLocalesOf(locales, options);
    }
  }
  Object.defineProperty(PluralRules.prototype, Symbol.toStringTag, { value: "Intl.PluralRules" });
  for (const [name, value] of Object.entries({
    NumberFormat,
    DateTimeFormat,
    RelativeTimeFormat,
    ListFormat,
    Segmenter,
    PluralRules
  })) {
    Object.defineProperty(target.Intl, name, { value, configurable: true, writable: true });
  }
  for (const prototype of [Number.prototype, BigInt.prototype]) {
    Object.defineProperty(prototype, "toLocaleString", { configurable: true, writable: true,
      value(locales, options) { return new NumberFormat(locales, options).format(this.valueOf()); }
    });
  }
  for (const [name, defaults] of Object.entries({
    toLocaleString: { year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" },
    toLocaleDateString: { year: "numeric", month: "numeric", day: "numeric" },
    toLocaleTimeString: { hour: "numeric", minute: "numeric", second: "numeric" }
  })) {
    Object.defineProperty(Date.prototype, name, { configurable: true, writable: true,
      value(locales, options) {
        const value = this.getTime();
        if (Number.isNaN(value)) return "Invalid Date";
        const opts = { ...options };
        if (!Object.keys(defaults).some((key) => opts[key] !== undefined) && opts.dateStyle === undefined && opts.timeStyle === undefined) Object.assign(opts, defaults);
        return new DateTimeFormat(locales, opts).format(value);
      }
    });
  }
  class Collator {
    constructor(locales = "en-US", options = {}) {
      const locale = localeOf(locales);
      this.compare = host.collator(locale, JSON.stringify(options));
    }
  }
  Object.defineProperty(target.Intl, "Collator", { value: Collator, configurable: true, writable: true });
  // A sort calls localeCompare once per pair, and building an ICU collator
  // costs far more than one comparison, so each locale and options pair keeps
  // its collator.
  const compares = new Map();
  const compareFor = (locales, options) => {
    const key = JSON.stringify([locales ?? null, options ?? null]);
    let compare = compares.get(key);
    if (!compare) {
      if (compares.size >= 64) compares.clear();
      compare = new Collator(locales, options).compare;
      compares.set(key, compare);
    }
    return compare;
  };
  Object.defineProperty(String.prototype, "localeCompare", {
    configurable: true, writable: true,
    value(other, locales, options) {
      if (this == null) throw new TypeError("String.prototype.localeCompare called on null or undefined");
      return compareFor(locales, options)(String(this), String(other));
    }
  });
  installed.add(target);
}
