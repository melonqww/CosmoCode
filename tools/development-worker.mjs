import { createInterface } from 'node:readline';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ProcessSessions } from './process-sessions.mjs';
import { LanguageServers } from './lsp-client.mjs';
import { accessPolicy, authorize } from './access-policy.mjs';
import { validateToolInput } from './tool-contracts.mjs';
import { developmentTools } from './development-tools.mjs';
const directory = path.dirname(fileURLToPath(import.meta.url));
const send = value => process.stdout.write(JSON.stringify(value) + '\n');
const attachments = new Map(), requests = new Map();
async function attach(token, pid) {
    if (!Number.isInteger(pid))
        throw Error('Не удалось создать процесс.');
    await new Promise((resolve, reject) => { const timer = setTimeout(() => { attachments.delete(token); reject(Error('Native Job attachment timed out.')); }, 10000); attachments.set(token, { resolve: () => { clearTimeout(timer); resolve(); }, reject: error => { clearTimeout(timer); reject(error); } }); send({ event: 'attach', token, pid }); });
}
async function release(token, child) { send({ event: 'release', token }); child?.disconnect?.(); child?.kill(); }
const processes = new ProcessSessions(directory, attach, release), languages = new LanguageServers(directory, attach, release);
async function cancel(id) { const entry = requests.get(id); if (!entry)
    return; entry.controller.abort(); if (entry.sessionId) {
    try {
        const session = processes.sessions.get(entry.sessionId);
        if (session)
            await processes.stop(session);
    }
    catch { }
} }
async function request(id, input) {
    const entry = { controller: new AbortController() };
    requests.set(id, entry);
    try {
        if (!['process_session', 'code_intelligence'].includes(input.name))
            throw Error('Неизвестный управляемый инструмент.');
        if (!input.config?.files || input.name === 'code_intelligence' && !input.config?.code)
            throw Error('Доступ к инструменту отключён.');
        const schema = developmentTools.find(tool => tool.function.name === input.name).function.parameters;
        const error = validateToolInput(input.name, input.args ?? {}, schema);
        if (error)
            throw Error(error);
        if (input.name === 'process_session')
            input = await processes.policyInput(input);
        if (input.action === 'policy') {
            send({ id, ok: true, result: await accessPolicy(input) });
            return;
        }
        input = await authorize(input);
        const result = input.name === 'process_session' ? await processes.execute(input, entry.controller.signal) : await languages.execute(input, entry.controller.signal);
        if (input.name === 'process_session' && input.args.action === 'start')
            entry.sessionId = result.sessionId;
        if (entry.controller.signal.aborted) {
            await cancel(id);
            throw Error('Операция остановлена.');
        }
        send({ id, ok: true, result });
    }
    catch (error) {
        send({ id, ok: false, error: error.message ?? String(error) });
    }
    finally {
        entry.expiry = setTimeout(() => requests.delete(id), 30000);
        entry.expiry.unref();
    }
}
const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
lines.on('line', line => {
    if (line.length > 2 * 1024 * 1024) {
        process.exitCode = 1;
        lines.close();
        return;
    }
    try {
        const message = JSON.parse(line);
        if (message.attach) {
            const pending = attachments.get(message.attach);
            attachments.delete(message.attach);
            if (message.ok)
                pending?.resolve();
            else
                pending?.reject(Error(message.error ?? 'Не удалось защитить дерево процессов.'));
        }
        else if (message.cancel)
            void cancel(message.cancel);
        else if (message.ack) {
            const entry = requests.get(message.ack);
            clearTimeout(entry?.expiry);
            requests.delete(message.ack);
        }
        else if (typeof message.id === 'string' && message.input && !requests.has(message.id))
            void request(message.id, message.input);
    }
    catch {
        send({ event: 'protocol_error' });
    }
});
lines.on('close', async () => { for (const entry of requests.values())
    entry.controller.abort(); await Promise.allSettled([processes.close(), languages.close()]); process.exit(0); });
