"""Interface commune des stratégies.

Une stratégie travaille en deux temps :

1. `prepare(df)` calcule ses indicateurs sur tout l'historique, de façon
   vectorisée et causale ;
2. `decide(row, ctx)` est appelée à la clôture de chaque bougie, avec la seule
   ligne de cette bougie et l'état courant. Elle renvoie l'exposition voulue
   pour la bougie suivante et, si une position est ouverte, le stop de
   protection.

Le backtest, le mode papier et le mode réel appellent exactement ces deux
méthodes : ce qui a été testé est ce qui tourne.

En option, `outlook(row, ctx)` dit en une phrase ce qui déclenchera la
prochaine décision (« Achat si une clôture dépasse 95 400 USD »), pour le
résumé envoyé au téléphone. Appelée juste après `decide` avec la même ligne
et la mémoire mise à jour, elle ne voit que ce que la décision a vu : les
niveaux annoncés sont exactement ceux qu'appliquera la clôture suivante
(vérifié par tests/test_daily_summary.py).
"""

from __future__ import annotations

from abc import ABC, abstractmethod
from dataclasses import dataclass, field
from typing import Any, Mapping

import pandas as pd

from ..timeframes import infer_periods_per_year


@dataclass
class Signal:
    # Part du capital à détenir en actif (0 = tout en liquidités, 1 = tout investi).
    target_exposure: float
    # Prix de déclenchement du stop pour la bougie suivante (None : pas de stop).
    stop_price: float | None
    reason: str


@dataclass
class Outlook:
    """Prochaine décision possible, en clair."""

    text: str
    # Prix de déclenchement cités dans le texte (nom -> prix), exactement
    # ceux de la stratégie : les tests les vérifient sans relire le texte.
    levels: dict[str, float] = field(default_factory=dict)

    def __str__(self) -> str:
        return self.text


@dataclass
class Context:
    in_position: bool
    # Vrai si le stop s'est déclenché pendant la bougie qui vient de se clôturer.
    stopped_out: bool = False
    # Mémoire propre à la stratégie, conservée d'une bougie à l'autre (et
    # enregistrée sur disque en mode papier/réel).
    memory: dict[str, Any] = field(default_factory=dict)
    # Sens de la position : 1 acheteur, -1 vendeur à découvert, 0 aucune.
    position: int = 0

    def __post_init__(self) -> None:
        if self.position == 0 and self.in_position:
            self.position = 1


class Strategy(ABC):
    name = "base"
    defaults: dict[str, Any] = {}

    def __init__(self, timeframe: str = "1d", **params: Any) -> None:
        unknown = set(params) - set(self.defaults)
        if unknown:
            raise ValueError(f"Paramètre(s) inconnu(s) pour {self.name} : {sorted(unknown)}")
        self.timeframe = timeframe
        self.params = {**self.defaults, **params}
        self.validate()

    def validate(self) -> None:
        """Vérifie les paramètres ; à surcharger."""

    @property
    def allows_short(self) -> bool:
        return bool(self.params.get("allow_short", False))

    def ppy(self, df: pd.DataFrame) -> float:
        """Bougies par an (252 pour les actions et le forex, 365 pour la crypto)."""
        return infer_periods_per_year(df.index, self.timeframe)

    @property
    @abstractmethod
    def warmup(self) -> int:
        """Nombre de bougies nécessaires avant la première décision valable."""

    @abstractmethod
    def prepare(self, df: pd.DataFrame) -> pd.DataFrame:
        """Ajoute les colonnes d'indicateurs. Ne doit jamais regarder vers l'avant."""

    @abstractmethod
    def decide(self, row: Mapping[str, float], ctx: Context) -> Signal:
        """Décision à la clôture de la bougie `row`."""

    def outlook(self, row: Mapping[str, float], ctx: Context, unit: str = "") -> Outlook | None:
        """Ce qui déclenchera la prochaine décision, d'après la ligne `row` et
        le contexte après `decide` (position réellement détenue, mémoire).
        `unit` : devise des prix cités. None : rien à annoncer."""
        return None

    def span(self, bars: int) -> str:
        """« 200 jours » pour des bougies journalières, sinon « 200 bougies »."""
        unit = {"1d": "jours", "1w": "semaines"}.get(self.timeframe, "bougies")
        return f"{bars} {unit}"

    def describe(self) -> str:
        args = ", ".join(f"{k}={v}" for k, v in self.params.items())
        return f"{self.name}({args})"
