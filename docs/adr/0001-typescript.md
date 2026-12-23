# 0001 — TypeScript

**Statut :** Accepté, 23 décembre 2026

## Contexte

Les sites, `helloasso-webhooks` et les edge functions de DaVinciBot sont en TypeScript, et les types de la base sont publiés dans `@davincibot/database-types`.

## Décision

Roberto est écrit en TypeScript, avec l'outillage des services Node de l'association.

## Option écartée

**Python.** L'API n'est pas à jour et le bot n'aurait ni les types de la base, ni la CI partagée, qui lance des commandes pnpm.

## Conséquences

- La CI partagée `ci.yml` s'utilise sans modification.
- `@davincibot/database-types` est un paquet privé : l'installer demande un `NPM_TOKEN`, en local comme en CI.
