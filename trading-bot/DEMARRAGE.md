# Démarrer en papier en 15 minutes

Le mode **papier** lit les vrais prix de Kraken et simule les ordres :
aucun argent en jeu, aucune clé API. Le but : laisser le bot tourner seul
un à deux mois, puis juger sur pièces.

> **Encore plus simple** : connectez votre ordinateur à l'application
> Claude (application Claude pour ordinateur : Réglages, Claude Code,
> *Remote Control*). Claude pourra alors faire l'installation pour vous.

## Ce qu'il faut

* Une machine **allumée en permanence** et reliée à internet : mini-PC,
  Raspberry Pi (Raspberry Pi OS 64 bits), Mac ou PC sans mise en veille.
* **Python 3.10 ou plus récent** (s'il manque, l'installateur dit comment
  l'obtenir).
* Le projet : avec `git clone`, ou en ZIP depuis la page GitHub (bouton
  vert « Code », puis « Download ZIP »).

## Installer

`ADRESSE-DU-DEPOT` : l'adresse donnée par le bouton vert « Code ». Avec
le ZIP, décompressez-le dans votre dossier personnel et remplacez les
lignes `git clone` et `cd bot…` par un `cd` vers son dossier `trading-bot`.

**macOS, Linux, Raspberry Pi**, dans le Terminal :

```bash
cd ~
git clone ADRESSE-DU-DEPOT bot
cd bot/trading-bot
bash deploy/installer.sh
```

Sur Mac, gardez le projet hors de Documents, Bureau, Téléchargements et
iCloud Drive : macOS y interdit l'accès aux tâches planifiées.

**Windows**, dans PowerShell :

```powershell
cd $HOME
git clone ADRESSE-DU-DEPOT bot
cd bot\trading-bot
powershell -ExecutionPolicy Bypass -File deploy\installer.ps1
```

L'installateur vérifie Python, installe les bibliothèques dans `.venv`,
crée `config.yaml` en mode papier (sans jamais écraser le vôtre) et vérifie
la connexion à Kraken. Puis il demande « Programmer un passage toutes les
15 minutes ? » : répondez `o`. Le relancer ne crée jamais de doublon.

Options (sous Windows : `-Portefeuille`, `-Desinstaller`) :

* `--portefeuille` : trois bots, bitcoin, ether et solana (400 USD fictifs
  chacun), au lieu du bitcoin seul. Fichier `portefeuille.yaml`, commandes
  `portfolio status`, `portfolio check`…, dossier `state-portefeuille`
  ([détails](README.md#7-plusieurs-cryptos--le-portefeuille-de-bots)).
* `--desinstaller` : retirer le passage programmé.

Sous Windows, la tâche tourne tant que votre session est ouverte (écran
verrouillé compris).

## Vérifier que ça tourne

```bash
.venv/bin/python -m tradebot status --config config.yaml
tail -n 20 state/bot.log     # journal du bot
tail -n 20 state/cron.log    # sortie de chaque passage
cat state/trades.csv         # ordres simulés
```

Sous Windows : `.venv\Scripts\python.exe` au lieu de `.venv/bin/python`,
et `Get-Content state\bot.log -Tail 20`.

Le bot passe toutes les 15 minutes mais n'agit qu'une fois par jour, à la
clôture de la bougie journalière (minuit UTC). Des semaines sans ordre sont
normales : la stratégie attend une cassure (voir le
[README](README.md#la-stratégie-par-défaut--cassure-de-canal-de-donchian)).

## Recevoir un message Telegram chaque jour

1. Dans Telegram, écrivez `/newbot` à **@BotFather** et suivez ses
   questions. Il donne un **jeton** (`123456789:AAE…`), à garder secret.
2. Ouvrez votre nouveau bot, appuyez sur **Démarrer**, envoyez « bonjour ».
3. Ouvrez `https://api.telegram.org/botJETON/getUpdates` (avec votre
   jeton à la place de `JETON`) : le nombre après `"chat":{"id":` est
   votre **identifiant de discussion**.
4. Dans le dossier `trading-bot` :
   ```bash
   cp .env.example .env
   chmod 600 .env    # lisible par vous seul (pas sous Windows)
   nano .env         # Windows : notepad .env
   ```
   Remplissez `TELEGRAM_BOT_TOKEN=` (le jeton) et `TELEGRAM_CHAT_ID=`
   (l'identifiant). Ne mettez aucune clé API pour le papier.
5. Dans `config.yaml` (ou `portefeuille.yaml`), section `notify` :
   ```yaml
   notify:
     telegram: true
     heartbeat: true   # déjà réglé : un résumé par jour, même sans ordre
   ```

Le résumé arrive juste après minuit UTC : position, stop, gain ou perte, et
le prix du prochain achat ou de la prochaine vente
([exemple](README.md#le-résumé-quotidien-telegram-facultatif)). Si un
message contient une commande `python -m tradebot …`, lancez-la depuis le
dossier `trading-bot` avec `.venv/bin/python` à la place de `python`. Un
message qui échoue est signalé dans `state/bot.log`.

## Pendant un à deux mois de papier

* **Pas d'erreur** : `grep -E "WARNING|ERROR" state/bot.log` et
  `state/cron.log` ne montrent rien d'inquiétant.
* **Le bot passe chaque jour** : `status` montre la bougie d'hier comme
  « Dernière bougie traitée ».
* **Un stop après chaque achat** : `status` affiche la ligne « Stop ».
* **Les ordres sont ceux du backtest** : rejouez le vrai bot sur la même
  période et comparez `state-verif/trades.csv` à `state/trades.csv`,
  colonnes `candle` (même bougie) et `side` (même sens). Pour `--from`, la
  date de la 1ʳᵉ bougie de votre bot (2ᵉ ligne de `state/equity.csv`) :
  ```bash
  .venv/bin/python -m tradebot download --source ccxt \
      --symbol BTC/USD --out data/kraken-BTCUSD-1d.csv
  .venv/bin/python -m tradebot simulate --config config.yaml \
      --data data/kraken-BTCUSD-1d.csv --from AAAA-MM-JJ \
      --state-dir state-verif
  ```

## Et ensuite, le réel ?

Seulement si tout cela est propre. Suivez pas à pas la section
[« 6. Passage en réel »](README.md#6-passage-en-réel) du README : une **petite somme** que vous pouvez
perdre, une clé API **sans droit de retrait**, `state_dir: state-live`, et
un premier jour à vérifier sur le site de Kraken que l'ordre et le stop
apparaissent. L'installateur ne touche jamais au mode réel : avant de
programmer la ligne réelle de `deploy/cron.txt`, retirez son passage
papier (`--desinstaller`), qui relancerait `config.yaml` sans confirmation.
