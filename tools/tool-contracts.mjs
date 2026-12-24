import {validateWorkbookArgs} from './xlsx-schema.mjs';
import { designOptions, validateSlides } from './document-validation.mjs';
import { blocks } from './document-content.mjs';
import { validateWordEdits, validateWordSource } from './word-edit-contract.mjs';
// Bounded JSON Schema validation shared by the UI and the native adapter.
// No coercion: a wrong parameter must be repaired before permissions or execution.
export function validateArguments(schema, value, maxVisits = 20000) {
    const root = schema;
    let visits = 0;
    function check(s, v, where, depth = 0) {
        if (++visits > maxVisits || depth > 40)
            return where + ': parameters exceed validation limits';
        if (s === true)
            return null;
        if (s === false)
            return where + ': value is not allowed';
        if (!s || typeof s !== 'object')
            return where + ': missing tool schema';
        if (s.$ref) {
            if (!s.$ref.startsWith('#/'))
                return where + ': unsupported schema reference';
            let ref = root;
            for (const part of s.$ref.slice(2).split('/'))
                ref = ref?.[part.replace(/~1/g, '/').replace(/~0/g, '~')];
            return check(ref, v, where, depth + 1);
        }
        if (s.allOf)
            for (const variant of s.allOf) {
                const error = check(variant, v, where, depth + 1);
                if (error)
                    return error;
            }
        if (s.anyOf && !s.anyOf.some(variant => !check(variant, v, where, depth + 1)))
            return where + ': provide one allowed form (' + s.anyOf.map(variant => check(variant, v, where, depth + 1)).filter(Boolean).slice(0, 3).join('; ') + ')';
        if (s.oneOf && s.oneOf.filter(variant => !check(variant, v, where, depth + 1)).length !== 1)
            return where + ': must match one allowed form';
        if (s.not && !check(s.not, v, where, depth + 1))
            return where + ': forbidden value';
        const types = Array.isArray(s.type) ? s.type : s.type ? [s.type] : [];
        const matches = type => type === 'null' ? v === null : type === 'array' ? Array.isArray(v) : type === 'object' ? v !== null && typeof v === 'object' && !Array.isArray(v) : type === 'integer' ? Number.isSafeInteger(v) : type === 'number' ? typeof v === 'number' && Number.isFinite(v) : typeof v === type;
        if (types.length && !types.some(matches))
            return where + ': expected ' + types.join(' or ');
        if (s.enum && !s.enum.some(item => JSON.stringify(item) === JSON.stringify(v)))
            return where + ': expected one of ' + s.enum.slice(0, 12).map(item => JSON.stringify(item).slice(0, 120)).join(', ') + (s.enum.length > 12 ? ', ...' : '');
        if ('const' in s && JSON.stringify(s.const) !== JSON.stringify(v))
            return where + ': unexpected constant';
        if (typeof v === 'string') {
            if (v.length < (s.minLength ?? 0) || v.length > (s.maxLength ?? Infinity))
                return where + ': string length is outside the allowed range';
            if (s.pattern) {
                try {
                    if (!new RegExp(s.pattern, 'u').test(v))
                        return where + ': invalid string format; must match ' + String(s.pattern).slice(0, 240);
                }
                catch {
                    return where + ': unsupported pattern';
                }
            }
        }
        if (typeof v === 'number') {
            if (v < (s.minimum ?? -Infinity) || v > (s.maximum ?? Infinity) || typeof s.exclusiveMinimum === 'number' && v <= s.exclusiveMinimum || typeof s.exclusiveMaximum === 'number' && v >= s.exclusiveMaximum)
                return where + ': number is outside the allowed range';
            if (s.multipleOf && Math.abs(v / s.multipleOf - Math.round(v / s.multipleOf)) > 1e-9)
                return where + ': invalid numeric step';
        }
        if (Array.isArray(v)) {
            if (v.length < (s.minItems ?? 0) || v.length > (s.maxItems ?? Infinity))
                return where + ': invalid array size';
            if (s.uniqueItems && new Set(v.map(item => JSON.stringify(item))).size !== v.length)
                return where + ': repeated array items';
            for (let i = 0; i < v.length; i++) {
                const item = Array.isArray(s.items) ? s.items[i] : s.items;
                if (item !== undefined) {
                    const error = check(item, v[i], where + '[' + i + ']', depth + 1);
                    if (error)
                        return error;
                }
            }
        }
        else if (v && typeof v === 'object') {
            for (const required of s.required ?? [])
                if (!Object.hasOwn(v, required))
                    return where + '.' + required + ': required parameter is missing';
            for (const [key, item] of Object.entries(v)) {
                if (['__proto__', 'prototype', 'constructor'].includes(key))
                    return where + ': forbidden property';
                const property = s.properties?.[key];
                if (property !== undefined) {
                    const error = check(property, item, where + '.' + key, depth + 1);
                    if (error)
                        return error;
                }
                else if (s.additionalProperties === false)
                    return where + '.' + key + ': unknown parameter';
                else if (s.additionalProperties && typeof s.additionalProperties === 'object') {
                    const error = check(s.additionalProperties, item, where + '.' + key, depth + 1);
                    if (error)
                        return error;
                }
            }
        }
        return null;
    }
    if (!value || typeof value !== 'object' || Array.isArray(value))
        return 'args: expected an object';
    return check(schema, value, 'args');
}
export function validateToolInput(name, args, schema) {
    if (['read_word_document','edit_document'].includes(name) && args && typeof args === 'object') {
        try { validateWordSource(args); } catch(error) { return String(error.message ?? error); }
    }
    // Layout-specific diagnostics must identify rows/chart/columns, rather than
    // asking Mini to repair an irrelevant optional property first. Pure, bounded
    // validation only; no paths, permissions or writes are touched here.
    if (['create_document', 'edit_document'].includes(name) && args && typeof args === 'object' && !Array.isArray(args) && Array.isArray(args.slides)) {
        try {
            validateSlides(args.slides);
        }
        catch (error) {
            return String(error.message ?? error);
        }
    }
    if(name==='edit_spreadsheet'&&args.undo&&args.edits)return 'Choose edits OR undo:true. For normal cell changes OMIT undo; it restores the entire previous snapshot.';
    if(name==='edit_spreadsheet'&&!args.undo){try{if(!Array.isArray(args.edits)||!args.edits.length||args.edits.length>200)throw Error('edits requires 1–200 changes.');validateWorkbookArgs({sheets:[{name:'Edits',rows:args.edits.map(e=>[e.formula!==undefined?{formula:e.formula}:e.value])}]});}catch(error){return String(error.message??error);}}
    if(name==='create_spreadsheet'){try{validateWorkbookArgs(args);}catch(error){return String(error.message??error);}}
    const error = validateArguments(schema, args, name==='create_spreadsheet'?2500000:20000);
    if (error)
        return error;
    for (const key of ['path', 'url', 'query', 'command', 'documentId'])
        if (typeof args[key] === 'string' && (!args[key].trim() || args[key].includes('\0')))
            return key + ': nonempty text without NUL is required';
    if (name === 'read_multiple_files' && (!args.paths?.length || args.paths.length > 8 || args.paths.some(p => typeof p !== 'string' || !p.trim() || p.includes('\0'))))
        return 'paths: provide 1–8 nonempty file paths';
    if (name === 'read_text_file' && (args.startLine !== undefined || args.lineCount !== undefined) && (args.head !== undefined || args.tail !== undefined))
        return 'Use startLine/lineCount separately from head/tail';
    if (name === 'read_web_page') {
        try {
            const url = new URL(args.url);
            if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password)
                return 'url: public HTTP/HTTPS URL required';
        }
        catch {
            return 'url: invalid URL';
        }
    }
    if (name === 'run_command' && args.command.length > 16000)
        return 'command: maximum length is 16000';
    if (name === 'process_session') {
        if (args.action === 'start' && (typeof args.command !== 'string' || !args.command.trim()))
            return 'command is required for start';
        if (['poll', 'write', 'stop'].includes(args.action) && typeof args.sessionId !== 'string')
            return 'sessionId is required';
        if (args.action === 'write' && args.data === undefined && args.end !== true)
            return 'provide data or end=true';
        const allowed = { start: ['action', 'command', 'path', 'timeoutSeconds'], list: ['action'], poll: ['action', 'sessionId', 'cursor', 'maxEvents'], write: ['action', 'sessionId', 'data', 'end'], stop: ['action', 'sessionId'] }[args.action];
        if (allowed && Object.keys(args).some(key => !allowed.includes(key)))
            return 'parameter does not apply to this action';
    }
    if (name === 'code_intelligence' && ['definition', 'references', 'hover'].includes(args.action) && (args.line === undefined || args.column === undefined))
        return 'line and column are required, starting at 1';
    if (['create_document', 'edit_document', 'create_personal_note'].includes(name)) {
        if (name === 'edit_document' && args.edits !== undefined) {
            try { validateWordEdits(args); return null; } catch(error) { return String(error.message ?? error); }
        }
        if (name === 'edit_document' && (args.path !== undefined || args.sourceHash !== undefined)) return 'path/sourceHash require native DOCX edits.';
        const slidesOnly = name !== 'create_personal_note' && args.content === undefined && Array.isArray(args.slides) && args.slides.length > 0 && (args.format === undefined || args.format === 'pptx');
        if (!slidesOnly && (typeof args.content !== 'string' || !args.content.trim() || args.content.length > 100000))
            return 'content: provide 1–100000 characters of Markdown, or PPTX slides';
        if (name !== 'create_personal_note') {
            try {
                designOptions(args.design);
                if (typeof args.content === 'string')
                    blocks(args.content, { images: args.format === 'docx' || name === 'edit_document' && args.format === undefined });
            }
            catch (error) {
                return String(error.message ?? error);
            }
        }
    }
    return null;
}
export function outcome(name, result) {
    if (!result || typeof result !== 'object' || Array.isArray(result))
        return { status: 'failed', reason: 'Tool returned no structured result' };
    if (result.error != null || result.isError === true || result.timedOut === true || result.verification?.status === 'failed')
        return { status: 'failed', reason: result.error && typeof result.error === 'object' ? [result.error.code,result.error.message].filter(Boolean).join(': ') || 'Tool failed' : String(result.error ?? 'Tool failed') };
    if (['run_command','test_env_run','test_env_run_program'].includes(name) && (!Number.isInteger(result.exitCode) || result.exitCode !== 0))
        return { status: 'failed', reason: 'Command did not report a successful exit code' };
    if (name === 'process_session' && ['failed', 'timed_out'].includes(result.status))
        return { status: 'failed', reason: result.error ?? 'Background command failed or timed out' };
    if (name === 'process_session' && result.status === 'exited' && result.exitCode !== 0)
        return { status: 'failed', reason: 'Background command exited with code ' + result.exitCode };
    if (['test_env_create','test_env_write','test_env_copy','test_env_delete_file','test_env_fetch','write_file', 'edit_file', 'apply_patch', 'create_directory', 'delete_path', 'convert_document', 'create_document', 'edit_document', 'create_spreadsheet', 'edit_spreadsheet', 'create_personal_note', 'place_saved_image'].includes(name) && result.verification?.status !== 'verified')
        return { status: 'unverified', reason: 'Action returned, but its result was not verified. Do not repeat the mutation automatically.' };
    if (name === 'process_session' && ['running', 'starting'].includes(result.status))
        return { status: 'verified', reason: 'Session state observed; command result is not yet known. Poll before claiming success.' };
    if (name === 'code_intelligence' && (result.available === false || result.supported === false || result.pending === true))
        return { status: 'unverified', reason: result.reason ?? 'Semantic result is not available yet' };
    return { status: 'verified', reason: name === 'read_web_page' ? (result.truncated ? 'Page partially read' : 'Page read') : ['web_search', 'news_search', 'image_search'].includes(name) ? 'Search snippets only; pages have not been read' : 'Tool returned a successful result' };
}
