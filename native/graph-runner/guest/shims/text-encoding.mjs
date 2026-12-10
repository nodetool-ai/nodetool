// The text-encoding package for env/url.mjs. The bundle banner installs
// TextEncoder and TextDecoder with lazy legacy tables, so the package's
// eager tables (about 0.5 MB) stay out.
export default { TextEncoder: globalThis.TextEncoder, TextDecoder: globalThis.TextDecoder };
