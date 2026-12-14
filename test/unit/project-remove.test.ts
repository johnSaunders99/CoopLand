import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { tempDir } from '../fixtures/temp-dir';
import { Store, uuid } from '../../src/main/store';
import { Service } from '../../src/main/service';
import { tr } from '../../src/shared/i18n';
import type { Run } from '../../src/main/providers/types';
import type { Task } from '../../src/shared/tasks';

let root: string, s: Service, folder: string, project: string;
beforeEach(() => {
    root = tempDir(path.resolve('.cache/test/project-remove-'));
    vi.stubEnv('COOPLAND_FAKE', '1');
    vi.stubEnv('COOPLAND_DATA', root);
    s = new Service(new Store(root), () => {});
    s.db.settings.checkpoints.enabled = false;
    folder = path.join(root, 'work');
    fs.mkdirSync(folder);
    fs.writeFileSync(path.join(folder, 'keep.txt'), 'mine');
    project = s.project(folder);
});
afterEach(() => {
    s.close();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
});
const island = () => s.db.settings.islands[0].id;
const shadow = (name: string) => {
    const dir = path.join(root, 'shadow', name + '.git');
    fs.mkdirSync(path.join(dir, 'refs'), { recursive: true });
    return dir;
};

test('removing a project deletes its conversations, tasks and shadows, never the folder or other projects', async () => {
    fs.mkdirSync(path.join(root, 'other'));
    const other = s.project(path.join(root, 'other')),
        kept = s.thread(s.create(other, island())),
        open = s.thread(s.create(project, island())),
        archived = s.thread(s.create(project, island()));
    s.archive(archived.id, true);
    s.tasks.command({ op: 'create', project, title: 'Draft', goal: 'Plan it' });
    s.tasks.command({ op: 'create', project: other, title: 'Other', goal: 'Keep it' });
    const own = shadow(project),
        worktree = shadow(project + '-wt-' + uuid()),
        neighbour = shadow(other);
    await s.removeProject(project);
    expect(s.db.state.projects.map(p => p.id)).toEqual([other]);
    expect(s.db.state.threads.map(t => t.id)).toEqual([kept.id]);
    expect(s.db.state.tasks.map(t => t.title)).toEqual(['Other']);
    expect(s.db.logs[open.id]).toBeUndefined();
    expect([fs.existsSync(own), fs.existsSync(worktree), fs.existsSync(neighbour)]).toEqual([
        false,
        false,
        true,
    ]);
    expect(fs.readFileSync(path.join(folder, 'keep.txt'), 'utf8')).toBe('mine');
    // Stored, so a restart does not bring it back.
    expect(JSON.parse(fs.readFileSync(path.join(root, 'state.json'), 'utf8')).projects).toHaveLength(1);
});

test('a running conversation, an unfinished task or a worktree keeps the project', async () => {
    const t = s.thread(s.create(project, island()));
    s.active.set(t.id, { thread: t } as Run);
    await expect(s.removeProject(project)).rejects.toThrow(tr('project.removeBusy'));
    s.active.delete(t.id);
    const task = {
        id: uuid(),
        project,
        title: 'T',
        goal: 'g',
        phase: 'active',
        assignments: [],
    } as unknown as Task;
    s.db.state.tasks.push(task);
    vi.spyOn(s.tasks, 'finished').mockReturnValue(false);
    await expect(s.removeProject(project)).rejects.toThrow(tr('project.removeBusy'));
    vi.mocked(s.tasks.finished).mockReturnValue(true);
    task.assignments = [{ key: 'A', worktree: { state: 'merged' } }] as unknown as Task['assignments'];
    await expect(s.removeProject(project)).rejects.toThrow(tr('project.removeWorktree'));
    expect(s.db.state.projects.map(p => p.id)).toEqual([project]);
    expect(s.db.state.threads.map(x => x.id)).toEqual([t.id]);
    expect(fs.readFileSync(path.join(folder, 'keep.txt'), 'utf8')).toBe('mine');
});
