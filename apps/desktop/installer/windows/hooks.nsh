; What Home Node adds to the installer that Tauri makes: the node beside the app (ADR-0054). install.ps1 does the work.
; Tauri's installer closes the app first and asks for no administrator.
!define MUI_WELCOMEPAGE_TEXT "This is an unsigned test build of Home Node. Install it only if you know where it comes from.$\r$\n$\r$\nIt installs the app and hostd for your user. hostd starts now and at each logon.$\r$\n$\r$\nClick Next to continue."
!define NODE_ROOT "$LOCALAPPDATA\Programs\Home Node"

Var NodeFind
Var NodeName
Var NodeOrder
Var NodeShell
Var NodeResult

; Runs install.ps1 of this folder, without a window. The result is the exit code, or "error".
!macro RunNodeScript SCRIPT ARGUMENTS
  ; A 32-bit program sees the 64-bit PowerShell under this name only.
  StrCpy $NodeShell "$WINDIR\sysnative\WindowsPowerShell\v1.0\powershell.exe"
  ${IfNot} ${FileExists} "$NodeShell"
    StrCpy $NodeShell "$SYSDIR\WindowsPowerShell\v1.0\powershell.exe"
  ${EndIf}
  nsExec::ExecToLog '"$NodeShell" -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "${SCRIPT}" ${ARGUMENTS}'
  Pop $NodeResult
!macroend

; An older version could not open the database of a newer one. So nothing changes when a newer one is there.
!macro NSIS_HOOK_PREINSTALL
  FindFirst $NodeFind $NodeName "${NODE_ROOT}\versions\*.*"
  ${DoWhile} $NodeName != ""
    StrCpy $NodeOrder $NodeName "" -4
    ${If} $NodeName != "."
    ${AndIf} $NodeName != ".."
    ${AndIf} $NodeOrder != ".tmp"
      nsis_tauri_utils::SemverCompare "${VERSION}" "$NodeName"
      Pop $NodeOrder
      ${If} $NodeOrder = -1
        FindClose $NodeFind
        DetailPrint "Home Node $NodeName is installed, which is newer than ${VERSION}."
        MessageBox MB_ICONSTOP "Home Node $NodeName is installed, which is newer than ${VERSION}. Remove it first to go back. Your data stays." /SD IDOK
        SetErrorLevel 2
        Abort
      ${EndIf}
    ${EndIf}
    FindNext $NodeFind $NodeName
  ${Loop}
  FindClose $NodeFind
!macroend

!macro NSIS_HOOK_POSTINSTALL
  DetailPrint "Installing the node ..."
  !insertmacro RunNodeScript "$INSTDIR\node\install.ps1" '"$INSTDIR\node\${VERSION}" -Programs "$INSTDIR\node" -Move -Start'
  ${If} $NodeResult != 0
    MessageBox MB_ICONSTOP "The app is installed, but the node is not. The details are in the list of the installer." /SD IDOK
    SetErrorLevel 3
    Abort
  ${EndIf}
!macroend

; Tauri's installer offers to remove the old app before an update, and then runs this in place. The node must stay then:
; it holds the version to go back to.
!macro NSIS_HOOK_PREUNINSTALL
  ${If} $UpdateMode <> 1
  ${AndIf} $EXEDIR != $INSTDIR
    DetailPrint "Stopping and removing the node ..."
    !insertmacro RunNodeScript "$INSTDIR\node\install.ps1" "-Remove"
    ${If} $NodeResult != 0
      MessageBox MB_ICONSTOP "The node could not be removed, so nothing is removed. Stop it with hn stop and try again." /SD IDOK
      SetErrorLevel 3
      Abort
    ${EndIf}
  ${EndIf}
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  ${If} $UpdateMode <> 1
  ${AndIf} $EXEDIR != $INSTDIR
    ReadEnvStr $NodeName HN_DATA_DIR
    ${If} $NodeName == ""
      StrCpy $NodeName "$PROFILE\.homenode"
    ${EndIf}
    DetailPrint "Your data stays in $NodeName"
    ${If} $PassiveMode <> 1
      MessageBox MB_ICONINFORMATION "Home Node is removed. Your data stays in $NodeName" /SD IDOK
    ${EndIf}
  ${EndIf}
!macroend
