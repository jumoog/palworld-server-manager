#Requires -RunAsAdministrator
<#
.SYNOPSIS
    Installs Palworld Server Manager as a Windows service.

.DESCRIPTION
    Registers the manager with the Service Control Manager so your worlds start at
    boot and keep running with nobody logged in. Also:

      * creates and locks down C:\ProgramData\palworld-server-manager
      * migrates data from your existing %APPDATA% install (copy, never move)
      * opens the firewall for each world's game and query ports
      * raises WaitToKillServiceTimeout so worlds can save during OS shutdown

    The service binds 127.0.0.1 only. The app has no login screen, so the UI must
    never be exposed to a network -- reach it over RDP on this machine, or tunnel:
        ssh -L 4317:127.0.0.1:4317 user@this-host

.PARAMETER SourceDataDir
    Where to migrate existing data from. install-service.cmd passes the invoking
    user's %APPDATA%\palworld-server-manager. Under elevation $env:APPDATA points
    at the *elevating* account, which is often not the account that has been using
    the app -- which is exactly why this is a parameter and not a lookup.

.PARAMETER NoMigrate
    Skip the data migration entirely and start with an empty registry.

.PARAMETER Force
    Migrate even when the target already contains a registry.sqlite (it will be
    left alone; only missing items are copied).

.PARAMETER NoFirewallRules
    Don't create inbound firewall rules for the worlds' game/query ports. Only use
    this if you manage firewall rules yourself -- see the note in the output.

.PARAMETER SkipShutdownTimeout
    Leave WaitToKillServiceTimeout alone. Worlds may be killed without saving when
    Windows shuts down.

.EXAMPLE
    .\Install-Service.ps1
.EXAMPLE
    .\Install-Service.ps1 -SourceDataDir "C:\Users\alice\AppData\Roaming\palworld-server-manager"
#>
[CmdletBinding()]
param(
    [string] $SourceDataDir,
    [switch] $NoMigrate,
    [switch] $Force,
    [switch] $NoFirewallRules,
    [switch] $SkipShutdownTimeout
)

$ErrorActionPreference = 'Stop'

$ServiceId   = 'PalworldServerManager'
$DataDir     = Join-Path $env:ProgramData 'palworld-server-manager'
$Port        = 4317
$WinSw       = Join-Path $PSScriptRoot 'psm-service.exe'
$InstallDir  = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$AppExe      = Join-Path $InstallDir 'Palworld Server Manager.exe'
$MarkerFile  = Join-Path $DataDir 'service.json'

function Write-Step ($m) { Write-Host "`n==> $m" -ForegroundColor Cyan }
function Write-Ok   ($m) { Write-Host "    $m" -ForegroundColor Green }
function Write-Warn ($m) { Write-Host "    $m" -ForegroundColor Yellow }
function Fail       ($m) { Write-Host "`nERROR: $m`n" -ForegroundColor Red; exit 1 }

Write-Host "Palworld Server Manager - service installer" -ForegroundColor White
Write-Host "Install dir: $InstallDir"
Write-Host "Data dir:    $DataDir"

# ---------------------------------------------------------------------------
# 1. Preflight
# ---------------------------------------------------------------------------
Write-Step 'Checking prerequisites'

if (-not (Test-Path $WinSw)) { Fail "psm-service.exe is missing from $PSScriptRoot. This build was packaged without the service files." }
if (-not (Test-Path $AppExe)) { Fail "Could not find 'Palworld Server Manager.exe' at $InstallDir." }

# A LocalSystem service whose executable sits in a user-writable directory lets
# that user replace the binary and run code as SYSTEM. The default per-user
# install lands in %LOCALAPPDATA%\Programs, so this is the common case, not an
# edge case.
#
# Test the property that actually matters -- whether a non-admin can write here --
# rather than pattern-matching the path. Profiles are not always on the system
# drive (ProfilesDirectory can point at D:\Users), so a path test on
# "$env:SystemDrive\Users\*" would wave those installs straight through.
$writableBy = @()
try {
    $acl = Get-Acl -Path $InstallDir
    # Well-known groups that any interactive user belongs to. SIDs, not names, so
    # this works on non-English Windows.
    #   S-1-5-32-545 Users            S-1-5-11 Authenticated Users
    #   S-1-1-0      Everyone         S-1-5-32-546 Guests
    $unprivileged = @('S-1-5-32-545', 'S-1-5-11', 'S-1-1-0', 'S-1-5-32-546')

    # ONLY bits that actually let someone replace the executable. Deliberately not
    # built from the composite FileSystemRights values (Write, Modify, FullControl):
    # those carry SYNCHRONIZE and READ_CONTROL, which an ordinary read-and-execute
    # ACE also has -- so a mask built from them matches C:\Program Files and would
    # refuse every correct install.
    $writeMask =
        [int][System.Security.AccessControl.FileSystemRights]::WriteData `
        -bor [int][System.Security.AccessControl.FileSystemRights]::AppendData `
        -bor [int][System.Security.AccessControl.FileSystemRights]::DeleteSubdirectoriesAndFiles `
        -bor [int][System.Security.AccessControl.FileSystemRights]::Delete `
        -bor [int][System.Security.AccessControl.FileSystemRights]::ChangePermissions `
        -bor [int][System.Security.AccessControl.FileSystemRights]::TakeOwnership `
        -bor 0x40000000 `
        -bor 0x10000000   # GENERIC_WRITE / GENERIC_ALL (no enum members exist)

    foreach ($ace in $acl.Access) {
        if ($ace.AccessControlType -ne 'Allow') { continue }
        $sid = try { $ace.IdentityReference.Translate([System.Security.Principal.SecurityIdentifier]).Value } catch { $null }
        if (-not $sid) { continue }
        # Also catch per-user and per-group ACEs (S-1-5-21-...-<rid>), which is what
        # a per-user install grants -- but not the admin RIDs, since administrators
        # having write access is expected and is not the risk being tested for.
        $isAdminRid = $sid -match '^S-1-5-21-.*-(500|512|518|519)$'
        $isUnprivileged = ($unprivileged -contains $sid) -or (($sid -like 'S-1-5-21-*') -and -not $isAdminRid)
        if ($isUnprivileged -and ((([int]$ace.FileSystemRights) -band $writeMask) -ne 0)) {
            $writableBy += $ace.IdentityReference.Value
        }
    }
} catch {
    Fail "Could not read the permissions on $InstallDir : $($_.Exception.Message)"
}

if ($writableBy) {
    Fail @"
This copy is installed somewhere non-administrators can write to:
  $InstallDir

Write access is granted to: $(($writableBy | Select-Object -Unique) -join ', ')

Registering a SYSTEM service from there would let anyone who can write to that
folder replace the executable and run code as SYSTEM. Reinstall the app for all
users (or into C:\Program Files\Palworld Server Manager) and run this script
again.
"@
}
Write-Ok 'Install directory is not writable by non-administrators'

# .NET Framework 4.6.1+ (release 394254) is what WinSW 2.x needs. In-box on
# Windows 10 1607+ and Server 2016+; checking gives a clear message instead of a
# service that fails to start with an opaque SCM error.
$ndp = Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\NET Framework Setup\NDP\v4\Full' -ErrorAction SilentlyContinue
if (-not $ndp -or $ndp.Release -lt 394254) {
    Fail ".NET Framework 4.6.1 or newer is required (found release '$($ndp.Release)'). Install it from https://dotnet.microsoft.com/download/dotnet-framework and try again."
}
Write-Ok ".NET Framework release $($ndp.Release)"

# The desktop app and the service must never hold the SQLite registry at the same
# time: the WASM backend's lock is a directory that each opener clears on start
# (lib/sqlite.js clearStaleLock), so two openers corrupt the lock protocol.
$appRunning = Get-Process -Name 'Palworld Server Manager' -ErrorAction SilentlyContinue
$portBusy = $null -ne (Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue)
if ($appRunning -or $portBusy) {
    Fail "The Palworld Server Manager desktop app appears to be running (or port $Port is in use). Quit it from the system tray, then run this script again."
}
Write-Ok 'Desktop app is not running'

if (Get-Service -Name $ServiceId -ErrorAction SilentlyContinue) {
    Fail "The service '$ServiceId' is already installed. Run Uninstall-Service.ps1 first if you want to reinstall it."
}

# ---------------------------------------------------------------------------
# 2. Data directory + ACL
# ---------------------------------------------------------------------------
Write-Step 'Preparing the data directory'
New-Item -ItemType Directory -Path $DataDir -Force | Out-Null

# SIDs, not names, so this works on non-English Windows.
#   S-1-5-18     LocalSystem    (the service account)      full
#   S-1-5-32-544 Administrators (admin tooling, backups)   full
#   S-1-5-32-545 Users          (reading logs)             read
# /inheritance:r matters: ProgramData's default ACE grants CREATOR OWNER full
# control over new subfolders, which would let any local user drop files here.
$icaclsOut = & icacls.exe $DataDir /inheritance:r `
    /grant '*S-1-5-18:(OI)(CI)F' `
    /grant '*S-1-5-32-544:(OI)(CI)F' `
    /grant '*S-1-5-32-545:(OI)(CI)RX' 2>&1
if ($LASTEXITCODE -ne 0) { Fail "Could not set permissions on ${DataDir}: $icaclsOut" }
Write-Ok 'Permissions set (SYSTEM + Administrators: full, Users: read)'

# ---------------------------------------------------------------------------
# 3. Migration
# ---------------------------------------------------------------------------
if (-not $NoMigrate) {
    if (-not $SourceDataDir) { $SourceDataDir = Join-Path $env:APPDATA 'palworld-server-manager' }

    if (-not (Test-Path $SourceDataDir)) {
        Write-Step 'Migrating existing data'
        Write-Warn "Nothing to migrate - no data found at $SourceDataDir"
    }
    elseif ((Test-Path (Join-Path $DataDir 'registry.sqlite')) -and -not $Force) {
        Write-Step 'Migrating existing data'
        Write-Warn "Skipped - $DataDir already has a registry.sqlite. Use -Force to copy anything still missing."
    }
    else {
        Write-Step "Migrating existing data from $SourceDataDir"

        # A whitelist, not a mirror. The source is Electron's userData, i.e. a full
        # Chromium profile -- Cache, Code Cache, GPUCache, Network, Local Storage,
        # Cookies and friends have no business in ProgramData.
        #
        # registry.sqlite.lock is deliberately absent: it is the WASM lock
        # directory, and copying a stale one just makes the first open clear it.
        $items = @(
            'registry.sqlite', 'registry.sqlite-wal', 'registry.sqlite-shm',
            'backups', 'steamcmd', 'logs', 'staging', 'languagepacks', 'wine-prefixes',
            'autostart.json', 'closetotray.json'
        )

        $present = $items | Where-Object { Test-Path (Join-Path $SourceDataDir $_) }
        if (-not $present) {
            Write-Warn 'Nothing to migrate - none of the expected files were found.'
        }
        else {
            $bytes = 0
            foreach ($i in $present) {
                $p = Join-Path $SourceDataDir $i
                $bytes += (Get-ChildItem $p -Recurse -Force -File -ErrorAction SilentlyContinue |
                           Measure-Object -Property Length -Sum).Sum
            }
            $mb = [math]::Round($bytes / 1MB, 1)
            Write-Host "    Copying: $($present -join ', ')"
            Write-Host "    Size:    $mb MB (SteamCMD and backups can be large; this may take a while)"

            foreach ($i in $present) {
                Copy-Item -Path (Join-Path $SourceDataDir $i) -Destination $DataDir -Recurse -Force
            }
            # No ACL fixup needed: Copy-Item does not carry the source DACL over, so
            # the copies inherit the (OI)(CI) entries set above. Do NOT run
            # `icacls $DataDir /reset /T` here -- it would reset the root back to
            # inheriting from ProgramData and undo the /inheritance:r lockdown.
            Write-Ok "Migrated $mb MB (the originals were left untouched at $SourceDataDir)"
        }
    }
}

# ---------------------------------------------------------------------------
# 4. OS shutdown budget
# ---------------------------------------------------------------------------
# WinSW 2.12.0 has no <preshutdown> option, so at OS shutdown this service gets
# the machine-wide WaitToKillServiceTimeout, which defaults to 5000 ms -- not
# enough for a Palworld server to save. This is a machine-wide setting affecting
# every service, which is why it is announced rather than changed quietly.
if (-not $SkipShutdownTimeout) {
    Write-Step 'Checking the shutdown timeout'
    $ctl = 'HKLM:\SYSTEM\CurrentControlSet\Control'
    $cur = [int]((Get-ItemProperty $ctl -Name 'WaitToKillServiceTimeout' -ErrorAction SilentlyContinue).WaitToKillServiceTimeout)
    if ($cur -ge 60000) {
        Write-Ok "Already $cur ms - leaving it alone"
    } else {
        Set-ItemProperty $ctl -Name 'WaitToKillServiceTimeout' -Value '60000' -Type String
        Write-Ok "Raised WaitToKillServiceTimeout from $cur ms to 60000 ms (machine-wide; takes effect after a reboot)"
        Write-Warn 'This gives every service on this machine longer to stop during shutdown.'
    }
}

# ---------------------------------------------------------------------------
# 5. Register and start
# ---------------------------------------------------------------------------
Write-Step 'Registering the service'
& $WinSw install
if ($LASTEXITCODE -ne 0) { Fail "WinSW failed to install the service (exit $LASTEXITCODE)." }
Write-Ok "Registered as '$ServiceId'"

$version = '0.0.0'
try { $version = (Get-Content (Join-Path $InstallDir 'resources\app\app-version.json') -Raw | ConvertFrom-Json).version } catch {}

# The desktop app reads this to know it should attach to the service instead of
# spawning its own server. World-readable on purpose -- see electron/main.js.
@{ installed = $true; installDir = $InstallDir; port = $Port; version = $version } |
    ConvertTo-Json | Set-Content -Path $MarkerFile -Encoding utf8

Write-Step 'Starting the service'
& $WinSw start
if ($LASTEXITCODE -ne 0) { Fail "WinSW failed to start the service (exit $LASTEXITCODE). Check $DataDir\logs\service\." }

$deadline = (Get-Date).AddSeconds(120)
$up = $false
while ((Get-Date) -lt $deadline) {
    try {
        if ((Invoke-WebRequest "http://127.0.0.1:$Port/api/tray" -UseBasicParsing -TimeoutSec 3).StatusCode -eq 200) { $up = $true; break }
    } catch { }
    Start-Sleep -Milliseconds 700
}
if (-not $up) {
    Write-Warn "The service started but the web UI did not answer within 120s."
    Write-Warn "Check $DataDir\logs\service\psm-service.out.log"
} else {
    Write-Ok "Web UI is answering on http://127.0.0.1:$Port"
}

# ---------------------------------------------------------------------------
# 6. Firewall
# ---------------------------------------------------------------------------
# Not optional in practice: the first launch of PalServer.exe as SYSTEM happens in
# session 0, where Windows' "allow this app through the firewall?" prompt cannot be
# shown. The implicit block stands and inbound game traffic silently fails -- the
# server runs fine and nobody can join.
if (-not $NoFirewallRules) {
    Write-Step 'Adding firewall rules for the worlds'
    if (-not $up) {
        Write-Warn 'Skipped - could not reach the API to read the world list. Re-run this script after fixing the service, or add rules by hand.'
    } else {
        try {
            $worlds = (Invoke-RestMethod "http://127.0.0.1:$Port/api/worlds" -TimeoutSec 30).worlds
            if (-not $worlds) {
                Write-Warn 'No worlds yet - rules will be needed once you create one (re-run this script, or allow the prompt on a desktop launch).'
            }
            foreach ($w in $worlds) {
                # Game and query ports only. RCON and the REST API are admin
                # interfaces and stay closed to the network deliberately.
                foreach ($p in @($w.game_port, $w.query_port) | Where-Object { $_ } | Select-Object -Unique) {
                    $name = "Palworld Server Manager - $($w.display_name) UDP $p"
                    if (Get-NetFirewallRule -DisplayName $name -ErrorAction SilentlyContinue) { continue }
                    New-NetFirewallRule -DisplayName $name -Group 'Palworld Server Manager' `
                        -Direction Inbound -Action Allow -Protocol UDP -LocalPort $p -Profile Any | Out-Null
                    Write-Ok "Allowed UDP $p for '$($w.display_name)'"
                }
            }
        } catch {
            Write-Warn "Could not add firewall rules: $($_.Exception.Message)"
        }
    }
} else {
    Write-Warn 'Firewall rules skipped (-NoFirewallRules). Remember that session 0 never shows the "allow this app" prompt, so inbound game traffic stays blocked until you add rules yourself.'
}

# ---------------------------------------------------------------------------
Write-Host ""
Write-Host "Done." -ForegroundColor Green
Get-Service -Name $ServiceId | Format-Table -AutoSize Status, Name, DisplayName
Write-Host @"
  UI:          http://127.0.0.1:$Port   (loopback only - no login screen, never expose it)
  Remote:      RDP to this machine, or  ssh -L ${Port}:127.0.0.1:$Port user@this-host
  Data:        $DataDir
  Service log: $DataDir\logs\service\
  Uninstall:   $PSScriptRoot\Uninstall-Service.ps1

  Put world installs on a local path (e.g. C:\PalworldServers). Mapped network
  drives and OneDrive folders are not reachable by a SYSTEM service.

  Stop the service before installing an app update, so the installer can replace
  files the service is holding open.
"@
