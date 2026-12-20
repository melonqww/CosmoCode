import path from 'node:path';

// OS policy belongs here; callers retain resource roots, approval and process ownership.
export function runtimePlatform(platform = process.platform, systemRoot = process.env.SystemRoot || 'C:\\Windows') {
    const windows = platform === 'win32';
    if (!windows && !['linux', 'darwin'].includes(platform)) throw Error('Unsupported desktop platform: ' + platform);
    return {
        windows,
        nodeName: windows ? 'node.exe' : 'node',
        ripgrepName: windows ? 'rg.exe' : 'rg',
        shell: windows ? path.win32.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe') : '/bin/sh',
        archive: windows ? path.win32.join(systemRoot, 'System32', 'tar.exe') : '/usr/bin/tar',
        nativeOcr: windows,
        managedPython: windows,
    };
}

export function shellInvocation(command, platform = runtimePlatform()) {
    if (!platform.windows) return { file: platform.shell, args: ['-c', command] };
    const script = "[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); $ErrorActionPreference = 'Stop'; $LASTEXITCODE = 0;\ntry {\n. {\n" + command + "\n}\n$cosmoSucceeded = $?; $cosmoExitCode = $LASTEXITCODE;\nif ($cosmoExitCode -ne 0) { exit $cosmoExitCode }; if (-not $cosmoSucceeded) { exit 1 }; exit 0;\n} catch { [Console]::Error.WriteLine($_.ToString()); exit 1; }";
    return { file: platform.shell, args: ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')] };
}

export function archiveExecutable(platform = runtimePlatform()) { return platform.archive; }

export function ocrInvocation(imagePath, resourceDir, platform = runtimePlatform()) {
    if (!platform.nativeOcr) throw Error('Native image OCR is unavailable on this platform. Text extraction and image inspection remain available.');
    return { file: platform.shell, args: ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(resourceDir, 'windows-ocr.ps1'), '-ImagePath', imagePath] };
}

export function requireManagedPython(platform = runtimePlatform()) {
    if (!platform.managedPython) throw Error('The pinned managed Python runtime is currently available on Windows only.');
}
