"""Bot de trading crypto spot, long uniquement.

Le même code de stratégie sert au backtest, au trading papier et au trading
réel : une stratégie ne voit que des bougies clôturées, et ses ordres sont
exécutés à l'ouverture de la bougie suivante.
"""

__version__ = "0.1.0"
