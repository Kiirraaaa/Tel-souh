"""Notifications : journal local et, en option, Telegram.

Une notification qui échoue ne doit jamais interrompre le bot.
"""

from __future__ import annotations

import logging
import os
import re
from pathlib import Path

import requests

log = logging.getLogger("tradebot")

# Jeton d'un bot Telegram dans une adresse (« bot123456:ABC-def… »), même
# encodé (« %3A »).
_TOKEN_RE = re.compile(r"bot\d+(?::|%3A)[\w-]+", re.IGNORECASE)
# Morceaux d'un jeton (identifiant du bot, secret) : lettres, chiffres, « _ »
# et « - », jamais encodés dans une adresse.
_TOKEN_PIECE = re.compile(r"[\w-]{8,}")


class Notifier:
    def __init__(self, telegram: bool = False) -> None:
        env = os.environ if telegram else {}
        # Sans espace ni fin de ligne autour : encodés dans l'adresse (« %20 »),
        # ils fausseraient l'appel et le jeton échapperait au masquage.
        self.token = (env.get("TELEGRAM_BOT_TOKEN") or "").strip() or None
        self.chat_id = (env.get("TELEGRAM_CHAT_ID") or "").strip() or None
        if telegram and not (self.token and self.chat_id):
            log.warning("Telegram activé mais TELEGRAM_BOT_TOKEN ou TELEGRAM_CHAT_ID manquant")

    def _redact(self, text: str) -> str:
        """Retire le jeton du bot : il fait partie de l'adresse appelée, donc
        des messages d'erreur de requests. Le jeton entier, puis chacun de ses
        morceaux : un caractère parasite (guillemets gardés par un fichier
        d'environnement de Docker ou par « set » sous Windows, espace) est
        encodé dans l'adresse (« %22 », « %20 ») et le jeton n'y figure plus
        tel quel."""
        if self.token:
            for secret in sorted({self.token, *_TOKEN_PIECE.findall(self.token)}, key=len, reverse=True):
                text = text.replace(secret, "***")
        return _TOKEN_RE.sub("bot***", text)

    def send(self, text: str, level: int = logging.INFO) -> None:
        log.log(level, text)
        if not (self.token and self.chat_id):
            return
        try:
            resp = requests.post(
                f"https://api.telegram.org/bot{self.token}/sendMessage",
                json={"chat_id": self.chat_id, "text": text[:4000]},
                timeout=10,
            )
            error = _refusal(resp)
        except Exception as exc:  # réseau, DNS, TLS... : rien ne doit remonter jusqu'au bot
            error = f"{type(exc).__name__}: {exc}"
        if error:
            # Jamais le jeton dans bot.log : quiconque le lit pourrait se faire passer pour le bot.
            log.warning("Notification Telegram impossible : %s", self._redact(error))


def _refusal(resp) -> str | None:
    """None si Telegram a accepté le message, sinon la raison du refus."""
    try:
        data = resp.json()
    except ValueError:
        data = None
    if resp.status_code == 200 and isinstance(data, dict) and data.get("ok") is True:
        return None
    detail = data.get("description") if isinstance(data, dict) else None
    return (f"refusée par Telegram (HTTP {resp.status_code}, {detail or resp.reason or 'sans détail'}) ; "
            "vérifiez TELEGRAM_BOT_TOKEN et TELEGRAM_CHAT_ID")


def notify_once(notifier: Notifier, marker: Path, error: str | None, message: str = "",
                recovered: str = "") -> None:
    """Erreur qui dure : signalée une fois, puis son rétablissement.

    Cron relance le bot tous les quarts d'heure : sans cela, la même erreur
    partirait à chaque passage. Le fichier témoin `marker` garde le texte de
    la dernière erreur signalée. `error` : ce texte (un texte différent est
    signalé à nouveau), ou None quand tout s'est bien passé : `recovered` est
    alors envoyé si une erreur avait été signalée."""
    if error is None:
        if marker.exists():
            marker.unlink(missing_ok=True)
            notifier.send(recovered)
        return
    try:
        previous = marker.read_text(encoding="utf-8")
    except OSError:
        previous = ""
    if error != previous:
        notifier.send(message, logging.ERROR)
        try:
            marker.write_text(error, encoding="utf-8")
        except OSError as exc:
            log.warning("Écriture de %s impossible : %s", marker, exc)


class NullNotifier(Notifier):
    def __init__(self) -> None:
        super().__init__(telegram=False)
