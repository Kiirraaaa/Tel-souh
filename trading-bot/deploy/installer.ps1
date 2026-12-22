# Installation du bot de trading en mode papier sous Windows (PowerShell 5.1
# ou plus récent).
#
# Dans PowerShell, depuis le dossier du projet (trading-bot) :
#   powershell -ExecutionPolicy Bypass -File deploy\installer.ps1
#   powershell -ExecutionPolicy Bypass -File deploy\installer.ps1 -Portefeuille
# Options :
#   -Portefeuille   portefeuille de bots (portefeuille.yaml, commandes « portfolio »)
#                   au lieu d'un seul bot (config.yaml)
#   -Oui            programmer la tâche sans poser la question
#   -SansTache      tout installer, sans rien programmer
#   -Desinstaller   retirer la tâche planifiée « Bot de trading »
#
# Python 3.10 ou plus récent, environnement .venv et bibliothèques, copie du
# modèle de configuration (jamais d'écrasement), vérification en lecture seule,
# puis, après confirmation, la tâche planifiée de deploy\windows-tache.ps1 (un
# passage toutes les 15 minutes ; une seule tâche, remplacée si elle existe).
# Jamais de droits d'administrateur, de clé API ni de mode réel.
#
# Pour les tests : TRADEBOT_PYTHON (Python qui crée .venv) et TRADEBOT_TACHE
# (script à la place de deploy\windows-tache.ps1).
# Enregistré en UTF-8 avec BOM : sans lui, Windows PowerShell 5.1 lit mal les
# accents.

[CmdletBinding()]
param(
    [switch]$Portefeuille,
    [switch]$Oui,
    [switch]$SansTache,
    [switch]$Desinstaller
)

Set-StrictMode -Version 2.0
$ErrorActionPreference = "Stop"

function Write-Etape([int]$Numero, [string]$Texte) {
    Write-Host ""
    Write-Host "[$Numero/5] $Texte"
}

function Stop-Installation([string]$Texte, [string[]]$Details = @()) {
    Write-Host "Erreur : $Texte" -ForegroundColor Red
    foreach ($ligne in $Details) { Write-Host "  $ligne" }
    exit 1
}

# Lance une commande sans rien afficher : $true si elle réussit. Sous
# PowerShell 5.1, la sortie d'erreur d'un programme redirigée deviendrait
# sinon une erreur qui arrête le script. Pour la même raison, les programmes
# dont la sortie s'affiche (venv, pip, check) tournent avec
# $ErrorActionPreference = "Continue" : quand la sortie de PowerShell est
# elle-même redirigée (script lancé par un autre programme, Claude compris),
# chaque ligne d'erreur deviendrait une erreur ; seul le code de sortie compte.
function Test-Commande([scriptblock]$Bloc) {
    $ancien = $ErrorActionPreference
    $ErrorActionPreference = "Continue"
    try {
        & $Bloc *> $null
        return ($LASTEXITCODE -eq 0)
    } catch {
        return $false
    } finally {
        $ErrorActionPreference = $ancien
    }
}

# Version d'un Python (« 3.12.1 », et Ok si 3.10 ou plus récent), $null s'il ne
# répond pas (absent, ou raccourci du Microsoft Store sans Python installé).
function Get-VersionPython([string]$Exe, [string[]]$Debut) {
    if (-not (Get-Command $Exe -ErrorAction SilentlyContinue)) { return $null }
    # Pas de guillemets doubles dans le code : PowerShell 5.1 les retire des arguments.
    $sonde = 'import sys; print(''%d.%d.%d'' % sys.version_info[:3]); sys.exit(sys.version_info < (3, 10))'
    $ancien = $ErrorActionPreference
    $ErrorActionPreference = "Continue"
    try {
        $sortie = & $Exe @Debut -c $sonde 2> $null
        $code = $LASTEXITCODE
    } catch {
        return $null
    } finally {
        $ErrorActionPreference = $ancien
    }
    $version = "$($sortie | Select-Object -First 1)".Trim()
    if ($version -notmatch '^\d+\.\d+\.\d+$') { return $null }
    return [pscustomobject]@{ Version = $version; Ok = ($code -eq 0) }
}

$Projet = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot "..")).Path
if (-not (Test-Path -LiteralPath (Join-Path $Projet "requirements.txt")) -or
    -not (Test-Path -LiteralPath (Join-Path $Projet "tradebot"))) {
    Stop-Installation "dossier du projet introuvable autour de $PSScriptRoot : lancez deploy\installer.ps1 depuis le dossier trading-bot."
}
Set-Location -LiteralPath $Projet

if ($env:TRADEBOT_TACHE) { $Tache = $env:TRADEBOT_TACHE } else { $Tache = Join-Path $PSScriptRoot "windows-tache.ps1" }
# Hors de Windows (pwsh sous Linux ou macOS, pour les tests), le .venv a une autre forme.
if ($env:OS -eq "Windows_NT") {
    $VenvPy = Join-Path $Projet ".venv\Scripts\python.exe"
    $VenvAffiche = ".venv\Scripts\python.exe"
} else {
    $VenvPy = Join-Path $Projet ".venv/bin/python"
    $VenvAffiche = ".venv/bin/python"
}

if ($Portefeuille) {
    $Config = "portefeuille.yaml"
    $Modele = "portefeuille.recommande.yaml"
    $Statut = "portfolio status --config $Config"
    $Journal = "state-portefeuille\portefeuille.log (tous les bots)"
    $Ordres = "state-portefeuille\<crypto>\trades.csv"
    $OptionRelance = " -Portefeuille"
} else {
    $Config = "config.yaml"
    $Modele = "config.example.yaml"
    $Statut = "status --config $Config"
    $Journal = "state\bot.log"
    $Ordres = "state\trades.csv"
    $OptionRelance = ""
}

if ($Desinstaller) {
    Write-Host "Retrait de la tâche planifiée du bot."
    try {
        & $Tache -Retirer
    } catch {
        Stop-Installation "retrait de la tâche impossible : $($_.Exception.Message)"
    }
    exit 0
}

Write-Host "Bot de trading : installation en mode papier (aucun argent en jeu) dans $Projet"

Write-Etape 1 "Python 3.10 ou plus récent"
if ($env:TRADEBOT_PYTHON) {
    $Candidats = @([pscustomobject]@{ Exe = $env:TRADEBOT_PYTHON; Debut = @(); Nom = $env:TRADEBOT_PYTHON })
} else {
    $Candidats = @(
        [pscustomobject]@{ Exe = "py"; Debut = @("-3"); Nom = "py -3" },
        [pscustomobject]@{ Exe = "python"; Debut = @(); Nom = "python" },
        [pscustomobject]@{ Exe = "python3"; Debut = @(); Nom = "python3" }
    )
}
$Python = $null
$Version = ""
$TropAncien = ""
foreach ($candidat in $Candidats) {
    $v = Get-VersionPython $candidat.Exe $candidat.Debut
    if ($null -eq $v) { continue }
    if ($v.Ok) {
        $Python = $candidat
        $Version = $v.Version
        break
    }
    if (-not $TropAncien) { $TropAncien = " (trouvé : $($candidat.Nom) $($v.Version), trop ancien)" }
}
if ($null -eq $Python) {
    Stop-Installation "Python 3.10 ou plus récent introuvable$TropAncien." @(
        "Installez-le depuis https://www.python.org/downloads/ (cochez « Add python.exe to PATH »),",
        "ou dans PowerShell : winget install Python.Python.3.12",
        "Puis fermez et rouvrez PowerShell, et relancez ce script."
    )
}
Write-Host "    Python $Version trouvé ($($Python.Nom))."

Write-Etape 2 "Environnement Python (.venv) et bibliothèques"
# Un .venv sans pip (création interrompue) est repris.
if ((Test-Path -LiteralPath $VenvPy) -and (Test-Commande { & $VenvPy -m pip --version })) {
    Write-Host "    .venv existe déjà."
} else {
    Write-Host "    Création de .venv..."
    $debut = $Python.Debut
    $ErrorActionPreference = "Continue"
    & $Python.Exe @debut -m venv .venv
    $ErrorActionPreference = "Stop"
    if ($LASTEXITCODE -ne 0) { Stop-Installation "création de .venv impossible (voir le message ci-dessus)." }
}
if (-not (Test-Commande { & $VenvPy -c "import sys; sys.exit(sys.version_info < (3, 10))" })) {
    Stop-Installation "le dossier .venv existant utilise un Python trop ancien : supprimez-le, puis relancez ce script."
}
Write-Host "    Installation des bibliothèques (requirements.txt) : quelques minutes la première fois."
$ErrorActionPreference = "Continue"
& $VenvPy -m pip install --disable-pip-version-check -r requirements.txt
$ErrorActionPreference = "Stop"
if ($LASTEXITCODE -ne 0) {
    Stop-Installation "installation des bibliothèques impossible (voir le message ci-dessus) : vérifiez l'accès à internet, puis relancez ce script."
}

Write-Etape 3 "Configuration"
if (Test-Path -LiteralPath $Config) {
    Write-Host "    $Config existe déjà : gardé tel quel."
} else {
    Copy-Item -LiteralPath $Modele -Destination $Config
    Write-Host "    $Config créé à partir de $Modele (mode papier)."
}
# Le mode tel que le bot le lira (PyYAML du .venv : « mode : live »,
# « "mode": live »...), et à défaut la ligne de texte.
$lecture = 'import sys, yaml; d = yaml.safe_load(open(sys.argv[1], encoding=''utf-8-sig'')); print(d.get(''mode'') if isinstance(d, dict) else None)'
$ModeLu = ""
$ancien = $ErrorActionPreference
$ErrorActionPreference = "Continue"
try {
    $ModeLu = "$(& $VenvPy -c $lecture $Config 2> $null | Select-Object -First 1)".Trim()
} catch {
    $ModeLu = ""
} finally {
    $ErrorActionPreference = $ancien
}
if ($ModeLu -eq "live" -or (Select-String -LiteralPath $Config -Pattern "^mode:\s*[""']?live" -CaseSensitive -Quiet)) {
    Stop-Installation "$Config est en mode réel (mode: live) : ce script n'installe que le mode papier." @(
        "Remettez mode: paper, ou suivez la section « Passage en réel » du README."
    )
}

Write-Etape 4 "Vérification en lecture seule (données publiques de Kraken, sans clé API)"
$ErrorActionPreference = "Continue"
if ($Portefeuille) {
    & $VenvPy -m tradebot portfolio check --config $Config
} else {
    & $VenvPy -m tradebot check --config $Config
}
$ErrorActionPreference = "Stop"
if ($LASTEXITCODE -ne 0) {
    Stop-Installation "la vérification a échoué (voir le message ci-dessus)." @(
        "Le plus souvent : pas d'accès à internet, ou l'API publique de Kraken injoignable",
        "(pare-feu, maintenance : https://status.kraken.com). Il faut joindre api.kraken.com.",
        "Corrigez, puis relancez ce script. Rien n'a été programmé."
    )
}

Write-Etape 5 "Passage toutes les 15 minutes (Planificateur de tâches)"
if ($SansTache) {
    Write-Host "    Rien de programmé (-SansTache)."
} else {
    $reponse = "o"
    if (-not $Oui) { $reponse = Read-Host "Programmer un passage toutes les 15 minutes ? [o/N]" }
    if ("$reponse".Trim() -match '^(o|oui|y|yes)$') {
        $options = @{}
        if ($Portefeuille) { $options["Portefeuille"] = $true }
        try {
            & $Tache @options
        } catch {
            Stop-Installation "création de la tâche planifiée impossible : $($_.Exception.Message)"
        }
        Write-Host "    La tâche tourne tant que votre session Windows est ouverte (écran verrouillé compris)."
        Write-Host "    Une fenêtre noire peut s'ouvrir un instant à chaque passage : c'est normal."
    } else {
        Write-Host "    Rien de programmé. Pour le faire plus tard : powershell -ExecutionPolicy Bypass -File deploy\installer.ps1$OptionRelance"
    }
}

Write-Host ""
Write-Host "C'est prêt, en mode papier. Pour suivre le bot, depuis $Projet :"
Write-Host "  État :            $VenvAffiche -m tradebot $Statut"
Write-Host "  Journal du bot :  $Journal"
Write-Host "  Ordres simulés :  $Ordres"
Write-Host "Le bot agit une fois par jour, à la clôture de la bougie (minuit UTC). Guide : DEMARRAGE.md"
exit 0
