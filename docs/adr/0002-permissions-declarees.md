# 0002 — Chaque fonction déclare et explique ses permissions Discord

**Statut :** Accepté, 23 décembre 2026

## Contexte

Il faut savoir, pour chaque fonction, quelles autorisations Discord elle utilise. Il faut aussi que chaque autorisation
demandée par le bot dise pourquoi elle est là et ce qu'elle permet.

Écrites à la main à plusieurs endroits, avec une invitation réduite à un entier illisible, ces informations divergent : rien
n'oblige la documentation à suivre le code.

## Décision

La déclaration est du code, à côté de la fonction, et tout le reste en est dérivé.

```ts
export const clear = defineCommand({
 name: 'clear',
 description: 'Supprime les derniers messages du salon',
 access: { anyOf: ['bureau'] },
 botPermissions: {
  ViewChannel: 'Accéder au salon où la commande est lancée.',
  ReadMessageHistory: 'Retrouver les derniers messages à supprimer.',
  ManageMessages: "Supprimer des messages écrits par d'autres membres."
 },
 intents: {},
 execute: clearMessages
});
```

- Une raison vide est une erreur. Une permission inconnue de Discord ne compile pas.
- Un catalogue central explique une fois ce que chaque permission et chaque intent **permet** ; la fonction explique
  **pourquoi** elle en a besoin.
- `Administrator` est refusé.
- La même forme vaut pour les écouteurs d'événements et les tâches planifiées.

En sont dérivés :

1. l'entier du lien d'invitation et la liste des intents, qui sont l'union des modules actifs ;
2. `docs/permissions.md`, généré ; la CI échoue s'il n'est pas à jour ;
3. le contrôle au démarrage, qui signale par serveur la permission manquante et les fonctions touchées ;
4. le contrôle avant exécution, qui répond clairement au lieu de laisser Discord renvoyer une erreur 403.

## Option écartée

**Des commentaires au-dessus de chaque fonction.** C'est plus simple, mais rien ne les vérifie et ils ne servent ni à
l'invitation ni au contrôle au démarrage.

## Conséquences

- Retirer un module réduit automatiquement ce que le bot demande.
- Limite : la déclaration ne prouve pas que le code n'utilise rien d'autre. Un oubli se voit dans les tests ou par une
  erreur 403, pas à la compilation. Les tests d'une fonction tournent donc avec ses seules permissions déclarées.
