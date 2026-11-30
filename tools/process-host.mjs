// A separate host is assigned to a native Windows Job before it may launch the
// shell. Closing that Job stops the entire tree, even after a shell has exited.
import { spawn } from 'node:child_process';
import path from 'node:path';
let child;
process.on('message', message => {
    if (message.action === 'run' && !child) {
        const script = "[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); $ErrorActionPreference = 'Stop'; $LASTEXITCODE = 0;\ntry {\n. {\n" + message.command + "\n}\n$cosmoSucceeded = $?; $cosmoExitCode = $LASTEXITCODE; if ($cosmoExitCode -ne 0) { exit $cosmoExitCode }; if (-not $cosmoSucceeded) { exit 1 }; exit 0;\n} catch { [Console]::Error.WriteLine($_.ToString()); exit 1; }";
        const shell = process.platform === 'win32' ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe') : '/bin/sh';
        const args = process.platform === 'win32' ? ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')] : ['-c', message.command];
        child = spawn(shell, args, { cwd: message.cwd, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
        child.stdin.on('error', () => { });
        child.stdout.pipe(process.stdout);
        child.stderr.pipe(process.stderr);
        child.once('error', error => process.send?.({ error: error.message, exitCode: -1 }));
        child.once('close', (exitCode, signal) => process.stdout.write('', () => process.stderr.write('', () => process.send?.({ exitCode, signal }))));
    }
    else if (message.action === 'write' && child) {
        const ack = error => process.send?.({ writeId: message.writeId, error: error?.message ?? null });
        if (!child.stdin.writable)
            ack(Error('stdin закрыт.'));
        else if (message.end)
            child.stdin.end(message.data ?? '', ack);
        else
            child.stdin.write(message.data ?? '', ack);
    }
});
process.on('disconnect', () => { child?.kill(); process.exit(0); });
