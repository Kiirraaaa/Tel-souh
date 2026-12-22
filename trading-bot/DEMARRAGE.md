# Démarrer en papier en 15 minutes

Le mode **papier** lit les vrais prix de Kraken et simule les ordres :
aucun argent en jeu, aucune clé API. Le but : un à deux mois sans accroc.
C'est trop court pour savoir s'il gagne (environ 3 allers-retours par an).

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
Si la page GitHub ne montre pas de dossier `trading-bot`, choisissez-y
d'abord la branche `claude/great-ptolemy-4ig61b` et, avec git, ajoutez
`-b claude/great-ptolemy-4ig61b` après `git clone`.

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

* `--portefeuille` : deux bots, bitcoin et ether (500 USD fictifs chacun),
  au lieu du bitcoin seul ; dans les tests, l'ether a nettement aidé à
  5 départs sur 6 (pour 2019 : à peu près égal).
  Fichier `portefeuille.yaml`, dossier `state-portefeuille`
  ([détails](README.md#7-plusieurs-cryptos--le-portefeuille-de-bots)).
* `--desinstaller` : retirer le passage programmé.

Sous Windows, la tâche tourne tant que votre session est ouverte (écran
verrouillé compris).

## Vérifier que ça tourne

Attendez le premier passage (15 minutes au plus), puis :

```bash
.venv/bin/python -m tradebot status --config config.yaml
tail -n 20 state/bot.log
tail -n 20 state/cron.log
cat state/trades.csv
```

Dans l'ordre : l'état, le journal du bot, la sortie de chaque passage et les
ordres simulés (`trades.csv` n'existe qu'après le premier ordre).

Avec `--portefeuille` :

```bash
.venv/bin/python -m tradebot portfolio status --config portefeuille.yaml
tail -n 20 state-portefeuille/portefeuille.log
```

`trades.csv` et `equity.csv` sont alors dans un dossier par crypto
(`state-portefeuille/btc-usd/`, `state-portefeuille/eth-usd/`).

Sous Windows : `.venv\Scripts\python.exe` au lieu de `.venv/bin/python`,
et `Get-Content state\bot.log -Tail 20 -Encoding UTF8` (pas de `cron.log`).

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
   chmod 600 .env
   nano .env
   ```
   (`chmod` : fichier lisible par vous seul. Sous Windows, pas de `chmod`, et
   `notepad .env` au lieu de `nano .env`.)
   Remplissez `TELEGRAM_BOT_TOKEN=` (le jeton) et `TELEGRAM_CHAT_ID=`
   (l'identifiant). Ne mettez aucune clé API pour le papier.
5. Dans `config.yaml` (ou `portefeuille.yaml`), section `notify` :
   ```yaml
   notify:
     telegram: true
     heartbeat: true
   ```
   `heartbeat` est déjà réglé : un résumé par jour, même sans ordre. Après
   toute modification du fichier, vérifiez-le : une faute de frappe arrête le
   bot (vous recevrez alors une alerte Telegram).
   ```bash
   .venv/bin/python -m tradebot check --config config.yaml
   ```
   (Avec `--portefeuille` : `portfolio check --config portefeuille.yaml`.)

Le résumé arrive juste après minuit UTC : position, stop, gain ou perte, et
le prix qui déclencherait le prochain achat ou la sortie
([exemple](README.md#le-résumé-quotidien-telegram-facultatif)). Quand un
message ou le README donne une commande `python -m tradebot …`, lancez-la
depuis le dossier `trading-bot` avec `.venv/bin/python` à la place de
`python`. Un message qui échoue est signalé dans `state/bot.log` (avec
`--portefeuille` : `state-portefeuille/portefeuille.log`).

## Pendant un à deux mois de papier

* **Pas d'erreur** : `grep -E "WARNING|ERROR" state/bot.log` et
  `state/cron.log` ne montrent rien d'inquiétant (avec `--portefeuille` :
  `state-portefeuille/portefeuille.log` et `state-portefeuille/cron.log`).
* **Le bot passe chaque jour** : `status` montre la bougie d'hier comme
  « Dernière bougie traitée ».
* **Au moins un achat, et son stop** (`status` : ligne « Stop »). Avec le
  bitcoin seul, environ 4 périodes de deux mois sur 10 n'en ont pas :
  prolongez.
* **Les ordres sont ceux du backtest** : rejouez le vrai bot sur la même
  période et comparez `state-verif/trades.csv` à `state/trades.csv`,
  colonnes `candle` (même bougie) et `side` (même sens). Pour `--from`, la
  date de la 1ʳᵉ bougie de votre bot (colonne `candle`,
  2ᵉ ligne de `state/equity.csv`). Un ordre de la nuit dernière n'apparaît
  dans le rejeu que le lendemain :
  ```bash
  .venv/bin/python -m tradebot download --source ccxt --symbol BTC/USD --out data/kraken-BTCUSD-1d.csv
  .venv/bin/python -m tradebot simulate --config config.yaml --data data/kraken-BTCUSD-1d.csv --from AAAA-MM-JJ --state-dir state-verif
  ```
  Avec `--portefeuille`, une crypto à la fois :
  ```bash
  .venv/bin/python -m tradebot download --source ccxt --symbol ETH/USD --out data/kraken-ETHUSD-1d.csv
  .venv/bin/python -m tradebot simulate --config config.example.yaml --capital 500 --symbol ETH/USD --data data/kraken-ETHUSD-1d.csv --from AAAA-MM-JJ --state-dir state-verif-eth
  ```
* Sous Windows, à la place de `grep` :
  `Select-String -Path state\bot.log -Pattern "WARNING|ERROR"` (avec
  `-Portefeuille` : `state-portefeuille\portefeuille.log`).

## Et ensuite, le réel ?

Seulement si tout cela est propre. Suivez pas à pas la section
[« 6. Passage en réel »](README.md#6-passage-en-réel) du README : une **petite somme** que vous pouvez
perdre, une clé API **sans droit de retrait**, `state_dir: state-live`, et,
au premier achat (parfois des semaines après), une vérification sur le site
de Kraken : l'ordre et le stop doivent y apparaître.

**Avant d'écrire `mode: live`**, retirez le passage programmé par
l'installateur (`bash deploy/installer.sh --desinstaller` ; Windows :
`powershell -ExecutionPolicy Bypass -File deploy\installer.ps1 -Desinstaller`) :
il relit la même configuration et pourrait passer de vrais ordres avant vos
vérifications.
