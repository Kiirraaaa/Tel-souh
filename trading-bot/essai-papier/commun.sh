# Fonctions de passage.sh et decision.sh (à charger avec « . », depuis trading-bot/).
BRANCHE="${ESSAI_BRANCHE:-claude/great-ptolemy-4ig61b}"
SUIVI="essai-papier/etat essai-papier/match essai-papier/fonds essai-papier/krach essai-papier/bourse"
arret() { echo "ESSAI ARRÊTÉ : $1" >&2; exit 3; }

# commettre "message" : l'état du bot et des essais, sans verrous ni journaux.
commettre() {
  for dossier in $SUIVI; do
    [ -d "$dossier" ] || continue
    git add -A -f -- "$dossier" ":(exclude)$dossier/*.lock" ":(exclude)$dossier/*.log" ":(exclude)$dossier/*.tmp" \
      || arret "git ne peut pas enregistrer l'état."
  done
  git diff --cached --quiet && return 0
  git commit -q -m "$1" ${SIGNATURE:+-m "$SIGNATURE"} || arret "commit impossible."
}

# Reprend ce qui a été poussé par ailleurs, sans jamais réécrire l'historique.
rejoindre() {
  git fetch -q origin "$BRANCHE" || return 1
  git merge -q --no-edit FETCH_HEAD && return 0
  git merge --abort 2>/dev/null
  arret "la branche locale et celle de GitHub se contredisent."
}

# L'état le plus récent est celui de GitHub. Un état déjà modifié sur cette
# machine (passage interrompu avant son commit) est gardé, et enregistré à la fin.
preparer() {
  grep -q '^mode: paper' essai-papier/essai.yaml || arret "essai.yaml n'est pas en mode papier."
  [ -z "$(git status --porcelain --untracked-files=no -- ':/' ':(exclude)essai-papier/etat' ':(exclude)essai-papier/match' ':(exclude)essai-papier/fonds' ':(exclude)essai-papier/krach' ':(exclude)essai-papier/bourse')" ] \
    || arret "des fichiers sont modifiés dans le dépôt."
  if [ "$(git branch --show-current)" != "$BRANCHE" ]; then
    git fetch -q origin "$BRANCHE" || arret "GitHub injoignable."
    git checkout -q "$BRANCHE" 2>/dev/null || git checkout -q -b "$BRANCHE" FETCH_HEAD || arret "branche $BRANCHE introuvable."
  fi
  rejoindre || arret "GitHub injoignable."
  if ! .venv/bin/python -c "import ccxt, pandas, yaml" 2>/dev/null; then
    { python3 -m venv .venv && .venv/bin/python -m pip install -q --disable-pip-version-check -r requirements.txt; } \
      || arret "installation des bibliothèques impossible."
  fi
}

# enregistrer "message" : commit puis envoi, en reprenant ce qui a pu être
# poussé entre-temps.
enregistrer() {
  commettre "$1"
  for attente in ${ESSAI_ATTENTES:-2 4 8 16 0}; do
    git push -q origin "$BRANCHE" && return 0
    sleep "$attente"
    rejoindre
  done
  arret "état non enregistré sur GitHub."
}
