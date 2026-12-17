// zod's locale table (zod/v4/locales/index.js) for a service module: English
// only. zod selects English itself at load (v4/classic/external.js), and no
// module code selects another locale, so the other locales stay out of the
// bundle. Selecting one throws.
export { default as en } from "zod/v4/locales/en.js";

const absent = (name) => () => {
  throw new Error(`zod locale ${name} is not in this service module`);
};

export const ar = absent("ar");
export const az = absent("az");
export const be = absent("be");
export const bg = absent("bg");
export const ca = absent("ca");
export const cs = absent("cs");
export const da = absent("da");
export const de = absent("de");
export const el = absent("el");
export const eo = absent("eo");
export const es = absent("es");
export const fa = absent("fa");
export const fi = absent("fi");
export const fr = absent("fr");
export const frCA = absent("frCA");
export const he = absent("he");
export const hr = absent("hr");
export const hu = absent("hu");
export const hy = absent("hy");
export const id = absent("id");
export const is = absent("is");
export const it = absent("it");
export const ja = absent("ja");
export const ka = absent("ka");
export const kh = absent("kh");
export const km = absent("km");
export const ko = absent("ko");
export const lt = absent("lt");
export const mk = absent("mk");
export const ms = absent("ms");
export const nl = absent("nl");
export const no = absent("no");
export const ota = absent("ota");
export const ps = absent("ps");
export const pl = absent("pl");
export const pt = absent("pt");
export const ro = absent("ro");
export const ru = absent("ru");
export const sl = absent("sl");
export const sv = absent("sv");
export const ta = absent("ta");
export const th = absent("th");
export const tr = absent("tr");
export const ua = absent("ua");
export const uk = absent("uk");
export const ur = absent("ur");
export const uz = absent("uz");
export const vi = absent("vi");
export const zhCN = absent("zhCN");
export const zhTW = absent("zhTW");
export const yo = absent("yo");
