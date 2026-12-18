import pytest

from tradebot.risk import RiskLimits, cap_order, drawdown, plan_rebalance

L = RiskLimits(rebalance_threshold=0.2, min_order_value=10)


def test_full_entry_from_flat():
    assert plan_rebalance(0.8, 1000, 0, L) == pytest.approx(800)


def test_full_exit_is_never_filtered():
    assert plan_rebalance(0.0, 1000, 5, L) == pytest.approx(-5)  # même sous le minimum
    assert plan_rebalance(0.0, 1000, 0, L) == 0


def test_small_adjustments_are_skipped():
    assert plan_rebalance(0.7, 1000, 600, L) == 0           # écart de 10 % < 20 %
    assert plan_rebalance(0.9, 1000, 600, L) == pytest.approx(300)
    assert plan_rebalance(0.3, 1000, 600, L) == pytest.approx(-300)


def test_entry_below_minimum_is_skipped():
    assert plan_rebalance(0.005, 1000, 0, L) == 0


def test_exposure_is_clamped_to_one():
    assert plan_rebalance(3.0, 1000, 0, L) == pytest.approx(1000)


def test_order_cap_and_drawdown():
    capped = RiskLimits(max_order_value=250)
    assert cap_order(800, capped) == 250
    assert cap_order(-800, capped) == -800  # une sortie n'est jamais plafonnée
    assert drawdown(70, 100) == pytest.approx(0.3)
    assert drawdown(120, 100) == 0


def test_limits_validation():
    with pytest.raises(ValueError):
        RiskLimits(max_drawdown_halt=0).validate()
