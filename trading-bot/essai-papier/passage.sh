#!/usr/bin/env bash
# Un passage de l'essai en argent fictif : le bot (essai.yaml), puis la fiche
# du match (MATCH.md), puis enregistrement de l'état dans git. À lancer une
# fois par jour, après la clôture de 0 h UTC. Un deuxième passage le même jour
# ne passe aucun ordre.
#
#   SIGNATURE="lignes de fin du message de commit" bash essai-papier/passage.sh
#
# Code de retour : 0 si tout va bien, celui du bot ou du match en cas d'erreur,
# 3 si git empêche de lire ou d'enregistrer l'état.
set -uo pipefail
cd "$(dirname "$0")/.." || exit 3
. essai-papier/commun.sh
preparer

.venv/bin/python -m tradebot portfolio run --config essai-papier/essai.yaml --once
code=$?
echo "--- État du bot"
.venv/bin/python -m tradebot portfolio status --config essai-papier/essai.yaml
echo "--- Match"
.venv/bin/python -m tradebot.match jour || code=$?

enregistrer "Essai papier : passage du $(date -u +%F)"
exit "$code"
