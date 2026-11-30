# Type-check the complete native skill module against existing compiled dependencies.
# This does not link an executable and is not a substitute for cargo test / tauri build.
$ErrorActionPreference = 'Stop'
$workspace = Split-Path $PSScriptRoot
Push-Location $workspace
$previousPackage = $env:CARGO_PKG_NAME
$previousManifest = $env:CARGO_MANIFEST_DIR
try {
    $env:CARGO_PKG_NAME = 'cosmocode'
    $env:CARGO_MANIFEST_DIR = Join-Path $workspace 'src-tauri'
    $output = Join-Path $workspace 'tests/.skills-runtime'
    New-Item -ItemType Directory -Path $output -Force | Out-Null
    $module = (Join-Path $workspace 'src-tauri/src/skills.rs').Replace('\','/')
    $storageModule = (Join-Path $workspace 'src-tauri/src/storage.rs').Replace('\','/')
    $harness = Join-Path $output 'native-check.rs'
    ('#[path="'+$storageModule+'"] pub mod storage; #[path="'+$module+'"] pub mod skills; pub fn registration() -> tauri::Builder<tauri::Wry> { tauri::Builder::default().manage(skills::SkillsState::default()).invoke_handler(tauri::generate_handler![skills::skills_list,skills::skills_availability,skills::skills_install,skills::skills_cancel,skills::skills_remove,skills::skills_read]) }') | Set-Content -LiteralPath $harness -Encoding utf8NoBOM
    $arguments = @('--edition=2021','--crate-type=lib','--emit=metadata',$harness,'-L','dependency=src-tauri/target/debug/deps','-o',(Join-Path $output 'native.rmeta'))
    foreach ($dependency in @('tauri','serde','serde_json','sha2','reqwest','tokio','rusqlite','tauri_plugin_opener')) {
        $library = Get-ChildItem -LiteralPath 'src-tauri/target/debug/deps' -Filter ('lib'+$dependency+'-*.rlib') | Sort-Object LastWriteTime -Descending | Select-Object -First 1
        if (-not $library) { throw "Missing compiled dependency: $dependency" }
        $arguments += @('--extern',($dependency+'='+$library.FullName))
    }
    & rustc @arguments
    if ($LASTEXITCODE -ne 0) { throw 'Native skill type-check failed' }
    $arguments += @('--test')
    & rustc @arguments
    if ($LASTEXITCODE -ne 0) { throw 'Native skill test type-check failed' }
    Write-Output 'PASS native skill module and test type-check (no executable linked)'
} finally {
    $env:CARGO_PKG_NAME = $previousPackage
    $env:CARGO_MANIFEST_DIR = $previousManifest
    Pop-Location
}
