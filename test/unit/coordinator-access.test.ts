import { taskCatalog } from '../fixtures/effort-catalog';
import path from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { tempDir } from '../fixtures/temp-dir';
import { Store, uuid } from '../../src/main/store';
import { Service } from '../../src/main/service';
import { coordinatorAccess } from '../../src/main/task-engine';
import { tr } from '../../src/shared/i18n';
import type { Island } from '../../src/shared/types';
import { fresh } from '../../src/shared/tasks';

// A coordinator's access is chosen when the task is made and can change later; on an ACP island full access is Turbo.
let root: string, s: Service, project: string, acp: Island;
beforeEach(() => {
    root = tempDir(path.resolve('.cache/test/coordinator-'));
    vi.stubEnv('COOPLAND_DATA', root);
    vi.stubEnv('COOPLAND_SCENARIO', 'plain');
    s = new Service(new Store(root), () => {});
    const cfg = structuredClone(s.db.settings);
    cfg.checkpoints.enabled = false;
    acp = { ...cfg.islands[0], id: uuid(), provider: 'acp', args: ['acp'], name: 'Antigravity' };
    cfg.islands.push(acp);
    s.settings(cfg);
    taskCatalog(s);
    project = s.project(root);
});
afterEach(() => {
    s.close();
    vi.unstubAllEnvs();
});
const claude = () => s.db.settings.islands.find(i => i.provider === 'claude')!;
const create = (island: string, permission?: 'read' | 'ask' | 'full', goal = 'Plan it') =>
    s.tasks.task(s.tasks.command({ op: 'create', project, title: 'T', goal, island, permission }) as string);

test('which access a coordinator may have depends on its island', () => {
    expect(coordinatorAccess({ provider: 'claude' }, 'read')).toBe(true);
    expect(coordinatorAccess({ provider: 'codex' }, 'full')).toBe(true);
    expect(coordinatorAccess({ provider: 'acp' }, 'full')).toBe(true);
    expect(coordinatorAccess({ provider: 'acp' }, 'read')).toBe(false);
    expect(coordinatorAccess({ provider: 'claude' }, 'turbo')).toBe(false);
});

test('chosen when the task is made: asking stays the default; read-only is refused on ACP', () => {
    expect(create(claude().id).coordinator!.options.permission).toBe('ask');
    expect(create(claude().id, 'read').coordinator!.options.permission).toBe('read');
    expect(create(acp.id, 'full').coordinator!.options.permission).toBe('full');
    expect(() => create(acp.id, 'read')).toThrow(tr('engine.coordinatorAccess'));
});

test('manual approval keeps coordinator access separate from new chat defaults', () => {
    claude().defaultPermission = 'full';
    acp.defaultMode = 'turbo';
    for (const island of [claude(), acp]) {
        const t = create(island.id);
        t.autoDispatch = false;
        s.tasks.command({
            op: 'draft',
            task: t.id,
            assignments: [{ ...fresh(claude().id), title: 'Review', brief: 'Check' }],
        });
        s.tasks.command({ op: 'approve', task: t.id });
        expect(s.thread(t.coordinator!.thread!).options.permission).toBe('ask');
    }
});

test('changed later from the task settings, for the coordinator conversation too', async () => {
    const t = create(acp.id);
    const base = {
        op: 'settings' as const,
        task: t.id,
        title: t.title,
        autoDispatch: true,
        reportToCoordinator: true,
        maxParallel: 3,
    };
    s.tasks.command({ ...base, coordinatorPermission: 'full' });
    expect(t.coordinator!.options.permission).toBe('full');
    expect(() => s.tasks.command({ ...base, coordinatorPermission: 'read' })).toThrow(
        tr('engine.coordinatorAccess'),
    );
    expect(t.coordinator!.options.permission).toBe('full');
    const other = s.tasks.task(
        s.tasks.command({ op: 'create', project, title: 'No coordinator', goal: 'g' }) as string,
    );
    expect(() =>
        s.tasks.command({ ...base, task: other.id, title: other.title, coordinatorPermission: 'full' }),
    ).toThrow(tr('engine.coordinatorAccess'));
});

test('an ACP coordinator on Turbo plans without a single approval card', async () => {
    const t = create(acp.id, 'full', 'Plan it [[fake:twice]]');
    await s.tasks.command({ op: 'plan', task: t.id });
    const th = s.thread(t.coordinator!.thread!);
    await vi.waitFor(() => expect(s.active.has(th.id)).toBe(false), { timeout: 8000, interval: 25 });
    const kinds = (s.db.logs[th.id] ?? []).map(e => e.kind);
    expect(kinds.filter(k => k === 'permission.auto')).toHaveLength(2);
    expect(kinds).not.toContain('approval.requested');
    expect(th.options.permission).toBe('full');
});
