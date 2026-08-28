import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['dist/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommendedTypeChecked,
  {
    languageOptions: {
      globals: globals.browser,
      parserOptions: {
        projectService: {
          // vite.config.ts sits outside tsconfig.json's "include": ["src"],
          // so without this it would error as "not in project" instead of
          // just going unlinted. eslint.config.js itself is excluded below
          // instead, via disableTypeChecked.
          allowDefaultProject: ['vite.config.ts'],
        },
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      // The one existing console call (main.ts's init().catch(console.error))
      // stays clean under this; anything else should go through a real UI
      // path or be a deliberate, reviewable exception.
      'no-console': ['warn', { allow: ['warn', 'error'] }],
      // Pairs with tsconfig.json's verbatimModuleSyntax: true — the codebase
      // already writes `import type { ... }` consistently, so this locks in
      // existing style rather than changing it.
      '@typescript-eslint/consistent-type-imports': 'error',
      // tsc's noUnusedLocals/noUnusedParameters already catch unused
      // bindings; this adds the `_`-prefix escape hatch tsc doesn't give.
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
    },
  },
  {
    // This file itself runs outside tsconfig.json's project (see
    // allowDefaultProject's comment above) — type-aware rules can't be
    // applied to it without an owning tsconfig, so drop to plain recommended.
    files: ['eslint.config.js'],
    extends: [tseslint.configs.disableTypeChecked],
  },
);
