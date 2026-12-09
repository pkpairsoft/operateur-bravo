# PKP Réunions 2.0 — Opérateur Bravo

Bot Discord qui enregistre la réunion hebdomadaire de l'association d'airsoft PKP, sans intervention humaine, et la dépose sur le Google Drive de l'asso.

**Le code est public, les enregistrements restent privés.** L'audio n'existe que sur la machine GitHub le temps de la réunion (effacée à la fin), puis il est envoyé directement dans un dossier Drive privé. Rien n'est publié sur GitHub et les journaux ne contiennent ni pseudo ni contenu.

## Déroulé

1. Chaque **mardi à 21h00** (heure de Paris), GitHub lance le bot.
2. Il attend qu'au moins **3 personnes** soient dans le vocal **réunion/débrief** (abandon à 23h00 si personne).
3. Il rejoint le vocal, passe en pseudo `🔴 Opérateur Bravo [REC]` et annonce **« Enregistrement de la réunion en cours »** dans le salon.
4. Il enregistre **une piste par personne**.
5. Il s'arrête quand le vocal est **vide depuis 2 minutes**, ou au plus tard à **0h30**.
6. Il dépose `reunion-AAAA-MM-JJ/` (`info.txt` + `1-Pseudo.ogg`, …) dans le dossier Drive. Le compte rendu Notion est ensuite fait par le traitement habituel du mercredi matin.

## Réglages (Settings → Secrets and variables → Actions → Secrets)

| Secret | Contenu |
|---|---|
| `DISCORD_BOT_TOKEN` | Jeton du bot (portail développeur Discord → Bot → Reset Token) |
| `DRIVE_UPLOAD_URL` | URL du relais Drive (Apps Script déployé en application Web, avec `?key=…`) |

## Relais Drive

`drive-relais.gs` est à coller dans un projet [Apps Script](https://script.google.com) appartenant au propriétaire du Drive (remplacer `KEY` et `PARENT_ID`), puis à déployer en **Application Web** (exécuter en tant que : moi, accès : tout le monde). Les fichiers appartiennent ainsi au propriétaire du Drive et restent privés.

## Bot Discord

- Intents : aucun intent privilégié nécessaire.
- Permissions : Voir les salons, Se connecter, Envoyer des messages, Changer le pseudo.

## Tester

Onglet **Actions** → **Opérateur Bravo** → **Run workflow** (mode test coché) : une seule personne suffit, enregistrement de 10 min maximum.

## Commande /rejoindre

Dans le salon texte du vocal, la commande `/rejoindre` lance le workflow Opérateur Bravo (équivalent de « Run workflow », mode test décoché). Elle passe par un petit relais gratuit Cloudflare (`discord-relay/worker.js`) qui ne voit aucun enregistrement. La commande est déclarée dans Discord par le workflow « Enregistrer les commandes Discord ».

## Consentement

Le bot annonce toujours l'enregistrement (message + pseudo `[REC]`). Toute personne présente dans le vocal est donc prévenue.

## Licence

MIT
