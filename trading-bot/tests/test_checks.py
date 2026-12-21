"""Vérifications avant lancement (check, portfolio check), levée d'arrêt
(reset-halt) et modèles de lancement automatique (deploy/)."""

import os
import plistlib
import re
import subprocess
from pathlib import Path

import pytest

DEPLOY = Path(__file__).resolve().parents[1] / "deploy"
PROJECT = "/chemin/vers/trading-bot"


# --------------------------------------------------------------------------- #
# Modèles de lancement automatique
# --------------------------------------------------------------------------- #

def cron_commands() -> list[str]:
    """Les commandes des lignes cron de deploy/cron.txt, exemples commentés compris."""
    lines = DEPLOY.joinpath("cron.txt").read_text(encoding="utf-8").splitlines()
    return [m.group(1) for m in (re.match(r"#? ?\*/15 \* \* \* \* (.+)$", line) for line in lines) if m]


@pytest.mark.skipif(os.name == "nt" or not Path("/bin/sh").exists(), reason="shell POSIX requis")
@pytest.mark.parametrize("command", cron_commands())
def test_cron_lines_run_the_bot_on_a_fresh_machine(tmp_path, command):
    """Sur une machine neuve, le dossier du journal n'existe pas encore (en
    réel, state_dir: state-live) : la ligne doit le créer, sinon /bin/sh
    refuse la redirection et le bot ne tourne jamais, sans alerte."""
    project = tmp_path / "trading-bot"
    venv = project / ".venv" / "bin"
    venv.mkdir(parents=True)
    fake_python = venv / "python"  # remplace le bot : note son lancement et écrit dans le journal
    fake_python.write_text('#!/bin/sh\necho "$*" > lance.txt\necho "passage du bot"\n', encoding="utf-8")
    fake_python.chmod(0o755)
    log = re.search(r">> (\S+) 2>&1$", command)
    assert log, "chaque ligne garde une trace de ses passages"
    assert not (project / log.group(1)).parent.exists()

    result = subprocess.run(["/bin/sh", "-c", command.replace(PROJECT, str(project))],
                            capture_output=True, text=True, timeout=30)

    assert result.returncode == 0, result.stderr
    assert (project / "lance.txt").read_text().startswith("-m tradebot ")
    assert "passage du bot" in (project / log.group(1)).read_text()


def test_cron_template_has_the_single_portfolio_and_live_lines():
    commands = cron_commands()
    assert len(commands) == 3
    assert any("portfolio run" in c for c in commands)
    assert any("TRADEBOT_CONFIRM_LIVE=oui" in c and "state-live/" in c for c in commands)


def test_launchd_log_folder_is_created_at_install():
    """launchd ne crée pas le dossier de StandardOutPath : les instructions
    d'installation doivent le créer (sinon journal perdu, bot qui ne démarre pas)."""
    raw = DEPLOY.joinpath("com.tradebot.plist").read_text(encoding="utf-8")
    plist = plistlib.loads(raw.encode("utf-8"))
    folders = {str(Path(plist[key]).parent) for key in ("StandardOutPath", "StandardErrorPath")}
    for folder in folders - {plist["WorkingDirectory"]}:
        assert f"mkdir -p {folder}" in raw
