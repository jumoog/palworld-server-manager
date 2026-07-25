#Requires -RunAsAdministrator
<#
.SYNOPSIS
    Removes the Palworld Server Manager Windows service.

.DESCRIPTION
    Stops the service (which shuts the running worlds down cleanly first),
    unregisters it, and removes the firewall rules it added.

    Your data is NOT deleted. Worlds, backups and the registry stay in
    C:\ProgramData\palworld-server-manager so you can reinstall the service or go
    back to running the desktop app.

.PARAMETER KeepFirewallRules
    Leave the inbound rules in place (useful if you're reinstalling shortly).
#>
[CmdletBinding()]
param(
    [switch] $KeepFirewallRules
)

$ErrorActionPreference = 'Stop'

$ServiceId  = 'PalworldServerManager'
$DataDir    = Join-Path $env:ProgramData 'palworld-server-manager'
$WinSw      = Join-Path $PSScriptRoot 'psm-service.exe'
$MarkerFile = Join-Path $DataDir 'service.json'

function Write-Step ($m) { Write-Host "`n==> $m" -ForegroundColor Cyan }
function Write-Ok   ($m) { Write-Host "    $m" -ForegroundColor Green }
function Write-Warn ($m) { Write-Host "    $m" -ForegroundColor Yellow }

Write-Host 'Palworld Server Manager - service uninstaller' -ForegroundColor White

if (-not (Get-Service -Name $ServiceId -ErrorAction SilentlyContinue)) {
    Write-Warn "The service '$ServiceId' is not installed. Cleaning up anything left behind."
} else {
    Write-Step 'Stopping the service'
    Write-Host '    Running worlds are being shut down cleanly - this can take up to 90 seconds.'
    & $WinSw stop
    if ($LASTEXITCODE -ne 0) { Write-Warn "WinSW reported exit $LASTEXITCODE while stopping; continuing." }

    # WinSW returns once the SCM reports stopped, but give any detached game
    # server a moment to finish writing its save before we tear anything else down.
    Start-Sleep -Seconds 2
    Write-Ok 'Stopped'

    Write-Step 'Unregistering the service'
    & $WinSw uninstall
    if ($LASTEXITCODE -ne 0) { Write-Warn "WinSW reported exit $LASTEXITCODE while uninstalling." }
    else { Write-Ok "Removed '$ServiceId'" }
}

if (-not $KeepFirewallRules) {
    Write-Step 'Removing firewall rules'
    $rules = Get-NetFirewallRule -Group 'Palworld Server Manager' -ErrorAction SilentlyContinue
    if ($rules) {
        $rules | Remove-NetFirewallRule
        Write-Ok "Removed $($rules.Count) rule(s)"
    } else {
        Write-Ok 'None to remove'
    }
}

Write-Step 'Removing the service marker'
if (Test-Path $MarkerFile) {
    Remove-Item $MarkerFile -Force
    Write-Ok 'Removed - the desktop app will run its own server again on next launch'
} else {
    Write-Ok 'Already gone'
}

Write-Host ""
Write-Host 'Done.' -ForegroundColor Green
Write-Host @"
  Your data was NOT deleted. It is still at:
      $DataDir

  The desktop app stores its data in %APPDATA%\palworld-server-manager instead,
  so worlds you created while the service was running will not appear there. To
  keep using them, either reinstall the service, or copy registry.sqlite (plus
  backups\, steamcmd\ and logs\) from the folder above into %APPDATA%.

  Note: WaitToKillServiceTimeout was not reverted. It is a machine-wide setting
  and other software may rely on the current value.
"@
