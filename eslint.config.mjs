import js from "@eslint/js";
import { defineConfig } from "eslint/config";
import prettier from "eslint-config-prettier/flat";
import tseslint from "typescript-eslint";

export default defineConfig(
  {
    ignores: ["dist/", "coverage/", "graphify-out/", "tmp/", "prisma/migrations/"],
  },
  {
    files: ["src/**/*.ts"],
    extends: [js.configs.recommended, tseslint.configs.recommended],
    rules: {
      // Tipagem e estilo ficam visíveis durante a adoção gradual no código existente.
      "@typescript-eslint/no-explicit-any": "warn",
      "@typescript-eslint/no-empty-object-type": "warn",
      "@typescript-eslint/no-unsafe-function-type": "warn",
      "@typescript-eslint/no-unused-vars": ["warn", { argsIgnorePattern: "^_" }],
      "no-empty": "warn",
      "no-useless-escape": "warn",
      "prefer-const": "warn",
    },
  },
  {
    // A importação e a validação de dados removem caracteres de controle.
    files: [
      "src/modules/dataImport/**/*.ts",
      "src/shared/segments/index.ts",
      "src/shared/utils/demoShowcaseAssets.ts",
    ],
    rules: { "no-control-regex": "warn" },
  },
  {
    // Os CSVs usam a marca de ordem de bytes (BOM) nas strings de saída.
    files: ["src/modules/data{Export,Import}/**/*.ts"],
    rules: { "no-irregular-whitespace": ["error", { skipTemplates: true }] },
  },
  {
    files: ["src/**/*.spec.ts"],
    rules: {
      // Dublês de geradores podem lançar um erro antes do primeiro yield.
      "require-yield": "warn",
    },
  },
  prettier
);
