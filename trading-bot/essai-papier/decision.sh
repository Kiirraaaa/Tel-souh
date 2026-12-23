#!/usr/bin/env bash
# Les deux choix du jour de l'IA (règles : MATCH.md), après passage.sh.
#
#   SIGNATURE="..." bash essai-papier/decision.sh avis --btc 0 --eth 0
#     (d'après la fiche seule, AVANT de lire les nouvelles)
#   SIGNATURE="..." bash essai-papier/decision.sh decider --btc 0 --eth 0 \
#     --proba-btc 0.5 --proba-eth 0.5 --raison "..." --source https://... --source https://...
#
# En cas de panne, relancez la même commande : ce qui est déjà au journal est
# repris tel quel. Code de retour : 0, 2 (erreur du match) ou 3 (git).
set -uo pipefail
cd "$(dirname "$0")/.." || exit 3
. essai-papier/commun.sh
case "${1:-}" in
  avis) message="Match : choix de l'IA sans nouvelles du $(date -u +%F)" ;;
  decider) message="Match : décision de l'IA du $(date -u +%F)" ;;
  *) arret "il faut « avis » ou « decider »." ;;
esac
preparer

.venv/bin/python -m tradebot.match "$@"
code=$?
if [ "$1" = decider ]; then
  echo "--- Comptes"
  .venv/bin/python -m tradebot.match bilan
fi
enregistrer "$message"   # même après une erreur : le journal ne doit jamais se perdre
[ "$1" = avis ] || .venv/bin/python -m tradebot.suivi || true   # la page de suivi n'est qu'un affichage
exit "$code"
