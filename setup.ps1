# Shift bot installer for the home Windows laptop.
# Paste into PowerShell (normal, not admin):
#   irm https://raw.githubusercontent.com/cruttam7/shift-bot/main/setup.ps1 | iex
$ErrorActionPreference = 'Stop'
$dir = Join-Path $env:USERPROFILE 'shift-bot'
$raw = 'https://raw.githubusercontent.com/cruttam7/shift-bot/main'
New-Item -ItemType Directory -Force $dir | Out-Null
Set-Location $dir

Write-Host "`n[1/5] Downloading bot files..." -ForegroundColor Cyan
foreach ($f in 'bot.js', 'package.json', 'run.ps1') {
  Invoke-WebRequest "$raw/$f" -OutFile $f -UseBasicParsing
}

Write-Host "[2/5] Checking Node.js..." -ForegroundColor Cyan
function Refresh-Path { $env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User') }
Refresh-Path
for ($i = 1; $i -le 10 -and -not (Get-Command node -ErrorAction SilentlyContinue); $i++) {
  winget install -e --id OpenJS.NodeJS.LTS --accept-package-agreements --accept-source-agreements
  Refresh-Path
  if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    Write-Host "Another install is busy (often Windows Update). Waiting 60s, try $i of 10..." -ForegroundColor Yellow
    Start-Sleep 60
  }
}
if (-not (Get-Command node -ErrorAction SilentlyContinue)) { throw 'Node.js did not install. Restart the PC and paste the command again.' }
node --version

Write-Host "[3/5] Installing browser engine (a few minutes)..." -ForegroundColor Cyan
npm.cmd install --no-audit --no-fund
npx.cmd playwright install chromium

Write-Host "[4/5] Humanforce login (saved encrypted, only on this PC)" -ForegroundColor Cyan
if (-not (Test-Path secret.xml)) {
  Get-Credential -Message 'Humanforce (Southern Cross Care) username and password' | Export-Clixml secret.xml
}
if (-not (Test-Path topic.txt)) {
  $chars = 'abcdefghijkmnpqrstuvwxyz23456789'
  $rand = -join (1..10 | ForEach-Object { $chars[(Get-Random -Maximum $chars.Length)] })
  "uttam-shifts-$rand" | Set-Content topic.txt
}
Write-Host "ntfy topic: $((Get-Content topic.txt -Raw).Trim())" -ForegroundColor Yellow

Write-Host "[5/5] Test login + scouting run..." -ForegroundColor Cyan
powershell -NoProfile -ExecutionPolicy Bypass -File "$dir\run.ps1" scout
Get-Content bot.log -Tail 5

# Every 5 minutes: run.ps1 starts the bot if it is inside the check window
# and not already running. Outside the window it exits straight away.
$action = New-ScheduledTaskAction -Execute 'powershell.exe' `
  -Argument "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$dir\run.ps1`" watch" `
  -WorkingDirectory $dir
$trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 5)
$settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -StartWhenAvailable `
  -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Hours 11)
Register-ScheduledTask -TaskName 'ShiftBot' -Action $action -Trigger $trigger -Settings $settings -Force | Out-Null

Write-Host "`nDONE. Tell Claude: setup finished." -ForegroundColor Green
