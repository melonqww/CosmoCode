!include nsDialogs.nsh
!include FileFunc.nsh
!include "${__FILEDIR__}\vc-runtime.nsh"
!define /ifndef COSMOCODE_INSTALLER_SETTINGS "Software\CosmoCode\Installer"
!define /ifndef COSMOCODE_STARTUP_DIRECTORY "$SMSTARTUP"
!define /ifndef COSMOCODE_INSTALL_LOCATION_KEY "Software\CosmoCode\CosmoCode"
!define /ifndef COSMOCODE_LEGACY_LOCATION_KEY "Software\photon\CosmoCode"
Var CosmoCodeStartupCheckbox
Var CosmoCodeStartupChoice
Var CosmoCodeLocationChecked

LangString CosmoCodeStartupLabel 1033 "Start CosmoCode when I sign in to Windows"
LangString CosmoCodeStartupLabel 1049 "Запускать CosmoCode при входе в Windows"
LangString CosmoCodeWelcomeText 1033 "This wizard will install CosmoCode.$\r$\n$\r$\nChoose whether to start the app when you sign in to Windows, then click Next."
LangString CosmoCodeWelcomeText 1049 "Мастер установит CosmoCode.$\r$\n$\r$\nВыберите, нужно ли запускать приложение при входе в Windows, затем нажмите Далее."
!define MUI_WELCOMEPAGE_TEXT "$(CosmoCodeWelcomeText)"
!define MUI_PAGE_CUSTOMFUNCTION_SHOW CosmoCodeWelcomeShow
!define MUI_PAGE_CUSTOMFUNCTION_LEAVE CosmoCodeWelcomeLeave
!define MUI_CUSTOMFUNCTION_GUIINIT CosmoCodeRestoreLocation

Function CosmoCodeRestoreLocation
  ${If} $CosmoCodeLocationChecked != ""
    Return
  ${EndIf}
  StrCpy $CosmoCodeLocationChecked 1
  Push $0
  Push $1
  ReadRegStr $1 HKCU "${COSMOCODE_INSTALL_LOCATION_KEY}" ""
  ${If} $1 == ""
    ; Tauri's maintenance page reads the current publisher key to construct
    ; the old uninstaller's _?= directory. Restore it before that page runs.
    ReadRegStr $1 HKCU "${COSMOCODE_LEGACY_LOCATION_KEY}" ""
    ${If} $1 != ""
      IfFileExists "$1\CosmoCode.exe" 0 cosmocode_no_legacy_location
      IfFileExists "$1\uninstall.exe" 0 cosmocode_no_legacy_location
      WriteRegStr HKCU "${COSMOCODE_INSTALL_LOCATION_KEY}" "" $1
      Goto cosmocode_location_ready
    ${EndIf}
    cosmocode_no_legacy_location:
      StrCpy $1 ""
  ${EndIf}
  cosmocode_location_ready:
  ClearErrors
  ${GetOptions} $CMDLINE "/D=" $0
  ${If} ${Errors}
    ${If} $1 != ""
      IfFileExists "$1\CosmoCode.exe" 0 +2
        StrCpy $INSTDIR $1
    ${EndIf}
  ${EndIf}
  ClearErrors
  Pop $1
  Pop $0
FunctionEnd

Function CosmoCodeReadStartupChoice
  ${If} $CosmoCodeStartupChoice != ""
    Return
  ${EndIf}
  Push $0
  ClearErrors
  ${GetOptions} $CMDLINE "/AUTOSTART=" $0
  ${IfNot} ${Errors}
    ${If} $0 != "0"
    ${AndIf} $0 != "1"
      DetailPrint "AUTOSTART accepts only 0 or 1."
      SetErrorLevel 2
      Quit
    ${EndIf}
    StrCpy $CosmoCodeStartupChoice $0
  ${Else}
    ClearErrors
    ReadRegDWORD $CosmoCodeStartupChoice HKCU "${COSMOCODE_INSTALLER_SETTINGS}" "Autostart"
    ${If} ${Errors}
      StrCpy $CosmoCodeStartupChoice 0
      IfFileExists "${COSMOCODE_STARTUP_DIRECTORY}\CosmoCode.lnk" 0 +2
        StrCpy $CosmoCodeStartupChoice 1
    ${ElseIf} $CosmoCodeStartupChoice != 1
      StrCpy $CosmoCodeStartupChoice 0
    ${EndIf}
  ${EndIf}
  ClearErrors
  Pop $0
FunctionEnd

Function CosmoCodeWelcomeShow
  Call CosmoCodeReadStartupChoice
  ${NSD_CreateCheckbox} 120u 150u 195u 24u "$(CosmoCodeStartupLabel)"
  Pop $CosmoCodeStartupCheckbox
  SetCtlColors $CosmoCodeStartupCheckbox "" 0xFFFFFF
  ${NSD_SetState} $CosmoCodeStartupCheckbox $CosmoCodeStartupChoice
FunctionEnd

Function CosmoCodeWelcomeLeave
  ${NSD_GetState} $CosmoCodeStartupCheckbox $CosmoCodeStartupChoice
FunctionEnd

!macro CosmoCodeCreateStartup directory executable
  CreateDirectory "${directory}"
  CreateShortCut "${directory}\${PRODUCTNAME}.lnk" "${executable}" "" "${executable}" 0 SW_SHOWNORMAL "" "${PRODUCTNAME}"
!macroend

!macro CosmoCodeRemoveStartup directory executable
  Push $0
  Push $1
  Push $2
  Push $3
  !insertmacro IsShortcutTarget "${directory}\${PRODUCTNAME}.lnk" "${executable}"
  Pop $0
  ${If} $0 = 1
    Delete "${directory}\${PRODUCTNAME}.lnk"
  ${EndIf}
  Pop $3
  Pop $2
  Pop $1
  Pop $0
!macroend

!macro NSIS_HOOK_PREINSTALL
  Call CosmoCodeEnsureVCRuntime
  Call CosmoCodeRestoreLocation
  Call CosmoCodeReadStartupChoice
!macroend

!macro NSIS_HOOK_POSTINSTALL
  SetOutPath "$INSTDIR"
  ${If} $CosmoCodeStartupChoice == 1
    !insertmacro CosmoCodeCreateStartup "${COSMOCODE_STARTUP_DIRECTORY}" "$INSTDIR\${MAINBINARYNAME}.exe"
  ${Else}
    !insertmacro CosmoCodeRemoveStartup "${COSMOCODE_STARTUP_DIRECTORY}" "$INSTDIR\${MAINBINARYNAME}.exe"
  ${EndIf}
  WriteRegDWORD HKCU "${COSMOCODE_INSTALLER_SETTINGS}" "Autostart" $CosmoCodeStartupChoice
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  !insertmacro CosmoCodeRemoveStartup "${COSMOCODE_STARTUP_DIRECTORY}" "$INSTDIR\${MAINBINARYNAME}.exe"
  ${If} $UpdateMode != 1
    DeleteRegValue HKCU "${COSMOCODE_INSTALLER_SETTINGS}" "Autostart"
    DeleteRegKey /ifempty HKCU "${COSMOCODE_INSTALLER_SETTINGS}"
  ${EndIf}
!macroend
