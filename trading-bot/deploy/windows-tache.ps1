# Bot de trading sous Windows : un passage toutes les 15 minutes
# (Planificateur de tâches).
#
# Le plus simple : deploy\installer.ps1 installe tout, puis lance ce script.
# Utilisation directe, dans PowerShell, depuis le dossier du projet :
#   powershell -ExecutionPolicy Bypass -File deploy\windows-tache.ps1
#   powershell -ExecutionPolicy Bypass -File deploy\windows-tache.ps1 -Portefeuille
#   powershell -ExecutionPolicy Bypass -File deploy\windows-tache.ps1 -Retirer
# -Portefeuille : portefeuille de bots (portefeuille.yaml) au lieu d'un seul
# bot (config.yaml) ; la tâche est la même, elle est remplacée.
# -Retirer : supprimer la tâche.
#
# Mode réel : définissez d'abord la variable TRADEBOT_CONFIRM_LIVE=oui pour
# votre compte Windows (Paramètres > Système > Variables d'environnement).
#
# Enregistré en UTF-8 avec BOM : sans lui, Windows PowerShell 5.1 lit mal les
# accents.

param(
    [switch]$Portefeuille,
    [switch]$Retirer
)

$ErrorActionPreference = "Stop"
$Nom = "Bot de trading"

if ($Retirer) {
    if (Get-ScheduledTask -TaskName $Nom -ErrorAction SilentlyContinue) {
        Unregister-ScheduledTask -TaskName $Nom -Confirm:$false
        Write-Host "Tâche « $Nom » retirée."
    } else {
        Write-Host "Aucune tâche « $Nom » : rien à retirer."
    }
    exit 0
}

$Projet = (Resolve-Path "$PSScriptRoot\..").Path
$Python = Join-Path $Projet ".venv\Scripts\python.exe"
if ($Portefeuille) {
    $Arguments = "-m tradebot portfolio run --config portefeuille.yaml --once"
} else {
    $Arguments = "-m tradebot run --config config.yaml --once"
}

$Action = New-ScheduledTaskAction -Execute $Python -Argument $Arguments -WorkingDirectory $Projet
# Répétition toutes les 15 minutes, sans fin.
$Declencheur = New-ScheduledTaskTrigger -Once -At (Get-Date) -RepetitionInterval (New-TimeSpan -Minutes 15)
# Rattraper un passage manqué (veille), tourner aussi sur batterie, jamais deux à la fois.
$Reglages = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 15)

Register-ScheduledTask -TaskName $Nom -Action $Action -Trigger $Declencheur `
    -Settings $Reglages -Description "Un passage du bot toutes les 15 minutes" -Force | Out-Null
Write-Host "Tâche « $Nom » créée : un passage toutes les 15 minutes depuis $Projet ($Arguments)"
exit 0
