#!/usr/bin/env bash
# Un passage de l'essai en argent fictif (essai.yaml), puis enregistrement de
# son état dans git. À lancer une fois par jour, après la clôture de 0 h UTC.
# Un deuxième passage le même jour ne passe aucun ordre.
#
#   SIGNATURE="lignes de fin du message de commit" bash essai-papier/passage.sh
#
# Code de retour : 0 si tout va bien, celui du bot en cas d'erreur, 3 si git
# empêche de lire ou d'enregistrer l'état.
set -uo pipefail
cd "$(dirname "$0")/.." || exit 3
BRANCHE="${ESSAI_BRANCHE:-claude/great-ptolemy-4ig61b}"
ETAT=essai-papier/etat
arret() { echo "ESSAI ARRÊTÉ : $1" >&2; exit 3; }

grep -q '^mode: paper' essai-papier/essai.yaml || arret "essai.yaml n'est pas en mode papier."
[ -z "$(git status --porcelain --untracked-files=no)" ] || arret "des fichiers sont modifiés dans le dépôt."

# L'état le plus récent est celui de GitHub.
git fetch -q origin "$BRANCHE" || arret "GitHub injoignable."
if [ "$(git branch --show-current)" != "$BRANCHE" ]; then
  git checkout -q "$BRANCHE" 2>/dev/null || git checkout -q -b "$BRANCHE" FETCH_HEAD || arret "branche $BRANCHE introuvable."
fi
git merge -q --ff-only FETCH_HEAD || arret "la branche locale et celle de GitHub ont divergé."

if ! .venv/bin/python -c "import ccxt, pandas, yaml" 2>/dev/null; then
  { python3 -m venv .venv && .venv/bin/python -m pip install -q --disable-pip-version-check -r requirements.txt; } \
    || arret "installation des bibliothèques impossible."
fi

.venv/bin/python -m tradebot portfolio run --config essai-papier/essai.yaml --once
code=$?
echo "--- État"
.venv/bin/python -m tradebot portfolio status --config essai-papier/essai.yaml

if [ -d "$ETAT" ]; then
  git add -A -f -- "$ETAT" ":(exclude)$ETAT/*.lock" ":(exclude)$ETAT/*.log" ":(exclude)$ETAT/*.tmp"
  if ! git diff --cached --quiet; then
    git commit -q -m "Essai papier : passage du $(date -u +%F)" ${SIGNATURE:+-m "$SIGNATURE"} || arret "commit impossible."
  fi
fi
for attente in 2 4 8 16 0; do
  git push -q origin "$BRANCHE" && exit "$code"
  sleep "$attente"
done
arret "état non enregistré sur GitHub."
