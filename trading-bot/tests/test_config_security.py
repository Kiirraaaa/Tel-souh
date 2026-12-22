"""Configuration, ligne de commande, notifications et hygiène des secrets."""

from __future__ import annotations

import base64
import json
import logging
import os
import re
import shutil
import subprocess
from pathlib import Path
from types import SimpleNamespace

import ccxt
import pytest
import requests
import urllib3
import yaml

from tradebot import cli, live
from tradebot.config import Config, ExchangeConfig, StrategyConfig, _section, load_config, load_dotenv
from tradebot.data import save_csv
from tradebot.notify import Notifier, NullNotifier

from conftest import make_candles

ROOT = Path(__file__).resolve().parent.parent
TOKEN = "123456789:FAKE-TEST-TOKEN_abc"


@pytest.fixture
def restore_logging():
    """setup_logging (appelé par main) remplace les gestionnaires du journal
    racine : on remet ceux de pytest après le test."""
    root = logging.getLogger()
    handlers, level = root.handlers[:], root.level
    levels = {name: logging.getLogger(name).level for name in ("ccxt", "urllib3", "tradebot")}
    yield
    for h in root.handlers[:]:
        if h not in handlers:
            root.removeHandler(h)
            h.close()
    for h in handlers:
        if h not in root.handlers:
            root.addHandler(h)
    root.setLevel(level)
    for name, lvl in levels.items():
        logging.getLogger(name).setLevel(lvl)


@pytest.fixture
def clean_env(monkeypatch):
    """Retire après le test les variables posées par load_dotenv."""
    before = set(os.environ)
    yield monkeypatch
    for key in set(os.environ) - before:
        del os.environ[key]


# --------------------------------------------------------------------------- #
# Telegram : jamais le jeton dans le journal, refus signalés, jamais d'exception
# --------------------------------------------------------------------------- #

@pytest.fixture
def telegram(monkeypatch, caplog):
    monkeypatch.setenv("TELEGRAM_BOT_TOKEN", TOKEN)
    monkeypatch.setenv("TELEGRAM_CHAT_ID", "42")
    caplog.set_level(logging.INFO, logger="tradebot")
    return Notifier(telegram=True)


def _warnings(caplog) -> list[str]:
    return [r.getMessage() for r in caplog.records if r.levelno == logging.WARNING]


def test_telegram_network_error_never_logs_the_token(telegram, monkeypatch, caplog):
    def unreachable(url, **kwargs):
        # L'erreur réelle de requests quand api.telegram.org est injoignable :
        # son message contient le chemin, donc le jeton.
        reason = urllib3.exceptions.NewConnectionError(None, "Failed to establish a new connection")
        raise requests.exceptions.ConnectionError(
            urllib3.exceptions.MaxRetryError(None, url.removeprefix("https://api.telegram.org"), reason))

    monkeypatch.setattr(requests, "post", unreachable)
    telegram.send("[live] BOT ARRÊTÉ : test", logging.ERROR)
    assert TOKEN not in caplog.text and "FAKE-TEST-TOKEN" not in caplog.text
    (warning,) = _warnings(caplog)
    assert "Notification Telegram impossible" in warning and "/bot***/sendMessage" in warning


def test_unexpected_notification_error_never_reaches_the_trader(telegram, monkeypatch, caplog):
    def broken(url, **kwargs):
        raise RuntimeError(f"panne imprévue sur {url} (jeton encodé : bot{TOKEN.replace(':', '%3A')})")

    monkeypatch.setattr(requests, "post", broken)
    telegram.send("message")  # ne lève rien
    assert "FAKE-TEST-TOKEN" not in caplog.text
    (warning,) = _warnings(caplog)
    assert "RuntimeError" in warning and "bot***" in warning


def test_token_with_stray_whitespace_is_trimmed_then_masked(monkeypatch, caplog):
    # Variable mal recopiée : encodés dans l'adresse (« bot%20123… »), l'espace
    # et la fin de ligne fausseraient l'appel et le jeton échapperait au masquage.
    monkeypatch.setenv("TELEGRAM_BOT_TOKEN", f" {TOKEN}\n")
    monkeypatch.setenv("TELEGRAM_CHAT_ID", " 42 ")
    caplog.set_level(logging.INFO, logger="tradebot")
    calls = []

    def unreachable(url, **kwargs):
        calls.append((url, kwargs["json"]["chat_id"]))
        path = requests.Request("POST", url).prepare().path_url  # tel qu'envoyé, donc encodé
        reason = urllib3.exceptions.NewConnectionError(None, "Failed to establish a new connection")
        raise requests.exceptions.ConnectionError(urllib3.exceptions.MaxRetryError(None, path, reason))

    monkeypatch.setattr(requests, "post", unreachable)
    Notifier(telegram=True).send("message")
    assert calls == [(f"https://api.telegram.org/bot{TOKEN}/sendMessage", "42")]
    assert "FAKE-TEST-TOKEN" not in caplog.text
    (warning,) = _warnings(caplog)
    assert "/bot***/sendMessage" in warning


@pytest.mark.parametrize("token", [
    f'"{TOKEN}"',                 # guillemets gardés (fichier --env-file de Docker, « set » sous Windows)
    TOKEN.replace(":", ": "),     # espace au milieu
])
def test_decorated_token_is_masked_even_once_encoded_in_the_url(monkeypatch, caplog, token):
    # Encodés dans l'adresse (« %22 », « %20 »), ces caractères séparent le
    # jeton en morceaux : chacun doit être masqué.
    monkeypatch.setenv("TELEGRAM_BOT_TOKEN", token)
    monkeypatch.setenv("TELEGRAM_CHAT_ID", "42")
    caplog.set_level(logging.INFO, logger="tradebot")

    def unreachable(url, **kwargs):
        path = requests.Request("POST", url).prepare().path_url  # tel qu'envoyé, donc encodé
        assert "%2" in path
        reason = urllib3.exceptions.NewConnectionError(None, "Failed to establish a new connection")
        raise requests.exceptions.ConnectionError(urllib3.exceptions.MaxRetryError(None, path, reason))

    monkeypatch.setattr(requests, "post", unreachable)
    Notifier(telegram=True).send("message")
    assert "FAKE-TEST-TOKEN" not in caplog.text and "123456789" not in caplog.text
    (warning,) = _warnings(caplog)
    assert "Notification Telegram impossible" in warning and "/sendMessage" in warning


def _response(status: int, body) -> requests.Response:
    resp = requests.models.Response()
    resp.status_code = status
    resp.reason = {200: "OK", 400: "Bad Request", 401: "Unauthorized", 502: "Bad Gateway"}[status]
    resp._content = (body if isinstance(body, str) else json.dumps(body)).encode()
    resp.url = f"https://api.telegram.org/bot{TOKEN}/sendMessage"
    return resp


@pytest.mark.parametrize("status,body,detail", [
    (401, {"ok": False, "error_code": 401, "description": "Unauthorized"}, "Unauthorized"),
    (400, {"ok": False, "error_code": 400, "description": "Bad Request: chat not found"}, "chat not found"),
    (200, {"ok": False, "description": "réponse inattendue"}, "réponse inattendue"),
    (502, "<html>Bad Gateway</html>", "Bad Gateway"),
])
def test_telegram_refusal_is_reported_without_the_token(telegram, monkeypatch, caplog, status, body, detail):
    monkeypatch.setattr(requests, "post", lambda url, **kwargs: _response(status, body))
    telegram.send("[live] BOT ARRÊTÉ : ordre incertain", logging.ERROR)
    (warning,) = _warnings(caplog)
    assert f"HTTP {status}" in warning and detail in warning and "TELEGRAM_CHAT_ID" in warning
    assert TOKEN not in caplog.text


def test_delivered_telegram_message_logs_no_warning(telegram, monkeypatch, caplog):
    monkeypatch.setattr(requests, "post", lambda url, **kwargs: _response(200, {"ok": True, "result": {}}))
    telegram.send("Bot initialisé")
    assert _warnings(caplog) == []


def test_the_exchange_connection_follows_the_machine_proxy():
    """ccxt ignore HTTPS_PROXY par défaut : le bot serait coupé de Kraken sur
    un réseau filtré, alors que le reste de la machine y accède."""
    from tradebot.broker import make_exchange

    assert make_exchange("kraken").session.trust_env is True
    assert make_exchange("kraken", options={"requests_trust_env": False}).session.trust_env is False


# --------------------------------------------------------------------------- #
# -v : pas de clé API dans bot.log
# --------------------------------------------------------------------------- #

def test_verbose_log_keeps_api_key_and_signature_out(tmp_path, restore_logging):
    from tradebot.broker import make_exchange

    log_file = tmp_path / "bot.log"
    cli.setup_logging(log_file, verbose=True)  # ce que fait « python -m tradebot -v run »
    exchange = make_exchange("kraken", "FAKE-TEST-APIKEY-0123", base64.b64encode(b"0" * 64).decode())

    def offline(*args, **kwargs):  # aucune requête réelle
        raise requests.exceptions.ConnectionError("hors ligne (test)")

    exchange.session.request = offline
    with pytest.raises(ccxt.BaseError):
        exchange.private_post_balance()  # en-têtes API-Key et API-Sign
    logging.getLogger("tradebot").debug("détail de débogage du bot")
    for handler in logging.getLogger().handlers:
        handler.flush()
    text = log_file.read_text(encoding="utf-8")
    assert "détail de débogage du bot" in text  # -v reste utile
    assert "FAKE-TEST-APIKEY" not in text and "API-Key" not in text and "API-Sign" not in text


# --------------------------------------------------------------------------- #
# .gitignore : état du bot et secrets hors de git
# --------------------------------------------------------------------------- #

def test_gitignore_keeps_bot_state_and_secrets_out_of_git(tmp_path):
    if shutil.which("git") is None:
        pytest.skip("git absent")
    repo = tmp_path / "depot"
    repo.mkdir()
    shutil.copy(ROOT / ".gitignore", repo / ".gitignore")
    no_global = tmp_path / "aucune-regle"
    no_global.write_text("")

    def git(*args):  # sans les règles globales de la machine
        return subprocess.run(["git", "-c", f"core.excludesFile={no_global}", *args],
                              cwd=repo, capture_output=True, text=True)

    assert git("init", "-q").returncode == 0
    ignored = [
        "state/state.json", "state/bot.log", "state/cron.log", "state/virtuel/trades.csv",
        "state/labo/qqq-usd/state.json",
        "state-live/state.json", "state-live/trades.csv", "state-live/bot.log", "state-live/bot.lock",
        "state-portefeuille/btc-usd/state.json", "state-portefeuille/portefeuille.lock", "state_papier/state.json",
        # state_dir sous un autre nom : les fichiers eux-mêmes.
        "mon-bot/state.json", "mon-bot/state.json.tmp", "mon-bot/trades.csv", "mon-bot/equity.csv",
        "mon-bot/bot.log", "mon-bot/bot.lock", "mon-bot/portefeuille.lock",
        "mon-portefeuille/passages.csv", "mon-portefeuille/erreurs.json",
        ".env", ".env.local", "config.yaml", "portefeuille.yaml",
    ]
    kept = [".env.example", "config.example.yaml", "portefeuille.example.yaml", "lab.yaml", "README.md",
            "tradebot/state.py", "tradebot/config.py", "tests/test_config_security.py",
            "uv.lock"]  # verrou de dépendances : à versionner, lui
    res = git("check-ignore", "--no-index", *ignored, *kept)
    assert sorted(res.stdout.split()) == sorted(ignored)


# --------------------------------------------------------------------------- #
# Dépendances
# --------------------------------------------------------------------------- #

def test_declared_pandas_minimum_knows_month_end_alias():
    """Le tableau de bord du labo rééchantillonne par mois avec « ME », un
    alias apparu avec pandas 2.2 (« Invalid frequency: ME » avant)."""
    for name in ("pyproject.toml", "requirements.txt"):
        found = re.search(r"pandas\s*>=\s*([\d.]+)", (ROOT / name).read_text(encoding="utf-8"))
        assert found, name
        assert tuple(int(x) for x in found.group(1).split(".")) >= (2, 2), name


# --------------------------------------------------------------------------- #
# config.yaml : types et bornes
# --------------------------------------------------------------------------- #

BAD_CONFIGS = [
    ('notify: {telegram: "false"}', "notify.telegram"),  # texte « false » : vrai en Python
    ('exchange: {sandbox: "false"}', "exchange.sandbox"),
    ("exchange: {symbol: 123}", "exchange.symbol"),
    ("exchange: kraken", "« exchange » doit être une section"),
    ("risk: {stale_bars: 0}", "risk.stale_bars"),
    ("risk: {stale_bars: 1.5}", "risk.stale_bars"),
    ('risk: {min_order_value: "dix"}', "risk.min_order_value"),
    ("costs: {fee_rate: 0.4}", "costs.fee_rate"),  # 40 % au lieu de 0,40 %
    ("costs: {slippage: -0.001}", "costs.slippage"),
    ('costs: {fee_rate: "0,004"}', "point décimal"),
    ("costs: {long_rate: 1}", "costs.long_rate"),  # 100 %/an : 1 au lieu de 0.01 pour 1 %
    ("costs: {short_rate: -1.5}", "costs.short_rate"),
    ("candle_delay_seconds: -100", "candle_delay_seconds"),
    ('capital: "mille"', "capital"),
    ("capital: true", "capital"),
    ("capital:", "capital doit être un nombre, pas une valeur vide"),  # avant : TypeError de float()
    ("strategy: {name: {a: 1}}", "strategy.name"),
    ('strategy: {name: donchian, params: {entry: "cinquante"}}', "strategy.params.entry"),
    ('strategy: {name: donchian, params: {allow_short: "false"}}', "strategy.params.allow_short"),
    ("- mode: paper", "La configuration doit"),
]


@pytest.mark.parametrize("text,field", BAD_CONFIGS)
def test_config_values_are_type_and_range_checked(tmp_path, text, field):
    path = tmp_path / "config.yaml"
    path.write_text(text + "\n", encoding="utf-8")
    with pytest.raises(ValueError, match=re.escape(field)):
        load_config(path)


def test_yaml_quirks_are_read_as_meant(tmp_path):
    path = tmp_path / "config.yaml"
    path.write_text("capital: 1e3\n"                       # PyYAML : texte « 1e3 »
                    "exchange: {exchange_stops: off}\n"    # YAML : booléen faux
                    "notify: {telegram: no}\n"
                    "candle_delay_seconds: 30\n", encoding="utf-8")
    cfg = load_config(path)
    assert cfg.capital == 1000.0 and cfg.exchange.exchange_stops == "off"
    assert cfg.notify.telegram is False and cfg.candle_delay_seconds == 30
    # Même lecture pour une section seule (portefeuille de bots).
    assert _section(ExchangeConfig, yaml.safe_load("{exchange_stops: on}"), "exchange").exchange_stops == "on"


def test_negative_carry_is_a_rebate_not_a_typo(tmp_path):
    # Un « swap » du forex peut rapporter : portage négatif accepté, comme avant.
    path = tmp_path / "config.yaml"
    path.write_text("costs: {long_rate: -0.01, short_rate: -0.005}\n", encoding="utf-8")
    costs = load_config(path).costs
    assert (costs.long_rate, costs.short_rate) == (-0.01, -0.005)


@pytest.mark.parametrize("params,field", [
    ('{monthly: "false"}', "bot SOL/USD strategy.params.monthly"),  # texte « false » : vrai en Python
    ('{sma: "deux cents"}', "bot SOL/USD strategy.params.sma"),       # avant : TypeError obscure
])
def test_strategy_section_alone_checks_its_params(params, field):
    """Le portefeuille de bots lit chaque « strategy » avec _section, sans
    load_config : ses réglages sont vérifiés de la même façon."""
    data = yaml.safe_load(f"{{name: sma_filter, params: {params}}}")
    with pytest.raises(ValueError, match=re.escape(field)):
        _section(StrategyConfig, data, "bot SOL/USD strategy")
    ok = _section(StrategyConfig, yaml.safe_load("{name: sma_filter, params: {monthly: no, sma: 200.0}}"), "strategy")
    assert ok.params == {"monthly": False, "sma": 200}


def test_example_config_documents_exchange_stops_and_market_order_fees(tmp_path):
    text = (ROOT / "config.example.yaml").read_text(encoding="utf-8")
    assert yaml.safe_load(text)["exchange"]["exchange_stops"] == "auto"
    assert "auto | on | off" in text
    for value in ("auto", "on", "off"):  # chaque valeur documentée, écrite sans guillemets
        path = tmp_path / f"{value}.yaml"
        path.write_text(text.replace("exchange_stops: auto", f"exchange_stops: {value}"), encoding="utf-8")
        assert load_config(path).exchange.exchange_stops == value
    # Kraken depuis juillet 2026, premier palier : 0,80 % pour un ordre au marché (ceux du bot).
    costs = load_config(ROOT / "config.example.yaml").costs
    assert (costs.fee_rate, costs.slippage) == (0.008, 0.0005)


def test_run_forever_never_sleeps_a_negative_time(monkeypatch):
    class Stop(Exception):
        pass

    waits = []

    def sleep(seconds):
        if seconds < 0:
            raise ValueError("sleep length must be non-negative")  # comme time.sleep
        waits.append(seconds)
        raise Stop

    monkeypatch.setattr(live.time, "sleep", sleep)
    monkeypatch.setattr(live, "seconds_until_next_close", lambda *args: -5.0)
    trader = live.Trader(Config(), None, SimpleNamespace(describe=lambda: "test"), None, NullNotifier())
    trader.run_cycle = lambda: live.CycleReport()
    with pytest.raises(Stop):
        trader.run_forever()
    assert waits == [0.0]


# --------------------------------------------------------------------------- #
# .env
# --------------------------------------------------------------------------- #

DOTENV = (
    "\ufeffTBT_BOM=premier\r\n"
    "export TBT_EXPORT=v\r\n"
    "TBT_COMMENT=abc123 # ma clé\r\n"
    'TBT_QUOTED="valeur entre guillemets"\r\n'
    "TBT_B64=c2VjcmV0==\r\n"
    'TBT_QCOMMENT="val" # commentaire\r\n'
    "  TBT_SPACED = espacé  \r\n"
    "TBT_HASH=abc#123\r\n"
    "TBT_SINGLE='a # pas un commentaire'\r\n"
    "# une ligne de commentaire\r\n"
    "TBT_EMPTY=\r\n"
    "TBT_EMPTY_COMMENT= # à remplir\r\n"
    "TBT_PRESET=du fichier\r\n"
    "ligne sans signe égal\r\n"
    'TBT_UNCLOSED="secret-non-fermé\r\n'
)


def test_dotenv_reads_common_syntax(tmp_path, clean_env, caplog):
    clean_env.setenv("TBT_PRESET", "de l'environnement")
    path = tmp_path / ".env"
    path.write_bytes(DOTENV.encode("utf-8"))  # BOM et fins de ligne Windows
    load_dotenv(path)
    assert {k: v for k, v in os.environ.items() if k.startswith("TBT_")} == {
        "TBT_BOM": "premier", "TBT_EXPORT": "v", "TBT_COMMENT": "abc123",
        "TBT_QUOTED": "valeur entre guillemets", "TBT_B64": "c2VjcmV0==", "TBT_QCOMMENT": "val",
        "TBT_SPACED": "espacé", "TBT_HASH": "abc#123", "TBT_SINGLE": "a # pas un commentaire",
        "TBT_PRESET": "de l'environnement",  # jamais écrasée
    }
    assert not [k for k in os.environ if "export" in k or "\ufeff" in k]
    warnings = _warnings(caplog)
    assert len(warnings) == 2 and "ligne 14" in warnings[0] and "ligne 15" in warnings[1]
    assert "secret-non-fermé" not in caplog.text  # le contenu d'une ligne n'est jamais affiché


def test_dotenv_value_not_in_utf8_is_reported_not_garbled(tmp_path, clean_env, caplog):
    # Fichier enregistré en Latin-1 (Windows) : « é » n'y est pas de l'UTF-8.
    path = tmp_path / ".env"
    path.write_bytes("TBT_OK=abc # clé\nTBT_LATIN=mot-de-passe-é\n".encode("latin-1"))
    load_dotenv(path)
    assert os.environ.get("TBT_OK") == "abc"  # commentaire illisible : sans effet
    assert "TBT_LATIN" not in os.environ      # valeur faussée : ignorée, pas déformée en silence
    (warning,) = _warnings(caplog)
    assert "ligne 2" in warning and "UTF-8" in warning and "mot-de-passe" not in caplog.text


def test_dotenv_next_to_config_is_read_from_any_directory(tmp_path, clean_env, restore_logging):
    project = tmp_path / "bot"
    project.mkdir()
    (project / "config.yaml").write_text("mode: paper\n", encoding="utf-8")
    (project / ".env").write_text("TBT_KEY=dossier-de-config\nTBT_PRESET=fichier\n", encoding="utf-8")
    elsewhere = tmp_path / "ailleurs"  # cron sans « cd »
    elsewhere.mkdir()
    (elsewhere / ".env").write_text("TBT_KEY=dossier-courant\nTBT_CWD=oui\n", encoding="utf-8")
    clean_env.chdir(elsewhere)
    clean_env.setenv("TBT_PRESET", "environnement")
    assert cli.main(["status", "--config", str(project / "config.yaml"), "--offline"]) == 0
    assert os.environ["TBT_KEY"] == "dossier-de-config"
    assert os.environ["TBT_CWD"] == "oui"
    assert os.environ["TBT_PRESET"] == "environnement"


# --------------------------------------------------------------------------- #
# Ligne de commande
# --------------------------------------------------------------------------- #

@pytest.fixture
def candles_csv(tmp_path):
    path = tmp_path / "btc.csv"
    save_csv(make_candles(400, seed=5), path)
    return path


@pytest.mark.parametrize("args,expected", [
    (["backtest", "--capital", "0"], "--capital"),  # avant : 10 000 sans rien dire
    (["backtest", "--capital", "-100"], "--capital"),
    (["backtest", "--fee", "0.4"], "--fee"),
    # Avant : « Erreur : 'sharpe' ». Le nom fautif est donné (par la ligne de
    # commande, ou par walkforward.sweep quand il vérifie lui-même la grille).
    (["sweep", "--strategy", "donchian", "--grid", "entr=20,55"], "Paramètre(s) inconnu(s) pour donchian : ['entr']"),
    (["sweep", "--strategy", "trend", "--grid", "fast=100,200", "--grid", "slow=50,80"],
     "Grille de paramètres vide ou entièrement invalide (Il faut 1 < fast < slow)"),
    (["sweep", "--strategy", "donchian", "--grid", "entry=20,55", "--sort", "sharpee"], "--sort"),
    # Avant : « '<' not supported between instances of 'str' and 'int' ».
    (["sweep", "--strategy", "donchian", "--grid", "entry=abc"], "--grid entry doit être un nombre"),
    (["sweep", "--strategy", "donchian", "--grid", "entry=20,,55"], "--grid entry doit être un nombre, pas une valeur vide"),
    (["walkforward", "--strategy", "donchian", "--grid", "entry=abc"], "--grid entry doit être un nombre"),
    (["backtest", "--param", "entry=abc"], "--param entry doit être un nombre"),
    (["backtest", "--param", "allow_short=non"], "--param allow_short doit valoir true ou false"),  # avant : vrai
    (["simulate", "--symbol", "QQQ"], "BASE/COTATION"),
])
def test_cli_refuses_bad_input_clearly(tmp_path, candles_csv, restore_logging, capsys, args, expected):
    sim_dir = tmp_path / "sim"
    argv = [args[0], "--data", str(candles_csv), *args[1:]]
    if args[0] == "simulate":
        argv += ["--state-dir", str(sim_dir)]
    assert cli.main(argv) == 1
    assert expected in capsys.readouterr().err
    assert not sim_dir.exists()  # rien écrit sur le disque


def test_sweep_sorts_and_shows_the_requested_column(candles_csv, restore_logging, capsys):
    argv = ["sweep", "--data", str(candles_csv), "--strategy", "donchian", "--grid", "entry=20,55",
            "--sort", "sortino"]
    assert cli.main(argv) == 0
    header = capsys.readouterr().out.strip().splitlines()[0].split()
    assert header[0] == "entry" and "sortino" in header
