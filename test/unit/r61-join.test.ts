import { createElement as h } from 'react';
import { renderToStaticMarkup as render } from 'react-dom/server';
import { afterEach, expect, test, vi } from 'vitest';
import path from 'node:path';
import fs from 'node:fs';
import { Service } from '../../src/main/service';
import { Store } from '../../src/main/store';
import { claudeModels } from '../../src/main/model-probe';
import * as claude from '../../src/main/providers/claude';
import { PlanChecks } from '../../src/renderer/task-preflight';
import { QuotaNav } from '../../src/renderer/quota';
import { ModelFields } from '../../src/renderer/model-fields';
import { fresh, type Input } from '../../src/shared/tasks';
import { workTitle } from '../../src/shared/work-title';
import { catalogs, languages, tr } from '../../src/shared/i18n';
import { tempDir } from '../fixtures/temp-dir';

vi.mock('../../src/main/stamp', () => ({ readStamp: async () => ({ error: 'notRepo' }) }));
let current: Service | undefined;
afterEach(() => {
    current?.close();
    current = undefined;
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
});
function setup() {
    expect(process.env.COOPLAND_FAKE).toBe('1');
    const root = tempDir(path.resolve('.cache/test/r61-join-'));
    vi.stubEnv('COOPLAND_DATA', root);
    const db = new Store(root);
    db.settings.checkpoints.enabled = false;
    const s = (current = new Service(db, () => {}));
    const island = db.settings.islands.find(i => i.provider === 'claude')!;
    const id = island.id;
    const task = s.taskCommand({
        op: 'create',
        project: s.project(root),
        title: 'Checks',
        goal: 'Read only',
    }) as string;
    const t = s.tasks.task(task);
    const send = vi.spyOn(claude.Claude.prototype, 'send').mockResolvedValue(undefined);
    return { s, t, id, island, send };
}

test('proposed and active checks share a single environment decision; live data cannot clear a manual restriction', () => {
    const { s, t, id, send } = setup();
    const rows: Input[] = Array.from({ length: 7 }, (_, i) => ({
        ...fresh(id, 'R' + i),
        title: 'Review ' + i,
        brief: 'Inspect',
        permission: 'full',
        requires: ['desktop'],
    }));
    const snap = s.snapshot();
    snap.environments = { [t.id]: { desktop: 'forbidden' } };
    const output = (proposal: boolean) => render(h(PlanChecks, { s: snap, t, rows, proposal }));
    expect(output(false).match(/data-capability="desktop"/g)).toHaveLength(1);
    const proposal = output(true);
    expect(proposal).not.toContain('<select');
    for (const result of [output(false), proposal]) {
        expect(result).toContain(tr('qa.affected', { n: 7 }));
        expect(result).toContain(tr('preflight.forbidden'));
        expect(result).toContain(tr('preflight.blocked') + ' 7');
    }
    expect(t.assignments).toHaveLength(0);
    expect(send).not.toHaveBeenCalled();
});

test('one Claude session: late name, live meter and pinned menu survive a null refresh without another dispatch', async () => {
    const { s, t, id, island, send } = setup();
    const resolvedModel = 'claude-opus-4-6';
    s.models[id] = claudeModels([
        { value: 'opus', displayName: 'Opus', resolvedModel, supportedEffortLevels: ['high'] },
    ]);
    s.taskCommand({
        op: 'draft',
        task: t.id,
        assignments: [{ ...fresh(id), title: 'Review', brief: 'Review', model: 'opus', effort: 'high' }],
    });
    s.taskCommand({ op: 'approve', task: t.id });
    expect(send).toHaveBeenCalledOnce();
    const r = send.mock.calls[0][0];
    r.thread.remote = 'offline-session';
    const wire = new claude.Claude(s.hooks);
    wire.run = r;
    const job = {
        type: 'system',
        subtype: 'task_started',
        task_id: 'a0b11234567890cde',
        task_type: 'local_agent',
        is_backgrounded: true,
    };
    wire.message(job);
    const row = () => s.db.work[r.thread.id].find(w => w.id === job.task_id)!;
    expect(workTitle(r.thread.id, row())).toMatch(/\d{6}/);
    wire.message({
        type: 'rate_limit_event',
        session_id: r.thread.remote,
        rate_limit_info: {
            status: 'allowed',
            unifiedWindows: {
                five_hour: { utilization: 0.375, resetsAt: Math.floor(Date.now() / 1000) + 900 },
            },
        },
    });
    wire.message({ ...job, tool_use_id: 'operation', description: 'Check output' });
    expect(workTitle(r.thread.id, row())).toBe('Check output');
    const nav = () => render(h(QuotaNav, { s: s.snapshot(), open: () => {} }));
    expect(nav()).toContain('62.5%');
    vi.spyOn(claude, 'readClaude').mockImplementation(async (i, _, hooks) =>
        hooks.quota!(i.id, 'claude-usage', { rate_limits_available: true, rate_limits: null }),
    );
    await s.quota(id, 'refresh');
    expect(s.limits.values[id].claudeHistory?.[0].usedPct).toBe(37.5);
    expect(nav()).toContain('62.5%');
    expect(nav()).toContain(new Date(s.limits.values[id].claudeHistory![0].observedAt).toISOString());
    expect(nav()).not.toContain(tr('r61Meter.previous'));
    const picker = render(
        h(ModelFields, { s: s.snapshot(), island, model: 'opus', effort: 'high', onChange: vi.fn() }),
    );
    expect(picker).toContain('4.6');
    expect(picker).toContain(tr('r61Cap.alias'));
    expect(r.options.model).toBe('opus');
    expect(row()).toMatchObject({ id: job.task_id, title: 'Check output' });
    expect(send).toHaveBeenCalledOnce();
});

test('all eight catalogs keep the four fixes, including messages in older namespaces', () => {
    expect(languages).toHaveLength(8);
    for (const lang of languages)
        for (const key of [
            'qa.affected',
            'qa.onAdoption',
            'r6Meter.empty',
            'r61Meter.notConnected',
            'r61Cap.refresh',
            'r61Cap.fixed',
            'r61Work.number',
        ] as const)
            expect(catalogs[lang][key].trim().length).toBeGreaterThan(0);
});

test('both ends of the scoped refresh IPC and both board consumers are retained with the correct package identity', () => {
    const source = (f: string) => fs.readFileSync(f, 'utf8');
    const pkg = JSON.parse(source('package.json'));
    expect(pkg).toMatchObject({ name: 'coopland', productName: 'CoopLand', version: '1.5.0' });
    expect(pkg).not.toHaveProperty('cooplandPreview');
    expect(source('src/main/index.ts')).toContain(
        'refreshThreadModels: [2, svc.refreshThreadModels.bind(svc)]',
    );
    expect(source('src/preload/index.ts')).toContain("call('refreshThreadModels', thread, model)");
    for (const panel of ['task-draft', 'task-cards'])
        expect(source('src/renderer/' + panel + '.tsx')).toContain('<PlanChecks ');
    expect(source('src/renderer/settings.tsx')).toContain('import.meta.env.VITE_COOPLAND_BUILD');
    expect(source('src/main/index.ts')).not.toContain('previewRoot(app,');
});
