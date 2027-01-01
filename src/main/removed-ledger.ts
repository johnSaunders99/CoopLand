import fs from 'node:fs';
import path from 'node:path';
import { fields as countKeys } from '../shared/ledger';
import type { TurnRow } from '../shared/history';

const strings = ['thread', 'turn', 'island', 'model', 'effort', 'project', 'status'];
const allowed = new Set([
    ...strings,
    'provider',
    'kind',
    'task',
    'startedAt',
    'endedAt',
    'counts',
    'unreported',
    'cliCostUsd',
    'costEstimated',
    'includesBackground',
]);
const object = (v: unknown): v is Record<string, unknown> =>
    v !== null && typeof v === 'object' && !Array.isArray(v);
const amount = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v >= 0;
function valid(v: unknown): v is TurnRow {
    return (
        object(v) &&
        Object.keys(v).every(k => allowed.has(k)) &&
        strings.every(k => typeof v[k] === 'string') &&
        ['codex', 'claude', 'acp'].some(p => p === v.provider) &&
        ['chat', 'assignment', 'coordinator', 'auto'].some(k => k === v.kind) &&
        (v.task === undefined || typeof v.task === 'string') &&
        amount(v.startedAt) &&
        (v.endedAt === undefined || amount(v.endedAt)) &&
        typeof v.unreported === 'boolean' &&
        (v.costEstimated === undefined || typeof v.costEstimated === 'boolean') &&
        (v.includesBackground === undefined || typeof v.includesBackground === 'boolean') &&
        (v.cliCostUsd === undefined || amount(v.cliCostUsd)) &&
        (v.counts === undefined ||
            (object(v.counts) &&
                Object.entries(v.counts).every(([k, n]) => countKeys.some(c => c === k) && amount(n))))
    );
}
export function readRemovedLedger(root: string): {
    rows: TurnRow[];
    warning?: { file: string; blocked: boolean };
} {
    const name = 'ledger-removed.json',
        file = path.join(root, name);
    const locked = { rows: [], warning: { file: name, blocked: true } };
    let data: string;
    try {
        data = fs.readFileSync(file, 'utf8');
    } catch (e) {
        return (e as NodeJS.ErrnoException).code === 'ENOENT' ? { rows: [] } : locked;
    }
    try {
        const rows: unknown = JSON.parse(data);
        if (Array.isArray(rows)) return { rows: rows.filter(valid) };
    } catch {
        /* Preserve the original bytes, not the decoded string. */
    }
    let stamp = Date.now(),
        backup: string;
    do {
        backup = `ledger-removed.bad-${stamp++}.json`;
    } while (fs.existsSync(path.join(root, backup)));
    try {
        fs.renameSync(file, path.join(root, backup));
        return { rows: [], warning: { file: backup, blocked: false } };
    } catch {
        return locked;
    }
}
