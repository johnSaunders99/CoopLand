import { randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import path from 'node:path';
export type Endpoint = {
    url: string;
    token: string;
};
export const redact = (s: string) => s.replace(/clmcp_[a-f0-9]{64}/gi, '[redacted]');
const headers = (e: Endpoint) => ({ Authorization: `Bearer ${e.token}` });
export const claudeMcp = (e?: Endpoint) =>
    e
        ? [
              '--mcp-config',
              JSON.stringify({ mcpServers: { coopland: { type: 'http', url: e.url, headers: headers(e) } } }),
          ]
        : [];
export const codexMcp = (e?: Endpoint) =>
    e
        ? {
              config: {
                  'mcp_servers.coopland': { url: e.url, http_headers: headers(e), tool_timeout_sec: 660 },
              },
          }
        : {};
// Workers on the task board and in collaborations use the user's own Codex memory unless the island's
// "workerMemory" switch is off. Off saves the memory summary (~7-9k tokens on a worker's first request) and keeps
// short-lived worker threads out of it. Per thread only: the user's config.toml is never written, and their own
// conversations always keep memory.
export const codexWorkerConfig = (
    t: { assignment?: string; delegatedFrom?: unknown },
    island?: { workerMemory?: boolean },
) =>
    (t.assignment || t.delegatedFrom) && island?.workerMemory === false
        ? { 'memories.use_memories': false, 'memories.generate_memories': false }
        : {};
// Claude workers: the same switch turns off Claude Code's auto memory (CLAUDE_CODE_DISABLE_AUTO_MEMORY, documented in
// code.claude.com/docs/en/memory). CLAUDE.md files are a separate feature and still load. Set per process, never in a file.
export const claudeWorkerEnv = (
    t: { assignment?: string; delegatedFrom?: unknown },
    island?: { workerMemory?: boolean },
) =>
    (t.assignment || t.delegatedFrom) && island?.workerMemory === false
        ? { CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' }
        : undefined;
export const codexThreadConfig = (
    t: { assignment?: string; delegatedFrom?: unknown },
    e?: Endpoint,
    island?: { workerMemory?: boolean },
) => {
    const mcp: { config?: object } = codexMcp(e),
        config = { ...mcp.config, ...codexWorkerConfig(t, island) };
    return Object.keys(config).length ? { config } : {};
};
export const acpMcp = (e?: Endpoint, http = false) =>
    !e
        ? []
        : http
          ? [
                {
                    type: 'http',
                    name: 'coopland',
                    url: e.url,
                    headers: [{ name: 'Authorization', value: headers(e).Authorization }],
                },
            ]
          : [
                {
                    name: 'coopland',
                    command: process.execPath,
                    args: [
                        path.basename(__dirname) === 'main' &&
                        path.basename(path.dirname(__dirname)) === 'src'
                            ? path.join(__dirname, 'collab-stdio.cjs')
                            : path.join(__dirname, 'collab-bridge.js'),
                    ],
                    env: [
                        { name: 'ELECTRON_RUN_AS_NODE', value: '1' },
                        { name: 'COOPLAND_MCP_URL', value: e.url },
                        { name: 'COOPLAND_MCP_TOKEN', value: e.token },
                    ],
                },
            ];
const str = (maxLength: number) => ({ type: 'string', minLength: 1, maxLength }),
    opt = (...values: string[]) => ({ type: 'string', enum: values }),
    bool = { type: 'boolean' },
    worker = str(128);
function tool(name: string, description: string, properties: Record<string, any>, required: string[] = []) {
    return {
        name: 'coopland_' + name,
        description,
        inputSchema: { type: 'object', properties, required, additionalProperties: false },
    };
}
export const tools = [
    tool('list_islands', 'Discover available islands, capabilities, purpose and quota.', {}),
    tool(
        'read_source',
        'Read-only: the conversation this one was handed off from, oldest first. Use it when the handoff leaves out a detail you need. Returns entries from index "from" and "next" for the following page.',
        {
            from: { type: 'integer', minimum: 0, maximum: 1000000 },
            count: { type: 'integer', minimum: 1, maximum: 50 },
        },
    ),
    tool(
        'start_worker',
        'Delegate a task in this project. Omit access to inherit your permissions, including full access when the user granted it to you. Starting a worker may require user approval. Effort defaults to the island default, which can be high; pass a lower effort for small tasks.',
        {
            island: str(128),
            prompt: str(180000),
            title: str(300),
            effort: str(32),
            model: str(150),
            access: {
                ...opt('readonly', 'ask', 'full'),
                description:
                    'Omit or use ask to inherit your access. With a full-access parent, both give the worker full access (dsh stays on ask). Use readonly for review: the worker cannot edit files or ask the user to approve changes. ACP cannot guarantee readonly. Explicit full requires a full-access parent and a compatible target.',
            },
            wait: bool,
        },
        ['island', 'prompt'],
    ),
    tool(
        'send_worker',
        'Send instructions to one of your workers.',
        { worker, prompt: str(180000), behavior: opt('queue', 'steer', 'interrupt') },
        ['worker', 'prompt'],
    ),
    tool('worker_status', 'Read activity and usage.', { worker }, ['worker']),
    tool(
        'wait_worker',
        'Wait up to 50 seconds for a worker.',
        { worker, seconds: { type: 'integer', minimum: 0, maximum: 50 } },
        ['worker'],
    ),
    tool('worker_result', 'Read the latest reply and checkpoint file list.', { worker, json: bool }, [
        'worker',
    ]),
    tool('stop_worker', 'Interrupt your worker.', { worker }, ['worker']),
    tool('list_workers', 'List only your delegated threads.', {}),
];
export function validate(name: string, args: unknown) {
    const schema = tools.find(t => t.name === name)?.inputSchema;
    if (
        !schema ||
        !args ||
        typeof args !== 'object' ||
        Array.isArray(args) ||
        schema.required.some(k => !Object.hasOwn(args, k))
    )
        throw Error('Invalid tool or missing arguments');
    for (const [k, v] of Object.entries(args)) {
        const p = Object.hasOwn(schema.properties, k) && schema.properties[k];
        if (
            !p ||
            (p.type === 'string'
                ? typeof v !== 'string' ||
                  !v.trim() ||
                  v.includes('\0') ||
                  v.length > p.maxLength ||
                  redact(v) !== v ||
                  (p.enum && !p.enum.includes(v))
                : p.type === 'integer'
                  ? !Number.isInteger(v) || v < p.minimum || v > p.maximum
                  : typeof v !== p.type)
        )
            throw Error('Invalid tool argument: ' + redact(k));
    }
}
// Try complete candidates in start order; never rescan an unmatched opening brace to EOF.
export function firstObject(text: string) {
    const ends = new Map<number, number>(),
        stack: number[] = [];
    let quoted = false,
        escape = false;
    for (let i = 0; i < text.length; i++) {
        const c = text[i];
        if (!stack.length) {
            if (c === '{') stack.push(i);
            quoted = false;
            escape = false;
            continue;
        }
        if (quoted) {
            if (escape) escape = false;
            else if (c === '\\') escape = true;
            else if (c === '"') quoted = false;
        } else if (c === '"') quoted = true;
        else if (c === '{') stack.push(i);
        else if (c === '}') ends.set(stack.pop()!, i + 1);
    }
    for (const start of [...ends.keys()].sort((a, b) => a - b)) {
        try {
            return JSON.parse(text.slice(start, ends.get(start)));
        } catch {
            /* Move past malformed prose or a code example. */
        }
    }
}
export class McpServer {
    private byToken = new Map<string, string>();
    private byThread = new Map<string, string>();
    private server = createServer((q, r) => {
        void this.request(q, r).catch(() => {
            if (!r.destroyed) r.writeHead(400).end();
        });
    });
    private url?: Promise<string>;
    private closed = false;
    constructor(
        private list: (id: string) => typeof tools,
        private call: (id: string, name: string, args: any, signal: AbortSignal) => Promise<any>,
    ) {}
    async endpoint(id: string): Promise<Endpoint> {
        if (this.closed) throw Error('Server closed');
        this.url ??= new Promise((resolve, reject) => {
            this.server.once('error', reject);
            this.server.listen(0, '127.0.0.1', () => {
                const a = this.server.address();
                if (!a || typeof a === 'string' || this.closed) {
                    this.server.close();
                    reject(Error('Server closed'));
                    return;
                }
                this.server.unref();
                resolve(`http://127.0.0.1:${a.port}/mcp`);
            });
        });
        const url = await this.url;
        if (this.closed) throw Error('Server closed');
        let token = this.byThread.get(id);
        if (!token) {
            token = 'clmcp_' + randomBytes(32).toString('hex');
            this.byThread.set(id, token);
            this.byToken.set(token, id);
        }
        return { url, token };
    }
    forget(id: string) {
        this.byToken.delete(this.byThread.get(id) ?? '');
        this.byThread.delete(id);
    }
    close() {
        this.closed = true;
        this.byToken.clear();
        this.byThread.clear();
        this.server.close();
        this.server.closeAllConnections();
    }
    private async request(q: IncomingMessage, r: ServerResponse) {
        const a = this.server.address(),
            id = this.byToken.get((q.headers.authorization ?? '').replace(/^Bearer /, ''));
        if (
            !a ||
            typeof a === 'string' ||
            q.headers.host !== `127.0.0.1:${a.port}` ||
            q.headers.origin !== undefined ||
            !q.headers.authorization?.startsWith('Bearer ') ||
            !id
        ) {
            r.writeHead(403).end();
            return;
        }
        if (q.url !== '/mcp') {
            r.writeHead(404).end();
            return;
        }
        if (q.method !== 'POST') {
            r.writeHead(405, { Allow: 'POST' }).end();
            return;
        }
        const chunks: Buffer[] = [];
        let size = 0;
        for await (const chunk of q) {
            size += chunk.length;
            if (size > 1024 * 1024) {
                r.writeHead(413).end();
                return;
            }
            chunks.push(chunk);
        }
        if (this.byToken.get(q.headers.authorization!.slice(7)) !== id) {
            r.writeHead(403).end();
            return;
        }
        const m = JSON.parse(Buffer.concat(chunks).toString()),
            controller = new AbortController();
        r.once('close', () => controller.abort());
        let result: any, error: any;
        if (m?.jsonrpc !== '2.0' || typeof m.method !== 'string')
            error = { code: -32600, message: 'Invalid request' };
        else if (!('id' in m)) {
            r.writeHead(202).end();
            return;
        } else if (m.method === 'initialize')
            result = {
                protocolVersion: ['2024-11-05', '2025-03-26', '2025-06-18', '2025-11-25'].includes(
                    m.params?.protocolVersion,
                )
                    ? m.params.protocolVersion
                    : '2025-03-26',
                capabilities: { tools: {} },
                serverInfo: { name: 'coopland', version: '1' },
            };
        else if (m.method === 'tools/list') result = { tools: this.list(id) };
        else if (m.method === 'tools/call') {
            try {
                const name = m.params?.name,
                    args = m.params && Object.hasOwn(m.params, 'arguments') ? m.params.arguments : {};
                validate(name, args);
                const value = await this.call(id, name.slice(9), args, controller.signal);
                result = { content: [{ type: 'text', text: JSON.stringify(value) }] };
            } catch (e) {
                result = { isError: true, content: [{ type: 'text', text: redact((e as Error).message) }] };
            }
        } else error = { code: -32601, message: 'Method not found' };
        if (!r.destroyed)
            r.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(
                JSON.stringify({ jsonrpc: '2.0', id: m?.id ?? null, ...(error ? { error } : { result }) }),
            );
    }
}
