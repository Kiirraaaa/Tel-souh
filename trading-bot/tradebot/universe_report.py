"""Page HTML du test multi-cryptos : un fichier, sans dépendance externe."""

from __future__ import annotations

import math
from datetime import datetime, timezone

import numpy as np

from .lab_report import CSS, JS, SERIES, esc, line_chart, money, num, pct
from .universe import (BUY_HOLD, DRAWDOWN_TOLERANCE, EQUAL_SHARES, EQUAL_WEIGHT, KEPT_SHARES, MONTHS, ORDER_MARGIN,
                       SHARPE_TOLERANCE, SIZE_BASKETS, WEIGHTINGS, SizeStudy, UniverseConfig, VintageResult, basket_stats,
                       diversification, halt_text, ignored_text, kept_text, scoreboard, weighting_label)

# Paniers sans stratégie, montrés comme repères après ceux des stratégies.
REFERENCES = (BUY_HOLD, EQUAL_WEIGHT)

EXTRA_CSS = """
details{background:var(--surface);border:1px solid var(--ring);border-radius:10px;margin:10px 0;padding:0 14px}
details[open]{padding-bottom:10px} summary{cursor:pointer;font-weight:600;padding:10px 0}
details .scroll{border:0;border-radius:0}
tr.pick th,tr.pick td{background:color-mix(in oklab,var(--s1) 10%,var(--surface))}
table.sizes th[scope=row]{white-space:nowrap}
"""


def _range(values: list[float], signed: bool = False) -> str:
    vals = [v for v in values if v is not None and not math.isnan(v)]
    if not vals:
        return "—"
    lo, hi = min(vals), max(vals)
    if abs(hi - lo) < 5e-4:
        return pct(lo, signed=signed)
    return f"{pct(lo, signed=signed)} à {pct(hi, signed=signed)}"


def _count(n: int, word: str) -> str:
    """« 1 départ », « 6 départs »."""
    return f"{n} {word}{'s' if n > 1 else ''}"


def _sizes(results: list[VintageResult]) -> str:
    """Nombre de cryptos par univers, tel qu'il est (« 19 à 20 ») : un
    départ peut en compter moins que `size`, faute de paires éligibles."""
    sizes = [len(r.coins) for r in results]
    lo, hi = min(sizes), max(sizes)
    return str(lo) if lo == hi else f"{lo} à {hi}"


def _start_day(results: list[VintageResult]) -> str:
    """Date du choix de l'univers, d'après les départs (un premier du mois)."""
    months = {r.date.month for r in results}
    if len(months) == 1:
        return f"au 1<sup>er</sup> {MONTHS[months.pop() - 1]} de chaque année de départ"
    return "au premier jour de chaque mois de départ"


def _colors(cfg: UniverseConfig) -> dict[str, str]:
    names = [c.label for c in cfg.strategies] + list(REFERENCES)
    return {n: SERIES[k % len(SERIES)] for k, n in enumerate(names)}


def _tiles(results: list[VintageResult], cfg: UniverseConfig) -> str:
    main = cfg.strategies[0].label
    stats = [basket_stats(r) for r in results]
    boards = [scoreboard(r) for r in results]
    n = sum(b["n"] for b in boards)
    smaller = sum(b["smaller_drawdown"] for b in boards)
    better = sum(b["better_sharpe"] for b in boards)
    # Une même crypto revient d'un départ à l'autre : on compte des cas.
    coins = len({sym for b in boards for sym in b["symbols"]})
    delisted = {c.symbol for r in results for c in r.tested() if c.delisted}
    return (
        "<div class='tiles'>"
        f"<div class='tile'><div class='k'>Panier du bot ({esc(main)}) : rendement par an</div>"
        f"<div class='v'>{_range([s[main]['cagr'] for s in stats], signed=True)}</div>"
        f"<div class='d'>selon l'année de départ ({_count(len(results), 'départ')}) ; achat-conservation : "
        f"{_range([s[BUY_HOLD]['cagr'] for s in stats], signed=True)}</div></div>"
        f"<div class='tile'><div class='k'>Perte maximale du panier</div>"
        f"<div class='v'>{_range([s[main]['max_drawdown'] for s in stats])}</div>"
        f"<div class='d'>achat-conservation : {_range([s[BUY_HOLD]['max_drawdown'] for s in stats])}</div></div>"
        f"<div class='tile'><div class='k'>Cas crypto × départ où la perte maximale est plus faible qu'en "
        f"achat-conservation</div><div class='v'>{smaller} sur {n}</div><div class='d'>{n} cas "
        f"({_count(coins, 'crypto')}, {_count(len(results), 'départ')}) ; meilleur ratio de Sharpe : "
        f"{better} cas sur {n}</div></div>"
        f"<div class='tile'><div class='k'>Cryptos retirées de la cote ou interrompues</div>"
        f"<div class='v'>{len(delisted)}</div><div class='d'>tous départs confondus ; gardées dans le test "
        "jusqu'à leur dernier cours</div></div>"
        "</div>"
    )


def _basket_table(results: list[VintageResult], colors: dict[str, str]) -> str:
    rows = []
    for res in results:
        rows.append(f"<tr class='grp'><th colspan='6'>Départ le {res.date:%d/%m/%Y} "
                    f"({len(res.tested())} cryptos testées, jusqu'au {res.end:%d/%m/%Y})</th></tr>")
        for name, s in basket_stats(res).items():
            final = res.baskets[name].equity.iloc[-1]
            rows.append(
                f"<tr><th scope='row'><span class='lg'><i style='background:{colors.get(name, SERIES[0])}'></i></span>"
                f"{esc(name)}</th><td>{pct(s.get('cagr'), signed=True)}</td><td>{pct(s.get('volatility'))}</td>"
                f"<td><strong>{num(s.get('sharpe'))}</strong></td><td>{pct(s.get('max_drawdown'))}</td>"
                f"<td>{money(final)}</td></tr>"
            )
    return (
        "<div class='scroll'><table><thead><tr><th>Panier</th><th>Rendement / an</th><th>Volatilité</th>"
        f"<th>Sharpe</th><th>Perte max</th><th>Capital final</th></tr></thead><tbody>{''.join(rows)}</tbody></table></div>"
    )


def _charts(res: VintageResult, cfg: UniverseConfig, colors: dict[str, str]) -> str:
    main = cfg.strategies[0].label
    curves = {n: (p.equity, colors.get(n, SERIES[0])) for n, p in res.baskets.items()}
    out = line_chart(curves, f"Départ le {res.date:%d/%m/%Y} : capital des paniers "
                             f"({money(cfg.starting_cash)} au départ, échelle logarithmique)",
                     log_scale=True, max_points=300,
                     desc="Une courbe par panier : une par stratégie, puis les deux repères sans stratégie.")
    dd = {n: (s / s.cummax() - 1, c) for n, (s, c) in curves.items() if n in (main, BUY_HOLD)}
    out += line_chart(dd, "Recul depuis le dernier sommet : le bot et l'achat-conservation", kind="pct",
                      height=180, max_points=300, desc="Perte en cours par rapport au plus haut précédent.")
    return out


def _coin_table(res: VintageResult, cfg: UniverseConfig) -> str:
    rows = []
    for c in res.coins:
        vol = f"{c.volume / 1e6:,.0f}".replace(",", "\u202f")
        if c.skipped:
            rows.append(f"<tr class='off'><th scope='row'>{esc(c.name)}</th><td>{vol}</td>"
                        f"<td class='l' colspan='7'>{esc(c.skipped)}</td></tr>")
            continue
        s, b = c.runs[0].stats, c.buy_hold_stats
        dag = " †" if c.delisted else ""
        rows.append(
            f"<tr><th scope='row'>{esc(c.name)}</th><td>{vol}</td>"
            f"<td class='l'>{c.start:%m/%Y} → {c.end:%m/%Y}{dag}</td>"
            f"<td><strong>{num(s.get('sharpe'))}</strong></td><td>{num(b.get('sharpe'))}</td>"
            f"<td><strong>{pct(s.get('max_drawdown'), digits=0)}</strong></td><td>{pct(b.get('max_drawdown'), digits=0)}</td>"
            f"<td><strong>{pct(s.get('total_return'), signed=True, digits=0)}</strong></td>"
            f"<td>{pct(b.get('total_return'), signed=True, digits=0)}</td></tr>"
        )
    sb = scoreboard(res)
    main = cfg.strategies[0].label
    verdict = (
        f"{esc(main)} : meilleur Sharpe que l'achat-conservation pour {sb['better_sharpe']} cryptos sur {sb['n']}, "
        f"perte maximale plus faible pour {sb['smaller_drawdown']} sur {sb['n']} (médiane "
        f"{pct(sb['median_dd_strategy'], digits=0)} contre {pct(sb['median_dd_buy_hold'], digits=0)}). "
        f"Capital en baisse à la fin : {sb['lost_strategy']} cryptos avec le bot, {sb['lost_buy_hold']} en "
        "achat-conservation. † : plus cotée, ou cotation interrompue."
    )
    return (
        f"<details><summary>Départ le {res.date:%d/%m/%Y} : les {len(res.coins)} cryptos, une par une</summary>"
        "<div class='scroll'><table><thead><tr><th>Crypto</th><th>Volume du mois précédent (M USDT)</th>"
        "<th class='l'>Période</th><th>Sharpe bot</th><th>Sharpe A-C</th><th>Perte max bot</th><th>Perte max A-C</th>"
        f"<th>Total bot</th><th>Total A-C</th></tr></thead><tbody>{''.join(rows)}</tbody></table></div>"
        f"<p class='method'>{verdict}</p></details>"
    )


def _strategy_table(results: list[VintageResult], cfg: UniverseConfig, colors: dict[str, str]) -> str:
    rows = []
    stats = [basket_stats(r) for r in results]
    for k, cand in enumerate(cfg.strategies):
        boards = [scoreboard(r, k) for r in results]
        n = sum(b["n"] for b in boards)
        cagr = [s[cand.label]["cagr"] for s in stats]
        dd = [s[cand.label]["max_drawdown"] for s in stats]
        sharpe = [s[cand.label]["sharpe"] for s in stats]
        rows.append(
            f"<tr><th scope='row'><span class='lg'><i style='background:{colors[cand.label]}'></i></span>{esc(cand.label)}"
            f"{' (le bot)' if k == 0 else ''}</th><td>{pct(float(np.median(cagr)), signed=True)}</td>"
            f"<td>{pct(min(cagr), signed=True)}</td><td>{num(float(np.median(sharpe)))}</td><td>{pct(max(dd))}</td>"
            f"<td>{sum(b['smaller_drawdown'] for b in boards)} / {n}</td><td>{sum(b['better_sharpe'] for b in boards)} / {n}</td></tr>"
        )
    for name in REFERENCES:
        cagr = [s[name]["cagr"] for s in stats]
        rows.append(
            f"<tr><th scope='row'><span class='lg'><i style='background:{colors[name]}'></i></span>{esc(name)}</th>"
            f"<td>{pct(float(np.median(cagr)), signed=True)}</td><td>{pct(min(cagr), signed=True)}</td>"
            f"<td>{num(float(np.median([s[name]['sharpe'] for s in stats])))}</td>"
            f"<td>{pct(max(s[name]['max_drawdown'] for s in stats))}</td><td>—</td><td>—</td></tr>"
        )
    return (
        "<div class='scroll'><table><thead><tr><th>Stratégie (paniers)</th><th>Rdt/an médian</th><th>Pire rdt/an</th>"
        "<th>Sharpe médian</th><th>Pire perte max</th><th>Cas : perte max plus faible qu'A-C</th>"
        f"<th>Cas : meilleur Sharpe qu'A-C</th></tr></thead><tbody>{''.join(rows)}</tbody></table></div>"
    )


def _tested(study: SizeStudy, n: int) -> str:
    """Cryptos réellement testées pour N (« 19 à 20 » : moins au départ 2019)."""
    counts = [len(x) for x in study.names[n]]
    lo, hi = min(counts), max(counts)
    return str(lo) if lo == hi else f"{lo} à {hi}"


def _size_summary(study: SizeStudy, cfg: UniverseConfig) -> str:
    rows = []
    c = study.choice
    for name in SIZE_BASKETS:
        title = f"{name} (repère)" if name == BUY_HOLD else f"Le bot, {weighting_label(name, cfg).lower()}"
        if name == KEPT_SHARES:
            title += " (comme le vrai portefeuille)"
        rows.append(f"<tr class='grp'><th colspan='9'>{esc(title)}</th></tr>")
        for n in study.sizes:
            a = study.summary(name, n)
            kept = name == KEPT_SHARES and study.kept is not None
            pick = (name == c.weighting and n == c.size) or (kept and n == study.kept[1])
            best = (name in WEIGHTINGS and n == c.best[name]) or (kept and n == study.kept[0])
            mark = (" ✓" if pick else "") + (" ★" if best else "")
            cls = " class='pick'" if pick else ""
            rows.append(
                f"<tr{cls}><th scope='row'>N = {n}{mark}</th><td>{_tested(study, n)}</td>"
                f"<td>{pct(a['median_cagr'], signed=True)}</td><td>{pct(a['worst_cagr'], signed=True)}</td>"
                f"<td><strong>{num(a['median_sharpe'])}</strong></td><td>{num(a['worst_sharpe'])}</td>"
                f"<td>{pct(a['median_dd'])}</td><td><strong>{pct(a['worst_dd'])}</strong></td></tr>"
            )
    return (
        "<div class='scroll'><table class='sizes'><thead><tr><th>Panier</th><th>Cryptos testées</th>"
        "<th>Rdt/an médian</th><th>Pire rdt/an</th><th>Sharpe médian</th><th>Pire Sharpe</th>"
        f"<th>Perte max médiane</th><th>Pire perte max</th></tr></thead><tbody>{''.join(rows)}</tbody></table></div>"
    )


def _size_detail(study: SizeStudy, cfg: UniverseConfig) -> str:
    """Départ par départ : rendement par an, perte maximale, Sharpe."""
    years = [f"{d:%Y}" for d in study.dates]
    out = []
    for key, title, fmt, worst in (
        ("cagr", "Rendement par an", lambda v: pct(v, signed=True), min),
        ("max_drawdown", "Perte maximale", pct, max),
        ("sharpe", "Ratio de Sharpe", num, min),
    ):
        rows = []
        for name in SIZE_BASKETS:
            label = weighting_label(name, cfg)
            rows.append(f"<tr class='grp'><th colspan='{len(years) + 3}'>{esc(label)}</th></tr>")
            for n in study.sizes:
                vals = [s[key] for s in study.stats[(name, n)]]
                cells = "".join(f"<td>{fmt(v)}</td>" for v in vals)
                rows.append(f"<tr><th scope='row'>N = {n}</th>{cells}<td><strong>{fmt(float(np.median(vals)))}</strong>"
                            f"</td><td>{fmt(worst(vals))}</td></tr>")
        head = "".join(f"<th>{y}</th>" for y in years)
        out.append(f"<h3>{title}</h3><div class='scroll'><table class='sizes'><thead><tr><th>Panier</th>{head}"
                   f"<th>Médiane</th><th>Pire</th></tr></thead><tbody>{''.join(rows)}</tbody></table></div>")
    return ("<details><summary>Départ par départ : rendement, perte maximale, Sharpe</summary>"
            f"{''.join(out)}</details>")


def _size_section(study: SizeStudy, cfg: UniverseConfig) -> str:
    c, z = study.choice, study.sizing
    chosen = study.summary(c.weighting, c.size)
    answer, why = diversification(study)
    halts = halt_text(study)
    kept = kept_text(study)
    one, two = (study.leaders(k) if k in study.sizes else None for k in (1, 2))
    leaders = ""
    if one and two:
        leaders = (f" À chaque départ, N = 1 est {esc(one[0])} seul et N = 2, {esc(' et '.join(two))} : ce sont les "
                   "deux plus échangées.")
    weights = "parts égales" if c.weighting == EQUAL_SHARES else "parts inversement proportionnelles à la volatilité"
    capital = ""
    if z.orders:
        capital = (
            "<div class='tile'><div class='k'>Capital minimal par bot</div>"
            f"<div class='v'>{money(z.capital_per_bot)} USD</div><div class='d'>soit {money(z.total)} USD pour "
            f"{c.size} bot{'s' if c.size > 1 else ''} "
            f"({weights}) : l'ordre médian du bot vaut {pct(z.median_fraction, digits=0)} de son capital, et doit "
            f"valoir au moins {ORDER_MARGIN} fois l'ordre minimal ({money(z.min_order_value)} USD)."
            f"{esc(ignored_text(z))}</div></div>"
        )
    return f"""
<h2>Combien de cryptos ?</h2>
<p class="intro">Même bot, mêmes départs, mêmes coûts ; mais le panier ne garde que les N premières cryptos du
classement de chaque départ (les plus échangées le mois précédent), choisies <em>à la date du
départ</em>.{leaders}
Deux façons de partager le capital, revues chaque mois, frais des montants déplacés compris : à parts égales, ou
à l'inverse de la volatilité du cours de chaque crypto sur les {cfg.inverse_vol_days} jours précédents (une crypto
deux fois plus agitée reçoit une part deux fois plus petite). Repère : l'achat-conservation des mêmes N cryptos.</p>
<div class="tiles">
<div class="tile"><div class="k">Nombre de cryptos retenu (règle fixée d'avance)</div><div class="v">{c.size}</div>
<div class="d">{esc(weighting_label(c.weighting, cfg).lower())} ; Sharpe médian {num(chosen['median_sharpe'])},
pire perte maximale {pct(chosen['worst_dd'])}, pire rendement {pct(chosen['worst_cagr'], signed=True)} par an.
{f"Avec des parts jamais revues, comme le vrai portefeuille : <strong>{study.kept[1]}</strong>." if study.kept else ""}</div>
</div>
<div class="tile"><div class="k">Diversifier au-delà du bitcoin et de l'ether a-t-il aidé ?</div>
<div class="v">{answer}</div><div class="d">{esc(why[:1].upper() + why[1:])}</div></div>
{capital}
</div>
{_size_summary(study, cfg)}
<p class="method">Règle fixée avant de mesurer : pour chaque façon de partager, le nombre retenu est le plus petit
dont le Sharpe médian (sur les {len(study.dates)} départs) est à {num(SHARPE_TOLERANCE)} au plus du meilleur, et dont
la pire perte maximale ne dépasse pas celle du meilleur de plus de {DRAWDOWN_TOLERANCE * 100:.0f} points ; même règle
entre les deux façons de partager, parts égales préférées. ✓ : retenu ; ★ : meilleur Sharpe médian.</p>
{_size_detail(study, cfg)}
<ul class="facts">
{f"<li><strong>{esc(kept)}</strong></li>" if kept else ""}
<li>À l'inverse de la volatilité, les parts suivent l'agitation du cours de chaque crypto, pas celle du bot : un bot
souvent en liquidités paraît peu risqué, et recevrait trop de capital (constat du labo).</li>
<li>Médianes et pires cas sur {len(study.dates)} départs seulement, qui se chevauchent (le premier départ contient
les périodes de tous les suivants) : des écarts de quelques centièmes de Sharpe ne prouvent rien.</li>
{f"<li>{esc(halts)}</li>" if halts else ""}
</ul>"""


def render_universe(results: list[VintageResult], cfg: UniverseConfig, study: SizeStudy | None = None) -> str:
    colors = _colors(cfg)
    main = cfg.strategies[0].label
    first, last = results[0].date, results[-1].date
    end = max(r.end for r in results)
    generated = datetime.now(timezone.utc).strftime("%d/%m/%Y")
    cost = cfg.costs.fee_rate + cfg.costs.slippage
    sections = "".join(_charts(r, cfg, colors) for r in results)
    coins = "".join(_coin_table(r, cfg) for r in results)
    stats = [basket_stats(r) for r in results]
    behind = sum(s[main]["cagr"] < s[BUY_HOLD]["cagr"] for s in stats)
    return f"""<!DOCTYPE html>
<html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Au-delà du bitcoin : test sans biais du survivant</title><style>{CSS}{EXTRA_CSS}</style></head>
<body class="viz"><main>
<h1>Au-delà du bitcoin : {len(results)} univers de {_sizes(results)} cryptos</h1>
<p class="sub">Départs du {first:%d/%m/%Y} au {last:%d/%m/%Y}, données jusqu'au {end:%d/%m/%Y} · généré le {generated}</p>
<p class="intro">Le labo n'avait testé le bot que sur le bitcoin et l'ether, les deux survivants les plus connus. Ici,
{_start_day(results)}, on prend jusqu'à {cfg.size} cryptos, les plus échangées le mois précédent,
telles qu'on les voyait <em>à cette date</em> : les futures perdantes en font partie (retirées de la cote, effondrées).
Même stratégie, mêmes réglages qu'avant, aucun ajustement sur ces données ; mêmes coûts : {pct(cost, digits=2)} par ordre.</p>
{_tiles(results, cfg)}
<h2>Les paniers, départ par départ</h2>
<p class="intro">Le panier de chaque stratégie répartit le capital à parts égales entre les cryptos encore cotées, revues
chaque mois, frais des montants déplacés compris ; « {esc(main)} » est celui du bot. Deux repères sans stratégie, sur
les mêmes cryptos : « {BUY_HOLD} » les achète à parts égales au départ et les garde, sans jamais rééquilibrer (la part
d'une crypto cotée depuis peu attend en liquidités ; une crypto retirée de la cote est vendue une fois, à son dernier
cours) ; « {esc(EQUAL_WEIGHT)} » les remet à parts égales chaque mois, et revend donc chaque mois une partie des
gagnantes.</p>
{_basket_table(results, colors)}
{sections}
<h2>Toutes les stratégies, tous départs confondus</h2>
<p class="intro">Les autres stratégies du labo, avec leurs réglages du labo, pour comparaison. Les deux dernières colonnes
comptent les cas crypto × départ, chacun comparé à l'achat-conservation de la même crypto sur la même période (celle de
la stratégie, après sa période de chauffe).</p>
{_strategy_table(results, cfg, colors)}
{_size_section(study, cfg) if study is not None else ''}
<h2>Crypto par crypto</h2>
{coins}
<h2>À savoir</h2>
<ul class="facts">
<li>Le bot ne cherche pas à gagner plus que l'achat-conservation dans un marché qui monte : il sort quand la tendance casse.
Ici, son panier rapporte moins par an que l'achat-conservation pour {behind} départ{'s' if behind > 1 else ''} sur
{len(results)}. Son intérêt se lit surtout dans la perte maximale, beaucoup plus faible.</li>
<li>Univers choisi par une règle fixe : les paires en USDT les plus échangées sur Binance le mois précédent (volume en USDT),
hors stablecoins, devises, jetons à effet de levier et jetons « enveloppés ».</li>
<li>Une crypto quitte le test à sa dernière cotation avant une interruption de plus de {cfg.max_gap_days} jours : on la
suppose vendue à ce cours, ce qui est optimiste quand l'arrêt est brutal.</li>
<li>Les réglages ({esc(main)}) ont été fixés avant ce test, mais en connaissant l'histoire du bitcoin : ce n'est pas un test
parfaitement aveugle. Des départs différents donnent des résultats très différents : une seule année ne prouve rien.</li>
<li>Prix des paires en USDT de Binance. Au Canada, le bot échangerait les mêmes cryptos contre des dollars canadiens ou
américains (Kraken, par exemple) : prix proches, pas identiques, et pas toutes les cryptos sont offertes.</li>
<li>Coûts : {pct(cfg.costs.fee_rate, digits=2)} de frais et {pct(cfg.costs.slippage, digits=2)} de glissement par ordre
(ordre au marché, premier palier de Kraken), y compris pour les montants déplacés entre cryptos. Les liquidités ne
rapportent rien. Pas d'effet de levier.</li>
<li>Des résultats passés ne garantissent rien pour l'avenir.</li>
</ul>
<p class="method">Méthode : décision à la clôture, exécution à l'ouverture suivante ; stops exécutés au prix du stop, ou à
l'ouverture si le marché a sauté par-dessus. Les bougies d'avant le départ servent seulement à calculer les indicateurs ;
une crypto cotée depuis peu attend la fin de la période de chauffe de chaque stratégie.</p>
</main><script>{JS}</script></body></html>"""
