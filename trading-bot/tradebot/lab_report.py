"""Tableau de bord HTML du labo : un seul fichier, sans dépendance externe.

Graphiques en SVG intégré, survol au pointeur et au clavier (petit script
local), mode sombre automatique ; chaque valeur affichée au survol figure
aussi dans un tableau.
"""

from __future__ import annotations

import html
import itertools
import json
import math
from datetime import datetime, timezone

import numpy as np
import pandas as pd

from .lab import (CLASS_LABELS, EARLY_END, SIM_EQUITY_TOL, SIM_PRICE_TOL, SIM_SIZE_TOL, BotResult, LabResult,
                  check_simulation, holdout_window)
from .metrics import summarize

SERIES = ["var(--s1)", "var(--s2)", "var(--s3)", "var(--s4)", "var(--s5)", "var(--s6)"]


# --------------------------------------------------------------------------- #
# Formats (français : virgule décimale, espace fine pour les milliers)
# --------------------------------------------------------------------------- #

def pct(v: float | None, signed: bool = False, digits: int = 1) -> str:
    if v is None or (isinstance(v, float) and (math.isnan(v) or math.isinf(v))):
        return "—"
    s = f"{v * 100:+.{digits}f}" if signed else f"{v * 100:.{digits}f}"
    return s.replace(".", ",").replace("-", "−") + " %"


def num(v: float | None, digits: int = 2) -> str:
    if v is None or (isinstance(v, float) and (math.isnan(v) or math.isinf(v))):
        return "—"
    return f"{v:.{digits}f}".replace(".", ",").replace("-", "−")


def money(v: float) -> str:
    return f"{v:,.0f}".replace(",", "\u202f")


def esc(s: object) -> str:
    return html.escape(str(s))


def script_json(data: object) -> str:
    """JSON à placer dans un élément <script> : « < », « > » et « & » y sont
    échappés (un nom contenant « </script> » ne peut pas fermer l'élément),
    ainsi que les séparateurs U+2028 et U+2029. Ces caractères ne peuvent
    figurer que dans des chaînes : le JSON reste identique une fois relu."""
    text = json.dumps(data, ensure_ascii=False)
    for ch, code in (("<", "\\u003c"), (">", "\\u003e"), ("&", "\\u0026"), ("\u2028", "\\u2028"), ("\u2029", "\\u2029")):
        text = text.replace(ch, code)
    return text


def _and(names: list[str]) -> str:
    """« a », « a et b », « a, b et c »."""
    return names[0] if len(names) == 1 else ", ".join(names[:-1]) + " et " + names[-1]


# --------------------------------------------------------------------------- #
# Graphique en lignes, avec réticule au survol
# --------------------------------------------------------------------------- #

_chart_ids = itertools.count(1)


def _nice_log_ticks(lo: float, hi: float) -> list[float]:
    """Graduations « rondes » pour une échelle logarithmique (au plus 6)."""
    for mantissas in ((1,), (1, 2, 5), (1, 1.5, 2, 3, 5, 7), (1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8)):
        ticks = [m * 10 ** e for e in range(int(math.floor(math.log10(lo))) - 1, int(math.ceil(math.log10(hi))) + 1)
                 for m in mantissas if lo <= m * 10 ** e <= hi]
        if len(ticks) >= 3:
            break
    while len(ticks) > 6:
        ticks = ticks[::2]
    return ticks


def _nice_linear_ticks(lo: float, hi: float, n: int = 5) -> list[float]:
    span = hi - lo or 1.0
    raw = span / n
    mag = 10 ** math.floor(math.log10(raw))
    step = min((m * mag for m in (1, 2, 2.5, 5, 10) if m * mag >= raw), default=mag * 10)
    start = math.ceil(lo / step) * step
    return [start + k * step for k in range(int((hi - start) / step + 1e-9) + 1)]


def _keep_rows(vals: np.ndarray, max_points: int) -> list[int]:
    """Lignes gardées quand il y a trop de points : dans chaque tranche, le
    plus bas et le plus haut de chaque série ; pour chaque série, son premier
    et son dernier point, le sommet et le creux de sa perte maximale. Le
    graphique montre ainsi les extrêmes des tableaux (un point sur n
    sauterait le creux d'un krach d'un jour)."""
    n, m = vals.shape
    if n <= max_points:
        return list(range(n))
    must = {0, n - 1}
    for j in range(m):
        pos = np.flatnonzero(~np.isnan(vals[:, j]))
        if not len(pos):
            continue
        must.update((int(pos[0]), int(pos[-1])))
        s = vals[pos, j]
        if (s > 0).all():
            trough = int(np.argmin(s / np.maximum.accumulate(s)))
            must.update((int(pos[trough]), int(pos[int(np.argmax(s[: trough + 1]))])))
    # Autant de tranches que le budget de points le permet.
    buckets = max(1, max_points // 2)
    while True:
        keep = set(must)
        edges = np.linspace(0, n, buckets + 1).astype(int)
        for a, b in zip(edges[:-1], edges[1:]):
            block = vals[a:b]
            for j in range(m):
                if b > a and not np.isnan(block[:, j]).all():
                    keep.add(a + int(np.nanargmin(block[:, j])))
                    keep.add(a + int(np.nanargmax(block[:, j])))
        if len(keep) <= max_points or buckets == 1:
            return sorted(keep)
        buckets = max(1, buckets * 4 // 5)


def line_chart(
    series: dict[str, tuple[pd.Series, str]],
    title: str,
    kind: str = "money",  # money | pct | index
    log_scale: bool = False,
    height: int = 280,
    max_points: int = 500,
    desc: str = "",
) -> str:
    cid = f"c{next(_chart_ids)}"
    frame = pd.DataFrame({k: s for k, (s, _) in series.items()}).sort_index().ffill()
    # Chaque série est prolongée entre ses propres dates (jours sans cotation
    # de son marché), jamais au-delà de sa dernière donnée.
    for k, (s, _) in series.items():
        valid = s.dropna()
        if len(valid):
            frame.loc[frame.index > valid.index[-1], k] = np.nan
    frame = frame.dropna(how="all")
    if len(frame) > max_points:
        frame = frame.iloc[_keep_rows(frame.to_numpy(float), max_points)]
    width, left, right, top, bottom = 920, 64, 132, 16, 28
    w, h = width - left - right, height - top - bottom
    vals = frame.to_numpy(float)
    lo, hi = np.nanmin(vals), np.nanmax(vals)
    if kind == "pct":
        lo, hi = min(lo, 0.0), max(hi, 0.0)
    if log_scale:
        lo, hi = lo * 0.95, hi * 1.05
        ticks = _nice_log_ticks(lo, hi)
        tr = math.log10
    else:
        pad = (hi - lo) * 0.05 or 1.0
        lo, hi = lo - (pad if kind != "pct" or lo < 0 else 0), hi + (pad if kind != "pct" or hi > 0 else 0)
        if kind == "pct":
            hi = max(hi, 0.0)
        ticks = _nice_linear_ticks(lo, hi)
        tr = lambda v: v  # noqa: E731
    tlo, thi = tr(lo), tr(hi)
    t0, t1 = frame.index[0].value, frame.index[-1].value

    def X(t) -> float:
        return left + w * (t - t0) / max(t1 - t0, 1)

    def Y(v: float) -> float:
        return top + h * (1 - (tr(v) - tlo) / (thi - tlo))

    def label(v: float) -> str:
        if kind == "pct":
            return pct(v, digits=0)
        if kind == "index":
            return num(v, 0)
        return money(v)

    p = [f'<svg viewBox="0 0 {width} {height}" class="chart" role="img" aria-labelledby="{cid}t" '
         f'data-chart="{cid}" tabindex="0">']
    p.append(f'<title id="{cid}t">{esc(title)}. {esc(desc)}</title>')
    for v in ticks:
        y = Y(v)
        cls = "base" if (kind == "pct" and abs(v) < 1e-12) else "grid"
        p.append(f'<line x1="{left}" x2="{left + w}" y1="{y:.1f}" y2="{y:.1f}" class="{cls}"/>')
        p.append(f'<text x="{left - 8}" y="{y + 4:.1f}" class="tick" text-anchor="end">{esc(label(v))}</text>')
    years = range(frame.index[0].year + 1, frame.index[-1].year + 1)
    stride = max(1, math.ceil(len(years) / 9))
    for yr in list(years)[::stride]:
        t = pd.Timestamp(f"{yr}-01-01", tz=frame.index.tz).value
        x = X(t)
        p.append(f'<line x1="{x:.1f}" x2="{x:.1f}" y1="{top + h}" y2="{top + h + 4}" class="axis"/>')
        p.append(f'<text x="{x:.1f}" y="{height - 8}" class="tick" text-anchor="middle">{yr}</text>')
    p.append(f'<line x1="{left}" x2="{left + w}" y1="{top + h}" y2="{top + h}" class="axis"/>')
    ends = []
    for k, (name, (_, color)) in enumerate(series.items()):
        col = frame[name].dropna()
        if not len(col):
            continue
        pts = " ".join(f"{X(t.value):.1f},{Y(v):.1f}" for t, v in col.items())
        p.append(f'<polyline points="{pts}" fill="none" stroke="{color}" stroke-width="2" '
                 f'stroke-linejoin="round" stroke-linecap="round"/>')
        last_t, last_v = col.index[-1], col.iloc[-1]
        ends.append((Y(last_v), X(last_t.value), last_v, name, color))
    for y, x, v, name, color in ends:
        p.append(f'<circle cx="{x:.1f}" cy="{y:.1f}" r="4" fill="{color}" class="ring"/>')
    # Étiquettes de fin, dans la marge de droite : seulement pour les séries
    # qui vont jusqu'au bord droit, à quelques pixels près (une série arrêtée
    # plus tôt se lit au survol), et si elles ne se chevauchent pas.
    ends.sort(key=lambda e: e[0])
    placed: list[float] = []
    for y, x, v, name, color in ends:
        if x >= left + w - 6 and all(abs(y - q) >= 15 for q in placed):
            placed.append(y)
            p.append(f'<text x="{left + w + 10}" y="{y + 4:.1f}" class="end">{esc(label(v) if kind != "money" else money(v))}</text>')
    p.append(f'<line class="xh" x1="0" x2="0" y1="{top}" y2="{top + h}" visibility="hidden"/>')
    p.append(f'<rect class="hit" x="{left}" y="{top}" width="{w}" height="{h}" fill="transparent"/>')
    p.append("</svg>")
    data = {
        "x": [round(X(t.value), 1) for t in frame.index],
        "d": [f"{t:%d/%m/%Y}" for t in frame.index],
        "s": [{"n": n, "c": c, "v": [None if math.isnan(v) else round(float(v), 6) for v in frame[n]]}
              for n, (_, c) in series.items()],
        "k": kind,
    }
    legend = "".join(
        f'<span class="lg"><i style="background:{c}"></i>{esc(n)}</span>' for n, (_, c) in series.items()
    ) if len(series) > 1 else ""
    return (
        f'<figure class="card"><figcaption class="ct">{esc(title)}</figcaption>'
        f'<div class="legend">{legend}</div><div class="plot">{"".join(p)}'
        f'<div class="tip" id="{cid}tip" hidden></div></div>'
        f'<script type="application/json" id="{cid}data">{script_json(data)}</script></figure>'
    )


def stacked_area(weights: pd.DataFrame, title: str, colors: dict[str, str], height: int = 200) -> str:
    """Parts (somme 1) au fil du temps, empilées."""
    cid = f"c{next(_chart_ids)}"
    width, left, right, top, bottom = 920, 64, 132, 16, 28
    w, h = width - left - right, height - top - bottom
    t0, t1 = weights.index[0].value, weights.index[-1].value
    X = lambda t: left + w * (t - t0) / max(t1 - t0, 1)  # noqa: E731
    Y = lambda v: top + h * (1 - v)  # noqa: E731
    p = [f'<svg viewBox="0 0 {width} {height}" class="chart" role="img" aria-labelledby="{cid}t" '
         f'data-chart="{cid}" tabindex="0"><title id="{cid}t">{esc(title)}</title>']
    for v in (0, 0.25, 0.5, 0.75, 1.0):
        p.append(f'<line x1="{left}" x2="{left + w}" y1="{Y(v):.1f}" y2="{Y(v):.1f}" class="{"base" if v == 0 else "grid"}"/>')
        p.append(f'<text x="{left - 8}" y="{Y(v) + 4:.1f}" class="tick" text-anchor="end">{pct(v, digits=0)}</text>')
    for yr in range(weights.index[0].year + 1, weights.index[-1].year + 1):
        x = X(pd.Timestamp(f"{yr}-01-01", tz=weights.index.tz).value)
        p.append(f'<text x="{x:.1f}" y="{height - 8}" class="tick" text-anchor="middle">{yr}</text>')
    cum = np.zeros(len(weights))
    xs = [X(t.value) for t in weights.index]
    for col in weights.columns:
        lower = cum.copy()
        cum = cum + weights[col].to_numpy()
        # Marches : une part reste fixe jusqu'à la révision suivante.
        up, down = [], []
        for i, x in enumerate(xs):
            nx = xs[i + 1] if i + 1 < len(xs) else left + w
            up += [f"{x:.1f},{Y(cum[i]):.1f}", f"{nx:.1f},{Y(cum[i]):.1f}"]
            down += [f"{x:.1f},{Y(lower[i]):.1f}", f"{nx:.1f},{Y(lower[i]):.1f}"]
        poly = " ".join(up + down[::-1])
        p.append(f'<polygon points="{poly}" fill="{colors[col]}" class="area"/>')
    p.append(f'<line class="xh" x1="0" x2="0" y1="{top}" y2="{top + h}" visibility="hidden"/>')
    p.append(f'<rect class="hit" x="{left}" y="{top}" width="{w}" height="{h}" fill="transparent"/>')
    p.append("</svg>")
    data = {
        "x": [round(x, 1) for x in xs],
        "d": [f"{t:%m/%Y}" for t in weights.index],
        "s": [{"n": c, "c": colors[c], "v": [round(float(v), 4) for v in weights[c]]} for c in weights.columns],
        "k": "share",
    }
    legend = "".join(f'<span class="lg"><b style="background:{colors[c]}"></b>{esc(c)}</span>' for c in weights.columns)
    return (
        f'<figure class="card"><figcaption class="ct">{esc(title)}</figcaption><div class="legend">{legend}</div>'
        f'<div class="plot">{"".join(p)}<div class="tip" id="{cid}tip" hidden></div></div>'
        f'<script type="application/json" id="{cid}data">{script_json(data)}</script></figure>'
    )


# --------------------------------------------------------------------------- #
# Tableaux
# --------------------------------------------------------------------------- #

def _bot_rows(res: LabResult) -> str:
    rows = []
    hold = res.config.holdout_start
    for cls in dict.fromkeys(b.spec.asset_class for b in res.bots):
        rows.append(f"<tr class='grp'><th colspan='10' scope='rowgroup'>{esc(CLASS_LABELS.get(cls, cls))}</th></tr>")
        for b in (x for x in res.bots if x.spec.asset_class == cls):
            if not b.active:
                rows.append(
                    f"<tr class='off'><th scope='row'>{esc(b.spec.name)}</th>"
                    f"<td class='l'>Liquidités</td><td colspan='7'></td><td class='l note'>{esc(b.reason)}</td></tr>"
                )
                continue
            e = b.chosen
            s, t = e.selection, e.test
            bh = summarize(holdout_window(b.buy_hold, hold), "1d") if cls != "forex" else {}
            end = res.early_end(b.equity)
            until = f"<span class='until'>jusqu'au {end:%d/%m/%Y}</span>" if end is not None else ""
            rows.append(
                f"<tr><th scope='row'>{esc(b.spec.name)}{until}</th><td class='l'>{esc(e.candidate.label)}</td>"
                f"<td>{'—' if b.a_priori else num(s.get('sharpe'))}</td><td><strong>{num(t.get('sharpe'))}</strong></td>"
                f"<td>{pct(t.get('cagr'), signed=True)}</td><td>{pct(t.get('max_drawdown'))}</td>"
                f"<td>{pct(t.get('time_in_market'), digits=0)}</td>"
                f"<td>{pct(bh.get('cagr'), signed=True) if bh else '—'}</td><td>{pct(bh.get('max_drawdown')) if bh else '—'}</td>"
                f"<td class='l note'>{esc(b.reason)}</td></tr>"
            )
    return "".join(rows)


def _tournament(res: LabResult) -> str:
    out = []
    for cls in dict.fromkeys(b.spec.asset_class for b in res.bots):
        bots = [b for b in res.bots if b.spec.asset_class == cls]
        cands = res.config.candidates[cls]
        head = "".join(f"<th scope='col'>{esc(c.label)}</th>" for c in cands)
        body = []
        for b in bots:
            best = b.best_in_test
            cells = []
            for c in cands:
                e = next((x for x in b.entries if x.candidate == c), None)
                if e is None:
                    cells.append("<td>—</td>")
                    continue
                marks = []
                if b.chosen is e:
                    marks.append("<span class='tag chosen'>retenue</span>")
                if best is e:
                    marks.append("<span class='tag best'>meilleure en test</span>")
                # Choix a priori : la sélection n'a rien décidé (Sharpe sur
                # quelques mois, souvent encore en chauffe) : « — », comme
                # dans le tableau des bots.
                sel = "—" if b.a_priori else num(e.selection.get("sharpe"))
                cells.append(
                    f"<td class='{'sel' if b.chosen is e else ''}'><span class='pair'><span class='a'>{sel}</span>"
                    f"<span class='arrow'>→</span><strong>{num(e.test.get('sharpe'))}</strong></span>{''.join(marks)}</td>"
                )
            if b.a_priori:
                since = "<span class='until'>choix a priori</span>"
            else:
                since = (f"<span class='until'>sélection dès le {b.selection_start:%d/%m/%Y}</span>"
                         if b.selection_start is not None and b.selection_start < res.config.holdout_start else "")
            end = res.early_end(b.data["close"])  # test plus court que les autres : le dire ici aussi
            if end is not None:
                since += f"<span class='until'>test jusqu'au {end:%d/%m/%Y}</span>"
            body.append(f"<tr><th scope='row'>{esc(b.spec.name)}{since}</th>{''.join(cells)}</tr>")
        out.append(
            f"<h3>{esc(CLASS_LABELS.get(cls, cls))}</h3><div class='scroll'><table class='tourn'>"
            f"<thead><tr><th></th>{head}</tr></thead><tbody>{''.join(body)}</tbody></table></div>"
        )
    return "".join(out)


def _correlation(res: LabResult) -> str:
    hold = res.config.holdout_start
    monthly = {}
    for b in res.active_bots():
        eq = holdout_window(b.equity, hold)
        rets = eq.resample("ME").last().pct_change().dropna()
        if len(rets) >= 3:  # une corrélation sur moins de trois mois ne dit rien
            monthly[b.spec.name] = rets
    if len(monthly) < 2:
        return ""
    corr = pd.DataFrame(monthly).corr()
    names = list(corr.columns)
    head = "".join(f"<th scope='col'><span class='rot'>{esc(n)}</span></th>" for n in names)
    rows = []
    for a in names:
        cells = []
        for bname in names:
            v = corr.at[a, bname]
            if a == bname:
                cells.append("<td class='hm diag'>—</td>")
                continue
            share = min(abs(v), 1.0) * 100
            pole = "var(--pos)" if v >= 0 else "var(--neg)"
            ink = " inv" if abs(v) >= 0.6 else ""
            cells.append(
                f"<td class='hm{ink}' style='background:color-mix(in oklab, {pole} {share:.0f}%, var(--mid))' "
                f"title='{esc(a)} / {esc(bname)} : {num(v)}'>{num(v)}</td>"
            )
        rows.append(f"<tr><th scope='row'>{esc(a)}</th>{''.join(cells)}</tr>")
    return (
        "<div class='scroll'><table class='corr'><thead><tr><th></th>" + head + "</tr></thead><tbody>"
        + "".join(rows) + "</tbody></table></div>"
        "<p class='legend-scale'><span class='sw' style='background:var(--neg)'></span>−1 : mouvements opposés "
        "<span class='sw' style='background:var(--mid)'></span>0 : indépendants "
        "<span class='sw' style='background:var(--pos)'></span>+1 : mêmes mouvements</p>"
    )


def _simulation_rows(res: LabResult) -> tuple[str, str]:
    """Lignes du tableau de la simulation, et liste des cycles en erreur."""
    rows, errors = [], []
    for b in res.bots:
        if not b.simulation:
            continue
        sim, twin = b.simulation
        chk = check_simulation(sim, twin, b.data.index)
        a, t = summarize(sim.equity, "1d"), summarize(twin.active_equity, "1d")
        end = res.early_end(twin.active_equity)  # simulation arrêtée avec les données du marché
        until = f"<span class='until'>jusqu'au {end:%d/%m/%Y}</span>" if end is not None else ""
        rows.append(
            f"<tr><th scope='row'>{esc(b.spec.name)}{until}</th><td>{chk.bot_orders}</td><td>{chk.backtest_orders}</td>"
            f"<td>{chk.matching}</td><td>{sim.stops_placed}</td><td>{pct(a.get('cagr'), signed=True)}</td>"
            f"<td>{pct(t.get('cagr'), signed=True)}</td><td>{pct(chk.equity_gap)}</td><td>{pct(a.get('max_drawdown'))}</td>"
            f"<td>{len(chk.errors)}</td><td class='l'>{esc(chk.verdict())}</td></tr>"
        )
        shown = chk.errors[:5]
        errors += [f"<li>{esc(b.spec.name)} : {esc(e)}</li>" for e in shown]
        if len(chk.errors) > len(shown):
            errors.append(f"<li>{esc(b.spec.name)} : et {len(chk.errors) - len(shown)} autre(s)</li>")
    return "".join(rows), "".join(errors)


def _class_charts(res: LabResult) -> str:
    hold = res.config.holdout_start
    out = []
    for cls in dict.fromkeys(b.spec.asset_class for b in res.bots):
        bots = [b for b in res.active_bots() if b.spec.asset_class == cls]
        if not bots:
            continue
        series = {}
        for k, b in enumerate(bots):
            eq = holdout_window(b.equity, hold)
            if len(eq) < 2:
                continue  # données arrêtées avant le test : rien à montrer
            end = res.early_end(b.equity)
            name = b.spec.name + (f" (jusqu'au {end:%d/%m/%Y})" if end is not None else "")
            series[name] = (eq / eq.iloc[0] * 100, SERIES[k % len(SERIES)])
        if not series:
            continue
        out.append(line_chart(series, f"{CLASS_LABELS.get(cls, cls)} : bots retenus, base 100 au début du test",
                              kind="index", log_scale=True, height=240,
                              desc="Capital de chaque bot pendant la période de test."))
    return "".join(out)


# --------------------------------------------------------------------------- #
# Page
# --------------------------------------------------------------------------- #

CSS = """
.viz{color-scheme:light;--surface:#fff;--plane:#f9f9f9;--ink:#191919;--ink2:#666;--grid:#e7e7e7;--axis:#c2c2c2;
--ring:rgba(11,11,11,.10);--s1:#257de0;--s2:#f47230;--s3:#00b894;--s4:#f2a600;--s5:#ee7fac;--s6:#008a17;
--pos:#2370cd;--neg:#dc3c3d;--mid:#efefef;--up:#006c10;--down:#b42828}
@media (prefers-color-scheme:dark){:root:where(:not([data-theme=light])) .viz{color-scheme:dark;--surface:#191919;
--plane:#0b0b0b;--ink:#efefef;--ink2:#9c9c9c;--grid:#303030;--axis:#474747;--ring:rgba(255,255,255,.10);
--s1:#338ced;--s2:#e76624;--s3:#00a888;--s4:#d28e05;--s5:#e24d8b;--s6:#0aac23;--pos:#338ced;--neg:#eb6263;
--mid:#383838;--up:#53c556;--down:#eb6263}}
:root[data-theme=dark] .viz{color-scheme:dark;--surface:#191919;--plane:#0b0b0b;--ink:#efefef;--ink2:#9c9c9c;
--grid:#303030;--axis:#474747;--ring:rgba(255,255,255,.10);--s1:#338ced;--s2:#e76624;--s3:#00a888;--s4:#d28e05;
--s5:#e24d8b;--s6:#0aac23;--pos:#338ced;--neg:#eb6263;--mid:#383838;--up:#53c556;--down:#eb6263}
*{box-sizing:border-box}
body{margin:0}
.viz{font:15px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;background:var(--plane);color:var(--ink);min-height:100vh}
main{max-width:1000px;margin:0 auto;padding:28px 20px 60px}
h1{font-size:24px;margin:0 0 4px} h2{font-size:18px;margin:40px 0 6px} h3{font-size:15px;margin:22px 0 6px}
.sub,.intro{color:var(--ink2);margin:0 0 14px} .intro{color:var(--ink);max-width:760px}
.tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:12px;margin:18px 0}
.tile{background:var(--surface);border:1px solid var(--ring);border-radius:10px;padding:14px 16px}
.tile .k{color:var(--ink2);font-size:13px} .tile .v{font-size:28px;font-weight:600;line-height:1.2;margin:2px 0}
.tile .d{font-size:13px;color:var(--ink2)}
.card{background:var(--surface);border:1px solid var(--ring);border-radius:10px;padding:14px 16px 8px;margin:14px 0}
.ct{font-weight:600;font-size:14px} .legend{font-size:13px;color:var(--ink2);margin:4px 0 0}
.lg{margin-right:16px;white-space:nowrap} .lg i{display:inline-block;width:14px;height:2px;vertical-align:middle;margin-right:6px;border-radius:1px}
.lg b{display:inline-block;width:10px;height:10px;vertical-align:-1px;margin-right:6px;border-radius:2px}
.plot{position:relative} .chart{width:100%;height:auto;display:block;outline:none}
.chart:focus-visible{outline:2px solid var(--s1);outline-offset:2px;border-radius:4px}
.grid{stroke:var(--grid);stroke-width:1} .axis,.base{stroke:var(--axis);stroke-width:1}
.tick{font-size:11px;fill:var(--ink2);font-variant-numeric:tabular-nums} .end{font-size:12px;fill:var(--ink);font-variant-numeric:tabular-nums}
.ring{stroke:var(--surface);stroke-width:2} .xh{stroke:var(--ink2);stroke-width:1} .area{stroke:var(--surface);stroke-width:2}
.tip{position:absolute;pointer-events:none;background:var(--surface);border:1px solid var(--ring);border-radius:8px;
padding:8px 10px;font-size:12px;box-shadow:0 4px 14px rgba(0,0,0,.12);min-width:180px;z-index:2}
.tip .tt{color:var(--ink2);margin-bottom:4px} .tip .row{display:flex;align-items:center;gap:8px;white-space:nowrap}
.tip .row i{display:inline-block;width:12px;height:2px;border-radius:1px} .tip .row strong{min-width:64px;font-variant-numeric:tabular-nums}
.tip .row span{color:var(--ink2)}
table{border-collapse:collapse;width:100%;font-variant-numeric:tabular-nums;background:var(--surface);font-size:13px}
th,td{padding:6px 8px;border-bottom:1px solid var(--grid);text-align:right;vertical-align:top}
th[scope=row],thead th:first-child,td.l,th.l{text-align:left} thead th{color:var(--ink2);font-weight:600;font-size:12px}
.note{color:var(--ink2);font-size:12px;min-width:170px}
.until{display:block;color:var(--ink2);font-size:12px;font-weight:400;white-space:nowrap}
td{white-space:nowrap} td.l,td.note{white-space:normal} tr.grp th{background:var(--plane);color:var(--ink);font-size:13px;text-align:left;padding-top:10px} tr.off td,tr.off th{color:var(--ink2)}
.scroll{overflow-x:auto;border:1px solid var(--ring);border-radius:10px}
.tourn td{white-space:nowrap} .tourn td.sel{background:color-mix(in oklab,var(--s1) 10%,var(--surface))}
.pair .a{color:var(--ink2)} .arrow{color:var(--ink2);margin:0 4px}
.tag{display:block;font-size:11px;color:var(--ink2);text-align:right} .tag.chosen::before{content:"✓ "}.tag.best::before{content:"★ "}
.corr th[scope=col]{height:120px;vertical-align:bottom;padding:4px} .rot{writing-mode:vertical-rl;transform:rotate(180deg);white-space:nowrap}
.hm{text-align:center;min-width:46px} .hm.inv{color:#fff} .hm.diag{color:var(--ink2)}
.legend-scale{font-size:12px;color:var(--ink2)} .sw{display:inline-block;width:12px;height:12px;border-radius:2px;vertical-align:-2px;margin:0 6px 0 14px}
ul.facts{padding-left:20px} ul.facts li{margin:4px 0}
.method{font-size:13px;color:var(--ink2)}
"""

JS = r"""
(function(){
  function fmt(v,k){
    if(v===null||v===undefined) return "—";
    if(k==="pct"||k==="share") return (v*100).toFixed(1).replace(".",",").replace("-","−")+" %";
    if(k==="index") return v.toFixed(1).replace(".",",");
    return Math.round(v).toLocaleString("fr-FR");
  }
  document.querySelectorAll("svg[data-chart]").forEach(function(svg){
    var id=svg.dataset.chart, data=JSON.parse(document.getElementById(id+"data").textContent);
    var tip=document.getElementById(id+"tip"), xh=svg.querySelector(".xh"), hit=svg.querySelector(".hit");
    var vb=svg.viewBox.baseVal, idx=data.x.length-1;
    function nearest(x){var lo=0,hi=data.x.length-1;while(hi-lo>1){var m=(lo+hi)>>1;if(data.x[m]<x)lo=m;else hi=m;}
      return (x-data.x[lo]<data.x[hi]-x)?lo:hi;}
    function show(i){
      idx=i; xh.setAttribute("x1",data.x[i]);xh.setAttribute("x2",data.x[i]);xh.setAttribute("visibility","visible");
      tip.replaceChildren();
      var t=document.createElement("div");t.className="tt";t.textContent=data.d[i];tip.appendChild(t);
      data.s.forEach(function(s){
        var r=document.createElement("div");r.className="row";
        var key=document.createElement("i");key.style.background=s.c;
        var val=document.createElement("strong");val.textContent=fmt(s.v[i],data.k);
        var nm=document.createElement("span");nm.textContent=s.n;
        r.append(key,val,nm);tip.appendChild(r);
      });
      tip.hidden=false;
      var box=svg.getBoundingClientRect(), scale=box.width/vb.width, px=data.x[i]*scale;
      var left=px+14; if(left+tip.offsetWidth>box.width) left=px-14-tip.offsetWidth;
      tip.style.left=Math.max(0,left)+"px"; tip.style.top="8px";
    }
    function hide(){tip.hidden=true;xh.setAttribute("visibility","hidden");}
    svg.addEventListener("pointermove",function(e){
      var pt=svg.createSVGPoint();pt.x=e.clientX;pt.y=e.clientY;
      var p=pt.matrixTransform(svg.getScreenCTM().inverse());
      var r=hit.getBBox(); if(p.x<r.x||p.x>r.x+r.width){hide();return;}
      show(nearest(p.x));
    });
    svg.addEventListener("pointerleave",hide);
    svg.addEventListener("focus",function(){show(idx);});
    svg.addEventListener("blur",hide);
    svg.addEventListener("keydown",function(e){
      if(e.key==="ArrowLeft"){show(Math.max(0,idx-1));e.preventDefault();}
      if(e.key==="ArrowRight"){show(Math.min(data.x.length-1,idx+1));e.preventDefault();}
      if(e.key==="Escape") hide();
    });
  });
})();
"""


def _ended_notes(res: LabResult) -> str:
    """Ce que deviennent les portefeuilles quand un marché n'a plus de données
    bien avant les autres."""
    notes = []
    if res.portfolio is not None:
        by_date: dict[pd.Timestamp, list[str]] = {}
        for b in res.active_bots():
            stop = res.early_end(b.equity)
            if stop is not None:
                by_date.setdefault(stop, []).append(b.spec.name)
        revisions = res.portfolio.weights.index
        if not isinstance(revisions, pd.DatetimeIndex):  # aucune révision (aucun poids calculé)
            revisions = pd.DatetimeIndex([], tz="UTC")
        for stop, names in sorted(by_date.items()):
            after = revisions[revisions > stop]
            when = f"à la révision du {after[0]:%d/%m/%Y}" if len(after) else "à la révision suivante"
            notes.append(f"{_and(names)} : plus de données après le {stop:%d/%m/%Y}. Dans les deux portefeuilles de bots, "
                         f"{'sa' if len(names) == 1 else 'leur'} part est ensuite répartie entre les autres bots {when}.")
    by_symbol = {b.spec.symbol: b for b in res.bots}
    for bench in res.config.benchmarks:
        p = res.benchmarks.get(bench["name"])
        stop = res.early_end(p.equity) if p is not None else None
        if stop is None:
            continue
        cut = [by_symbol[s].spec.name for s in bench["weights"] if s in by_symbol and by_symbol[s].data.index[-1] == stop]
        whose = (f", avec les données de sa composante {_and(cut)}" if len(cut) == 1
                 else f", avec les données de ses composantes {_and(cut)}" if cut else "")
        notes.append(f"« {bench['name']} » s'arrête le {stop:%d/%m/%Y}{whose} : une référence à poids fixes n'est "
                     "pas recomposée avec ce qui reste.")
    for name, why in res.skipped.items():
        notes.append(f"Référence « {name} » non montrée : {why}.")
    return "".join(f"<p class='method'>{esc(n)}</p>" for n in notes)


def _data_ends(res: LabResult) -> str:
    """Dernière donnée de chaque marché (élément de la liste « À savoir »)."""
    ends: dict[pd.Timestamp, list[str]] = {}
    for b in res.bots:
        ends.setdefault(b.data.index[-1], []).append(b.spec.name)
    early = {d: names for d, names in ends.items() if res.end - d > EARLY_END}
    rest = sorted(d for d in ends if d not in early)
    if len(rest) == 1:
        text = f"Dernières données : le {rest[0]:%d/%m/%Y}"
    else:
        text = f"Dernières données : du {rest[0]:%d/%m/%Y} au {rest[-1]:%d/%m/%Y} selon les marchés"
    if early:
        text += (", sauf " + " ; ".join(f"le {d:%d/%m/%Y} pour {_and(names)}" for d, names in sorted(early.items()))
                 + ". Les résultats de test d'un marché s'arrêtent à sa dernière donnée ; ceux qui s'arrêtent plus "
                 "d'un mois avant les autres sont signalés dans les tableaux et les graphiques.")
    else:
        text += "."
    return f"<li>{esc(text)}</li>"


def _cap_text(lab) -> str:
    cap = float(lab.portfolio.get("max_weight", 0.25))
    if cap <= 0:
        return "sans plafond"
    return (f"au plus {pct(cap, digits=0)} par bot ; avec moins de {math.ceil(1 / cap - 1e-9)} bots à répartir, "
            "ce que ce plafond empêche de placer reste en liquidités")


def render_lab(res: LabResult) -> str:
    lab = res.config
    hold = lab.holdout_start
    pf_rows = {}
    if res.portfolio is not None:
        pf_rows["Bots, parité de risque"] = (res.portfolio, SERIES[0])
        pf_rows["Bots, poids égaux"] = (res.equal_weight, SERIES[1])
    for k, (name, p) in enumerate(res.benchmarks.items()):
        pf_rows[name] = (p, SERIES[(2 + k) % len(SERIES)])
    test_curves = {}
    for n, (p, c) in pf_rows.items():
        s = holdout_window(p.equity, hold)
        test_curves[n] = (s / s.iloc[0] * lab.starting_cash, c)  # même capital de départ pour tous
    stats = {n: summarize(s, "1d") for n, (s, _) in test_curves.items()}
    end = res.end
    active = res.active_bots()
    # Nom affiché : avec sa date de fin si la série s'arrête avant les autres.
    shown = {}
    for n, (s, _) in test_curves.items():
        stop = res.early_end(s)
        shown[n] = n + (f" (jusqu'au {stop:%d/%m/%Y})" if stop is not None else "")

    tiles = ""
    if res.portfolio is not None:
        rp = stats["Bots, parité de risque"]
        ew = stats["Bots, poids égaux"]
        spy = next(iter(stats[n] for n in res.benchmarks), {})
        spy_name = shown.get(next(iter(res.benchmarks), ""), "")
        tiles = (
            "<div class='tiles'>"
            f"<div class='tile'><div class='k'>Bots retenus par le tournoi</div><div class='v'>{len(active)} sur {len(res.bots)}</div>"
            f"<div class='d'>les autres restent en liquidités</div></div>"
            f"<div class='tile'><div class='k'>Bots, parité de risque : rendement par an</div><div class='v'>{pct(rp.get('cagr'), signed=True)}</div>"
            f"<div class='d'>Sharpe {num(rp.get('sharpe'))} · perte maximale {pct(rp.get('max_drawdown'))}</div></div>"
            f"<div class='tile'><div class='k'>Bots, poids égaux : rendement par an</div><div class='v'>{pct(ew.get('cagr'), signed=True)}</div>"
            f"<div class='d'>Sharpe {num(ew.get('sharpe'))} · perte maximale {pct(ew.get('max_drawdown'))}</div></div>"
            f"<div class='tile'><div class='k'>{esc(spy_name)} : rendement par an</div><div class='v'>{pct(spy.get('cagr'), signed=True)}</div>"
            f"<div class='d'>Sharpe {num(spy.get('sharpe'))} · perte maximale {pct(spy.get('max_drawdown'))}</div></div>"
            "</div>"
        )

    pf_table = "".join(
        f"<tr><th scope='row'><span class='lg'><i style='background:{c}'></i></span>{esc(shown[n])}</th>"
        f"<td>{pct(s.get('cagr'), signed=True)}</td><td>{pct(s.get('volatility'))}</td><td><strong>{num(s.get('sharpe'))}</strong></td>"
        f"<td>{pct(s.get('max_drawdown'))}</td><td>{money(test_curves[n][0].iloc[-1])}</td></tr>"
        for n, ((_, c), s) in zip(test_curves, zip(test_curves.values(), stats.values()))
    )
    charts = ""
    if test_curves:
        charts += line_chart({shown[n]: (s, c) for n, (s, c) in test_curves.items()},
                             f"Capital pendant la période de test ({money(lab.starting_cash)} au départ, échelle logarithmique)",
                             log_scale=True, desc="Portefeuilles de bots et références.")
        charts += line_chart({shown[n]: (s / s.cummax() - 1, c) for n, (s, c) in test_curves.items()},
                             "Recul depuis le dernier sommet", kind="pct", height=220,
                             desc="Perte en cours par rapport au plus haut précédent.")
    pf_notes = _ended_notes(res)

    alloc = ""
    if res.portfolio is not None and len(res.portfolio.weights):
        w = res.portfolio.weights
        w = w[w.index >= hold - pd.Timedelta(days=31)]
        cls_of = {b.spec.symbol: CLASS_LABELS.get(b.spec.asset_class, b.spec.asset_class) for b in res.bots}
        by_cls = w.T.groupby(lambda s: cls_of.get(s, s)).sum().T
        known = [CLASS_LABELS[c] for c in ("crypto", "etf", "forex") if CLASS_LABELS[c] in by_cls]
        by_cls = by_cls[known + [c for c in by_cls.columns if c not in known]]
        idle = (1 - w.sum(axis=1)).clip(lower=0.0)
        if (idle > 1e-6).any():  # plafond par bot : ce qu'il empêche de placer reste en liquidités
            by_cls["Liquidités"] = idle
        colors = {name: SERIES[k % len(SERIES)] for k, name in enumerate(by_cls.columns)}
        alloc = stacked_area(by_cls, "Parité de risque : part du capital par classe d'actifs (revue chaque mois)", colors)
        avg = by_cls.mean()
        alloc += "<p class='method'>Part moyenne pendant le test : " + ", ".join(
            f"{esc(k)} {pct(v, digits=0)}" for k, v in avg.items()) + ".</p>"

    sim_rows, sim_errors = _simulation_rows(res)
    sim_html = ""
    if sim_rows:
        sim_html = (
            "<h2>Le vrai bot sur la plateforme virtuelle</h2>"
            "<p class='intro'>Pour les bots acheteurs (crypto et ETF), le programme qui passerait de vrais ordres "
            "(boucle <code>Trader</code> et courtier réel) a été rejoué jour après jour sur une plateforme simulée : "
            "soldes, ordres au marché, stops posés chez la plateforme, frais et glissement. Il démarre le "
            f"{hold:%d/%m/%Y} avec {money(lab.starting_cash)} $. Ses ordres sont ensuite comparés un à un à ceux du "
            "backtest : même sens, même jour d'exécution, même nature (stop ou ordre au marché), montant à "
            f"{pct(SIM_SIZE_TOL, digits=0)} du capital près et prix à {pct(SIM_PRICE_TOL)} près. « Identiques » : "
            "chaque ordre a son équivalent et les deux courbes de capital ne s'écartent jamais de plus de "
            f"{pct(SIM_EQUITY_TOL, digits=0)}.</p>"
            "<div class='scroll'><table><thead><tr><th>Bot</th><th>Ordres (bot)</th><th>Ordres (backtest)</th>"
            "<th>Ordres identiques</th><th>Stops posés</th><th>Rdt/an bot</th><th>Rdt/an backtest</th>"
            "<th>Écart de capital max</th><th>Perte max bot</th><th>Cycles en erreur</th><th class='l'>Verdict</th>"
            f"</tr></thead><tbody>{sim_rows}</tbody></table></div>"
            + (f"<p class='method'>Cycles en erreur (le vrai bot réessaierait au cycle suivant) :</p>"
               f"<ul class='facts method'>{sim_errors}</ul>" if sim_errors else "")
            + "<p class='method'>Le vrai bot garde une petite marge pour les frais à l'achat : ses montants diffèrent "
            "un peu de ceux du backtest, ce qui peut décaler de quelques jours un rééquilibrage. Le stop suit le "
            "cours : à chaque clôture où son niveau change, il est déplacé chez la plateforme (modifié sur place, ou "
            "annulé puis reposé) ; la colonne « Stops posés » compte ces poses et déplacements. Le coupe-circuit "
            f"vend tout et arrête le bot quand le capital recule de {pct(lab.limits.max_drawdown_halt, digits=0)} "
            "depuis son sommet : il faut alors une intervention humaine.</p>"
        )

    generated = datetime.now(timezone.utc).strftime("%d/%m/%Y")
    n_cls = len({b.spec.asset_class for b in res.bots})
    return f"""<!DOCTYPE html>
<html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Labo virtuel des bots de trading</title><style>{CSS}</style></head>
<body class="viz"><main>
<h1>Labo virtuel : {len(res.bots)} bots, {n_cls} classes d'actifs</h1>
<p class="sub">Sélection avant le {hold:%d/%m/%Y}, test du {hold:%d/%m/%Y} au {end:%d/%m/%Y} · généré le {generated}</p>
<p class="intro">Chaque bot essaie plusieurs stratégies classiques, avec leurs réglages publiés. Il garde celle qui avait
le meilleur ratio de Sharpe <em>avant</em> {hold:%Y}, puis on regarde ce qu'elle a donné <em>après</em>, sur une période
que le choix n'a jamais vue. Une stratégie trop faible avant le test n'est pas retenue : le bot reste en liquidités.</p>
{tiles}
<h2>Portefeuilles pendant le test</h2>
{charts}
<div class="scroll"><table><thead><tr><th>Portefeuille</th><th>Rendement / an</th><th>Volatilité</th><th>Sharpe</th><th>Perte max</th><th>Capital final</th></tr></thead>
<tbody>{pf_table}</tbody></table></div>
{pf_notes}
{alloc}
<h2>Les bots</h2>
<p class="intro">Résultats de la stratégie retenue pendant le test, comparés à l'achat-conservation du même marché
(sans objet pour le forex, où acheter une devise revient à en vendre une autre).</p>
<div class="scroll"><table class="bots"><thead><tr><th>Marché</th><th class="l">Stratégie retenue</th><th>Sharpe sélection</th>
<th>Sharpe test</th><th>Rdt/an test</th><th>Perte max test</th><th>Temps investi</th><th>Achat-conserv. rdt/an</th><th>Achat-conserv. perte max</th><th class="l">Pourquoi ce choix</th></tr></thead>
<tbody>{_bot_rows(res)}</tbody></table></div>
{_class_charts(res)}
<h2>Le tournoi en détail</h2>
<p class="intro">Ratio de Sharpe de chaque candidate : <span class="pair"><span class="a">sélection</span><span class="arrow">→</span><strong>test</strong></span>.
« Retenue » est le choix fait avant le test ; « meilleure en test » est celle qu'il aurait fallu choisir, ce qu'on ne pouvait pas savoir.
Pour un même marché, toutes les candidates sont mesurées sur la même période de sélection : du jour où la plus lente à démarrer
(la plus longue période de chauffe) peut agir jusqu'au test.</p>
{_tournament(res)}
<h2>Les bots se ressemblent-ils ?</h2>
<p class="intro">Corrélation des rendements mensuels pendant le test. Plus elle est faible, plus combiner les bots réduit le risque.</p>
{_correlation(res)}
{sim_html}
<h2>À savoir</h2>
<ul class="facts">
<li>Des résultats passés, même sur une période de test honnête, ne garantissent rien pour l'avenir : une seule période de test, c'est un seul tirage.</li>
<li>Coûts inclus : crypto {pct(lab.costs['crypto'].fee_rate, digits=2)} de frais et {pct(lab.costs['crypto'].slippage, digits=2)} de glissement par ordre ;
ETF {pct(lab.costs['etf'].fee_rate, digits=2)} et {pct(lab.costs['etf'].slippage, digits=2)} ; forex {pct(lab.costs['forex'].fee_rate, digits=3)} et {pct(lab.costs['forex'].slippage, digits=2)},
plus {pct(lab.costs['forex'].long_rate, digits=0)} par an de portage (« swap ») dans les deux sens, une hypothèse prudente qui ignore le différentiel de taux réel.</li>
<li>Les liquidités ne rapportent rien dans ces calculs. En réalité, l'argent hors marché rapporte un intérêt, ce qui avantagerait les stratégies souvent en liquidités.</li>
<li>Forex : cours de clôture de la Réserve fédérale seulement, un par jour (le fixing). Les stops y sont vérifiés d'une clôture à l'autre, pas en séance : un stop franchi est exécuté au fixing qui le franchit, pas à son niveau (hypothèse prudente). Le bot réel ne vend pas à découvert : ces bots n'existent que dans le labo.</li>
<li>Bourse : ETF ajustés des dividendes.</li>
{_data_ends(res)}
<li>Crypto : moins de deux ans d'historique avant le test, trop peu pour un tournoi. Le canal de Donchian 55/20 y est donc un choix a priori : ce sont les réglages classiques des « Turtles », mais je connaissais déjà l'historique complet en les choisissant. Ce n'est donc pas un test parfaitement aveugle.</li>
<li>Pas d'effet de levier : exposition maximale de 100 % du capital de chaque bot.</li>
</ul>
<p class="method">Méthode : décision à la clôture, exécution à l'ouverture suivante. Actions et crypto : un stop est exécuté à
son prix, ou à l'ouverture si le cours a sauté par-dessus. Forex : les données n'ont qu'un cours par jour (le fixing) ; un stop
franchi est exécuté au fixing, hypothèse prudente. Portefeuille « parité de risque » : chaque bot reçoit une part inversement
proportionnelle à sa volatilité des {int(lab.portfolio.get('vol_window', 126))} dernières séances ({_cap_text(lab)}), revue chaque mois, coûts de transfert inclus.
Ce mode de répartition a été fixé avant le test ; les poids égaux sont montrés pour comparaison, sans qu'on puisse
choisir après coup le meilleur des deux. Défaut constaté en lisant les résultats : un bot en liquidités a une volatilité presque
nulle et reçoit donc le poids maximal, du capital qui dort. Une version corrigée (volatilité du marché plutôt que du bot) serait à
valider sur une autre période avant d'y croire.</p>
</main><script>{JS}</script></body></html>"""
