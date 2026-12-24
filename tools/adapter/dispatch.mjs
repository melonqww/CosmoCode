import {placeSavedImage} from '../image-materials.mjs';
import { shellInvocation, runtimePlatform } from '../platform.mjs';
import {convertDocument} from '../conversion.mjs';
import {executeSpreadsheet} from '../spreadsheets.mjs';
import {readOfficeDocument, readAttachment} from '../document-reader.mjs';
import {executeDocument} from '../documents.mjs';
import {searchProjectCode, readCodeSection} from '../code-search.mjs';
import {applyMultiPatch} from '../multi-file-patch.mjs';
import {searchApi} from '../search-api.mjs';
import {buildCatalog, fsNames, searchNames} from './catalog.mjs';
import {checkedPath} from './paths.mjs';
import {withServer as filesystemServer} from './filesystem-server.mjs';
import {fetchPage} from './web-pages.mjs';
import {realpath, stat, rm, rmdir, lstat, readFile, writeFile} from 'node:fs/promises';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import path from 'node:path';
const exec = promisify(execFile);
export async function executeAdapter(input, resourceDir) {
    const dir = resourceDir;
    const withServer = (kind, request, operation) => filesystemServer(kind, request, operation, resourceDir);
    if (input.action === 'extract_attachment')
        return readAttachment(input);
    if (input.action === "catalog") {
        return buildCatalog(input, withServer);
    }
    const { name, args = {} } = input;
    if (name === 'apply_patch') {
        if (!input.config.files)
            throw Error('Файловый адаптер выключен.');
        return applyMultiPatch(input, input.preparedPatch);
    }
    if (name === 'process_session' || name === 'code_intelligence')
        throw Error('Этот инструмент требует управляемого native worker.');
    if (name === 'read_document') {
        if (!input.config.files)
            throw new Error('Файловый адаптер выключен.');
        return readOfficeDocument(await checkedPath(input, args.path), args);
    }
    if(name==='place_saved_image'){
        try{return await placeSavedImage(input);}catch(error){
            if(error.documentPreflight!==true)throw error;
            return {isError:true,executed:false,error:{code:'DOCUMENT_PREFLIGHT',message:String(error.message??error)},verification:{status:'failed',kind:'preflight',changed:false}};
        }
    }
    if (name === 'convert_document') return convertDocument(input);
    if (name === 'create_spreadsheet' || name === 'read_spreadsheet' || name === 'edit_spreadsheet') return executeSpreadsheet(input);
    if (name === 'create_document' || name === 'edit_document' || name === 'read_word_document') {
        try { return await executeDocument(input); }
        catch (error) {
            if (error.documentPreflight !== true) throw error;
            return {isError:true,executed:false,error:{code:'DOCUMENT_PREFLIGHT',message:String(error.message ?? error)},verification:{status:'failed',kind:'preflight',changed:false}};
        }
    }
    if (name === "delete_path" || name === "run_command") {
        if (!input.config.files)
            throw new Error("Файловый адаптер выключен.");
        if (name === "delete_path") {
            if (typeof args.path !== "string" || !args.path.trim())
                throw new Error("Укажите путь для удаления.");
            if (!Array.isArray(input.roots) || !input.roots.length)
                throw new Error("Файловые инструменты доступны только в проекте с выбранной папкой.");
            const realRoots = await Promise.all(input.roots.map(root => realpath(root)));
            const isWithinRoots = (candidate) => realRoots.some(base => {
                const relative = path.relative(base, candidate);
                return relative === "" || (!relative.startsWith(".." + path.sep) && relative !== ".." && !path.isAbsolute(relative));
            });
            const requested = path.resolve(realRoots[0], args.path);
            if (realRoots.some(base => path.relative(base, requested) === ""))
                throw new Error("Удаление корневой папки проекта запрещено.");
            const parentDir = path.dirname(requested);
            if (parentDir !== requested) {
                let realParent = null;
                try { realParent = await realpath(parentDir); } catch { realParent = null; }
                if (realParent && !isWithinRoots(realParent))
                    throw new Error("Путь находится за пределами папок проекта. Операция заблокирована.");
                if (!realParent)
                    await checkedPath(input, args.path, true);
                else {
                    const leaf = path.join(realParent, path.basename(requested));
                    if (!isWithinRoots(leaf))
                        throw new Error("Путь находится за пределами папок проекта. Операция заблокирована.");
                    if ((await lstat(leaf)).isSymbolicLink())
                        throw new Error("Удаление символических ссылок этим инструментом запрещено.");
                }
            }
            const target = await checkedPath(input, args.path);
            for (const base of realRoots)
                if (path.relative(base, target) === "")
                    throw new Error("Удаление корневой папки проекта запрещено.");
            const info = await stat(target);
            if (info.isDirectory() && args.recursive !== true)
                await rmdir(target);
            else
                await rm(target, { recursive: args.recursive === true, force: false });
            return { path: target, deleted: true, directory: info.isDirectory() };
        }
        if (typeof args.command !== "string" || !args.command.trim() || args.command.length > 16000)
            throw new Error("Укажите команду до 16000 символов.");
        const cwd = await checkedPath(input, args.path);
        if (!(await stat(cwd)).isDirectory())
            throw new Error("Рабочий путь должен быть папкой.");
        const shell = shellInvocation(args.command);
        try {
            const result = await exec(shell.file, shell.args, { cwd, encoding: "utf8", windowsHide: true, timeout: 120000, maxBuffer: 1024 * 1024 });
            return { command: args.command, cwd, stdout: result.stdout, stderr: result.stderr, exitCode: 0 };
        }
        catch (error) {
            return { command: args.command, cwd, stdout: error.stdout || "", stderr: error.stderr || error.message, exitCode: typeof error.code === "number" ? error.code : -1, timedOut: !!error.killed };
        }
    }
    if (fsNames.has(name)) {
        if (!input.config.files)
            throw new Error("Файловый адаптер выключен.");
        const parameters = { ...args };
        if (name === "read_multiple_files") {
            if (!Array.isArray(args.paths) || args.paths.length > 8)
                throw new Error("Можно читать до 8 файлов за раз.");
            parameters.paths = await Promise.all(args.paths.map(p => checkedPath(input, p)));
        }
        else
            parameters.path = await checkedPath(input, args.path, ["write_file", "create_directory"].includes(name));
        if (name === 'read_text_file' && (args.startLine !== undefined || args.lineCount !== undefined || parameters.head === undefined && parameters.tail === undefined))
            return readCodeSection(parameters.path, { ...args, startLine: args.startLine ?? 1, lineCount: args.lineCount ?? 200 });
        let preserveCrlf = false;
        if (name === "edit_file" && parameters.dryRun !== true) {
            try {
                const before = await readFile(parameters.path, "utf8");
                preserveCrlf = before.includes("\r\n") && !/(^|[^\r])\n/.test(before);
            } catch {
                preserveCrlf = false;
            }
        }
        const fsResult = await withServer("files", input, c => c.callTool({ name, arguments: parameters }));
        if (preserveCrlf && fsResult?.isError !== true && fsResult?.error == null) {
            try {
                const after = await readFile(parameters.path, "utf8");
                if (/(^|[^\r])\n/.test(after)) {
                    await writeFile(parameters.path, after.replace(/\r?\n/g, "\r\n"), "utf8");
                }
            } catch {
                // Keep MCP edit result if line-ending restoration fails unexpectedly.
            }
        }
        return fsResult;
    }
    if (name === "code_search") {
        if (!input.config.code)
            throw new Error("Поиск по коду выключен.");
        if (typeof args.query !== "string" || !args.query || args.query.length > 512)
            throw new Error("Поисковая строка должна содержать от 1 до 512 символов.");
        const root = await checkedPath(input, args.path, ["write_file", "create_directory"].includes(name));
        return searchProjectCode(path.join(dir, runtimePlatform().ripgrepName), root, args);
    }
    if (name === "read_web_page") {
        if (!input.config.pages)
            throw new Error("Чтение страниц выключено.");
        return await fetchPage(args.url);
    }
    if (searchNames.has(name)) {
        if (!input.config.web)
            throw new Error("Интернет-поиск выключен.");
        return await searchApi(input);
    }
    throw new Error("Неизвестный или запрещённый инструмент: " + name);
}
