"""Lecture et validation de config.yaml."""

from __future__ import annotations

import os
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any

import yaml

from .backtest import Costs
from .risk import RiskLimits
from .strategies import build_strategy
from .timeframes import timeframe_ms

LIVE_CONFIRM_ENV = "TRADEBOT_CONFIRM_LIVE"


@dataclass
class ExchangeConfig:
    id: str = "kraken"
    symbol: str = "BTC/USD"
    timeframe: str = "1d"
    api_key_env: str = "TRADEBOT_API_KEY"
    api_secret_env: str = "TRADEBOT_API_SECRET"
    sandbox: bool = False
    options: dict[str, Any] = field(default_factory=dict)
    # Stops posés chez la plateforme : auto (oui sur les plateformes testées
    # avec le bot, sinon stop vérifié à chaque bougie), on (forcer), off.
    exchange_stops: str = "auto"


@dataclass
class StrategyConfig:
    name: str = "donchian"
    params: dict[str, Any] = field(default_factory=dict)


@dataclass
class NotifyConfig:
    telegram: bool = False
    # Message à chaque bougie, même sans ordre (sinon : seulement les ordres,
    # stops et erreurs).
    heartbeat: bool = False


@dataclass
class Config:
    mode: str = "paper"
    # Capital confié au bot, en devise de cotation (USD pour BTC/USD). Le bot ne
    # gère que cette somme et ce qu'il a lui-même acheté : le reste du compte
    # n'est jamais touché.
    capital: float = 1000.0
    exchange: ExchangeConfig = field(default_factory=ExchangeConfig)
    strategy: StrategyConfig = field(default_factory=StrategyConfig)
    risk: RiskLimits = field(default_factory=RiskLimits)
    costs: Costs = field(default_factory=Costs)
    notify: NotifyConfig = field(default_factory=NotifyConfig)
    state_dir: str = "state"
    # Attente après la clôture d'une bougie avant d'agir, le temps que la
    # plateforme la publie.
    candle_delay_seconds: int = 60

    def validate(self) -> None:
        if self.mode not in ("paper", "live"):
            raise ValueError("mode doit valoir « paper » ou « live »")
        if self.capital <= 0:
            raise ValueError("capital doit être positif")
        timeframe_ms(self.exchange.timeframe)
        if "/" not in self.exchange.symbol:
            raise ValueError("symbol au format ccxt, ex. BTC/USD")
        if ":" in self.exchange.symbol:
            raise ValueError(
                f"{self.exchange.symbol} est un contrat dérivé (format BASE/COTATION:RÈGLEMENT) : "
                "le bot n'achète qu'au comptant, sans levier (ex. BTC/USD)"
            )
        if self.exchange.exchange_stops not in ("auto", "on", "off"):
            raise ValueError("exchange.exchange_stops doit valoir auto, on ou off")
        self.risk.validate()
        strategy = build_strategy(self.strategy.name, self.exchange.timeframe, self.strategy.params)
        if strategy.allows_short:
            raise ValueError(
                "allow_short : la vente à découvert n'existe que dans le labo et le backtest ; "
                "le bot papier/réel achète uniquement (crypto au comptant)"
            )

    @property
    def base(self) -> str:
        return self.exchange.symbol.split("/")[0]

    @property
    def quote(self) -> str:
        return self.exchange.symbol.split("/")[1].split(":")[0]

    @property
    def state_path(self) -> Path:
        return Path(self.state_dir)

    def build_strategy(self):
        return build_strategy(self.strategy.name, self.exchange.timeframe, self.strategy.params)

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


def _section(cls, data: dict[str, Any] | None, name: str):
    data = data or {}
    known = set(cls.__dataclass_fields__)
    unknown = set(data) - known
    if unknown:
        raise ValueError(f"Clé(s) inconnue(s) dans « {name} » : {sorted(unknown)}")
    return cls(**data)


def load_config(path: str | Path) -> Config:
    raw = yaml.safe_load(Path(path).read_text()) or {}
    top = set(Config.__dataclass_fields__)
    unknown = set(raw) - top
    if unknown:
        raise ValueError(f"Clé(s) inconnue(s) dans la configuration : {sorted(unknown)}")
    cfg = Config(
        mode=raw.get("mode", "paper"),
        capital=float(raw.get("capital", 1000.0)),
        exchange=_section(ExchangeConfig, raw.get("exchange"), "exchange"),
        strategy=_section(StrategyConfig, raw.get("strategy"), "strategy"),
        risk=_section(RiskLimits, raw.get("risk"), "risk"),
        costs=_section(Costs, raw.get("costs"), "costs"),
        notify=_section(NotifyConfig, raw.get("notify"), "notify"),
        state_dir=raw.get("state_dir", "state"),
        candle_delay_seconds=int(raw.get("candle_delay_seconds", 60)),
    )
    # Un chemin relatif est relatif au fichier de configuration, pas au
    # dossier d'où l'on lance la commande (important avec cron).
    state = Path(cfg.state_dir)
    if not state.is_absolute():
        cfg.state_dir = str((Path(path).resolve().parent / state))
    cfg.validate()
    return cfg


def live_confirmed() -> bool:
    return os.environ.get(LIVE_CONFIRM_ENV, "").strip().lower() in ("oui", "yes", "1", "true")


def load_dotenv(path: str | Path = ".env") -> None:
    """Charge un fichier .env minimal (CLE=valeur), sans écraser l'environnement."""
    p = Path(path)
    if not p.exists():
        return
    for line in p.read_text().splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, _, value = line.partition("=")
        value = value.strip().strip('"').strip("'")
        if value:
            os.environ.setdefault(key.strip(), value)
