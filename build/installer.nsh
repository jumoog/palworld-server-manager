; build/installer.nsh
; ---------------------------------------------------------------------------
; NSIS hooks for the Windows service.
;
; The service holds "Palworld Server Manager.exe" and resources\service\* open
; while it runs, so an update that replaced them underneath it would either fail
; with "file in use" or leave a half-updated install. Stop it first.
;
; Best-effort by design: with perMachine=false the installer is not elevated, so
; `sc stop` fails with access-denied for a non-admin. The README therefore tells
; service users to stop the service before updating. When the app is installed
; for all users -- which the service requires anyway, since a SYSTEM service must
; not run from a user-writable directory -- the installer IS elevated and this
; works unattended.
;
; Note we deliberately never touch C:\ProgramData\palworld-server-manager: it
; holds the world registry, saves and backups, and must outlive an uninstall.
; ---------------------------------------------------------------------------

; Every nsExec call pushes a return value that MUST be popped before the macro
; returns — electron-builder runs these macros inside its own functions, which go
; on to Pop values they pushed themselves, so anything left behind is read as the
; wrong value later. Use nsExec::Exec (one push: the exit code) rather than
; ExecToStack (two pushes: exit code AND captured output), since only the exit
; code is wanted here.

!macro customInit
  nsExec::Exec 'sc.exe query PalworldServerManager'
  Pop $0
  ${If} $0 == 0
    DetailPrint "Stopping the Palworld Server Manager service..."
    nsExec::Exec 'sc.exe stop PalworldServerManager'
    Pop $0
    ${If} $0 == 0
      ; Give WinSW its stop window: the worlds are being shut down cleanly.
      Sleep 15000
    ${Else}
      MessageBox MB_OK|MB_ICONEXCLAMATION "The Palworld Server Manager service is running and could not be stopped automatically.$\r$\n$\r$\nOpen an administrator terminal, run:$\r$\n    sc stop PalworldServerManager$\r$\nand then run this installer again."
    ${EndIf}
  ${EndIf}
!macroend

!macro customUnInstall
  nsExec::Exec 'sc.exe query PalworldServerManager'
  Pop $0
  ${If} $0 == 0
    DetailPrint "Removing the Palworld Server Manager service..."
    nsExec::Exec 'sc.exe stop PalworldServerManager'
    Pop $0
    Sleep 15000
    nsExec::Exec '"$INSTDIR\resources\service\psm-service.exe" uninstall'
    Pop $0
  ${EndIf}
!macroend
