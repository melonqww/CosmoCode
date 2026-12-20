import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import path from 'node:path';
export async function withServer(kind, input, operation, resourceDir) {
    const server = "filesystem.mjs";
    const transport = new StdioClientTransport({ command: process.execPath, args: [path.join(resourceDir, server), ...(kind === "files" ? input.roots : [])], stderr: "pipe", });
    const client = new Client({ name: "cosmocode", version: "0.1.0" });
    try {
        await client.connect(transport);
        return await operation(client);
    }
    finally {
        await client.close().catch(() => { });
    }
}
