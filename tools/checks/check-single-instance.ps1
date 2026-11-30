param([Parameter(Mandatory=$true)][string]$Executable,[switch]$KeepRunning)
$ErrorActionPreference='Stop'
$exePath=(Resolve-Path -LiteralPath $Executable).Path
if ([IO.Path]::GetFileName($exePath) -ne 'CosmoCode.exe') { throw 'Expected CosmoCode.exe' }
if (Get-Process CosmoCode -ErrorAction SilentlyContinue) { throw 'Close existing CosmoCode instances before this interactive check.' }
$reportDir=Join-Path $PSScriptRoot '../tests/.sounds-runtime'
[IO.Directory]::CreateDirectory($reportDir) | Out-Null
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class CosmoInstanceCheck {
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr hwnd, uint message, IntPtr wParam, IntPtr lParam);
}
'@
function Start-TestApp([string]$name,[string[]]$launchArgs=@()) {
    $launch=@{FilePath=$exePath;PassThru=$true;WindowStyle='Hidden';RedirectStandardError=(Join-Path $reportDir "$name.stderr.log");RedirectStandardOutput=(Join-Path $reportDir "$name.stdout.log")}
    if($launchArgs.Count){$launch.ArgumentList=$launchArgs}
    Start-Process @launch
}
function Wait-AppWindow($process) {
    for($attempt=0;$attempt -lt 400;$attempt++) {
        $process.Refresh()
        if($process.HasExited){throw "App exited early: $($process.ExitCode)"}
        if($process.MainWindowTitle -eq 'CosmoCode'){return $process.MainWindowHandle}
        Start-Sleep -Milliseconds 100
    }
    throw 'Main window did not appear'
}
# Simulate a genuine external profile lock without editing any profile data.
$lockPath=Join-Path $env:LOCALAPPDATA 'CosmoCode/profile.lock'
$profileLock=[IO.File]::Open($lockPath,[IO.FileMode]::Open,[IO.FileAccess]::ReadWrite,[IO.FileShare]::ReadWrite)
try {
    $profileLock.Lock(0,1)
    $blocked=Start-TestApp 'single-instance-locked'
    $blockedWindow=Wait-AppWindow $blocked
    Start-Sleep -Milliseconds 750
    if(![CosmoInstanceCheck]::PostMessage($blockedWindow,0x10,[IntPtr]::Zero,[IntPtr]::Zero)){throw 'Could not close startup-error window'}
    if(!$blocked.WaitForExit(5000)){throw 'Startup-error window failed to exit'}
} finally {$profileLock.Dispose()}
Write-Output 'PASS: startup-error window exits when closed'
$primary=Start-TestApp 'single-instance-primary'
$primaryWindow=Wait-AppWindow $primary
Start-Sleep -Milliseconds 1500
$probe=[IO.File]::Open($lockPath,[IO.FileMode]::Open,[IO.FileAccess]::ReadWrite,[IO.FileShare]::ReadWrite)
try {
    $held=$false
    try {$probe.Lock(0,1);$probe.Unlock(0,1)} catch [IO.IOException] {$held=$true}
    if(!$held){throw 'Primary app did not acquire the profile lock'}
} finally {$probe.Dispose()}
Write-Output 'PASS: primary app owns profile lock'
# Healthy close must hide the window, then a repeated launch must restore it.
if(![CosmoInstanceCheck]::PostMessage($primaryWindow,0x10,[IntPtr]::Zero,[IntPtr]::Zero)){throw 'Could not hide primary window'}
Start-Sleep -Milliseconds 500
$primary.Refresh()
if($primary.HasExited){throw 'Healthy primary exited instead of hiding to tray'}
if([CosmoInstanceCheck]::IsWindowVisible($primaryWindow)){throw 'Primary window did not hide'}
for($index=0;$index -lt 4;$index++) {
    $launchArgs=if($index -eq 3){@('--cosmocode-notification-activated')}else{@()}
    $secondary=Start-TestApp "single-instance-repeat-$index" $launchArgs
    if(!$secondary.WaitForExit(12000)){throw 'Repeated launch left a second running process'}
    if($null -ne $secondary.ExitCode -and $secondary.ExitCode -ne 0){throw "Repeated launch failed: $($secondary.ExitCode)"}
}
$primary.Refresh()
$running=@(Get-Process CosmoCode -ErrorAction Stop)
if($running.Count -ne 1 -or $running[0].Id -ne $primary.Id){throw 'Unexpected number of app processes'}
if(![CosmoInstanceCheck]::IsWindowVisible($primaryWindow)){throw 'Repeated launch did not restore primary window'}
Write-Output 'PASS: four repeat launches exit, restore primary window, leave one process'
@{passed=$true;primaryPid=$primary.Id;repeatedLaunches=4;profileLockHeld=$held;startupErrorClose=$true;windowRestored=$true;executable=$exePath} | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $reportDir 'single-instance-results.json')
if(!$KeepRunning){Stop-Process -Id $primary.Id -ErrorAction Stop}
