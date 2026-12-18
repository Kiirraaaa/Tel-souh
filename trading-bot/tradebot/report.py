"""Rapport de backtest en HTML autonome (graphiques SVG intégrés, aucune dépendance)."""

from __future__ import annotations

import html
import math
from pathlib import Path

import pandas as pd

from .metrics import LABELS, fmt

STRAT_COLOR = "#2563eb"
BENCH_COLOR = "#9ca3af"


def yearly_returns(equity: pd.Series) -> pd.Series:
    yearly = equity.groupby(equity.index.year).last()
    first = equity.iloc[0]
    prev = yearly.shift(1)
    prev.iloc[0] = first
    return yearly / prev - 1


def _polyline(series: pd.Series, x0: float, w: float, y_of) -> str:
    n = len(series)
    pts = []
    step = max(1, n // 800)  # au plus ~800 points par courbe
    values = series.to_numpy()
    for i in range(0, n, step):
        pts.append(f"{x0 + w * i / max(n - 1, 1):.1f},{y_of(values[i]):.1f}")
    pts.append(f"{x0 + w:.1f},{y_of(values[-1]):.1f}")
    return " ".join(pts)


def _chart(lines: dict[str, tuple[pd.Series, str]], title: str, log_scale: bool = False,
           fmt_y=lambda v: f"{v:,.0f}".replace(",", " "), height: int = 260) -> str:
    width, left, right, top, bottom = 900, 70, 20, 30, 30
    w, h = width - left - right, height - top - bottom
    all_vals = pd.concat([s for s, _ in lines.values()])
    lo, hi = float(all_vals.min()), float(all_vals.max())
    tr = (lambda v: math.log10(max(v, 1e-9))) if log_scale else (lambda v: v)
    tlo, thi = tr(lo), tr(hi)
    if thi - tlo < 1e-12:
        thi = tlo + 1

    def y_of(v: float) -> float:
        return top + h * (1 - (tr(v) - tlo) / (thi - tlo))

    parts = [f'<svg viewBox="0 0 {width} {height}" role="img" aria-label="{html.escape(title)}">']
    parts.append(f'<text x="{left}" y="18" class="t">{html.escape(title)}</text>')
    for k in range(5):
        tv = tlo + (thi - tlo) * k / 4
        v = 10 ** tv if log_scale else tv
        y = y_of(v)
        parts.append(f'<line x1="{left}" x2="{left + w}" y1="{y:.1f}" y2="{y:.1f}" class="g"/>')
        parts.append(f'<text x="{left - 6}" y="{y + 4:.1f}" class="a" text-anchor="end">{fmt_y(v)}</text>')
    idx = next(iter(lines.values()))[0].index
    for k in range(6):
        i = int((len(idx) - 1) * k / 5)
        x = left + w * k / 5
        anchor = "start" if k == 0 else "end" if k == 5 else "middle"
        parts.append(f'<text x="{x:.1f}" y="{height - 8}" class="a" text-anchor="{anchor}">{idx[i]:%Y-%m}</text>')
    for name, (series, color) in lines.items():
        parts.append(
            f'<polyline fill="none" stroke="{color}" stroke-width="1.8" points="{_polyline(series, left, w, y_of)}"/>'
        )
    parts.append("</svg>")
    legend = " ".join(
        f'<span class="lg"><i style="background:{c}"></i>{html.escape(n)}</span>' for n, (_, c) in lines.items()
    )
    return f'<figure>{"".join(parts)}<figcaption>{legend}</figcaption></figure>'


def _metrics_table(columns: dict[str, dict[str, float]]) -> str:
    keys = [k for k in LABELS if any(k in c for c in columns.values())]
    head = "".join(f"<th>{html.escape(n)}</th>" for n in columns)
    rows = []
    for k in keys:
        cells = "".join(f"<td>{fmt(k, c[k]) if k in c else ''}</td>" for c in columns.values())
        rows.append(f"<tr><th>{LABELS[k][0]}</th>{cells}</tr>")
    return f"<table><thead><tr><th></th>{head}</tr></thead><tbody>{''.join(rows)}</tbody></table>"


def render_report(
    title: str,
    subtitle: str,
    equity: pd.Series,
    benchmark: pd.Series,
    metrics: dict[str, dict[str, float]],
    trades: pd.DataFrame | None = None,
    notes: list[str] | None = None,
) -> str:
    dd_s = equity / equity.cummax() - 1
    dd_b = benchmark / benchmark.cummax() - 1
    yr_s, yr_b = yearly_returns(equity), yearly_returns(benchmark)
    yr_rows = "".join(
        f"<tr><th>{y}</th><td class='{'p' if yr_s[y] >= 0 else 'n'}'>{yr_s[y] * 100:+.1f} %</td>"
        f"<td class='{'p' if yr_b[y] >= 0 else 'n'}'>{yr_b[y] * 100:+.1f} %</td></tr>"
        for y in yr_s.index
    )
    trades_html = ""
    if trades is not None and len(trades):
        last = trades.tail(40).iloc[::-1]
        body = "".join(
            f"<tr><td>{t.time:%Y-%m-%d %H:%M}</td><td>{'achat' if t.side == 'buy' else 'vente'}</td>"
            f"<td>{t.price:,.2f}</td><td>{t.value:,.2f}</td><td>{html.escape(str(t.reason))}</td></tr>"
            for t in last.itertuples()
        )
        trades_html = (
            "<h2>Derniers ordres</h2><table class='tr'><thead><tr><th>Date</th><th>Sens</th><th>Prix</th>"
            f"<th>Montant</th><th>Motif</th></tr></thead><tbody>{body}</tbody></table>"
        )
    notes_html = "".join(f"<li>{html.escape(n)}</li>" for n in (notes or []))
    return f"""<!DOCTYPE html>
<html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>{html.escape(title)}</title>
<style>
body{{font:15px/1.5 system-ui,-apple-system,Segoe UI,sans-serif;margin:0 auto;max-width:960px;padding:24px;color:#111827;background:#fff}}
h1{{font-size:22px;margin:0}} h2{{font-size:17px;margin:28px 0 8px}} .sub{{color:#6b7280;margin:4px 0 16px}}
table{{border-collapse:collapse;width:100%;font-variant-numeric:tabular-nums}} th,td{{padding:5px 8px;border-bottom:1px solid #e5e7eb;text-align:right}}
th:first-child{{text-align:left}} thead th{{color:#374151}} .tr td:last-child,.tr th:last-child{{text-align:left}}
svg{{width:100%;height:auto}} .g{{stroke:#f3f4f6}} .a{{font-size:11px;fill:#6b7280}} .t{{font-size:13px;font-weight:600;fill:#374151}}
figure{{margin:12px 0}} figcaption{{font-size:13px;color:#374151}} .lg{{margin-right:16px}} .lg i{{display:inline-block;width:12px;height:3px;vertical-align:middle;margin-right:6px}}
.p{{color:#047857}} .n{{color:#b91c1c}} ul{{color:#374151}}
@media (prefers-color-scheme:dark){{body{{background:#111827;color:#f3f4f6}} th,td{{border-color:#374151}} .g{{stroke:#1f2937}} .t{{fill:#e5e7eb}} thead th,figcaption,ul{{color:#d1d5db}} .p{{color:#34d399}} .n{{color:#f87171}}}}
</style></head><body>
<h1>{html.escape(title)}</h1><p class="sub">{html.escape(subtitle)}</p>
{_chart({"Stratégie": (equity, STRAT_COLOR), "Achat-conservation": (benchmark, BENCH_COLOR)}, "Capital (échelle logarithmique)", log_scale=True)}
{_chart({"Stratégie": (dd_s * 100, STRAT_COLOR), "Achat-conservation": (dd_b * 100, BENCH_COLOR)}, "Recul depuis le sommet (%)", fmt_y=lambda v: f"{v:.0f} %", height=200)}
<h2>Résultats</h2>{_metrics_table(metrics)}
<h2>Par année</h2><table><thead><tr><th>Année</th><th>Stratégie</th><th>Achat-conservation</th></tr></thead><tbody>{yr_rows}</tbody></table>
{trades_html}
{f"<h2>À savoir</h2><ul>{notes_html}</ul>" if notes_html else ""}
</body></html>"""


def write_report(path: str | Path, content: str) -> Path:
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(content, encoding="utf-8")
    return path
