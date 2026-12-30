# Conception de la v1 : gestion des tâches

**Statut :** Accepté, 23 décembre 2026

## 1. But

Le bureau suit ses tâches dans Notion, loin de Discord où il discute. Des tâches sont donc oubliées ou jamais notées.

Roberto permet d'**ajouter une tâche en pleine discussion**, puis **rappelle les échéances**. Notion reste la source des
tâches et la vue d'ensemble.

### Dans la v1

- Créer une tâche par commande ou depuis un message, la modifier, changer son statut, l'annuler.
- Un tableau par pôle, tenu à jour dans un salon.
- Des rappels réglables par le bureau et par chacun.
- Le socle : configuration, permissions déclarées, journaux, langues, tests, image, déploiement.

### Hors de la v1

- Assigner une tâche à un rôle.
- Modifier les sous-tâches et les dépendances : elles se lisent dans Discord et se changent dans Notion.
- Tâches récurrentes, commentaires, file d'attente entre services, indisponibilités et toutes les autres idées de `TODO.md`.

### Ce qui serait un échec

- Noter une tâche demande plus d'effort que d'écrire un message.
- Les rappels sont si nombreux que tout le monde les coupe.
- Un titre de tâche ou un message se retrouve dans les journaux.
- Discord et Notion affichent deux versions différentes d'une tâche.

## 2. Approches étudiées

- **A. Notion garde les tâches — choisie.** Une seule version, vues conservées, aucune migration. En contrepartie, Roberto
  dépend de Notion.
- **B. Synchronisation dans les deux sens.** Chaque outil marche seul, mais il faut résoudre les conflits.
- **C. Supabase remplace Notion.** Plus simple à terme, mais le bureau perd ses vues, sa timeline et ses sous-tâches.

Voir l'[ADR 0010](../../adr/0010-notion.md). Pour l'affichage, un tableau par pôle a été préféré à un forum et à une catégorie
de salons par liste : il demande moins de permissions et ne crée aucun salon.

## 3. Accès

| Action                                                                   | Qui              |
| ------------------------------------------------------------------------ | ---------------- |
| Voir, créer et modifier toute tâche, la passer à n'importe quel statut   | `DVBureau`       |
| Installer un tableau, associer un compte, changer les réglages du bureau | `DVBureau`       |
| Changer ses propres rappels                                              | chacun, pour soi |

- Les rôles sont désignés par leur identifiant. Le droit est revérifié à chaque commande, clic et formulaire.
- Ces règles valent dans Discord. Notion garde ses propres droits.

## 4. Utilisation

### Créer

`/tache titre:Relancer le partenaire` suffit. Options : `assigne`, `echeance`, `priorite`, `pole`.

- Le pôle est celui du tableau installé dans le salon. S'il n'y en a pas, la confirmation propose de le choisir, sans
  l'imposer.
- L'échéance accepte `demain`, `vendredi`, `15/01` ou `2027-01-15`. La date comprise est affichée pendant la
  saisie de la commande, et dans la confirmation pour le formulaire, qui crée la tâche sans étape de plus. Une date
  sans année désigne la prochaine à venir ; une date passée est refusée. Le fuseau est Europe/Paris.
- Sans assigné, la tâche reste non assignée. D'autres personnes s'ajoutent ensuite avec « Modifier ».
- La confirmation est privée, avec « Ouvrir » et « Modifier ».

**Clic droit sur un message → « Créer une tâche »** ouvre un formulaire : titre, description, assignés, échéance, priorité. Le
titre est prérempli avec la première ligne du message. Le lien du message est ajouté à la page Notion. Le reste du message
n'est pas copié.

### Suivre

```text
💰 Trésorerie : 3 tâches ouvertes
🔴 Relancer le partenaire     @Alice    ven. 9 janv.
🟡 Préparer le budget         @Bob      en cours
⚪ Trier les factures         non assignée
[Nouvelle tâche]  [Ouvrir une tâche]  [Mes tâches]
```

- `/tableau installer` et `/tableau retirer` gèrent les tableaux. Un pôle a un seul tableau et un salon un seul pôle.
- Le salon doit être dans l'une des catégories autorisées : Bureau, Partenariats, Communication, Events, Projets, Formations,
  Numérique. `DVBureau` doit le voir ; sinon Roberto refuse.
- **Un tableau est lisible par tous ceux qui voient son salon**, même hors du bureau. Roberto l'indique à l'installation. Ses
  boutons ne répondent qu'au bureau.
- Tri : en retard, puis par échéance, puis par priorité. Au-delà de 20 tâches, le tableau indique combien restent.
- Une tâche de deux pôles apparaît sur les deux tableaux. Une tâche sans pôle n'apparaît que dans `/taches`.
- Le tableau ne mentionne personne au sens de Discord : aucune notification. L'épingler se fait à la main.
- S'il est supprimé, Roberto le republie à la mise à jour suivante. Si le salon n'existe plus, le tableau est retiré.

`/taches` montre en privé, sans option, ses propres tâches ouvertes. Options : `personne`, `pole`, `statut`, `en-retard`.
Avec `pole`, `statut` ou `en-retard`, ce sont les tâches de tout le monde, non assignées comprises ; `personne` limite
toujours à cette personne.

### Agir sur une tâche

La fiche privée montre tous les champs, la description, les sous-tâches, les tâches bloquantes et le lien Notion. Boutons :
**En cours**, **En attente**, **Terminée**, **Modifier**, **Annuler la tâche**. Un menu « Changer le statut » donne accès aux dix
statuts.

- Les dix statuts de Notion se lisent et se choisissent dans Discord, sous le même nom :
  - à faire : « Pas commencée » (statut de départ), « En pause » ;
  - en cours : « Rediger », « Bloquée », « En attente », « En cours », « En validation » ;
  - finie : « Terminée », « Annulée », « Archivée ».
- Tout le bureau peut choisir n'importe quel statut, y compris « Annulée » et « Archivée ».
- Un tableau montre toutes les tâches qui ne sont pas dans le groupe « finie ».
- « Modifier » change le titre, les assignés, l'échéance, la priorité et le pôle. **La description n'est plus modifiable depuis
  Discord après la création** : la page Notion peut contenir des images ou des tableaux que Discord effacerait.
- Une sous-tâche est une tâche comme les autres : tableau, rappels, boutons. Seul son lien avec la tâche parente se change
  uniquement dans Notion.
- « Annuler la tâche », comme « Annulée » dans le menu, demande une confirmation et passe le statut à « Annulée ». Rien n'est supprimé.
- « En cours » rouvre une tâche terminée ou annulée. Une tâche archivée se rouvre dans Notion.
- Sept jours après être passée à « Terminée », la tâche passe à « Archivée ». Le délai part du moment où Roberto voit le
  changement ; pour une tâche déjà terminée à l'installation, les sept jours partent de sa première lecture. Une tâche
  annulée n'est pas archivée.

### Associer les comptes

`/compte associer` relie un membre Discord à un membre Notion, choisi dans une liste. N'importe qui du bureau peut le faire pour
un autre, ce qui permet de tout préparer avant le lancement. Un compte de chaque côté, au plus. `/compte retirer` défait le lien.
Cette association manuelle est provisoire : elle sera revue avec la liaison entre comptes Discord et profils du site.

Assigner une personne sans compte associé est refusé, avec la commande à lancer. La saisie n'est pas perdue. Un assigné Notion
non associé est affiché par son nom Notion et ne reçoit pas de rappel.

## 5. Rappels

Un seul message par personne, par jour et par destination, qui regroupe ses tâches.

| Réglage                    | Par défaut                        |
| -------------------------- | --------------------------------- |
| Activé                     | non, jusqu'au lancement           |
| Heure                      | 9 h                               |
| Avant l'échéance           | la veille et le jour même         |
| En retard                  | chaque lundi                      |
| Destination                | message privé                     |
| Prévenir d'une assignation | oui, une fois les rappels activés |

- `/rappels bureau` change les réglages communs, `/rappels moi` les remplace pour soi ou coupe tout. Un réglage personnel non
  rempli suit celui du bureau.
- Destinations : message privé, salon du pôle, les deux. Dans un salon, seuls les assignés concernés sont mentionnés. Une tâche
  sans tableau est rappelée en message privé. Une tâche de deux pôles n'est rappelée que dans le salon du premier.
- Être assigné par quelqu'un d'autre depuis Discord envoie un message privé immédiat. Rien ne part tant que les
  rappels du bureau sont désactivés, pour ne pas inonder le bureau pendant le grand tri.
- Les rappels continuent dans tous les statuts à faire ou en cours, y compris « En pause », « Bloquée » et « En attente ». Ils
  s'arrêtent quand la tâche est terminée, annulée, archivée ou mise à la corbeille dans Notion. Sans échéance, pas de rappel.
- Seul un membre qui a encore `DVBureau` reçoit des rappels. Roberto le vérifie avant l'envoi.
- Après une panne, le rappel du jour part au redémarrage s'il n'a pas été envoyé. Ceux des jours précédents sont abandonnés.
- Si les messages privés sont fermés, Roberto le signale une fois dans le salon du pôle, sans titre de tâche.
- Un message de rappel n'a pas de boutons d'action : Roberto ignore tout ce qui vient d'un message privé. En message privé,
  il contient les liens vers Notion ; dans un salon, aucun.

## 6. Notion

- Une intégration interne, limitée à la base des tâches et à celle des pôles. Droits : lire, ajouter et modifier le contenu ;
  lire les membres sans leur adresse e-mail.
- Correspondance : `Nom`, `Status`, `Assignés`, `Deadline`, `Priorité`, `Project`, `Parent-task`, `Sub-tasks`, `Blocked by`. La
  description est le corps de la page.
- Priorités : Urgente 🟣, Haute 🔴, Moyenne 🟡, Basse 🟢, aucune ⚪.
- Une échéance Notion peut avoir une heure ou une date de fin : Roberto les conserve quand il change le jour de début. Si la
  nouvelle date dépasse la fin, la fin est retirée. Une période est en retard après sa date de fin.
- Au démarrage, Roberto vérifie que ces champs et les statuts et priorités utilisés existent. Sinon le module ne démarre pas et une
  alerte nomme ce qui manque.
- Roberto garde les tâches non archivées **en mémoire seulement**. Trois mécanismes les tiennent à jour :
  - une action faite dans Discord actualise aussitôt les tableaux concernés ;
  - une modification faite dans Notion est récupérée chaque minute, puis les tableaux concernés sont actualisés ;
  - une relecture complète, chaque nuit et au démarrage, retire les pages mises à la corbeille dans Notion, que la lecture par
    minute ne voit pas. Avant tout envoi de rappel, Roberto vérifie que la tâche existe encore.
- Pas de webhook Notion : il faudrait exposer une adresse de plus sur Internet.
- Une modification n'envoie que les champs changés. En cas de changement simultané, le dernier gagne.
- Si Notion est en panne, la lecture continue avec l'heure des données. Une écriture échoue avec un message clair ; une création
  n'est jamais relancée seule, pour éviter un doublon.

## 7. Données

Dans le schéma `roberto` de Supabase :

| Donnée           | Contenu                                       | Conservation                                  |
| ---------------- | --------------------------------------------- | --------------------------------------------- |
| Comptes associés | identifiant Discord, identifiant Notion       | jusqu'à 30 jours après la perte de `DVBureau` |
| Suivi des tâches | identifiant de page, date de fin              | jusqu'à l'archivage                           |
| Tableaux         | pôle, salon, message                          | jusqu'au retrait                              |
| Réglages         | bureau et personnels                          | comme le compte associé                       |
| Rappels envoyés  | personne, jour, destination, résultat         | 30 jours                                      |
| Audit et alertes | voir l'[ADR 0007](../../adr/0007-journaux.md) | voir l'ADR                                    |

- Les titres et descriptions ne sont écrits ni dans Supabase, ni dans les journaux.
- Vont dans l'audit : création, champs modifiés (leur nom, pas leur valeur), changement de statut, annulation, association de
  comptes, tableaux et réglages. Une modification faite dans Notion n'y figure pas.
- Notion voit Roberto comme auteur de ses changements ; l'audit garde la vraie personne.

## 8. Permissions Discord

| Permission     | Pourquoi                                    |
| -------------- | ------------------------------------------- |
| `ViewChannel`  | Accéder au salon d'un tableau.              |
| `SendMessages` | Publier le tableau et les rappels de salon. |
| `EmbedLinks`   | Afficher la mise en forme du tableau.       |

- Seul intent : `Guilds`, pour connaître les salons et les rôles. Ni lecture des messages, ni liste des membres.
- La commande sur un message ne donne accès qu'à ce message.
- Les réponses privées et les messages privés ne demandent aucune permission de salon.
- Un salon privé doit être ouvert à Roberto à la main. `/tableau installer` dit quelle permission manque.

## 9. Structure

```text
src/
├── adapters/notion/     client Notion, seul fichier qui connaît son API
└── modules/tasks/
    ├── commands/        tache, taches, tableau, compte, rappels, créer depuis un message
    ├── interactions/    boutons, menus et formulaires
    ├── jobs/            lecture de Notion, rappels, archivage, nettoyage
    ├── service.ts       règles : droits, tri, échéances, rappels
    ├── repository.ts    données Supabase
    └── locales/
```

- `service.ts` se découpe par sujet dès qu'il approche 300 lignes.
- Les règles ne connaissent ni Discord, ni Notion : une interface `TaskStore` les sépare. Passer un jour à l'approche C
  reviendrait à en écrire une autre version.
- L'heure est injectée, pour tester les rappels sans attendre.

## 10. Tests

- Règles testées sans réseau : droits, dates, tri, choix des rappels, archivage, passage à l'heure d'été.
- Parcours complets avec un Discord et un Notion simulés, chacun avec les seules permissions déclarées.
- Pannes : Notion indisponible, messages privés fermés, tableau supprimé, redémarrage pendant l'envoi des rappels.
- Un test échoue si un titre, une description ou un nom atteint les journaux.

## 11. Mise en service

1. Staging : serveur Discord de test, base Supabase de développement, copie de la base Notion avec des tâches fictives et une
   intégration distincte.
2. Production, rappels désactivés : association des comptes et installation des tableaux.
3. Grand tri par le bureau, avec `/taches en-retard`.
4. Activation des rappels avec `/rappels bureau`.

**Réussi si**, un mois après, le bureau crée ses tâches depuis Discord et n'a pas coupé les rappels.

## 12. À vérifier pendant la réalisation

- `EmbedLinks` est bien nécessaire aux messages mis en forme d'un bot.
- L'API Notion renvoie bien tous les membres du bureau.
- Une modification faite dans Notion est vue en moins de deux minutes.

## 13. Laissé au réalisateur

Textes exacts, mise en page des fiches, noms des tables et des fichiers, pagination, délais de relance en lecture.
