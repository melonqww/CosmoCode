import {runAdapterProtocol} from './adapter/protocol.mjs';
import {executeAdapter as dispatchAdapter} from './adapter/dispatch.mjs';
import {checkedPath} from './adapter/paths.mjs';
import { projectGit, observeAgentGit } from './project-git.mjs';
import { installMcpPackage, removeMcpPackage } from './mcp-packages.mjs';
import { checkSources } from './catalog-sources.mjs';
import { localMcpRequest } from "./local-mcp.mjs";
import { validateToolInput } from './tool-contracts.mjs';
import { verifyToolResult } from './verify-tool-result.mjs';
import { accessPolicy, authorize } from './access-policy.mjs';
import { checkpointBefore, checkpointAfter, checkpointAction } from './checkpoints.mjs';
import { prepareMultiPatch } from './multi-file-patch.mjs';
import { stat, lstat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
const dir = path.dirname(fileURLToPath(import.meta.url));
const executeAdapter = input => dispatchAdapter(input, dir);

export async function runAdapter(input) {
    if (input.action === "project_git")
        return projectGit(input);
    if (input.action === "catalog_refresh") {
        const state = await checkSources(input);
        return { checkedAt: state.checkedAt, errors: state.errors };
    }
    if (input.action === "mcp_package_install")
        return installMcpPackage({ ...input, onProgress: event => process.stdout.write(JSON.stringify({ progress: event }) + '\n') });
    if (input.action === "mcp_package_remove")
        return removeMcpPackage(input);
    if (input.action === "mcp_local")
        return localMcpRequest(input);
    if (['changes_list', 'changes_diff', 'changes_restore'].includes(input.action))
        return checkpointAction(input);
    if (['policy', 'execute'].includes(input.action) && input.toolSchema) {
        const error = validateToolInput(input.name, input.args ?? {}, input.toolSchema);
        if (error)
            throw new Error('Invalid tool parameters: ' + error);
    }
    if (input.action === 'policy')
        return accessPolicy(input);
    if (input.action === 'execute')
        input = await authorize(input);
    // A missing parent is a known pre-dispatch failure, not an uncertain write.
    // Keep this before checkpoints and before contacting the filesystem server.
    if (input.action === 'execute' && input.name === 'write_file') {
        const target = await checkedPath(input, input.args.path, true);
        try {
            if (!(await lstat(path.dirname(target))).isDirectory()) {
                return { isError: true, executed: false, error: { code: 'ENOTDIR', message: 'The parent path is not a directory.' }, verification: { status: 'failed', kind: 'preflight', changed: false } };
            }
        } catch (error) {
            if (error.code !== 'ENOENT') throw error;
            return { isError: true, executed: false, error: { code: 'ENOENT', message: 'Parent directory does not exist. Create the requested parent directory inside the authorized project, then retry this write.' }, verification: { status: 'failed', kind: 'preflight', changed: false } };
        }
    }
    // A missing or non-directory working path is a known pre-dispatch failure,
    // not an uncertain command execution. Keep this before checkpoints/exec.
    if (input.action === 'execute' && input.name === 'run_command') {
        try {
            const cwd = await checkedPath(input, input.args.path);
            if (!(await stat(cwd)).isDirectory()) {
                return { isError: true, executed: false, error: { code: 'ENOTDIR', message: 'Рабочий путь должен быть папкой.' }, verification: { status: 'failed', kind: 'preflight', changed: false } };
            }
        } catch (error) {
            if (error.code === 'ENOENT') {
                return { isError: true, executed: false, error: { code: 'ENOENT', message: `Working directory does not exist: ${input.args.path}. Use "." or an existing directory inside the project root.` }, verification: { status: 'failed', kind: 'preflight', changed: false } };
            }
            throw error;
        }
    }
    if (input.action === 'execute' && input.name === 'apply_patch') {
        try {
            input.preparedPatch = await prepareMultiPatch(input);
        }
        catch (error) {
            return { isError: true, error: error.message, executed: false, verification: { status: 'failed', kind: 'preflight', changed: false } };
        }
    }
    const changes = input.action === 'execute' && ['write_file', 'edit_file', 'apply_patch', 'create_directory', 'delete_path', 'run_command'].includes(input.name) && input.args?.dryRun !== true && input.readOnlyCommand !== true && input.checkpointDir;
    if (!changes)
        return verifyToolResult(input, await executeAdapter(input));
    const checkpoint = await checkpointBefore(input);
    let result;
    try {
        result = input.name === 'run_command' ? await observeAgentGit(path.resolve(input.roots[0], input.args.path ?? '.'), input.args.command, input.requestId, () => executeAdapter(input)) : await executeAdapter(input);
    }
    catch (error) {
        await checkpointAfter(input, checkpoint);
        throw error;
    }
    const checkpointEffect = await checkpointAfter(input, checkpoint);
    return verifyToolResult(input, result && typeof result === 'object' ? { ...result, checkpointEffect } : result);
}
if (process.argv[2] !== "--library") await runAdapterProtocol(runAdapter);
