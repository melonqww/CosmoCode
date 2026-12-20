import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { runtimePlatform, shellInvocation, archiveExecutable, ocrInvocation, requireManagedPython } from '../platform.mjs';

const windows = runtimePlatform('win32', 'C:\\Windows');
assert.equal(windows.nodeName, 'node.exe'); assert.equal(windows.ripgrepName, 'rg.exe');
assert.equal(archiveExecutable(windows), 'C:\\Windows\\System32\\tar.exe');
for (const os of ['linux', 'darwin']) {
  const profile = runtimePlatform(os);
  assert.equal(profile.nodeName, 'node'); assert.equal(profile.ripgrepName, 'rg');
  assert.deepEqual(shellInvocation('echo fixture', profile), { file: '/bin/sh', args: ['-c', 'echo fixture'] });
  assert.equal(archiveExecutable(profile), '/usr/bin/tar');
  assert.throws(() => requireManagedPython(profile), /Windows only/);
  assert.throws(() => ocrInvocation('image.png', 'resources', profile), /unavailable/);
}
assert.throws(() => runtimePlatform('unknown'), /Unsupported/);
console.log('PASS named platform profiles select shell/archive/runtime names and reject unsupported backends');

const text = 'Write-Output "space & кириллица"; exit 7';
const invocation = shellInvocation(text, windows);
assert.equal(invocation.file, windows.shell);
assert.deepEqual(invocation.args.slice(0, 4), ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand']);
const decoded = Buffer.from(invocation.args[4], 'base64').toString('utf16le');
assert(decoded.includes(text)); assert(decoded.includes("$ErrorActionPreference = 'Stop'"));
assert(decoded.includes('if ($cosmoExitCode -ne 0) { exit $cosmoExitCode }'));
const imagePath = 'C:\\Project with spaces\\изображение.png';
const ocr = ocrInvocation(imagePath, 'resources with spaces', windows);
assert.equal(ocr.args.at(-1), imagePath); assert.equal(ocr.args.at(-2), '-ImagePath');
assert.equal(ocr.args[3], '-File'); assert(ocr.args[4].endsWith('windows-ocr.ps1'));
console.log('PASS Windows commands preserve literal arguments and propagate command failure semantics');

const actual = shellInvocation(process.platform === 'win32'
  ? "[Console]::Write('PLATFORM_MODULE_OK'); exit 7" : "printf PLATFORM_MODULE_OK; exit 7");
await assert.rejects(promisify(execFile)(actual.file, actual.args, { windowsHide: true, timeout: 15000, encoding: 'utf8' }), error => {
  assert.equal(error.code, 7); assert.equal(error.stdout, 'PLATFORM_MODULE_OK'); return true;
});
console.log('PASS the current OS shell actually returns output and its nonzero exit code');
