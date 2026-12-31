import { primitiveTokenConfig } from "../../web/eslint.design.config.mjs";

// Match the same files after they move from web/src/components to ui/src.
const local = (pattern) => pattern.replace("src/components/", "src/");

export default [{
  ...primitiveTokenConfig,
  files: ["src/**/*.{ts,tsx}"],
  ignores: primitiveTokenConfig.ignores.map(local)
}];
