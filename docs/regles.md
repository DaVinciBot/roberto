# Règles de Roberto

Les règles de code, d'architecture, de sécurité et de livraison du projet. Quand une règle vient d'un autre dépôt
DaVinciBot, il est nommé entre parenthèses.

## 1. Outillage

### TypeScript

- ESM, `module: NodeNext`, compilation par `tsc`, sans bundler (`helloasso-webhooks`).
- `strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `verbatimModuleSyntax`, `noUnusedLocals` et
  `noUnusedParameters` activés (`helloasso-webhooks`).

### Lint et format

- ESLint `strictTypeChecked` et `stylisticTypeChecked`, aucun avertissement toléré (`helloasso-webhooks`).
- `any`, `!` (non-null), `console` et `@ts-ignore` interdits. `@ts-expect-error` demande une raison de 10 caractères minimum
  (`helloasso-webhooks`).
- 300 lignes au plus par fichier et 60 par fonction.
- Prettier : tabulations, guillemets simples, pas de virgule finale, 100 colonnes, imports triés (`helloasso-webhooks`).
- Les règles ESLint sont recopiées, car le preset `@davincibot/config/eslint` exige une configuration Svelte
  (`rallly-crosspoll-notifier`).

### Paquet

- pnpm épinglé par `packageManager`, lockfile gelé (`helloasso-webhooks`).
- Scripts `check`, `lint`, `test:unit` et `build` : ce sont les noms que lance la CI partagée (`shared-workflows`).
- Une seule version de Node 26, identique dans `.nvmrc` et le Dockerfile, vérifiée par un test.
- Aucune licence : `"license": "UNLICENSED"` et `"private": true` (`helloasso-webhooks`).

## 2. Architecture

Voir les ADR [0003](adr/0003-modules.md) (modules), [0004](adr/0004-i18n.md) (langues) et
[0006](adr/0006-discordjs.md) (discord.js).

- Un dossier par fonctionnalité. Deux modules ne s'importent jamais directement ; ESLint le vérifie.
- La logique métier n'importe pas discord.js.
- Un fichier par commande, bouton, menu ou formulaire.
- Les dépendances sont injectées par des fabriques `createX(config, deps)`, sans état global (`helloasso-webhooks`).
- Seul `wiring.ts` connaît la liste des modules (`helloasso-webhooks`).
- Zod valide la configuration au démarrage. Toutes les variables fautives sont listées, puis le processus s'arrête
  (`helloasso-webhooks`).
- Un bloc de configuration absent désactive le module ; un bloc à moitié rempli est une erreur (`helloasso-webhooks`).
- Les erreurs sont typées selon la conduite à tenir : `TransientError`, `DataError`, `ConfigError` (`helloasso-webhooks`).
- Le bot s'arrête proprement sur `SIGTERM` et `SIGINT`, avec un délai de grâce (`helloasso-webhooks`).
- Les commandes ne sont envoyées à Discord que si elles ont changé.
- Aucun texte visible par un membre n'est écrit dans le code. Le français est la langue par défaut.

## 3. Permissions Discord

Voir l'[ADR 0002](adr/0002-permissions-declarees.md).

### Ce que le bot peut faire

- Il part sans permission ; chaque fonctionnalité déclare les siennes et leur raison.
- Il n'a jamais `Administrator`.
- Il ne lit pas le contenu des messages, sauf si une fonctionnalité l'exige.
- Au démarrage, il contrôle que le rôle du bureau existe, que ses permissions sont là et qu'il n'a pas `Administrator`.
  L'ordre des rôles et les salons seront contrôlés avec le premier module qui en dépend.

### Ce que les membres peuvent faire

- Les rôles sont désignés par leur identifiant dans la configuration, jamais par leur nom.
- Les commandes du staff sont masquées par défaut. Les droits sont revérifiés à l'exécution, puis à chaque clic.
- Le bot refuse de distribuer un rôle qui porte une permission de modération ou d'administration (à écrire avec le
  premier module qui distribue des rôles : aucun ne le fait encore).
- Chaque message envoyé précise qui il a le droit de mentionner, par `allowed_mentions` (`rallly-crosspoll-notifier`).

## 4. Serveur et données

Voir les ADR [0005](adr/0005-supabase.md) (Supabase) et [0008](adr/0008-file-d-attente.md) (file d'attente).

- Une instance sert un seul serveur : celui de test en staging, celui de DaVinciBot en production.
- Tout ce qui vient d'un autre serveur ou d'un MP est ignoré. Sans serveur configuré, le bot ne démarre pas.
- L'application Discord n'est pas publique : ni lien d'installation, ni installation utilisateur.
- Les données sont dans Supabase, dans un schéma `roberto` privé (`helloasso-webhooks`).
- Staging et production n'utilisent ni la même base, ni la même application Discord.
- Chaque donnée personnelle stockée a une durée de conservation écrite. Celle du journal d'audit est traitée hors de ce dépôt.

## 5. Journaux

Voir l'[ADR 0007](adr/0007-journaux.md).

- Les journaux techniques sont en JSON sur la sortie standard, avec pino (`helloasso-webhooks`).
- Un nettoyeur maison ([`logger.ts`](../src/core/logger.ts)) masque les champs dont le nom désigne un secret et ne garde
  d'une erreur que son nom et son code.
- Un membre est désigné par son identifiant, jamais par son nom.
- Le contenu d'un message, d'un MP ou d'un formulaire n'est jamais journalisé.
- Des tests vérifient que ni le message d'une erreur ni un secret sous un nom connu n'atteint les journaux. Rien ne repère
  un nom ou un texte libre écrit à la main dans un champ ou une ligne : chaque module qui manipule du contenu devra avoir ce
  test.

## 6. Image et conteneur

Voir l'[ADR 0009](adr/0009-deploiement.md).

### Image

- Construction en étapes `base`, `deps-prod`, `build` et `runtime` (`helloasso-webhooks`).
- Base `trixie-slim`, correctifs Debian ciblés, npm et npx retirés (Node 26 ne livre plus corepack), caches purgés (`helloasso-webhooks`).
- Images de base épinglées par empreinte et suivies par Dependabot.
- `.hadolint.yaml`, `.dive-ci`, `.dockleignore` et `.checkov.yaml` à la racine (`helloasso-webhooks`).
- Aucun secret dans l'image (`helloasso-webhooks`).

### Conteneur

- Utilisateur non privilégié `1000` (`helloasso-webhooks`).
- Système de fichiers en lecture seule, `/tmp` en mémoire et non exécutable.
- Aucun privilège système, aucune élévation possible.
- Secrets lus dans des fichiers, jamais dans des variables d'environnement.
- Mémoire et nombre de processus limités.
- `/health` répond 200 si le bot est connecté à Discord, 503 sinon.

## 7. CI/CD

- Workflows partagés appelés par version : `ci`, `container`, `security-scan` et `deploy` (`shared-workflows`).
- Rien n'est publié avant hadolint, dive, dockle et Trivy (`shared-workflows`).
- Analyse de sécurité à chaque PR et chaque lundi (`helloasso-webhooks`).
- Dependabot hebdomadaire, versions mineures et correctifs groupés (`helloasso-webhooks`).
- Conventional Commits (`.github`).
- Branches `staging` et `main` ; la mise en production se déclenche à la main (`helloasso-webhooks`).
- Hébergement sur le VPS d'Helsinki, dans `/srv/roberto/<env>/` (`helloasso-webhooks`).

## 8. Tests

- Les tests sont dans `tests/`, qui reproduit l'arborescence de `src/` (`helloasso-webhooks`).
- 80 % de couverture minimale : lignes, branches, fonctions et instructions (`helloasso-webhooks`).
- Des parcours complets tournent sur un Discord simulé, sans réseau ni token.
- Chaque fonction est testée avec ses seules permissions déclarées.

## 9. Documentation

- Documentation et commentaires en français, identifiants en anglais (`helloasso-webhooks`).
- Tout est dans ce dépôt ; seul le guide des membres est aussi publié sur DocVB.
- Un document par lecteur : guide des membres, exploitation, contribution.
- Chaque choix d'architecture a son ADR, avec les options écartées.
- Dans un runbook, chaque étape a son critère de succès et son retour arrière.
- `.env.example` est commenté variable par variable (`helloasso-webhooks`).
- Toute exception de sécurité est datée, justifiée et expire (`cash`, `formation`).
- Ce dépôt est public : aucun détail d'infrastructure ou de sécurité tiré d'un dépôt privé.
