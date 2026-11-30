const tool = (name, description, properties, required) => ({ type: 'function', function: { name, description, parameters: { type: 'object', properties, required, additionalProperties: false } } });
export const developmentTools = [
    tool('process_session', 'Manage background PowerShell commands. start returns a sessionId immediately; poll reads ordered stdout/stderr events using nextCursor, without repeating logs. write sends stdin; stop terminates the owned process tree. list finds this project’s sessions across turns. Commands can access outside cwd and use the same approval policy as run_command. Processes end when CosmoCode exits. Starting is not a successful build: poll until exitCode is known.', {
        action: { type: 'string', enum: ['start', 'poll', 'write', 'stop', 'list'] },
        command: { type: 'string', minLength: 1, maxLength: 16000 }, path: { type: 'string', minLength: 1 },
        sessionId: { type: 'string', minLength: 1, maxLength: 80 }, cursor: { type: 'integer', minimum: 0 },
        maxEvents: { type: 'integer', minimum: 1, maximum: 8 }, data: { type: 'string', maxLength: 16000 }, end: { type: 'boolean' },
        timeoutSeconds: { type: 'integer', minimum: 1, maximum: 86400 },
    }, ['action']),
    tool('code_intelligence', 'Semantic code navigation through a real LSP server: definitions, references, hover, symbols, diagnostics. path is a project file; line and column are 1-based UTF-16 positions, as in editors. TypeScript/JavaScript are bundled. Unsupported languages return unavailable; code_search remains lexical. Reads current disk content; never applies LSP edits or executes workspace plugins.', {
        action: { type: 'string', enum: ['definition', 'references', 'hover', 'symbols', 'diagnostics'] }, path: { type: 'string', minLength: 1 },
        line: { type: 'integer', minimum: 1 }, column: { type: 'integer', minimum: 1 }, limit: { type: 'integer', minimum: 1, maximum: 100 },
    }, ['action', 'path']),
    tool('apply_patch', 'Apply a strict unified diff to up to 32 UTF-8 project files. Read each existing target first in this task; stale or unread files are rejected. Use --- a/path and +++ b/path, /dev/null for create/delete. All files and hunks are checked before any write; no fuzzy matching or shell execution. dryRun previews without writes. Returns verified file hashes and a checkpoint for review/undo. Does not run tests.', {
        patch: { type: 'string', minLength: 1, maxLength: 1000000 }, dryRun: { type: 'boolean' },
    }, ['patch']),
];
