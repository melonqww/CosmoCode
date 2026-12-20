import path from 'node:path';
import { realpath, lstat } from 'node:fs/promises';
import { patchTargets } from './multi-file-patch.mjs';
const fileTools = new Set(['read_document', 'read_text_file', 'read_multiple_files', 'list_directory', 'search_files', 'get_file_info', 'edit_file', 'write_file', 'create_directory', 'delete_path', 'run_command', 'code_search']);
const within = (root, file) => { const relative = path.relative(root, file); return relative === '' || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative)); };
export async function resolveAccessPath(roots, target) {
    if (!roots.length)
        throw new Error('Для файловых действий нужна папка проекта.');
    const requested = path.resolve(roots[0], target || '.');
    let ancestor = requested;
    const suffix = [];
    for (;;) {
        try {
            return path.join(await realpath(ancestor), ...suffix);
        }
        catch (e) {
            if (e.code !== 'ENOENT')
                throw e;
            const parent = path.dirname(ancestor);
            if (parent === ancestor)
                throw e;
            suffix.unshift(path.basename(ancestor));
            ancestor = parent;
        }
    }
}
function splitConfinedChain(command) {
    if (typeof command !== 'string' || !command.trim() || /[\r\n$`<>()[\]{}|]/.test(command))
        return null;
    const parts = [];
    let current = '';
    let quote = null;
    for (let i = 0; i < command.length; i++) {
        const ch = command[i];
        if (quote) {
            if (ch === quote) quote = null;
            current += ch;
            continue;
        }
        if (ch === '"' || ch === "'") {
            quote = ch;
            current += ch;
            continue;
        }
        if (ch === ',' || ch === ';')
            return null;
        if (ch === '&') {
            if (command[i + 1] === '&') {
                if (!current.trim()) return null;
                parts.push(current.trim());
                current = '';
                i++;
                continue;
            }
            return null;
        }
        current += ch;
    }
    if (quote || !current.trim())
        return null;
    parts.push(current.trim());
    return parts;
}
function analyzeSingleCommand(command) {
    const tokens = command.match(/"[^"$`]*"|'[^']*'|[^\s"']+/g);
    if (!tokens?.length || tokens.join(' ').replace(/\s/g, '') !== command.trim().replace(/\s/g, ''))
        return null;
    const verb = tokens.shift().toLowerCase();
    const readVerbs = new Set(['get-childitem', 'get-content', 'get-item', 'test-path', 'get-location', 'select-string', 'pwd', 'ls', 'cat', 'dir']);
    const mkdirVerbs = new Set(['mkdir', 'md', 'new-item']);
    const transferVerbs = new Set(['move-item', 'mv', 'move', 'copy-item', 'cp', 'copy', 'rename-item', 'ren']);
    const isRead = readVerbs.has(verb);
    const isMkdir = mkdirVerbs.has(verb);
    const isTransfer = transferVerbs.has(verb);
    if (!isRead && !isMkdir && !isTransfer)
        return null;
    const files = [];
    let expectPattern = false;
    let expectItemType = false;
    for (let token of tokens) {
        token = token.replace(/^(['"])(.*)\1$/, '$2');
        if (expectPattern) {
            expectPattern = false;
            continue;
        }
        if (expectItemType) {
            if (!['directory', 'file'].includes(token.toLowerCase()))
                return null;
            expectItemType = false;
            continue;
        }
        const lower = token.toLowerCase();
        if (lower === '-pattern') {
            if (verb !== 'select-string')
                return null;
            expectPattern = true;
            continue;
        }
        if (lower === '-itemtype' || lower === '-type') {
            if (verb !== 'new-item')
                return null;
            expectItemType = true;
            continue;
        }
        if (token.startsWith('-') || (isTransfer && (lower === '/y' || lower === '/-y'))) {
            if (isRead && ['-path', '-literalpath', '-force', '-name', '-file', '-directory', '-raw', '-simplematch', '-casesensitive', '-list', '-quiet', '-leaf', '-container'].includes(lower))
                continue;
            if (isMkdir && ['-p', '-force', '-path', '-literalpath', '-name'].includes(lower))
                continue;
            if (isTransfer && ['-path', '-literalpath', '-destination', '-newname', '-force', '-recurse', '-r', '-f', '/y', '/-y'].includes(lower))
                continue;
            return null;
        }
        if (/[?*]/.test(token) || (token.includes(':') && !/^[A-Za-z]:[\\/][^:]*$/.test(token)))
            return null;
        files.push(token);
    }
    if (expectPattern || expectItemType)
        return null;
    if ((isMkdir || isTransfer) && !files.length)
        return null;
    return { files, mutates: !isRead };
}
function analyzeConfinedCommand(command) {
    // Literal PowerShell reads and confined non-destructive file/folder commands (mkdir, mv, cp, ren),
    // optionally chained with &&. Pipelines, interpolation, script blocks, deletions, and unknown commands
    // cannot be proven confined and still require approval.
    const parts = splitConfinedChain(command);
    if (!parts)
        return null;
    const files = [];
    let mutates = false;
    for (const part of parts) {
        const result = analyzeSingleCommand(part);
        if (!result)
            return null;
        files.push(...result.files);
        if (result.mutates)
            mutates = true;
    }
    return { files, mutates };
}
export async function accessPolicy(input) {
    const mode = input.mode ?? 'auto';
    if (!['confirm', 'auto', 'full'].includes(mode))
        throw new Error('Неизвестный режим доступа.');
    const roots = await Promise.all((input.projectRoots ?? input.roots ?? []).map(root => realpath(root)));
    const parameters = { ...(input.args ?? {}) };
    let paths = [];
    let unconfined = false;
    let mutatesCommand = false;
    let deletes = false;
    if (input.name === 'apply_patch') {
        const targets = await patchTargets({ ...input, roots, args: parameters });
        paths = targets.map(item => item.path);
        deletes = parameters.dryRun !== true && targets.some(item => item.operation === 'delete');
        parameters.paths = paths;
    }
    else if (input.name === 'code_intelligence') {
        parameters.path = await resolveAccessPath(roots, parameters.path);
        paths = [parameters.path];
        // rust-analyzer can query Cargo and execute workspace-configured wrappers,
        // even with build scripts and procedural macros disabled. Ask explicitly.
        unconfined = path.extname(parameters.path).toLowerCase() === '.rs';
    }
    else if (input.name === 'process_session') {
        if (parameters.action !== 'list') {
            parameters.path = await resolveAccessPath(roots, parameters.path);
            paths = [parameters.path];
            if (parameters.action === 'start') {
                const analyzed = analyzeConfinedCommand(parameters.command);
                unconfined = !analyzed || analyzed.mutates;
                if (analyzed && !analyzed.mutates)
                    for (const file of analyzed.files)
                        paths.push(await resolveAccessPath([parameters.path], file));
            }
            if (parameters.action === 'write')
                unconfined = true;
        }
    }
    else if (['read_word_document','edit_document','read_spreadsheet','edit_spreadsheet','convert_document'].includes(input.name) && parameters.path !== undefined) {
        if (typeof parameters.path !== 'string' || !parameters.path.trim()) throw Error('A nonempty document path is required.');
        parameters.path = await resolveAccessPath(roots, parameters.path);
        if (!roots.some(root => within(root, parameters.path))) throw Error('Document is outside connected project folders.');
        paths = [parameters.path];
    }
    else if (fileTools.has(input.name)) {
        if (input.name === 'read_multiple_files') {
            if (!Array.isArray(parameters.paths) || parameters.paths.length > 8 || parameters.paths.some(item => typeof item !== 'string'))
                throw new Error('Можно читать до 8 файлов за раз.');
            paths = await Promise.all(parameters.paths.map(file => resolveAccessPath(roots, file)));
            parameters.paths = paths;
        }
        else {
            if (parameters.path !== undefined && typeof parameters.path !== 'string')
                throw new Error('Некорректный путь инструмента.');
            if (input.name === 'delete_path') {
                if (!roots.length)
                    throw new Error('Для файловых действий нужна папка проекта.');
                const requested = path.resolve(roots[0], parameters.path || '.');
                try {
                    if ((await lstat(requested)).isSymbolicLink())
                        throw new Error('Удаление символических ссылок этим инструментом запрещено.');
                }
                catch (error) {
                    if (error?.code !== 'ENOENT')
                        throw error;
                }
            }
            const resolved = await resolveAccessPath(roots, parameters.path);
            parameters.path = resolved;
            paths = [resolved];
            if (input.name === 'run_command') {
                const analyzed = analyzeConfinedCommand(parameters.command);
                unconfined = analyzed === null;
                mutatesCommand = analyzed?.mutates === true;
                if (analyzed)
                    for (const file of analyzed.files) {
                        paths.push(await resolveAccessPath([resolved], file));
                    }
            }
        }
    }
    paths = [...new Set(paths)].sort();
    const outside = paths.filter(file => !roots.some(root => within(root, file)));
    let reason = '';
    if (mode === 'confirm')
        reason = 'Вы выбрали подтверждение каждого действия.';
    else if (outside.length)
        reason = 'Помощник хочет обратиться к файлам вне проекта. Разрешение будет разовым.';
    else if ((input.name === 'delete_path' || deletes) && mode !== 'full')
        reason = 'Для удаления нужно ваше разрешение.';
    else if (unconfined)
        reason = input.name === 'code_intelligence' ? 'Rust LSP может запускать Cargo и команды из конфигурации проекта. Разрешите анализ только доверенного проекта.' : 'Не удалось определить, какие файлы затронет команда. Она может выйти за пределы проекта. Проверьте её перед запуском.';
    const requiresApproval = !!reason;
    const extra = outside.map(file => input.name === 'run_command' && file === parameters.path ? file : path.dirname(file));
    return { requiresApproval, reason, paths, outsidePaths: outside, unconfinedCommand: unconfined, mutatesCommand, args: parameters, roots: [...new Set([...roots, ...extra])], projectRoots: roots };
}
export async function authorize(input) {
    const policy = await accessPolicy(input);
    if (policy.requiresApproval) {
        if (input.approved !== true)
            throw new Error(policy.reason);
        const granted = [...(input.approvedPaths ?? [])].sort();
        if (JSON.stringify(granted) !== JSON.stringify(policy.paths))
            throw new Error('Пути действия изменились после проверки. Требуется новое подтверждение.');
    }
    return { ...input, args: policy.args, roots: policy.roots, projectRoots: policy.projectRoots, readOnlyCommand: input.name === 'run_command' && !policy.unconfinedCommand && !policy.mutatesCommand };
}
