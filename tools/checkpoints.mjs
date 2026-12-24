import { readFile, writeFile, open, mkdir, rename, lstat, readdir, realpath, unlink, rmdir } from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { diffLines } from 'diff';
const OMIT = new Set(['.git', 'node_modules', 'target', 'dist', '.next', '.venv', 'venv', '__pycache__']);
const MAX_BYTES = 64 * 1024 * 1024;
const MAX_FILES = 12000;
const within = (root, file) => { const rel = path.relative(root, file); return rel === '' || (!rel.startsWith('..' + path.sep) && rel !== '..' && !path.isAbsolute(rel)); };
function base(input) {
    if (!input.checkpointDir || !/^[a-zA-Z0-9-]{1,128}$/.test(input.requestId ?? ''))
        throw new Error('Некорректный идентификатор снимка.');
    return path.join(input.checkpointDir, input.requestId);
}
async function load(input) {
    try {
        return JSON.parse(await readFile(path.join(base(input), 'manifest.json'), 'utf8'));
    }
    catch (e) {
        if (e.code === 'ENOENT')
            return null;
        throw e;
    }
}
async function save(input, data) {
    const dir = base(input);
    await mkdir(dir, { recursive: true });
    const temporary = path.join(dir, 'manifest-' + randomUUID() + '.tmp');
    const handle = await open(temporary, 'wx');
    try {
        await handle.writeFile(JSON.stringify(data), 'utf8');
        await handle.sync();
    }
    finally {
        await handle.close();
    }
    await rename(temporary, path.join(dir, 'manifest.json'));
}
async function checked(roots, file) {
    const requested = path.resolve(file);
    let parent = requested;
    const missing = [];
    let target;
    for (;;) {
        try {
            const resolved = await realpath(parent);
            target = path.resolve(resolved, ...missing.slice().reverse());
            if (!roots.some(root => within(root, target)))
                throw new Error('Путь снимка находится вне проекта.');
            break;
        }
        catch (e) {
            if (e.code !== 'ENOENT') throw e;
            const next = path.dirname(parent);
            if (next === parent) throw e;
            missing.push(path.basename(parent));
            parent = next;
        }
    }
    // Inspect the original spelling before using its canonical target. Otherwise
    // resolving first could erase evidence of a child link/junction inside a root.
    const samePath = (a, b) => process.platform === 'win32'
        ? path.normalize(a).toLowerCase() === path.normalize(b).toLowerCase()
        : path.normalize(a) === path.normalize(b);
    let current = requested;
    for (;;) {
        try {
            if ((await lstat(current)).isSymbolicLink())
                throw new Error('Снимки не изменяют символические ссылки или junction: ' + current);
            const resolved = await realpath(current);
            if (roots.some(root => samePath(root, resolved))) break;
        }
        catch (e) {
            if (e.code !== 'ENOENT') throw e;
        }
        const next = path.dirname(current);
        if (next === current) break;
        current = next;
    }
    // Preserve previously accepted lexical paths/manifest keys. Only normalize
    // equivalent root aliases that the former lexical containment check rejected.
    return roots.some(root => within(root, requested)) ? requested : target;
}

async function node(input, file, budget) {
    let info;
    try {
        info = await lstat(file);
    }
    catch (e) {
        if (e.code === 'ENOENT')
            return null;
        throw e;
    }
    if (info.isSymbolicLink())
        throw new Error('Нельзя сохранить ссылку для отката: ' + file);
    if (info.isDirectory())
        return { directory: true };
    if (!info.isFile())
        throw new Error('Нельзя сохранить специальный файл: ' + file);
    budget.bytes += info.size;
    budget.files++;
    if (budget.bytes > MAX_BYTES || budget.files > MAX_FILES)
        throw new Error('Изменение отменено: снимок превышает 64 МБ или 12 000 файлов. Разбейте действие на меньшие части.');
    const data = await readFile(file);
    const blob = createHash('sha256').update(data).digest('hex');
    const dir = path.join(base(input), 'blobs');
    await mkdir(dir, { recursive: true });
    try {
        const handle = await open(path.join(dir, blob), 'wx');
        try {
            await handle.writeFile(data);
            await handle.sync();
        }
        finally {
            await handle.close();
        }
    }
    catch (e) {
        if (e.code !== 'EEXIST')
            throw e;
    }
    return { blob, size: data.length, directory: false };
}
async function capture(input, roots, scopes) {
    const result = {};
    const budget = { bytes: 0, files: 0 };
    async function walk(file, filtered) {
        await checked(roots, file);
        const value = await node(input, file, budget);
        result[file] = value;
        if (!value?.directory)
            return;
        for (const entry of await readdir(file, { withFileTypes: true })) {
            if (filtered && (OMIT.has(entry.name) || entry.isSymbolicLink()))
                continue;
            await walk(path.join(file, entry.name), filtered);
        }
    }
    for (const scope of scopes)
        await walk(scope.path, scope.filtered);
    return result;
}
const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
async function rootsFor(input) { return Promise.all(input.roots.map(root => realpath(root))); }
export async function checkpointBefore(input) {
    const roots = await rootsFor(input);
    let scopes;
    if (input.name === 'run_command')
        scopes = roots.map(root => ({ path: root, filtered: true }));
    else if (input.name === 'apply_patch')
        scopes = await Promise.all(input.args.paths.map(async (target) => ({ path: await checked(roots, target), filtered: false })));
    else {
        const target = await checked(roots, path.resolve(roots[0], input.args.path));
        if (roots.includes(target) && input.name === 'delete_path')
            throw new Error('Удаление корня проекта запрещено.');
        scopes = [{ path: target, filtered: false }];
    }
    const before = await capture(input, roots, scopes);
    const data = await load(input) ?? { roots, entries: {}, pending: null, warning: null };
    if (data.pending)
        throw new Error('Предыдущее изменение прервано. Откройте сводку изменений перед продолжением.');
    for (const [file, value] of Object.entries(before)) {
        const old = data.entries[file];
        if (old && !same(old.after, value))
            throw new Error('Файл изменён вне этой задачи: ' + file + '. Начните новое сообщение, чтобы сохранить отдельный снимок.');
        if (!old)
            data.entries[file] = { before: value, after: value, restored: false };
    }
    data.pending = { scopes, before };
    await save(input, data);
    return data;
}
export async function checkpointAfter(input, data) {
    const after = await capture(input, data.roots, data.pending.scopes);
    for (const file of new Set([...Object.keys(data.pending.before), ...Object.keys(after)])) {
        const value = after[file] ?? null;
        const entry = data.entries[file] ?? { before: null, after: null, restored: false };
        entry.after = value;
        entry.restored = false;
        data.entries[file] = entry;
    }
    const changedPaths = [...new Set([...Object.keys(data.pending.before), ...Object.keys(after)])].filter(file => !same(data.pending.before[file], after[file])).length;
    const fingerprint = createHash('sha256').update(JSON.stringify(Object.entries(after).sort(([a], [b]) => a.localeCompare(b)))).digest('hex');
    data.pending = null;
    await save(input, data);
    return { changedPaths, fingerprint };
}
async function text(input, value) {
    if (!value || value.directory)
        return '';
    const bytes = await readFile(path.join(base(input), 'blobs', value.blob));
    if (bytes.includes(0))
        return null;
    try {
        return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    }
    catch {
        return null;
    }
}
async function difference(input, entry, full = false) {
    const before = await text(input, entry.before), after = await text(input, entry.after);
    if (before === null || after === null)
        return { binary: true, added: 0, removed: 0, lines: [] };
    if (before.length + after.length > 2 * 1024 * 1024)
        return { large: true, added: 0, removed: 0, lines: [] };
    const parts = diffLines(before, after, { timeout: 1500 });
    if (!parts)
        return { large: true, added: 0, removed: 0, lines: [] };
    let added = 0, removed = 0, oldLine = 1, newLine = 1;
    const lines = [];
    for (const part of parts) {
        if (part.added)
            added += part.count;
        if (part.removed)
            removed += part.count;
        if (!full)
            continue;
        const values = part.value.split('\n');
        if (values.at(-1) === '')
            values.pop();
        for (const value of values) {
            lines.push({ kind: part.added ? 'added' : part.removed ? 'removed' : 'same', text: value.replace(/\r$/, ''), oldLine: part.added ? null : oldLine++, newLine: part.removed ? null : newLine++ });
        }
    }
    return { added, removed, lines: lines.slice(0, 12000), truncated: lines.length > 12000, binary: false };
}
async function recover(input, data) {
    if (!data.pending)
        return;
    await checkpointAfter(input, data);
    data.warning = 'Операция была прервана. Сводка восстановлена по текущим файлам; проверьте diff перед откатом.';
    await save(input, data);
}
export async function checkpointAction(input) {
    const data = await load(input);
    if (!data) {
        if (input.action === 'changes_list')
            return { files: [], warning: null };
        throw new Error('Снимок этой задачи не найден.');
    }
    await recover(input, data);
    if (input.action === 'changes_list') {
        const files = [];
        for (const [file, entry] of Object.entries(data.entries)) {
            if (same(entry.before, entry.after) && !entry.restored)
                continue;
            const root = data.roots.find(root => within(root, file));
            const stats = await difference(input, entry);
            files.push({ path: file, label: path.relative(root, file).replaceAll('\\', '/'), status: entry.restored ? 'restored' : !entry.before ? 'created' : !entry.after ? 'deleted' : 'modified', directory: !!(entry.before?.directory || entry.after?.directory), added: stats.added, removed: stats.removed, binary: stats.binary, large: stats.large });
        }
        return { files, warning: data.warning };
    }
    const file = await checked(data.roots, input.path);
    const entry = data.entries[file];
    if (!entry)
        throw new Error('Файл не принадлежит снимку этой задачи.');
    if (input.action === 'changes_diff')
        return { path: file, ...await difference(input, entry, true), directory: !!(entry.before?.directory || entry.after?.directory) };
    if (input.action !== 'changes_restore')
        throw new Error('Неизвестное действие снимка.');
    if (entry.restored)
        throw new Error('Этот файл уже восстановлен.');
    const current = await node(input, file, { bytes: 0, files: 0 });
    if (!same(current, entry.after))
        throw new Error('Файл изменён после этой задачи. Откат заблокирован, чтобы сохранить новые изменения.');
    if (entry.before?.directory) {
        if (current && !current.directory)
            throw new Error('Вместо папки сейчас находится файл.');
        await mkdir(file, { recursive: true });
    }
    else if (entry.before) {
        if (current?.directory)
            throw new Error('Вместо файла сейчас находится папка.');
        const original = await readFile(path.join(base(input), 'blobs', entry.before.blob));
        await mkdir(path.dirname(file), { recursive: true });
        const temporary = path.join(path.dirname(file), '.cosmocode-restore-' + randomUUID() + '.tmp');
        await writeFile(temporary, original);
        await checked(data.roots, file);
        await rename(temporary, file);
    }
    else if (current?.directory) {
        await rmdir(file);
    }
    else if (current) {
        await unlink(file);
    }
    entry.after = entry.before;
    entry.restored = true;
    await save(input, data);
    return { restored: true, path: file };
}
