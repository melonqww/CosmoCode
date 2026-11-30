import { createReadStream } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFile, writeFile, mkdir, realpath, lstat, readlink, open } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
const execute = promisify(execFile);
async function git(root, args, options = {}) {
    try {
        return (await execute('git', ['--no-pager', ...args], { cwd: root, windowsHide: true, timeout: 90000, maxBuffer: 16 * 1024 * 1024, encoding: 'utf8', env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' }, ...options })).stdout;
    }
    catch (e) {
        const error = Error(e.code === 'ENOENT' ? 'Git не установлен или недоступен в PATH.' : String(e.stderr || e.message).slice(0, 3000));
        error.missingRepository = /fatal: not a git repository/i.test(String(e.stderr));
        throw error;
    }
}
export function githubUrl(value) {
    if (typeof value !== 'string')
        throw Error('Укажите ссылку на репозиторий GitHub.');
    const match = value.trim().match(/^(?:https:\/\/github\.com\/|git@github\.com:)([A-Za-z0-9][A-Za-z0-9-]*)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/);
    if (!match || ['.', '..'].includes(match[2]))
        throw Error('Нужна ссылка https://github.com/owner/repository без пароля, токена и дополнительных параметров.');
    return (value.trim().startsWith('git@') ? 'git@github.com:' : 'https://github.com/') + match[1] + '/' + match[2] + '.git';
}
async function repository(root) {
    root = await realpath(root);
    const top = await git(root, ['rev-parse', '--show-toplevel']);
    if ((await realpath(top.trim())).toLowerCase() !== root.toLowerCase())
        throw Error('Выберите корневую папку Git-репозитория, чтобы не включить соседние файлы.');
    return root;
}
async function head(root) { return (await git(root, ['rev-parse', '--verify', 'HEAD']).catch(() => '')).trim(); }
async function branch(root) { const value = (await git(root, ['symbolic-ref', '--quiet', '--short', 'HEAD']).catch(() => '')).trim(); if (!value)
    throw Error('Выберите ветку: detached HEAD не поддерживается.'); return value; }
async function folder(root) { const dir = (await git(root, ['rev-parse', '--absolute-git-dir'])).trim(); const result = path.join(dir, 'cosmocode'); await mkdir(result, { recursive: true }); return result; }
function filesFromStatus(raw) { const fields = raw.split('\0'), files = []; for (let i = 0; i < fields.length; i++) {
    if (!fields[i])
        continue;
    const code = fields[i].slice(0, 2), file = fields[i].slice(3);
    const old = /R|C/.test(code) ? fields[++i] : undefined;
    files.push({ path: file, status: code, ...(old ? { oldPath: old } : {}) });
} return files; }
async function snapshot(root, withFingerprint = true) {
    const raw = await git(root, ['status', '--porcelain=v1', '-z', '--untracked-files=all']);
    const files = filesFromStatus(raw);
    if (withFingerprint && files.some(f => /U|AA|DD/.test(f.status)))
        throw Error('Сначала разрешите конфликты Git.');
    if (!withFingerprint)
        return { files };
    const hash = createHash('sha256').update(await head(root)).update(raw);
    hash.update(await git(root, ['diff', '--binary', '--no-ext-diff']));
    hash.update(await git(root, ['diff', '--cached', '--binary', '--no-ext-diff']));
    for (const f of files.filter(f => f.status === '??')) {
        const file = path.resolve(root, f.path);
        const rel = path.relative(root, file);
        if (rel.startsWith('..') || path.isAbsolute(rel))
            throw Error('Некорректный путь Git.');
        hash.update(f.path);
        if ((await lstat(file)).isSymbolicLink())
            hash.update(await readlink(file));
        else
            for await (const chunk of createReadStream(file))
                hash.update(chunk);
    }
    return { files, fingerprint: hash.digest('hex') };
}
async function audit(root, event) { const dir = await folder(root); const handle = await open(path.join(dir, 'actions.jsonl'), 'a'); try {
    await handle.writeFile(JSON.stringify({ id: randomUUID(), at: Date.now(), ...event }) + '\n');
}
finally {
    await handle.close();
} }
async function history(root) { const dir = await folder(root); const text = await readFile(path.join(dir, 'actions.jsonl'), 'utf8').catch(() => ''); return text.trim().split('\n').filter(Boolean).slice(-200).flatMap(line => { try {
    return [JSON.parse(line)];
}
catch {
    return [];
} }).reverse(); }
async function commits(root, range) { const raw = await git(root, ['log', '-30', '--format=%H%x00%s%x00%an%x00%aI', ...(range ? [range] : [])]).catch(() => ''); return raw.trim().split('\n').filter(Boolean).map(line => { const [hash, subject, author, date] = line.split('\0'); return { hash, subject, author, date }; }); }
async function remoteHead(root, url, name) { const raw = await git(root, ['ls-remote', '--heads', '--refs', '--', url, 'refs/heads/' + name]); return raw.split(/\s/)[0] || ''; }
async function savePreview(root, record) { const id = randomUUID(); await writeFile(path.join(await folder(root), id + '.json'), JSON.stringify({ ...record, at: Date.now() }), { flag: 'wx' }); return id; }
async function preview(root, id, kind) { if (typeof id !== 'string' || !/^[-0-9a-f]{36}$/.test(id))
    throw Error('Сначала обновите предварительный просмотр.'); const record = JSON.parse(await readFile(path.join(await folder(root), id + '.json'), 'utf8')); if (record.kind !== kind || Date.now() - record.at > 15 * 60000)
    throw Error('Предварительный просмотр устарел. Обновите его.'); return record; }
export async function projectGit(input) {
    const root = await realpath(input.root);
    const op = input.operation;
    if (op === 'status') {
        try {
            await git(root, ['--version']);
        }
        catch (e) {
            return { repository: false, gitAvailable: false, error: e.message };
        }
        try {
            await repository(root);
        }
        catch (e) {
            return { repository: false, canInitialize: e.missingRepository === true, ...(e.missingRepository ? {} : { error: e.message }) };
        }
        let remote = '';
        try {
            const saved = JSON.parse(await readFile(path.join(await folder(root), 'remote.json'), 'utf8'));
            remote = githubUrl(saved.url);
        }
        catch {
            try {
                remote = githubUrl((await git(root, ['config', '--get', 'remote.origin.url'])).trim());
            }
            catch { }
        }
        const state = await snapshot(root, false);
        return { ...state, files: state.files.slice(0, 200), fileCount: state.files.length, repository: true, branch: await branch(root).catch(() => ''), head: await head(root), remote, commits: await commits(root), actions: await history(root) };
    }
    if (op === 'init') {
        try {
            await repository(root);
            return projectGit({ ...input, operation: 'status' });
        }
        catch (e) {
            if (!e.missingRepository)
                throw e;
        }
        await git(root, ['init']);
        await repository(root);
        return projectGit({ ...input, operation: 'status' });
    }
    await repository(root);
    if (op === 'preview_commit') {
        const state = await snapshot(root);
        if (!state.files.length)
            throw Error('Нет изменений для коммита.');
        const id = await savePreview(root, { kind: 'commit', ...state, head: await head(root) });
        return { ...state, files: state.files.slice(0, 200), fileCount: state.files.length, previewId: id };
    }
    if (op === 'commit') {
        if (typeof input.message !== 'string' || !input.message.trim() || input.message.length > 2000)
            throw Error('Введите сообщение коммита: до 2000 символов.');
        const before = await preview(root, input.previewId, 'commit');
        if (input.fingerprint !== before.fingerprint || (await snapshot(root)).fingerprint !== before.fingerprint)
            throw Error('Файлы изменились после просмотра. Обновите состав коммита.');
        const selected = Array.isArray(input.paths) ? [...new Set(input.paths.filter(p => typeof p === 'string' && p.trim()))] : null;
        if (selected) {
            if (!selected.length)
                throw Error('Выберите хотя бы один файл для коммита.');
            const allowed = new Set(before.files.map(f => f.path));
            for (const filePath of selected) {
                if (!allowed.has(filePath))
                    throw Error('Выбранный файл отсутствует в составе коммита: ' + filePath);
            }
            await git(root, ['add', '--', ...selected]);
            await git(root, ['commit', '--only', '--message', input.message, '--', ...selected]);
        }
        else {
            await git(root, ['add', '--all', '--', '.']);
            // Full commit is explicit: include tracked changes/deletions and untracked,
            // respect .gitignore; on hook/identity failure leave the staged changes available.
            await git(root, ['commit', '--message', input.message]);
        }
        const hash = await head(root);
        await audit(root, { kind: 'commit', actor: 'user', hash, message: input.message, count: selected?.length ?? before.files.length });
        return { hash, verified: true };
    }
    if (op === 'preview_push') {
        const url = githubUrl(input.url), name = await branch(root), local = await head(root);
        if (!local)
            throw Error('Сначала создайте коммит.');
        const remote = await remoteHead(root, url, name);
        if (remote) {
            await git(root, ['fetch', '--no-tags', '--no-write-fetch-head', '--', url, 'refs/heads/' + name]);
            try {
                await git(root, ['merge-base', '--is-ancestor', remote, local]);
            }
            catch {
                throw Error('Истории разошлись или удалённая ветка впереди. Сначала синхронизируйте репозиторий. Force push отключён.');
            }
        }
        const range = remote ? remote + '..' + local : local, count = Number((await git(root, ['rev-list', '--count', range])).trim());
        const list = await commits(root, range);
        await writeFile(path.join(await folder(root), 'remote.json'), JSON.stringify({ url }));
        const record = { kind: 'push', url, branch: name, head: local, remoteHead: remote, count, commits: list };
        return { ...record, previewId: await savePreview(root, record) };
    }
    if (op === 'push') {
        const p = await preview(root, input.previewId, 'push');
        if (githubUrl(input.url) !== p.url)
            throw Error('Адрес изменился после просмотра. Проверьте push заново.');
        if (await head(root) !== p.head || await branch(root) !== p.branch)
            throw Error('Ветка или коммиты изменились. Проверьте push заново.');
        if (await remoteHead(root, p.url, p.branch) !== p.remoteHead)
            throw Error('Удалённая ветка изменилась. Проверьте push заново.');
        let error;
        try {
            await git(root, ['-c', 'push.followTags=false', 'push', '--porcelain', '--', p.url, 'HEAD:refs/heads/' + p.branch]);
        }
        catch (e) {
            error = e;
        }
        let verified = false;
        try {
            verified = await remoteHead(root, p.url, p.branch) === p.head;
        }
        catch { }
        await audit(root, { kind: 'push', actor: 'user', hash: p.head, url: p.url, branch: p.branch, verified, count: p.count });
        if (!verified)
            throw Error(error?.message || 'Отправка не подтверждена. Проверьте удалённую ветку перед повтором.');
        return { verified: true, hash: p.head, url: p.url, branch: p.branch };
    }
    throw Error('Неизвестная операция Git.');
}
// Attribution is based on actual successful command effects, not author names.
export async function observeAgentGit(root, command, requestId, run) {
    if (!/\bgit(?:\.exe)?\s+(?:commit|push)\b/i.test(command))
        return run();
    let before;
    try {
        await repository(root);
        before = await head(root);
    }
    catch {
        return run();
    }
    const result = await run();
    if (result.exitCode !== 0)
        return result;
    try {
        const after = await head(root), entry = (await git(root, ['reflog', '-1', '--format=%gs'])).trim();
        if (after !== before && /^commit(?:\s|:|\()/i.test(entry))
            await audit(root, { kind: 'commit', actor: 'agent', requestId, hash: after });
        // Attribute only an unambiguous successful Git command, without another network
        // request: bookkeeping must not delay, cancel or repeat the actual push.
        const pushed = command.trim().match(/^git(?:\.exe)?\s+push(?:\s+(?:-u|--set-upstream))?(?:\s+([A-Za-z0-9_][A-Za-z0-9_.-]*))?(?:\s+([A-Za-z0-9_][A-Za-z0-9._/-]*))?\s*$/i);
        if (pushed) {
            const name = pushed[2] ?? await branch(root), remote = pushed[1] ?? ((await git(root, ['config', '--get', 'branch.' + name + '.remote']).catch(() => '')).trim() || 'origin');
            const url = githubUrl((await git(root, ['config', '--get', 'remote.' + remote + '.url'])).trim());
            const hash = (await git(root, ['rev-parse', '--verify', 'refs/heads/' + name])).trim();
            await audit(root, { kind: 'push', actor: 'agent', requestId, hash, url, branch: name, verified: true, verification: 'successful_git_command' });
        }
    }
    catch { /* An audit failure must never retry or change a successful command. */ }
    return result;
}
