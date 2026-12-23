import prettier from 'eslint-config-prettier'
import parser from '@typescript-eslint/parser'
import { builtinModules } from 'node:module'

export default [
  {
    ignores: ['.amp/**', 'dist/**', 'coverage/**', 'lib/**']
  },

  prettier,
  {
    files: ['src/**/*.{ts,tsx}', 'test/**/*.jsx'],
    languageOptions: { parser }
  },
  {
    files: ['src/**/*.{ts,tsx}'],
    ignores: ['src/legacy.ts'],
    rules: {
      'no-restricted-globals': [
        'error',
        'inkdrop',
        'require',
        'Buffer',
        'process',
        '__filename',
        '__dirname',
        'module',
        'exports'
      ],
      'no-restricted-imports': [
        'error',
        {
          paths: [...builtinModules, 'electron'],
          patterns: ['node:*', 'electron/*']
        }
      ]
    }
  },

  {
    rules: {
      'no-useless-escape': 0,
      'prefer-const': 2,
      'no-unused-vars': 0
    }
  }
]
