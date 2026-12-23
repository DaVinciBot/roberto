# 0009 — Déploiement et durcissement du conteneur

**Statut :** Accepté, 23 décembre 2026

## Contexte

Le workflow partagé `deploy.yml` met à jour le conteneur, puis attend qu'une URL réponde 200. Un bot n'expose aucun port par
défaut. Il détient aussi un token Discord et une clé Supabase, et partage sa machine avec les sites de l'association.

## Décision

### Environnements

- `staging` : branche `staging`, serveur Discord de test, base Supabase de développement. Déployé à chaque push.
- `prod` : branche `main`, serveur DaVinciBot, base de production. Déployé à la main depuis GitHub Actions.

### Sonde de vie

- Le bot sert `/health` : 200 s'il est connecté à Discord, 503 sinon, sans autre information.
- Caddy n'expose que `/health` ; tout autre chemin répond 404.
- Le `HEALTHCHECK` de l'image utilise la même adresse.

### Durcissement

1. **Lecture seule** (`read_only: true`) : le code et l'image ne peuvent pas être modifiés pendant l'exécution.
2. **`/tmp` en mémoire** (`noexec`, `nosuid`, `nodev`, taille limitée) : le seul dossier inscriptible n'exécute rien.
3. **Aucun privilège système** (`cap_drop: ALL`) : les pouvoirs découpés de root sont tous retirés.
4. **Pas d'élévation** (`no-new-privileges`) : un binaire comme `su` ne permet pas de devenir root.
5. **Images de base épinglées par empreinte** (`@sha256`) : la base ne change que par une PR de Dependabot.
6. **Secrets dans des fichiers** : le token et la clé Supabase n'apparaissent ni dans l'environnement, ni dans
   `docker inspect`. Les fichiers appartiennent à l'utilisateur `1000`, en lecture seule.
7. **Limites** : 512 Mo de mémoire et 100 processus, à ajuster après mesure.

## Options écartées

- **Déployer à la main.** Il faut une session SSH à chaque version, et rien ne signale un bot en panne.
- **Rendre `health_url` facultative dans le workflow partagé.** La CI pourrait être verte avec un bot arrêté.

## Conséquences

- Il faut un sous-domaine et une règle Caddy par environnement.
- Pendant une panne de Discord, un déploiement échoue même si le bot est sain.
- Le bot n'écrit rien sur disque.
- À vérifier au premier déploiement de staging : Watchtower recrée le conteneur en gardant les sept mesures.
