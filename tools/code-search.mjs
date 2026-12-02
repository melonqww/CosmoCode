import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import path from 'node:path';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
export async function readCodeSection(file, { startLine = 1, lineCount = 120, head, tail }) {
    if (head !== undefined || tail !== undefined || !Number.isInteger(startLine) || startLine < 1 || !Number.isInteger(lineCount) || lineCount < 1 || lineCount > 400)
        throw Error('Use startLine >= 1 and lineCount 1–400, without head/tail.');
    const info = await stat(file);
    if (!info.isFile() || info.size > 16 * 1024 * 1024)
        throw Error('Line-range reads require a text file up to 16 MiB.');
    const stream = createReadStream(file, { encoding: 'utf8' }), reader = createInterface({ input: stream, crlfDelay: Infinity });
    const selected = [];
    let line = 0, characters = 0, truncated = false;
    try {
        for await (const text of reader) {
            line++;
            if (line < startLine)
                continue;
            if (selected.length >= lineCount || characters + text.length > 24000) {
                truncated = true;
                break;
            }
            if (text.includes('\0'))
                throw Error('File appears to be binary.');
            selected.push(text);
            characters += text.length + 1;
        }
    }
    finally {
        reader.close();
        stream.destroy();
    }
    return { path: file, startLine, endLine: selected.length ? startLine + selected.length - 1 : null, text: selected.join('\n'), partial: startLine > 1 || truncated, truncated,
        nextStartLine: truncated && selected.length ? startLine + selected.length : null,
        note: truncated
            ? selected.length ? 'Partial file read. Unread lines remain; continue at nextStartLine or use code_search. Missing text in this range is not proof of absence in the file.' : 'The requested line exceeds the text budget. Use code_search to locate relevant text; repeating this range will not progress.'
            : startLine > 1 ? 'End of file reached for this range; earlier lines were not included.' : 'Complete file read. Line numbers start at 1.' };
}
const escape = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Literal project search. Definitions are line heuristics, not semantic analysis. */
export async function searchProjectCode(binary, root, args) {
    const { query, mode = 'text', glob, context = 2, limit = 40 } = args;
    if (typeof query !== 'string' || !query.trim() || query.length > 512 || query.includes('\0'))
        throw Error('query: provide 1–512 characters');
    if (!['text', 'definitions', 'references', 'files'].includes(mode) || !Number.isInteger(context) || context < 0 || context > 5 || !Number.isInteger(limit) || limit < 1 || limit > 100)
        throw Error('Invalid search mode, context or limit');
    if (glob !== undefined && (typeof glob !== 'string' || !glob.trim() || glob.length > 200 || glob.includes('\0')))
        throw Error('Invalid file glob');
    const flags = ['--json', '--fixed-strings', '--max-columns', '500', '--context', String(context), '--glob', '!node_modules', '--glob', '!target', '--glob', '!dist', '--glob', '!build', '--glob', '!package-lock.json', '--glob', '!Cargo.lock'];
    if (mode === 'definitions' || mode === 'references')
        flags.push('--word-regexp');
    if (glob)
        flags.push('--glob', glob);
    flags.push('--', query, root);
    const symbol = escape(query), declaration = new RegExp('(?:\\b(?:function|class|interface|type|enum|struct|trait|def|fn|const|let|var|record|namespace)\\s+' + symbol + '\\b|^\\s*(?:export\\s+)?' + symbol + '\\s*(?:=|:)|^\\s*(?:(?:public|private|protected|static|async)\\s+)*' + symbol + '\\s*\\([^;]*\\)\\s*(?::[^=]+)?\\s*\\{)');
    const child = spawn(binary, flags, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let bytes = 0, truncated = false, timedOut = false, stderr = '';
    const matches = [], files = new Set(), recent = new Map();
    const timer = setTimeout(() => { timedOut = true; child.kill(); }, 15000);
    const done = new Promise((resolve, reject) => { child.once('error', reject); child.once('close', code => resolve(code)); });
    done.catch(() => { });
    child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(0, 2000); });
    const lines = createInterface({ input: child.stdout });
    try {
        for await (const line of lines) {
            bytes += Buffer.byteLength(line);
            if (bytes > 2 * 1024 * 1024) {
                truncated = true;
                child.kill();
                break;
            }
            let event;
            try {
                event = JSON.parse(line);
            }
            catch {
                continue;
            }
            const data = event.data;
            if (!data || !['match', 'context'].includes(event.type))
                continue;
            const file = data.path?.text;
            if (!file)
                continue;
            const text = (data.lines?.text ?? '').trimEnd().slice(0, 500), number = data.line_number;
            const before = recent.get(file) ?? [];
            if (event.type === 'context') {
                for (const match of matches)
                    if (match.path === file && number > match.line && number <= match.line + context)
                        match.after.push({ line: number, text });
            }
            else if (mode !== 'definitions' || declaration.test(text)) {
                if (mode !== 'files' || !files.has(file)) {
                    if (matches.length >= limit) {
                        truncated = true;
                        child.kill();
                        break;
                    }
                    files.add(file);
                    matches.push({ path: file, line: number, column: (data.submatches?.[0]?.start ?? 0) + 1, text, before: before.filter(item => item.line >= number - context && item.line < number), after: [] });
                }
            }
            if (JSON.stringify(matches).length > 18000) {
                truncated = true;
                child.kill();
                break;
            }
            before.push({ line: number, text });
            recent.set(file, context ? before.slice(-context) : []);
        }
        const code = await done;
        if (timedOut)
            throw Error('Search timed out; narrow the path or glob.');
        if (code !== 0 && code !== 1 && !truncated)
            throw Error(stderr || 'Search process failed');
        const output = matches.map(match => `${match.path}:${match.line}:${match.column}: ${match.text}`).join('\n');
        return { query, root, mode, matches, count: matches.length, truncated, partial: true, output: output.slice(0, 6000) || 'No matches.', note: mode === 'definitions' ? 'Definition candidates from line patterns; verify in source.' : 'Selected matches only; read the file before editing.' };
    }
    finally {
        clearTimeout(timer);
        lines.close();
        if (child.exitCode === null)
            child.kill();
        await done.catch(() => { });
    }
}
