import { randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import path from 'node:path';
import { councilTools, councilToolAccess } from '../shared/council-tools';
export interface BoardReader {
    active(): boolean;
    read(args: unknown): string;
}
export type Endpoint = {
    url: string;
    token: string;
    // Session cache key only. Role changes must refresh the provider's tool list
    // without breaking existing readers of the thread-scoped endpoint.
    catalog?: string;
    // Process-local filter; never serialized into CLI configuration.
    allows?: (tool: string) => boolean;
    // A process-local capability, never a bearer route or part of the provider config.
    board?: BoardReader;
    // A retired provider must not revoke a newer binding for the same thread.
    revoke?: () => void;
};
export const redact = (s: string) => s.replace(/clmcp_[a-f0-9]{64}/gi, '[redacted]');
// Only reject recognizable secrets; never edit a prompt and launch with
// different instructions. Bound the email scan on long unbroken input.
const workerSecret =
    /clmcp_|\b(?:sk-[\w-]{20,}|gh[pousr]_[\w]{20,}|Bearer\s+[\w.+/=-]{12,})|-----BEGIN [^\n-]*PRIVATE KEY-----|[\\/](?:Users|home)[\\/][^\\/\s]+[\\/]|[\w.+-]@[\w.-]{1,253}\.[a-z]{2,}/i;
// Board titles, editable models and catalog labels are not trusted CLI metadata.
export const publicText = (s: string) =>
    typeof s !== 'string' ||
    workerSecret.test(s) ||
    /\b[A-Z][A-Z0-9_]+\s*=|\$env:|process\.env\./.test(s) ||
    /\b(?:api[_-]?key|password|secret|token|authorization)["']?\s*[:=]|\bBearer\s+\S+/i.test(s)
        ? '[redacted]'
        : s;
export class WorkerFailure extends Error {
    constructor(
        readonly result: {
            code: string;
            message: string;
            workerCreated: boolean;
            worker?: string;
            retainedId?: string;
            doNotRetryAutomatically: true;
        },
    ) {
        super(JSON.stringify(result));
    }
}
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
type WorkerContext = { assignment?: string; delegatedFrom?: unknown; council?: unknown };
const memoryOff = (t: WorkerContext, island?: { workerMemory?: boolean }) =>
    (t.assignment || t.delegatedFrom || t.council) && island?.workerMemory === false;
// Workers on the task board and in collaborations use the user's own Codex memory unless the island's
// "workerMemory" switch is off. Off saves the memory summary (~7-9k tokens on a worker's first request) and keeps
// short-lived worker threads out of it. Per thread only: the user's config.toml is never written, and their own
// conversations always keep memory.
export const codexWorkerConfig = (t: WorkerContext, island?: { workerMemory?: boolean }) =>
    memoryOff(t, island) ? { 'memories.use_memories': false, 'memories.generate_memories': false } : {};
// Claude workers: the same switch turns off Claude Code's auto memory (CLAUDE_CODE_DISABLE_AUTO_MEMORY, documented in
// code.claude.com/docs/en/memory). CLAUDE.md files are a separate feature and still load. Set per process, never in a file.
export const claudeWorkerEnv = (t: WorkerContext, island?: { workerMemory?: boolean }) =>
    memoryOff(t, island) ? { CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' } : undefined;
export const codexThreadConfig = (t: WorkerContext, e?: Endpoint, island?: { workerMemory?: boolean }) => {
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
    rowFast = {
        ...bool,
        description:
            'Omit to follow the task preference on eligible Codex models only. false opts this row out on any island. true requires a current Codex Fast tier; never changes effort or access. A proposal is not approval.',
    },
    worker = str(128);
function tool(name: string, description: string, properties: Record<string, any>, required: string[] = []) {
    return {
        name: 'coopland_' + name,
        description,
        inputSchema: { type: 'object', properties, required, additionalProperties: false },
    };
}
const task = str(128),
    requestId = {
        ...str(128),
        description: 'Unique in this chat. Reuse only to retry the identical request.',
    },
    revision = { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER - 1 },
    paths = { type: 'array', maxItems: 256, items: str(4096) },
    assignments = {
        type: 'array',
        minItems: 1,
        maxItems: 128,
        items: {
            type: 'object',
            additionalProperties: false,
            required: [
                'key',
                'title',
                'island',
                'brief',
                'writeScope',
                'deliverables',
                'dependsOn',
                'permission',
                'effort',
                'gate',
            ],
            properties: {
                key: str(150),
                title: str(512),
                island: { ...str(150), description: 'ID from coopland_list_islands' },
                brief: str(32000),
                writeScope: paths,
                deliverables: paths,
                finalProduct: {
                    ...str(4096),
                    description:
                        'Optional: designate one finished product per round, using its exact path in deliverables. Omit for intermediate files, evidence and logs. No extra access.',
                },
                dependsOn: { ...paths, items: str(150) },
                permission: opt('read', 'ask', 'full'),
                effort: { type: 'string', minLength: 0, maxLength: 150 },
                model: { type: 'string', minLength: 0, maxLength: 150 },
                fast: rowFast,
                gate: opt('auto', 'review'),
                requires: {
                    type: 'array',
                    maxItems: 16,
                    items: str(40),
                    description:
                        'Required capabilities, not permissions: git, desktop, isolatedData, command, verify, write. manual marks a human check. Unknown requirements remain unverified.',
                },
                isolate: bool,
                budget: { type: ['integer', 'null'], minimum: 1000, maximum: 100000000 },
            },
        },
    };
const taskFilters = {
    task,
    round: {
        oneOf: [opt('current'), { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER }],
        description:
            'Latest approval batch ("current") or positive round number. Current includes draft rows before approval.',
    },
    assignment: { ...str(128), description: 'Exact stable assignment ID, not the display key.' },
    keys: {
        type: 'array',
        minItems: 1,
        maxItems: 128,
        items: str(150),
        description: 'Exact board keys, e.g. ["33","35"]. Filters intersect.',
    },
    summary: {
        ...bool,
        description: 'Omit assignment rows. count is task-wide; matchedCount respects filters.',
    },
    page: {
        type: 'integer',
        minimum: 1,
        maximum: Number.MAX_SAFE_INTEGER,
        description:
            'For large boards use page:1, then nextPage until null. Up to 16 matches in board order per page; totals cover all matches. Omit for legacy full detail. Not with summary:true.',
    },
};
const taskQueries = [
    tool(
        'list_tasks',
        'List formal board tasks in this project, including revision, currentRound and whether this chat coordinates them. Use task_status with summary or filters for detail.',
        {},
    ),
    tool(
        'task_status',
        'Check a formal project task. Start with summary:true or page:1. requested = board, conversation = saved chat, active = live settings. fastIntent: inherit, off, require, or not_applicable. fast is intent only; fastSupported is current Codex catalog capability (false: no tier or not applicable, null: unknown). Neither proves transmission or service. Only reported has evidence: value, source and observation time (Unix ms), null if unknown.',
        {
            ...taskFilters,
            pending: {
                ...bool,
                description:
                    'Original coordinator: include pending row IDs and editable fields. Filter by up to 8 keys for briefs.',
            },
        },
        ['task'],
    ),
    tool(
        'task_health',
        'Diagnose formal work, downstream blockers, human decisions and scheduled quota checks (Unix ms, null if none). Board status is separate from live work. Active boards stay open across rounds, even when allDone. Read-only; no provider calls.',
        taskFilters,
        ['task'],
    ),
    tool(
        'task_deliverables',
        'Check approved outputs in their actual workspace against the attempt baseline. Paths are relative to the indicated root. Withheld or unverified does not mean missing. No file contents or draft probes.',
        taskFilters,
        ['task'],
    ),
    tool(
        'task_recovery_preview',
        'Preview next steps, existing recovery queue and risks only. Actions are board guidance, not grants. Never retries, resends, refreshes quota, changes work or starts a worker.',
        taskFilters,
        ['task'],
    ),
    tool(
        'desktop_status',
        'Report evidence for this MCP request separately from Computer Use connectivity. Unknown means no supported signal, not a disconnection.',
        {},
    ),
];
const taskWrites = [
    tool(
        'create_task_draft',
        'Create one unapproved board draft with this chat as coordinator. Use revision 0. Propose permissions only; nothing starts.',
        { requestId, revision: { ...revision, maximum: 0 }, title: str(100), goal: str(32000), assignments },
        ['requestId', 'revision', 'title', 'goal', 'assignments'],
    ),
    tool(
        'update_task_draft',
        'Replace the full assignment list of this chat’s editable draft at the exact revision. Does not approve or start work.',
        { requestId, task, revision, assignments },
        ['requestId', 'task', 'revision', 'assignments'],
    ),
    tool(
        'submit_task_draft',
        'Send this chat’s draft to the user for review at the exact revision. Only the user can approve permissions and dispatch.',
        { requestId, task, revision },
        ['requestId', 'task', 'revision'],
    ),
    tool(
        'append_task_round',
        'Original coordinator only. Propose NEW rows on this active board, even if all done. Use task_status revision, unique keys, dependencies by key and list_islands model IDs. Never replaces a pending plan or starts work. preview=true validates only; otherwise await board approval. Retry identical request to read its outcome.',
        { requestId, task, revision, assignments, preview: bool },
        ['requestId', 'task', 'revision', 'assignments'],
    ),
    tool(
        'update_assignment',
        'Original coordinator only. Propose one never-started row by stable assignment ID and task_status revision. Set island, model, effort or fast (false on any island, true only on supported Codex). Moving islands resets model/effort to defaults unless supplied, never transfers full/Turbo or the old Fast override. preview=true validates only. Board confirmation required; the original schedule remains live. Retry identical request for outcome, task_status for current settings.',
        {
            requestId,
            task,
            revision,
            assignment: taskFilters.assignment,
            island: assignments.items.properties.island,
            model: assignments.items.properties.model,
            effort: assignments.items.properties.effort,
            fast: rowFast,
            preview: bool,
        },
        ['requestId', 'task', 'revision', 'assignment'],
    ),
];
// The same classification governs discovery and calls made from cached lists.
const scopeRequest = tool(
    'request_scope',
    'Current board worker only. Request additional exact files (project relative or absolute in a registered extra folder), reason and 1–60 minutes. No directories or links. Under .cache, request just one existing file in a candidate root explicitly registered on this board for this attempt. Registration, queue release and forwarding do not grant access. Only approved is permission. Repeat the identical request for its decision. If you can finish without the pending files, repeat with withdraw=true before finishing this turn. Never grants CLI access or starts work.',
    {
        requestId,
        task,
        assignment: taskFilters.assignment,
        attempt: str(128),
        revision,
        paths: { ...paths, minItems: 1, maxItems: 12 },
        reason: str(1000),
        minutes: { type: 'integer', minimum: 1, maximum: 60 },
        withdraw: bool,
    },
    ['requestId', 'task', 'assignment', 'attempt', 'revision', 'paths', 'reason', 'minutes'],
);
const attempt = str(128);
const boardViews = ['status', 'health', 'deliverables', 'result'] as const;
const boardQueries = new Set(boardViews.map(view => 'coopland_task_' + view));
export const boardQuery = (name: string) => boardQueries.has(name);
const boardFilters = {
    ...taskFilters,
    page: {
        ...taskFilters.page,
        description: 'Starts at 1 by default. Follow nextPage; not with summary:true.',
    },
    task: { ...task, description: 'Optional check against this conversation’s board. Omit to use it.' },
    view: opt(...boardViews),
    attempt,
};
const boardHelp =
    'Original coordinator only, even while subagents work. Read this board, never change it. Start with view=status (16 rows per page); view=health explains blockers, view=deliverables checks files, view=result needs the exact assignment and attempt IDs from status.';
// Only app-server can call this function. Do not add it to the HTTP registry.
export const boardReadTool = { type: 'function', ...tool('board_read', boardHelp, boardFilters, ['view']) };
// Older conversations cannot install a new dynamic tool on resume. This MCP signal
// carries no board data. Only the originating provider turn can receive a response.
export const boardReadRequest = tool(
    'request_board_read',
    boardHelp +
        ' Prefer the direct coopland_board_read function if available. Otherwise request a separate same-turn reply. The HTTP acknowledgement alone is not a result.',
    boardFilters,
    ['view'],
);
export const boardReadAck = {
    delivery: 'unconfirmed',
    message:
        'Only the original turn can receive board data separately. If none arrives, check the board. This acknowledgement does not mean work stopped or the connection dropped.',
} as const;
export class BoardReadDenied extends Error {
    constructor(readonly hint: string) {
        super('Task tools require an original project conversation');
    }
}
const identity = { task, assignment: taskFilters.assignment, attempt };
const token = { ...str(128), description: 'From the matching preview in this turn. Not a grant.' };
const actionRow = {
    type: 'object',
    additionalProperties: false,
    required: ['assignment', 'attempt', 'action'],
    properties: {
        assignment: taskFilters.assignment,
        attempt: { ...attempt, type: ['string', 'null'] },
        action: opt('stop', 'continue', 'retry', 'relay'),
        target: str(128),
        model: str(150),
        effort: str(24),
    },
};
const actions = {
    task,
    revision,
    requestId,
    rows: { type: 'array', minItems: 1, maxItems: 32, items: actionRow },
};
const round = { task, revision, requestId, assignments: { ...assignments, maxItems: 32 } };
const formalQueries = [
    tool(
        'task_events',
        'Original coordinator: read bounded progress metadata for the current assignment attempt. Pass next as afterSeq for the same attempt. No raw logs or prompts.',
        { ...identity, afterSeq: revision, limit: { type: 'integer', minimum: 1, maximum: 100 } },
        Object.keys(identity),
    ),
    tool(
        'task_result',
        'Original coordinator: latest completed reply excerpt, verification, deliverable evidence and human decision for this exact current attempt. Never decides or reads file contents.',
        identity,
        Object.keys(identity),
    ),
    tool(
        'task_receipt',
        'Original coordinator: look up a saved board receipt by original request ID. Never resends or starts work.',
        { task, requestId },
        ['task', 'requestId'],
    ),
];
const formalCommands = [
    tool(
        'task_actions_preview',
        'Original coordinator: preview one stop, or up to 32 continue (same session), retry (new session) or relay (requires target; optional model/effort). Exact current attempt IDs; null only to cancel a never-started recovery queue. No dispatch. Local board confirmation required.',
        actions,
        Object.keys(actions),
    ),
    tool(
        'execute_task_actions',
        'Execute only locally authorized rows of task_actions_preview. Send identical arguments plus token. Admission is not launch or completion. Retry only the identical request for its receipt.',
        { ...actions, token },
        [...Object.keys(actions), 'token'],
    ),
    tool(
        'task_round_preview',
        'Original coordinator: preview a bounded NEW batch for immediate dispatch on an automatic board. Explicit model, finite budget, review gate, exact files, read or ask only; dependencies must already be done. No changes. Use append_task_round for ordinary proposals.',
        round,
        Object.keys(round),
    ),
    tool(
        'execute_task_round',
        'Apply and schedule ONLY the exact task_round_preview batch confirmed locally for this turn. Same arguments plus token. Never applies an existing proposal. Retry identical request for its receipt; check task_status for progress.',
        { ...round, token },
        [...Object.keys(round), 'token'],
    ),
];
const { key: patchKey, dependsOn: _dependencies, ...patchFields } = assignments.items.properties;
const patchObject = (properties: Record<string, unknown>, required: string[]) => ({
    type: 'object',
    additionalProperties: false,
    properties,
    required,
});
const patchRound = tool(
    'patch_task_round',
    'Original coordinator only. Read task_status with pending:true first. Edit only new rows of that pending append by stable row ID, dependencies by key. Omit after to append. Preserve manual edits. Set fast:false to opt out; raising Fast on a pending row requires the board. preview=true validates without saving. Submit for board review only; never approves or dispatches. Retry identical request for its receipt.',
    {
        requestId,
        task,
        revision,
        proposal: str(128),
        preview: bool,
        ops: {
            type: 'array',
            minItems: 1,
            maxItems: 32,
            items: {
                oneOf: [
                    patchObject(
                        {
                            op: opt('add'),
                            row: assignments.items,
                            after: { ...str(128), type: ['string', 'null'] },
                        },
                        ['op', 'row'],
                    ),
                    patchObject({ op: opt('set'), row: str(128), fields: patchObject(patchFields, []) }, [
                        'op',
                        'row',
                        'fields',
                    ]),
                    patchObject({ op: opt('remove'), row: str(128) }, ['op', 'row']),
                    patchObject(
                        { op: opt('addDependency', 'removeDependency'), row: str(128), key: patchKey },
                        ['op', 'row', 'key'],
                    ),
                ],
            },
        },
    },
    ['requestId', 'task', 'revision', 'proposal', 'ops'],
);
// All formal tools require the original coordinator. The patch editor is a
// proposal, not a TaskOperations command: keep its draft route and error contract.
const operations = new Set([...formalQueries, ...formalCommands].map(t => t.name));
export const formalOperation = (name: string) => operations.has(name);
export const formalTool = (name: string) => name === patchRound.name || formalOperation(name);
const taskPermissions = new Map([
    [patchRound.name, 'write'] as const,
    [scopeRequest.name, 'worker'] as const,
    ...[...taskQueries, ...formalQueries].map(t => [t.name, 'read'] as const),
    ...[...taskWrites, ...formalCommands].map(t => [t.name, 'write'] as const),
    ...councilTools.map(t => [t.name, councilToolAccess(t.name) === 'read' ? 'read' : 'write'] as const),
]);
export const taskPermission = (name: string) => taskPermissions.get(name);
// Stable base surface used by standalone/legacy hosts. The application and
// its provider adapters opt in to the combined, role-filtered registry below.
export const tools = [
    tool(
        'list_islands',
        'Discover islands, supportsReadonly, inheritedAccess (null if incompatible) and purpose. Model and effort are worker defaults. If modelAvailable is false, do not silently substitute another. modelState or effortState stale means recheck, not removal; catalogAt/effortCheckedAt are Unix ms. Quota is cached (observedAt in Unix ms), not refreshed. Slots are shared across islands per chat or coordinated task. waiting counts project rows ready, queued, blocked or paused; null without board access.',
        {},
    ),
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
        'Delegate a task in this project. Full access always requires separate approval. If approval times out or is interrupted, report the retained ID and stop; never retry automatically. Effort defaults to the compatible island setting or CLI default.',
        {
            island: str(128),
            prompt: str(180000),
            title: str(300),
            effort: str(32),
            model: {
                ...str(150),
                description:
                    'Omit to use the target island’s worker default, even on your own island. For an explicit override use the exact models[].model string from coopland_list_islands, including any provider ID.',
            },
            access: {
                ...opt('readonly', 'ask', 'full'),
                description:
                    'Omit or use ask to inherit the current turn’s access, including full access. For readonly review choose an island with supportsReadonly: true from coopland_list_islands. Never substitute ask or full for readonly. Explicit full requires a full-access parent and a compatible target.',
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
    ...taskQueries,
    ...taskWrites,
    scopeRequest,
];
export const registeredTools = [
    ...tools,
    ...formalQueries,
    ...formalCommands,
    ...councilTools,
    patchRound,
    boardReadRequest,
];
function validArgument(p: any, v: any): boolean {
    if (Array.isArray(p.oneOf))
        return p.oneOf.filter((schema: unknown) => validArgument(schema, v)).length === 1;
    if (Array.isArray(p.type)) return p.type.some((type: string) => validArgument({ ...p, type }, v));
    switch (p.type) {
        case 'null':
            return v === null;
        case 'integer':
            return Number.isSafeInteger(v) && v >= p.minimum && v <= p.maximum;
        case 'boolean':
            return typeof v === 'boolean';
        case 'string':
            return (
                typeof v === 'string' &&
                ((p.minLength === 0 && v === '') || !!v.trim()) &&
                !v.includes('\0') &&
                v.length <= (p.maxLength ?? Infinity) &&
                redact(v) === v &&
                (!p.enum || p.enum.includes(v))
            );
        case 'array':
            return (
                Array.isArray(v) &&
                v.length >= (p.minItems ?? 0) &&
                v.length <= p.maxItems &&
                v.every(item => validArgument(p.items, item))
            );
        case 'object':
            return (
                !!v &&
                typeof v === 'object' &&
                !Array.isArray(v) &&
                p.required.every((key: string) => Object.hasOwn(v, key)) &&
                Object.entries(v).every(
                    ([key, value]) =>
                        Object.hasOwn(p.properties, key) && validArgument(p.properties[key], value),
                )
            );
        default:
            return false;
    }
}
export function validate(name: string, args: unknown) {
    const schema = registeredTools.find(t => t.name === name)?.inputSchema;
    if (
        !schema ||
        !args ||
        typeof args !== 'object' ||
        Array.isArray(args) ||
        schema.required.some(k => !Object.hasOwn(args, k))
    )
        throw Error('Invalid tool or missing arguments');
    for (const [k, v] of Object.entries(args)) {
        if (name === 'coopland_start_worker' && typeof v === 'string' && workerSecret.test(v))
            throw Error('Remove credentials and personal identifiers before delegating.');
        const p = Object.hasOwn(schema.properties, k) && schema.properties[k];
        if (!p || !validArgument(p, v)) throw Error('Invalid tool argument: ' + (p ? k : 'unknown'));
        if (
            (formalTool(name) || councilToolAccess(name) || name === boardReadRequest.name) &&
            !publicValue(v)
        )
            throw Error('sensitive_argument');
    }
}
// Never edit instructions or silently send a partially redacted result.
export function publicValue(v: unknown): boolean {
    if (typeof v === 'string') return publicText(v) === v && !workerSecret.test(v);
    return !v || typeof v !== 'object' || Object.values(v).every(publicValue);
}
// Never relay OS, provider or translated errors containing private user text.
const operationErrors = new Set([
    'board_busy',
    'board_restricted',
    'caller_not_allowed',
    'cap_reached',
    'coordinator_required',
    'council_not_found',
    'council_running',
    'dependencies',
    'draft_too_long',
    'grant_required',
    'grants_unavailable',
    'invalid_action',
    'invalid_path',
    'invalid_policy',
    'invalid_request',
    'invalid_route',
    'journal_full',
    'no_results',
    'no_slots',
    'not_paused',
    'not_ready',
    'not_running',
    'parallel_limit',
    'quota_held',
    'quota_unconfirmed',
    'receipt_not_found',
    'request_expired',
    'request_limit',
    'request_reused',
    'reservation_expired',
    'retry_unconfirmed',
    'round_limit',
    'route_denied',
    'save_failed',
    'scope_denied',
    'seat_not_found',
    'seat_unavailable',
    'sensitive_argument',
    'sensitive_result',
    'sensitive_text',
    'stale_attempt',
    'stale_preview',
    'stale_revision',
    'stale_version',
    'start_unconfirmed',
    'stop_unconfirmed',
    'task_budget',
    'token_limit',
    'unknown_usage',
    'write_conflict',
    'preview_unavailable',
    'grant_revoked',
    'grant_expired',
    'authority_drift',
    'authority_expired',
    'authority_revoked',
    'authority_off',
    'authority_timeout',
]);
function operationError(name: string, error: unknown) {
    if (error instanceof Error) {
        if (operationErrors.has(error.message)) return error.message;
        // Only bounded positions and known codes, never a row key, path or provider text.
        if (
            (name === 'coopland_task_round_preview' || name === 'coopland_execute_task_round') &&
            /^Board row [1-9]\d{0,2}: (?:fast\.unavailable|roundTool\.catalog|relay\.selectedModelDoesNotSupportThisEffort)$/.test(
                error.message,
            )
        )
            return error.message;
        // TaskPlans attaches capacity details for draft callers. Formal rounds expose only the code.
        if (
            (name === 'coopland_task_round_preview' || name === 'coopland_execute_task_round') &&
            error.message.startsWith('row_limit: ')
        )
            return 'row_limit';
    }
    return 'operation_rejected';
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
        private activeTurn?: (id: string) => object | undefined,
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
        return {
            url,
            token,
            revoke: () => {
                if (this.byThread.get(id) === token) this.forget(id);
            },
        };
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
        const run = this.activeTurn?.(id);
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
        const responseHeaders = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' };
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
            let keepAlive: NodeJS.Timeout | undefined;
            try {
                const name = m.params?.name,
                    args = m.params && Object.hasOwn(m.params, 'arguments') ? m.params.arguments : {};
                validate(name, args);
                if (this.activeTurn && run !== this.activeTurn(id)) throw Error('request_expired');
                if (name === 'coopland_start_worker') {
                    // The stdio bridge uses fetch. Send headers now and legal JSON
                    // whitespace during consent so neither header nor body idle
                    // timeouts terminate a healthy 600s wait.
                    r.setTimeout(660_000);
                    r.writeHead(200, responseHeaders);
                    r.flushHeaders();
                    keepAlive = setInterval(() => {
                        if (!r.destroyed) r.write(' ');
                    }, 60_000);
                }
                const value = await this.call(id, name.slice(9), args, controller.signal);
                if ((formalOperation(name) || councilToolAccess(name)) && !publicValue(value))
                    throw Error('sensitive_result');
                result = {
                    content: [{ type: 'text', text: JSON.stringify(value) }],
                    ...(value === boardReadAck
                        ? { structuredContent: { delivery: boardReadAck.delivery } }
                        : {}),
                };
            } catch (e) {
                result = {
                    isError: true,
                    content: [
                        {
                            type: 'text',
                            text:
                                formalOperation(m.params?.name) || councilToolAccess(m.params?.name)
                                    ? operationError(m.params.name, e)
                                    : redact((e as Error).message),
                        },
                        ...(e instanceof BoardReadDenied ? [{ type: 'text', text: e.hint }] : []),
                    ],
                    ...(e instanceof BoardReadDenied
                        ? {
                              structuredContent: {
                                  code: 'board_read_denied',
                                  requestReceived: true,
                                  computerUse: 'unknown',
                              },
                          }
                        : {}),
                    ...(e instanceof WorkerFailure ? { structuredContent: e.result } : {}),
                };
            } finally {
                clearInterval(keepAlive);
            }
        } else error = { code: -32601, message: 'Method not found' };
        if (!r.destroyed) {
            if (!r.headersSent) r.writeHead(200, responseHeaders);
            r.end(JSON.stringify({ jsonrpc: '2.0', id: m?.id ?? null, ...(error ? { error } : { result }) }));
        }
    }
}
