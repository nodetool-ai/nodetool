/** Prototype flag for the simple entry mockups. Never commit. */
export const PROTO = (() => {
  try { return localStorage.getItem("proto-simple") === "1"; } catch { return false; }
})();
