param([string]$MakeNSIS = "$env:LOCALAPPDATA\tauri\NSIS\makensis.exe")
$ErrorActionPreference='Stop'
$repo=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../..'))
$fixture=Join-Path $repo ('tests/.installer-runtime/migration-'+[guid]::NewGuid().ToString('N'))
if(!$fixture.StartsWith((Join-Path $repo 'tests')+[IO.Path]::DirectorySeparatorChar,[StringComparison]::OrdinalIgnoreCase)){throw 'Unsafe fixture path'}
New-Item -ItemType Directory -Path (Join-Path $fixture 'old') -Force | Out-Null
$key='Software\CosmoCode\InstallerSmoke\Migration-'+[IO.Path]::GetFileName($fixture)
$old=Join-Path $fixture 'old'
$source=@'
Unicode true
RequestExecutionLevel user
SilentInstall silent
!include FileFunc.nsh
!include LogicLib.nsh
Name "Isolated legacy uninstaller fixture"
OutFile "@OLD@\uninstall.exe"
Section
  ${GetParameters} $0
  StrCmp $0 "_?=@OLD@" 0 bad_directory
  Delete "@OLD@\CosmoCode.exe"
  FileOpen $0 "@FIXTURE@\uninstall-path.txt" w
  FileWrite $0 "@OLD@"
  FileClose $0
  SetErrorLevel 0
  Quit
  bad_directory:
  SetErrorLevel 21
SectionEnd
'@
$runner=@'
Unicode true
RequestExecutionLevel user
SilentInstall silent
!include MUI2.nsh
!include LogicLib.nsh
!define COSMOCODE_INSTALLER_SETTINGS "@KEY@\Settings"
!define COSMOCODE_STARTUP_DIRECTORY "@FIXTURE@\startup"
!define COSMOCODE_INSTALL_LOCATION_KEY "@KEY@\Current"
!define COSMOCODE_LEGACY_LOCATION_KEY "@KEY@\Legacy"
!include "@REPO@\src-tauri\windows\installer-hooks.nsh"
Name "Isolated maintenance migration check"
OutFile "@FIXTURE@\migration-check.exe"
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"
!insertmacro MUI_LANGUAGE "Russian"
Function .onInit
  StrCpy $INSTDIR "@FIXTURE@\requested"
  Call CosmoCodeRestoreLocation
FunctionEnd
Section
  ${GetOptions} $CMDLINE "/MISSING" $0
  ${IfNot} ${Errors}
    ReadRegStr $4 HKCU "${COSMOCODE_INSTALL_LOCATION_KEY}" ""
    StrCmp $4 "" 0 fail
    StrCmp $INSTDIR "@FIXTURE@\requested" 0 fail
    SetErrorLevel 0
    Quit
  ${EndIf}
  ${GetOptions} $CMDLINE "/CURRENT" $0
  ${IfNot} ${Errors}
    ReadRegStr $4 HKCU "${COSMOCODE_INSTALL_LOCATION_KEY}" ""
    StrCmp $4 "@FIXTURE@\existing-current" 0 fail
    SetErrorLevel 0
    Quit
  ${EndIf}
  ReadRegStr $4 HKCU "${COSMOCODE_INSTALL_LOCATION_KEY}" ""
  StrCmp $4 "@OLD@" 0 fail
  ${GetOptions} $CMDLINE "/D=" $0
  ${If} ${Errors}
    StrCmp $INSTDIR "@OLD@" 0 fail
  ${Else}
    StrCmp $INSTDIR "@FIXTURE@\requested" 0 fail
  ${EndIf}
  ; Same directory lookup and _?= command construction as Tauri's maintenance page.
  ExecWait '$\"@OLD@\uninstall.exe$\" _?=$4' $0
  StrCmp $0 0 0 fail
  IfFileExists "@OLD@\CosmoCode.exe" fail
  SetErrorLevel 0
  Quit
  fail:
  SetErrorLevel 31
SectionEnd
'@
function Expand-Source([string]$Text){$Text.Replace('@OLD@',$old).Replace('@FIXTURE@',$fixture).Replace('@KEY@',$key).Replace('@REPO@',$repo)}
function Invoke-Check([string]$Arguments){
  $parameters=@{FilePath=(Join-Path $fixture 'migration-check.exe');Wait=$true;PassThru=$true;WindowStyle='Hidden'}
  if($Arguments){$parameters.ArgumentList=$Arguments}
  $process=Start-Process @parameters
  if($process.ExitCode -ne 0){throw "Migration check '$Arguments' failed with $($process.ExitCode)"}
}
try {
  [IO.File]::WriteAllText((Join-Path $fixture 'old.nsi'),(Expand-Source $source),[Text.UTF8Encoding]::new($false))
  [IO.File]::WriteAllText((Join-Path $fixture 'runner.nsi'),(Expand-Source $runner),[Text.UTF8Encoding]::new($false))
  foreach($name in @('old.nsi','runner.nsi')){& $MakeNSIS /V1 (Join-Path $fixture $name);if($LASTEXITCODE -ne 0){throw "NSIS failed: $name"}}
  New-Item -Path "HKCU:\$key\Legacy" -Force | Out-Null
  Set-Item -LiteralPath "HKCU:\$key\Legacy" -Value $old
  foreach($arguments in @('',('/D='+(Join-Path $fixture 'requested')))){
    if(Test-Path -LiteralPath "HKCU:\$key\Current"){Remove-Item -LiteralPath "HKCU:\$key\Current" -Recurse -Force}
    [IO.File]::WriteAllText((Join-Path $old 'CosmoCode.exe'),'Synthetic installed executable')
    Invoke-Check $arguments
    if((Get-Content -LiteralPath (Join-Path $fixture 'uninstall-path.txt') -Raw) -ne $old){throw 'Uninstaller received the wrong directory'}
  }
  Remove-Item -LiteralPath "HKCU:\$key\Current" -Recurse -Force
  Invoke-Check '/MISSING'
  New-Item -Path "HKCU:\$key\Current" -Force | Out-Null
  Set-Item -LiteralPath "HKCU:\$key\Current" -Value (Join-Path $fixture 'existing-current')
  [IO.File]::WriteAllText((Join-Path $old 'CosmoCode.exe'),'Synthetic installed executable')
  Invoke-Check '/CURRENT'
  Write-Output 'PASS legacy publisher directory migrates before maintenance; old uninstaller receives the correct path containing spaces; explicit /D is preserved; absent and current installations are not overwritten'
}finally{if(Test-Path -LiteralPath "HKCU:\$key"){Remove-Item -LiteralPath "HKCU:\$key" -Recurse -Force}}
