param(
  [string]$InstallDirectory = (Join-Path $env:LOCALAPPDATA 'CosmoCode'),
  [string]$Report = ''
)
$ErrorActionPreference='Stop'
$repo=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../..'))
$installed=[IO.Path]::GetFullPath($InstallDirectory).TrimEnd('\')
$configuration=Get-Content -LiteralPath (Join-Path $repo 'src-tauri/tauri.conf.json') -Raw|ConvertFrom-Json
$version=$configuration.version
$expectedExe=Join-Path $repo 'src-tauri/target/release/CosmoCode.exe'
$actualExe=Join-Path $installed 'CosmoCode.exe'
# Tauri restores UNK in the build-tree EXE after bundling; NSIS contains NSS.
# Normalize only that documented marker, then compare every byte by SHA-256.
$expectedBytes=[IO.File]::ReadAllBytes($expectedExe)
$marker=[Text.Encoding]::ASCII.GetBytes('__TAURI_BUNDLE_TYPE_VAR_UNK')
$offset=[Text.Encoding]::ASCII.GetString($expectedBytes).IndexOf('__TAURI_BUNDLE_TYPE_VAR_UNK',[StringComparison]::Ordinal)
if($offset -ge 0){[Text.Encoding]::ASCII.GetBytes('__TAURI_BUNDLE_TYPE_VAR_NSS').CopyTo($expectedBytes,$offset)}
$sha=[Security.Cryptography.SHA256]::Create()
try{$expectedHash=[BitConverter]::ToString($sha.ComputeHash($expectedBytes)).Replace('-','')}finally{$sha.Dispose()}
if($expectedHash -ne (Get-FileHash -LiteralPath $actualExe -Algorithm SHA256).Hash){throw 'Installed EXE does not match the current release build'}
if((Get-Item -LiteralPath $actualExe).VersionInfo.ProductVersion -ne $version){throw 'Installed EXE has the wrong version'}
$script=Get-Content -LiteralPath (Join-Path $repo 'src-tauri/target/release/nsis/x64/installer.nsi') -Raw
$files=[regex]::Matches($script,'(?m)^\s*File /a "/oname=([^"$]+)" "([^"$]+)"\s*$')
if($files.Count -lt 100){throw 'Installer resource manifest is missing'}
foreach($entry in $files){
  $target=[IO.Path]::GetFullPath((Join-Path $installed $entry.Groups[1].Value))
  if(!$target.StartsWith($installed+'\',[StringComparison]::OrdinalIgnoreCase)){throw 'Resource path leaves the installation directory'}
  $expected=(Get-FileHash -LiteralPath $entry.Groups[2].Value -Algorithm SHA256).Hash
  if((Get-FileHash -LiteralPath $target -Algorithm SHA256).Hash -ne $expected){throw "Installed resource differs: $($entry.Groups[1].Value)"}
}
$registration=Get-ItemProperty -LiteralPath 'HKCU:/Software/Microsoft/Windows/CurrentVersion/Uninstall/CosmoCode'
if($registration.DisplayVersion -ne $version -or $registration.Publisher -ne 'CosmoCode'){throw 'Wrong installed-app registration'}
if($registration.UninstallString.Trim('"') -ne (Join-Path $installed 'uninstall.exe')){throw 'Uninstall entry points to a different executable'}
if(!(Test-Path -LiteralPath (Join-Path $installed 'uninstall.exe'))){throw 'Uninstaller missing'}
$shell=New-Object -ComObject WScript.Shell
$shortcuts=0
try {
  foreach($folder in @([Environment]::GetFolderPath('Startup'),[Environment]::GetFolderPath('Programs'),[Environment]::GetFolderPath('DesktopDirectory'))){
    $shortcut=Join-Path $folder 'CosmoCode.lnk'
    if(!(Test-Path -LiteralPath $shortcut)){continue}
    $link=$shell.CreateShortcut($shortcut)
    try {if($link.TargetPath -ne $actualExe){throw "Shortcut points outside the installed app: $shortcut"};$shortcuts++}
    finally{[void][Runtime.InteropServices.Marshal]::ReleaseComObject($link)}
  }
} finally{[void][Runtime.InteropServices.Marshal]::ReleaseComObject($shell)}
$node=Join-Path $installed 'resources/adapters/node.exe'
$nodeVersion=& $node --version
if($LASTEXITCODE -ne 0 -or $nodeVersion -ne 'v24.13.1'){throw 'Packaged Node runtime failed'}
$rg=& (Join-Path $installed 'resources/adapters/rg.exe') --version
if($LASTEXITCODE -ne 0 -or $rg[0] -notlike 'ripgrep 15.2.0*'){throw 'Packaged file-search runtime failed'}
$whisper=& (Join-Path $installed 'resources/whisper/whisper-cli.exe') --help 2>&1
if($LASTEXITCODE -ne 0){throw 'Packaged voice executable or one of its DLLs failed to load'}
$canvasPath=Join-Path $installed 'resources/adapters/node_modules/@napi-rs/canvas'
$canvas=& $node -e 'const {createCanvas}=require(process.argv[1]);const b=createCanvas(1,1).toBuffer("image/png");if(b.length<20)process.exit(2);console.log("ok");' $canvasPath
if($LASTEXITCODE -ne 0 -or $canvas -ne 'ok'){throw 'Packaged graphics/PDF native module failed to load'}
$result=[ordered]@{ok=$true;version=$version;resourceFiles=$files.Count;matchingInstalledExe=$true;registration=$true;shortcuts=$shortcuts;node=$true;fileSearch=$true;voiceDlls=$true;nativeCanvas=$true}
if($Report){$result|ConvertTo-Json|Set-Content -LiteralPath $Report -Encoding utf8}
$result|ConvertTo-Json -Compress
