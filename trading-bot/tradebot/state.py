"""État persistant du bot : son « grand livre » et la mémoire de la stratégie.

Le bot tient sa propre comptabilité (liquidités, quantité détenue) au lieu de
lire tout le solde du compte : il ne vend jamais plus que ce qu'il a acheté et
ne dépense jamais plus que le capital qui lui est confié.
"""

from __future__ import annotations

import csv
import json
import logging
import os
from contextlib import contextmanager
from dataclasses import asdict, dataclass, field, fields
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterator

log = logging.getLogger("tradebot")

# Colonnes du journal des ordres (trades.csv), dans l'ordre.
JOURNAL_FIELDS = [
    "time", "candle", "mode", "symbol", "side", "qty", "price", "value", "fee", "fee_currency",
    "fee_native", "quote", "order_id", "client_id", "reason", "cash_after", "qty_after", "equity_after",
]

# Colonnes du relevé de capital (equity.csv) : une ligne par bougie traitée.
EQUITY_FIELDS = ["time", "candle", "price", "cash", "qty", "equity", "action"]

# Fichier témoin d'un dossier de simulation : le vrai bot refuse de s'en servir.
SIMULATION_MARKER = "SIMULATION"


@dataclass
class BotState:
    mode: str
    symbol: str
    cash: float
    qty: float = 0.0
    peak_equity: float = 0.0
    # Niveau du stop voulu par la stratégie (vérifié sur les bougies si aucun
    # stop n'est posé chez la plateforme).
    stop_price: float | None = None
    # Stop posé chez la plateforme : identifiant (« papier » en mode papier),
    # prix de déclenchement, quantité couverte, part déjà exécutée et comptée.
    stop_order_id: str | None = None
    stop_order_price: float | None = None
    stop_qty: float = 0.0
    stop_filled: float = 0.0
    # Identifiant client du dernier stop envoyé : permet de le retrouver si la
    # réponse de la plateforme s'est perdue.
    stop_client_id: str | None = None
    # Un stop a soldé la position depuis la dernière décision de la stratégie.
    stopped: bool = False
    # Ordre envoyé dont l'issue n'est pas encore connue (réponse perdue,
    # plantage pendant l'envoi). Tant qu'il existe, aucun autre ordre ne part :
    # le cycle suivant le retrouve par son identifiant client.
    pending: dict[str, Any] | None = None
    # Actif présent sur le compte en dehors du bot (mesuré au démarrage en
    # réel) : sert à repérer des achats que le bot n'aurait pas enregistrés.
    outside_base: float = 0.0
    memory: dict[str, Any] = field(default_factory=dict)
    halted: bool = False
    halt_reason: str | None = None
    last_candle: str | None = None  # heure d'ouverture de la dernière bougie traitée (ISO)
    last_price: float | None = None  # clôture de cette bougie : valeur du capital entre deux cycles
    created: str = field(default_factory=lambda: datetime.now(timezone.utc).isoformat())
    initial_capital: float = 0.0
    # Plus forte baisse depuis un sommet, mesurée à chaque bougie traitée
    # (None : état antérieur, recalculée une fois d'après equity.csv).
    max_drawdown: float | None = None
    # Sommet atteint pendant un arrêt, pour le résumé seulement : le
    # coupe-circuit garde peak_equity. Oublié à la reprise.
    halt_peak: float | None = None

    def equity(self, price: float) -> float:
        return self.cash + self.qty * price

    def clear_stop_order(self) -> None:
        self.stop_order_id = None
        self.stop_order_price = None
        self.stop_qty = 0.0
        self.stop_filled = 0.0


@contextmanager
def file_lock(path: Path, what: str) -> Iterator[None]:
    """Verrou exclusif non bloquant sur `path` (Linux, macOS et Windows)."""
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("a+") as f:
        try:
            if os.name == "nt":
                import msvcrt

                f.seek(0)
                msvcrt.locking(f.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl

                fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            raise RuntimeError(f"Une autre instance du bot utilise déjà {what}") from None
        try:
            yield
        finally:
            if os.name == "nt":
                import msvcrt

                f.seek(0)
                msvcrt.locking(f.fileno(), msvcrt.LK_UNLCK, 1)
            else:
                import fcntl

                fcntl.flock(f, fcntl.LOCK_UN)


class StateStore:
    def __init__(self, directory: str | Path, simulation: bool = False) -> None:
        self.dir = Path(directory)
        self.simulation = simulation
        self.dir.mkdir(parents=True, exist_ok=True)
        self.path = self.dir / "state.json"
        self.journal_path = self.dir / "trades.csv"
        self.equity_path = self.dir / "equity.csv"
        marker = self.dir / SIMULATION_MARKER
        if simulation:
            marker.write_text("Dossier d'une simulation : ne pas utiliser pour le bot papier ou réel.\n", encoding="utf-8")
        elif marker.exists():
            raise RuntimeError(
                f"{self.dir} contient une simulation (fichier {SIMULATION_MARKER}) : "
                "choisissez un autre state_dir pour le bot papier ou réel."
            )

    def exists(self) -> bool:
        return self.path.exists()

    def load(self) -> BotState:
        data = json.loads(self.path.read_text(encoding="utf-8"))
        known = {f.name for f in fields(BotState)}
        unknown = set(data) - known
        if unknown:
            log.warning("Champs inconnus ignorés dans %s : %s", self.path, sorted(unknown))
        return BotState(**{k: v for k, v in data.items() if k in known})

    def save(self, state: BotState) -> None:
        """Écriture atomique : un arrêt brutal ne laisse jamais un fichier à moitié écrit."""
        tmp = self.path.with_suffix(".json.tmp")
        with tmp.open("w", encoding="utf-8") as f:
            f.write(json.dumps(asdict(state), indent=2, ensure_ascii=False))
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, self.path)

    def init(self, mode: str, symbol: str, capital: float, outside_base: float = 0.0) -> BotState:
        state = BotState(mode=mode, symbol=symbol, cash=capital, peak_equity=capital,
                         initial_capital=capital, outside_base=outside_base, max_drawdown=0.0)
        self.save(state)
        return state

    def journal(self, row: dict[str, Any]) -> None:
        """Ajoute une ligne au journal des ordres (utile aussi pour les impôts)."""
        columns = JOURNAL_FIELDS + [k for k in row if k not in JOURNAL_FIELDS]
        if self.journal_path.exists():
            with self.journal_path.open(newline="", encoding="utf-8") as f:
                header = next(csv.reader(f), [])
            if set(columns) <= set(header):
                columns = header
            else:
                self._migrate_journal(header, columns)
        new = not self.journal_path.exists()
        with self.journal_path.open("a", newline="", encoding="utf-8") as f:
            writer = csv.DictWriter(f, fieldnames=columns, restval="")
            if new:
                writer.writeheader()
            writer.writerow(row)

    def record_equity(self, row: dict[str, Any]) -> None:
        """Relevé du capital à chaque bougie traitée (courbe de capital du bot)."""
        new = not self.equity_path.exists()
        with self.equity_path.open("a", newline="", encoding="utf-8") as f:
            writer = csv.DictWriter(f, fieldnames=EQUITY_FIELDS, restval="", extrasaction="ignore")
            if new:
                writer.writeheader()
            writer.writerow(row)

    def equity_curve(self) -> list[dict[str, str]]:
        if not self.equity_path.exists():
            return []
        with self.equity_path.open(newline="", encoding="utf-8") as f:
            return list(csv.DictReader(f))

    def _migrate_journal(self, header: list[str], columns: list[str]) -> None:
        """Réécrit un ancien journal avec les colonnes actuelles (rien n'est perdu)."""
        with self.journal_path.open(newline="", encoding="utf-8") as f:
            rows = list(csv.DictReader(f))
        columns[:] = columns + [c for c in header if c not in columns]
        tmp = self.journal_path.with_suffix(".csv.tmp")
        with tmp.open("w", newline="", encoding="utf-8") as f:
            writer = csv.DictWriter(f, fieldnames=columns, restval="")
            writer.writeheader()
            writer.writerows(rows)
        os.replace(tmp, self.journal_path)

    @contextmanager
    def lock(self) -> Iterator[None]:
        """Empêche deux instances du bot de tourner en même temps sur le même état."""
        with file_lock(self.dir / "bot.lock", str(self.dir)):
            yield
