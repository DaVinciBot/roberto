# 0007 — Trois journaux séparés

**Statut :** Accepté, 23 décembre 2026

## Contexte

Réparer une panne, prévenir les mainteneurs et savoir qui a fait quoi sont trois besoins différents. Ils n'ont ni les mêmes
lecteurs, ni la même durée, ni les mêmes données.

## Décision

### Journal technique : comprendre une panne

- Contenu : démarrage, erreurs, durées, identifiants Discord.
- Lieu : sortie standard en JSON, envoyée par Docker à `journald`.
- Durée : 90 jours.
- Lecteurs : les mainteneurs, en SSH.

### Alertes : prévenir qu'il faut agir

- Contenu : ce qui a échoué, où, et l'identifiant à chercher dans le journal technique. Aucune donnée personnelle.
- Lieu : un salon Discord privé, par le webhook d'erreurs, et une ligne dans Supabase.
- Lecteurs : les mainteneurs.

### Audit : savoir qui a fait quoi

- Contenu : auteur, action, cible, date et résultat de chaque action sensible.
- Lieu : une table du schéma `roberto`, où le bot peut lire et ajouter, mais ni modifier ni supprimer.
- Durée : pas de limite pour l'instant. Le sujet est traité hors de ce dépôt.
- Lecteurs : le bureau et les mainteneurs.

Les alertes passent par un webhook et non par la connexion du bot : elles partent même s'il est déconnecté de Discord. Si
Supabase est en panne, l'alerte part quand même sur Discord.

Toute panne alerte dès le premier échec, même passagère : une fois par source et par sorte d'erreur, puis de nouveau à la
panne suivante et chaque jour tant qu'elle dure, car une alerte peut se perdre. Une création ou un changement de
tâche sans réponse alerte à chaque échec : rien ne dit quand l'action remarcherait. Dans tous les cas, au plus une alerte
toutes les 15 minutes par source et par sorte.

Chaque fonctionnalité dit lesquelles de ses actions vont dans l'audit.

## Options écartées

- **Un seul journal pour tout.** Il faudrait choisir entre le garder trop longtemps ou effacer l'audit trop tôt.
- **Les journaux par défaut de Docker.** Ils disparaissent à chaque mise à jour, qui recrée le conteneur.

## Conséquences

- La durée de 90 jours se règle dans `journald`, sur le VPS. Ce réglage vaut pour toute la machine : à vérifier avant de le
  changer.
- Le droit de modifier ou de supprimer une ligne d'audit est retiré à `service_role` dans la migration.
