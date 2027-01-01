import { acpEffort } from '../fixtures/effort-catalog';
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test, vi } from 'vitest';
import { tempDir } from '../fixtures/temp-dir';
import { defaults, Store, validIsland } from '../../src/main/store';
import { Service } from '../../src/main/service';
import { SettingsPane } from '../../src/renderer/settings';
import { editResidents, residentRoster, type ResidentEdit } from '../../src/shared/residents';
import { availableMembers, groupMembers, mentions } from '../../src/shared/group-chat';
import { delegatedFigure, outfits, residentsOf, turnFigure } from '../../src/shared/island-art';
import { catalogIsland, featured } from '../../src/shared/modes';
import { islandOptions } from '../../src/shared/agents';
import type { Api, Island, ModelList } from '../../src/shared/types';

const flash = '["deepseek-account","deepseek-flash"]';
const pro = '["deepseek-account","deepseek-v4-pro"]';
const apiPro = '["deepseek-official","deepseek-v4-pro"]';
const rows: ModelList = [flash, pro, apiPro].map((model, n) => ({
    model,
    group: n === 2 ? 'deepseek-official' : 'deepseek-account',
    name: n ? 'Pro' : 'Flash',
    default: n === 2,
    efforts: ['high'],
    capabilities: acpEffort,
}));
function reef(model = flash): Island {
    return {
        ...defaults('en').islands[0],
        name: 'Reef',
        provider: 'acp',
        preset: 'dsh',
        args: ['--profile', 'acp'],
        model,
        defaultMode: 'turbo',
        proxyMode: 'off',
        sidebarIcon: 'resident',
        effort: 'high',
    };
}
const change = (i: Island, action: ResidentEdit, models = rows): Island => ({
    ...i,
    ...editResidents(i, models, action),
});
function dual(i: Island) {
    const added = change(i, { kind: 'add', model: pro });
    const promoted = change(added, { kind: 'owner', role: 'deepseek_pro' });
    return change(promoted, { kind: 'worker', model: flash });
}
const dir = () => tempDir(path.resolve('.cache/test/residents-'));

test('Flash-only, including the inferred account default, can invite Pro before assigning any worker', () => {
    for (const model of [flash, '']) {
        const i = reef(model);
        expect(residentRoster(i, rows).map(r => r.character)).toEqual(['deepseek']);
        const added = change(i, { kind: 'add', model: pro });
        expect(added.model).toBe(model);
        expect(added.workerModel).toBeUndefined();
        expect(availableMembers([added], 'en', { [i.id]: rows }).map(m => m.model)).toEqual([flash, pro]);
        const next = dual(i);
        expect(next.residents?.map(r => r.model)).toEqual([pro, flash]);
        expect(islandOptions(next, [], rows)).toMatchObject({
            permission: 'full',
            model: pro,
            effort: 'high',
        });
        expect(next.workerModel).toBe(flash);
        expect(outfits([next])[0].character.key).toBe('deepseek_pro');
        expect(residentsOf(next).map(c => c.key)).toEqual(['deepseek_pro', 'deepseek']);
        expect(i.residents).toBeUndefined();
    }
});

test('changing the top picker to a namesake on another route keeps both pinned group speakers', () => {
    const i = dual(reef());
    const members = availableMembers([i], 'en', { [i.id]: rows }).map(m => m.id);
    const next = change(i, { kind: 'default', model: apiPro });
    expect(next.model).toBe(apiPro);
    expect(next.workerModel).toBe(flash);
    expect(groupMembers([next], 'en', { members }, undefined, { [i.id]: rows }).map(m => m.model)).toEqual([
        pro,
        flash,
    ]);
    expect(() => validIsland(next, rows, i)).not.toThrow();
});

test('owner, worker, account and access reopen without changing the old thread or older settings format', async () => {
    const root = dir(),
        db = new Store(root),
        i = reef();
    db.configure({ ...db.settings, islands: [i] });
    const svc = new Service(db, () => {});
    try {
        const project = svc.project(root);
        svc.models[i.id] = rows;
        const old = svc.create(project, i.id);
        const before = structuredClone(svc.thread(old));
        const render = () =>
            renderToStaticMarkup(
                React.createElement(SettingsPane, {
                    snapshot: svc.snapshot(),
                    initial: db.settings,
                    islandId: i.id,
                    api: {} as Api,
                    done: () => {},
                }),
            );
        const html = render();
        expect(html).toContain('resident-add-model');
        expect(html).toContain('Pro · deepseek-account');
        expect(html).toContain('Pro · deepseek-official');
        expect(html.indexOf('island-access')).toBeLessThan(html.indexOf('appearance-residents'));
        const next = dual(i);
        svc.settings({ ...db.settings, islands: [next] });
        const edited = render();
        expect(edited).toContain('resident-owner-deepseek_pro');
        expect(edited).toContain('resident-worker-deepseek_flash');
        const fresh = svc.create(project, i.id);
        const reopened = new Store(root);
        expect(reopened.settings.islands[0]).toMatchObject({
            model: pro,
            workerModel: flash,
            residents: next.residents,
            defaultMode: 'turbo',
            proxyMode: 'off',
            sidebarIcon: 'resident',
        });
        expect(reopened.state.threads.find(t => t.id === old)).toEqual(before);
        expect(reopened.state.threads.find(t => t.id === fresh)?.options.model).toBe(pro);
        const legacy = JSON.parse(fs.readFileSync(path.join(root, 'settings.json'), 'utf8')).islands[0];
        expect(legacy).not.toHaveProperty('residents');
        expect(legacy).not.toHaveProperty('workerModel');
        expect(legacy.model).toBe(pro);
        const made = await catalogIsland(featured[3], 'en', undefined, async () => ({ id: 'ep', home: '' }));
        expect({ ...next, ...made }.residents).toBeUndefined();

        const removed = change(next, { kind: 'remove', role: 'deepseek_flash' });
        svc.settings({ ...db.settings, islands: [removed] });
        const again = new Store(root);
        expect(again.settings.islands[0].workerModel).toBeUndefined();
        expect(again.settings.islands[0].residents).toHaveLength(1);
        expect(again.state.threads.find(t => t.id === old)).toEqual(before);
        expect(again.state.threads).toHaveLength(2);
    } finally {
        svc.close();
    }
});

test('island edits reject invalid, stale and cross-catalog additions; damaged preferences do not grant access', () => {
    const i = reef(),
        next = dual(i),
        [a, b] = next.residents!;
    for (const residents of [
        [],
        [b, a],
        [a, a],
        [a, { ...b, character: a.character }],
        [a, { ...b, role: '../x' }],
        [a, { ...b, character: 'invalid' }],
        [a, b, { role: 'opus', character: 'opus', model: 'unknown' }],
        [a, b, { role: 'opus', character: 'opus', model: pro }],
        [a, { ...b, defaultPermission: 'full' }],
    ]) {
        expect(() => validIsland({ ...next, residents }, rows, i)).toThrow();
    }
    expect(() => validIsland({ ...next, args: ['acp'] }, rows, next)).toThrow();
    expect(() => validIsland({ ...next, name: 'Updated' }, [rows[2]], next)).not.toThrow();
    expect(
        groupMembers([next], 'en', { members: [i.id + '/deepseek_pro'] }, undefined, { [i.id]: [rows[2]] })[0]
            .modelUnavailable,
    ).toBe(true);
    const root = dir(),
        db = new Store(root);
    db.configure({ ...db.settings, islands: [{ ...next, defaultMode: undefined }] });
    fs.writeFileSync(
        path.join(root, 'island-members.json'),
        JSON.stringify({
            [i.id]: { provider: 'acp', preset: 'dsh', residents: [null], defaultMode: 'turbo' },
        }),
    );
    const recovered = new Store(root).settings.islands[0];
    expect(recovered.residents).toBeUndefined();
    expect(islandOptions(recovered).permission).toBe('ask');
    expect(recovered.model).toBe(pro);
});

test('native islands keep explicit seats, change clothes independently, and drop incompatible inherited effort', () => {
    const i: Island = {
        ...defaults('en').islands[1],
        model: 'opus',
        effort: 'high',
        defaultPermission: 'read',
    };
    const catalog = ['opus', 'haiku', 'sonnet', 'other'].map(model => ({
        model,
        default: false,
        efforts: model === 'haiku' ? [] : ['high'],
    }));
    const owner = change(i, { kind: 'owner', role: 'haiku' }, catalog);
    expect(islandOptions(owner)).toEqual({ model: 'haiku', effort: '', permission: 'read' });
    const worker = change(owner, { kind: 'worker', model: 'sonnet' }, catalog);
    const skin = change(worker, { kind: 'character', role: 'sonnet', character: 'luna' }, catalog);
    expect(skin.workerModel).toBe('sonnet');
    expect(skin.model).toBe('haiku');
    expect(delegatedFigure(skin, 'sonnet')?.key).toBe('luna');
    expect(turnFigure(skin, 'sonnet')?.key).toBe('luna');
    const members = [i.id + '/sonnet', i.id + '/haiku'];
    const active = groupMembers([skin], 'en', { members }, undefined, { [i.id]: catalog });
    expect(active.map(m => m.model)).toEqual(['sonnet', 'haiku']);
    expect(mentions('@Luna @Haiku', active)).toEqual(members);
    const changed = change(skin, { kind: 'model', role: 'sonnet', model: 'other' }, catalog);
    expect(changed.workerModel).toBe('other');
    const picker = change(changed, { kind: 'default', model: 'opus' }, catalog);
    expect(picker.residents?.[0].character).toBe('opus');
    expect(picker.workerModel).toBe('other');
    expect(() => validIsland(picker, catalog, i)).not.toThrow();
    expect(change(picker, { kind: 'remove', role: 'opus' }, catalog)).toEqual(picker);
});

test('real service dispatch with a stub adapter: old provider default, new owner and same-island worker override', async () => {
    const root = dir(),
        db = new Store(root),
        i = reef('');
    db.configure({
        ...db.settings,
        islands: [i],
        checkpoints: { ...db.settings.checkpoints, enabled: false },
        collab: { ...db.settings.collab!, enabled: true, pairs: [i.id + '>' + i.id] },
    });
    const svc = new Service(db, () => {});
    try {
        svc.models[i.id] = rows;
        const project = svc.project(root),
            old = svc.thread(svc.create(project, i.id));
        svc.settings({ ...db.settings, islands: [dual(i)] });
        const parent = svc.thread(svc.create(project, i.id));
        const dispatched: string[] = [];
        svc.pool.set(svc.key(parent), {
            async send(r) {
                dispatched.push(r.options.model);
            },
            async stop() {},
            close() {},
        });
        await svc.interactive(old.id, 'continue', old.options);
        expect(old.options.model).toBe('');
        svc.active.get(old.id)!.n.end('completed');
        await svc.interactive(parent.id, 'delegate', parent.options);
        const endpoint = (await svc.collab.endpoint(parent.id))!;
        const start = async (model?: string) => {
            const pending = fetch(endpoint.url, {
                method: 'POST',
                headers: { Authorization: 'Bearer ' + endpoint.token, Connection: 'close' },
                body: JSON.stringify({
                    jsonrpc: '2.0',
                    id: 1,
                    method: 'tools/call',
                    params: {
                        name: 'coopland_start_worker',
                        arguments: { island: i.id, prompt: 'review', model },
                    },
                }),
            });
            // Turbo still needs individual approval even with an existing collaboration pair.
            const approvals = svc.active.get(parent.id)!.approvals;
            await vi.waitFor(() => expect(approvals.size).toBe(1), { timeout: 3000 });
            svc.decide(parent.id, [...approvals.keys()][0], 'allow');
            const reply = await (await pending).json();
            expect(reply.result.isError).not.toBe(true);
            return svc.thread(JSON.parse(reply.result.content[0].text).worker);
        };
        const ordinary = await start(),
            explicit = await start(apiPro);
        expect(ordinary.options.model).toBe(flash);
        expect(explicit.options.model).toBe(apiPro);
        expect(dispatched).toEqual(['', pro, flash, apiPro]);
        const newOwner = change(svc.island(i.id), { kind: 'owner', role: 'deepseek_flash' });
        svc.settings({ ...db.settings, islands: [newOwner] });
        expect(svc.active.get(parent.id)?.options.model).toBe(pro);
        expect(svc.active.get(ordinary.id)?.options.model).toBe(flash);
        expect(parent.options).toMatchObject({ model: pro, permission: 'full' });
    } finally {
        svc.close();
    }
});
