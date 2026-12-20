// Bounded JSON request framing is independent of privileged dispatch.
export async function runAdapterProtocol(runAdapter) {
    try {
        let raw = "";
        for await (const chunk of process.stdin) {
            raw += chunk;
            if (Buffer.byteLength(raw) > 8 * 1024 * 1024)
                throw new Error("Запрос превышает 8 МБ.");
        }
        let parsed;
        try { parsed = JSON.parse(raw); }
        catch { throw new Error("Invalid adapter JSON request."); }
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || typeof parsed.action !== 'string')
            throw new Error("Invalid adapter request: action must be a string.");
        const inputCheckpointAction = parsed.action === "project_git" || parsed.action.startsWith("changes_") || parsed.action === "mcp_local" || parsed.action === "extract_attachment" || parsed.name === "read_document";
        const result = await runAdapter(parsed);
        const text = JSON.stringify(result);
        if (result && typeof result === "object" && typeof result.exitCode === "number" && text.length > 48000) {
            result.stdout = String(result.stdout ?? "").slice(0, 4000);
            result.stderr = String(result.stderr ?? "").slice(0, 2000);
            delete result.command;
            result.truncated = true;
        }
        process.stdout.write(JSON.stringify({ ok: true, result: text.length > 48000 && typeof result.exitCode !== "number" && !inputCheckpointAction ? { truncated: true, text: text.slice(0, 48000), verification: result.verification, artifact: result.artifact, error: result.error, isError: result.isError, resultMayHaveChanged: result.resultMayHaveChanged } : result }));
    }
    catch (error) {
        process.stdout.write(JSON.stringify({ ok: false, error: error.message || String(error) }));
        process.exitCode = 1;
    }
}
