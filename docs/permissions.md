Fichier généré par `pnpm docs:permissions` : ne pas modifier à la main.

# Permissions Discord du bot

## Intents

En savoir plus : [Liste des intents et de leurs événements](https://docs.discord.com/developers/events/gateway#list-of-intents), [Guide des intents avec discord.js](https://discordjs.guide/legacy/popular-topics/intents).

### Guilds

Connaître le serveur, ses salons et ses rôles, et suivre leurs changements.

Il est toujours demandé par le client.

- tasks / compte : Lire les rôles du membre à associer.
- tasks / tableau : Lire la catégorie du salon et les droits du bureau et du bot.
- tasks / Créer une tâche : Remplacer les mentions du titre par les noms des salons et des rôles.
- tasks / tableaux : Retrouver les salons des tableaux.
- tasks / rappels : Retrouver les salons des pôles et les rôles d'une personne.
- tasks / menage : Vérifier qu'un compte associé a encore le rôle du bureau.

## Permissions

En savoir plus : [Liste et calcul des permissions](https://docs.discord.com/developers/topics/permissions), [Chaque réglage d'un salon, expliqué sans code](https://support.discord.com/hc/en-us/articles/10543994968087-Channel-Permissions-Settings-101).

### ViewChannel

Voir un salon et lire ce qui s'y passe.

- tasks / tableaux : Accéder au salon d'un tableau.
- tasks / rappels : Accéder au salon d'un pôle pour y rappeler des tâches.

### SendMessages

Écrire des messages dans un salon.

- tasks / tableaux : Publier un tableau, et le republier si son message a été supprimé.
- tasks / rappels : Envoyer un rappel, ou signaler des messages privés fermés, dans ce salon.

### EmbedLinks

Afficher des encadrés et des aperçus de liens dans ses messages.

- tasks / tableaux : Afficher la mise en forme du tableau.
- tasks / rappels : Afficher la mise en forme des rappels.

## Lien d'invitation

Il demande `permissions=19456`.
