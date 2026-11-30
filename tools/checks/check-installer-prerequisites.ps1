param([string]$MakeNSIS = "$env:LOCALAPPDATA\tauri\NSIS\makensis.exe", [switch]$LiveDownload)
$ErrorActionPreference='Stop'
$repo=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../..'))
$fixture=Join-Path $repo ('tests/.installer-runtime/prerequisites-'+[guid]::NewGuid().ToString('N'))
if(!$fixture.StartsWith((Join-Path $repo 'tests')+[IO.Path]::DirectorySeparatorChar,[StringComparison]::OrdinalIgnoreCase)){throw 'Unsafe fixture path'}
New-Item -ItemType Directory -Path $fixture -Force | Out-Null
$key='Software\CosmoCode\InstallerSmoke\Prerequisites-'+[IO.Path]::GetFileName($fixture)
$provenance=Get-Content -LiteralPath (Join-Path $repo 'tools/windows-runtime-provenance.json') -Raw|ConvertFrom-Json
$header=Get-Content -LiteralPath (Join-Path $repo 'src-tauri/windows/vc-runtime.nsh') -Raw
foreach($value in @($provenance.url,$provenance.sha256.ToUpperInvariant(),$provenance.minimumVersion)){if(!$header.Contains($value)){throw 'Runtime header differs from provenance record'}}
# Refuse to silently ship binaries linked by a newer MSVC generation than the
# installer recognizes. Review the runtime pin when changing the build tools.
foreach($relative in @('src-tauri/resources/adapters/rg.exe','src-tauri/resources/whisper/ggml-cpu.dll')){
  $bytes=[IO.File]::ReadAllBytes((Join-Path $repo $relative))
  $optional=[BitConverter]::ToUInt32($bytes,60)+24
  $generation=[version]::new([int]$bytes[$optional+2],[int]$bytes[$optional+3])
  $minimum=[version]$provenance.minimumVersion
  if($generation -gt [version]::new($minimum.Major,$minimum.Minor)){throw "Update the prerequisite minimum for MSVC linker $generation ($relative)"}
}
$source=@'
Unicode true
RequestExecutionLevel user
SilentInstall silent
!include MUI2.nsh
!include LogicLib.nsh
!define COSMOCODE_VC_REG_ROOT HKCU
!define COSMOCODE_VC_REG_KEY "@KEY@"
!define COSMOCODE_VC_DLL_DIRECTORY "@FIXTURE@"
!include "@REPO@\src-tauri\windows\vc-runtime.nsh"
Name "Isolated runtime detection check"
OutFile "@FIXTURE@\check.exe"
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"
!insertmacro MUI_LANGUAGE "Russian"
Section
  ; @LIVE_TEST@
  Call CosmoCodeCheckVCRuntime
  ${GetOptions} $CMDLINE "/EXPECT=" $0
  StrCmp $0 $CosmoCodeVCRuntimeReady 0 mismatch
  SetErrorLevel 0
  Quit
  mismatch:
  SetErrorLevel 21
SectionEnd
'@
function Invoke-Detection([int]$Expected){
  $p=Start-Process -FilePath (Join-Path $fixture 'check.exe') -ArgumentList "/EXPECT=$Expected" -WindowStyle Hidden -Wait -PassThru
  if($p.ExitCode -ne 0){throw 'Prerequisite detection returned the wrong result'}
}
try {
  if($LiveDownload){
    $live=@'
  ${GetOptions} $CMDLINE "/DOWNLOADTEST" $0
  ${IfNot} ${Errors}
    InitPluginsDir
    System::Call 'kernel32::SetEnvironmentVariable(t "COSMOCODE_VC_PREREQUISITE", t "$PLUGINSDIR\VC_redist.x64.exe")'
    Call CosmoCodeDownloadVCPackage
    StrCmp $CosmoCodeVCPackageResult 0 0 live_failed
    Call CosmoCodeVerifyVCPackage
    StrCmp $CosmoCodeVCPackageResult 0 0 live_failed
    FileOpen $0 "$PLUGINSDIR\VC_redist.x64.exe" w
    FileWrite $0 "Corrupt test bytes. This file must never execute."
    FileClose $0
    Call CosmoCodeVerifyVCPackage
    StrCmp $CosmoCodeVCPackageResult 13 0 live_failed
    System::Call 'kernel32::SetEnvironmentVariable(t "COSMOCODE_VC_PREREQUISITE", p0)'
    SetErrorLevel 0
    Quit
    live_failed:
    FileOpen $0 "@FIXTURE@\download-error.txt" w
    FileWrite $0 "Result: $CosmoCodeVCPackageResult$\r$\n$CosmoCodeVCPackageDetails"
    FileClose $0
    SetErrorLevel 22
    Quit
  ${EndIf}
'@
    $source=$source.Replace('; @LIVE_TEST@',$live)
  }
  $source=$source.Replace('@KEY@',$key).Replace('@FIXTURE@',$fixture).Replace('@REPO@',$repo)
  [IO.File]::WriteAllText((Join-Path $fixture 'check.nsi'),$source,[Text.UTF8Encoding]::new($false))
  & $MakeNSIS /V1 (Join-Path $fixture 'check.nsi');if($LASTEXITCODE -ne 0){throw 'Prerequisite NSIS compile failed'}
  Invoke-Detection 0
  New-Item -Path "HKCU:\$key" -Force | Out-Null
  New-ItemProperty -LiteralPath "HKCU:\$key" -Name Installed -Value 1 -PropertyType DWord -Force | Out-Null
  New-ItemProperty -LiteralPath "HKCU:\$key" -Name Version -Value 'v14.50.0.0' -PropertyType String -Force | Out-Null
  foreach($dll in $provenance.requiredLibraries){[IO.File]::WriteAllText((Join-Path $fixture $dll),'Synthetic DLL presence fixture')}
  Invoke-Detection 0
  Set-ItemProperty -LiteralPath "HKCU:\$key" -Name Version -Value ('v'+$provenance.minimumVersion)
  Invoke-Detection 1
  Remove-Item -LiteralPath (Join-Path $fixture 'vcomp140.dll')
  Invoke-Detection 0
  [IO.File]::WriteAllText((Join-Path $fixture 'vcomp140.dll'),'Synthetic DLL presence fixture')
  Set-ItemProperty -LiteralPath "HKCU:\$key" -Name Version -Value 'v14.99.0.0'
  Invoke-Detection 1
  Set-ItemProperty -LiteralPath "HKCU:\$key" -Name Installed -Value 0
  Invoke-Detection 0
  Write-Output 'PASS runtime version/hash pins, linked compiler generation, missing/old/current/newer runtime and missing OpenMP DLL detection; no system runtime was installed or removed'
  if($LiveDownload){
    $p=Start-Process -FilePath (Join-Path $fixture 'check.exe') -ArgumentList '/DOWNLOADTEST' -WindowStyle Hidden -Wait -PassThru
    if($p.ExitCode -ne 0){throw "NSIS prerequisite download/hash verification failed; details: $fixture/download-error.txt"}
    Write-Output 'PASS real NSIS download from Microsoft and verification of the pinned package; corrupt bytes rejected before execution. The Microsoft installer was not executed.'
  }
}finally{if(Test-Path -LiteralPath "HKCU:\$key"){Remove-Item -LiteralPath "HKCU:\$key" -Recurse -Force}}
