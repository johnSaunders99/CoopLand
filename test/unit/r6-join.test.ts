import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, test, vi } from 'vitest';
import path from 'node:path';
import { Service } from '../../src/main/service';
import { Store } from '../../src/main/store';
import * as claude from '../../src/main/providers/claude';
import { PlanDiff } from '../../src/renderer/task-plan-diff';
import { fresh } from '../../src/shared/tasks';
import { tr } from '../../src/shared/i18n';
import { modelEntry, modelEfforts } from '../../src/shared/agents';
import { tempDir } from '../fixtures/temp-dir';

vi.mock('../../src/main/stamp', () => ({ readStamp: async () => ({ error: 'notRepo' }) }));
let live: Service | undefined;
function open() {
    expect(process.env.COOPLAND_FAKE).toBe('1');
    const dir = tempDir(path.resolve('.cache/test/r6-join-'));
    vi.stubEnv('COOPLAND_DATA', dir);
    const db = new Store(dir);
    db.settings.checkpoints.enabled = false;
    db.configure(db.settings);
    return (live = new Service(db, () => {}));
}
afterEach(() => {
    live?.close();
    live = undefined;
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.useRealTimers();
});

test('41 retained and four full-access proposals: render long comparisons without mutating or granting', () => {
    const s = open(),
        island = s.db.settings.islands[0].id;
    const row = (key: string) => ({ ...fresh(island, key), title: 'Check ' + key, brief: 'Original ' + key });
    const prior = Array.from({ length: 41 }, (_, i) => row('H' + i));
    const next = Array.from({ length: 4 }, (_, i) => ({
        ...row('N' + i),
        dependsOn: [i ? 'N0' : 'H1'],
        brief: 'Context '.repeat(320) + 'END-' + i,
    }));
    const current = [...prior, ...next],
        saved = structuredClone(current);
    const incoming = [
        ...prior,
        ...next.map((r, i) => ({
            ...r,
            permission: 'full' as const,
            brief: r.brief.replace('END-', 'REVISED-'),
            deliverables: ['out/' + 'path-'.repeat(35) + i + '.txt'],
        })),
    ];
    const html = renderToStaticMarkup(createElement(PlanDiff, { s: s.snapshot(), current, incoming }));
    expect(html.match(/class="plan-change"/g)).toHaveLength(4);
    const text = html.replace(/<[^>]+>/g, '');
    for (let i = 0; i < 4; i++) {
        expect(html).toContain(incoming[41 + i].deliverables[0]);
        expect(text).toContain('END-' + i);
        expect(text).toContain('REVISED-' + i);
    }
    expect(html.split(tr('chat.fullAccess')).length - 1).toBeGreaterThanOrEqual(4);
    expect(current).toEqual(saved);
    expect(s.active.size).toBe(0);
});

test('empty quota at reset, then a profile switch withdraws old catalog and metering without prompting', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const s = open(),
        i = s.db.settings.islands.find(x => x.provider === 'claude')!,
        id = i.id;
    const send = vi.spyOn(claude.Claude.prototype, 'send').mockResolvedValue(undefined);
    const read = vi
        .spyOn(claude, 'readClaude')
        .mockImplementation(async (a, _, h) => h.quota!(a.id, 'claude-usage', {}));
    s.hooks.models(id, [{ model: 'alpha', default: true, efforts: ['high'] }]);
    const old = modelEntry(i, s.models[id], 'alpha');
    expect(modelEfforts(i, old)).toEqual(['high']);
    const reset = Date.now() + 120000;
    s.hooks.quota!(id, 'claude-event', {
        status: 'rejected',
        unifiedWindows: { five_hour: { utilization: 1, resetsAt: reset / 1000 } },
    });
    expect(s.limits.values[id].allowed).toBe(false);
    vi.setSystemTime(reset + 60000);
    await s.quota(id, 'refresh');
    expect(read).toHaveBeenCalledOnce();
    expect(s.limits.values[id].allowed).toBeNull();
    const config = structuredClone(s.db.settings);
    config.islands.find(a => a.id === id)!.home = s.db.root;
    s.settings(config);
    expect(s.snapshot().models[id]).toBeUndefined();
    expect(modelEfforts(i, old)).toEqual([]);
    expect(s.snapshot().quota?.[id]).toBeUndefined();
    expect(send).not.toHaveBeenCalled();
    expect(s.active.size).toBe(0);
});
