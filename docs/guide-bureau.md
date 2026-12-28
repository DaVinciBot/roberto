# Roberto : le guide du bureau

Roberto note et suit les tâches du bureau depuis Discord. Les tâches restent dans **Notion** : ce que tu changes d'un côté se
voit de l'autre (compte une à deux minutes pour un changement fait dans Notion). Ses commandes sont réservées au rôle du
bureau.

## Avant de commencer : associer ton compte

`/compte associer membre:… notion:…` relie une personne du serveur à son compte Notion, à choisir dans la liste. N'importe
qui du bureau peut le faire, pour soi ou pour les autres. Sans ça, on ne peut pas te confier de tâche depuis Discord, et tu
n'as pas de rappels.

- La personne doit avoir le rôle du bureau.
- Quelqu'un qu'on vient d'ajouter dans Notion apparaît dans la liste **le lendemain**, ou après un redémarrage du bot.
- `/compte retirer membre:…` défait le lien et efface tes réglages de rappel personnels.

## Créer une tâche

**En une commande** : `/tache titre:Relancer le partenaire`. Seul le titre est obligatoire. Tu peux ajouter `assigne`,
`echeance`, `priorite` et `pole`. Sans `pole`, Roberto prend celui du tableau du salon où tu es.

**Depuis un message** : clic droit sur le message (sur mobile, appui long), « Applications », « Créer une tâche ». Un
formulaire s'ouvre avec la première ligne du message comme titre. Le lien du message est ajouté à la tâche, le reste du
message n'est pas copié.

**Depuis un tableau** : bouton « Nouvelle tâche ».

Pour ajouter plusieurs personnes (10 au plus), passe par « Modifier » ou par le formulaire. Une **description** se saisit
seulement dans le formulaire, donc depuis un message ou un tableau. **Après la création, elle ne se modifie plus depuis
Discord** : fais-le dans Notion.

### Les échéances comprises

| Tu écris                     | Roberto comprend                                        |
| ---------------------------- | ------------------------------------------------------- |
| `aujourd'hui`, `demain`      | le jour même, le lendemain                              |
| `lundi` … `dimanche`         | le prochain, jamais aujourd'hui                         |
| `15/01`                      | le prochain 15 janvier                                  |
| `15/01/2027` ou `2027-01-15` | cette date précise                                      |

Une date passée est refusée. L'heure est celle de Paris.

### Si ça ne marche pas

- **Roberto refuse** (date incomprise, personne sans compte associé…) : ta saisie est gardée 15 minutes, clique sur
  « Réessayer ».
- **Notion ne répond pas** : la tâche existe peut-être déjà. Regarde avec `/taches` ou dans Notion **avant** de cliquer sur
  « Réessayer », sinon tu risques de la créer deux fois.
- Après 15 minutes, ou si le bot a redémarré, la saisie est perdue.

## Suivre les tâches

- **Le tableau** d'un pôle est un message tenu à jour dans un salon, avec « Nouvelle tâche », « Ouvrir une tâche » et « Mes
  tâches ». Il montre 20 tâches au plus, les plus en retard d'abord. Épingle-le à la main.
- **`/taches`** : sans option, tes tâches ouvertes. Avec `pole`, `statut` ou `en-retard`, les tâches **de tout le monde**,
  non assignées comprises. Ajoute `personne` pour ne voir que les siennes (les tiennes si tu te choisis).

Une tâche sans pôle n'apparaît sur aucun tableau. Si elle t'est assignée, `/taches` la montre ; si elle n'est à personne,
cherche-la avec un filtre, par exemple `/taches statut:Pas commencée`.

Une page **supprimée dans Notion** peut rester visible ici jusqu'à la relecture complète, chaque jour après 4 h.

Pour installer ou retirer un tableau : `/tableau installer pole:… salon:…` et `/tableau retirer pole:…`. Le salon doit être
dans une catégorie autorisée et visible par le bureau.

## Changer une tâche

Ouvre sa fiche (par `/taches`, un tableau ou « Ouvrir » après la création) : boutons **En cours**, **En attente**,
**Terminée**, **Modifier**, **Annuler la tâche**, et le menu « Changer le statut » pour les dix statuts de Notion.

- **Tout le bureau peut choisir n'importe quel statut**, sur n'importe quelle tâche.
- « Modifier » change le titre, les personnes, l'échéance, la priorité et le pôle. Pas la description.
- « Annulée » **ne supprime rien**. « En cours » rouvre une tâche terminée ou annulée.
- Une tâche « Terminée » passe à « Archivée » **sept jours après**. Une tâche archivée se rouvre **dans Notion** seulement.
- Sous-tâches et tâches bloquantes se lisent dans la fiche et se changent dans Notion.
- **N'ajoute et ne renomme ni statut ni priorité dans Notion** : les tâches qui les portent disparaîtraient de Discord.
  Demande d'abord aux mainteneurs.

## Les rappels

**Ils sont coupés tant que le bureau ne les a pas activés** : `/rappels bureau actif:True`. Fais-le **tôt le matin**, une fois
les tâches triées : après 9 h, les rappels du jour partent dans la minute, à tout le monde, et un lundi avec toutes les
tâches en retard.

Une fois activés, par défaut : un message privé à 9 h, la veille et le jour de l'échéance, puis chaque lundi tant que la
tâche est en retard. Au plus **un rappel par jour** et par endroit, à l'heure choisie. Une tâche ajoutée ou redatée après
l'heure du rappel n'en a pas ce jour-là : elle suit les rappels des jours suivants (sauf si le bot
redémarre entre-temps : le rappel du jour peut alors partir). Quand quelqu'un d'autre te confie une
tâche depuis Discord, tu reçois aussi un message tout de suite.

Une tâche sans tableau est toujours rappelée en message privé. Si Notion est en panne, le rappel attend, puis part au bout
de deux heures environ avec l'heure des données.

- `/rappels moi` sans option montre tes réglages ; `/rappels bureau` sans option, ceux du bureau.
- Options : `actif`, `heure` (0 à 23), `avant` (par exemple `7,1,0`), `retard` (par exemple `lundi,jeudi`), `destination`
  (message privé, salon du pôle, les deux), `assignation`. `avant` et `retard` acceptent `jamais`.
- `/rappels moi reinitialiser:True` revient aux réglages du bureau ; `/rappels moi actif:False` coupe tout pour toi.
- **Messages privés fermés** : tu ne reçois rien en privé, et Roberto le signale une fois dans le salon du pôle, s'il a un
  tableau. Autorise les messages privés du serveur, ou choisis `destination:Salon du pôle`.

## Qui voit quoi

- **Un tableau est lisible par tous ceux qui voient son salon**, même hors du bureau. Pareil pour un rappel posté dans le
  salon d'un pôle. Ils montrent les titres, sans lien vers Notion. N'écris rien de sensible dans un titre.
- Les réponses aux commandes, aux boutons et aux formulaires sont **privées** : toi seul les vois.
- Les liens vers Notion ne sont que dans tes messages privés et tes réponses privées.

## Au lancement

Les tâches déjà « Terminée » dans Notion quand Roberto est installé seront **toutes archivées ensemble sept jours après**.
Avant l'installation, rouvre celles qui ne sont pas finies et range les autres.

## Si tu quittes le bureau

Sans le rôle du bureau, tu ne reçois plus de rappels, et **au bout de 30 jours** Roberto efface ton association, tes
réglages et l'historique de tes rappels. Tes tâches restent dans Notion.
