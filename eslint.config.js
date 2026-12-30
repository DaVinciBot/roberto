import js from '@eslint/js';
import prettier from 'eslint-config-prettier';
import boundaries from 'eslint-plugin-boundaries';
import { defineConfig } from 'eslint/config';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default defineConfig(
	{
		ignores: ['dist/', 'coverage/', 'node_modules/', '.superpowers/']
	},
	js.configs.recommended,
	...tseslint.configs.strictTypeChecked,
	...tseslint.configs.stylisticTypeChecked,
	prettier,
	{
		languageOptions: {
			parserOptions: {
				projectService: true,
				tsconfigRootDir: import.meta.dirname
			},
			globals: {
				...globals.node
			}
		},
		rules: {
			'@typescript-eslint/no-explicit-any': 'error',

			eqeqeq: ['error', 'always'],
			curly: ['error', 'all'],
			'no-console': 'error',
			'no-debugger': 'error',
			'no-var': 'error',
			'object-shorthand': 'warn',
			'no-else-return': 'warn',

			'@typescript-eslint/consistent-type-imports': 'error',
			'@typescript-eslint/no-non-null-assertion': 'error',
			'@typescript-eslint/no-empty-object-type': 'error',
			'@typescript-eslint/no-inferrable-types': 'warn',

			'@typescript-eslint/no-unused-vars': [
				'error',
				{ argsIgnorePattern: '^_', varsIgnorePattern: '^_' }
			],

			'@typescript-eslint/ban-ts-comment': [
				'error',
				{
					'ts-ignore': true,
					'ts-nocheck': true,
					'ts-expect-error': 'allow-with-description',
					minimumDescriptionLength: 10
				}
			]
		}
	},
	{
		files: ['src/**/*.ts'],
		plugins: { boundaries },
		settings: {
			// Résout les imports `./x.js` de NodeNext vers leur source `.ts` ; sans
			// cela les frontières ne verraient aucune dépendance.
			'import/resolver': { typescript: true },
			'boundaries/elements': [
				{ type: 'core', pattern: 'src/core' },
				{ type: 'discord', pattern: 'src/discord' },
				{ type: 'adapters', pattern: 'src/adapters' },
				{ type: 'modules', pattern: 'src/modules/*', capture: ['module'] }
			],
			'boundaries/files': [
				{ category: 'root', pattern: 'src/{app,environment,main,modules,reporting,wiring}.ts' }
			]
		},
		rules: {
			'max-lines': ['error', { max: 300, skipBlankLines: true, skipComments: true }],
			'max-lines-per-function': ['error', { max: 60, skipBlankLines: true, skipComments: true }],
			// Tout fichier de `src/` appartient à une couche, sinon il échappe aux frontières.
			'boundaries/no-unknown-files': 'error',
			'boundaries/no-unknown-dependencies': 'error',
			// Un module peut s'importer lui-même : le plugin ignore par défaut les
			// dépendances internes à un élément.
			'boundaries/dependencies': [
				'error',
				{
					default: 'disallow',
					policies: [
						{
							from: { element: { types: ['discord', 'adapters'] } },
							allow: { to: { element: { type: 'core' } } }
						},
						{
							from: { element: { type: 'modules' } },
							allow: { to: { element: { types: ['core', 'discord'] } } }
						},
						// D'un adaptateur, un module ne connaît que les types.
						{
							from: { element: { type: 'modules' } },
							allow: { to: { element: { type: 'adapters' } }, dependency: { kind: 'type' } }
						},
						// L'adaptateur Notion met en œuvre une interface du module des tâches :
						// il n'en connaît que les types, pas les valeurs.
						{
							from: { element: { type: 'adapters', fileInternalPath: 'notion/**' } },
							allow: {
								to: {
									element: {
										type: 'modules',
										captured: { module: 'tasks' },
										fileInternalPath: ['store.ts', 'domain/*.ts']
									}
								},
								dependency: { kind: 'type' }
							}
						},
						{
							from: { file: { categories: 'root' } },
							allow: {
								to: [
									{ element: { types: ['core', 'discord', 'adapters', 'modules'] } },
									{ file: { categories: 'root' } }
								]
							}
						}
					]
				}
			]
		}
	},
	{
		files: ['src/core/**/*.ts'],
		rules: {
			'no-restricted-imports': [
				'error',
				{
					patterns: [
						{
							group: ['discord.js', 'discord.js/*', '@discordjs/*', 'discord-api-types/*'],
							message: '`core/` ne dépend pas de Discord.'
						}
					]
				}
			]
		}
	},
	{
		// Les tests manipulent des fixtures partiellement typées et des doubles
		// de test ; ces deux règles y produisent du bruit sans valeur.
		files: ['tests/**/*.ts'],
		rules: {
			'@typescript-eslint/unbound-method': 'off',
			'@typescript-eslint/no-unsafe-assignment': 'off'
		}
	},
	{
		files: ['eslint.config.js'],
		extends: [tseslint.configs.disableTypeChecked]
	}
);
