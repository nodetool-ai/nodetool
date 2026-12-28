declare module "*catalog.json" {
  const catalog: import("./catalog.js").NativeServicesCatalog;
  export default catalog;
}
