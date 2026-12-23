# 0006 — discord.js sans framework

**Statut :** Accepté, 23 décembre 2026

## Contexte

Roberto a besoin d'enregistrer ses commandes, de router les interactions et de contrôler les droits. Un framework comme
Sapphire fournit ces fonctions ; l'[ADR 0002](0002-permissions-declarees.md) demande une déclaration propre au projet.

## Décision

Roberto utilise discord.js directement. Le dossier `discord/` contient un petit noyau maison :

- l'enregistrement des commandes, envoyé à Discord seulement s'il a changé ;
- le routage des commandes, boutons, menus et formulaires ;
- le contrôle des permissions du bot et des droits du membre avant chaque exécution ;
- une réponse claire au membre en cas d'erreur.

## Option écartée

**Sapphire.** Il fait gagner du code au départ. Mais sa déclaration de commandes s'ajouterait à la nôtre, son conteneur global
s'accorde mal avec l'injection de dépendances, et c'est une dépendance de plus à suivre à chaque version de discord.js.

## Conséquences

- Le noyau est à écrire, à tester et à maintenir.
- Une version majeure de discord.js ne touche que `discord/` et les fichiers d'interaction, pas la logique métier.
