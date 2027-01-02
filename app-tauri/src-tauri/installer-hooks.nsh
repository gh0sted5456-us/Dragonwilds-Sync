!addplugindir "${TAURIDIR}\gen\installer"
SetFont "Segoe UI" 9
Caption "Dragonwilds: Sync  |  Setup"
UninstallCaption "Dragonwilds: Sync  |  Uninstall"
!define MUI_BGCOLOR "101118"
!define MUI_TEXTCOLOR "E3E3EA"
!define MUI_CUSTOMFUNCTION_GUIINIT SyncFrameInit
!define MUI_CUSTOMFUNCTION_UNGUIINIT un.SyncFrameInit
Function SyncFrameInit
  Call SyncFindUpgrade
  SyncFrame::Apply /NOUNLOAD
FunctionEnd
Function un.SyncFrameInit
  SyncFrame::Apply /NOUNLOAD
FunctionEnd

; Tauri includes installer hooks before declaring its product and mode variables.
; Define these functions at the pre-finish hook, once the template declares them.
Var SyncAction
Var SyncFrom
Var SyncSkipPages

!macro NSIS_HOOK_PREFINISHPAGE
  !insertmacro MUI_FINISHPAGE_INTERFACE
  !define MUI_PAGE_CUSTOMFUNCTION_SHOW SyncFinish

  Function SyncFindUpgrade
    ; Keep the normal wizard for a first install, an explicit different /D,
    ; a legacy MSI migration, or an older installer run against a newer app.
    ReadRegStr $SyncFrom SHCTX "${UNINSTKEY}" "DisplayVersion"
    StrCmp $SyncFrom "" done
    ReadRegStr $0 SHCTX "${UNINSTKEY}" "UninstallString"
    StrCmp $0 '$\"$INSTDIR\uninstall.exe$\"' 0 done
    ReadRegStr $0 SHCTX "${UNINSTKEY}" "MainBinaryName"
    StrCmp $0 "${MAINBINARYNAME}.exe" 0 done
    IfFileExists "$INSTDIR\${MAINBINARYNAME}.exe" 0 done
    Call FindWixInstall
    StrCmp $WixSearchResult "" 0 done
    nsis_tauri_utils::SemverCompare "${VERSION}" $SyncFrom
    Pop $0
    ${If} $0 == "1"
      StrCpy $SyncAction "Update"
    ${ElseIf} $0 == "0"
      StrCpy $SyncAction "Repair"
    ${Else}
      Return
    ${EndIf}
    ; PageLeaveReinstall uses UpdateMode to bypass the uninstaller. This also
    ; keeps the existing shortcuts instead of recreating removed ones.
    StrCpy $UpdateMode 1
    done:
  FunctionEnd

  Function SyncUpdateWelcome
    ${NSD_SetText} $mui.WelcomePage.Title "$SyncAction Dragonwilds: Sync"
    GetDlgItem $0 $HWNDPARENT 1
    ${NSD_SetText} $0 "$SyncAction"
    StrCpy $1 "Version $SyncFrom   to   ${VERSION}"
    ${If} $SyncAction == "Repair"
      StrCpy $1 "Version ${VERSION} is already installed."
    ${EndIf}
    ${NSD_CreateLabel} 120u 36u 192u 14u "$1"
    Pop $0
    SetCtlColors $0 FFE29A 101118
    ${NSD_CreateLabel} 120u 57u 192u 40u "Setup will replace the launcher files in the current folder. Your profiles, mods, saves and settings will stay in place."
    Pop $0
    SetCtlColors $0 E3E3EA 101118
    ${NSD_CreateLabel} 120u 102u 192u 12u "Installation folder"
    Pop $0
    SetCtlColors $0 FFE29A 101118
    ${NSD_CreateLabel} 120u 116u 192u 36u "$INSTDIR"
    Pop $0
    SetCtlColors $0 C9CBD6 101118
    ${NSD_CreateLabel} 120u 158u 192u 25u "Close Sync before continuing. You can reopen it when setup finishes."
    Pop $0
    SetCtlColors $0 C9CBD6 101118
  FunctionEnd

  Function SyncSkipSetupPages
    ; Only skip Tauri's maintenance and directory questions. Restore interactive
    ; mode before the running-app check so setup still asks before closing Sync.
    StrCpy $SyncSkipPages 1
    StrCpy $PassiveMode 1
  FunctionEnd

  Function SyncFinish
    StrCmp $SyncAction "" done
    ${NSD_Uncheck} $mui.FinishPage.ShowReadme
    ShowWindow $mui.FinishPage.ShowReadme ${SW_HIDE}
    ${NSD_SetText} $mui.FinishPage.Title "$SyncAction complete"
    ${NSD_SetText} $mui.FinishPage.Text "Dragonwilds: Sync ${VERSION} is ready. Your profiles and settings are unchanged."
    done:
  FunctionEnd
!macroend

!macro NSIS_HOOK_PREINSTALL
  ; Silent installs skip GUI initialization.
  ${If} ${Silent}
    Call SyncFindUpgrade
  ${EndIf}
  ${If} $SyncSkipPages == 1
    StrCpy $PassiveMode 0
  ${EndIf}
!macroend

; First-time setup
!insertmacro MUI_WELCOMEPAGE_INTERFACE
!define MUI_WELCOMEPAGE_TITLE "Dragonwilds: Sync"
!define MUI_WELCOMEPAGE_TEXT ""
!define MUI_PAGE_CUSTOMFUNCTION_SHOW SyncWelcome
!define MUI_PAGE_CUSTOMFUNCTION_LEAVE SyncRemember
!define MUI_FINISHPAGE_TITLE "Dragonwilds: Sync is ready"
!define MUI_FINISHPAGE_TEXT "Choose your storefront and game folder when you open Sync. You can set up mod sources later in Settings."
!define MUI_HEADERIMAGE_RIGHT
Var SyncRegion
Var SyncRegionBox
Var SyncInfo
Var SyncOpt
Var SyncEnabled

Function SyncRegionalInfo
  ${NSD_GetText} $SyncRegionBox $SyncRegion
  StrCpy $0 "Review site data in Browser privacy. For help with an online account, contact the service you use."
  ${If} $SyncRegion == "European Economic Area"
    StrCpy $0 "Manage cookies in Browser privacy. For regional guidance, see your national data protection authority via edpb.europa.eu."
  ${ElseIf} $SyncRegion == "United Kingdom"
    StrCpy $0 "Clear stored browser data in Settings. For UK privacy guidance, see the Information Commissioner's Office at ico.org.uk."
  ${ElseIf} $SyncRegion == "United States"
    StrCpy $0 "Check account privacy options with each service. For state guidance, see your state attorney general's office."
  ${ElseIf} $SyncRegion == "Canada"
    StrCpy $0 "Review what you share with online services. For Canadian privacy guidance, see the Privacy Commissioner at priv.gc.ca."
  ${ElseIf} $SyncRegion == "Australia"
    StrCpy $0 "Review online sharing before exporting reports. For Australian privacy guidance, see the OAIC at oaic.gov.au."
  ${ElseIf} $SyncRegion == "New Zealand"
    StrCpy $0 "Check the provider before sharing files. For New Zealand privacy guidance, visit the Privacy Commissioner at privacy.org.nz."
  ${EndIf}
  ${NSD_SetText} $SyncInfo $0
FunctionEnd

Function SyncRegionChanged
  Pop $0
  Call SyncRegionalInfo
FunctionEnd

Function SyncWelcome
  Push $0
  Push $1
  SetCtlColors $mui.WelcomePage "" 101118
  SetCtlColors $mui.WelcomePage.Title FFE29A 101118
  ShowWindow $mui.WelcomePage.Text ${SW_HIDE}
  ${If} $SyncAction != ""
    Call SyncUpdateWelcome
    Pop $1
    Pop $0
    Return
  ${EndIf}
  ${NSD_CreateLabel} 120u 31u 193u 36u "Profiles stay on this PC unless shared. Sync sends no usage analytics. Online features contact their providers. You choose whether to send crash reports."
  Pop $0
  SetCtlColors $0 E3E3EA 101118
  ${NSD_CreateLabel} 120u 71u 193u 11u "Privacy guidance by region"
  Pop $0
  SetCtlColors $0 FFE29A 101118
  ${NSD_CreateDropList} 120u 84u 191u 110u ""
  Pop $SyncRegionBox
  ${NSD_CreateLabel} 120u 103u 193u 36u ""
  Pop $SyncInfo
  SetCtlColors $SyncInfo C9CBD6 101118
  ${If} $SyncRegion == ""
    StrCpy $SyncRegion "Other regions"
    ReadRegStr $0 HKCU "Control Panel\International\Geo" "Name"
    ${If} $0 == "GB"
      StrCpy $SyncRegion "United Kingdom"
    ${ElseIf} $0 == "US"
      StrCpy $SyncRegion "United States"
    ${ElseIf} $0 == "CA"
      StrCpy $SyncRegion "Canada"
    ${ElseIf} $0 == "AU"
      StrCpy $SyncRegion "Australia"
    ${ElseIf} $0 == "NZ"
      StrCpy $SyncRegion "New Zealand"
    ${ElseIf} $0 != ""
      System::Call 'shlwapi::StrStrIW(w "|AT|BE|BG|HR|CY|CZ|DK|EE|FI|FR|DE|GR|HU|IS|IE|IT|LV|LI|LT|LU|MT|NL|NO|PL|PT|RO|SK|SI|ES|SE|", w "|$0|") p.r1'
      ${If} $1 != 0
        StrCpy $SyncRegion "European Economic Area"
      ${EndIf}
    ${EndIf}
  ${EndIf}
  ${NSD_CB_AddString} $SyncRegionBox "Other regions"
  ${NSD_CB_AddString} $SyncRegionBox "Australia"
  ${NSD_CB_AddString} $SyncRegionBox "Canada"
  ${NSD_CB_AddString} $SyncRegionBox "European Economic Area"
  ${NSD_CB_AddString} $SyncRegionBox "New Zealand"
  ${NSD_CB_AddString} $SyncRegionBox "United Kingdom"
  ${NSD_CB_AddString} $SyncRegionBox "United States"
  ${NSD_CB_SelectStringExact} $SyncRegionBox $SyncRegion
  ${NSD_OnChange} $SyncRegionBox SyncRegionChanged
  Call SyncRegionalInfo
  ${NSD_CreateCheckBox} 120u 144u 193u 13u "Enable Game Integration  (optional)"
  Pop $SyncOpt
  System::Call 'UxTheme::SetWindowTheme(p $SyncOpt, w "", w "")'
  SetCtlColors $SyncOpt FFE29A 101118
  ${If} $SyncEnabled == ${BST_CHECKED}
    ${NSD_Check} $SyncOpt
  ${EndIf}
  ${NSD_CreateLabel} 120u 161u 193u 26u "Adds the UE4SS companion on first launch. Remove it in Settings. Recording stays off by default."
  Pop $0
  SetCtlColors $0 C9CBD6 101118
  Pop $1
  Pop $0
FunctionEnd

Function SyncRemember
  ${If} $SyncAction != ""
    Call SyncSkipSetupPages
  ${Else}
    ${NSD_GetState} $SyncOpt $SyncEnabled
  ${EndIf}
FunctionEnd

!macro NSIS_HOOK_POSTINSTALL
  ${If} $SyncSkipPages == 1
    SetAutoClose true
  ${EndIf}
  StrCmp $SyncAction "" 0 rsdw_done
  IfSilent rsdw_done
  ${If} $SyncEnabled == ${BST_CHECKED}
    FileOpen $0 "$INSTDIR\rsdw-enable-integration.once" w
    FileWrite $0 "enable"
    FileClose $0
  ${ElseIf} $SyncEnabled == "0"
    Delete "$INSTDIR\rsdw-enable-integration.once"
  ${EndIf}
  rsdw_done:
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  Delete "$INSTDIR\rsdw-enable-integration.once"
!macroend
