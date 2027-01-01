import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test, vi } from 'vitest';
import { integration } from '../fixtures/cast-150.json';
import { digest, oldArt, entries } from '../fixtures/release-art';
import { tempDir } from '../fixtures/temp-dir';
import { defaults, Store, uuid, validIsland } from '../../src/main/store';
import { groupChatFile, readGroups } from '../../src/main/group-chat';
import { agentFor, allowedAgentLink, conversationIsland, islandOptions } from '../../src/shared/agents';
import { availableMembers, groupMembers, mentions, replyPlan, type Group } from '../../src/shared/group-chat';
import { languages, t, type Lang } from '../../src/shared/i18n';
import {
    autoCharacter,
    characters,
    characterKeys,
    delegatedFigure,
    effectiveModel,
    family,
    helperFigure,
    modelCharacter,
    outfits,
    residentFamily,
    residentFigure,
    residentsOf,
    standCharacter,
    turnFigure,
} from '../../src/shared/island-art';
import { catalogIsland } from '../../src/shared/modes';
import { editResidents, familyModel, pendingLooks, residentRoster } from '../../src/shared/residents';
import type { Island, ModelList, Snapshot, Thread } from '../../src/shared/types';
import { Avatar, islandCharacter, turnCharacter, workerCharacter } from '../../src/renderer/chat-chrome';
import { WorkRow } from '../../src/renderer/work-panel';
import { characterName } from '../../src/renderer/islands/names';
import { drawTown, loadTownArt } from '../../src/renderer/islands/town-draw';
import { Appearance, ArtCredits } from '../../src/renderer/islands/Appearance';
import {
    ensureSkins,
    frames,
    loadAtlas,
    manifest,
    subscribeSkins,
    url,
    type Atlas,
} from '../../src/renderer/islands/assets';
import { draw } from '../../src/renderer/islands/draw';
import { habitPose } from '../../src/renderer/islands/habit-draw';
import { floatLayout, layout } from '../../src/renderer/islands/layout';
import { projectScene } from '../../src/renderer/islands/model';
import { drawRoom } from '../../src/renderer/islands/room-draw';
import { newRoom, roomScene } from '../../src/renderer/islands/room-scene';
import { townRoster } from '../../src/renderer/islands/town-residents';

const art = 'src/renderer/assets/island';
const { PNG } = createRequire(import.meta.url)('playwright-core/lib/utilsBundle') as {
    PNG: { sync: { read: (file: Buffer) => { width: number; height: number; data: Buffer } } };
};
const core = characters.filter(c => c.group === 'core');
const role = (key: string) => characters.find(c => c.key === key)!;
const kinds = ['work', 'life', 'habit'] as const;
const actions = {
    work: ['idle', 'think', 'type', 'test', 'wave', 'confused', 'sleep', 'cheer'],
    life: ['poke', 'walk', 'tea', 'stretch', 'read', 'highfive', 'sad', 'deliver'],
    habit: ['fish', 'water', 'music', 'stargaze', 'snack', 'sweep', 'garden', 'snowball'],
} as const;

test('the release directory contains only the approved 174 pairs and no source archives', () => {
    expect(fs.readdirSync(art + '/characters').sort()).toEqual(entries());
});

test('1.5.0 preserves the original seat order and routes, with 38 appearance-only additions', () => {
    expect(characterKeys.slice(0, 20)).toEqual([
        'astra',
        'fable',
        'gemini',
        'sol',
        'opus',
        'gemini_s',
        'grok',
        'glm',
        'deepseek',
        'deepseek_pro',
        'deepseek_s',
        'kimi',
        'qwen',
        'mimo',
        'terra',
        'luna',
        'sonnet',
        'haiku',
        'neon',
        'carbon',
    ]);
    expect(characterKeys.slice(20)).toEqual(integration.filter(c => c.group !== 'core').map(c => c.key));
    for (const {
        key,
        group,
        figureHeight,
        match,
        defaultFor,
        alternateOf,
        sub,
        displayName,
    } of integration) {
        const c = role(key);
        expect(c).toMatchObject({ group, figureHeight, match, defaultFor, alternateOf, sub });
        if (group !== 'core')
            expect(c).toMatchObject({ match: [], defaultFor: null, alternateOf: null, sub: null });
        expect(characterName('en', key)).toBe(displayName.en);
        expect(characterName('zh-TW', key)).toBe(displayName['zh-TW']);
    }
});

function measure(data: Buffer, n: number) {
    const bytes = Buffer.alloc(48 * 48 * 4);
    let left = 48,
        right = -1,
        top = 48,
        bottom = -1,
        area = 0,
        edgePixels = 0;
    const colors = new Set<number>();
    for (let y = 0; y < 48; y++)
        for (let x = 0; x < 48; x++) {
            const i = (Math.floor(n / 4) * 48 + y) * 192 + (n % 4) * 48 + x;
            const pixel = data.readUInt32BE(4 * i);
            if (!(pixel & 255)) continue;
            if ((pixel & 255) !== 255) throw Error('Translucent pixel in frame ' + n + ' at ' + [x, y]);
            if (!x || !y || x === 47 || y === 47) edgePixels++;
            bytes.writeUInt32BE(pixel, 4 * (y * 48 + x));
            colors.add(pixel);
            area++;
            left = Math.min(left, x);
            right = Math.max(right, x);
            top = Math.min(top, y);
            bottom = Math.max(bottom, y);
        }
    return { area, edgePixels, bounds: [left, top, right, bottom], colors, pixels: bytes.toString('latin1') };
}

// The reference pins this release's two original pixel characters and 56 newer designs.
test('348 approved files, 174 sheets and 2784 distinct frames on exact bounds', () => {
    expect(characterKeys).toHaveLength(58);
    expect(new Set(characterKeys).size).toBe(58);
    expect([...characterKeys].sort()).toEqual(integration.map(c => c.key).sort());
    for (const table of [manifest.life, manifest.habits])
        expect(Object.keys(table.sheets).sort()).toEqual([...characterKeys].sort());
    const images = new Set<string>(),
        cells = new Set<string>();
    for (const actor of integration) {
        const key = actor.key as keyof typeof manifest.life.sheets;
        const c = role(key);
        expect(c.anchor).toEqual(actor.images[0].anchor);
        expect(c.figureHeight).toBe(actor.figureHeight);
        const tables = [c, manifest.life.sheets[key], manifest.habits.sheets[key]];
        for (const [i, table] of tables.entries()) {
            const kind = kinds[i],
                reference = actor.images[i];
            const base = key + (i ? '_' + kind : '');
            expect(table.sheet).toBe('characters/' + base + '.png');
            expect(table.meta).toBe('characters/' + base + '.json');
            const image = fs.readFileSync(path.join(art, table.sheet));
            const metadata = fs.readFileSync(path.join(art, table.meta));
            expect(digest(image), table.sheet).toBe(reference.png);
            expect(digest(metadata, true), table.meta).toBe(reference.json);
            const meta = JSON.parse(metadata.toString());
            expect(meta).toMatchObject({ name: base, cell: [48, 48], grid: [4, 4], anchor: table.anchor });
            expect(table.anchor).toEqual(reference.anchor);
            expect(table.cell).toEqual(c.cell);
            expect(meta.figureHeight).toBe(reference.height);
            expect(Object.keys(meta.anims)).toEqual(actions[kind]);
            for (const [index, action] of actions[kind].entries())
                expect(meta.anims[action]).toEqual([2 * index, 2 * index + 1]);
            if (kind === 'work') {
                for (const anim of actions.work) expect(frames(c.meta, anim)).toEqual(meta.anims[anim]);
            } else expect(meta.anims).toEqual(i === 1 ? manifest.life.anims : manifest.habits.anims);
            const { width, height, data } = PNG.sync.read(image);
            expect([width, height]).toEqual([192, 192]);
            const palette = new Set<number>();
            for (let n = 0; n < 16; n++) {
                const { area, bounds, edgePixels, pixels, colors } = measure(data, n);
                const id = base + ' #' + n;
                expect([area, ...bounds, edgePixels], id).toEqual(reference.stats[n].slice(0, 6));
                const jump = !oldArt(key) && ((kind === 'work' && n === 15) || (kind === 'life' && n === 0));
                expect(bounds[3], id).toBe(jump ? 45 : 46);
                if (!i && !n) expect(47 - bounds[1]).toBe(c.figureHeight);
                for (const color of colors) palette.add(color);
                cells.add(pixels);
            }
            expect(palette.size).toBe(reference.colors);
            expect(palette.size).toBeLessThanOrEqual(meta.colors);
            expect(meta.colors).toBeLessThanOrEqual(24);
            expect(url(table.sheet)).toBeTruthy();
            images.add(url(table.sheet));
        }
    }
    expect(images.size).toBe(174);
    expect(cells.size).toBe(2784);
});

test.each(characters)('$key: both chat crops stay on the face and inside their own work frame', character => {
    const [x, y] = integration.find(c => c.key === character.key)!.faceCenter;
    for (const size of ['sm', 'md'] as const) {
        const scale = size === 'sm' ? 1 : 2;
        const side = size === 'sm' ? 32 : 24;
        for (const anim of actions.work) {
            const html = renderToStaticMarkup(React.createElement(Avatar, { character, anim, size }));
            expect(html).toContain(url(character.sheet));
            expect(html).toContain('background-size:' + 192 * scale + 'px');
            for (const [i, n] of frames(character.meta, anim).entries()) {
                const position = html.match(i ? /--f1:(-?\d+)px (-?\d+)px/ : /--f0:(-?\d+)px (-?\d+)px/)!;
                const left = -Number(position[1]) / scale - (n % 4) * 48;
                const top = -Number(position[2]) / scale - Math.floor(n / 4) * 48;
                for (const start of [left, top]) {
                    expect(Number.isInteger(start)).toBe(true);
                    expect(start).toBeGreaterThanOrEqual(0);
                    expect(start + side).toBeLessThanOrEqual(48);
                }
                const dip = anim === 'sleep' ? 5 : anim === 'type' ? 2 : 0;
                expect([left + 0, top + 0]).toEqual(
                    size === 'sm' ? [Math.max(0, x - 14), y + dip - 19] : [x - 12, y + dip - 12],
                );
                if (anim === 'idle') {
                    expect(Math.abs(x - left - side / 2)).toBeLessThanOrEqual(size === 'sm' ? 4 : 2);
                    expect(Math.abs(y - top - side / 2)).toBeLessThanOrEqual(size === 'sm' ? 5 : 2);
                }
            }
        }
    }
});

test('startup checks all tables but decodes only core; skin requests coalesce, publish atomically and retry', async () => {
    let broken = url(manifest.life.sheets.carbon.sheet);
    const decoded: string[] = [];
    const repaint = vi.fn();
    const unsubscribe = subscribeSkins(repaint);
    vi.stubGlobal(
        'Image',
        class {
            src = '';
            async decode() {
                decoded.push(this.src);
                if (this.src === broken) throw Error('missing life');
            }
        },
    );
    const extra = manifest.life.sheets.llama;
    const original = { ...extra };
    try {
        extra.meta = 'characters/missing.json';
        await expect(loadAtlas()).rejects.toThrow('metadata');
        extra.meta = original.meta;
        extra.sheet = 'characters/missing.png';
        await expect(loadAtlas()).rejects.toThrow('atlas');
        extra.sheet = original.sheet;
        expect(decoded).toHaveLength(0);
        await expect(loadAtlas()).rejects.toThrow('missing life');
        decoded.length = 0;
        broken = url(extra.sheet);
        const map = await loadAtlas();
        const keys = Object.keys(map).filter(k => k.startsWith('characters/'));
        expect(keys).toHaveLength(60);
        expect(keys.sort()).toEqual(
            core
                .flatMap(c => {
                    const key = c.key as keyof typeof manifest.life.sheets;
                    return [c.sheet, manifest.life.sheets[key].sheet, manifest.habits.sheets[key].sheet];
                })
                .sort(),
        );
        expect(decoded.sort()).toEqual(Object.keys(map).map(url).sort());
        const room = await loadAtlas(true);
        for (const key of keys) {
            expect(room[key]).toBe(map[key]);
            expect(map[key].src).toBe(url(key));
        }
        const tables = [role('llama'), extra, manifest.habits.sheets.llama];
        decoded.length = 0;
        await expect(ensureSkins(['llama'])).rejects.toThrow('missing life');
        expect(repaint).not.toHaveBeenCalled();
        for (const { sheet } of tables) expect(map[sheet]).toBeUndefined();
        broken = '';
        decoded.length = 0;
        await Promise.all([ensureSkins(['llama', 'llama', 'astra']), ensureSkins(new Set(['llama']))]);
        await ensureSkins(['llama']);
        expect(decoded.sort()).toEqual(tables.map(t => url(t.sheet)).sort());
        expect(repaint).toHaveBeenCalledOnce();
        for (const { sheet } of tables) {
            expect(map[sheet].src).toBe(url(sheet));
            expect(room[sheet]).toBe(map[sheet]);
        }
        unsubscribe();
        await checkLazyScenes(map, room);
        expect(repaint).toHaveBeenCalledOnce();
    } finally {
        Object.assign(extra, original);
        unsubscribe();
        vi.unstubAllGlobals();
    }
});

async function checkLazyScenes(map: Atlas, room: Atlas) {
    const town = await loadTownArt();
    const i = island();
    const r = roomScene(active(i, i.model, codes[1][1]), i.id, 100, newRoom(i.id, 0, true));
    const main = r.figures.find(f => f.kind === 'main')!;
    const actor = projectScene(scene(i), 0, 0).actors[0];
    const strip = floatLayout([{ ...actor, character: role('fable_classic') }]);
    const view = { width: 640, height: 480 };
    const mapLayout = layout([{ ...actor, character: role('mistral') }], view, 1);
    const blits: string[] = [];
    const ctx = new Proxy(
        {
            drawImage(image: HTMLImageElement) {
                blits.push(image.src);
            },
        },
        { get: (o, k) => Reflect.get(o, k) ?? (() => {}) },
    ) as unknown as CanvasRenderingContext2D;
    const paint = () => {
        draw(ctx, map, mapLayout, view, 1, 1, { x: 0, y: 0 }, 0, false, new Map(), [], 0, { sky: false });
        draw(ctx, map, strip, { width: 320, height: 240 }, 1, 1, { x: 0, y: 0 }, 0, false, new Map(), [], 0, {
            sky: false,
        });
        drawRoom(ctx, room, { ...r, figures: [{ ...main, skin: 'astra_star', anim: 'tea' }] }, 1, 1, 0);
        drawTown(ctx, town, {
            placements: [],
            mailCount: 0,
            reduce: true,
            residents: [{ id: 'visitor', skin: 'rwkv', anim: 'fish', x: 200, y: 200 }],
        });
    };
    const sheets = [
        role('mistral'),
        role('fable_classic'),
        manifest.life.sheets.astra_star,
        manifest.habits.sheets.rwkv,
    ];
    const stop = subscribeSkins(paint);
    try {
        paint();
        for (const { sheet } of sheets) expect(blits).not.toContain(url(sheet));
        await vi.waitFor(() => {
            for (const { sheet } of sheets) expect(blits).toContain(url(sheet));
        });
    } finally {
        stop();
    }
}

const codes = [
    ['carbon', 'gemini-4-carbon'],
    ['neon', 'gemini-4-neon'],
    ['gemini', 'gemini-helium'],
    ['gemini_s', 'gemini-4-hydrogen'],
];
const catalog = (...models: string[]): ModelList =>
    // This synthetic ACP menu advertises high on each route; unverified rows are not selectable.
    models.map((model, n) => ({
        model,
        default: !n,
        efforts: ['high'],
        capabilities: { effort: { state: 'available', source: 'acp-config' } },
    }));
const elements = catalog(...codes.map(([, id]) => id));
const island = (patch: Partial<Island> = {}): Island => ({
    ...defaults('en').islands[0],
    name: 'Antigravity',
    preset: 'antigravity',
    provider: 'acp',
    args: ['acp'],
    model: codes[0][1],
    effort: 'high',
    ...patch,
});
const scene = (i: Island, rows = elements): Snapshot => ({
    settings: { ...defaults('en'), islands: [i] },
    models: { [i.id]: rows },
    logs: {},
    waits: {},
    inbox: [],
    minuteMs: 60000,
    state: { threads: [], projects: [], tasks: [] },
});
function thread(i: Island, model: string): Thread {
    return {
        id: uuid(),
        project: uuid(),
        island: i.id,
        title: 'Existing',
        remote: 'saved-session',
        options: { model, effort: 'high', permission: 'ask' },
    };
}
function appearance(i: Island, rows: ModelList, language: Lang = 'en') {
    const { settings, models } = scene(i, rows);
    return renderToStaticMarkup(
        React.createElement(Appearance, { i, s: { ...settings, language }, models, edit: () => {} }),
    );
}

test.each(languages)(
    '%s: four source groups on the island and resident selectors; no author in names',
    lang => {
        const names = characterKeys.map(key => characterName(lang, key));
        expect(new Set(names).size).toBe(58);
        for (const name of names) expect(name).not.toMatch(/arch\.|[()（）]|ZipZipPipe|XIYZ/);
        const html = appearance(island(), [...elements, ...catalog('unknown')], lang);
        for (const id of ['appearance-character', 'resident-character-carbon', 'resident-add-character']) {
            const menu = html.split('data-testid="' + id + '"')[1].split('</select>')[0];
            const groups = [...menu.matchAll(/<optgroup label="([^"]+)">([\s\S]*?)<\/optgroup>/g)];
            expect(groups.map(g => g[1])).toEqual(
                ['core', 'classic', 'wardrobe', 'world'].map(k => t(lang, 'arch.cast.' + k)),
            );
            if (id !== 'resident-add-character')
                expect(groups.map(g => g[2].match(/<option /g)?.length)).toEqual([20, 7, 17, 14]);
        }
    },
);

test('every English @mention resolves to just its own seat including classic and small variants', () => {
    const seats = characterKeys.map(key => ({
        id: key,
        island: island(),
        character: key,
        name: characterName('en', key),
        extra: true as const,
    }));
    expect(new Set(seats.map(s => s.name.toLowerCase())).size).toBe(58);
    for (const { name, id } of seats) expect(mentions('@' + name, seats), name).toEqual([id]);
});

test('unknown workers use all 19 routable core looks before any outfit, never the native helper', () => {
    const core = characters.filter(c => c.match.length);
    for (const n of [1, 18, 19]) {
        const residents = core.slice(0, n).map(({ key }) => ({ role: key, character: key, model: key }));
        const i = island({ model: 'astra', residents });
        const updated = editResidents(i, catalog('astra', 'opaque'), { kind: 'worker', model: 'opaque' });
        const look = updated.residents!.find(r => r.model === 'opaque')!.character;
        expect(look).not.toBe('deepseek_s');
        expect(role(look).group === 'core').toBe(n < 19);
    }
});

test('adding a resident omits a group when every look in it is taken', () => {
    const residents = characters
        .filter(c => c.group === 'classic')
        .map(({ key }) => ({ role: key, character: key, model: key }));
    const i = island({ model: residents[0].model, residents });
    const html = appearance(i, catalog(...residents.map(r => r.model), 'unknown'));
    const menu = html.split('data-testid="resident-add-character"')[1].split('</select>')[0];
    expect([...menu.matchAll(/<optgroup label="([^"]+)">/g)].map(m => m[1])).toEqual(
        ['core', 'wardrobe', 'world'].map(k => t('en', 'arch.cast.' + k)),
    );
    expect(menu).not.toMatch(/<optgroup[^>]*>\s*<\/optgroup>/);
});

test('every external art credit link is allowed by the main window', () => {
    const credits = fs.readFileSync(art + '/CREDITS.md', 'utf8');
    const links = [...credits.matchAll(/\[[^\]]*\]\((https:\/\/[^)]+)\)/g)];
    expect(new Set(links.map(([, url]) => url)).size).toBe(11);
    const html = renderToStaticMarkup(React.createElement(ArtCredits, { lang: 'en' }));
    for (const [, url] of links) {
        expect(allowedAgentLink(url), url).toBe(true);
        expect(html).toContain('href="' + url + '" target="_blank" rel="noreferrer"');
        for (const other of [url + '/other', url + '?extra', url + '#extra', url.replace('https:', 'http:')])
            expect(allowedAgentLink(other), other).toBe(false);
    }
});

test('credits show each upstream, community license links and both full MIT blocks', () => {
    const html = renderToStaticMarkup(React.createElement(ArtCredits, { lang: 'en' }));
    for (const repo of ['chen-006/meow-ai-arena', 'FYJAVA-ai/3D-AIChanModel', 'MJorgin/aigirls-commons'])
        expect(html).toContain('href="https://github.com/' + repo + '"');
    for (const text of [
        'ZipZipPipe',
        'CC BY-NC-SA 4.0',
        'CC BY-NC',
        'by-nc-sa/4.0/',
        'by/4.0/',
        'meow-ai-arena contributors',
        'Build &amp; Guess Arena contributors',
    ])
        expect(html).toContain(text);
    expect(html.match(/<pre>/g)).toHaveLength(2);
    expect(html.match(/OUT OF OR IN CONNECTION WITH THE SOFTWARE/g)).toHaveLength(2);
});

test('all 38 manual costumes preserve a real seat, model, worker and group recipient', () => {
    const i = island({ workerModel: codes[1][1] });
    const original = residentRoster(i, elements);
    const seat = i.id + '/gemini';
    const additions = characters.filter(c => c.group !== 'core');
    expect(additions).toHaveLength(38);
    for (const { key } of additions) {
        const update = editResidents(i, elements, { kind: 'character', role: 'gemini', character: key });
        const next = { ...i, ...update };
        expect(() => validIsland(next, elements, i)).not.toThrow();
        expect(next.residents).toEqual(
            original.map(r => (r.role === 'gemini' ? { ...r, character: key } : r)),
        );
        expect([next.model, next.workerModel]).toEqual([i.model, i.workerModel]);
        const [recipient] = groupMembers([next], 'en', { members: [seat] }, undefined, { [i.id]: elements });
        expect(recipient).toMatchObject({ id: seat, character: key, model: codes[2][1] });
        expect(turnFigure(next, codes[2][1], elements)?.key).toBe(key);
        expect(delegatedFigure(next, i.workerModel, { [i.id]: elements })?.key).toBe('neon');
    }
});

test.each(codes)(
    '%s follows its own codename across versions, catalogs, work and native helpers',
    (key, id) => {
        const i = island({ name: 'Carbon', model: id });
        const lists = { [i.id]: elements };
        for (const value of [id, id.toUpperCase() + '-XHIGH', id.replace('gemini-', 'gemini-5.1-')]) {
            expect(modelCharacter(value)).toBe(role(key));
            expect(turnFigure(i, value, elements)).toBe(role(key));
            expect(delegatedFigure(i, value, lists)).toBe(role(key));
            expect(helperFigure(role('astra'), value)).toBe(role(key));
        }
        expect(familyModel(key, elements, false)).toBe(id);
        expect(standCharacter([i], i.id, lists)).toBe(role(key));
        expect(outfits([{ ...i, model: '' }], { [i.id]: catalog(id) })[0].character).toBe(role(key));
        expect(islandOptions(i, [], elements)).toEqual({ model: id, effort: 'high', permission: 'ask' });
    },
);

test.each(['antigravity', 'gemini'])(
    '%s starts automatic, with four distinct elemental residents',
    async preset => {
        const made = await catalogIsland(agentFor(preset)!, 'en', undefined, async () => {
            throw Error('unexpected endpoint');
        });
        expect(made).toMatchObject({ preset, model: '', character: '' });
        const i = island(made);
        const rows = [...elements, ...catalog('gemini-5-neon-high')];
        expect(
            residentFamily(i)
                .map(c => c.key)
                .sort(),
        ).toEqual(codes.map(([key]) => key).sort());
        expect(residentRoster(i, rows)).toHaveLength(4);
        expect(residentsOf(i, undefined, { [i.id]: rows })).toHaveLength(4);
        // A Gemini CLI with no explicit roster still has its original single chat route.
        expect(availableMembers([i], 'en', { [i.id]: rows })).toHaveLength(preset === 'gemini' ? 1 : 4);
        const configured = { ...i, residents: residentRoster(i, rows) };
        expect(availableMembers([configured], 'en', { [i.id]: rows })).toHaveLength(4);
        expect(autoCharacter(i, 'claude-opus-5-5')?.key).toBe('opus');
    },
);

test('only the original codename picks a new look, not a stale label, account name or substring', () => {
    const misleading = [{ ...elements[0], name: 'Neon' }];
    expect(autoCharacter(island(), misleading[0].model, misleading)).toBe(role('carbon'));
    expect(residentRoster(island(), misleading).find(r => r.character === 'neon')?.model).toBeUndefined();
    const alias = [{ model: 'gemini-pro-orchestrator', name: 'Orchestrator (Carbon)' }];
    expect(familyModel('carbon', alias, false)).toBe(alias[0].model);
    expect(autoCharacter(island(), alias[0].model, alias)).toBeUndefined();
    const unknown = 'gemini-pro-orchestrator-argon';
    expect(
        autoCharacter(island(), unknown, [{ model: unknown, name: 'Orchestrator (Neon)' }]),
    ).toBeUndefined();
    expect(autoCharacter(island(), '["gemini","unlisted"]')).toBeUndefined();
    expect(modelCharacter('["neon","gemini-helium"]')).toBe(role('gemini'));
    for (const id of [
        'gemini',
        'gemini-9-argon',
        'gemini-neonatal',
        'gemini-carbon-helium',
        'console',
        'solution',
        'carbonation',
        'neon-helium',
        'gpt-7-mars',
        'claude-verb-5',
        'deepseek-unlisted',
    ]) {
        expect(modelCharacter(id), id).toBeUndefined();
        expect(autoCharacter(island({ name: 'Neon' }), id), id).toBeUndefined();
        expect(
            residentRoster(island(), catalog(id)).some(r => r.model === id),
            id,
        ).toBe(false);
    }
    for (const [id, key] of [
        ['GPT-6.3-Astra', 'astra'],
        ['gpt-6-terra', 'terra'],
        ['GPT 6.2 Sol', 'sol'],
        ['gpt-6-luna', 'luna'],
        ['claude-fable-5-2', 'fable'],
        ['opus', 'opus'],
        ['claude-sonnet-5-5', 'sonnet'],
        ['haiku', 'haiku'],
        ['grok-4', 'grok'],
        ['GLM4', 'glm'],
        ['kimi-k2', 'kimi'],
        ['qwen3', 'qwen'],
        ['MiMo-v2', 'mimo'],
    ])
        expect(modelCharacter(id)?.key, id).toBe(key);
});

test.each(['gemini-pro-orchestrator', 'gemini-pro-orchestrator-argon'])(
    'unknown %s prompts for a look but must not redirect existing direct or island-only seats',
    model => {
        const i = island({ name: 'Neon', model: '' });
        const rows = catalog(model, ...codes.map(([, id]) => id));
        const s = scene(i, rows);
        expect(appearance(i, rows)).toContain('appearance-unknown-model');
        expect(residentRoster(i, rows)).toEqual([]);
        for (const [seat, route] of [
            [i.id, model],
            [i.id + '/gemini', model],
            [i.id + '/carbon', codes[0][1]],
        ]) {
            const [m] = groupMembers([i], 'en', { members: [seat] }, undefined, s.models);
            expect(m.id).toBe(seat);
            expect(m.model ?? effectiveModel(i, rows)).toBe(route);
            expect(m.modelUnavailable).toBeUndefined();
        }
        expect(islandOptions(i, [], rows).model).toBe('');
    },
);

test('a standalone Gemini CLI keeps its original pinned route even with other versions and Helium on offer', () => {
    const version = 'gemini-5-carbon-high';
    const rows = catalog(version, ...codes.map(([, id]) => id));
    for (const model of ['', version]) {
        const i = island({ preset: 'gemini', args: ['--acp'], character: 'gemini', model });
        const seat = i.id + '/gemini';
        const [m] = groupMembers([i], 'en', { members: [seat] }, undefined, { [i.id]: rows });
        expect(m.character).toBe('gemini');
        expect(m.model ?? effectiveModel(i, rows)).toBe(version);
        expect(residentRoster(i, rows)[0]).toMatchObject({ role: 'gemini', character: 'gemini', model });
        const next = {
            ...i,
            ...editResidents(i, rows, { kind: 'character', role: 'neon', character: 'luna' }),
        };
        const [after] = groupMembers([next], 'en', { members: [seat] }, undefined, { [i.id]: rows });
        expect(after.model).toBe(version);
        expect(next.model).toBe(model);
    }
});

test.each(languages)(
    '%s: show Helium, not a fifth generic choice; unknown IDs can be dressed manually',
    lang => {
        const id = 'gemini-5-argon';
        const i = island({ model: '' });
        const rows = [{ ...catalog(id)[0], name: 'Argon' }];
        const html = appearance(i, rows, lang);
        const menu = html.split('data-testid="appearance-character"')[1].split('</select>')[0];
        expect(menu.match(/<option /g)).toHaveLength(59); // Automatic + 58, including the manual helper.
        for (const name of ['Helium', 'Carbon', 'Hydrogen', 'Neon', t(lang, 'arch.smallDeepSeek')])
            expect(menu).toContain('>' + name + '</option>');
        expect(html).not.toContain('>Gemini</option>');
        expect(html).toContain('appearance-unknown-model');
        expect(html).not.toContain('arch-portrait');
        expect(html).not.toContain('appearance-residents');
        expect(residentRoster(i, rows, 'gemini')).toEqual([]);
        expect(editResidents(i, rows, { kind: 'character', role: 'gemini', character: 'luna' })).toEqual({});
        expect(html).toContain(t(lang, 'arch.unknownModel', { model: 'Argon (' + id + ')' }));
        expect(appearance({ ...i, character: 'gemini' }, rows, lang)).not.toContain(
            'appearance-unknown-model',
        );
        expect(appearance(i, elements, lang)).not.toContain('appearance-unknown-model');
        expect(i.character).toBe('');
    },
);

test.each(['gemini-pro-orchestrator-argon', 'gemini-6-carbon-high'])(
    'a saved worker on %s is not silently dressed as the first unused resident',
    model => {
        const i = island({ workerModel: model });
        // The saved account can already be absent from the refreshed catalog.
        for (const rows of [elements, [...elements, ...catalog(model)]]) {
            const html = appearance(i, rows);
            expect(html).toContain('resident-worker-character');
            expect(html).toContain(model);
            expect(residentRoster(i, rows).some(r => r.model === model)).toBe(false);
            expect(editResidents(i, rows, { kind: 'owner', role: 'neon' })).toEqual({});
            const next = {
                ...i,
                ...editResidents(i, rows, { kind: 'pair', choices: [{ model, character: 'luna' }] }),
            };
            expect(() => validIsland(next, rows, i)).not.toThrow();
            expect(next).toMatchObject({ model: i.model, workerModel: model });
            expect(delegatedFigure(next, model, { [i.id]: rows })).toBe(role('luna'));
            expect(appearance(next, rows)).not.toContain('resident-worker-character');
            expect(editResidents(i, rows, { kind: 'add', model: 'unlisted', character: 'sol' })).toEqual({});
        }
    },
);

test('an unknown worker can take an unassigned family portrait without duplicating its seat', () => {
    const workerModel = 'gemini-5-argon',
        i = island({ workerModel });
    const rows = catalog(i.model, workerModel);
    const options = appearance(i, rows)
        .split('data-testid="resident-worker-character"')[1]
        .split('</select>')[0];
    expect(options.match(/<optgroup /g)).toHaveLength(4);
    expect(options).toContain('>Helium</option>');
    expect(options).not.toContain('>Carbon</option>');
    const next = {
        ...i,
        ...editResidents(i, rows, { kind: 'pair', choices: [{ model: workerModel, character: 'gemini' }] }),
    };
    expect(next.residents).toHaveLength(4);
    expect(next.residents?.filter(r => r.role === 'gemini')).toEqual([
        { role: 'gemini', character: 'gemini', model: workerModel },
    ]);
    expect(next.workerModel).toBe(workerModel);
    expect(next.model).toBe(i.model);
    expect(() => validIsland(next, rows, i)).not.toThrow();
});

test('an old opaque group seat and an unrecognized worker are paired atomically, never redirected to Helium', () => {
    const model = 'gemini-pro-orchestrator-argon',
        workerModel = 'gemini-4-other';
    const i = island({ workerModel });
    const rows = catalog(model, ...codes.map(([, id]) => id), workerModel);
    const seat = i.id + '/gemini';
    const member = (owner: Island) =>
        groupMembers([owner], 'en', { members: [seat] }, undefined, { [i.id]: rows })[0];
    expect(member(i).model).toBe(model);
    expect(appearance(i, rows)).toContain('resident-legacy-character');
    expect(appearance(i, rows)).toContain('resident-worker-character');
    expect(editResidents(i, rows, { kind: 'character', role: 'neon', character: 'luna' })).toEqual({});
    const first = { model, character: 'sol' },
        second = { model: workerModel, character: 'deepseek_s' };
    for (const choices of [
        [first],
        [first, first],
        [first, { ...second, model: 'other' }],
        [first, { ...second, character: 'sol' }],
        [first, { ...second, character: 'gemini' }],
    ])
        expect(editResidents(i, rows, { kind: 'pair', choices })).toEqual({});
    const patch = editResidents(i, rows, { kind: 'pair', choices: [second, first] });
    expect(Object.keys(patch)).toEqual(['residents']);
    const next = { ...i, ...patch };
    expect(() => validIsland(next, rows, i)).not.toThrow();
    expect(member(next)).toMatchObject({ id: seat, character: 'sol', model });
    expect(delegatedFigure(next, workerModel, { [i.id]: rows })).toBe(role('deepseek_s'));
    expect(
        availableMembers([next], 'en', { [i.id]: rows }).find(m => m.character === 'gemini'),
    ).toMatchObject({ id: seat + '_', model: codes[2][1] });
    const changed = {
        ...next,
        ...editResidents(next, rows, { kind: 'character', role: 'neon', character: 'luna' }),
    };
    expect(changed.residents?.find(r => r.role === 'neon')?.character).toBe('luna');
    expect(member(changed)).toMatchObject({ id: seat, model });
    expect(changed.workerModel).toBe(workerModel);
    const db = new Store(tempDir(path.resolve('.cache/test/cast-')));
    db.configure(scene(i, rows).settings, { [i.id]: rows });
    db.configure(scene(changed, rows).settings, { [i.id]: rows });
    expect(member(new Store(db.root).settings.islands[0])).toMatchObject({ id: seat, model });
});

test('an owner and a worker on different versions do not take over earlier Carbon and Helium seats', () => {
    const model = 'gemini-5-carbon-high',
        workerModel = 'gemini-5-helium-low';
    const rows = [...elements, ...catalog(model, workerModel)];
    const i = island({ model, workerModel });
    const group = { members: codes.map(([key]) => i.id + '/' + key) };
    const seats = (x: Island) =>
        groupMembers([x], 'en', group, undefined, { [i.id]: rows }).map(m => [m.id, m.model]);
    expect(pendingLooks(i, rows, residentRoster(i, rows)).sort()).toEqual([codes[0][1], codes[2][1]]);
    const first = { model: codes[2][1], character: 'terra' };
    expect(editResidents(i, rows, { kind: 'pair', choices: [first] })).toEqual({});
    const patch = editResidents(i, rows, {
        kind: 'pair',
        choices: [first, { model: codes[0][1], character: 'luna' }],
    });
    const next = { ...i, ...patch };
    expect(() => validIsland(next, rows, i)).not.toThrow();
    expect(next).toMatchObject({ model, workerModel });
    expect(seats(next)).toEqual(seats(i));
    expect(turnFigure(next, model, rows)).toBe(role('carbon'));
    expect(delegatedFigure(next, workerModel, { [i.id]: rows })).toBe(role('gemini'));
    expect(turnFigure(next, codes[0][1], rows)).toBe(role('luna'));
    expect(turnFigure(next, codes[2][1], rows)).toBe(role('terra'));
});

test('a manual Neon on an opaque owner does not retire the real Neon group seat', () => {
    const model = 'gemini-pro-orchestrator-argon';
    const rows = catalog(model, ...codes.map(([, id]) => id));
    const i = island({ model, character: 'neon' });
    const list = residentRoster(i, rows);
    expect(list[0]).toMatchObject({ role: 'gemini', character: 'neon', model });
    expect(pendingLooks(i, rows, list)).toEqual([codes[1][1]]);
    const patch = editResidents(i, rows, {
        kind: 'pair',
        choices: [{ model: codes[1][1], character: 'luna' }],
    });
    const next = { ...i, ...patch };
    expect(() => validIsland(next, rows, i)).not.toThrow();
    const group = { members: [i.id + '/gemini', i.id + '/neon'] };
    const members = groupMembers([next], 'en', group, undefined, { [i.id]: rows });
    expect(members.map(m => [m.character, m.model])).toEqual([
        ['neon', model],
        ['luna', codes[1][1]],
    ]);
});

test('the first roster edit is collapsed behind a specific warning for old island-only and shared seats', () => {
    const owner = island({ model: '', character: 'gemini' });
    const guest = island({ character: 'deepseek_s' });
    for (const lang of languages) {
        for (const [i, note] of [
            [owner, t(lang, 'arch.legacyOwner', { before: codes[2][1], after: codes[0][1] })],
            [guest, t(lang, 'arch.legacyGuest', { name: t(lang, 'arch.smallDeepSeek') })],
        ] as const) {
            const html = appearance(i, elements, lang);
            expect(html).toContain('data-testid="legacy-roster"');
            expect(html).toContain('<details><summary>' + t(lang, 'arch.editResidents') + '</summary>');
            expect(html).toContain(note);
            expect(i.residents).toBeUndefined();
        }
    }
    expect(appearance(island({ character: 'gemini' }), elements)).not.toContain('legacy-roster');
    expect(appearance(island({ model: '' }), elements)).not.toContain('legacy-roster');
});

test('adding an unknown model asks for a free look, not a hidden substitution or automatic helper', () => {
    const i = island(),
        model = 'gemini-5-argon';
    const rows = [...elements, ...catalog(model)];
    expect(appearance(i, rows)).toContain('resident-add-character');
    for (const character of [undefined, 'carbon', 'invalid'])
        expect(editResidents(i, rows, { kind: 'add', model, character })).toEqual({});
    const edit = editResidents(i, rows, { kind: 'add', model, character: 'luna' });
    const next = { ...i, ...edit };
    expect(() => validIsland(next, rows, i)).not.toThrow();
    expect(next.model).toBe(i.model);
    expect(residentFigure(next, model, rows)).toBe(role('luna'));
    expect(availableMembers([next], 'en', { [i.id]: rows }).find(m => m.character === 'luna')?.model).toBe(
        model,
    );
});

const sandbox = () => tempDir(path.resolve('.cache/test/cast-'));
test.each([
    ['gemini', 'gemini'],
    ['neon', 'neon'],
    ['deepseek_s', 'deepseek_s'],
    ['', 'carbon'],
])(
    'reopening a saved "%s" appearance preserves the actual island, old session and worker route',
    (character, expected) => {
        const root = sandbox();
        const i = island({ character, workerModel: codes[1][1], proxyMode: 'off', defaultMode: 'turbo' });
        const db = new Store(root);
        db.configure(scene(i).settings, { [i.id]: elements });
        const old = thread(i, codes[3][1]),
            inherited = thread(i, '');
        db.state.threads.push(old, inherited);
        db.save();
        const read = (file: string) => fs.readFileSync(path.join(root, file + '.json'));
        const files = ['settings', 'state', 'island-members'].map(read);
        const reopened = new Store(root);
        const saved = reopened.settings.islands[0];
        expect(saved).toMatchObject(i);
        expect(saved.residents).toBeUndefined();
        expect(islandOptions(saved, [], elements)).toEqual(islandOptions(i, [], elements));
        expect(reopened.state.threads).toEqual([old, inherited]);
        expect(conversationIsland(saved, inherited.options).model).toBe('');
        expect(conversationIsland(saved, old.options)).toBe(saved);
        const s = scene(saved);
        expect(islandCharacter(s, i.id)).toBe(role(expected));
        expect(turnCharacter(s, i.id, old.options.model)).toBe(role(character || 'gemini_s'));
        expect(delegatedFigure(saved, saved.workerModel, s.models)).toBe(role('neon'));
        expect(['settings', 'state', 'island-members'].map((key, n) => read(key).equals(files[n]))).toEqual([
            true,
            true,
            true,
        ]);
        if (character === 'gemini') {
            expect(appearance(saved, elements)).toContain('aria-label="Helium"');
            expect(appearance(saved, elements)).toContain('appearance-auto');
            const [owner] = groupMembers([saved], 'en', { members: [i.id] }, undefined, s.models);
            expect(owner.model ?? owner.island.model).toBe(i.model);
        }
    },
);

test('an old automatic island with no character field follows the catalog without filling a saved model', () => {
    const root = sandbox(),
        i = island({ model: '' });
    const file = path.join(root, 'settings.json');
    const settings = scene(i).settings;
    fs.writeFileSync(file, JSON.stringify({ ...settings, islands: [{ ...i, character: undefined }] }));
    const saved = new Store(root).settings.islands[0];
    expect(saved).toMatchObject({ character: '', model: '' });
    for (const [key, id] of codes) expect(islandCharacter(scene(saved, catalog(id)), i.id)).toBe(role(key));
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).islands[0]).toMatchObject({ character: '', model: '' });
});

test('legacy group keys, history, parallel recipients and town survive the split and a resident re-dress', () => {
    const root = sandbox(),
        i = island({ workerModel: codes[2][1] });
    const s = scene(i);
    const [carbon, helium] = ['carbon', 'gemini'].map(key => i.id + '/' + key);
    const group: Group = {
        id: uuid(),
        title: 'Saved group',
        createdAt: 1,
        seq: 2,
        members: [helium, carbon],
        shortContext: true,
        lowCost: true,
        sessions: {
            [helium]: {
                character: 'gemini',
                session: 'prior',
                model: codes[2][1],
                chars: 3,
                seen: 1,
                turns: 1,
            },
        },
        messages: [
            {
                kind: 'member',
                id: 'line',
                seq: 1,
                at: 2,
                island: helium,
                character: 'gemini',
                text: 'old',
                usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, estimated: true },
            },
        ],
        pins: ['line'],
    };
    const file = groupChatFile(root);
    const original = JSON.stringify({
        personas: { gemini: 'Saved' },
        groups: [group],
        family: { [i.id]: ['gemini'] },
    });
    fs.writeFileSync(file, original);
    const data = readGroups(root);
    expect(data.groups[0]).toEqual(group);
    expect(data.personas.gemini).toBe('Saved');
    const db = new Store(root);
    db.configure(s.settings, s.models);
    const edit = editResidents(i, elements, { kind: 'character', role: 'gemini', character: 'luna' });
    db.configure({ ...s.settings, islands: [{ ...i, ...edit }] }, s.models);
    const changed = new Store(root).settings.islands[0];
    expect(changed).toMatchObject({ model: i.model, workerModel: i.workerModel, residents: edit.residents });
    for (const owner of [i, changed]) {
        const snap = scene(owner);
        const list = groupMembers([owner], 'en', data.groups[0], data, s.models);
        const key = owner === i ? 'gemini' : 'luna';
        expect(list.map(m => [m.id, m.character, m.model])).toEqual([
            [helium, key, codes[2][1]],
            [carbon, 'carbon', codes[0][1]],
        ]);
        const result = replyPlan(snap, group, '@Carbon @' + list[0].name, list, 75);
        expect(result.rows.map(m => [m.key, m.model])).toEqual([
            [carbon, i.model],
            [helium, i.workerModel],
        ]);
        expect(townRoster(snap, group, undefined, 100).members.map(m => [m.id, m.skin])).toEqual([
            [helium, key],
            [carbon, 'carbon'],
        ]);
        expect(delegatedFigure(owner, i.workerModel, s.models)).toBe(role(key));
    }
    const missing = groupMembers([changed], 'en', group, data, { [i.id]: [elements[0]] });
    expect(missing[0]).toMatchObject({ id: helium, modelUnavailable: true });
    expect(replyPlan(scene(changed), group, '@Luna', missing, 75).rows).toEqual([]);
    expect(fs.readFileSync(file, 'utf8')).toBe(original);
});

function active(i: Island, model: string, worker: string, rows = elements) {
    const s = scene(i, rows),
        th = thread(i, model);
    s.state.threads.push(th);
    s.logs[th.id] = [{ kind: 'turn.started', at: 1, seq: 1, turnId: 'turn', threadId: th.id, data: {} }];
    s.work = {
        [th.id]: [
            {
                id: 'job',
                type: 'subagent',
                worker: 'worker',
                island: i.id,
                origin: 'worker',
                title: 'Review',
                turnId: 'turn',
                background: true,
                startedAt: 2,
                status: 'running',
                model: worker,
            },
        ],
    };
    return s;
}

function workerRow(s: Snapshot) {
    const thread = s.state.threads[0];
    return renderToStaticMarkup(
        React.createElement(WorkRow, {
            s,
            thread,
            w: s.work![thread.id][0],
            provider: 'acp',
            now: 100,
            open: () => {},
            openWorker: () => {},
        }),
    );
}

// Capture the source rectangle and anchor used by the production painters, not just the model key.
function painted(paint: (ctx: CanvasRenderingContext2D, images: Atlas) => void) {
    const blits: [string, ...number[]][] = [];
    const ctx = new Proxy(
        {
            drawImage(sheet: string, ...args: number[]) {
                if (sheet.startsWith('characters/')) blits.push([sheet, ...args]);
            },
        },
        { get: (o, k) => Reflect.get(o, k) ?? (() => {}) },
    );
    paint(ctx as unknown as CanvasRenderingContext2D, new Proxy({}, { get: (_, key) => key }) as Atlas);
    return blits;
}

test('production painters select both frames and the actor anchor for all 1392 actions', () => {
    const i = island();
    const room = roomScene(active(i, i.model, codes[1][1]), i.id, 100, newRoom(i.id, 0, true));
    const main = room.figures.find(f => f.kind === 'main')!;
    const idle = projectScene(scene(i), 0, 0).actors[0];
    const view = { width: 320, height: 240 };
    let count = 0;
    for (const { key, anchor } of characters) {
        const c = role(key);
        for (const kind of kinds)
            for (const [index, anim] of actions[kind].entries())
                for (const frame of [0, 1]) {
                    const n = index * 2 + frame;
                    const sheet = 'characters/' + key + (kind === 'work' ? '' : '_' + kind) + '.png';
                    const image = painted((ctx, img) => {
                        if (kind !== 'habit') {
                            const figure = { ...main, skin: key, anim, since: 0, period: 450, flip: !!frame };
                            drawRoom(ctx, img, { ...room, figures: [figure] }, 1, 1, frame * 450);
                        } else {
                            const habit = anim as keyof typeof manifest.habits.anims;
                            const flair = { habit, start: 0, end: 4000 };
                            const pose = { ...idle.pose, flair };
                            const strip = floatLayout([{ ...idle, character: c, pose }]);
                            const at = frame * (habit === 'fish' ? 1100 : 600);
                            draw(ctx, img, strip, view, 1, 1, { x: 0, y: 0 }, at, true, new Map(), [], at, {
                                sky: false,
                            });
                        }
                    });
                    expect(image, [key, kind, anim, frame].join('/')).toEqual([
                        [sheet, (n % 4) * 48, Math.floor(n / 4) * 48, 48, 48, -anchor[0], -anchor[1], 48, 48],
                    ]);
                    count++;
                }
    }
    expect(count).toBe(2784);
});

test.each(codes)(
    'active %s uses its own art on map, floating strip, chat, room and delegated work',
    (key, id) => {
        const i = island({ model: codes[1][1] });
        const [other, worker] = codes[key === 'carbon' ? 2 : 0];
        const s = active(i, id, worker);
        const { actors } = projectScene(s, 100, 0);
        const c = role(key);
        expect(actors[0].standCharacter).toBe(role('neon'));
        expect(actors[0].character).toBe(c);
        expect(turnCharacter(s, i.id, id)).toBe(c);
        expect(workerCharacter(s, i.id, worker)).toBe(role(other));
        expect(workerRow(s)).toContain(url(role(other).sheet));
        const view = { width: 640, height: 480 };
        for (const map of [layout(actors, view, 1), floatLayout(actors)]) {
            const sprites = painted((ctx, img) =>
                draw(ctx, img, map, view, 1, 1, { x: 0, y: 0 }, 100, false, new Map(), [], 100, {
                    sky: false,
                }),
            );
            const n = frames(c.meta, actors[0].pose.anim)[0];
            expect(sprites).toEqual([
                [c.sheet, (n % 4) * 48, Math.floor(n / 4) * 48, 48, 48, -c.anchor[0], -47, 48, 48],
            ]);
        }
        const room = roomScene(s, i.id, 100, newRoom(i.id, 0, true));
        expect(room.figures.find(f => f.kind === 'main')?.skin).toBe(key);
        expect(room.figures.find(f => f.id === 'job')?.skin).toBe(other);
        const images = painted((ctx, img) => drawRoom(ctx, img, room, 1, 1, 100)).map(row => row[0]);
        expect(images).toEqual(expect.arrayContaining([c.sheet, role(other).sheet]));
        expect(habitPose(key, { habit: 'tea', start: 0, end: 3500 }, 100).sheet).toBe(
            'characters/' + key + '_life.png',
        );
        expect(habitPose(key, { habit: 'fish', start: 0, end: 3500 }, 100).sheet).toBe(
            'characters/' + key + '_habit.png',
        );
    },
);

const flash = '["deepseek-account","deepseek-flash"]',
    pro = '["deepseek-account","deepseek-v4-pro"]',
    apiPro = '["deepseek-official","deepseek-v4-pro"]';
const deepRows = catalog(apiPro, flash, pro).map((row, n) => ({
    ...row,
    group: n ? 'deepseek-account' : 'deepseek-official',
}));
test.each([
    [flash, pro, 'deepseek', 'deepseek_pro'],
    [pro, flash, 'deepseek_pro', 'deepseek'],
    [apiPro, flash, 'deepseek_pro', 'deepseek'],
])(
    'dsh keeps the full primary %s and a distinct worker through selection and room rendering',
    (model, workerModel, key, other) => {
        const i = island({ preset: 'dsh', model, workerModel });
        const s = active(i, model, workerModel, deepRows);
        expect(effectiveModel({ ...i, model: '' }, deepRows)).toBe(flash);
        expect(islandOptions(i, [], deepRows).model).toBe(model);
        expect(family(i, deepRows)).toEqual([role(key), role(other)]);
        expect(islandCharacter(s, i.id)).toBe(role(key));
        const room = roomScene(s, i.id, 100, newRoom(i.id, 0, true));
        expect(room.figures.find(f => f.kind === 'main')?.skin).toBe(key);
        expect(room.figures.find(f => f.id === 'job')?.skin).toBe(other);
        expect(availableMembers([i], 'en', s.models).map(m => [m.id, m.model])).toEqual(
            [
                [key, model],
                [other, workerModel],
            ].map(([skin, route]) => [i.id + '/' + (skin === 'deepseek' ? 'deepseek_flash' : skin), route]),
        );
        expect(helperFigure(role(key), model)).toBe(role('deepseek_s'));
        expect(delegatedFigure(i, model, s.models)).toBe(role(key));
    },
);

test('the small helper is a manual look, never a third dsh route or an ambiguity tie-breaker', () => {
    const i = island({ preset: 'dsh', model: flash, workerModel: pro, character: 'deepseek_s' });
    expect(
        autoCharacter(i, '["pro-provider","deepseek-flash"]', [
            { model: '["pro-provider","deepseek-flash"]', name: 'Pro' },
        ]),
    ).toBe(role('deepseek'));
    expect(modelCharacter('deepseek_s')).toBeUndefined();
    expect(familyModel('deepseek_s', [{ model: 'deepseek_s' }])).toBeUndefined();
    expect(islandCharacter(scene(i, deepRows), i.id)).toBe(role('deepseek_s'));
    expect(appearance(i, deepRows)).toContain('aria-label="' + t('en', 'arch.smallDeepSeek') + '"');
    expect(residentRoster(i, deepRows).map(r => r.character)).toEqual(['deepseek', 'deepseek_pro']);
    const both = {
        ...i,
        residents: [
            { role: 'deepseek_flash', character: 'deepseek', model: flash },
            { role: 'deepseek_pro', character: 'deepseek_pro', model: pro },
            { role: 'deepseek_pro_', character: 'luna', model: apiPro },
        ],
    };
    expect(() => validIsland(both, deepRows, i)).not.toThrow();
    expect(residentFigure(both, 'deepseek-v4-pro', deepRows)).toBeUndefined();
    expect(residentFigure(both, apiPro, deepRows)).toBe(role('luna'));
    expect(residentFigure(both, pro, deepRows)).toBe(role('deepseek_pro'));
});

test('a pinned worker keeps its chosen look when its exact ID coincides with the implicit account default', () => {
    const i = island({ preset: 'dsh', model: '', workerModel: flash });
    const next = {
        ...i,
        ...editResidents(i, deepRows, { kind: 'pair', choices: [{ model: flash, character: 'deepseek_s' }] }),
    };
    expect(next.model).toBe('');
    expect(next.workerModel).toBe(flash);
    expect(() => validIsland(next, deepRows, i)).not.toThrow();
    const s = active(next, flash, flash, deepRows);
    expect(turnFigure(next, flash, deepRows)).toBe(role('deepseek'));
    expect(delegatedFigure(next, flash, s.models)).toBe(role('deepseek_s'));
    expect(workerRow(s)).toContain(url(role('deepseek_s').sheet));
    const room = roomScene(s, next.id, 100, newRoom(next.id, 0, true));
    expect(room.figures.find(f => f.kind === 'main')?.skin).toBe('deepseek');
    expect(room.figures.find(f => f.id === 'job')?.skin).toBe('deepseek_s');
});
