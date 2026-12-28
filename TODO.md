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
- [x] Alertes et journal d'audit (l'audit est branché avec les tâches)
- [x] Image, `/health`, compose durci
- [x] Guide de [contribution](CONTRIBUTING.md) et [runbook](docs/exploitation.md)

### À faire à la main

Le détail est dans [`docs/exploitation.md`](docs/exploitation.md).

- [ ] Essayer le bot sur un serveur de test : démarrage, `/health`, arrêt, alerte
- [x] PR dans `Supabased` : schéma `roberto`, droits, types
- [x] Publier les types, puis les utiliser dans `src/adapters/supabase/database.ts`
- [ ] PR vers `staging` : CI, conteneur et analyse au vert
- [ ] GitHub : secrets, environnements, branche `staging`, protection des branches, accès à l'image
- [ ] Sous-domaines, règles Caddy et réglage de `journald` sur le VPS
- [ ] Applications Discord de staging et de production
- [ ] Premier déploiement, puis contrôle de ce que Watchtower conserve
- [ ] Provoquer une alerte en staging
- [ ] [Vérifications restantes](docs/exploitation.md#ce-qui-reste-à-vérifier)
- [ ] PR dans `Supabased` : tables des tâches, puis leurs types publiés à la place des types provisoires
- [ ] Intégrations Notion, identifiants des bases et `secrets/notion_token`
- [ ] Staging : [vérifier les tâches](docs/exploitation.md#staging-les-tâches)
- [ ] Production : [premier lancement](docs/exploitation.md#premier-lancement) avec le bureau

## 4. Modules

### v1

- [x] Gestion des tâches, reliée à Notion : écrite ([guide du bureau](docs/guide-bureau.md))
- [ ] La mettre en service (section 3)
- [ ] Revoir `/taches` : sans `personne`, une tâche sans assigné ni pôle n'apparaît nulle part dans Discord
- [ ] Alerter quand Notion refuse les lectures en marche (jeton révoqué, champ renommé)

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
