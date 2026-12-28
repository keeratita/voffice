import angular from "angular-eslint";
import tseslint from "typescript-eslint";

/**
 * Angular 22 "latest syntax" gate for client/src/app.
 *
 * Only rules that steer code toward the current Angular syntax and APIs are
 * enabled; formatting/opinionated legacy rules stay out of scope.
 */
const tsRules = {
  "@angular-eslint/prefer-signals": "error",
  "@angular-eslint/prefer-standalone": "error",
  "@angular-eslint/prefer-inject": "error",
  "@angular-eslint/prefer-service-decorator": "error",
  "@angular-eslint/prefer-host-metadata-property": "error",
  "@angular-eslint/prefer-output-emitter-ref": "error",
  "@angular-eslint/prefer-signal-model": "error",
  "@angular-eslint/contextual-decorator": "error",
  "@angular-eslint/no-inputs-metadata-property": "error",
  "@angular-eslint/no-outputs-metadata-property": "error",
  "@angular-eslint/no-queries-metadata-property": "error",
  "@angular-eslint/no-forward-ref": "error",
  "@angular-eslint/no-attribute-decorator": "error",
  "@angular-eslint/computed-must-return": "error",
  "@angular-eslint/reactive-context-must-read-signal": "error",
  "@angular-eslint/no-uncalled-signals": "error",
  "@angular-eslint/inject-at-top": "error",
  "@angular-eslint/use-component-selector": "error",
};

const templateRules = {
  "@angular-eslint/template/prefer-control-flow": "error",
  "@angular-eslint/template/prefer-at-empty": "error",
  "@angular-eslint/template/prefer-at-else": "error",
  "@angular-eslint/template/prefer-contextual-for-variables": "error",
  "@angular-eslint/template/prefer-self-closing-tags": "error",
  "@angular-eslint/template/prefer-class-binding": "error",
  "@angular-eslint/template/prefer-style-binding": "error",
  "@angular-eslint/template/prefer-template-literal": "error",
  "@angular-eslint/template/prefer-let-for-async-pipe": "error",
  "@angular-eslint/template/prefer-static-string-properties": "error",
  "@angular-eslint/template/no-interpolation-in-attributes": "error",
  "@angular-eslint/template/no-empty-control-flow": "error",
  "@angular-eslint/template/no-multi-token-class-key": "error",
  "@angular-eslint/template/no-non-null-assertion": "error",
  "@angular-eslint/template/no-positive-tabindex": "error",
  "@angular-eslint/template/no-duplicate-attributes": "error",
};

export default tseslint.config(
  {
    ignores: [
      "client/dist/**",
      "client/.angular/**",
      "client/src/assets/baked/**",
      "client/src/contracts/layout-rules.generated.ts",
      "node_modules/**",
    ],
  },
  {
    files: [
      "tooling/src/**/*.ts",
      "tooling/tests/**/*.ts",
      "tooling/perf/**/*.ts",
      "tooling/scripts/**/*.ts",
      "e2e/**/*.ts",
      "ops/**/*.ts",
      "client/src/world/**/*.ts",
      "client/src/media/**/*.ts",
      "client/src/angular*.ts",
    ],
    extends: [tseslint.configs.recommended],
    rules: {
      "@typescript-eslint/ban-ts-comment": "off",
      "@typescript-eslint/no-empty-object-type": "off",
      "@typescript-eslint/no-explicit-any": "off",
      "@typescript-eslint/no-non-null-assertion": "off",
      "@typescript-eslint/no-unused-vars": "warn",
    },
  },
  {
    files: ["client/src/app/**/*.ts"],
    extends: [...angular.configs.tsRecommended],
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    processor: angular.createProcessor(),
    rules: tsRules,
  },
  {
    files: ["client/src/app/**/*.html"],
    extends: [...angular.configs.templateRecommended],
    rules: templateRules,
  }
);
