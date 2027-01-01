import fs from 'node:fs';
import path from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { tempDir } from '../fixtures/temp-dir';
import { AcpTurn, acpCounts } from '../../src/main/providers/acp-turn';
import { Normalizer } from '../../src/main/providers/normalize';
import { Codex } from '../../src/main/providers/codex';
import * as agy from '../../src/main/providers/agy-usage';
import { Service } from '../../src/main/service';
import { Store, uuid } from '../../src/main/store';
import { ledger, threadMeter, tokenSum } from '../../src/renderer/ledger';
import { normalizeQuota, quotaMeter, groupedUsage } from '../../src/shared/quota';
import { dispatchCheckAt } from '../../src/shared/reset-once';
import type { Event, Island } from '../../src/shared/types';

const now = Date.parse('2026-12-01T00:00:00Z');
const reset = now + 12000;
const sample = (name: string) =>
    fs
        .readFileSync('test/fixtures/cli-samples/' + name + '.jsonl', 'utf8')
        .trim()
        .split(/\r?\n/)
        .map(line => JSON.parse(line).msg);
function turn(rows: Event[], turnId: string, costBase: number | null = 0) {
    const n = new Normalizer(
        (kind, data) => {
            rows.push({ kind, data, threadId: 'one', turnId, seq: rows.length + 1, at: now + rows.length });
        },
        'island',
        undefined,
        costBase,
    );
    n.start('test');
    return n;
}
const update = (fields: Record<string, unknown>) => ({ sessionUpdate: 'usage_update', ...fields });
const done = { stopReason: 'end_turn' };
const receipt = { inputTokens: 1200, outputTokens: 340, totalTokens: 1540 };

test('OpenCode: parent cost includes children but prompt tokens do not; replay and reopen replace', () => {
    const rows: Event[] = [];
    const a = new AcpTurn(turn(rows, 'a'));
    const first = update({
        used: 1540,
        size: 200000,
        cost: { amount: 0.012, currency: 'USD', extra: 'private' },
    });
    a.update(first);
    a.update(first);
    a.update(
        update({
            _meta: { 'opencode/child-session': { depth: 1 } },
            used: 555,
            cost: { amount: 25, currency: 'USD' },
        }),
    );
    expect(threadMeter(rows)).toMatchObject({
        context: { used: 1540, size: 200000 },
        sessionCost: { amount: 0.012, currency: 'USD', source: 'acp-usage-update' },
        capabilities: {
            usage: { state: 'unknown' },
            cost: { state: 'available' },
            context: { state: 'available' },
            limits: { state: 'unknown' },
        },
        credits: { state: 'unknown' },
    });
    expect(JSON.stringify(rows)).not.toContain('private');
    a.finish({ ...done, usage: receipt });
    a.finish({ ...done, usage: receipt });
    const b = new AcpTurn(turn(rows, 'b'));
    b.update(update({ used: 40, cost: { amount: 0.015, currency: 'USD' } }));
    b.update(update({ used: 41 }));
    b.finish(done);
    const again: Event[] = JSON.parse(JSON.stringify(rows));
    const bill = ledger(again);
    expect(bill.sessionCost).toMatchObject({ amount: 0.015, currency: 'USD', turnId: 'b' });
    expect(bill.total).toEqual({ input: 1200, output: 340 });
    expect(bill.missing).toBe(1);
    expect(bill.context.used).toBe(41);
    expect(ledger([...again, ...again]).total).toEqual(bill.total);
    expect(ledger([...again, ...again]).sessionCost).toEqual(bill.sessionCost);
    expect(ledger([...again, ...again.slice(0, 5)]).sessionCost).toEqual(bill.sessionCost);
    expect(threadMeter(again).capabilities.usage).toMatchObject({
        state: 'available',
        source: 'provider-event',
    });
});

test.each(['EUR', 'credits', 'XYZ', undefined])(
    'ACP zero cost with unit %s is not a dollar delta or credit',
    currency => {
        const rows: Event[] = [];
        const a = new AcpTurn(turn(rows, 'a'));
        a.update(update({ used: 0, size: 500 }));
        a.update(update({ cost: { amount: 0, currency } }));
        a.finish({ ...done, usage: {} });
        const meter = threadMeter(rows);
        expect(meter.context).toMatchObject({ used: 0, size: 500 });
        expect(meter.sessionCost?.amount).toBe(0);
        expect(meter.sessionCost?.currency).toBe(currency);
        expect(meter.credits).toEqual({ state: 'unknown' });
        expect(meter.total).toEqual({});
        expect(meter.missing).toBe(1);
        expect(meter.limits.usedPct).toBeUndefined();
    },
);

test('invalid values, withdrawal and empty receipts never create known zero', () => {
    const rows: Event[] = [];
    const a = new AcpTurn(turn(rows, 'a'));
    a.update(update({ used: 5, cost: { amount: 1 } }));
    a.update(update({ used: -1, cost: null }));
    expect(ledger(rows).sessionCost).toBeUndefined();
    for (const amount of [-1, NaN, Infinity, '0', null])
        a.update(update({ used: -1, cost: { amount, currency: 'USD' } }));
    a.finish({ ...done, usage: { inputTokens: NaN, outputTokens: -2, cachedReadTokens: 0.25 } });
    expect(ledger(rows)).toMatchObject({
        context: { used: 5 },
        missing: 1,
        sessionCost: undefined,
        total: {},
    });
    expect(acpCounts({ inputTokens: 0, outputTokens: 0, totalTokens: 0 })).toEqual({ input: 0, output: 0 });
    expect(acpCounts({ outputTokens: 2, thoughtTokens: 4 })).toEqual({});
});

test('recorded dsh context remains estimated only; agy five buckets exclude double-counted thoughts', () => {
    const rows: Event[] = [];
    const a = new AcpTurn(turn(rows, 'a'), true);
    for (const m of sample('dsh-acp-plain'))
        if (m?.params?.update?.sessionUpdate === 'usage_update') {
            a.update(m.params.update);
            a.update(m.params.update);
        }
    a.finish(done);
    expect(ledger(rows).estimatedInput).toBe(7326 + 7425 + 7988 + 8094);
    expect(tokenSum(ledger(rows).total)).toBeUndefined();
    expect(threadMeter(rows).capabilities.cost?.state).toBe('unknown');
    const b = new AcpTurn(turn(rows, 'b'));
    b.finish(sample('agy-acp-approval').find(m => m?.result?.usage).result);
    expect(tokenSum(ledger(rows).total)).toBe(36743);
    expect(ledger(rows).total).toMatchObject({ output: 245, reasoning: 205, cacheWrite: 0 });
    expect(ledger(rows).missing).toBe(1);
});

test('Claude cumulative session includes prior history; only checkpointed deltas enter the bill', () => {
    const rows: Event[] = [];
    const result = (amount: number) => ({
        type: 'result',
        subtype: 'success',
        total_cost_usd: amount,
        usage: { output_tokens: 2 },
    });
    turn(rows, 'a', null).claude(result(9));
    expect(ledger(rows).total.costUsd).toBeUndefined();
    const b = turn(rows, 'b', 9);
    b.claude({ ...result(27), parent_tool_use_id: 'child' });
    b.claude(result(9));
    b.claude(result(9));
    expect(ledger(rows).turns.get('b')).toEqual({ output: 2, costUsd: 0 });
    turn(rows, 'c', 9).claude(result(10));
    expect(ledger(rows).sessionCost).toMatchObject({ source: 'claude-result', amount: 10, currency: 'USD' });
    expect(ledger(rows).total).toEqual({ output: 6, costUsd: 1 });
});

test('recorded Codex balance string is independent of reset credits, aliases and sparse updates', () => {
    const v = sample('codex-appserver-plain').find(m => m?.result?.rateLimits).result;
    const q = normalizeQuota('i', 'codex-read', v, undefined, now);
    expect(q).toMatchObject({
        resetCredits: 1,
        credits: { balance: '0', unlimited: false, hasCredits: false },
    });
    const alias = normalizeQuota(
        'i',
        'codex-updated',
        {
            mainId: 'codex',
            rateLimits: { limitId: 'other', primary: { usedPercent: 125 }, credits: { balance: '10' } },
        },
        q,
        now + 1000,
    );
    expect(alias.windows).toHaveLength(2);
    expect(quotaMeter(alias, '', now + 1000)).toMatchObject({
        credits: { state: 'available', balance: '0', observedAt: now, source: 'codex-read' },
        resetCredits: { state: 'available', count: 1 },
        limits: { state: 'available', usedPct: 2 },
    });
    const later = now + 1800000;
    const stale = normalizeQuota(
        'i',
        'codex-updated',
        { rateLimits: { credits: null, primary: { usedPercent: 0 } } },
        alias,
        later,
    );
    expect(quotaMeter(stale, '', later)).toMatchObject({
        credits: { state: 'stale' },
        resetCredits: { state: 'stale' },
        limits: { usedPct: 0 },
    });
    expect(quotaMeter(stale, '', later).credits.balance).toBeUndefined();
    const fresh = normalizeQuota(
        'i',
        'codex-read',
        {
            ordinaryUsageAllowed: null,
            rateLimits: {
                credits: { balance: null, unlimited: true },
                individualLimit: {
                    limit: '20',
                    used: '25',
                    remainingPercent: -25,
                    resetsAt: reset / 1000,
                    raw: 'private',
                },
            },
        },
        stale,
        now,
    );
    expect(fresh.credits?.balance).toBeUndefined();
    expect(fresh.resetCredits).toBeUndefined();
    expect(quotaMeter(fresh, '', now).individualLimit).toMatchObject({
        state: 'available',
        used: '25',
        remainingPercent: -25,
        resetsAt: reset,
    });
    expect(JSON.stringify(fresh)).not.toContain('private');
    expect(fresh.allowed).toBeNull();
    expect(dispatchCheckAt(fresh, '')).toBeNull();
    expect(normalizeQuota('other', 'codex-updated', {}, q).credits).toBeUndefined();
});

test('Claude shared and family windows use their own scale, reset, and dollar cap', () => {
    const data = sample('claude-get-usage').at(-1).response.response;
    const q = normalizeQuota(
        'i',
        'claude-usage',
        {
            ...data,
            rate_limits: {
                ...data.rate_limits,
                seven_day_opus: {
                    utilization_precise: 107,
                    remaining_dollars: 0,
                    limit_dollars: 10,
                    used_dollars: 11,
                    resets_at: new Date(reset).toISOString(),
                },
            },
        },
        undefined,
        now,
    );
    expect(quotaMeter(q, 'claude-opus', now).limits.usedPct).toBe(107);
    expect(quotaMeter(q, 'claude-sonnet', now).limits.usedPct).toBe(42.5);
    expect(q.windows.find(w => w.id === 'seven_day_opus')).toMatchObject({
        remainingUsd: 0,
        limitUsd: 10,
        usedUsd: 11,
        resetsAt: reset,
    });
    expect(q.credits).toBeUndefined();
    expect(dispatchCheckAt(q, 'claude-sonnet')).toBeNull();
    expect(dispatchCheckAt(q, 'claude-opus')).toBe(reset + 60000);
    const event = normalizeQuota(
        'i',
        'claude-event',
        { status: 'allowed', unifiedWindows: { five_hour: { utilization: 0.42, resetsAt: reset / 1000 } } },
        q,
        now,
    );
    expect(quotaMeter(event, '', now).limits.usedPct).toBe(42);
    expect(quotaMeter(event, '', reset).limits.state).toBe('stale');
    expect(quotaMeter(event, '', reset).limits.usedPct).toBeUndefined();
    expect(quotaMeter(event, '', now - 1).limits.state).toBe('stale');
});

test('agy keeps shared family buckets distinct; small positive remaining fraction must not arm a wakeup', () => {
    const bucket = (id: string, remaining_fraction: number) => ({
        id,
        window: '5h',
        remaining_fraction,
        reset_time: new Date(reset).toISOString(),
    });
    const q = normalizeQuota(
        'i',
        'agy-usage',
        [
            {
                name: 'family',
                buckets: [
                    bucket('gemini-5h', 0.0001),
                    bucket('3p-5h', 0),
                    { ...bucket('gemini-weekly', 0), disabled: true },
                ],
            },
        ],
        undefined,
        now,
    );
    expect(quotaMeter(q, 'gemini', now).limits.usedPct).toBeLessThan(100);
    expect(dispatchCheckAt(q, 'gemini')).toBeNull();
    expect(dispatchCheckAt(q, 'gpt')).toBe(reset + 60000);
    expect(quotaMeter(q, 'claude', now).limits.usedPct).toBe(100);
    expect(quotaMeter(q, 'other', now).limits.usedPct).toBeUndefined();
    expect(quotaMeter(q, 'claude', reset).limits.state).toBe('stale');
    expect(groupedUsage(q, 'claude', reset)?.blocked).toBe(true);
});

let service: Service | undefined;
function open() {
    expect(process.env.COOPLAND_FAKE).toBe('1');
    const dir = tempDir(path.resolve('.cache/test/r2-meter-'));
    vi.stubEnv('COOPLAND_DATA', dir);
    const db = new Store(dir);
    db.settings.checkpoints.enabled = false;
    return (service = new Service(db, () => {}));
}
afterEach(() => {
    service?.close();
    service = undefined;
    vi.restoreAllMocks();
    vi.useRealTimers();
    vi.unstubAllEnvs();
});

test.each(['grok', 'qwen', 'opencode', 'dsh'])(
    '%s without an account source is unknown, not exhausted',
    async preset => {
        const s = open();
        const i: Island = { ...s.db.settings.islands[0], id: uuid(), provider: 'acp', preset, args: ['acp'] };
        s.db.settings.islands.push(i);
        const read = vi.spyOn(agy, 'readAgy').mockRejectedValue(Error('unexpected read'));
        s.limits.update(i.id, 'agy-usage', []);
        const q = await s.limits.refresh(i.id, true);
        expect(quotaMeter(q)).toMatchObject({ limits: { state: 'unknown' }, credits: { state: 'unknown' } });
        expect(s.limits.values[i.id]).toBeUndefined();
        expect(s.collab.quota(i)).toMatchObject({ known: false, blocked: false });
        expect(s.limits.wakeup.groups()).toEqual([]);
        expect(read).not.toHaveBeenCalled();
    },
);

test('cache shares reads, expires across reset, preserves failure and restores only on a fresh read', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(now);
    const s = open(),
        i = s.db.settings.islands[0];
    const read = vi.spyOn(Codex.prototype, 'read').mockImplementation(async () => {
        s.limits.update(i.id, 'codex-read', {
            ordinaryUsageAllowed: true,
            rateLimits: {
                credits: { balance: '0', hasCredits: false, unlimited: false, raw: 'private' },
                primary: { usedPercent: 0, resetsAt: (Date.now() + 12000) / 1000 },
            },
            rateLimitsByLimitId: { alias: { primary: { usedPercent: 105 } } },
        });
    });
    const first = await s.limits.refresh(i.id);
    expect(await s.limits.refresh(i.id)).toBe(first);
    expect(s.collab.quota(i)).toMatchObject({ known: true, blocked: false });
    expect(JSON.stringify(s.collab.quota(i))).not.toMatch(/credits|private/);
    expect(s.limits.held(i.id)).toBe(false);
    expect(read).toHaveBeenCalledTimes(1);
    vi.setSystemTime(reset);
    read.mockRejectedValueOnce(Error('offline'));
    const failed = await s.limits.refresh(i.id);
    expect(failed.observedAt).toBe(now);
    expect(quotaMeter(failed)).toMatchObject({ limits: { state: 'failed' }, credits: { state: 'failed' } });
    expect(s.collab.quota(i).known).toBe(false);
    expect(read).toHaveBeenCalledTimes(2);
    const recovered = await s.limits.refresh(i.id, true);
    expect(quotaMeter(recovered)).toMatchObject({
        limits: { state: 'available', usedPct: 0 },
        credits: { state: 'available', balance: '0' },
    });
    expect(s.limits.wakeup.groups()).toEqual([]);
    expect(read).toHaveBeenCalledTimes(3);
    const dir = s.db.root;
    s.close();
    service = new Service(new Store(dir), () => {});
    expect(quotaMeter(await service.limits.refresh(i.id)).credits.balance).toBe('0');
    expect(read).toHaveBeenCalledTimes(3);
});
