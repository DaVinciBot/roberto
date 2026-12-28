# 0003 — Un dossier par fonctionnalité

**Statut :** Accepté, 23 décembre 2026

## Contexte

Roberto va grandir fonctionnalité par fonctionnalité. Le code doit rester lisible quand il y en aura quinze, et retirer une
fonctionnalité doit retirer aussi ses permissions.

## Décision

```text
src/
├── main.ts              démarrage et arrêt
├── wiring.ts            seule liste des modules actifs
├── core/                configuration, erreurs, journaux, permissions, i18n
├── discord/             client, routage des interactions, envoi des commandes
├── adapters/            Supabase et autres services externes
└── modules/
    └── <nom>/
        ├── index.ts         déclaration du module
        ├── commands/        un fichier par commande
        ├── interactions/    buttons/, menus/, modals/ : un fichier par élément
        ├── events/          écouteurs d'événements
        ├── jobs/            tâches planifiées
        ├── service.ts       logique métier, sans discord.js
        ├── repository.ts    lecture et écriture des données du module
        └── locales/         fr.json, en.json
tests/                   même arborescence que src/
```

Un module ne crée que les dossiers dont il a besoin.

- `core/` ne dépend de rien d'autre. `modules/` dépend de `core/`, de `discord/` et des interfaces des adaptateurs.
- Un module n'importe jamais un autre module. Ce qui sert à deux modules descend dans `core/` ou passe par une interface.
- ESLint vérifie ces frontières, ainsi que les limites de 300 lignes par fichier et 60 par fonction.

## Options écartées

- **Un découpage par type à la racine** (`commands/`, `interactions/`, `services/`). C'est clair pour un petit bot, mais une
  fonctionnalité se retrouve éclatée dans quatre dossiers. L'idée d'un fichier par interaction est conservée, à l'intérieur
  du module.
- **Un paquet npm par module.** Les frontières seraient plus fortes, mais c'est trop lourd pour un seul service.

## Conséquences

- Ajouter une fonctionnalité, c'est ajouter un dossier et une ligne dans `wiring.ts`.
- Les tests du métier n'ont pas besoin de Discord.
- Un module dont le démarrage échoue pour une raison passagère réessaie seul, sans arrêter les autres : son `start` doit
  pouvoir être rappelé sans rien doubler.
