// The capability loader table of the provider guest. It offers no capability
// module: every module in the server table reads the database, a workspace or
// a host program. guest/build.mjs puts this file in place of
// packages/agents/src/capabilities/module-loaders.ts.
export const CAPABILITY_MODULES = {};
