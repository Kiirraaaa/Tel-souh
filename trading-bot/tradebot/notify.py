"""Notifications : journal local et, en option, Telegram.

Une notification qui échoue ne doit jamais interrompre le bot.
"""

from __future__ import annotations

import logging
import os

import requests

log = logging.getLogger("tradebot")


class Notifier:
    def __init__(self, telegram: bool = False) -> None:
        self.token = os.environ.get("TELEGRAM_BOT_TOKEN") if telegram else None
        self.chat_id = os.environ.get("TELEGRAM_CHAT_ID") if telegram else None
        if telegram and not (self.token and self.chat_id):
            log.warning("Telegram activé mais TELEGRAM_BOT_TOKEN ou TELEGRAM_CHAT_ID manquant")

    def send(self, text: str, level: int = logging.INFO) -> None:
        log.log(level, text)
        if not (self.token and self.chat_id):
            return
        try:
            requests.post(
                f"https://api.telegram.org/bot{self.token}/sendMessage",
                json={"chat_id": self.chat_id, "text": text[:4000]},
                timeout=10,
            )
        except requests.RequestException as exc:
            log.warning("Notification Telegram impossible : %s", exc)


class NullNotifier(Notifier):
    def __init__(self) -> None:
        super().__init__(telegram=False)
