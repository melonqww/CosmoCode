# Run genuine AppContainer integration tests with a standard Windows identity.
# Hosted Windows runners run as admin; never relax the production token checks.
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$root = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$manifestDir = Join-Path $root 'src-tauri'
$manifest = Join-Path $manifestDir 'Cargo.toml'
$tests = @(
    'test_environment::tests::native_run_scope_quota_and_manual_deletion'
    'test_environment_runner::tests::genuine_windows_limits_and_stop'
    'test_environment_runner::tests::genuine_windows_worker'
    'test_environment_runner::tests::typed_node_tests_and_python_os_scope'
)
$cargoArgs = @('test', '--locked', '--manifest-path', $manifest, '--offline', '--lib')
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$admin = [Security.Principal.WindowsPrincipal]::new($identity).IsInRole(
    [Security.Principal.WindowsBuiltInRole]::Administrator
)
if (-not $admin) {
    & cargo @cargoArgs
    exit $LASTEXITCODE
}

# Never create accounts or change ACLs on a developer's machine or self-hosted runner.
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or $env:RUNNER_OS -ne 'Windows') {
    throw 'Run the native sandbox tests in a standard (non-administrator) Windows session.'
}

# Obtain the exact freshly built libtest executable, not a stale target directory glob.
$messages = & cargo @cargoArgs --no-run --message-format=json
if ($LASTEXITCODE -ne 0) { throw 'Rust test compilation failed.' }
$artifacts = @($messages | ForEach-Object { $_ | ConvertFrom-Json } | Where-Object {
    $_.reason -eq 'compiler-artifact' -and $_.executable -and $_.profile.test -and $_.target.name -eq 'cosmocode_lib'
})
if ($artifacts.Count -ne 1) { throw 'Expected exactly one library test executable.' }
$exe = (Resolve-Path -LiteralPath $artifacts[0].executable).Path

# Check every partitioned name really exists. Zero-test runs must not turn green.
$list = & $exe --list
if ($LASTEXITCODE -ne 0) { throw 'Unable to list library tests.' }
foreach ($test in $tests) {
    if (@($list | Where-Object { $_ -eq ($test + ': test') }).Count -ne 1) {
        throw "Required native test missing: $test"
    }
}

# The remaining tests keep their normal Cargo runner; the four compartment tests
# run below under a genuine standard account, not ignored or mocked.
$filters = @()
foreach ($test in $tests) { $filters += @('--skip', $test) }
& cargo @cargoArgs -- @filters
if ($LASTEXITCODE -ne 0) { throw 'Rust library tests failed.' }

$name = 'CosmoTest' + [Guid]::NewGuid().ToString('N').Substring(0, 10)
$password = [Guid]::NewGuid().ToString('N') + 'aA1!'
$secret = ConvertTo-SecureString $password -AsPlainText -Force
$password = $null
$scratch = Join-Path $env:RUNNER_TEMP $name
$account = $null
$granted = @()
$log = Join-Path $scratch 'native-tests.log'
try {
    $account = New-LocalUser -Name $name -Password $secret -Description 'Disposable CosmoCode CI test identity'
    $usersSid = [Security.Principal.SecurityIdentifier]::new('S-1-5-32-545')
    $member = @(Get-LocalGroupMember -SID $usersSid | Where-Object { $_.SID -eq $account.SID })
    if ($member.Count -eq 0) { Add-LocalGroupMember -SID $usersSid -Member $account }
    New-Item -ItemType Directory -Path $scratch | Out-Null
    $sid = '*' + $account.SID.Value
    # Read/execute only for the compiled test and the bundled Node fixture.
    foreach ($file in @($exe, (Join-Path $manifestDir 'resources/adapters/node.exe'))) {
        $path = (Resolve-Path -LiteralPath $file).Path
        & icacls $path /grant ($sid + ':(RX)') | Out-Null
        if ($LASTEXITCODE -ne 0) { throw "Failed to grant test fixture read access: $path" }
        $granted += $path
    }
    & icacls $scratch /grant ($sid + ':(OI)(CI)(M)') | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'Failed to grant private test scratch access.' }

    # The child gets machine environment only, a loaded user profile, and private
    # temporary files. The test host itself verifies its real Windows token.
    $child = Join-Path $scratch 'run-native.ps1'
    $config = Join-Path $scratch 'tests.json'
    @{ executable = $exe; tests = $tests; sid = $account.SID.Value; log = $log } |
        ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $config -Encoding utf8
    @'
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$c = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'tests.json') -Raw | ConvertFrom-Json
try {
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    if ($identity.User.Value -ne $c.sid -or [Security.Principal.WindowsPrincipal]::new($identity).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
        throw 'Native tests must run as the dedicated standard account.'
    }
    $env:USERPROFILE = [Environment]::GetFolderPath([Environment+SpecialFolder]::UserProfile)
    $env:LOCALAPPDATA = [Environment]::GetFolderPath([Environment+SpecialFolder]::LocalApplicationData)
    $env:APPDATA = [Environment]::GetFolderPath([Environment+SpecialFolder]::ApplicationData)
    if (-not $env:USERPROFILE -or -not $env:LOCALAPPDATA -or -not $env:APPDATA) {
        throw 'The dedicated Windows user profile was not loaded.'
    }
    $env:TEMP = $PSScriptRoot
    $env:TMP = $PSScriptRoot
    foreach ($name in $c.tests) {
        $result = & $c.executable --exact $name --nocapture 2>&1
        $code = $LASTEXITCODE
        $result | Out-File -LiteralPath $c.log -Append -Encoding utf8
        if ($code -ne 0 -or ($result -join "\n") -notmatch 'test result: ok\. 1 passed; 0 failed;') {
            throw "Native test failed or did not execute: $name"
        }
    }
    exit 0
} catch {
    $_ | Out-File -LiteralPath $c.log -Append -Encoding utf8
    exit 1
}
'@ | Set-Content -LiteralPath $child -Encoding utf8
    $credential = [PSCredential]::new("$env:COMPUTERNAME\$name", $secret)
    $startArgs = @{
        FilePath = Join-Path $PSHOME 'pwsh.exe'
        Credential = $credential
        LoadUserProfile = $true
        UseNewEnvironment = $true
        WindowStyle = 'Hidden'
        WorkingDirectory = $scratch
        ArgumentList = @('-NoLogo', '-NoProfile', '-NonInteractive', '-File', ('"' + $child + '"'))
        Wait = $true
        PassThru = $true
    }
    $process = Start-Process @startArgs
    if (Test-Path -LiteralPath $log) { Get-Content -LiteralPath $log }
    if ($process.ExitCode -ne 0 -or -not (Test-Path -LiteralPath $log)) {
        throw "Standard-user AppContainer tests failed (exit $($process.ExitCode))."
    }
    $passed = @(Select-String -LiteralPath $log -Pattern 'test result: ok\. 1 passed; 0 failed;').Count
    if ($passed -ne $tests.Count) { throw "Expected $($tests.Count) successful native test executions, got $passed." }
} finally {
    if ($null -ne $account) {
        foreach ($path in $granted) {
            & icacls $path /remove:g ('*' + $account.SID.Value) | Out-Null
            if ($LASTEXITCODE -ne 0) { Write-Warning "Unable to remove test fixture access: $path" }
        }
        Remove-LocalUser -SID $account.SID
    }
    # Scratch and logs stay on the ephemeral hosted VM for diagnostics.
}
