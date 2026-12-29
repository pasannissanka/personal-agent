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

; An older version could not open the database of a newer one, so the installer ends before it changes anything.
!macro RefuseOlderVersion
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
        MessageBox MB_ICONSTOP "Home Node $NodeName is installed, which is newer than ${VERSION}. To go back, remove it first. Your data stays." /SD IDOK
        SetErrorLevel 2
        Quit
      ${EndIf}
    ${EndIf}
    FindNext $NodeFind $NodeName
  ${Loop}
  FindClose $NodeFind
!macroend

; Before the first page, because Tauri's page for an app that is there already offers to remove it. For an update that is
; not needed and would take the older version away, so the page starts with the other choice.
!define MUI_CUSTOMFUNCTION_GUIINIT NodeGuiInit
!macro NSIS_HOOK_PREFINISHPAGE
  Function NodeGuiInit
    !insertmacro RefuseOlderVersion
    ReadRegStr $NodeName SHCTX "${UNINSTKEY}" "DisplayVersion"
    ${If} $NodeName != ""
      nsis_tauri_utils::SemverCompare "${VERSION}" "$NodeName"
      Pop $NodeOrder
      ${If} $NodeOrder = 1
        StrCpy $ReinstallPageCheck 2
      ${EndIf}
    ${EndIf}
  FunctionEnd
!macroend

; A silent installation has no window.
!macro NSIS_HOOK_PREINSTALL
  !insertmacro RefuseOlderVersion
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

; Whoever removes the app removes the node too. Else hostd would go on, with nothing left to remove it.
!macro NSIS_HOOK_PREUNINSTALL
  ${If} $UpdateMode <> 1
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
  ; WebView2 ends a moment after the app and holds the folder until then. This removes the folder only when it is empty.
  ${For} $NodeOrder 1 20
    ${IfNot} ${FileExists} "$INSTDIR\*.*"
      ${Break}
    ${EndIf}
    Sleep 500
    RMDir "$INSTDIR"
  ${Next}
  ${If} $UpdateMode <> 1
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
