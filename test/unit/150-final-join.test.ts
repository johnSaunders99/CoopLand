import fs from 'node:fs';
import path from 'node:path';
import { createElement as h } from 'react';
import { renderToStaticMarkup as render } from 'react-dom/server';
import { afterEach, expect, test, vi } from 'vitest';
import { tempDir } from '../fixtures/temp-dir';
import { Service } from '../../src/main/service';
import { Store, uuid } from '../../src/main/store';
import { Codex } from '../../src/main/providers/codex';
import { Claude } from '../../src/main/providers/claude';
import type { Run } from '../../src/main/providers/types';
import * as probe from '../../src/main/model-probe';
import { quotaView } from '../../src/shared/quota';
import { current, fresh, validate, type Input } from '../../src/shared/tasks';
import { proposedPlan } from '../../src/shared/task-plan-diff';
import { PlanDiff } from '../../src/renderer/task-plan-diff';
import { QuotaNav } from '../../src/renderer/quota';
import { RoundDelivery } from '../../src/renderer/task-result';
import { tr } from '../../src/shared/i18n';
import { zero } from '../../src/shared/types';

vi.mock('../../src/main/stamp', () => ({ readStamp: async () => ({ error: 'notRepo' }) }));
let s: Service;
const product = 'out/guide',
    helper = 'out/report.md',
    decoy = 'out/build.zip';
afterEach(() => {
    s?.close();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
});

test('one original thread: progress, refresh, reviewed mixed round, one dispatch, selected delivery after restart', async () => {
    expect(process.env.COOPLAND_FAKE).toBe('1');
    const root = tempDir(path.resolve('.cache/test/f150-journey-'));
    vi.stubEnv('COOPLAND_DATA', root);
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() - 5000);
    const folder = path.join(root, 'sandbox');
    fs.mkdirSync(path.join(folder, 'out'), { recursive: true });
    const db = new Store(root);
    db.settings.checkpoints.enabled = false;
    db.configure(db.settings);
    s = new Service(db, () => {});
    const [c, l] = db.settings.islands,
        model = 'gpt-6.3-astra';
    const options = { model, permission: 'ask' as const, effort: 'high' };
    s.models[c.id] = [{ model, default: true, efforts: ['high'] }];
    const thread = s.create(s.project(folder), c.id, options);
    const task = s.tasks.command({
        op: 'fromThread',
        thread,
        through: 0,
        title: 'Field guide',
        goal: 'One document',
    }) as string;
    const t = s.tasks.task(task);
    t.autoDispatch = t.reportToCoordinator = false;
    t.maxParallel = 3;
    const old = {
        ...fresh(c.id, 'OLD'),
        ...options,
        title: 'Earlier',
        brief: 'First',
        writeScope: ['archive/'],
        deliverables: ['archive/prior'],
        finalProduct: 'archive/prior',
    };
    t.draft = { assignments: [old] };
    s.tasks.command({ op: 'approve', task });
    t.assignments[0].doneBy = 'user';
    t.autoDispatch = t.codexFast = true;
    const sent: Run[] = [];
    const send = async (r: Run) => {
        if (r.thread.id === thread) return;
        sent.push(r);
        r.beforePrompt!();
    };
    vi.spyOn(Codex.prototype, 'send').mockImplementation(send);
    vi.spyOn(Claude.prototype, 'send').mockImplementation(send);
    await s.interactive(thread, 'Progress', options);
    const parent = s.active.get(thread)!;
    parent.n.known.add('input');
    parent.n.set({ ...zero(), input: 8 });
    const endpoint = (await parent.getMcp!())!;
    const call = async (name: string, args: object) => {
        const res = await fetch(endpoint.url, {
            method: 'POST',
            redirect: 'error',
            headers: { Authorization: 'Bearer ' + endpoint.token },
            body: JSON.stringify({
                jsonrpc: '2.0',
                id: 1,
                method: 'tools/call',
                params: { name: 'coopland_' + name, arguments: args },
            }),
        });
        const { result } = await res.json();
        if (result.isError) throw Error(result.content[0].text);
        return JSON.parse(result.content[0].text);
    };
    const status = await call('task_status', { task, summary: true });
    expect(status.revision).toBe(t.planRevision);
    expect(sent).toEqual([]);
    expect(s.tasks.roundProducts(task).items).toEqual([]);
    const catalog = vi.spyOn(probe, 'probeModels').mockImplementation(async i => ({
        rows:
            i.id === c.id
                ? [{ model, default: true, efforts: ['high', 'persistent'], fastTier: 'priority' }]
                : [{ model: 'opus', default: true, efforts: ['high', 'max'] }],
    }));
    const meter = vi.spyOn(Codex.prototype, 'read').mockImplementation(async (island, _cwd, cb) => {
        cb!(island.id, 'codex-read', {
            ordinaryUsageAllowed: true,
            rateLimits: {
                primary: { usedPercent: 24, windowDurationMins: 300, resetsAt: Date.now() / 1000 + 3600 },
            },
        });
    });
    await Promise.all([s.refreshModels(c.id, true), s.refreshModels(l.id, true), s.quota(c.id, 'refresh')]);
    s.limits.update(l.id, 'claude-event', {
        status: 'allowed',
        unifiedWindows: { five_hour: { utilization: 0, resetsAt: Date.now() / 1000 + 3600 } },
    });
    expect(catalog).toHaveBeenCalledTimes(2);
    expect(meter).toHaveBeenCalledTimes(1);
    expect(s.models[c.id][0].efforts).toContain('persistent');
    expect(s.models[l.id][0].efforts).toContain('max');
    expect(quotaView(s.snapshot(), c).primaryRemainingPct).toBe(76);
    expect(quotaView(s.snapshot(), l)).toMatchObject({
        state: 'available',
        isLiveEvent: true,
        primaryRemainingPct: 100,
    });
    const nav = render(h(QuotaNav, { s: s.snapshot(), open: () => {} }));
    expect(nav).toContain('76%');
    expect(nav).toContain('100%');
    const row: Input = {
        ...fresh(c.id, 'BUILD'),
        title: 'Publish',
        brief: 'Prepare document',
        model,
        effort: 'persistent',
        gate: 'auto',
        writeScope: ['out/'],
        deliverables: [helper, decoy, product],
        finalProduct: product,
    };
    const other: Input = {
        ...fresh(l.id, 'CHECK'),
        title: 'Read',
        brief: 'Review',
        model: 'opus',
        effort: 'max',
        fast: false,
        gate: 'auto',
        writeScope: ['review/'],
    };
    const args = { task, revision: status.revision, requestId: uuid(), assignments: [row, other] };
    const preview = await call('append_task_round', { ...args, preview: true });
    expect(preview.routes).toMatchObject([{ fast: true }, { fast: false }]);
    expect(t.roundDraft).toBeUndefined();
    const proposed = await call('append_task_round', args);
    expect(proposed).toMatchObject({ state: 'pending_confirmation', dispatched: false });
    expect(t.roundDraft?.[1].finalProduct).toEqual(product);
    const html = render(h(PlanDiff, { s: s.snapshot(), current: [], incoming: t.roundDraft!.slice(1) }));
    for (const field of [tr('delivery.product'), product, 'opus', tr('fast.row')])
        expect(html).toContain(field);
    expect(sent).toEqual([]);
    const consent = {
        op: 'confirmPlan' as const,
        task,
        revision: t.planRevision!,
        phase: 'active' as const,
        full: [],
    };
    parent.n.end('completed');
    s.tasks.command(consent);
    await vi.waitFor(() => expect(sent.length).toBe(2));
    expect(() => s.tasks.command(consent)).toThrow();
    expect(sent[0]).toMatchObject({ preferFast: true, options: { model, effort: 'persistent' } });
    expect(sent[1]).toMatchObject({ preferFast: false, options: { model: 'opus', effort: 'max' } });
    expect(sent[0].text).toContain(tr('delivery.product') + tr('punct.colon') + product);
    for (const file of row.deliverables) fs.writeFileSync(path.join(folder, file), 'Fixture: ' + file);
    for (const r of sent) r.n.end('completed');
    await vi.waitFor(() => expect(current(t.assignments[1])?.status).toBe('completed'));
    expect(sent).toHaveLength(2);
    const list = s.tasks.roundProducts(task);
    expect(list.round).toBe(2);
    expect(list.items.map(f => f.path)).toEqual([product]);
    const strip = render(h(RoundDelivery, { t, s: s.snapshot(), conversation: true, more: () => {} }));
    expect(strip).toContain('<progress');
    expect(strip).not.toMatch(/archive\/prior|out\/|report\.md|workcard/);
    s.close();
    s = new Service(new Store(root), () => {});
    const shown: string[] = [];
    expect(s.tasks.revealProduct(task, list.items[0].key, f => shown.push(f))).toBe(true);
    expect(shown).toEqual([path.join(folder, product)]);
    fs.appendFileSync(path.join(folder, product), ' changed');
    expect(s.tasks.revealProduct(task, list.items[0].key, f => shown.push(f))).toBe(false);
    expect(shown).toHaveLength(1);
    expect(s.tasks.roundProducts(task).items).toEqual([]);
});

test('a replacement suggestion cannot undo the human choice; removing a file does not promote a helper', () => {
    const source: Input = {
        ...fresh('fixture'),
        title: 'One',
        brief: 'Build',
        writeScope: ['out/'],
        deliverables: [helper, product, decoy],
        finalProduct: helper,
    };
    const changed = { ...source, finalProduct: product };
    const next = { ...source, finalProduct: decoy };
    const propose = (old: Input, incoming: Input) => proposedPlan([old], [incoming], [source]).assignments[0];
    expect(propose(changed, next).finalProduct).toBe(product);
    expect(propose({ ...changed, finalProduct: undefined }, next).finalProduct).toBeUndefined();
    expect(propose(changed, { ...next, deliverables: [decoy] }).finalProduct).toBeUndefined();
    expect(validate([{ ...source, writeScope: [null as never] }], ['fixture']).length).toBeGreaterThan(0);
});
