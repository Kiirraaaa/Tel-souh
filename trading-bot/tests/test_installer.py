"""Installateurs deploy/installer.sh et deploy/installer.ps1.

Ils tournent dans une copie du projet, avec un faux Python (qui crée un faux
.venv dont le « python » note ses arguments) et une fausse commande crontab :
la vraie crontab, le réseau et pip ne sont jamais touchés.
"""

from __future__ import annotations

import os
import plistlib
import re
import shlex
import shutil
import stat
import subprocess
import sys
from pathlib import Path

import pytest
import yaml

ROOT = Path(__file__).resolve().parents[1]
DEPLOY = ROOT / "deploy"
MARQUE = "# tradebot-installer"

pytestmark = pytest.mark.skipif(os.name == "nt" or shutil.which("bash") is None,
                                reason="installateur bash : Linux et macOS")

# « python » du faux .venv : note ses arguments ; « check » échoue si FAKE_CHECK_EXIT le dit.
# Le code passé par -c (version, lecture du mode) tourne sur le vrai Python des tests.
FAUX_VENV_PY = """#!/bin/sh
printf '%s|%s\\n' "$(pwd)" "$*" >> "$FAKE_LOG"
[ "$1" != "-c" ] || exec "$REAL_PYTHON" "$@"
case "$*" in
  *" check "*) echo "Configuration valide : mode paper (faux)"; exit "${FAKE_CHECK_EXIT:-0}" ;;
esac
exit 0
"""

# Python « du système » : sa version (FAKE_PY_VERSION), et « -m venv » crée le faux .venv.
FAUX_PYTHON = """#!/bin/sh
printf 'systeme|%s\\n' "$*" >> "$FAKE_LOG"
if [ "$1" = "-c" ]; then
  echo "${FAKE_PY_VERSION:-3.12.1}"
  [ -z "${FAKE_PY_TROP_ANCIEN:-}" ] || exit 1
  exit 0
fi
if [ "$1" = "-m" ] && [ "$2" = "venv" ]; then
  mkdir -p "$3/bin" && cp "$FAKE_VENV_PY" "$3/bin/python" && chmod +x "$3/bin/python"
  exit 0
fi
exit 3
"""

# crontab : -l lit FAKE_CRONTAB_FILE, « crontab fichier » l'écrit (et le note).
FAUSSE_CRONTAB = """#!/bin/sh
printf 'crontab|%s\\n' "$*" >> "$FAKE_LOG"
if [ "$1" = "-l" ]; then
  if [ -n "${FAKE_CRONTAB_PANNE:-}" ]; then echo "crontab: Permission denied" >&2; exit 1; fi
  if [ -f "$FAKE_CRONTAB_FILE" ]; then cat "$FAKE_CRONTAB_FILE"; exit 0; fi
  echo "no crontab for testeur" >&2
  exit 1
fi
cp "$1" "$FAKE_CRONTAB_FILE"
"""


def _script(path: Path, text: str) -> Path:
    path.write_text(text)
    path.chmod(path.stat().st_mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)
    return path


class Projet:
    """Copie du projet et environnement des faux outils."""

    def __init__(self, base: Path, nom: str = "trading-bot") -> None:
        self.dir = base / nom
        self.dir.mkdir(parents=True)
        shutil.copytree(DEPLOY, self.dir / "deploy")
        for f in ("config.example.yaml", "portefeuille.recommande.yaml", "requirements.txt"):
            shutil.copy(ROOT / f, self.dir / f)
        (self.dir / "tradebot").mkdir()
        (self.dir / "tradebot" / "__init__.py").write_text("")
        outils = base / "outils"
        outils.mkdir(exist_ok=True)
        self.log = base / "appels.log"
        self.crontab = base / "crontab.txt"
        self.home = base / "maison"
        self.home.mkdir(exist_ok=True)
        venv_py = _script(outils / "venv-python", FAUX_VENV_PY)
        self.env = {
            "PATH": os.environ.get("PATH", "/usr/bin:/bin"),
            "HOME": str(self.home),
            "TRADEBOT_PYTHON": str(_script(outils / "python-systeme", FAUX_PYTHON)),
            "TRADEBOT_CRONTAB": str(_script(outils / "crontab", FAUSSE_CRONTAB)),
            "TRADEBOT_SYSTEME": "Linux",
            "FAKE_LOG": str(self.log),
            "FAKE_CRONTAB_FILE": str(self.crontab),
            "FAKE_VENV_PY": str(venv_py),
            "REAL_PYTHON": sys.executable,
        }

    def run(self, *args: str, entree: str = "", **env: str) -> subprocess.CompletedProcess:
        # Lancé d'ailleurs : le script retrouve le projet depuis son propre emplacement.
        return subprocess.run(["bash", str(self.dir / "deploy" / "installer.sh"), *args],
                              input=entree, capture_output=True, encoding="utf-8", timeout=60,
                              env={**self.env, **env}, cwd=self.home)

    def appels(self) -> list[str]:
        return self.log.read_text().splitlines() if self.log.exists() else []

    def ecritures_crontab(self) -> int:
        return sum(1 for a in self.appels() if a.startswith("crontab|") and a != "crontab|-l")

    def lignes_crontab(self) -> list[str]:
        return self.crontab.read_text().splitlines() if self.crontab.exists() else []

    def nos_lignes(self) -> list[str]:
        return [ligne for ligne in self.lignes_crontab() if MARQUE in ligne]


@pytest.fixture
def projet(tmp_path) -> Projet:
    return Projet(tmp_path / "mon dossier")


def _ligne_modele(portefeuille: bool) -> str:
    """La ligne active de deploy/cron.txt (bot seul) ou la ligne commentée du portefeuille."""
    lignes = (DEPLOY / "cron.txt").read_text().splitlines()
    if portefeuille:
        return next(ligne[2:] for ligne in lignes if ligne.startswith("# */15") and "portfolio run" in ligne
                    and "TRADEBOT_CONFIRM_LIVE" not in ligne)
    return next(ligne for ligne in lignes if ligne.startswith("*/15"))


def _sortie(res: subprocess.CompletedProcess) -> str:
    return res.stdout + res.stderr


# --------------------------------------------------------------------------- #
# Programmation : idempotence, autres lignes, désinstallation


def test_installation_complete_puis_relance_sans_doublon(projet):
    res = projet.run("--oui")
    assert res.returncode == 0, _sortie(res)
    assert (projet.dir / ".venv" / "bin" / "python").exists()
    appels = projet.appels()
    assert any("-m venv .venv" in a for a in appels)
    assert any("-m pip install --disable-pip-version-check -r requirements.txt" in a for a in appels)
    assert f"{projet.dir}|-m tradebot check --config config.yaml" in appels
    assert (projet.dir / "config.yaml").read_text() == (ROOT / "config.example.yaml").read_text()
    assert len(projet.nos_lignes()) == 1
    contenu = projet.crontab.read_bytes()

    res = projet.run("--oui")
    assert res.returncode == 0, _sortie(res)
    assert "Déjà programmé : rien à changer." in res.stdout
    assert ".venv existe déjà." in res.stdout
    assert "config.yaml existe déjà : gardé tel quel." in res.stdout
    assert projet.crontab.read_bytes() == contenu
    assert projet.ecritures_crontab() == 1


def test_autres_lignes_de_la_crontab_intactes(projet):
    autres = ["# mes tâches", "MAILTO=\"\"", "", "0 3 * * * /usr/bin/sauvegarde --tout >> /tmp/s.log 2>&1",
              "@reboot echo bonjour"]
    projet.crontab.write_text("\n".join(autres))  # sans fin de ligne finale
    assert projet.run("--oui").returncode == 0
    assert projet.lignes_crontab()[:-1] == autres
    assert MARQUE in projet.lignes_crontab()[-1]

    # --portefeuille remplace la ligne du bot seul, sans toucher aux autres.
    assert projet.run("--oui", "--portefeuille").returncode == 0
    assert projet.lignes_crontab()[:-1] == autres
    (ligne,) = projet.nos_lignes()
    assert "portfolio run --config portefeuille.yaml" in ligne

    res = projet.run("--desinstaller")
    assert res.returncode == 0, _sortie(res)
    assert "1 ligne(s) retirée(s)" in res.stdout
    assert projet.lignes_crontab() == autres


def test_desinstaller_ne_retire_que_nos_lignes(projet):
    a_la_main = "*/15 * * * * cd /ailleurs && .venv/bin/python -m tradebot run --config config.yaml --once"
    projet.crontab.write_text(f"{a_la_main}\n0 * * * * date\n")
    assert projet.run("--oui").returncode == 0
    avant = len(projet.appels())
    res = projet.run("--desinstaller")
    assert res.returncode == 0
    assert projet.lignes_crontab() == [a_la_main, "0 * * * * date"]
    # La ligne ajoutée à la main est signalée, jamais retirée.
    assert "ajoutée à la main" in res.stdout and a_la_main in res.stdout
    # Ni Python, ni pip, ni check pour désinstaller : seulement crontab.
    assert all(a.startswith("crontab|") for a in projet.appels()[avant:])

    ecritures = projet.ecritures_crontab()
    res = projet.run("--desinstaller")
    assert "rien à retirer" in res.stdout
    assert projet.ecritures_crontab() == ecritures  # rien réécrit


def test_desinstaller_sans_crontab(projet):
    res = projet.run("--desinstaller")
    assert res.returncode == 0
    assert "rien à retirer" in res.stdout
    assert not projet.crontab.exists()
    assert projet.ecritures_crontab() == 0


def test_crontab_illisible_jamais_reecrite(projet):
    res = projet.run("--oui", FAKE_CRONTAB_PANNE="1")
    assert res.returncode == 1
    assert "lecture de la crontab impossible" in res.stderr
    assert "Rien n'a été modifié." in res.stdout
    assert projet.ecritures_crontab() == 0
    res = projet.run("--desinstaller", FAKE_CRONTAB_PANNE="1")
    assert res.returncode == 1 and projet.ecritures_crontab() == 0


# --------------------------------------------------------------------------- #
# Question, refus et garde-fous


@pytest.mark.parametrize("reponse,programme", [("o\n", True), ("oui\n", True), ("\n", False),
                                                ("n\n", False), ("", False)])
def test_question_avant_de_programmer(projet, reponse, programme):
    res = projet.run(entree=reponse)
    assert res.returncode == 0, _sortie(res)
    assert "Programmer un passage toutes les 15 minutes ? [o/N]" in res.stdout
    assert bool(projet.nos_lignes()) is programme
    if not programme:
        assert projet.ecritures_crontab() == 0
        assert "Pour le faire plus tard : bash deploy/installer.sh\n" in res.stdout


def test_sans_cron_ne_touche_pas_a_la_crontab(projet):
    res = projet.run("--sans-cron", "--oui")
    assert res.returncode == 0, _sortie(res)
    assert not any(a.startswith("crontab|") for a in projet.appels())
    assert (projet.dir / "config.yaml").exists()


def test_refus_si_la_verification_echoue(projet):
    res = projet.run("--oui", FAKE_CHECK_EXIT="1")
    assert res.returncode == 1
    assert "la vérification a échoué" in res.stderr
    assert "Kraken" in res.stdout and "Rien n'a été programmé." in res.stdout
    assert not any(a.startswith("crontab|") for a in projet.appels())


def test_config_existante_jamais_ecrasee(projet):
    perso = "# mes réglages\nmode: paper\ncapital: 250\n"
    (projet.dir / "config.yaml").write_text(perso)
    res = projet.run("--oui")
    assert res.returncode == 0, _sortie(res)
    assert (projet.dir / "config.yaml").read_text() == perso
    assert "config.yaml existe déjà : gardé tel quel." in res.stdout


# Toutes les façons d'écrire le mode réel que lit le bot (PyYAML), pas
# seulement « mode: live » en début de ligne.
MODES_REELS = ["mode: live\n", "mode:  'live'  # réel\n", 'mode: "live"\n', "mode : live\n",
               '"mode": live\n', "\ufeffmode: live\n", "{mode: live, capital: 100}\n", "  mode: live\n"]


@pytest.mark.parametrize("texte", MODES_REELS)
def test_refus_du_mode_reel(projet, texte):
    assert yaml.safe_load(texte.encode("utf-8"))["mode"] == "live"
    (projet.dir / "config.yaml").write_text(texte, encoding="utf-8")
    res = projet.run("--oui")
    assert res.returncode == 1
    assert "mode réel" in res.stderr
    assert not any("tradebot check" in a for a in projet.appels())
    assert not any(a.startswith("crontab|") for a in projet.appels())


def test_mode_papier_avec_live_en_commentaire(projet):
    (projet.dir / "config.yaml").write_text("# mode: live plus tard\nmode: paper   # live : voir le README\n")
    res = projet.run("--oui")
    assert res.returncode == 0, _sortie(res)
    assert len(projet.nos_lignes()) == 1


def test_python_trop_ancien(projet):
    res = projet.run("--oui", FAKE_PY_TROP_ANCIEN="1", FAKE_PY_VERSION="3.9.6")
    assert res.returncode == 1
    assert "Python 3.10 ou plus récent introuvable" in res.stderr and "3.9.6, trop ancien" in res.stderr
    assert "sudo apt install python3 python3-venv" in res.stdout
    assert not (projet.dir / ".venv").exists()
    res = projet.run("--oui", FAKE_PY_TROP_ANCIEN="1", TRADEBOT_SYSTEME="Darwin")
    assert "python.org" in res.stdout


def test_option_inconnue(projet):
    res = projet.run("--live")
    assert res.returncode == 2
    assert "option inconnue « --live »" in res.stderr
    assert projet.appels() == []


def test_refus_avec_sudo(projet):
    if os.geteuid() != 0:
        pytest.skip("il faut être root pour imiter sudo")
    res = projet.run("--oui", SUDO_USER="testeur")
    assert res.returncode == 1
    assert "sans sudo" not in res.stderr and "avec sudo" in res.stderr
    assert projet.appels() == []
    # Les mêmes options : sinon le conseil installerait autre chose.
    for options in ((), ("--portefeuille",), ("--desinstaller",)):
        res = projet.run(*options, SUDO_USER="testeur")
        assert res.stderr.strip().endswith(" ".join(("Relancez : bash deploy/installer.sh", *options)))


def test_portefeuille(projet):
    res = projet.run("--portefeuille", "--oui")
    assert res.returncode == 0, _sortie(res)
    assert (projet.dir / "portefeuille.yaml").read_text() == (ROOT / "portefeuille.recommande.yaml").read_text()
    assert not (projet.dir / "config.yaml").exists()
    assert f"{projet.dir}|-m tradebot portfolio check --config portefeuille.yaml" in projet.appels()
    assert "portfolio status --config portefeuille.yaml" in res.stdout
    # Le vrai journal d'un portefeuille (pas de bot.log par crypto).
    assert "state-portefeuille/portefeuille.log" in res.stdout and "bot.log" not in res.stdout


def test_portefeuille_plus_tard_garde_l_option(projet):
    res = projet.run("--portefeuille", entree="n\n")
    assert res.returncode == 0, _sortie(res)
    assert "Pour le faire plus tard : bash deploy/installer.sh --portefeuille\n" in res.stdout
    assert "installer.ps1$OptionRelance" in (DEPLOY / "installer.ps1").read_text(encoding="utf-8-sig")


# --------------------------------------------------------------------------- #
# La ligne programmée : celle de deploy/cron.txt, et elle fonctionne


@pytest.mark.parametrize("portefeuille", [False, True])
def test_ligne_identique_a_cron_txt(tmp_path, portefeuille):
    p = Projet(tmp_path / "simple")
    assert re.fullmatch(r"[\w./-]+", str(p.dir))
    assert p.run("--oui", *(["--portefeuille"] if portefeuille else [])).returncode == 0
    (ligne,) = p.nos_lignes()
    attendu = _ligne_modele(portefeuille).replace("/chemin/vers/trading-bot", str(p.dir))
    assert ligne == f"{attendu} {MARQUE}"


@pytest.mark.parametrize("nom", ["mon bot", "l'essai du bot", "bot $HOME `x` é", "R&D #1 <x> \\ y"])
def test_ligne_executable_meme_avec_espaces_et_apostrophes(tmp_path, nom):
    p = Projet(tmp_path / nom)
    assert p.run("--oui").returncode == 0
    (ligne,) = p.nos_lignes()
    commande = ligne.split(" ", 5)[5]
    # Comme cron : /bin/sh, depuis le dossier personnel.
    res = subprocess.run(["/bin/sh", "-c", commande], cwd=p.home, env=p.env, capture_output=True,
                         encoding="utf-8")
    assert res.returncode == 0, res.stderr
    assert f"{p.dir}|-m tradebot run --config config.yaml --once" in p.appels()
    assert (p.dir / "state" / "cron.log").exists()


# --------------------------------------------------------------------------- #
# macOS


def test_macos_refuse_documents_et_propose_launchd(tmp_path):
    p = Projet(tmp_path / "maison" / "Documents")
    res = p.run("--oui", TRADEBOT_SYSTEME="Darwin", HOME=str(tmp_path / "maison"))
    assert res.returncode == 1
    assert "Documents" in res.stderr and "--sans-cron" in res.stdout
    assert p.appels() == []  # arrêt avant Python, pip et check

    res = p.run("--oui", "--sans-cron", TRADEBOT_SYSTEME="Darwin", HOME=str(tmp_path / "maison"))
    assert res.returncode == 0, _sortie(res)

    q = Projet(tmp_path / "ailleurs")
    res = q.run("--oui", TRADEBOT_SYSTEME="Darwin")
    assert res.returncode == 0, _sortie(res)
    assert "com.tradebot.plist" in res.stdout and "launchctl load" in res.stdout
    assert len(q.nos_lignes()) == 1


@pytest.mark.parametrize("nom", ["mon bot", "R&D #1 <essai> \\ l'été"])
def test_macos_commandes_launchd_affichees_fonctionnent(tmp_path, nom):
    p = Projet(tmp_path / nom)
    res = p.run("--oui", TRADEBOT_SYSTEME="Darwin")
    commande = next(ligne.strip() for ligne in res.stdout.splitlines() if ligne.strip().startswith("sed "))
    sortie = tmp_path / "com.tradebot.plist"
    commande = commande.replace("~/Library/LaunchAgents/com.tradebot.plist", str(sortie))
    subprocess.run(["/bin/sh", "-c", commande], check=True)
    plist = plistlib.loads(sortie.read_bytes())
    assert plist["WorkingDirectory"] == str(p.dir)
    assert plist["ProgramArguments"][0] == str(p.dir / ".venv" / "bin" / "python")
    assert plist["StandardOutPath"] == str(p.dir / "state" / "launchd.log")
    mkdir = next(ligne.strip() for ligne in res.stdout.splitlines() if ligne.strip().startswith("mkdir -p "))
    agents = tmp_path / "LaunchAgents"
    subprocess.run(["/bin/sh", "-c", mkdir.replace("~/Library/LaunchAgents", str(agents))], check=True)
    assert (p.dir / "state").is_dir() and agents.is_dir()


def test_modeles_deploy_concordants():
    """cron, systemd, launchd et Windows lancent la même commande, et les
    journaux vont dans les dossiers d'état des modèles de configuration."""
    bot = "-m tradebot run --config config.yaml --once"
    portefeuille = "-m tradebot portfolio run --config portefeuille.yaml --once"
    cron = (DEPLOY / "cron.txt").read_text()
    service = (DEPLOY / "tradebot.service").read_text()
    tache = (DEPLOY / "windows-tache.ps1").read_text(encoding="utf-8-sig")
    for texte in (cron, service, tache):
        assert bot in texte and portefeuille in texte
    plist = plistlib.loads((DEPLOY / "com.tradebot.plist").read_bytes())
    assert " ".join(plist["ProgramArguments"][1:]) == bot
    assert plist["ProgramArguments"][0] == "/chemin/vers/trading-bot/.venv/bin/python"

    etat = yaml.safe_load((ROOT / "config.example.yaml").read_text())["state_dir"]
    etat_pf = yaml.safe_load((ROOT / "portefeuille.recommande.yaml").read_text())["state_dir"]
    assert etat_pf == yaml.safe_load((ROOT / "portefeuille.example.yaml").read_text())["state_dir"]
    assert _ligne_modele(False).endswith(f"mkdir -p {etat} && .venv/bin/python {bot} >> {etat}/cron.log 2>&1")
    assert _ligne_modele(True).endswith(
        f"mkdir -p {etat_pf} && .venv/bin/python {portefeuille} >> {etat_pf}/cron.log 2>&1")
    assert plist["StandardOutPath"] == plist["StandardErrorPath"] == f"/chemin/vers/trading-bot/{etat}/launchd.log"


# --------------------------------------------------------------------------- #
# DEMARRAGE.md : ce que le guide affirme reste vrai


def test_guide_demarrage_a_jour():
    from tradebot.cli import build_parser
    from tradebot.config import NotifyConfig

    guide = (ROOT / "DEMARRAGE.md").read_text()
    assert len(guide.splitlines()) <= 185
    # Collé dans zsh (macOS), un commentaire en fin de commande devient des
    # arguments (« -> fichier » le vide) ; dans PowerShell, « \\ » ne coupe
    # pas une ligne.
    blocs = r" *```(?:bash|powershell)\n(.*?)```"
    for bloc in re.findall(blocs, guide, re.S):
        assert "#" not in bloc and "\\\n" not in bloc, bloc
    for bloc in re.findall(blocs, (ROOT / "README.md").read_text(), re.S):
        assert "#" not in bloc, bloc
    # Réglages et variables de notification réels.
    for champ in ("telegram", "heartbeat"):
        assert champ in NotifyConfig.__dataclass_fields__ and f"{champ}: true" in guide
    notify = (ROOT / "tradebot" / "notify.py").read_text()
    env_exemple = (ROOT / ".env.example").read_text()
    for var in ("TELEGRAM_BOT_TOKEN", "TELEGRAM_CHAT_ID"):
        assert var in guide and var in notify and f"{var}=" in env_exemple
    # Options des installateurs.
    sh = (DEPLOY / "installer.sh").read_text()
    ps1 = (DEPLOY / "installer.ps1").read_text(encoding="utf-8-sig")
    assert "bash deploy/installer.sh" in guide and "deploy\\installer.ps1" in guide
    for option in ("--portefeuille", "--desinstaller"):
        assert option in guide and f"{option})" in sh
    for option in ("Portefeuille", "Desinstaller"):
        assert f"-{option}" in guide and f"[switch]${option}" in ps1
    # Chaque commande du bot citée est acceptée par la vraie ligne de commande.
    commandes = re.findall(r"\.venv/bin/python -m tradebot ((?:[^\n\\]|\\\n)+)", guide)
    assert len(commandes) >= 3
    for commande in commandes:
        build_parser().parse_args(shlex.split(commande.replace("\\\n", " ")))
    # Les liens vers le README visent des titres qui existent.
    titres = re.findall(r"^#+ (.+)$", (ROOT / "README.md").read_text(), re.M)
    ancres = {re.sub(r"[^\w\- ]", "", t.lower()).replace(" ", "-") for t in titres}
    liens = re.findall(r"\(README\.md#([^)]+)\)", guide)
    assert liens and all(lien in ancres for lien in liens), liens


def test_guide_rejeu_aligne_sur_la_premiere_bougie(tmp_path):
    """DEMARRAGE.md : simulate --from X décide d'abord sur la bougie X. Le bot
    papier, lui, traite d'abord la dernière bougie close à son premier
    passage (la veille) : --from doit être cette bougie (2e ligne de
    equity.csv), pas la date du premier passage ; on compare candle et side
    (la colonne time du rejeu est l'heure du rejeu)."""
    import pandas as pd
    from conftest import make_candles
    from tradebot.backtest import Costs
    from tradebot.risk import RiskLimits
    from tradebot.state import EQUITY_FIELDS, JOURNAL_FIELDS
    from tradebot.virtual import simulate

    guide = (ROOT / "DEMARRAGE.md").read_text()
    assert "2ᵉ ligne de `state/equity.csv`" in guide and "`candle`" in guide and "`side`" in guide
    assert "candle" in EQUITY_FIELDS and {"candle", "side"} <= set(JOURNAL_FIELDS)
    candles = make_candles(300, seed=5)
    debut = candles.index[200]
    sim = simulate(candles, "buy_hold", {}, Costs(fee_rate=0.001, slippage=0.0), RiskLimits(max_drawdown_halt=1.0),
                   tmp_path / "state-verif", capital=1000.0, start=debut)
    lignes = (tmp_path / "state-verif" / "equity.csv").read_text().splitlines()
    assert lignes[1].split(",")[EQUITY_FIELDS.index("candle")] == debut.isoformat()
    assert pd.Timestamp(sim.journal["candle"].iloc[0]) == debut  # achat dès la première bougie


# --------------------------------------------------------------------------- #
# Qualité des scripts


def test_shellcheck():
    shellcheck = shutil.which("shellcheck") or os.environ.get("SHELLCHECK")
    if not shellcheck:
        pytest.skip("shellcheck absent (pip install shellcheck-py)")
    res = subprocess.run([shellcheck, str(DEPLOY / "installer.sh")], capture_output=True, text=True)
    assert res.returncode == 0, res.stdout


def test_lance_avec_sh_demande_bash(projet):
    sh = shutil.which("dash")
    if not sh:
        pytest.skip("dash absent")
    res = subprocess.run([sh, str(projet.dir / "deploy" / "installer.sh")], capture_output=True,
                         encoding="utf-8", env=projet.env)
    assert res.returncode == 1
    assert "bash deploy/installer.sh" in res.stderr


def test_scripts_powershell_en_utf8_avec_bom():
    # Windows PowerShell 5.1 lit un script sans BOM comme du Windows-1252 :
    # accents illisibles, et « — » y devient un guillemet qui casse le script.
    for nom in ("installer.ps1", "windows-tache.ps1"):
        brut = (DEPLOY / nom).read_bytes()
        assert brut.startswith(b"\xef\xbb\xbf"), nom
        brut.decode("utf-8")


def test_scripts_bash_en_fins_de_ligne_unix():
    assert b"\r" not in (DEPLOY / "installer.sh").read_bytes()


# --------------------------------------------------------------------------- #
# Windows : installer.ps1, essayé avec pwsh (PowerShell 7) s'il est installé.
# Le Planificateur de tâches n'existe que sous Windows : un faux
# windows-tache.ps1 (TRADEBOT_TACHE) note ce qu'on lui demande.

FAUSSE_TACHE = """param([switch]$Portefeuille, [switch]$Retirer)
Add-Content -LiteralPath $env:FAKE_LOG -Value "tache|Portefeuille=$Portefeuille|Retirer=$Retirer"
"""


def _pwsh() -> str:
    pwsh = shutil.which("pwsh") or os.environ.get("PWSH")
    if not pwsh:
        pytest.skip("pwsh (PowerShell 7) absent")
    return pwsh


def _ps1(projet: Projet, *args: str, entree: str = "", **env: str) -> subprocess.CompletedProcess:
    tache = projet.dir.parent / "outils" / "tache.ps1"
    tache.write_text(FAUSSE_TACHE)
    return subprocess.run([_pwsh(), "-NoProfile", "-File", str(projet.dir / "deploy" / "installer.ps1"), *args],
                          input=entree, capture_output=True, encoding="utf-8", timeout=120, cwd=projet.home,
                          env={**projet.env, "TRADEBOT_TACHE": str(tache), **env})


def _taches(projet: Projet) -> list[str]:
    return [a for a in projet.appels() if a.startswith("tache|")]


def test_ps1_syntaxe():
    for nom in ("installer.ps1", "windows-tache.ps1"):
        code = ("$t = $null; $e = $null; "
                f"[void][System.Management.Automation.Language.Parser]::ParseFile('{DEPLOY / nom}', [ref]$t, [ref]$e); "
                "$e | ForEach-Object { $_.Message }; exit $e.Count")
        res = subprocess.run([_pwsh(), "-NoProfile", "-NonInteractive", "-Command", code],
                             capture_output=True, encoding="utf-8", timeout=120)
        assert res.returncode == 0, (nom, res.stdout, res.stderr)


def test_ps1_installation_et_tache(projet):
    res = _ps1(projet, "-SansTache")
    assert res.returncode == 0, _sortie(res)
    assert (projet.dir / "config.yaml").read_text() == (ROOT / "config.example.yaml").read_text()
    appels = projet.appels()
    assert any(a == "systeme|-m venv .venv" for a in appels)
    assert any("-m pip install --disable-pip-version-check -r requirements.txt" in a for a in appels)
    assert f"{projet.dir}|-m tradebot check --config config.yaml" in appels
    assert _taches(projet) == []

    res = _ps1(projet, entree="n\n")
    assert res.returncode == 0, _sortie(res)
    assert "Programmer un passage toutes les 15 minutes ? [o/N]" in res.stdout
    assert _taches(projet) == []

    res = _ps1(projet, "-Oui")
    assert res.returncode == 0, _sortie(res)
    assert "config.yaml existe déjà : gardé tel quel." in res.stdout
    assert _taches(projet) == ["tache|Portefeuille=False|Retirer=False"]

    res = _ps1(projet, "-Portefeuille", entree="n\n")
    assert "installer.ps1 -Portefeuille" in res.stdout, _sortie(res)
    res = _ps1(projet, "-Portefeuille", entree="o\n")
    assert res.returncode == 0, _sortie(res)
    assert (projet.dir / "portefeuille.yaml").exists()
    assert f"{projet.dir}|-m tradebot portfolio check --config portefeuille.yaml" in projet.appels()
    assert _taches(projet)[-1] == "tache|Portefeuille=True|Retirer=False"

    avant = len(projet.appels())
    res = _ps1(projet, "-Desinstaller")
    assert res.returncode == 0, _sortie(res)
    assert projet.appels()[avant:] == ["tache|Portefeuille=False|Retirer=True"]


def test_ps1_refus(projet):
    res = _ps1(projet, "-Oui", FAKE_CHECK_EXIT="1")
    assert res.returncode == 1
    assert "la vérification a échoué" in res.stdout and "Rien n'a été programmé." in res.stdout
    assert _taches(projet) == []

    for texte in ("mode: live\n", "mode : live\n", '"mode": live\n', "{mode: live}\n"):
        (projet.dir / "config.yaml").write_text(texte)
        res = _ps1(projet, "-Oui")
        assert res.returncode == 1 and "mode réel" in res.stdout, texte
        assert (projet.dir / "config.yaml").read_text() == texte
        assert _taches(projet) == []

    res = _ps1(projet, "-Oui", FAKE_PY_TROP_ANCIEN="1", FAKE_PY_VERSION="3.9.6")
    assert res.returncode == 1
    assert "Python 3.10 ou plus récent introuvable" in res.stdout and "3.9.6, trop ancien" in res.stdout
