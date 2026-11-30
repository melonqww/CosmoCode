# Refresh the reviewed, pinned file manifests. Run deliberately when reviewing a new version.
$ErrorActionPreference = 'Stop'
$catalogPath = Join-Path $PSScriptRoot 'skill-catalog.json'
$catalog = Get-Content -LiteralPath $catalogPath -Raw | ConvertFrom-Json
$fixtures = Join-Path (Split-Path $PSScriptRoot) 'tests/.skills-fixtures'
$trees = @{}
function Get-GitBlobHash([string]$Path) {
    $bytes = [IO.File]::ReadAllBytes($Path)
    $header = [Text.Encoding]::UTF8.GetBytes("blob $($bytes.Length)`0")
    [Convert]::ToHexString([Security.Cryptography.SHA1]::HashData([byte[]]($header + $bytes))).ToLowerInvariant()
}
foreach ($skill in $catalog) {
    Write-Output "Verifying $($skill.id)"
    $treeKey = $skill.repository + '/' + $skill.revision
    if (-not $trees.ContainsKey($treeKey)) { $trees[$treeKey] = Invoke-RestMethod -Uri "https://api.github.com/repos/$($skill.repository)/git/trees/$($skill.revision)?recursive=1" -TimeoutSec 30 }
    $tree = $trees[$treeKey]
    if ($tree.truncated) { throw 'Incomplete GitHub tree' }
    $prefix = $skill.folder + '/'
    $entries = @($tree.tree | Where-Object { $_.type -eq 'blob' -and $_.path.StartsWith($prefix) })
    if ($skill.licenseSource -eq 'LICENSE') { $entries += $tree.tree | Where-Object { $_.path -eq 'LICENSE' } }
    $files = @()
    foreach ($entry in $entries) {
        $relative = if ($entry.path.StartsWith($prefix)) { $entry.path.Substring($prefix.Length) } else { $entry.path }
        # Reviewed text resources include upstream examples/evals/scripts. They are preserved,
        # never executed by the downloader. New binary formats require a separate review.
        if ($relative -notmatch '\.(md|txt|json|ts|sh|py|xml|html|js|cjs)$' -and $relative -ne 'LICENSE') { throw "Review unexpected resource: $relative" }
        $destination = Join-Path (Join-Path $fixtures $skill.id) $relative
        New-Item -ItemType Directory -Path (Split-Path $destination) -Force | Out-Null
        if (-not (Test-Path -LiteralPath $destination) -or (Get-GitBlobHash $destination) -ne $entry.sha) {
            Invoke-WebRequest -Uri "https://raw.githubusercontent.com/$($skill.repository)/$($skill.revision)/$($entry.path)" -OutFile $destination -TimeoutSec 60 -MaximumRetryCount 2 -RetryIntervalSec 1
        }
        if ((Get-GitBlobHash $destination) -ne $entry.sha) { throw "GitHub tree hash mismatch: $($entry.path)" }
        $files += [ordered]@{ path = $relative; source = $entry.path; bytes = (Get-Item -LiteralPath $destination).Length; sha256 = (Get-FileHash -LiteralPath $destination -Algorithm SHA256).Hash.ToLowerInvariant() }
    }
    if (-not ($files | Where-Object { $_.path -eq 'SKILL.md' }) -or -not ($files | Where-Object { $_.path -eq $skill.licenseSource.Split('/')[-1] })) { throw 'Missing instructions or license' }
    $skill.files = $files
}
$catalog | ConvertTo-Json -Depth 12 | Set-Content -LiteralPath $catalogPath -Encoding utf8NoBOM
