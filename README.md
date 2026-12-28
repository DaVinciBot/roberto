# Roberto

Le bot Discord de l'association DaVinciBot.

> **En préparation.** Le socle est écrit, mais pas encore déployé, et aucune fonctionnalité n'existe. L'avancement est
> dans [`TODO.md`](TODO.md).

## À quoi il sert

La première version aidera le bureau à gérer ses tâches sans quitter Discord :

- **noter une tâche en discutant**, avec `/tache` ou par un clic droit sur un message ;
- **suivre les tâches de chaque pôle** sur un tableau tenu à jour dans un salon ;
- **recevoir des rappels** avant les échéances et en cas de retard, réglables par chacun.

Les tâches resteront dans Notion : Roberto les lira et les modifiera, sans en garder de copie durable.

D'autres fonctionnalités suivront, comme les indisponibilités ou les notifications du site.

## Données et sécurité

- **Un seul serveur.** Roberto ignore tout ce qui vient d'un autre serveur ou d'un message privé.
- **Permissions minimales.** Chaque fonction déclare les autorisations Discord qu'elle utilise et leur raison. Roberto n'est jamais
  administrateur.
- **Pas de lecture des conversations.** Il ne verra que le message sur lequel on choisit « Créer une tâche ».
- **Journaux sans contenu.** Ni message, ni nom, ni titre de tâche n'y est écrit.

Un problème de sécurité ne se signale pas dans une issue publique : contactez directement un membre du pôle numérique.

## Technique

TypeScript, Node.js 26, discord.js et Supabase, dans une image Docker. L'API Notion viendra avec les tâches.

Chaque fonctionnalité est un module indépendant, avec ses commandes, ses permissions et ses textes. Voir
l'[ADR 0003](docs/adr/0003-modules.md).

## Documentation

- [Contribuer](CONTRIBUTING.md) : installer, lancer, ajouter un module
- [Exploitation](docs/exploitation.md) : déployer, changer un secret, réagir à une alerte
- [Règles du projet](docs/regles.md) : code, architecture, sécurité, livraison
- [Décisions d'architecture](docs/adr/README.md) : ce qui a été choisi, et pourquoi
- [Conception de la v1](docs/superpowers/specs/2026-12-23-gestion-des-taches-design.md) : la gestion des tâches en détail
- Plan de réalisation : [le socle](docs/superpowers/plans/2026-12-23-1-socle.md), puis
  [les tâches](docs/superpowers/plans/2026-12-23-2-taches.md)

## Contribuer

Lire d'abord les [règles du projet](docs/regles.md), puis suivre le [guide de contribution](CONTRIBUTING.md).

## Licence

Aucune licence n'est accordée : le code est visible, mais tous les droits sont réservés.
