// Filesystem dispatch resolves real paths, including missing descendants.
import {realpath} from 'node:fs/promises';
import path from 'node:path';
export async function checkedPath(input, target, allowNew = false) {
    if (!input.roots.length)
        throw new Error("Файловые инструменты доступны только в проекте с выбранной папкой.");
    const requested = path.resolve(input.roots[0], target || ".");
    let resolved;
    try {
        resolved = await realpath(requested);
    }
    catch (error) {
        if (!allowNew || error.code !== "ENOENT")
            throw error;
        let ancestor = path.dirname(requested);
        let suffix = path.basename(requested);
        for (;;) {
            try {
                resolved = path.join(await realpath(ancestor), suffix);
                break;
            }
            catch (e) {
                if (e.code !== "ENOENT" || ancestor === path.dirname(ancestor))
                    throw e;
                suffix = path.join(path.basename(ancestor), suffix);
                ancestor = path.dirname(ancestor);
            }
        }
    }
    for (const root of input.roots) {
        const base = await realpath(root);
        const relative = path.relative(base, resolved);
        if (relative === "" || (!relative.startsWith(".." + path.sep) && relative !== ".." && !path.isAbsolute(relative)))
            return resolved;
    }
    throw new Error("Путь находится за пределами папок проекта. Операция заблокирована.");
}
