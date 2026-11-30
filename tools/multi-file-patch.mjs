import { parsePatch, applyPatch } from 'diff';
import { readFile, stat, open, rename, unlink, mkdir, rmdir, link } from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { safeDevelopmentPath, versionKey, within } from './development-paths.mjs';
export const digest = bytes => createHash('sha256').update(bytes).digest('hex');
function patchPath(value) {
    if (value === '/dev/null')
        return null;
    if (typeof value !== 'string' || !value || value.includes('\0') || value.startsWith('"'))
        throw Error('Patch: используйте обычные пути, без quoted git paths.');
    return value.replace(/^[ab]\//, '');
}
export function parseMultiPatch(text) {
    if (typeof text !== 'string' || !text.trim() || text.length > 1000000)
        throw Error('Patch должен содержать unified diff до 1 МБ.');
    const patches = parsePatch(text, { strict: true });
    if (!patches.length || patches.length > 32)
        throw Error('Patch должен содержать от 1 до 32 файлов.');
    return patches.map(patch => {
        const old = patchPath(patch.oldFileName), next = patchPath(patch.newFileName);
        if (!patch.hunks?.length || !old && !next)
            throw Error('Patch: нужны текстовые hunks. Binary и rename-only не поддерживаются.');
        if (old && next && old !== next)
            throw Error('Перенос файла задайте удалением и созданием, с отдельными hunks.');
        return { patch, target: next ?? old, operation: !old ? 'create' : !next ? 'delete' : 'update' };
    });
}
export async function patchTargets(input) {
    const items = parseMultiPatch(input.args.patch);
    const seen = new Set();
    for (const item of items) {
        item.path = await safeDevelopmentPath(input.roots, item.target);
        const key = versionKey(item.path);
        if (seen.has(key))
            throw Error('Patch содержит повторный путь: ' + item.target);
        seen.add(key);
    }
    for (const a of items)
        for (const b of items)
            if (a !== b && within(a.path, b.path))
                throw Error('Файлы patch не могут быть родительскими каталогами друг друга.');
    return items;
}
async function bytesAt(file) { try {
    const info = await stat(file);
    if (!info.isFile() || info.size > 4 * 1024 * 1024)
        throw Error('Patch поддерживает обычные текстовые файлы до 4 МБ.');
    return { bytes: await readFile(file), mode: info.mode };
}
catch (error) {
    if (error.code === 'ENOENT')
        return null;
    throw error;
} }
export async function prepareMultiPatch(input) {
    const items = await patchTargets(input);
    for (const item of items) {
        item.before = await bytesAt(item.path);
        if (item.operation === 'create' && item.before)
            throw Error('Файл уже существует: ' + item.target);
        if (item.operation !== 'create' && !item.before)
            throw Error('Файл не найден: ' + item.target);
        item.beforeHash = item.before ? digest(item.before.bytes) : null;
        if (item.before && input.expectedVersions?.[versionKey(item.path)] !== item.beforeHash)
            throw Error('Файл не прочитан в этой задаче либо изменён после чтения: ' + item.target + '. Перечитайте его перед правкой.');
        const original = item.before ? new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(item.before.bytes) : '';
        if (original.includes('\0'))
            throw Error('Бинарные файлы нельзя изменять текстовым patch.');
        const updated = applyPatch(original, item.patch, { fuzzFactor: 0, autoConvertLineEndings: true });
        if (updated === false)
            throw Error('Hunk не совпадает с текущим файлом: ' + item.target);
        if (item.operation === 'delete' && updated !== '')
            throw Error('Удаление должно покрывать весь файл: ' + item.target);
        item.after = item.operation === 'delete' ? null : Buffer.from(updated, 'utf8');
        if (item.after?.length > 4 * 1024 * 1024)
            throw Error('Результат patch превышает 4 МБ.');
    }
    return items;
}
export async function applyMultiPatch(input, prepared) {
    const items = prepared ?? await prepareMultiPatch(input);
    const result = () => ({ files: items.map(item => ({ path: item.path, operation: item.operation, beforeHash: item.beforeHash, sha256: item.after ? digest(item.after) : null })), verification: { status: 'verified', kind: input.args.dryRun ? 'preview' : 'multi-file-content', changed: !input.args.dryRun } });
    if (input.args.dryRun)
        return result();
    const temporary = new Map(), createdDirectories = [], committed = [];
    async function ensureParent(folder) { try {
        await stat(folder);
    }
    catch (error) {
        if (error.code !== 'ENOENT')
            throw error;
        await ensureParent(path.dirname(folder));
        await mkdir(folder);
        createdDirectories.push(folder);
    } }
    try {
        // Stage every new file before committing. No partial mutation on invalid hunks.
        for (const item of items)
            if (item.after) {
                await ensureParent(path.dirname(item.path));
                const file = path.join(path.dirname(item.path), '.cosmocode-patch-' + randomUUID() + '.tmp');
                temporary.set(item.path, file);
                const handle = await open(file, 'wx', item.before?.mode ?? 0o666);
                try {
                    await handle.writeFile(item.after);
                    await handle.sync();
                }
                finally {
                    await handle.close();
                }
            }
        for (const item of items) {
            await safeDevelopmentPath(input.roots, item.path);
            const now = await bytesAt(item.path);
            if ((now ? digest(now.bytes) : null) !== item.beforeHash)
                throw Error('Файл изменился во время подготовки patch: ' + item.target);
        }
        for (const item of items) {
            await safeDevelopmentPath(input.roots, item.path);
            const now = await bytesAt(item.path);
            if ((now ? digest(now.bytes) : null) !== item.beforeHash)
                throw Error('Файл изменился перед записью patch: ' + item.target);
            if (item.operation === 'create')
                await link(temporary.get(item.path), item.path);
            else if (item.after)
                await rename(temporary.get(item.path), item.path);
            else
                await unlink(item.path);
            committed.push(item);
        }
        for (const item of items) {
            const now = await bytesAt(item.path);
            if ((now ? digest(now.bytes) : null) !== (item.after ? digest(item.after) : null))
                throw Error('Проверка записанного patch не пройдена: ' + item.target);
        }
        return result();
    }
    catch (error) {
        const conflicts = [];
        for (const item of committed.reverse())
            try {
                await safeDevelopmentPath(input.roots, item.path);
                const now = await bytesAt(item.path);
                if ((now ? digest(now.bytes) : null) !== (item.after ? digest(item.after) : null)) {
                    conflicts.push(item.path);
                    continue;
                }
                if (item.before) {
                    const file = path.join(path.dirname(item.path), '.cosmocode-patch-rollback-' + randomUUID() + '.tmp');
                    temporary.set('rollback-' + item.path, file);
                    const handle = await open(file, 'wx', item.before.mode);
                    try {
                        await handle.writeFile(item.before.bytes);
                        await handle.sync();
                    }
                    finally {
                        await handle.close();
                    }
                    await rename(file, item.path);
                }
                else
                    await unlink(item.path);
            }
            catch {
                conflicts.push(item.path);
            }
        throw Error(error.message + (conflicts.length ? ' Частичный откат: сохранены внешние изменения в ' + conflicts.join(', ') + '. Проверьте checkpoint.' : ''));
    }
    finally {
        for (const file of temporary.values())
            await unlink(file).catch(() => { });
        for (const folder of createdDirectories.reverse())
            await rmdir(folder).catch(() => { });
    }
}
