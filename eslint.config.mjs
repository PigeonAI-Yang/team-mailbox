import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';

const tsAndScriptFiles = ['src/**/*.ts', 'tests/**/*.ts', 'scripts/**/*.mjs'];

export default tseslint.config(
  {
    ignores: [
      'node_modules/**',
      'data/**',
      'logs/**',
      'public/index.html',
      'public/styles.css',
      'bun.lock',
    ],
  },
  {
    files: tsAndScriptFiles,
    extends: [js.configs.recommended, ...tseslint.configs.recommended],
    languageOptions: {
      globals: {
        ...globals.node,
        Bun: 'readonly',
      },
    },
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-unused-vars': 'error',
      'no-console': 'off',
      'no-var': 'error',
      'prefer-const': 'error',
    },
  },
  {
    files: ['public/app.js'],
    extends: [js.configs.recommended],
    languageOptions: {
      sourceType: 'script',
      globals: globals.browser,
    },
    rules: {
      'no-eval': 'error',
      'no-implied-eval': 'error',
      'no-new-func': 'error',
      'no-undef': 'error',
      'no-unused-vars': 'error',
      'no-var': 'error',
      'prefer-const': 'error',
    },
  },
);
