# Base de données partagée (Supabase)

Sans cette étape, l'application fonctionne déjà : chaque personne voit les mosquées
d'OpenStreetMap et **ses propres** lieux, enregistrés sur son téléphone. Cette étape active le
partage : un lieu ajouté par une personne devient visible par toutes les autres.

Comptez une quinzaine de minutes. L'offre gratuite de Supabase suffit pour démarrer.

## 1. Créer le projet

1. Créez un compte sur [supabase.com](https://supabase.com) puis un **nouveau projet**
   (choisissez la région la plus proche de vos utilisateurs).
2. Ouvrez **SQL Editor**, collez tout le contenu de
   [`migrations/20261111000000_init.sql`](migrations/20261111000000_init.sql), puis **Run**.
   Le script peut être relancé sans risque après une mise à jour.

## 2. Autoriser les contributions anonymes

L'application ne demande ni courriel ni mot de passe. À la première contribution, elle crée un
compte **anonyme** (un simple identifiant technique), ce qui permet d'empêcher les abus.

Dans le tableau de bord : **Authentication → Sign In / Providers → Allow anonymous sign-ins**
(activer).

> Ne mettez pas de CAPTCHA sur les connexions anonymes pour l'instant : l'application ne sait
> pas encore l'afficher, les contributions échoueraient. Gardez les limites de fréquence par
> défaut de Supabase.

## 3. Relier l'application

Dans **Project Settings → API** (ou « API Keys »), relevez :

- l'adresse du projet (`https://xxxx.supabase.co`) ;
- la clé **publique** : « publishable » (`sb_publishable_…`) ou, sur un ancien projet, « anon ».

Copiez `.env.example` en `.env` à la racine de `ou-prier/` et remplissez :

```
EXPO_PUBLIC_SUPABASE_URL=https://xxxx.supabase.co
EXPO_PUBLIC_SUPABASE_KEY=sb_publishable_xxxxxxxx
```

Relancez l'application (`npx expo start --clear`). Dans **Réglages → Mes données**, « Partage
des lieux » doit maintenant indiquer **Communauté**.

**Ne mettez jamais la clé « secret » / « service_role » dans l'application** : elle donne tous
les droits sur la base.

## Comment la sécurité est assurée

- Les trois tables sont **privées** : aucun client ne peut les lire ni les modifier directement.
- Tout passe par quelques fonctions de la base, qui vérifient qui appelle.
- L'identifiant de l'auteur d'un lieu ne sort jamais de la base : l'application sait seulement
  si un lieu est « le mien ».
- Lire la carte ne crée aucun compte ; seul le fait de contribuer en crée un, anonyme.
- Limites par personne et par jour : 10 lieux, 60 confirmations, 20 signalements.
- Un lieu est masqué automatiquement dès que **3 personnes différentes** le signalent, ou
  **immédiatement** si le signalement vient du responsable du lieu (« ne souhaite pas y
  figurer »). L'auteur ne peut ni confirmer ni signaler son propre lieu ; il voit son lieu
  masqué dans « Mes lieux », avec la mention « Masqué », et peut le corriger ou le supprimer.
- Un même lieu ne peut pas être ajouté deux fois : même nom (sans tenir compte des
  majuscules, des accents ni de la ponctuation) à moins de 40 mètres environ.

Ces règles sont vérifiées de deux façons, sur un vrai PostgreSQL (version 15 ou plus récente
installée localement : `initdb`, `pg_ctl`, `psql`) :

```bash
npm run test:db          # 101 contrôles des règles de sécurité, fonction par fonction
npm run e2e:community    # 30 contrôles : l'application pilotée dans des navigateurs, à plusieurs
```

Le second imite la couche HTTP de Supabase (`e2e/supabase-emulator.mjs`) devant la vraie
base : il prouve que l'application et les fonctions de la base se comprennent, pas que votre
projet Supabase est bien réglé. **Le premier essai sur votre projet reste à faire** (voir la
fin de ce guide).

## Modérer (vous êtes l'administrateur)

Tout se fait dans **SQL Editor**. Les trois valeurs de la colonne `moderation` :
`unreviewed` (par défaut), `approved` (vérifié : les signalements ne le masquent plus),
`removed` (retiré définitivement de la carte).

```sql
-- Signalements récents, avec le lieu concerné
select r.created_at, r.reason, r.comment, p.id, p.name, p.status, p.moderation
from place_reports r join places p on p.id = r.place_id
order by r.created_at desc limit 50;

-- Lieux actuellement masqués
select id, name, category, report_count, moderation, created_at
from places where status = 'hidden' order by created_at desc;

-- Vous avez vérifié un lieu : il reste affiché quoi qu'il arrive
update places set moderation = 'approved' where id = 'IDENTIFIANT-DU-LIEU';

-- Retirer un lieu de la carte (demande d'un responsable, contenu abusif…)
update places set moderation = 'removed' where id = 'IDENTIFIANT-DU-LIEU';

-- Annuler votre décision et revenir au fonctionnement automatique
update places set moderation = 'unreviewed' where id = 'IDENTIFIANT-DU-LIEU';

-- Les personnes qui contribuent le plus aujourd'hui (identifiants anonymes)
select created_by, count(*) from places
where created_at > now() - interval '24 hours' group by 1 order by 2 desc;
```

Consultez les signalements régulièrement, surtout les demandes de retrait : un commerce qui
demande à disparaître de la carte doit être retiré sans discussion.

## Premier essai sur votre projet

À faire une fois, avant d'inviter qui que ce soit :

1. Ouvrez l'application sur un premier téléphone (ou navigateur) et ajoutez un lieu. Dans
   Supabase, **Table Editor → places** doit montrer la ligne, et **Authentication → Users**
   un utilisateur anonyme.
2. Ouvrez l'application sur un second appareil : le lieu doit apparaître avec la mention
   « Nouveau · non vérifié ». Appuyez sur « J'ai prié ici » : le compteur passe à 1 sur les
   deux appareils (après réouverture de la fiche).
3. Sur le second appareil, signalez le lieu : il disparaît de sa carte, pas de la vôtre.
4. Dans **Réglages → Effacer mes données**, vérifiez que l'utilisateur anonyme disparaît de
   **Authentication → Users**.

Si l'étape 1 échoue avec « Service momentanément indisponible », soit le fichier SQL n'a pas
été exécuté en entier (partie 1 de ce guide), soit les connexions anonymes ne sont pas
activées (partie 2).

## À savoir avant de publier

- **Mise en veille** : sur l'offre gratuite, Supabase met en pause un projet resté sans
  activité pendant plusieurs jours (une semaine au moment d'écrire ces lignes — à vérifier
  dans leur documentation). Tant que l'application est utilisée, cela n'arrive pas.
- **Sauvegardes** : l'offre gratuite n'inclut pas de sauvegardes restaurables à la demande.
  Exportez régulièrement la table `places` (Table Editor → Export CSV).
- **Données personnelles** : la base contient des identifiants anonymes et, comme tout
  service web, Supabase voit les adresses IP. Mentionnez-le dans votre politique de
  confidentialité, avec la région d'hébergement choisie.
