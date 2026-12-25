# Contribuer à Roberto

Ce guide va de l'installation à la première pull request. Les règles à respecter sont dans
[`docs/regles.md`](docs/regles.md) ; le déploiement est dans [`docs/exploitation.md`](docs/exploitation.md).

## 1. Installer

Il faut :

- git ;
- Node.js 26, à la version écrite dans [`.nvmrc`](.nvmrc). Avec [fnm](https://github.com/Schniz/fnm) : `fnm install`,
  puis `fnm use`, dans le dossier du dépôt ;
- pnpm, à la version du champ `packageManager` de [`package.json`](package.json). Node 26 ne la fournit pas :
  `npm install --global pnpm@11.5.2`.

Puis :

```bash
pnpm install --frozen-lockfile
```

pnpm affiche `Failed to replace env in config: ${NPM_TOKEN}`. **C'est sans conséquence aujourd'hui** : `.npmrc` prévoit un
jeton pour les paquets privés `@davincibot`, et le projet n'en installe encore aucun. Le jour où ce sera le cas, il faudra
définir `NPM_TOKEN` avec un jeton GitHub qui a le droit `read:packages`.

## 2. Préparer un Discord de test

N'utilise jamais l'application ni le serveur de production.

1. Crée un serveur Discord à toi, avec un rôle pour jouer le bureau, et donne-le-toi.
2. Crée une application de test et invite-la sur ce serveur, comme dans
   [l'exploitation](docs/exploitation.md#1-créer-lapplication-discord).
3. Dans un salon de ce serveur, crée un webhook (paramètres du salon, « Intégrations ») : il recevra les alertes.
4. Active le mode développeur dans les paramètres de Discord. Un clic droit permet alors de copier l'identifiant du
   serveur et celui du rôle.

## 3. Configurer

```bash
cp .env.example .env
mkdir secrets
```

Dans `.env`, remplace les valeurs factices. Chaque variable y est expliquée.

Crée ensuite trois fichiers **avec un éditeur de texte**, sans extension, un secret par fichier :

| Fichier                             | Contenu                        |
| ----------------------------------- | ------------------------------ |
| `secrets/discord_token`             | Jeton du bot de test           |
| `secrets/supabase_service_role_key` | Clé secrète de la base locale  |
| `secrets/alert_webhook_url`         | Adresse complète du webhook    |

`.env` et `secrets/` sont ignorés par git. Un secret ne va **jamais** dans une variable d'environnement (le bot refuse de
démarrer), ni dans une commande, une issue ou une conversation. S'il est sorti, [change-le](docs/exploitation.md#10-changer-un-secret).

## 4. La base locale

Le schéma `roberto` vient d'une migration du dépôt `Supabased`. Démarre la base locale avec le guide de ce dépôt. Puis :

- `SUPABASE_URL` : l'adresse de l'API locale, `http://127.0.0.1:54321` par défaut ;
- `secrets/supabase_service_role_key` : la clé secrète qu'affiche `supabase status` (`service_role` avec un ancien CLI).

**Sans accès à ce dépôt**, mets l'adresse ci-dessus et n'importe quel texte comme clé. Le bot démarre et fonctionne ;
seules les alertes ne sont pas enregistrées en base (`alerte non transmise`, destination `supabase`).

## 5. Lancer et arrêter

```bash
pnpm dev
```

Le bot redémarre à chaque fichier modifié. Il a démarré quand le journal affiche `bot démarré`, et il paraît alors en ligne.
`curl -i http://localhost:3000/health` répond 200. Si Discord ou le serveur manquent (`startup/discord`, `startup/guild`),
le bot attend 15 minutes avant de sortir : `Ctrl+C` l'arrête aussitôt.

**Sous Windows, ne teste pas l'arrêt avec `pnpm dev`** : le surveillant peut tuer le processus sans lui laisser le temps de
s'arrêter. Utilise plutôt :

```bash
pnpm build
node dist/main.js
```

Puis `Ctrl+C`. Le journal doit afficher `bot arrêté`, et le code de sortie (`echo $?`, ou `$LASTEXITCODE` en PowerShell)
vaut 0.

## 6. Vérifier son travail

| Commande                | Ce qu'elle fait                                                        |
| ----------------------- | ---------------------------------------------------------------------- |
| `pnpm check`            | Vérifie les types de `src/`, `scripts/` et `tests/`                    |
| `pnpm lint`             | Prettier et ESLint, aucun avertissement toléré                         |
| `pnpm format`           | Corrige ce qui peut l'être, **en modifiant les fichiers**              |
| `pnpm test`             | Lance les tests                                                        |
| `pnpm test:watch`       | Relance les tests à chaque modification                                |
| `pnpm test:unit`        | Tests avec couverture : 80 % au moins                                  |
| `pnpm build`            | Compile `src/` dans `dist/`                                            |
| `pnpm docs:permissions` | Régénère [`docs/permissions.md`](docs/permissions.md) ; un test l'exige |
| `pnpm run ci`           | `check`, `lint`, `test:unit` et `build`, comme la CI                    |

Écris bien `pnpm run ci` : `pnpm ci` est une autre commande, qui réinstalle les dépendances.

## 7. Ajouter un module

Un module est un dossier de `src/modules/`, qui ne contient que ce dont il a besoin (voir l'[ADR 0003](docs/adr/0003-modules.md)).
Exemple : une commande `/bonjour`, réservée au bureau.

**Les textes**, dans `src/modules/bonjour/locales/fr.json` :

```json
{
	"description": "Dire bonjour à Roberto",
	"salut": "Bonjour !"
}
```

**La commande**, un fichier par commande : `src/modules/bonjour/commands/bonjour.ts`.

```ts
import { MessageFlags } from 'discord.js';
import { defineCommand } from '../../../discord/definitions.js';

export const bonjour = defineCommand({
	kind: 'slash',
	name: 'bonjour',
	description: 'Répond bonjour',
	descriptionKey: 'bonjour:description',
	access: { anyOf: ['bureau'] },
	botPermissions: {
		ViewChannel: 'Accéder au salon où la commande est lancée.'
	},
	intents: {},
	async execute(interaction, ctx) {
		await interaction.reply({ content: ctx.t('bonjour:salut'), flags: MessageFlags.Ephemeral });
	}
});
```

- `description` s'adresse aux mainteneurs ; `descriptionKey` désigne le texte que Discord montre.
- `botPermissions` dit pourquoi chaque permission est demandée. Une permission absente du catalogue
  [`src/core/permissions.ts`](src/core/permissions.ts) s'y ajoute, avec son nom français dans
  [`src/core/locales/fr.json`](src/core/locales/fr.json).

**La déclaration**, dans `src/modules/bonjour/index.ts`. Le bloc `declare module` rend la clé `bonjour:salut` connue de
TypeScript.

```ts
import type { ModuleDefinition } from '../../discord/definitions.js';
import { bonjour } from './commands/bonjour.js';
import fr from './locales/fr.json' with { type: 'json' };

declare module '../../core/i18n.js' {
	interface LocaleResources {
		bonjour: typeof fr;
	}
}

export const bonjourLocales = { fr };

export const bonjourModule: ModuleDefinition = {
	name: 'bonjour',
	commands: [bonjour],
	components: [],
	jobs: []
};
```

**Le branchement**, à deux endroits :

- dans [`src/wiring.ts`](src/wiring.ts), `buildModules()` renvoie `[bonjourModule]` ;
- dans [`src/main.ts`](src/main.ts), `createI18n({})` devient `createI18n({ bonjour: bonjourLocales })`. Rien ne le
  vérifie à la compilation : sans cela, le membre lit la clé au lieu du texte.

**Le test**, dans `tests/modules/bonjour/bonjour.test.ts`. Il passe par le routeur, avec la seule permission déclarée.

```ts
import { describe, expect, it } from 'vitest';
import { createI18n } from '../../../src/core/i18n.js';
import { createLogger } from '../../../src/core/logger.js';
import { createRouter } from '../../../src/discord/router.js';
import { bonjourLocales, bonjourModule } from '../../../src/modules/bonjour/index.js';
import { BUREAU_ROLE_ID, fakeInteraction, GUILD_ID } from '../../support/discord.js';

describe('/bonjour', () => {
	it('répond en privé avec sa seule permission déclarée', async () => {
		const route = createRouter(
			{ guildId: GUILD_ID, roles: { bureau: BUREAU_ROLE_ID } },
			{
				modules: [bonjourModule],
				i18n: createI18n({ bonjour: bonjourLocales }),
				logger: createLogger('fatal'),
				alerter: { alert: () => Promise.resolve() }
			}
		);
		const fake = fakeInteraction({ commandName: 'bonjour', appPermissions: ['ViewChannel'] });

		await route(fake.interaction);

		expect(fake.sent).toEqual([{ content: 'Bonjour !', private: true }]);
	});
});
```

**Pour finir** :

1. Adapte [`tests/wiring.test.ts`](tests/wiring.test.ts), qui attend aujourd'hui une liste vide.
2. Lance `pnpm docs:permissions` et commite la page. Le lien d'invitation a changé :
   [accorde les nouvelles permissions](docs/exploitation.md#1-créer-lapplication-discord) au bot.
3. Lance `pnpm run ci`.

Un module peut aussi déclarer des boutons, menus, formulaires (`components`), des tâches planifiées (`jobs`) et un `start`.
Leurs formes sont dans [`src/discord/definitions.ts`](src/discord/definitions.ts). L'identifiant d'un composant s'écrit
`<module>:<action>:<argument>`.

## 8. Les règles qui surprennent

- **Aucun contenu dans les journaux ni dans l'audit** : des identifiants et des noms de champ, jamais un message, un titre
  ou un nom de personne. D'une erreur, le journal ne garde que le nom et le code.
- **Répondre avant d'écrire l'audit.** Discord attend une réponse en 3 secondes, et `audit.record` peut prendre environ
  10 secondes si Supabase est en panne. Réponds, ou appelle `deferReply`, avant.
- **Le journal d'audit n'est pas encore branché.** `createAuditLog` devra recevoir l'alerteur suivi, `reporter.alerter`, et
  non l'alerteur brut : sinon l'arrêt n'attend pas ses alertes. Aucun module ne peut l'atteindre aujourd'hui :
  [`src/app.ts`](src/app.ts) devra l'exposer avec le premier module qui en a besoin.
- **Deux sortes d'erreurs à lever.** `TransientError` : réessayer a du sens, le membre lit « Un service ne répond pas ».
  `DataError` : il faut une action humaine, le membre reçoit une référence à signaler. Les deux déclenchent une alerte.
- **Message public en français.** `ctx.t` suit la langue du membre : pour un message visible de tous, il faut
  `i18n.public`, à passer au module quand il en aura besoin.
- **Pas de texte dans le code**, pas de `console`, pas de `any` ni de `!`.
- **Un module n'importe jamais un autre module**, et la logique métier n'importe pas discord.js.

## 9. Branches et pull requests

- Jamais de commit direct sur `main` ni sur `staging`.
- Les messages suivent les [Conventional Commits](https://www.conventionalcommits.org/fr/) : `feat: …`, `fix: …`,
  `docs: …`, `test: …`.
- Crée une branche, puis ouvre la pull request vers `staging`. La CI, la construction de l'image et l'analyse de sécurité
  doivent être au vert.
- La mise en production passe par `main`, puis se [déclenche à la main](docs/exploitation.md#6-déployer).
- Un choix d'architecture a son [ADR](docs/adr/README.md).
