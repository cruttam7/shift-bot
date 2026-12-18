# Runs the bot with the login saved by setup.ps1. Called by the ShiftBot scheduled task.
param([string]$mode = 'watch')
Set-Location $PSScriptRoot
$raw = 'https://raw.githubusercontent.com/cruttam7/shift-bot/main'

# Pick up the latest bot.js (Claude fixes go out through GitHub).
try {
  Invoke-WebRequest "$raw/bot.js" -OutFile bot.new -UseBasicParsing
  Move-Item bot.new bot.js -Force
} catch {}

$cred = Import-Clixml secret.xml
$env:HF_USERNAME = $cred.UserName
$env:HF_PASSWORD = $cred.GetNetworkCredential().Password
$env:NTFY_TOPIC = (Get-Content topic.txt -Raw).Trim()
$env:CHECK_SECONDS = '60'

# Keep the log small.
if ((Test-Path bot.log) -and (Get-Item bot.log).Length -gt 1MB) {
  Get-Content bot.log -Tail 2000 | Set-Content bot.log
}
node bot.js $mode *>> bot.log
