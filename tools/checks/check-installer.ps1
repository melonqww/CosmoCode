param([string]$MakeNSIS = "$env:LOCALAPPDATA\tauri\NSIS\makensis.exe")
$ErrorActionPreference = 'Stop'
$repo = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../..'))
$fixture = Join-Path $repo ('tests/.installer-runtime/' + [guid]::NewGuid().ToString('N'))
if (!$fixture.StartsWith((Join-Path $repo 'tests') + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) { throw 'Unsafe fixture path' }
New-Item -ItemType Directory -Path $fixture -Force | Out-Null
$testKey = 'Software\CosmoCode\InstallerSmoke\' + [IO.Path]::GetFileName($fixture)
$utils = Join-Path $repo 'src-tauri/target/release/nsis/x64/utils.nsh'
foreach ($file in @($MakeNSIS, $utils)) { if (!(Test-Path -LiteralPath $file)) { throw "Required file missing: $file. Bundle the release installer first." } }
$source = @'
Unicode true
RequestExecutionLevel user
SilentInstall silent
!include MUI2.nsh
!include LogicLib.nsh
!include "Win\COM.nsh"
!include "@UTILS@"
!define PRODUCTNAME "CosmoCode"
!define MAINBINARYNAME "CosmoCode"
!define COSMOCODE_INSTALLER_SETTINGS "@KEY@"
!define COSMOCODE_STARTUP_DIRECTORY "@FIXTURE@\startup"
!define COSMOCODE_VC_REG_ROOT HKCU
!define COSMOCODE_VC_REG_KEY "@KEY@\Runtime"
!define COSMOCODE_VC_DLL_DIRECTORY "@FIXTURE@\runtime"
!define COSMOCODE_VC_TEST_NO_INSTALL
!include "@REPO@\src-tauri\windows\installer-hooks.nsh"
Var UpdateMode
Name "CosmoCode isolated installer checks"
OutFile "@FIXTURE@\check.exe"
Icon "@REPO@\src-tauri\icons\icon.ico"
UninstallIcon "@REPO@\src-tauri\icons\icon.ico"
!define MUI_ICON "@REPO@\src-tauri\icons\icon.ico"
!define MUI_UNICON "@REPO@\src-tauri\icons\icon.ico"
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"
!insertmacro MUI_LANGUAGE "Russian"
Function .onInit
  ; Never restore an actual installed app path in this fixture.
  StrCpy $CosmoCodeLocationChecked 1
  StrCpy $INSTDIR "@FIXTURE@\installed"
FunctionEnd
Section
  !insertmacro NSIS_HOOK_PREINSTALL
  CreateDirectory "$INSTDIR"
  CopyFiles /SILENT "$EXEPATH" "$INSTDIR\CosmoCode.exe"
  !insertmacro NSIS_HOOK_POSTINSTALL
  WriteUninstaller "@FIXTURE@\uninstall-check.exe"
  SetErrorLevel 0
SectionEnd
Section Uninstall
  StrCpy $INSTDIR "@FIXTURE@\installed"
  !insertmacro NSIS_HOOK_POSTUNINSTALL
SectionEnd
'@
$source = $source.Replace('@UTILS@', $utils).Replace('@KEY@', $testKey).Replace('@FIXTURE@', $fixture).Replace('@REPO@', $repo)
$script = Join-Path $fixture 'check.nsi'
[IO.File]::WriteAllText($script, $source, [Text.UTF8Encoding]::new($false))
function Invoke-Case([string]$Arguments, [int]$ExpectedExit, [bool]$ExpectedShortcut) {
  $start = @{FilePath=(Join-Path $fixture 'check.exe'); Wait=$true; PassThru=$true; WindowStyle='Hidden'}
  if ($Arguments) { $start.ArgumentList = $Arguments }
  $process = Start-Process @start
  if ($process.ExitCode -ne $ExpectedExit) { throw "Installer case '$Arguments': exit $($process.ExitCode), expected $ExpectedExit" }
  $shortcut = Join-Path $fixture 'startup/CosmoCode.lnk'
  if ((Test-Path -LiteralPath $shortcut) -ne $ExpectedShortcut) { throw "Unexpected startup state for '$Arguments'" }
  if ($ExpectedShortcut) {
    $shell = New-Object -ComObject WScript.Shell
    try {
      $link = $shell.CreateShortcut($shortcut)
      if ($link.TargetPath -ne (Join-Path $fixture 'installed/CosmoCode.exe')) { throw 'Shortcut targets an unexpected app' }
    } finally { [void][Runtime.InteropServices.Marshal]::ReleaseComObject($shell) }
  }
}
try {
  & $MakeNSIS /V2 $script
  if ($LASTEXITCODE -ne 0) { throw 'NSIS compilation failed' }
  # Fail closed before seeding the fixture. Never use the host runtime or
  # install a real prerequisite just to exercise startup and migration options.
  Invoke-Case '' 2 $false
  $provenance = Get-Content -LiteralPath (Join-Path $repo 'tools/windows-runtime-provenance.json') -Raw | ConvertFrom-Json
  $runtimeDirectory = Join-Path $fixture 'runtime'
  $runtimeKey = "HKCU:\$testKey\Runtime"
  New-Item -ItemType Directory -Path $runtimeDirectory -Force | Out-Null
  New-Item -Path $runtimeKey -Force | Out-Null
  New-ItemProperty -LiteralPath $runtimeKey -Name Installed -Value 1 -PropertyType DWord -Force | Out-Null
  New-ItemProperty -LiteralPath $runtimeKey -Name Version -Value ('v'+$provenance.minimumVersion) -PropertyType String -Force | Out-Null
  foreach ($dll in $provenance.requiredLibraries) { [IO.File]::WriteAllText((Join-Path $runtimeDirectory $dll), 'Synthetic DLL presence fixture') }
  Invoke-Case '' 0 $false
  Invoke-Case '/AUTOSTART=1' 0 $true
  if ((Get-ItemPropertyValue -LiteralPath "HKCU:\$testKey" -Name Autostart) -ne 1) { throw 'Startup preference was not saved' }
  Invoke-Case '' 0 $true
  Invoke-Case '/AUTOSTART=0' 0 $false
  Invoke-Case '' 0 $false
  Invoke-Case '/AUTOSTART=invalid' 2 $false
  Invoke-Case '/AUTOSTART=1' 0 $true
  $uninstallArgs = '/S "_?=' + (Join-Path $fixture 'installed') + '"'
  $uninstall = Start-Process -FilePath (Join-Path $fixture 'uninstall-check.exe') -ArgumentList $uninstallArgs -WindowStyle Hidden -Wait -PassThru
  if ($uninstall.ExitCode -ne 0 -or (Test-Path -LiteralPath (Join-Path $fixture 'startup/CosmoCode.lnk'))) { throw 'Uninstall did not remove the owned shortcut' }
  if (Get-ItemProperty -LiteralPath "HKCU:\$testKey" -Name Autostart -ErrorAction SilentlyContinue) { throw 'Uninstall retained its startup preference' }
  Add-Type -AssemblyName System.Drawing
  if (!('CosmoCodeInstallerIcons' -as [type])) {
    Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class CosmoCodeInstallerIcons {
  [DllImport("shell32.dll", CharSet=CharSet.Unicode)] public static extern uint ExtractIconEx(string path, int index, out IntPtr large, out IntPtr small, uint count);
  [DllImport("user32.dll")] public static extern bool DestroyIcon(IntPtr icon);
}
'@
  }
  function Read-Icon([string]$File) {
    $large = [IntPtr]::Zero; $small = [IntPtr]::Zero
    if ([CosmoCodeInstallerIcons]::ExtractIconEx($File, 0, [ref]$large, [ref]$small, 1) -eq 0) { throw "No icon: $File" }
    try { return [Drawing.Icon]::FromHandle($large).ToBitmap() }
    finally {
      if ($large -ne [IntPtr]::Zero) { [void][CosmoCodeInstallerIcons]::DestroyIcon($large) }
      if ($small -ne [IntPtr]::Zero) { [void][CosmoCodeInstallerIcons]::DestroyIcon($small) }
    }
  }
  $expected = Read-Icon (Join-Path $repo 'src-tauri/icons/icon.ico')
  $version = (Get-Content -LiteralPath (Join-Path $repo 'src-tauri/tauri.conf.json') -Raw | ConvertFrom-Json).version
  $packagedInstaller = Join-Path $repo "src-tauri/target/release/bundle/nsis/CosmoCode_${version}_x64-setup.exe"
  if (!(Test-Path -LiteralPath $packagedInstaller)) { throw 'Bundle the release installer before checking its icon' }
  foreach ($executable in @('check.exe', 'uninstall-check.exe', $packagedInstaller)) {
    $iconPath = if ([IO.Path]::IsPathRooted($executable)) { $executable } else { Join-Path $fixture $executable }
    $icon = Read-Icon $iconPath
    try {
      if ($icon.Width -ne $expected.Width -or $icon.Height -ne $expected.Height) { throw "Unexpected icon dimensions: $executable" }
      for ($x=0; $x -lt $icon.Width; $x++) { for ($y=0; $y -lt $icon.Height; $y++) {
        if ($icon.GetPixel($x,$y).ToArgb() -ne $expected.GetPixel($x,$y).ToArgb()) { throw "Unexpected icon pixels: $executable" }
      } }
    } finally { $icon.Dispose() }
  }
  $expected.Dispose()
  Write-Output 'PASS installer callbacks compile in English/Russian; fresh opt-out, opt-in, remembered choice, opt-out, invalid flag, uninstall cleanup and installer/uninstaller icons'
  Write-Output 'No real runtime, user startup folder, installed application, or real installer preferences were changed. Visible checkbox layout still requires manual installation review.'
} finally {
  if (Test-Path -LiteralPath "HKCU:\$testKey") { Remove-Item -LiteralPath "HKCU:\$testKey" -Recurse -Force }
}
