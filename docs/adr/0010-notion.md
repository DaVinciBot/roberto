# 0010 — Notion garde les tâches

**Statut :** Accepté, 23 décembre 2026

## Contexte

Le bureau a déjà une liste de tâches dans Notion, avec ses vues, sa timeline et ses sous-tâches. Elle est trop loin de Discord
pour y noter une tâche en discutant.

## Décision

- Notion est la seule source des tâches. Roberto les lit et les modifie par l'API.
- Supabase ne garde que ce que Notion ne sait pas : comptes associés, date de fin des tâches, tableaux, réglages et rappels envoyés.
- Les tâches ne sont copiées qu'en mémoire. Les titres et descriptions ne vont ni dans Supabase, ni dans les journaux.
- Roberto demande les changements à intervalle régulier. Aucune adresse n'est exposée pour les webhooks de Notion.
- L'intégration n'a accès qu'à la base des tâches et à celle des pôles, sans les adresses e-mail.
- Seul l'adaptateur connaît l'API de Notion ; le métier passe par une interface.

## Options écartées

- **Synchroniser Supabase et Notion dans les deux sens.** Chaque outil marcherait seul, mais il faudrait résoudre les conflits.
- **Remplacer Notion par Supabase.** Plus simple à terme, mais le bureau perdrait ses vues. L'interface laisse cette porte ouverte.

## Conséquences

- Si Notion est en panne, les tâches se lisent mais ne se modifient plus.
- Chaque membre du bureau doit être associé à son compte Notion.
- Renommer un champ ou un statut dans Notion peut arrêter le module : il le vérifie au démarrage et envoie une alerte.
- Notion affiche Roberto comme auteur de ses changements. Le journal d'audit garde la vraie personne.
