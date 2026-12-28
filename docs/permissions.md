Fichier généré par `pnpm docs:permissions` : ne pas modifier à la main.

# Permissions Discord du bot

## Intents

### Guilds

Connaître le serveur, ses salons et ses rôles, et suivre leurs changements.

Il est toujours demandé par le client.

- tasks / compte : Lire les rôles du membre à associer.
- tasks / tableau : Lire la catégorie du salon et les droits du bureau et du bot.
- tasks / Créer une tâche : Remplacer les mentions du titre par les noms des salons et des rôles.
- tasks / tableaux : Retrouver les salons des tableaux.

## Permissions

### ViewChannel

Voir un salon et lire ce qui s'y passe.

- tasks / tableaux : Accéder au salon d'un tableau.

### SendMessages

Écrire des messages dans un salon.

- tasks / tableaux : Publier un tableau, et le republier si son message a été supprimé.

### EmbedLinks

Afficher des encadrés et des aperçus de liens dans ses messages.

- tasks / tableaux : Afficher la mise en forme du tableau.

## Lien d'invitation

Il demande `permissions=19456`.
