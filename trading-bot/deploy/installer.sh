#!/usr/bin/env bash
# Installation du bot de trading en mode papier : Linux, Raspberry Pi OS, macOS.
#
#   bash deploy/installer.sh                  un bot (config.yaml)
#   bash deploy/installer.sh --portefeuille   un portefeuille de bots (portefeuille.yaml)
#   bash deploy/installer.sh --aide           les options
#
# Python 3.10 ou plus récent, environnement .venv et bibliothèques, copie du
# modèle de configuration (jamais d'écrasement), vérification en lecture seule,
# puis, après confirmation, un passage toutes les 15 minutes dans la crontab
# (la ligne de deploy/cron.txt). Jamais de sudo, de clé API ni de mode réel.
#
# Pour les tests : TRADEBOT_PYTHON (Python qui crée .venv), TRADEBOT_CRONTAB
# (commande crontab) et TRADEBOT_SYSTEME (à la place de « uname -s »).
# Compatible avec le bash 3.2 de macOS.

if [ -z "${BASH_VERSION:-}" ]; then
  echo "Erreur : lancez ce script avec bash : bash deploy/installer.sh" >&2
  exit 1
fi

set -euo pipefail

# Fin de chaque ligne de crontab ajoutée par ce script : c'est ainsi qu'il la
# retrouve, pour ne jamais la doubler et ne retirer qu'elle.
MARQUE="# tradebot-installer"

aide() {
  cat <<'FIN'
Installation du bot de trading en mode papier (Linux, Raspberry Pi OS, macOS).

Utilisation, depuis le dossier du projet :
  bash deploy/installer.sh [options]

Options :
  --portefeuille   portefeuille de bots (portefeuille.yaml, copié de
                   portefeuille.recommande.yaml ; commandes « portfolio »)
                   au lieu d'un seul bot (config.yaml)
  --oui            programmer le passage sans poser la question
  --sans-cron      tout installer, sans rien programmer
  --desinstaller   retirer de la crontab les seules lignes ajoutées par ce script
  --aide           cette aide

Le script ne programme qu'une ligne : avec --portefeuille, elle remplace
celle du bot seul, et inversement. Le relancer ne crée jamais de doublon.
FIN
}

info() { printf '%s\n' "$*"; }
erreur() { printf 'Erreur : %s\n' "$*" >&2; }
etape() { printf '\n[%s/5] %s\n' "$1" "$2"; }

PORTEFEUILLE=0
OUI=0
SANS_CRON=0
DESINSTALLER=0
for arg in "$@"; do
  case "$arg" in
    --portefeuille) PORTEFEUILLE=1 ;;
    --oui) OUI=1 ;;
    --sans-cron) SANS_CRON=1 ;;
    --desinstaller) DESINSTALLER=1 ;;
    -h | --aide | --help) aide; exit 0 ;;
    *) erreur "option inconnue « $arg » (voir bash deploy/installer.sh --aide)."; exit 2 ;;
  esac
done

# Dossier du projet : le parent du dossier de ce script, d'où qu'on le lance.
ICI=$(CDPATH='' cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
PROJET=$(dirname "$ICI")
if [ ! -f "$PROJET/requirements.txt" ] || [ ! -d "$PROJET/tradebot" ]; then
  erreur "dossier du projet introuvable autour de $ICI : lancez bash deploy/installer.sh depuis le dossier trading-bot."
  exit 1
fi
cd "$PROJET"

# Avec sudo, .venv, config.yaml et la crontab seraient ceux de root.
if [ -n "${SUDO_USER:-}" ] && [ "$(id -u)" = 0 ]; then
  erreur "ne lancez pas ce script avec sudo : il s'installe pour votre compte. Relancez : bash deploy/installer.sh${*:+ $*}"
  exit 1
fi

CRONTAB=${TRADEBOT_CRONTAB:-crontab}
SYSTEME=${TRADEBOT_SYSTEME:-$(uname -s)}
VENV_PY=.venv/bin/python

if [ "$PORTEFEUILLE" = 1 ]; then
  CONFIG=portefeuille.yaml
  MODELE=portefeuille.recommande.yaml
  ETAT=state-portefeuille
  STATUT="portfolio status --config $CONFIG"
  JOURNAL="$ETAT/portefeuille.log (tous les bots)"
  ORDRES="$ETAT/<crypto>/trades.csv"
  OPTION=" --portefeuille"
else
  CONFIG=config.yaml
  MODELE=config.example.yaml
  ETAT=state
  STATUT="status --config $CONFIG"
  JOURNAL="$ETAT/bot.log"
  ORDRES="$ETAT/trades.csv"
  OPTION=""
fi

TMP=$(mktemp -d "${TMPDIR:-/tmp}/tradebot-installer.XXXXXX")
trap 'rm -rf "$TMP"' EXIT

# Chemin entre apostrophes pour /bin/sh s'il contient autre chose que des
# caractères sans danger (espace, apostrophe, accent...).
cite() {
  case "$1" in
    *[!ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_./+-]*)
      printf "'%s'" "$(printf '%s' "$1" | sed "s/'/'\\\\''/g")" ;;
    *) printf '%s' "$1" ;;
  esac
}

# La ligne de deploy/cron.txt, avec le vrai chemin du projet et la marque.
ligne_cron() {
  local chemin
  chemin=$(cite "$PROJET")
  if [ "$PORTEFEUILLE" = 1 ]; then
    printf '*/15 * * * * cd %s && mkdir -p state-portefeuille && .venv/bin/python -m tradebot portfolio run --config portefeuille.yaml --once >> state-portefeuille/cron.log 2>&1 %s\n' "$chemin" "$MARQUE"
  else
    printf '*/15 * * * * cd %s && mkdir -p state && .venv/bin/python -m tradebot run --config config.yaml --once >> state/cron.log 2>&1 %s\n' "$chemin" "$MARQUE"
  fi
}

# Crontab actuelle dans $TMP/avant (vide s'il n'y en a pas encore). Toute
# autre erreur de lecture arrête tout : réécrire la crontab sans l'avoir lue
# effacerait les autres lignes.
lire_crontab() {
  if ! command -v "$CRONTAB" >/dev/null 2>&1; then
    erreur "commande crontab introuvable."
    info "  Debian, Ubuntu, Raspberry Pi OS : sudo apt install cron, puis relancez ce script."
    info "  Ou utilisez systemd : deploy/tradebot.service et deploy/tradebot.timer (voir leur en-tête)."
    return 1
  fi
  if "$CRONTAB" -l >"$TMP/avant" 2>"$TMP/erreur"; then
    return 0
  fi
  case "$(cat "$TMP/erreur")" in
    *"no crontab"* | *"No crontab"*) : >"$TMP/avant" ;;
    *)
      erreur "lecture de la crontab impossible : $(cat "$TMP/erreur")"
      info "  Rien n'a été modifié."
      return 1 ;;
  esac
}

# Copie $1 dans $2 sans les lignes de ce script ; RETIREES en donne le nombre.
# Signale les lignes du bot ajoutées à la main : elles feraient un second passage.
filtrer() {
  local ligne
  RETIREES=0
  : >"$2"
  while IFS= read -r ligne || [ -n "$ligne" ]; do
    case "$ligne" in
      *"$MARQUE"*) RETIREES=$((RETIREES + 1)) ;;
      *)
        printf '%s\n' "$ligne" >>"$2"
        case "$ligne" in
          \#*) ;;
          *"-m tradebot "*)
            info "  Attention : ligne du bot ajoutée à la main, laissée telle quelle :"
            info "    $ligne"
            info "  Retirez-la (crontab -e) si elle fait double emploi." ;;
        esac ;;
    esac
  done <"$1"
}

ecrire_crontab() {
  if ! "$CRONTAB" "$1"; then
    erreur "écriture de la crontab impossible (voir le message ci-dessus)."
    return 1
  fi
}

desinstaller() {
  info "Retrait du passage programmé par ce script (crontab)."
  lire_crontab || exit 1
  filtrer "$TMP/avant" "$TMP/apres"
  if [ "$RETIREES" = 0 ]; then
    info "Aucune ligne ajoutée par ce script dans la crontab : rien à retirer."
  else
    ecrire_crontab "$TMP/apres" || exit 1
    info "$RETIREES ligne(s) retirée(s) ; les autres lignes de la crontab sont intactes."
  fi
  if [ "$SYSTEME" = Darwin ]; then
    info "Si vous aviez installé launchd à la main : launchctl unload ~/Library/LaunchAgents/com.tradebot.plist"
  else
    info "Si vous aviez installé systemd à la main : systemctl --user disable --now tradebot.timer"
  fi
}

if [ "$DESINSTALLER" = 1 ]; then
  desinstaller
  exit 0
fi

info "Bot de trading : installation en mode papier (aucun argent en jeu) dans $PROJET"

# Avant les longues étapes : sous macOS, cron ne peut pas lire ces dossiers,
# et un .venv ne se déplace pas (il faudrait tout réinstaller).
if [ "$SANS_CRON" = 0 ] && [ "$SYSTEME" = Darwin ]; then
  case "$PROJET/" in
    "${HOME:-/nulle-part}/Documents/"* | "${HOME:-/nulle-part}/Desktop/"* | \
      "${HOME:-/nulle-part}/Downloads/"* | "${HOME:-/nulle-part}/Library/Mobile Documents/"*)
      erreur "macOS interdit aux tâches planifiées l'accès aux dossiers Documents, Bureau, Téléchargements et iCloud Drive."
      info "  Déplacez le projet dans votre dossier personnel (par exemple ~/trading-bot), puis relancez ce script depuis là."
      info "  Ou installez sans programmer : bash deploy/installer.sh$OPTION --sans-cron"
      exit 1 ;;
  esac
fi

etape 1 "Python 3.10 ou plus récent"
if [ -n "${TRADEBOT_PYTHON:-}" ]; then
  CANDIDATS=("$TRADEBOT_PYTHON")
else
  CANDIDATS=(python3 python3.14 python3.13 python3.12 python3.11 python3.10 python)
fi
PYTHON=""
TROP_ANCIEN=""
for c in "${CANDIDATS[@]}"; do
  command -v "$c" >/dev/null 2>&1 || continue
  if version=$("$c" -c 'import sys; print("%d.%d.%d" % sys.version_info[:3]); sys.exit(sys.version_info < (3, 10))' 2>/dev/null); then
    PYTHON=$c
    break
  fi
  if [ -n "$version" ] && [ -z "$TROP_ANCIEN" ]; then
    TROP_ANCIEN=" (trouvé : $c $version, trop ancien)"
  fi
done
if [ -z "$PYTHON" ]; then
  erreur "Python 3.10 ou plus récent introuvable$TROP_ANCIEN."
  if [ "$SYSTEME" = Darwin ]; then
    info "  macOS : installez-le depuis https://www.python.org/downloads/ (ou « brew install python »), puis relancez ce script."
  else
    info "  Debian, Ubuntu, Raspberry Pi OS : sudo apt install python3 python3-venv"
    info "  (Raspberry Pi OS « Bookworm » ou plus récent fournit Python 3.11.)"
    info "  Fedora : sudo dnf install python3"
    info "  Puis relancez ce script."
  fi
  exit 1
fi
info "    Python $version trouvé ($PYTHON)."

etape 2 "Environnement Python (.venv) et bibliothèques"
# Un .venv sans pip (création interrompue, paquet python3-venv absent) est repris.
if [ -x "$VENV_PY" ] && "$VENV_PY" -m pip --version >/dev/null 2>&1; then
  info "    .venv existe déjà."
else
  info "    Création de .venv..."
  if ! "$PYTHON" -m venv .venv; then
    erreur "création de .venv impossible (voir le message ci-dessus)."
    info "  Debian, Ubuntu, Raspberry Pi OS : sudo apt install python3-venv, puis relancez ce script."
    exit 1
  fi
fi
if ! "$VENV_PY" -c 'import sys; sys.exit(sys.version_info < (3, 10))'; then
  erreur "le dossier .venv existant utilise un Python trop ancien : supprimez-le (rm -rf .venv), puis relancez ce script."
  exit 1
fi
info "    Installation des bibliothèques (requirements.txt) : quelques minutes la première fois."
if ! "$VENV_PY" -m pip install --disable-pip-version-check -r requirements.txt; then
  erreur "installation des bibliothèques impossible (voir le message ci-dessus) : vérifiez l'accès à internet, puis relancez ce script."
  exit 1
fi

etape 3 "Configuration"
if [ -e "$CONFIG" ] || [ -L "$CONFIG" ]; then
  info "    $CONFIG existe déjà : gardé tel quel."
else
  cp "$MODELE" "$CONFIG"
  info "    $CONFIG créé à partir de $MODELE (mode papier)."
fi
# Le mode tel que le bot le lira (PyYAML du .venv : « mode : live »,
# « "mode": live », BOM...), et à défaut la ligne de texte.
mode_lu=$("$VENV_PY" -c 'import sys, yaml; d = yaml.safe_load(open(sys.argv[1], encoding="utf-8-sig")); print(d.get("mode") if isinstance(d, dict) else None)' "$CONFIG" 2>/dev/null) || mode_lu=""
if [ "$mode_lu" = live ] || grep -Eq "^mode:[[:space:]]*[\"']?live" "$CONFIG"; then
  erreur "$CONFIG est en mode réel (mode: live) : ce script n'installe que le mode papier."
  info "  Remettez mode: paper, ou suivez la section « Passage en réel » du README."
  exit 1
fi

etape 4 "Vérification en lecture seule (données publiques de Kraken, sans clé API)"
if [ "$PORTEFEUILLE" = 1 ]; then
  VERIF_OK=1
  "$VENV_PY" -m tradebot portfolio check --config "$CONFIG" || VERIF_OK=0
else
  VERIF_OK=1
  "$VENV_PY" -m tradebot check --config "$CONFIG" || VERIF_OK=0
fi
if [ "$VERIF_OK" = 0 ]; then
  erreur "la vérification a échoué (voir le message ci-dessus)."
  info "  Le plus souvent : pas d'accès à internet, ou l'API publique de Kraken injoignable"
  info "  (pare-feu, maintenance : https://status.kraken.com). Il faut joindre api.kraken.com."
  info "  Corrigez, puis relancez ce script. Rien n'a été programmé."
  exit 1
fi

etape 5 "Passage toutes les 15 minutes (crontab)"
PROGRAMME=0
if [ "$SANS_CRON" = 1 ]; then
  info "    Rien de programmé (--sans-cron)."
else
  case "$PROJET" in
    *%* | *"
"*)
      erreur "le chemin du projet contient « % » ou un retour à la ligne, que cron ne sait pas lire : renommez le dossier, puis relancez."
      exit 1 ;;
  esac
  LIGNE=$(ligne_cron)
  info "    Ligne à ajouter :"
  info "    $LIGNE"
  reponse=o
  if [ "$OUI" = 0 ]; then
    printf 'Programmer un passage toutes les 15 minutes ? [o/N] '
    reponse=""
    read -r reponse || true
  fi
  case "$reponse" in
    o | O | oui | Oui | OUI | y | Y | yes | Yes)
      lire_crontab || exit 1
      filtrer "$TMP/avant" "$TMP/apres"
      printf '%s\n' "$LIGNE" >>"$TMP/apres"
      if cmp -s "$TMP/avant" "$TMP/apres"; then
        info "    Déjà programmé : rien à changer."
      else
        if [ "$SYSTEME" = Darwin ]; then
          info "    Si macOS demande d'autoriser le Terminal à administrer l'ordinateur, acceptez : c'est pour la crontab."
        fi
        ecrire_crontab "$TMP/apres" || exit 1
        if [ "$RETIREES" = 0 ]; then
          info "    Programmé : un passage toutes les 15 minutes."
        else
          info "    Programmé : un passage toutes les 15 minutes (ancienne ligne de ce script remplacée)."
        fi
      fi
      PROGRAMME=1 ;;
    *) info "    Rien de programmé. Pour le faire plus tard : bash deploy/installer.sh$OPTION" ;;
  esac
fi

if [ "$SYSTEME" = Darwin ]; then
  info ""
  info "macOS, autre possibilité : launchd (deploy/com.tradebot.plist), qui rattrape un passage manqué"
  info "pendant la veille. Non installé par ce script ; à utiliser au lieu de cron, pas en plus :"
  info "  bash deploy/installer.sh --desinstaller"
  info "  mkdir -p $(cite "$PROJET/$ETAT") ~/Library/LaunchAgents"
  # Le chemin dans le XML du plist (&, <, >), puis dans le remplacement de sed (\, &, #).
  remplacement=$(printf '%s' "$PROJET" | sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g' -e 's/[\\&#]/\\&/g')
  info "  sed $(cite "s#/chemin/vers/trading-bot#$remplacement#g") $(cite "$PROJET/deploy/com.tradebot.plist") > ~/Library/LaunchAgents/com.tradebot.plist"
  if [ "$PORTEFEUILLE" = 1 ]; then
    info "  (portefeuille : modifiez ensuite ce fichier comme l'indique son en-tête)"
  fi
  info "  launchctl load ~/Library/LaunchAgents/com.tradebot.plist"
fi

info ""
info "C'est prêt, en mode papier. Pour suivre le bot, depuis $PROJET :"
info "  État :            .venv/bin/python -m tradebot $STATUT"
info "  Journal du bot :  $JOURNAL"
if [ "$PROGRAMME" = 1 ]; then
  info "  Chaque passage :  $ETAT/cron.log"
fi
info "  Ordres simulés :  $ORDRES"
info "Le bot agit une fois par jour, à la clôture de la bougie (minuit UTC). Guide : DEMARRAGE.md"
