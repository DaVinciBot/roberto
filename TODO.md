# TODO

## 1. Cadrage

- [x] Règles du projet : [`docs/regles.md`](docs/regles.md)
- [x] ADR 0001 à 0010 : [`docs/adr/`](docs/adr/README.md)
- [ ] Mainteneurs, `CODEOWNERS` et propriétaire de l'application Discord : remis à plus tard

## 2. Fonctionnalités — en cours

- [x] Lister les fonctionnalités et choisir celles de la v1 : la gestion des tâches, pour le bureau uniquement
- [x] Définir le périmètre de la gestion des tâches, les rappels et le lien avec Notion
- [x] Rédiger la [conception de la v1](docs/superpowers/specs/2026-12-23-gestion-des-taches-design.md)
- [x] Faire valider la conception
- [x] Rédiger le plan de réalisation : [socle](docs/superpowers/plans/2026-12-23-1-socle.md), puis [tâches](docs/superpowers/plans/2026-12-23-2-taches.md)
- [x] Faire valider le plan

## 3. Socle

- [x] Outillage, CI partagée
- [x] Configuration validée, journaux, erreurs, arrêt propre
- [x] Un seul serveur servi, refus de tout le reste
- [x] Déclaration des permissions, `docs/permissions.md` généré, contrôle au démarrage
- [x] Textes et langues
- [x] Alertes et journal d'audit (l'audit sera branché avec le premier module qui l'utilise)
- [x] Image, `/health`, compose durci
- [x] Guide de [contribution](CONTRIBUTING.md) et [runbook](docs/exploitation.md)

### À faire à la main

Le détail est dans [`docs/exploitation.md`](docs/exploitation.md).

- [ ] Essayer le bot sur un serveur de test : démarrage, `/health`, arrêt, alerte
- [ ] PR dans `Supabased` : schéma `roberto`, droits, types
- [ ] Publier les types, puis les utiliser à la place de `src/adapters/supabase/database.ts`
- [ ] PR vers `staging` : CI, conteneur et analyse au vert
- [ ] GitHub : secrets, environnements, branche `staging`, protection des branches, accès à l'image
- [ ] Sous-domaines, règles Caddy et réglage de `journald` sur le VPS
- [ ] Applications Discord de staging et de production
- [ ] Premier déploiement, puis contrôle de ce que Watchtower conserve
- [ ] Provoquer une alerte en staging
- [ ] [Vérifications restantes](docs/exploitation.md#ce-qui-reste-à-vérifier)

## 4. Modules

### v1

- [ ] Gestion des tâches, reliée à Notion
  - Un tableau par pôle : un message tenu à jour dans un salon existant
  - Réservée au rôle `DVBureau`, qui voit toutes les tâches et peut toutes les modifier et les terminer
  - Tout le bureau peut annuler ou archiver ; rien n'est supprimé
  - Plusieurs assignés possibles, pas de rôle assigné
  - Seul le titre est obligatoire
  - Archivage 7 jours après la fin
  - Rappels réglables par le bureau et par chacun, activés après un grand tri des tâches en retard

### Après la v1, sans ordre

- [ ] File d'attente des messages (ADR 0008), avec le premier service qui écrit à Roberto
- [ ] Indisponibilités : prévenir l'auteur d'un message qui mentionne une personne indisponible, directement ou par un rôle, sans lire le contenu des messages
- [ ] Message privé à tous les membres, à un rôle ou à une liste
- [ ] Notifications du site en message privé (formations, commandes, etc.)
- [ ] Recensement et remplacement des webhooks, sauf celui des erreurs, et des récupérations de données (inscriptions au WEI, API diverses)
- [ ] Salons vocaux dynamiques
- [ ] API des membres reliée à Discord
- [ ] Chaîne de recrutement du secrétariat entre le site, Discord et les registres
- [ ] Choix des pôles à l'arrivée d'un membre

## 5. Liaison avec le site

- [ ] Remplacer `service_role` par un accès limité
- [ ] Revoir les prérequis de sécurité et d'environnement, suivis dans `Supabased`
- [ ] Lien entre compte Discord et profil, qui remplacera l'association manuelle des comptes Notion
- [ ] Source des droits : rôles Discord ou permissions du site
