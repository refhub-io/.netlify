// The API's lint (refhub-io/refhub.io#267 follow-up): ESLint's recommended rules for Node, plus
// typescript-eslint's ban-ts-comment so type checking (checkJs, `npm run typecheck`) can't be
// switched off for a file or a line. Same packages and majors as refhub.io's config.
import js from "@eslint/js";
import globals from "globals";
import tseslint from "typescript-eslint";

export default [
  // src/generated is a verbatim copy of refhub.io's generated types.
  { ignores: ["node_modules", "src/generated", ".netlify"] },
  js.configs.recommended,
  {
    files: ["**/*.{js,mjs,cjs}"],
    languageOptions: { ecmaVersion: 2023, sourceType: "module", globals: globals.node },
    plugins: { "@typescript-eslint": tseslint.plugin },
    rules: {
      "@typescript-eslint/ban-ts-comment": ["error", { "ts-check": false, "ts-expect-error": "allow-with-description", "ts-ignore": true, "ts-nocheck": true }],
      // "_"-prefixed names are deliberate.
      "no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_", caughtErrorsIgnorePattern: "^_" }],
    },
  },
];
