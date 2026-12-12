// ESLint (B-102): a small rule set on purpose. Formatting is Prettier's job (.prettierrc.json).
import tseslint from "typescript-eslint";

// A leading underscore marks a binding that is unused on purpose (a skipped parameter, a
// property dropped by destructuring).
const UNUSED = {
  argsIgnorePattern: "^_",
  varsIgnorePattern: "^_",
  destructuredArrayIgnorePattern: "^_",
  ignoreRestSiblings: true,
  caughtErrors: "none",
};

export default [
  {
    ignores: [
      "build/",
      "coverage/",
      "vendor/",
      "test/fixtures/",
      "test/analyzer/fixtures/",
      "test/analyzer/corpus/",
      "test/analyzer/golden/",
      "test/analyzer/kb-mini/",
      "test/golden/*.js",
      "!test/golden/golden.test.js",
      ".bench/",
    ],
  },
  { linterOptions: { reportUnusedDisableDirectives: "error" } },
  {
    files: ["**/*.{js,mjs}"],
    languageOptions: { ecmaVersion: "latest", sourceType: "module" },
    rules: { "no-unused-vars": ["error", UNUSED] },
  },
  {
    files: ["src/**/*.ts"],
    languageOptions: { parser: tseslint.parser, parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname } },
    plugins: { "@typescript-eslint": tseslint.plugin },
    rules: {
      "@typescript-eslint/no-unused-vars": ["error", UNUSED],
      "@typescript-eslint/no-floating-promises": "error",
      // stdout carries exactly one JSON document: only src/output.ts writes to the console.
      "no-console": "error",
    },
  },
  { files: ["src/output.ts"], rules: { "no-console": "off" } },
];
