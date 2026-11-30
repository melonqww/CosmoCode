import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { readFile, stat, realpath } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { safeDevelopmentPath, within, versionKey } from './development-paths.mjs';
const languages = { '.ts': 'typescript', '.tsx': 'typescriptreact', '.js': 'javascript', '.jsx': 'javascriptreact', '.mjs': 'javascript', '.cjs': 'javascript', '.mts': 'typescript', '.cts': 'typescript', '.rs': 'rust' };
const documentKey = uri => { try {
    return versionKey(fileURLToPath(uri));
}
catch {
    return uri;
} };
// Standard byte-framed JSON-RPC. No shell, arbitrary LSP methods, workspace
// executeCommand, local TypeScript plugins or automatic package installation.
class LspConnection {
    constructor(child) {
        this.child = child;
        this.buffer = Buffer.alloc(0);
        this.pending = new Map();
        this.sequence = 0;
        this.diagnostics = new Map();
        this.tracked = new Set();
        this.dead = false;
        this.stderr = '';
        child.stdin.on('error', () => { });
        child.stderr.on('data', chunk => { this.stderr = (this.stderr + chunk.toString('utf8')).slice(-2000); });
        child.stdout.on('data', chunk => { try {
            this.receive(chunk);
        }
        catch (error) {
            this.fail(error);
            child.kill();
        } });
        child.on('error', error => this.fail(error));
        child.on('close', () => this.fail(Error('LSP-сервер завершился. ' + this.stderr)));
    }
    fail(error) { this.dead = true; for (const pending of this.pending.values())
        pending.reject(error); this.pending.clear(); }
    send(message) { if (this.dead)
        throw Error('LSP-сервер остановлен.'); const bytes = Buffer.from(JSON.stringify({ jsonrpc: '2.0', ...message }), 'utf8'); this.child.stdin.write(Buffer.concat([Buffer.from('Content-Length: ' + bytes.length + '\r\n\r\n'), bytes])); }
    receive(chunk) {
        this.buffer = Buffer.concat([this.buffer, chunk]);
        while (this.buffer.length) {
            const split = this.buffer.indexOf('\r\n\r\n');
            if (split < 0) {
                if (this.buffer.length > 8192)
                    throw Error('Некорректный LSP header.');
                return;
            }
            const header = this.buffer.subarray(0, split).toString('ascii'), matches = [...header.matchAll(/^Content-Length:\s*(\d+)\s*$/gim)];
            if (matches.length !== 1)
                throw Error('Нет единственного Content-Length в LSP.');
            const size = Number(matches[0][1]);
            if (size > 8 * 1024 * 1024)
                throw Error('Ответ LSP превышает 8 МБ.');
            if (this.buffer.length < split + 4 + size)
                return;
            const message = JSON.parse(this.buffer.subarray(split + 4, split + 4 + size).toString('utf8'));
            this.buffer = this.buffer.subarray(split + 4 + size);
            if (message.method) {
                if (message.id !== undefined) {
                    const result = message.method === 'workspace/configuration' ? (message.params?.items ?? []).map(() => null) : message.method === 'workspace/applyEdit' ? { applied: false, failureReason: 'Read-only client; use apply_patch with user permissions.' } : message.method === 'window/showDocument' ? { success: false } : null;
                    if (['workspace/configuration', 'workspace/applyEdit', 'window/showDocument', 'client/registerCapability', 'client/unregisterCapability', 'window/workDoneProgress/create'].includes(message.method))
                        this.send({ id: message.id, result });
                    else
                        this.send({ id: message.id, error: { code: -32601, message: 'Unsupported client request' } });
                }
                else if (message.method === 'textDocument/publishDiagnostics') {
                    const key = documentKey(message.params.uri);
                    if (this.tracked.has(key)) {
                        const items = message.params.diagnostics ?? [];
                        this.diagnostics.set(key, { ...message.params, diagnostics: items.slice(0, 200).map(item => ({ ...item, message: String(item.message ?? '').slice(0, 2000), relatedInformation: undefined })), truncated: items.length > 200, receivedAt: Date.now() });
                    }
                }
            }
            else if (message.id !== undefined) {
                const pending = this.pending.get(message.id);
                if (pending) {
                    this.pending.delete(message.id);
                    if (message.error)
                        pending.reject(Error(message.error.message ?? 'LSP error'));
                    else
                        pending.resolve(message.result);
                }
            }
        }
    }
    request(method, params, signal, timeout = 15000) {
        if (signal?.aborted)
            return Promise.reject(Error('LSP-запрос остановлен.'));
        return new Promise((resolve, reject) => {
            const id = ++this.sequence;
            const finish = fn => value => { clearTimeout(timer); signal?.removeEventListener('abort', abort); this.pending.delete(id); fn(value); };
            const abort = () => { try {
                this.send({ method: '$/cancelRequest', params: { id } });
            }
            catch { } finish(reject)(Error('LSP-запрос остановлен или истекло время ожидания.')); };
            const timer = setTimeout(abort, timeout);
            signal?.addEventListener('abort', abort, { once: true });
            this.pending.set(id, { resolve: finish(resolve), reject: finish(reject) });
            try {
                this.send({ id, method, params });
            }
            catch (error) {
                finish(reject)(error);
            }
        });
    }
    notify(method, params) { this.send({ method, params }); }
}
export class LanguageServers {
    constructor(directory, attach, release) { this.directory = directory; this.attach = attach; this.release = release; this.servers = new Map(); this.loading = new Map(); }
    async configuration(language, roots) {
        if (language === 'rust') {
            const binary = path.join(process.env.USERPROFILE ?? process.env.HOME ?? '', '.cargo', 'bin', process.platform === 'win32' ? 'rust-analyzer.exe' : 'rust-analyzer');
            try {
                const canonical = await realpath(binary);
                if (roots.some(root => within(root, canonical)))
                    return null;
                await stat(canonical);
                return { command: canonical, args: [], options: { cargo: { buildScripts: { enable: false }, autoreload: false }, procMacro: { enable: false }, checkOnSave: false } };
            }
            catch {
                return null;
            }
        }
        const require = createRequire(path.join(this.directory, 'package.json'));
        try {
            const cli = require.resolve('typescript-language-server/lib/cli.mjs'), typescript = require.resolve('typescript/lib/tsserver.js');
            return { command: process.execPath, args: [cli, '--stdio', '--log-level', '1'], options: { hostInfo: 'CosmoCode', disableAutomaticTypingAcquisition: true, maxTsServerMemory: 1024, tsserver: { path: typescript, useSyntaxServer: 'never' }, plugins: [], preferences: { includePackageJsonAutoImports: 'off' } } };
        }
        catch {
            return null;
        }
    }
    async server(root, language, roots, signal) {
        const key = versionKey(root) + '|' + (language === 'rust' ? 'rust' : 'typescript');
        let server = this.servers.get(key);
        if (server?.rpc.dead) {
            await this.dispose(server);
            this.servers.delete(key);
            server = null;
        }
        if (server)
            return server;
        if (this.loading.has(key))
            return this.loading.get(key);
        const loading = (async () => {
            const config = await this.configuration(language, roots);
            if (!config)
                return null;
            if (this.servers.size >= 3) {
                const idle = [...this.servers.values()].find(s => !s.busy);
                if (!idle)
                    throw Error('Все LSP-серверы заняты. Повторите позже.');
                await this.dispose(idle);
                this.servers.delete(idle.key);
            }
            const child = spawn(config.command, config.args, { cwd: root, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, NODE_OPTIONS: '', NODE_PATH: '' } });
            server = { id: randomUUID(), key, root, language, child, rpc: new LspConnection(child), documents: new Map(), queue: Promise.resolve(), busy: 0 };
            try {
                await this.attach(server.id, child.pid);
                const result = await server.rpc.request('initialize', {
                    processId: process.pid, rootUri: pathToFileURL(root).href,
                    workspaceFolders: [{ uri: pathToFileURL(root).href, name: path.basename(root) }],
                    capabilities: {
                        general: { positionEncodings: ['utf-16'] }, workspace: { configuration: true, applyEdit: false },
                        textDocument: { synchronization: { didSave: true }, definition: { linkSupport: true }, publishDiagnostics: { versionSupport: true }, hover: { contentFormat: ['plaintext', 'markdown'] }, documentSymbol: { hierarchicalDocumentSymbolSupport: true } },
                    }, initializationOptions: config.options,
                }, signal);
                server.capabilities = result?.capabilities ?? {};
                if (server.capabilities.positionEncoding && server.capabilities.positionEncoding !== 'utf-16')
                    throw Error('LSP выбрал неподдерживаемую кодировку позиции.');
                server.rpc.notify('initialized', {});
                if (language === 'rust')
                    server.rpc.notify('workspace/didChangeConfiguration', { settings: { 'rust-analyzer': config.options } });
                this.servers.set(key, server);
                return server;
            }
            catch (error) {
                await this.dispose(server);
                throw error;
            }
        })();
        this.loading.set(key, loading);
        try {
            return await loading;
        }
        finally {
            this.loading.delete(key);
        }
    }
    async dispose(server) { clearTimeout(server.idle); try {
        await server.rpc.request('shutdown', null, undefined, 1000);
        server.rpc.notify('exit');
    }
    catch { } await this.release(server.id, server.child); }
    async sync(server, file, roots) {
        // Synchronize all opened documents, including changes by other tools/tasks.
        const files = new Set([...server.documents.keys(), file]);
        for (const candidate of files) {
            await safeDevelopmentPath(roots, candidate);
            const uri = pathToFileURL(candidate).href;
            let text;
            try {
                const info = await stat(candidate);
                if (!info.isFile() || info.size > 2 * 1024 * 1024)
                    throw Error('LSP поддерживает файлы до 2 МБ.');
                text = await readFile(candidate, 'utf8');
            }
            catch (error) {
                if (error.code === 'ENOENT' && candidate !== file) {
                    server.rpc.notify('textDocument/didClose', { textDocument: { uri } });
                    server.documents.delete(candidate);
                    server.rpc.tracked.delete(documentKey(uri));
                    server.rpc.diagnostics.delete(documentKey(uri));
                    continue;
                }
                throw error;
            }
            const old = server.documents.get(candidate);
            if (!old) {
                if (server.documents.size >= 24) {
                    const first = server.documents.keys().next().value, firstUri = pathToFileURL(first).href;
                    server.rpc.notify('textDocument/didClose', { textDocument: { uri: firstUri } });
                    server.documents.delete(first);
                    server.rpc.tracked.delete(documentKey(firstUri));
                    server.rpc.diagnostics.delete(documentKey(firstUri));
                }
                server.documents.set(candidate, { text, version: 1 });
                server.rpc.diagnostics.delete(documentKey(uri));
                server.rpc.tracked.add(documentKey(uri));
                server.rpc.notify('textDocument/didOpen', { textDocument: { uri, languageId: languages[path.extname(candidate).toLowerCase()], version: 1, text } });
            }
            else if (text !== old.text) {
                old.text = text;
                old.version++;
                server.rpc.diagnostics.delete(documentKey(uri));
                server.rpc.notify('textDocument/didChange', { textDocument: { uri, version: old.version }, contentChanges: [{ text }] });
                server.rpc.notify('textDocument/didSave', { textDocument: { uri }, text });
            }
        }
    }
    async execute(input, signal) {
        const args = input.args, roots = await Promise.all(input.roots.map(root => realpath(root))), file = await safeDevelopmentPath(roots, args.path), language = languages[path.extname(file).toLowerCase()];
        if (!language)
            return { available: false, reason: 'Для этого языка LSP не подключён. Используйте code_search для текстового поиска.' };
        const root = roots.filter(root => within(root, file)).sort((a, b) => b.length - a.length)[0], server = await this.server(root, language, roots, signal);
        if (!server)
            return { available: false, language, reason: language === 'rust' ? 'Установите rust-analyzer в пользовательский .cargo/bin.' : 'В поставке отсутствуют TypeScript language server или TypeScript.' };
        clearTimeout(server.idle);
        server.busy++;
        const task = server.queue.catch(() => { }).then(async () => {
            if (signal?.aborted)
                throw Error('LSP-запрос остановлен.');
            await this.sync(server, file, roots);
            const uri = pathToFileURL(file).href, document = server.documents.get(file), textDocument = { uri };
            const limit = args.limit ?? 50;
            let value;
            if (args.action === 'diagnostics') {
                if (server.capabilities.diagnosticProvider) {
                    value = await server.rpc.request('textDocument/diagnostic', { textDocument }, signal);
                    value = { items: value?.items ?? [], complete: true };
                }
                else {
                    // A semantic request is a synchronization barrier; pushed diagnostics may
                    // follow it. Never call a timeout an empty, successful diagnostics result.
                    await server.rpc.request('textDocument/documentSymbol', { textDocument }, signal);
                    const until = Date.now() + 5000;
                    let published;
                    while (Date.now() < until) {
                        if (signal?.aborted)
                            throw Error('LSP-запрос остановлен.');
                        const current = server.rpc.diagnostics.get(documentKey(uri));
                        if (current && (current.version === undefined || current.version >= document.version) && Date.now() - current.receivedAt >= 200) {
                            published = current;
                            break;
                        }
                        await new Promise(resolve => setTimeout(resolve, 50));
                    }
                    value = { items: published?.diagnostics ?? [], complete: !!published, pending: !published, truncated: published?.truncated ?? false };
                }
                return { available: true, language, path: file, version: document.version, ...value, items: value.items.slice(0, limit), truncated: value.truncated || value.items.length > limit, positionEncoding: 'utf-16', lineBase: 0 };
            }
            if (args.action === 'symbols')
                value = await server.rpc.request('textDocument/documentSymbol', { textDocument }, signal);
            else {
                const lines = document.text.split(/\r?\n/), line = (args.line ?? 0) - 1, character = (args.column ?? 0) - 1;
                if (line < 0 || line >= lines.length || character < 0 || character > lines[line].length)
                    throw Error('Укажите существующие line и column, начиная с 1 (UTF-16).');
                const provider = { definition: 'definitionProvider', references: 'referencesProvider', hover: 'hoverProvider' }[args.action];
                if (!server.capabilities[provider])
                    return { available: true, supported: false, language, action: args.action };
                value = await server.rpc.request('textDocument/' + args.action, { textDocument, position: { line, character }, ...(args.action === 'references' ? { context: { includeDeclaration: true } } : {}) }, signal);
            }
            if (args.action === 'hover')
                return { available: true, language, path: file, hover: JSON.stringify(value ?? null).slice(0, 16000), positionEncoding: 'utf-16', lineBase: 0 };
            const items = [], raw = Array.isArray(value) ? value : value ? [value] : [];
            let outside = 0;
            for (const item of raw) {
                const uri = item.targetUri ?? item.uri ?? item.location?.uri;
                if (uri) {
                    try {
                        const target = await safeDevelopmentPath(roots, fileURLToPath(uri));
                        items.push({ ...item, path: target });
                    }
                    catch {
                        outside++;
                    }
                }
                else
                    items.push(item);
            }
            // Hierarchical symbols are bounded by serialized size as well as top count.
            const selected = [];
            let size = 0;
            for (const item of items.slice(0, limit)) {
                size += JSON.stringify(item).length;
                if (size > 24000)
                    break;
                selected.push(item);
            }
            return { available: true, language, path: file, items: selected, truncated: selected.length < items.length, omittedOutsideProject: outside, positionEncoding: 'utf-16', lineBase: 0 };
        });
        server.queue = task;
        try {
            return await task;
        }
        finally {
            server.busy--;
            if (!server.busy) {
                server.idle = setTimeout(() => { if (!server.busy) {
                    this.servers.delete(server.key);
                    void this.dispose(server);
                } }, 300000);
                server.idle.unref();
            }
        }
    }
    async close() { await Promise.all([...this.servers.values()].map(server => this.dispose(server))); this.servers.clear(); }
}
