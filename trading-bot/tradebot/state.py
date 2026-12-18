"""État persistant du bot : son « grand livre » et la mémoire de la stratégie.

Le bot tient sa propre comptabilité (liquidités, quantité détenue) au lieu de
lire tout le solde du compte : il ne vend jamais plus que ce qu'il a acheté et
ne dépense jamais plus que le capital qui lui est confié.
"""

from __future__ import annotations

import csv
import fcntl
import json
import os
from contextlib import contextmanager
from dataclasses import asdict, dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterator


@dataclass
class BotState:
    mode: str
    symbol: str
    cash: float
    qty: float = 0.0
    peak_equity: float = 0.0
    stop_price: float | None = None
    stop_order_id: str | None = None
    memory: dict[str, Any] = field(default_factory=dict)
    halted: bool = False
    halt_reason: str | None = None
    last_candle: str | None = None  # heure d'ouverture de la dernière bougie traitée (ISO)
    created: str = field(default_factory=lambda: datetime.now(timezone.utc).isoformat())
    initial_capital: float = 0.0

    def equity(self, price: float) -> float:
        return self.cash + self.qty * price


class StateStore:
    def __init__(self, directory: str | Path) -> None:
        self.dir = Path(directory)
        self.dir.mkdir(parents=True, exist_ok=True)
        self.path = self.dir / "state.json"
        self.journal_path = self.dir / "trades.csv"

    def exists(self) -> bool:
        return self.path.exists()

    def load(self) -> BotState:
        data = json.loads(self.path.read_text())
        return BotState(**data)

    def save(self, state: BotState) -> None:
        """Écriture atomique : un arrêt brutal ne laisse jamais un fichier à moitié écrit."""
        tmp = self.path.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(asdict(state), indent=2, ensure_ascii=False))
        os.replace(tmp, self.path)

    def init(self, mode: str, symbol: str, capital: float) -> BotState:
        state = BotState(mode=mode, symbol=symbol, cash=capital, peak_equity=capital, initial_capital=capital)
        self.save(state)
        return state

    def journal(self, row: dict[str, Any]) -> None:
        """Ajoute une ligne au journal des ordres (utile aussi pour les impôts)."""
        new = not self.journal_path.exists()
        with self.journal_path.open("a", newline="") as f:
            writer = csv.DictWriter(f, fieldnames=list(row))
            if new:
                writer.writeheader()
            writer.writerow(row)

    @contextmanager
    def lock(self) -> Iterator[None]:
        """Empêche deux instances du bot de tourner en même temps sur le même état."""
        lock_path = self.dir / "bot.lock"
        with lock_path.open("w") as f:
            try:
                fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                raise RuntimeError(f"Une autre instance du bot utilise déjà {self.dir}") from None
            try:
                yield
            finally:
                fcntl.flock(f, fcntl.LOCK_UN)
