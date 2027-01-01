import type { Council, Entry } from './council';

// 150-TABLE: MCP access to the existing formal council (CouncilRunner), not to
// ad-hoc workers. These are pure definitions shared by the main process and tests.
// WIRE registers the schemas and routes calls to src/main/council-tools.ts.
//
// Invariants (docs/design/night150/contract.md I1–I6):
// - A council result, a unanimous review or a synthesis is advice, never approval.
//   Only the user decides in CoopLand; MCP responses carry approved: false.
// - Visible is not callable: every call re-checks the caller, the council and the grant.
// - Grants come only from the local CoopLand window (IPC). No MCP argument creates,
//   widens or extends one. Without a covering grant, start only previews.
// - Read tools (preview, status, result, handback) have no side effects.

export const councilToolsVersion = 'night150/table-1';

// read: zero side effects. convene: spends model calls (start, retry); needs a covering
// local grant and a writable turn. origin: only reduces work (stop).
export type CouncilToolAccess = 'read' | 'convene' | 'origin';

// The window the user allowed an agent to convene in, and nothing more.
export type CouncilGrant = {
    id: string;
    source: 'local';
    origin: string;
    project?: string;
    task?: string;
    // Seat and synthesis islands. Each must enforce read-only, or appear in textOnly.
    islands: string[];
    // ACP islands the user explicitly accepted as text-only seats (no folder, no tools, no files).
    textOnly: string[];
    rounds: 1 | 2;
    // Token ceiling per council. Counts reported usage only; never null on this path.
    cap: number;
    uses: number;
    councils: string[];
    createdAt: number;
    expiresAt: number;
    revokedAt?: number;
};
export type CouncilRequest = {
    // New wire receipts survive grant housekeeping and ambiguous delivery.
    pinned?: true;
    version?: string;
    key: string; // fingerprint(thread, requestId); never the raw request ID
    digest: string;
    op: 'start' | 'retry';
    thread: string;
    council: string;
    grant: string;
    at: number;
};

export const sameOrigin = (g: CouncilGrant, th: { id: string; task?: string; project: string }) =>
    g.origin === th.id && (!g.project || g.project === th.project) && g.task === th.task;
export const grantLimits = {
    islands: 6,
    textOnly: 4,
    uses: 5,
    minutes: 1440,
    grants: 200,
    requests: 1000,
} as const;

export type GrantState = 'active' | 'used' | 'revoked' | 'expired';
export function grantState(g: CouncilGrant, now: number): GrantState {
    if (g.revokedAt !== undefined) return 'revoked';
    if (now >= g.expiresAt || now < g.createdAt) return 'expired';
    return g.councils.length >= g.uses ? 'used' : 'active';
}

export type CouncilAsk = {
    origin: string;
    islands: string[];
    // ACP islands in the request. They need explicit text-only consent in the grant.
    acp: string[];
    rounds: number;
    cap: number;
};
export type GrantMiss =
    'none' | 'origin' | 'revoked' | 'expired' | 'used' | 'island' | 'text_only' | 'rounds' | 'cap';
// A retry continues a council the grant already covers, so it does not consume a use.
export function councilCovers(
    g: CouncilGrant | undefined,
    ask: CouncilAsk,
    now: number,
    retry = false,
): { ok: true } | { ok: false; miss: GrantMiss } {
    const miss = (m: GrantMiss) => ({ ok: false as const, miss: m });
    if (!g) return miss('none');
    if (g.origin !== ask.origin) return miss('origin');
    const state = grantState(g, now);
    if (state === 'revoked' || state === 'expired') return miss(state);
    if (state === 'used' && !retry) return miss('used');
    if (!ask.islands.every(i => g.islands.includes(i))) return miss('island');
    if (!ask.acp.every(i => g.textOnly.includes(i))) return miss('text_only');
    if (ask.rounds > g.rounds) return miss('rounds');
    if (!Number.isSafeInteger(ask.cap) || ask.cap > g.cap) return miss('cap');
    return { ok: true };
}

// Changes whenever a slot, the phase or the user decision changes. Handback and
// retry must quote it, so a resent or stale call cannot act on a different state.
export function councilVersion(c: Council) {
    const count = (s: Entry['status']) => c.entries.filter(e => e.status === s).length;
    return [
        c.round,
        c.entries.length,
        count('completed'),
        count('failed'),
        c.phase,
        c.pausedFor ?? '',
        c.decision?.seat ?? '',
    ].join('.');
}
export const seatLetter = (seat: number) => (seat < 0 ? 'S' : String.fromCharCode(65 + seat));

// Mirrors the start_worker rule in collab-mcp: an agent-initiated send to other providers
// must not carry recognizable credentials or personal paths. Reject, never rewrite.
const secret =
    /clmcp_|\b(?:sk-[\w-]{20,}|gh[pousr]_[\w]{20,}|Bearer\s+[\w.+/=-]{12,})|-----BEGIN [^\n-]*PRIVATE KEY-----|[\\/](?:Users|home)[\\/][^\\/\s]+[\\/]|[\w.+-]@[\w.-]{1,253}\.[a-z]{2,}/i;
export const sensitive = (s: string | undefined) => !!s && secret.test(s);

// JSON schemas in the collab-mcp dialect: every object closes additionalProperties,
// every integer has minimum and maximum, every array has maxItems.
const str = (maxLength: number) => ({ type: 'string', minLength: 1, maxLength });
const id = str(128);
const requestId = {
    ...str(128),
    description: 'Unique in this chat. Reuse only to retry the identical request.',
};
const seat = {
    type: 'object',
    additionalProperties: false,
    required: ['island'],
    properties: {
        island: { ...str(150), description: 'ID from coopland_list_islands' },
        model: { type: 'string', minLength: 0, maxLength: 150 },
        effort: { type: 'string', minLength: 0, maxLength: 24 },
    },
};
const proposal = {
    grant: { ...id, description: 'Optional grant ID from council_status. Omit to use any covering grant.' },
    question: str(32000),
    base: { ...str(8000), description: 'Optional version or context text. Sent to every seat.' },
    seats: { type: 'array', minItems: 2, maxItems: 3, items: seat },
    synthesis: seat,
    rounds: { type: 'integer', minimum: 1, maximum: 2 },
    cap: { type: 'integer', minimum: 1000, maximum: 100000000 },
};
const version = { ...str(64), description: 'version from council_status or council_result' };
function tool(name: string, description: string, properties: Record<string, any>, required: string[] = []) {
    return {
        name: 'coopland_council_' + name,
        description,
        inputSchema: { type: 'object', properties, required, additionalProperties: false },
    };
}
export const councilTools = [
    tool(
        'preview',
        'Preview a read-only council in this chat: 2–3 seats on different islands review each other, an optional synthesis seat combines. Shows cost estimate, seat capability and whether a grant from the user covers it. No side effects.',
        proposal,
        ['question', 'seats', 'rounds'],
    ),
    tool(
        'start',
        'Start that council only within a grant the user created in CoopLand for this chat. Without one, returns started=false and a preview; ask the user. Seats are read-only; ACP islands only as consented text seats. Sends only question and base: no history, files, images or tools. Retry the identical request for its outcome.',
        { requestId, ...proposal },
        ['requestId', 'question', 'seats', 'rounds'],
    ),
    tool(
        'status',
        'Status of a council this chat started through MCP, or omit council to list them with grants. Usage counts reported tokens; unknown is null, not zero.',
        { council: id },
    ),
    tool(
        'result',
        'Per-seat sources, proposals, peer reviews, synthesis and disagreements. Hidden while seats are running. Consensus is advice, never approval; only the user decides.',
        { council: id, round: { type: 'integer', minimum: 1, maximum: 2 } },
        ['council'],
    ),
    tool(
        'retry',
        'Re-run only the failed or missing seats of a paused council at the exact version, within its grant. Retry the identical request for its outcome.',
        { requestId, council: id, version, cap: proposal.cap },
        ['requestId', 'council', 'version'],
    ),
    tool(
        'stop',
        'Stop a running or paused council. A result waiting for the user cannot be stopped from here. Late replies are recorded, not used.',
        { council: id },
        ['council'],
    ),
    tool(
        'handback',
        'Return a finished council to this chat as an editable cited draft for the user. Writes nothing, decides nothing and creates no task. Quote round and version.',
        {
            council: id,
            round: { type: 'integer', minimum: 1, maximum: 2 },
            version,
            seat: {
                type: 'integer',
                minimum: -1,
                maximum: 2,
                description: '0–2 for one proposal, -1 for the synthesis; omit for all',
            },
        },
        ['council', 'round', 'version'],
    ),
];
const access: Record<string, CouncilToolAccess> = {
    coopland_council_preview: 'read',
    coopland_council_status: 'read',
    coopland_council_result: 'read',
    coopland_council_handback: 'read',
    coopland_council_start: 'convene',
    coopland_council_retry: 'convene',
    coopland_council_stop: 'origin',
};
export const councilToolAccess = (name: string): CouncilToolAccess | undefined =>
    Object.hasOwn(access, name) ? access[name] : undefined;

function valid(p: any, v: any): boolean {
    switch (p.type) {
        case 'integer':
            return Number.isSafeInteger(v) && v >= p.minimum && v <= p.maximum;
        case 'string':
            return (
                typeof v === 'string' &&
                ((p.minLength === 0 && v === '') || !!v.trim()) &&
                !v.includes('\0') &&
                v.length <= p.maxLength
            );
        case 'array':
            return (
                Array.isArray(v) &&
                v.length >= (p.minItems ?? 0) &&
                v.length <= p.maxItems &&
                v.every(item => valid(p.items, item))
            );
        case 'object':
            return (
                !!v &&
                typeof v === 'object' &&
                !Array.isArray(v) &&
                p.required.every((key: string) => Object.hasOwn(v, key)) &&
                Object.entries(v).every(
                    ([key, value]) => Object.hasOwn(p.properties, key) && valid(p.properties[key], value),
                )
            );
        default:
            return false;
    }
}
// Same rules as collab-mcp validate(). Unknown fields (approve, grant scopes, attachments,
// images, history) fail here, so a model can never widen what the user allowed.
export function checkCouncilArgs(name: string, args: unknown) {
    const schema = councilTools.find(t => t.name === name)?.inputSchema;
    if (!schema) throw Error('unknown_tool');
    if (!valid(schema, args)) {
        const bad =
            args && typeof args === 'object' && !Array.isArray(args)
                ? (Object.keys(args).find(
                      k =>
                          !Object.hasOwn(schema.properties, k) ||
                          !valid(schema.properties[k], (args as any)[k]),
                  ) ?? schema.required.find(k => !Object.hasOwn(args, k)))
                : undefined;
        throw Error('invalid_argument' + (bad && /^\w{1,32}$/.test(bad) ? ': ' + bad : ''));
    }
}

// Reviews can agree and still be wrong. Report the split, never collapse it into a decision.
export function reviewTally(recommendations: { by: number; recommend: number }[]) {
    const votes = new Map<number, number>();
    for (const r of recommendations) votes.set(r.recommend, (votes.get(r.recommend) ?? 0) + 1);
    const top = [...votes.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0];
    const tie = top && [...votes.values()].filter(n => n === top[1]).length > 1;
    return {
        recommendations: recommendations.map(r => ({
            by: seatLetter(r.by),
            recommend: seatLetter(r.recommend),
        })),
        leading: top && !tie ? seatLetter(top[0]) : null,
        votes: top ? top[1] : 0,
        of: recommendations.length,
        unanimous: recommendations.length > 1 && votes.size === 1,
        split: votes.size > 1,
    };
}
