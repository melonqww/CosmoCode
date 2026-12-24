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
# The pinned package must be able to satisfy the installed-runtime requirement.
$minimum=[version]$provenance.minimumVersion
$packageVersion=[version]$provenance.version
if($packageVersion -lt $minimum){throw 'Pinned VC redistributable is older than the required minimum'}
$minimumGeneration=[version]::new($minimum.Major,$minimum.Minor)
function Get-PeLinkerGeneration([byte[]]$Bytes){
  if($Bytes.Length -lt 64 -or $Bytes[0] -ne 0x4d -or $Bytes[1] -ne 0x5a){throw 'Invalid DOS/PE header'}
  $pe=[long][BitConverter]::ToUInt32($Bytes,60)
  if($pe -gt ($Bytes.Length-28) -or [BitConverter]::ToUInt32($Bytes,[int]$pe) -ne 0x00004550){throw 'Invalid PE header'}
  $optional=[int]$pe+24
  if([BitConverter]::ToUInt16($Bytes,[int]$pe+20) -lt 4 -or [BitConverter]::ToUInt16($Bytes,$optional) -notin @(0x10b,0x20b)){throw 'Invalid PE optional header'}
  return [version]::new([int]$Bytes[$optional+2],[int]$Bytes[$optional+3])
}
function Assert-LinkerSupported([byte[]]$Bytes,[string]$Relative){
  $generation=Get-PeLinkerGeneration $Bytes
  # PE provides linker major/minor only; the full runtime patch level is pinned above.
  if($generation -gt $minimumGeneration){throw "Update the prerequisite minimum for MSVC linker $generation ($Relative)"}
  Write-Output "PASS MSVC linker $generation ($Relative) <= $minimumGeneration"
}
# Preserve the existing real-binary checks and inspect the built app when present.
$binaries=@('src-tauri/resources/adapters/rg.exe','src-tauri/resources/whisper/ggml-cpu.dll')
if(Test-Path -LiteralPath (Join-Path $repo 'src-tauri/target/release/CosmoCode.exe')){$binaries+= 'src-tauri/target/release/CosmoCode.exe'}
foreach($relative in $binaries){
  Assert-LinkerSupported ([IO.File]::ReadAllBytes((Join-Path $repo $relative))) $relative
}
# Exercise the guard at the supported generation and the next generation using
# in-memory PE header fixtures; never alter or execute the actual binary.
$fixtureBytes=[IO.File]::ReadAllBytes((Join-Path $repo $binaries[0]))
$optional=[int][BitConverter]::ToUInt32($fixtureBytes,60)+24
$fixtureBytes[$optional+2]=[byte]$minimum.Major
$fixtureBytes[$optional+3]=[byte]$minimum.Minor
Assert-LinkerSupported $fixtureBytes 'synthetic matching-generation fixture'
$fixtureBytes[$optional+3]=[byte]($minimum.Minor+1)
$rejected=$false
try { Assert-LinkerSupported $fixtureBytes 'synthetic newer-generation fixture' } catch { if($_.Exception.Message -notlike 'Update the prerequisite minimum for MSVC linker*'){throw};$rejected=$true }
if(!$rejected){throw 'A newer linker generation unexpectedly passed'}
Write-Output 'PASS newer MSVC linker generation rejected'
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
  New-ItemProperty -LiteralPath "HKCU:\$key" -Name Version -Value 'v14.51.36231.0' -PropertyType String -Force | Out-Null
  foreach($dll in $provenance.requiredLibraries){[IO.File]::WriteAllText((Join-Path $fixture $dll),'Synthetic DLL presence fixture')}
  Invoke-Detection 0
  # A runtime from the matching generation but an older patch is still insufficient.
  $previousPatch=[version]::new($minimum.Major,$minimum.Minor,$minimum.Build-1,0)
  Set-ItemProperty -LiteralPath "HKCU:\$key" -Name Version -Value ('v'+$previousPatch)
  Invoke-Detection 0
  Set-ItemProperty -LiteralPath "HKCU:\$key" -Name Version -Value ('v'+$provenance.minimumVersion)
  Invoke-Detection 1
  Remove-Item -LiteralPath (Join-Path $fixture 'vcomp140.dll')
  Invoke-Detection 0
  [IO.File]::WriteAllText((Join-Path $fixture 'vcomp140.dll'),'Synthetic DLL presence fixture')
  $newerPatch=[version]::new($minimum.Major,$minimum.Minor,$minimum.Build+1,0)
  Set-ItemProperty -LiteralPath "HKCU:\$key" -Name Version -Value ('v'+$newerPatch)
  Invoke-Detection 1
  Set-ItemProperty -LiteralPath "HKCU:\$key" -Name Version -Value 'v14.99.0.0'
  Invoke-Detection 1
  Set-ItemProperty -LiteralPath "HKCU:\$key" -Name Installed -Value 0
  Invoke-Detection 0
  Write-Output 'PASS runtime version/hash pins, linked compiler generation, missing/previous-generation/below-minimum/exact/newer runtime and missing OpenMP DLL detection; no system runtime was installed or removed'
  if($LiveDownload){
    $p=Start-Process -FilePath (Join-Path $fixture 'check.exe') -ArgumentList '/DOWNLOADTEST' -WindowStyle Hidden -Wait -PassThru
    if($p.ExitCode -ne 0){throw "NSIS prerequisite download/hash verification failed; details: $fixture/download-error.txt"}
    Write-Output 'PASS real NSIS download from Microsoft and verification of the pinned package; corrupt bytes rejected before execution. The Microsoft installer was not executed.'
  }
}finally{if(Test-Path -LiteralPath "HKCU:\$key"){Remove-Item -LiteralPath "HKCU:\$key" -Recurse -Force}}
