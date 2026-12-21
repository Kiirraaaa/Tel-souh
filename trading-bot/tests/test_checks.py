"""Vérifications avant lancement (check, portfolio check), levée d'arrêt
(reset-halt) et modèles de lancement automatique (deploy/)."""

import os
import plistlib
import re
import subprocess
from pathlib import Path
from types import SimpleNamespace

import pytest

import tradebot.broker as broker_mod
from tradebot.cli import _reset_halt, main
from tradebot.state import file_lock

from conftest import close_time, make_candles
from test_live import make_trader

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


# --------------------------------------------------------------------------- #
# reset-halt
# --------------------------------------------------------------------------- #

def reset_args(**kw) -> SimpleNamespace:
    return SimpleNamespace(**{"clear_pending": False, "rebase": False, "reset_peak": False, **kw})


def holding_with_stop(tmp_path):
    """Bot réel (plateforme virtuelle façon Kraken) investi, avec son stop posé chez la plateforme."""
    candles = make_candles(500, seed=5)
    trader, ex, strat = make_trader(tmp_path, candles, mode="live", kraken_like=True)
    for i in range(strat.warmup - 1, len(candles) - 60):
        now = close_time(candles, i)
        ex.set_time(now)
        trader.run_cycle(now)
        s = trader.store.load()
        if s.qty > 0 and s.stop_order_id not in (None, "papier"):
            return trader, ex, candles, i
    raise AssertionError("aucune position avec stop")


def next_cycle(trader, ex, candles, i):
    now = close_time(candles, i + 1)
    ex.set_time(now)
    trader.run_cycle(now)
    return i + 1


def test_rebase_counts_coins_added_by_hand(tmp_path, monkeypatch, capsys):
    trader, ex, candles, i = holding_with_stop(tmp_path)
    added = 0.1 * trader.store.load().qty
    ex.free["BTC"] += added  # ajout à la main
    i = next_cycle(trader, ex, candles, i)
    assert "de plus que prévu" in trader.store.load().halt_reason
    monkeypatch.setattr(broker_mod, "make_exchange", lambda *a, **k: ex)
    assert _reset_halt(trader.cfg, reset_args(rebase=True)) == 0
    assert "Arrêt levé" in capsys.readouterr().out
    s = trader.store.load()
    assert not s.halted and s.outside_base == pytest.approx(added)
    next_cycle(trader, ex, candles, i)
    assert not trader.store.load().halted


def test_rebase_refuses_to_lift_a_halt_after_the_bots_own_coins_left(tmp_path, monkeypatch, capsys):
    """Retrait d'une partie de la crypto du bot : --rebase ne corrige pas qty,
    le passage suivant s'arrêterait de nouveau. Il refuse donc de lever
    l'arrêt et renvoie vers state.json, sans rien modifier."""
    trader, ex, candles, i = holding_with_stop(tmp_path)
    s = trader.store.load()
    ex.cancel_order(s.stop_order_id, "BTC/USD")  # le stop réserve la crypto : annulé pour la retirer
    ex.free["BTC"] -= 0.4 * s.qty
    next_cycle(trader, ex, candles, i)
    assert "alors que le bot pense en avoir" in trader.store.load().halt_reason
    before = trader.store.path.read_bytes()
    monkeypatch.setattr(broker_mod, "make_exchange", lambda *a, **k: ex)
    assert _reset_halt(trader.cfg, reset_args(rebase=True)) == 1
    out = capsys.readouterr().out
    assert "corrigez qty dans state.json" in out and "reste arrêté" in out and "Arrêt levé" not in out
    assert trader.store.path.read_bytes() == before


def test_reset_halt_never_runs_during_a_pass(tmp_path, capsys):
    """reset-halt prend le verrou du bot (et celui du portefeuille) : il ne
    peut pas réécrire state.json au milieu d'un passage."""
    from test_portfolio import run as run_portfolio, setup as setup_portfolio

    cfg, pf, ex, candles, notifier, warmup = setup_portfolio(tmp_path, mode="paper")
    run_portfolio(pf, ex, candles, warmup - 1, warmup + 5)
    path = str(tmp_path / "portefeuille.yaml")
    command = ["portfolio", "reset-halt", "--config", path, "--symbol", "BTC/USD"]
    btc = pf.traders[0]
    with btc.store.lock():
        assert main(command) == 1
        assert "Une autre instance du bot utilise déjà" in capsys.readouterr().err
        with pytest.raises(RuntimeError, match="Une autre instance"):
            _reset_halt(btc.cfg, reset_args())
    with file_lock(pf.dir / "portefeuille.lock", "un passage"):
        assert main(command) == 1
        assert "le portefeuille" in capsys.readouterr().err
    assert main(command) == 0
    assert "pas arrêté" in capsys.readouterr().out


def test_reset_halt_leaves_a_running_bot_untouched(tmp_path, capsys):
    """Bot pas arrêté et rien à changer : state.json n'est pas réécrit."""
    trader, ex, candles, i = holding_with_stop(tmp_path)
    inode = os.stat(trader.store.path).st_ino  # chaque enregistrement crée un nouveau fichier
    assert _reset_halt(trader.cfg, reset_args()) == 0
    assert "pas arrêté" in capsys.readouterr().out
    assert os.stat(trader.store.path).st_ino == inode
