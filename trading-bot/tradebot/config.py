"""Lecture et validation de config.yaml."""

from __future__ import annotations

import logging
import math
import os
import re
from dataclasses import MISSING, asdict, dataclass, field
from pathlib import Path
from typing import Any

import yaml

from .backtest import Costs
from .risk import RiskLimits
from .strategies import REGISTRY, build_strategy
from .timeframes import timeframe_ms

log = logging.getLogger("tradebot")

LIVE_CONFIRM_ENV = "TRADEBOT_CONFIRM_LIVE"
# Frais ou glissement de 5 % par ordre ou plus : sans doute une faute de
# frappe (0.4 au lieu de 0.004 pour 0,40 %).
MAX_ORDER_COST = 0.05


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
    # Résumé à chaque bougie, même sans ordre (sinon : seulement après un
    # ordre ou un stop, et à chaque bougie tant que le bot est arrêté ; les
    # erreurs sont toujours signalées).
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
        if not 0 < self.capital < math.inf:
            raise ValueError("capital doit être positif")
        if not 0 <= self.candle_delay_seconds < math.inf:
            # Négatif, le bot se réveillerait avant la clôture et agirait une bougie en retard.
            raise ValueError("candle_delay_seconds doit être positif ou nul (attente après la clôture, en secondes)")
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
        if self.risk.stale_bars < 1:
            raise ValueError("risk.stale_bars doit valoir au moins 1 (à 0, toute bougie serait « périmée »)")
        validate_costs(self.costs)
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


def validate_costs(costs: Costs, labels: dict[str, str] | None = None) -> None:
    """Frais et glissement par ordre dans [0, 5 %[, portage annuel dans
    ]-100 %, 100 %[ (négatif : un portage qui rapporte, comme certains
    « swaps » du forex)."""
    for name in ("fee_rate", "slippage"):
        value = getattr(costs, name)
        if not 0 <= value < MAX_ORDER_COST:
            label = (labels or {}).get(name, f"costs.{name}")
            example = "0.004 pour 0,40 %" if name == "fee_rate" else "0.0005 pour 0,05 %"
            raise ValueError(f"{label} doit être positif ou nul et inférieur à {MAX_ORDER_COST:g} "
                             f"(ex. {example} par ordre), pas {value!r}")
    for name in ("short_rate", "long_rate"):
        value = getattr(costs, name)
        if not -1 < value < 1:
            label = (labels or {}).get(name, f"costs.{name}")
            raise ValueError(f"{label} doit être compris entre -1 et 1 (ex. 0.01 pour 1 % par an ; "
                             f"négatif si le portage rapporte), pas {value!r}")


_NUMBER = re.compile(r"[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?")


def _shown(value: Any) -> str:
    return "une valeur vide" if value is None else repr(value)


def _typed(where: str, value: Any, default: Any) -> Any:
    """Valeur lue dans le YAML (ou sur la ligne de commande), vérifiée d'après
    le type de la valeur par défaut."""
    if isinstance(default, bool):
        # Pas de texte : « "false" » entre guillemets, ou « non », serait vrai.
        if not isinstance(value, bool):
            quoted = isinstance(value, str) and value.strip().lower() in ("true", "false", "yes", "no", "on", "off")
            raise ValueError(f"{where} doit valoir true ou false{' (sans guillemets)' if quoted else ''}, "
                             f"pas {_shown(value)}")
        return value
    if isinstance(default, (int, float)):
        number = value
        if isinstance(value, str) and _NUMBER.fullmatch(value.strip()):
            number = float(value)  # PyYAML lit « 1e3 » comme un texte
        if isinstance(number, bool) or not isinstance(number, (int, float)) or not math.isfinite(number):
            hint = " (point décimal : 0.004, pas 0,004)" if isinstance(value, str) and "," in value else ""
            raise ValueError(f"{where} doit être un nombre{hint}, pas {_shown(value)}")
        if isinstance(default, int):
            if number != int(number):
                raise ValueError(f"{where} doit être un nombre entier, pas {value!r}")
            return int(number)
        return float(number)
    if isinstance(default, str):
        if not isinstance(value, str):
            raise ValueError(f"{where} doit être un texte, pas {_shown(value)}")
        return value
    if isinstance(default, dict):
        if value is None:
            return {}
        if not isinstance(value, dict):
            raise ValueError(f"{where} doit être une liste de paires « clé: valeur », pas {value!r}")
    return value


def typed_params(strategy: str, params: dict[str, Any], where: str = "strategy.params.") -> dict[str, Any]:
    """Réglages d'une stratégie vérifiés d'après le type de ses valeurs par
    défaut (un réglage inconnu est laissé à la stratégie, qui le refuse)."""
    defaults = getattr(REGISTRY.get(strategy), "defaults", {})
    return {k: _typed(f"{where}{k}", v, defaults[k]) if k in defaults else v for k, v in params.items()}


def _default(cls, name: str) -> Any:
    f = cls.__dataclass_fields__[name]
    return f.default_factory() if f.default is MISSING else f.default


def _section(cls, data: dict[str, Any] | None, name: str):
    if data is None:
        data = {}
    if not isinstance(data, dict):
        raise ValueError(f"« {name} » doit être une section de paires « clé: valeur » (voir config.example.yaml), "
                         f"pas {data!r}")
    known = set(cls.__dataclass_fields__)
    unknown = set(data) - known
    if unknown:
        raise ValueError(f"Clé(s) inconnue(s) dans « {name} » : {sorted(unknown)}")
    if cls is ExchangeConfig and isinstance(data.get("exchange_stops"), bool):
        # YAML lit on et off sans guillemets comme des booléens.
        data = {**data, "exchange_stops": "on" if data["exchange_stops"] else "off"}
    section = cls(**{k: _typed(f"{name}.{k}", v, _default(cls, k)) for k, v in data.items()})
    if cls is StrategyConfig:
        # Ici plutôt que dans load_config : toute section « strategy » lue
        # (portefeuille de bots compris) a ses réglages vérifiés.
        section.params = typed_params(section.name, section.params, f"{name}.params.")
    return section


def load_config(path: str | Path) -> Config:
    raw = yaml.safe_load(Path(path).read_text(encoding="utf-8")) or {}
    if not isinstance(raw, dict):
        raise ValueError("La configuration doit être une liste de paires « clé: valeur » (voir config.example.yaml)")
    top = set(Config.__dataclass_fields__)
    unknown = set(raw) - top
    if unknown:
        raise ValueError(f"Clé(s) inconnue(s) dans la configuration : {sorted(unknown)}")
    scalars = ("mode", "capital", "state_dir", "candle_delay_seconds")
    cfg = Config(
        **{k: _typed(k, raw[k], _default(Config, k)) for k in scalars if k in raw},
        exchange=_section(ExchangeConfig, raw.get("exchange"), "exchange"),
        strategy=_section(StrategyConfig, raw.get("strategy"), "strategy"),
        risk=_section(RiskLimits, raw.get("risk"), "risk"),
        costs=_section(Costs, raw.get("costs"), "costs"),
        notify=_section(NotifyConfig, raw.get("notify"), "notify"),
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
    """Charge un fichier .env (CLE=valeur), sans écraser l'environnement.

    Accepte « export CLE=valeur », une valeur entre guillemets simples ou
    doubles (prise telle quelle jusqu'au guillemet fermant), un commentaire
    en fin de ligne (« # » précédé d'une espace, hors guillemets), les fins
    de ligne Windows et l'indicateur d'ordre des octets (BOM). Une valeur
    vide ne définit rien. Une ligne illisible est signalée par son numéro,
    jamais par son contenu (ce peut être un secret).
    """
    p = Path(path)
    if not p.is_file():
        return
    # Un caractère non UTF-8 dans un commentaire ne bloque rien ; dans une
    # valeur, il la fausserait : la ligne est ignorée et signalée.
    for number, line in enumerate(p.read_text(encoding="utf-8-sig", errors="replace").splitlines(), 1):
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        try:
            key, value = _dotenv_pair(line)
            if "\ufffd" in key + value:
                raise ValueError("caractères illisibles, enregistrez le fichier en UTF-8")
        except ValueError as exc:
            log.warning("%s, ligne %d ignorée : %s", p, number, exc)
            continue
        if value:
            os.environ.setdefault(key, value)


_DOTENV_KEY = re.compile(r"[^\s=#'\"]+")


def _dotenv_pair(line: str) -> tuple[str, str]:
    """(clé, valeur) d'une ligne non vide d'un fichier .env."""
    export = re.match(r"export\s+", line)
    if export:
        line = line[export.end():]
    key, sep, rest = line.partition("=")
    key = key.strip()
    if not sep or not _DOTENV_KEY.fullmatch(key):
        raise ValueError("attendu CLE=valeur")
    value = rest.lstrip()
    if value[:1] in ("'", '"'):
        end = value.find(value[0], 1)
        if end < 0:
            raise ValueError("guillemet non fermé")
        after = value[end + 1:].strip()
        if after and not after.startswith("#"):
            raise ValueError("texte après le guillemet fermant")
        return key, value[1:end]
    # Sans guillemets, « # » précédé d'une espace commence un commentaire.
    return key, re.split(r"\s#", rest, maxsplit=1)[0].strip()
