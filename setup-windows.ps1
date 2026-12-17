# Sets the shift bot to start by itself whenever you sign in to Windows.
# Run once from the shift-bot folder:  powershell -ExecutionPolicy Bypass -File setup-windows.ps1
$dir  = Split-Path -Parent $MyInvocation.MyCommand.Path
$node = (Get-Command node -ErrorAction Stop).Source
New-Item -ItemType Directory -Force -Path "$dir\logs" | Out-Null

$action   = New-ScheduledTaskAction -Execute "cmd.exe" -Argument "/c `"`"$node`" bot.js run >> logs\bot.log 2>&1`"" -WorkingDirectory $dir
$trigger  = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
            -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) `
            -MultipleInstances IgnoreNew -StartWhenAvailable
Register-ScheduledTask -TaskName "Shift bot" -Action $action -Trigger $trigger -Settings $settings -Force | Out-Null
Start-ScheduledTask -TaskName "Shift bot"
Write-Host "Shift bot is set up and running. Its log is in $dir\logs\bot.log"
