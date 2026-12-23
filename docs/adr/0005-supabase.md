# 0005 — Supabase dès le départ, dans un schéma privé

**Statut :** Accepté, 23 décembre 2026. L'accès par `service_role` est provisoire.

## Contexte

Roberto sera relié au site, dont les données sont dans Supabase. Le schéma de la base appartient au dépôt `Supabased`.

## Décision

- Les tables de Roberto vivent dans un schéma `roberto`, fermé à `anon` et `authenticated`.
- Leurs migrations sont proposées par PR dans `Supabased`, jamais depuis ce dépôt.
- La même PR expose le schéma à l'API Supabase, sans quoi le client ne le voit pas, et l'ajoute à la génération de types
  avec son changeset. Roberto consomme ces types par `@davincibot/database-types`.
- Le bot se connecte avec la clé `service_role` pour l'instant.
- Staging et production utilisent deux projets Supabase distincts. Le développement se fait sur une base locale.

## Limiter la portée de `service_role`

Cette clé contourne la RLS et ouvre toute la base, pas seulement le schéma `roberto`. En attendant mieux :

- un seul fichier crée le client, fixé sur le schéma `roberto` ;
- les modules reçoivent leur `repository`, jamais le client ;
- la clé n'apparaît ni dans les journaux, ni dans l'image ;
- `service_role` ne reçoit sur chaque table que les droits utiles.

Ces mesures évitent les erreurs du code. Elles ne protègent pas la base si la clé est volée.

## Options écartées

- **SQLite, puis Supabase.** Le bot serait autonome, mais il faudrait migrer les données plus tard.
- **Un rôle Postgres limité dès maintenant.** C'est la cible. Le choix est remis à plus tard pour démarrer simplement.

## Conséquences

- Une fonctionnalité qui stocke des données demande deux PR, celle de `Supabased` en premier.
- Si Supabase est indisponible, les fonctions qui en dépendent répondent par une erreur claire ; les autres continuent.
- L'accès est à revoir avant que Roberto lise une donnée du site.
