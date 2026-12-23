# 0008 — Une file d'attente à la place des webhooks

**Statut :** Accepté, 23 décembre 2026. Le format de la table sera fixé avec la première fonctionnalité qui l'utilise.

## Contexte

Plusieurs services publient aujourd'hui sur Discord, chacun avec son webhook. Roberto doit les remplacer.

## Décision

Les services écrivent une ligne dans une table du schéma `roberto`. Roberto la lit et publie le message.

- Une ligne porte un **type** (`formation.recap`, `signalement`…), ses données et une clé qui empêche les doublons.
- Le service ne choisit ni le salon, ni les mentions, ni la mise en forme. Roberto les associe au type.
- Roberto valide les données avec Zod. Une ligne invalide est mise de côté et déclenche une alerte.
- Un échec passager est réessayé avec un délai croissant. Après plusieurs échecs, la ligne est mise de côté avec une alerte.
- Roberto interroge la table toutes les quelques secondes.

**Exception : le webhook d'erreurs reste.** Les alertes techniques ne doivent dépendre ni de Roberto, ni de la file.

## Options écartées

- **Une API HTTP sur Roberto.** Elle serait exposée à Internet, et chaque service devrait gérer les pannes du bot.
- **Garder les webhooks.** Chaque service garde son secret et sa mise en forme, sans boutons ni suivi.

## Conséquences

- Un message en attente survit à un arrêt de Roberto.
- Si Roberto s'arrête juste après une publication, le message peut partir deux fois. Mieux vaut un doublon qu'une perte.
- Chaque webhook est remplacé un par un, et retiré seulement une fois son remplaçant vérifié.
- Un service qui n'utilise pas Supabase devra recevoir un accès limité à l'ajout dans la file.
- La durée de conservation des lignes publiées se décide par type, car certaines contiennent du texte écrit par un membre.
