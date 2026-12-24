!include WordFunc.nsh
!include FileFunc.nsh
!define /ifndef COSMOCODE_VC_REG_ROOT HKLM
!define /ifndef COSMOCODE_VC_REG_KEY "SOFTWARE\Microsoft\VisualStudio\14.0\VC\Runtimes\x64"
!define /ifndef COSMOCODE_VC_DLL_DIRECTORY "$WINDIR\Sysnative"
!define COSMOCODE_VC_MIN_VERSION "14.52.37029.0"
!define COSMOCODE_VC_URL "https://download.visualstudio.microsoft.com/download/pr/78d061c5-9ef3-42ab-98ed-3309d1095dc4/9C02C9ED120F671B900E6B9471D890E3B2414117A7E53F4AE2E855466FA2B7C9/VC_redist.x64.exe"
!define COSMOCODE_VC_SHA256 "9C02C9ED120F671B900E6B9471D890E3B2414117A7E53F4AE2E855466FA2B7C9"
Var CosmoCodeVCRuntimeReady
Var CosmoCodeVCPackageResult
Var CosmoCodeVCPackageDetails
LangString CosmoCodeVCInstalling 1033 "Installing the Microsoft Visual C++ Runtime required for file search and voice input..."
LangString CosmoCodeVCInstalling 1049 "Установка Microsoft Visual C++ Runtime для поиска файлов и голосового ввода..."
LangString CosmoCodeVCFailed 1033 "Could not install Microsoft Visual C++ Runtime. Check your Internet connection and allow the Microsoft installer when Windows asks, then run setup again. Your conversations are preserved."
LangString CosmoCodeVCFailed 1049 "Не удалось установить Microsoft Visual C++ Runtime. Проверьте интернет и разрешите установку компонента Microsoft в запросе Windows, затем повторите установку. Переписки сохраняются."

Function CosmoCodeCheckVCRuntime
  Push $0
  Push $1
  StrCpy $CosmoCodeVCRuntimeReady 0
  SetRegView 64
  ReadRegDWORD $0 ${COSMOCODE_VC_REG_ROOT} "${COSMOCODE_VC_REG_KEY}" "Installed"
  ${If} $0 != 1
    Goto cosmocode_vc_check_done
  ${EndIf}
  ReadRegStr $0 ${COSMOCODE_VC_REG_ROOT} "${COSMOCODE_VC_REG_KEY}" "Version"
  StrCpy $1 $0 1
  ${If} $1 == "v"
    StrCpy $0 $0 "" 1
  ${EndIf}
  ${VersionCompare} $0 "${COSMOCODE_VC_MIN_VERSION}" $1
  ${If} $1 == 2
    Goto cosmocode_vc_check_done
  ${EndIf}
  IfFileExists "${COSMOCODE_VC_DLL_DIRECTORY}\vcruntime140.dll" 0 cosmocode_vc_check_done
  IfFileExists "${COSMOCODE_VC_DLL_DIRECTORY}\vcruntime140_1.dll" 0 cosmocode_vc_check_done
  IfFileExists "${COSMOCODE_VC_DLL_DIRECTORY}\msvcp140.dll" 0 cosmocode_vc_check_done
  IfFileExists "${COSMOCODE_VC_DLL_DIRECTORY}\vcomp140.dll" 0 cosmocode_vc_check_done
  StrCpy $CosmoCodeVCRuntimeReady 1
  cosmocode_vc_check_done:
  SetRegView lastused
  ClearErrors
  Pop $1
  Pop $0
FunctionEnd

Function CosmoCodeDownloadVCPackage
  Push $0
  Push $1
  nsExec::ExecToStack `"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -NonInteractive -Command "$$ErrorActionPreference='Stop';try{[Net.ServicePointManager]::SecurityProtocol=[Net.SecurityProtocolType]::Tls12;Invoke-WebRequest -UseBasicParsing -Uri '${COSMOCODE_VC_URL}' -OutFile $$env:COSMOCODE_VC_PREREQUISITE -TimeoutSec 180;exit 0}catch{exit 12}"`
  Pop $0
  Pop $1
  StrCpy $CosmoCodeVCPackageResult $0
  StrCpy $CosmoCodeVCPackageDetails $1
  Pop $1
  Pop $0
FunctionEnd

Function CosmoCodeVerifyVCPackage
  Push $0
  Push $1
  nsExec::ExecToStack `"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -NonInteractive -Command "$$ErrorActionPreference='Stop';$$s=[IO.File]::OpenRead($$env:COSMOCODE_VC_PREREQUISITE);try{$$sha=[Security.Cryptography.SHA256]::Create();try{$$hash=[BitConverter]::ToString($$sha.ComputeHash($$s)).Replace('-','');if($$hash -ne '${COSMOCODE_VC_SHA256}'){exit 13}}finally{$$sha.Dispose()}}finally{$$s.Dispose()};exit 0"`
  Pop $0
  Pop $1
  StrCpy $CosmoCodeVCPackageResult $0
  StrCpy $CosmoCodeVCPackageDetails $1
  Pop $1
  Pop $0
FunctionEnd

Function CosmoCodeEnsureVCRuntime
  Call CosmoCodeCheckVCRuntime
  ${If} $CosmoCodeVCRuntimeReady == 1
    Return
  ${EndIf}
  ; The isolated installer-option fixture exercises the real detection path,
  ; but must not download or install a system package even if detection fails.
  !ifdef COSMOCODE_VC_TEST_NO_INSTALL
    SetErrorLevel 2
    Abort "$(CosmoCodeVCFailed)"
  !else
  Push $0
  Push $1
  InitPluginsDir
  DetailPrint "$(CosmoCodeVCInstalling)"
  System::Call 'kernel32::SetEnvironmentVariable(t "COSMOCODE_VC_PREREQUISITE", t "$PLUGINSDIR\VC_redist.x64.exe")'
  Call CosmoCodeDownloadVCPackage
  ${If} $CosmoCodeVCPackageResult != 0
    Goto cosmocode_vc_install_failed
  ${EndIf}
  ; The immutable Microsoft-signed package was verified when this pin was recorded.
  ; Hash it again before execution. Pass the path through a process-local variable,
  ; not PowerShell source, so account names cannot change the command.
  Call CosmoCodeVerifyVCPackage
  ${If} $CosmoCodeVCPackageResult != 0
    Goto cosmocode_vc_install_failed
  ${EndIf}
  nsExec::ExecToStack `"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -NonInteractive -Command "$$ErrorActionPreference='Stop';try{$$info=New-Object Diagnostics.ProcessStartInfo;$$info.FileName=$$env:COSMOCODE_VC_PREREQUISITE;$$info.Arguments='/install /passive /norestart';$$info.UseShellExecute=$$true;$$info.Verb='runas';$$info.WindowStyle='Hidden';$$p=[Diagnostics.Process]::Start($$info);$$p.WaitForExit();exit $$p.ExitCode}catch{exit 14}"`
  Pop $0
  Pop $1
  System::Call 'kernel32::SetEnvironmentVariable(t "COSMOCODE_VC_PREREQUISITE", p0)'
  Delete "$PLUGINSDIR\VC_redist.x64.exe"
  ${If} $0 == 3010
    SetRebootFlag true
    Goto cosmocode_vc_install_done
  ${EndIf}
  ${If} $0 != 0
  ${AndIf} $0 != 1638
    Goto cosmocode_vc_install_failed
  ${EndIf}
  Call CosmoCodeCheckVCRuntime
  ${If} $CosmoCodeVCRuntimeReady != 1
    Goto cosmocode_vc_install_failed
  ${EndIf}
  cosmocode_vc_install_done:
  Pop $1
  Pop $0
  Return
  cosmocode_vc_install_failed:
  System::Call 'kernel32::SetEnvironmentVariable(t "COSMOCODE_VC_PREREQUISITE", p0)'
  Delete "$PLUGINSDIR\VC_redist.x64.exe"
  Pop $1
  Pop $0
  SetErrorLevel 2
  Abort "$(CosmoCodeVCFailed)"
  !endif
FunctionEnd
