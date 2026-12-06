import nextCoreWebVitals from "eslint-config-next/core-web-vitals";

export default [
  {
    // The eslint 8 setup linted only .js, .jsx, .ts and .tsx files.
    ignores: [
      "**/*.mjs",
      "**/*.cjs",
      "public/games/**",
      "public/embed/**",
      "playwright-report/**",
      "test-results/**"
    ]
  },
  ...nextCoreWebVitals,
  {
    rules: {
      "@next/next/no-html-link-for-pages": "off",
      // React Compiler rules added in eslint-plugin-react-hooks 7. They were
      // not part of the eslint 8 setup and flag existing components.
      "react-hooks/set-state-in-effect": "off",
      "react-hooks/refs": "off",
      "react-hooks/immutability": "off"
    }
  }
];
