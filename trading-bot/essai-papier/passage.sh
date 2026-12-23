#!/usr/bin/env bash
# Un passage de l'essai en argent fictif : le bot (essai.yaml), les krachs
# éclairs (KRACH.md), la consigne des fonds en bourse (FONDS.md), la bourse
# (BOURSE.md), la fiche du match (MATCH.md), puis enregistrement de l'état dans
# git. À lancer une fois par jour, après la clôture de 0 h UTC.
# Un deuxième passage le même jour ne passe aucun ordre.
#
#   SIGNATURE="lignes de fin du message de commit" bash essai-papier/passage.sh
#
# Code de retour : 0 si tout va bien, celui de l'étape qui a échoué sinon,
# 3 si git empêche de lire ou d'enregistrer l'état.
set -uo pipefail
cd "$(dirname "$0")/.." || exit 3
. essai-papier/commun.sh
preparer

.venv/bin/python -m tradebot portfolio run --config essai-papier/essai.yaml --once
code=$?
echo "--- État du bot"
.venv/bin/python -m tradebot portfolio status --config essai-papier/essai.yaml
echo "--- Krachs éclairs"
.venv/bin/python -m tradebot.krach jour || code=$?
.venv/bin/python -m tradebot.krach bilan
echo "--- Fonds en bourse"
.venv/bin/python -m tradebot.fonds jour || code=$?
.venv/bin/python -m tradebot.fonds bilan
echo "--- Bourse"
.venv/bin/python -m tradebot.bourse jour || code=$?
echo "--- Match"
.venv/bin/python -m tradebot.match jour || code=$?
echo "--- Bourse, à côté du bot crypto"   # après le match, qui écrit la ligne du bot de ce soir
.venv/bin/python -m tradebot.bourse bilan

enregistrer "Essai papier : passage du $(date -u +%F)"
.venv/bin/python -m tradebot.suivi || true   # la page de suivi n'est qu'un affichage
exit "$code"
