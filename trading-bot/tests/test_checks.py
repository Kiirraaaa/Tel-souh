"""Vérifications avant lancement (check, portfolio check), levée d'arrêt
(reset-halt) et modèles de lancement automatique (deploy/)."""

import os
import plistlib
import re
import subprocess
from pathlib import Path
from types import SimpleNamespace

import ccxt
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
    # Avec --clear-pending : le refus n'annonce pas un oubli qu'il n'enregistre pas.
    s = trader.store.load()
    s.pending = {"client_id": "tb-essai", "side": "buy", "amount": 1.0}
    trader.store.save(s)
    before = trader.store.path.read_bytes()
    assert _reset_halt(trader.cfg, reset_args(rebase=True, clear_pending=True)) == 1
    out = capsys.readouterr().out
    assert "Rien n'a été modifié" in out and "oublié" not in out
    assert trader.store.path.read_bytes() == before


def test_rebase_waits_until_an_executed_stop_is_recorded(tmp_path, monkeypatch, capsys):
    """Bot arrêté (crypto ajoutée à la main) dont le stop s'exécute avant le
    passage suivant : le solde a baissé, pas encore qty. --rebase mesurerait
    un solde faux (et renverrait à tort vers state.json) : il demande d'abord
    un passage, qui enregistre le stop, puis compte juste."""
    trader, ex, candles, i = holding_with_stop(tmp_path)
    added = 0.1 * trader.store.load().qty
    ex.free["BTC"] += added
    i = next_cycle(trader, ex, candles, i)
    s = trader.store.load()
    assert "de plus que prévu" in s.halt_reason and s.stop_order_id not in (None, "papier")
    ex.books["BTC/USD"].l[i + 1] = s.stop_order_price * 0.98  # le stop s'exécute chez la plateforme
    ex.set_time(close_time(candles, i + 1))
    assert ex.fetch_order(s.stop_order_id)["status"] == "closed"
    monkeypatch.setattr(broker_mod, "make_exchange", lambda *a, **k: ex)
    before = trader.store.path.read_bytes()
    assert _reset_halt(trader.cfg, reset_args(rebase=True)) == 1
    out = capsys.readouterr().out
    assert f"Stop {s.stop_order_id} exécuté chez la plateforme" in out and "Lancez d'abord un passage" in out
    assert "corrigez qty" not in out and "reste arrêté" in out
    assert trader.store.path.read_bytes() == before
    i = next_cycle(trader, ex, candles, i)  # le passage enregistre la vente du stop
    assert trader.store.load().qty == 0
    assert _reset_halt(trader.cfg, reset_args(rebase=True)) == 0
    assert "Arrêt levé" in capsys.readouterr().out
    assert trader.store.load().outside_base == pytest.approx(added)
    next_cycle(trader, ex, candles, i)
    assert not trader.store.load().halted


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


# --------------------------------------------------------------------------- #
# portfolio check : les mêmes contrôles que check
# --------------------------------------------------------------------------- #

def portfolio_with(tmp_path, mode="paper", passes=0, **kw):
    """Portefeuille du test_portfolio (BTC 6 000, ETH 4 000), après `passes` passages."""
    from test_portfolio import run as run_portfolio, setup as setup_portfolio

    cfg, pf, ex, candles, notifier, warmup = setup_portfolio(tmp_path, mode=mode, **kw)
    if passes:
        run_portfolio(pf, ex, candles, warmup - 1, warmup - 1 + passes)
    else:
        ex.set_time(close_time(candles, warmup - 1))
    return cfg, pf, ex, candles, warmup


def reload(tmp_path, mode, **capitals):
    from test_portfolio import YAML, write
    from tradebot.portfolio import load_portfolio

    text = YAML.format(mode=mode)
    for old, new in capitals.items():
        text = text.replace(f"capital: {old}", f"capital: {new}")
    return load_portfolio(write(tmp_path, text))


def test_portfolio_check_verifies_the_api_key_can_read_orders(tmp_path):
    """Clé qui peut trader mais pas relire les ordres clos (case « Query Closed
    Orders & Trades » oubliée) : le premier achat ne pourrait pas être relu."""
    from tradebot.portfolio import check_lines

    cfg, pf, ex, candles, warmup = portfolio_with(tmp_path, mode="live")
    ok, lines = check_lines(cfg, ex)
    assert ok and "✓ Lecture des ordres : autorisée" in lines
    ex.inject("fetch_closed_orders", ccxt.PermissionDenied('kraken {"error":["EGeneral:Permission denied"]}'),
              times=10)
    ok, lines = check_lines(cfg, ex)
    assert not ok
    assert any(line.startswith("✗ Lecture des ordres : la clé API ne peut pas consulter les ordres")
               for line in lines)


def test_portfolio_check_reads_the_key_rights_once_for_the_account(tmp_path, monkeypatch):
    """Les droits de la clé valent pour tout le compte : une seule lecture,
    pas deux requêtes privées par bot (Kraken les fait attendre). Sans paire
    connue, rien n'est vérifié : pas de « ✓ » trompeur."""
    from tradebot.portfolio import check_lines

    pf, with_sol, ex, btc, i = invested_portfolio(tmp_path)  # BTC investi, stop chez la plateforme
    cfg = pf.cfg
    reads = []
    for name in ("fetch_open_orders", "fetch_closed_orders"):
        real = getattr(ex, name)
        monkeypatch.setattr(ex, name, lambda *a, _real=real, _name=name, **k: reads.append(_name) or _real(*a, **k))
    ok, lines = check_lines(cfg, ex)
    assert ok and reads == ["fetch_open_orders", "fetch_closed_orders"]
    monkeypatch.setattr(ex, "load_markets", lambda: ex.markets.clear())
    ok, lines = check_lines(cfg, ex)
    assert not ok and "✗ Lecture des ordres : non vérifiée (aucune paire connue sur la plateforme)" in lines
    assert failures(lines, "BTC/USD") == ["✗ BTC/USD : paire inconnue sur virtuel"]  # pas de « stop illisible »


def test_portfolio_check_verifies_the_history_covers_the_warmup(tmp_path):
    from tradebot.portfolio import check_lines

    cfg, pf, ex, candles, warmup = portfolio_with(tmp_path)
    now = close_time(candles, warmup - 10)
    ex.set_time(now)
    ok, lines = check_lines(cfg, ex, now)
    assert not ok
    assert f"✗ BTC/USD : il faut au moins {warmup} bougies clôturées ({warmup - 9} reçues)" in lines
    now = close_time(candles, warmup - 1)
    ex.set_time(now)
    assert check_lines(cfg, ex, now)[0]


def test_portfolio_check_refuses_states_of_another_mode(tmp_path):
    """Passage du papier au réel sans changer state_dir : chaque bot refuserait
    de tourner ; check le dit au lieu de compter les liquidités du papier."""
    from tradebot.portfolio import check_lines

    cfg, pf, ex, candles, warmup = portfolio_with(tmp_path, passes=30)
    ok, lines = check_lines(reload(tmp_path, "live"), ex)
    assert not ok
    assert ("✗ BTC/USD : L'état enregistré (paper, BTC/USD) ne correspond pas à la configuration "
            "(live, BTC/USD). Utilisez un autre state_dir.") in lines


def test_portfolio_check_warns_that_a_new_capital_is_ignored_after_start(tmp_path):
    from tradebot.portfolio import check_lines

    cfg, pf, ex, candles, warmup = portfolio_with(tmp_path, passes=5)
    ok, lines = check_lines(reload(tmp_path, "paper", **{"6000": 9000}), ex)
    assert ok  # simple avertissement
    assert ("⚠ BTC/USD : portefeuille.yaml indique 9,000.00 USD, mais le bot a démarré avec 6,000.00 : "
            "un capital modifié après le démarrage est ignoré") in lines
    assert not any(line.startswith("⚠ ETH/USD") for line in lines)


# --------------------------------------------------------------------------- #
# check (un bot)
# --------------------------------------------------------------------------- #

CONFIG = """
mode: {mode}
capital: {capital}
exchange: {{id: kraken, symbol: BTC/USD, timeframe: 1d}}
strategy: {{name: donchian}}
state_dir: etat
"""


@pytest.fixture
def single_bot(tmp_path, monkeypatch):
    """check d'un bot seul, sur la plateforme virtuelle (sans clés API par défaut)."""
    from conftest import FakeExchange

    for name in ("TRADEBOT_API_KEY", "TRADEBOT_API_SECRET"):
        monkeypatch.delenv(name, raising=False)
    candles = make_candles(300, seed=5)
    ex = FakeExchange(candles)
    ex.set_time(close_time(candles, 299))
    monkeypatch.setattr(broker_mod, "make_exchange", lambda *a, **k: ex)

    def check(mode="paper", capital=1000):
        path = tmp_path / "config.yaml"
        path.write_text(CONFIG.format(mode=mode, capital=capital), encoding="utf-8")
        return main(["check", "--config", str(path)])

    return check, ex, tmp_path / "etat"


def test_check_refuses_a_state_of_another_mode(single_bot, capsys):
    from tradebot.state import StateStore

    check, ex, state_dir = single_bot
    StateStore(state_dir).init("paper", "BTC/USD", 1000.0)
    assert check(mode="live") == 1
    assert ("ERREUR : L'état enregistré (paper, BTC/USD) ne correspond pas à la configuration (live, BTC/USD). "
            "Utilisez un autre state_dir.") in capsys.readouterr().out


def test_check_warns_that_a_new_capital_is_ignored_after_start(single_bot, capsys):
    from tradebot.state import StateStore

    check, ex, state_dir = single_bot
    assert check(capital=2000) == 0
    assert "a démarré avec" not in capsys.readouterr().out
    StateStore(state_dir).init("paper", "BTC/USD", 1000.0)
    assert check(capital=2000) == 0
    assert ("Attention : config.yaml indique 2,000.00 USD, mais le bot a démarré avec 1,000.00 : "
            "un capital modifié après le démarrage est ignoré." in capsys.readouterr().out)


def test_check_compares_a_started_bot_cash_not_its_ignored_capital(single_bot, monkeypatch, capsys):
    """Bot réel lancé : le capital configuré est ignoré ; check compare au
    disponible les liquidités du bot, pas ce capital (sinon « Attention »
    à chaque check dès que le bot est investi)."""
    from tradebot.state import StateStore

    check, ex, state_dir = single_bot
    monkeypatch.setenv("TRADEBOT_API_KEY", "cle")
    monkeypatch.setenv("TRADEBOT_API_SECRET", "secret")
    assert check(mode="live", capital=20_000) == 0
    assert "Attention : capital configuré (20000.0) supérieur au disponible en USD" in capsys.readouterr().out
    StateStore(state_dir).init("live", "BTC/USD", 20_000.0)
    state = StateStore(state_dir).load()
    state.cash, state.qty = 2_000.0, 1.0  # investi : il reste 2 000 USD au bot
    StateStore(state_dir).save(state)
    assert check(mode="live", capital=20_000) == 0
    assert "supérieur au disponible" not in capsys.readouterr().out
    ex.free["USD"] = 500.0
    assert check(mode="live", capital=20_000) == 0
    assert ("Attention : liquidités du bot (2,000.00 USD) supérieures au disponible (500.00)"
            in capsys.readouterr().out)


def test_check_verifies_history_and_order_rights(single_bot, monkeypatch, capsys):
    check, ex, state_dir = single_bot
    monkeypatch.setenv("TRADEBOT_API_KEY", "cle")
    monkeypatch.setenv("TRADEBOT_API_SECRET", "secret")
    assert check() == 0
    assert "Lecture des ordres : autorisée" in capsys.readouterr().out
    ex.inject("fetch_open_orders", ccxt.PermissionDenied("EGeneral:Permission denied"))
    assert check() == 1
    assert "ERREUR : la clé API ne peut pas consulter les ordres" in capsys.readouterr().out
    ex.set_time(close_time(ex.candles, 40))
    assert check() == 1
    assert "ERREUR : il faut au moins" in capsys.readouterr().out
    assert not state_dir.exists()  # check n'écrit rien


# --------------------------------------------------------------------------- #
# portfolio check : argent bougé chez la plateforme depuis le dernier passage
# --------------------------------------------------------------------------- #

WITH_SOL = "  - {symbol: SOL/USD, capital: 3000}\n"  # bot ajouté, sans nouveau dépôt


def invested_portfolio(tmp_path):
    """Portefeuille réel BTC + ETH, BTC investi avec son stop chez la plateforme ;
    la plateforme virtuelle cote aussi SOL/USD, pour y ajouter un bot."""
    from test_portfolio import YAML, write
    from tradebot.notify import NullNotifier
    from tradebot.portfolio import build_portfolio, load_portfolio
    from tradebot.strategies import build_strategy
    from tradebot.virtual import VirtualExchange

    btc = make_candles(400, seed=1)
    markets = {"BTC/USD": btc, "ETH/USD": make_candles(400, seed=2, price=50.0),
               "SOL/USD": make_candles(400, seed=3, price=20.0)}
    ex = VirtualExchange(markets, "1d", cash=10_000.0, fee_rate=0.001, slippage=0.0, min_cost=5.0,
                         min_amount=1e-6, kraken_like=True)
    pf = build_portfolio(load_portfolio(write(tmp_path, YAML.format(mode="live"))), exchange=ex,
                         notifier=NullNotifier())
    for t in pf.traders:
        t.broker.sleep = lambda s: None
        t.broker.fill_timeout = 1
        t.broker.resolve_delays = (0.0,)
    warmup = build_strategy("donchian", "1d", {"entry": 20, "exit": 10}).warmup
    for i in range(warmup - 1, len(btc) - 5):
        now = close_time(btc, i)
        ex.set_time(now)
        pf.run_once(now)
        s = pf.traders[0].store.load()
        if s.qty > 0 and s.stop_order_id:
            with_sol = load_portfolio(write(tmp_path, YAML.format(mode="live") + WITH_SOL))
            return pf, with_sol, ex, btc, i
    raise AssertionError("BTC jamais investi")


def failures(lines, symbol):
    return [line for line in lines if line.startswith(f"✗ {symbol} : ")]


def test_portfolio_check_waits_until_an_executed_stop_is_recorded(tmp_path):
    """Stop exécuté chez la plateforme depuis le dernier passage : son produit
    est déjà libre sur le compte, pas encore dans le grand livre du bot.
    Sans ce contrôle, les liquidités semblaient suffire pour un nouveau bot,
    qui aurait démarré avec l'argent d'un autre."""
    from tradebot.portfolio import check_lines

    pf, with_sol, ex, btc, i = invested_portfolio(tmp_path)
    stop = pf.traders[0].store.load()
    ok, lines = check_lines(with_sol, ex)
    assert not failures(lines, "BTC/USD")  # stop en attente : rien à signaler
    ex.books["BTC/USD"].l[i + 1] = stop.stop_order_price * 0.98
    now = close_time(btc, i + 1)
    ex.set_time(now)
    assert ex.fetch_order(stop.stop_order_id)["status"] == "closed"
    ok, lines = check_lines(with_sol, ex, now)
    assert not ok
    (line,) = failures(lines, "BTC/USD")
    assert line.startswith(f"✗ BTC/USD : stop {stop.stop_order_id} exécuté chez la plateforme "
                           "depuis le dernier passage")
    assert "Lancez d'abord un passage (portfolio run --once) avant d'ajouter un bot" in line
    assert lines[-1].startswith("✗ Liquidités") and lines[-1].endswith("(à revérifier après un passage)")
    pf.run_once(now)  # le passage enregistre le stop : le contrôle redevient fiable
    ok, lines = check_lines(with_sol, ex, now)
    assert not failures(lines, "BTC/USD")
    ledgers = sum(t.store.load().cash for t in pf.traders)
    assert any(line.endswith(f"{ledgers + 3000:,.2f} nécessaires") for line in lines)


def test_portfolio_check_reports_pending_orders_and_unreadable_stops(tmp_path):
    from tradebot.portfolio import check_lines

    pf, with_sol, ex, btc, i = invested_portfolio(tmp_path)
    stop_id = pf.traders[0].store.load().stop_order_id
    ex.inject("fetch_order", ccxt.NetworkError("délai dépassé"))
    ok, lines = check_lines(with_sol, ex)  # jamais d'exception : une ligne ✗ avec la raison
    assert not ok
    assert failures(lines, "BTC/USD")[0].startswith(
        f"✗ BTC/USD : stop {stop_id} illisible chez la plateforme (NetworkError: délai dépassé)")
    eth = pf.traders[1].store
    state = eth.load()
    state.pending = {"client_id": "tb-essai", "side": "buy", "amount": 1.0}
    eth.save(state)
    ok, lines = check_lines(with_sol, ex)
    assert not ok and not failures(lines, "BTC/USD")
    assert failures(lines, "ETH/USD")[0].startswith(
        "✗ ETH/USD : ordre en suspens (achat, identifiant client tb-essai) : son issue n'est pas encore dans "
        "le grand livre du bot. Lancez d'abord un passage")
