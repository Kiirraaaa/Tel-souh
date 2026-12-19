"""Règles de taille d'ordre et garde-fous, communes au backtest et au réel."""

from __future__ import annotations

from dataclasses import dataclass


@dataclass
class RiskLimits:
    # Écart minimal (en part du capital) entre exposition voulue et actuelle
    # pour déclencher un rééquilibrage : évite de payer des frais pour ajuster
    # 3 % de la position. L'entrée et la sortie complètes ne sont jamais filtrées.
    rebalance_threshold: float = 0.20
    # Ordre minimal, en devise de cotation (sous ce seuil, la plateforme refuse).
    min_order_value: float = 10.0
    # Ordre maximal, en devise de cotation (0 = pas de plafond). Protège d'un
    # bug qui voudrait acheter 100 fois trop.
    max_order_value: float = 0.0
    # Coupe-circuit : si le capital du bot recule de plus de cette fraction
    # depuis son sommet, il vend tout et s'arrête jusqu'à intervention manuelle.
    max_drawdown_halt: float = 0.45
    # Données trop anciennes : on ne trade pas si la dernière bougie clôturée a
    # plus de `stale_bars` unités de retard.
    stale_bars: int = 2

    def validate(self) -> None:
        if not 0 <= self.rebalance_threshold < 1:
            raise ValueError("rebalance_threshold doit être dans [0, 1[")
        if self.min_order_value < 0 or self.max_order_value < 0:
            raise ValueError("Les montants d'ordre doivent être positifs")
        if not 0 < self.max_drawdown_halt <= 1:
            raise ValueError("max_drawdown_halt doit être dans ]0, 1]")


def plan_rebalance(
    target_exposure: float,
    equity: float,
    position_value: float,
    limits: RiskLimits,
) -> float:
    """Montant à acheter (> 0) ou à vendre (< 0), en devise de cotation ; 0 = rien.

    `target_exposure` va de -1 (100 % vendu à découvert) à 1 (100 % investi) ;
    `position_value` est négative pour une position courte.

    * position nulle et cible non nulle : entrée complète ;
    * cible nulle : sortie complète, quel que soit le montant ;
    * changement de sens (acheteur <-> vendeur) : sortie puis entrée complètes ;
    * sinon, ajustement seulement si l'écart dépasse `rebalance_threshold`.
    """
    if equity <= 0:
        return 0.0
    target_exposure = max(-1.0, min(1.0, target_exposure))
    target_value = target_exposure * equity
    delta = target_value - position_value

    if target_exposure == 0.0:
        return -position_value if position_value != 0 else 0.0
    if position_value == 0 or (position_value > 0) != (target_exposure > 0):
        if abs(target_value) >= limits.min_order_value:
            return delta
        return -position_value if position_value != 0 else 0.0
    if abs(delta) / equity < limits.rebalance_threshold:
        return 0.0
    if abs(delta) < limits.min_order_value:
        return 0.0
    return delta


def cap_order(delta: float, limits: RiskLimits) -> float:
    """Applique le plafond d'ordre (les ventes de sortie ne sont pas plafonnées)."""
    if limits.max_order_value and delta > limits.max_order_value:
        return limits.max_order_value
    return delta


def drawdown(equity: float, peak: float) -> float:
    return 0.0 if peak <= 0 else max(0.0, 1.0 - equity / peak)
