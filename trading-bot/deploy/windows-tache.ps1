# Bot de trading sous Windows : un passage toutes les 15 minutes
# (Planificateur de tâches).
#
# Utilisation, dans PowerShell, depuis le dossier du projet :
#   powershell -ExecutionPolicy Bypass -File deploy\windows-tache.ps1
# Retirer la tâche : Unregister-ScheduledTask -TaskName "Bot de trading"
#
# Mode réel : définissez d'abord la variable TRADEBOT_CONFIRM_LIVE=oui pour
# votre compte Windows (Paramètres > Système > Variables d'environnement).
# Portefeuille : remplacez $Arguments par
#   "-m tradebot portfolio run --config portefeuille.yaml --once"

$Projet = (Resolve-Path "$PSScriptRoot\..").Path
$Python = Join-Path $Projet ".venv\Scripts\python.exe"
$Arguments = "-m tradebot run --config config.yaml --once"

$Action = New-ScheduledTaskAction -Execute $Python -Argument $Arguments -WorkingDirectory $Projet
# Répétition toutes les 15 minutes, sans fin.
$Declencheur = New-ScheduledTaskTrigger -Once -At (Get-Date) -RepetitionInterval (New-TimeSpan -Minutes 15)
# Rattraper un passage manqué (veille), tourner aussi sur batterie, jamais deux à la fois.
$Reglages = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 15)

Register-ScheduledTask -TaskName "Bot de trading" -Action $Action -Trigger $Declencheur `
    -Settings $Reglages -Description "Un passage du bot toutes les 15 minutes" -Force
Write-Host "Tâche « Bot de trading » créée : un passage toutes les 15 minutes depuis $Projet"
