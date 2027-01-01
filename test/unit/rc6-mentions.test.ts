import path from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { tempDir } from '../fixtures/temp-dir';
import * as transport from '../../src/main/chat-cli';
import { GroupChat, readGroups } from '../../src/main/group-chat';
import { defaults } from '../../src/main/store';
import { characterName } from '../../src/renderer/islands/names';
import { audience } from '../../src/shared/attachments';
import {
    appendMention,
    groupMembers,
    mentions,
    replyPlan,
    replyWarning,
    speakerNameLookup,
    textAudience,
    type GroupDelivery,
} from '../../src/shared/group-chat';
import { languages, t, type Lang } from '../../src/shared/i18n';
import type { Island, Snapshot } from '../../src/shared/types';

const carbon = 'gemini-4-carbon',
    helium = 'gemini-helium',
    neon = 'gemini-4-neon';
const keys = ['bay/carbon', 'bay/gemini', 'bay/neon'];
const catalog = (...ids: string[]) => ids.map((model, n) => ({ model, efforts: [], default: !n }));
const file = { name: 'sample.txt', text: 'private-file @Carbon' };

afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
});

// B1, Carbon first on purpose. The fake records the actual post-scheduler prompt
// and exact model, not just the preview. group-parallel also drives the ACP wire.
function setup(lang: Lang = 'en') {
    const root = tempDir(path.resolve('.cache/test/rc6-mentions-'));
    vi.stubEnv('COOPLAND_DATA', root);
    vi.stubEnv('COOPLAND_FAKE', '1');
    const settings = defaults(lang);
    const bay: Island = {
        ...settings.islands[0],
        id: 'bay',
        name: 'Bay',
        provider: 'acp',
        preset: 'antigravity',
        args: ['acp'],
        character: '',
        model: carbon,
        residents: [
            { role: 'carbon', character: 'carbon', model: carbon },
            { role: 'gemini', character: 'gemini', model: helium },
            { role: 'neon', character: 'neon', model: neon },
        ],
    };
    settings.islands = [bay];
    const snap: Snapshot = {
        settings,
        models: { bay: catalog(carbon, helium, neon) },
        state: { projects: [], threads: [], tasks: [] },
        logs: {},
        waits: {},
        inbox: [],
        minuteMs: 60000,
    };
    const fake = vi.spyOn(transport, 'runAcpChat').mockImplementation(async (_, options) => ({
        text: 'OK',
        session: options.resume ?? 'session-' + options.model,
        usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 },
        limit: false,
    }));
    const chat = new GroupChat(root, { snapshot: () => snap });
    const id = chat.create({ title: 'Bay', members: keys });
    const g = chat.group(id);
    const seats = () => groupMembers(settings.islands, lang, g, chat.data, snap.models);
    const plan = (text: string) => replyPlan(snap, g, text, seats(), chat.data.sleepyPct);
    const review = (text: string) => textAudience(plan(text).recipients);
    const files = (text: string) => ({
        confirm: audience(plan(text).recipients, false),
        images: [],
        files: [file],
    });
    return { root, snap, bay, fake, chat, id, g, seats, plan, review, files };
}

test.each(languages)('%s: typed, historical and button addresses agree for text and files', async lang => {
    const { bay, snap, fake, chat, id, seats, plan, review, files, g } = setup(lang);
    // The original Island preview used a catalog, not an edited resident
    // roster. Hydrogen is offered by the island but not invited to this group.
    delete bay.residents;
    snap.models.bay = catalog(carbon, helium, neon, 'gemini-4-hydrogen');
    const [, he, ne] = seats();
    expect(characterName(lang, 'gemini')).toBe('Helium');
    expect(he).toMatchObject({ id: keys[1], name: 'Helium', model: helium });
    expect(t(lang, 'group.persona.gemini')).toContain('Helium');
    expect(plan('hello').rows.map(r => r.model)).toEqual([carbon]);
    expect(plan('@Hydrogen @Neon')).toMatchObject({ rows: [], issue: { kind: 'unknown' } });
    expect(replyWarning(lang, plan('@Missing @Neon'))).toContain('@Missing');
    const buttons = appendMention(appendMention('', he), ne);
    expect(buttons).toBe('@Helium @Neon ');
    expect(mentions('＠heliUM、@Gemini@NEON！', seats())).toEqual(keys.slice(1));
    chat.seen();
    for (const text of ['@Helium', '@Gemini', '@Helium @Neon', '@Gemini @Neon', buttons]) {
        const expected = text.includes('Neon') ? [helium, neon] : [helium];
        for (const withFiles of [false, true]) {
            fake.mockClear();
            const input = text.trim();
            const preview = plan(input);
            expect(preview.rows.map(r => r.key)).toEqual(keys.slice(1, 1 + expected.length));
            expect(preview.recipients.map(r => r.model)).toEqual(expected);
            chat.send(id, input, withFiles ? files(input) : review(input));
            expect(await chat.round).toBe(true);
            expect(fake.mock.calls.map(([, options]) => options.model)).toEqual(expected);
            for (const [, , , prompt] of fake.mock.calls) expect(prompt.includes(file.text)).toBe(withFiles);
        }
    }
    expect(Object.keys(g.sessions)).toEqual(keys.slice(1));
    expect(JSON.stringify(g)).not.toContain(file.text);
    snap.models.bay = catalog(carbon, neon, 'gemini-4-hydrogen');
    expect(plan('@Helium @Neon')).toMatchObject({ rows: [], issue: { kind: 'modelUnavailable' } });
});

test('unmatched, partial, stale or unavailable addresses never write a draft or start a subset', () => {
    const { fake, chat, id, bay, snap, plan, files, review, g, root } = setup();
    chat.seen();
    const good = review('@Neon');
    const approved = files('@Neon');
    const reject = (text: string, kind: string) => {
        expect(plan(text)).toMatchObject({ named: true, rows: [], recipients: [], issue: { kind } });
        for (const delivery of [good, approved, files(text), review(text)])
            expect(() => chat.send(id, text, delivery)).toThrow();
    };
    for (const bad of ['@Heliu', '@HeliumX', '@Gemini-4-carbon', '@Helium (Old)', '@Helium #2', '@']) {
        reject(bad, 'unknown');
        reject(bad + ' @Neon', 'unknown');
        reject('@Neon ' + bad, 'unknown');
    }
    snap.models.bay = catalog(carbon, neon);
    reject('@Helium @Neon', 'modelUnavailable');
    reject('@Gemini', 'modelUnavailable');
    bay.residents!.splice(1, 1);
    reject('@Neon @Gemini', 'modelUnavailable');
    snap.quotaHolds = [bay.id];
    reject('@Neon', 'asleep');
    expect(fake).not.toHaveBeenCalled();
    expect(chat.round).toBeUndefined();
    expect(g.messages).toEqual([]);
    expect(readGroups(root).groups[0].seq).toBe(0);
});

test('same names require full picker labels, even across identically named islands and expired routes', async () => {
    const { bay, snap, chat, id, g, seats, files, plan, fake } = setup();
    const twin = { ...structuredClone(bay), id: 'twin', name: 'East' };
    snap.settings.islands.push(twin);
    snap.models.twin = snap.models.bay;
    g.members!.push('twin/gemini');
    chat.seen();
    for (const name of ['@Helium', '@Gemini', '@Neon @Gemini']) {
        expect(plan(name)).toMatchObject({ issue: { kind: 'ambiguous' }, rows: [] });
        expect(() => chat.send(id, name, files(name))).toThrow();
    }
    expect(mentions('@Gemini (East) @Helium (Bay)', seats())).toEqual(['twin/gemini', keys[1]]);
    snap.models.twin = catalog(carbon);
    expect(plan('@Helium').issue?.kind).toBe('ambiguous');
    expect(plan('@Gemini (East) @Neon').rows).toEqual([]);
    expect(fake).not.toHaveBeenCalled();
    snap.models.twin = snap.models.bay;
    bay.name = twin.name = 'Bay @Neon';
    const both = seats()
        .filter(m => m.character === 'gemini')
        .reverse();
    const buttonText = both.reduce(appendMention, '').trim();
    expect(buttonText).toBe('@Helium (Bay @Neon) #2 @Helium (Bay @Neon) #1');
    expect(await chat.send(id, buttonText, files(buttonText))).toBe(true);
    expect(fake.mock.calls.map(([i, o]) => [i.id, o.model])).toEqual([
        ['twin', helium],
        ['bay', helium],
    ]);
    g.members!.pop();
    expect(plan(buttonText).rows).toEqual([]);
});

test('no IPC consent, changed audience, cross-group and replayed approvals are refused before admission', async () => {
    const { snap, bay, fake, chat, id, review, files, g } = setup();
    const text = '@Helium @Neon';
    const proof = review(text);
    const other = chat.create({ title: 'Other', members: keys });
    expect(() => chat.send(id, text, proof)).toThrow();
    chat.seen();
    expect(() => chat.send(id, text, { ...files(text), confirm: proof })).toThrow();
    expect(() => chat.send(id, text, files(text).confirm)).toThrow();
    for (const payload of [undefined, null, '', {}, { files: [file], images: [] }])
        expect(() => chat.send(id, text, payload as GroupDelivery)).toThrow();
    for (const delivery of [proof, files(text)]) {
        expect(() => chat.send(other, text, delivery)).toThrow();
        expect(() => chat.send(id, '@Neon @Helium', delivery)).toThrow();
        expect(() => chat.send(id, 'hello', delivery)).toThrow();
        const old = bay.home;
        bay.home = 'changed';
        expect(() => chat.send(id, text, delivery)).toThrow();
        bay.home = old;
        bay.residents![1].model = 'gemini-helium-v2';
        snap.models.bay.push(...catalog('gemini-helium-v2'));
        expect(() => chat.send(id, text, delivery)).toThrow();
        bay.residents![1].model = helium;
    }
    expect(g.messages).toEqual([]);
    expect(fake).not.toHaveBeenCalled();
    chat.send(id, text, proof);
    await chat.round;
    expect(() => chat.send(id, text, proof)).toThrow();
    expect(fake.mock.calls.map(([, o]) => o.model)).toEqual([helium, neon]);
});

test('legacy island and pinned role keep their exact session, including an opaque route and custom persona', async () => {
    const { bay, snap, fake, chat, id, review, g, root, seats } = setup();
    chat.seen();
    delete bay.residents;
    delete g.members;
    bay.model = 'gemini-opaque';
    bay.character = 'gemini';
    snap.models.bay = catalog(bay.model, carbon, neon);
    chat.config({ personas: { gemini: 'Saved card' }, family: { bay: ['carbon', 'neon'] } });
    for (const key of ['bay', 'bay/gemini']) {
        if (key !== 'bay') g.members = [key, keys[0], keys[2]];
        g.sessions[key] = {
            character: 'gemini',
            model: bay.model,
            session: 'saved',
            turns: 2,
            chars: 4,
            seen: 0,
        };
        const before = structuredClone(g.members);
        const speaker = speakerNameLookup([bay], 'en', seats(), snap.models);
        expect(speaker('gemini', key)).toBe('Helium');
        chat.send(id, '@Gemini @Helium', review('@Gemini @Helium'));
        await chat.round;
        const saved = readGroups(root).groups[0];
        expect(saved.members).toEqual(before);
        expect(saved.sessions[key]).toMatchObject({ session: 'saved', model: 'gemini-opaque', turns: 3 });
        expect(fake.mock.calls.at(-1)![1]).toMatchObject({
            resume: 'saved',
            model: 'gemini-opaque',
            system: expect.stringContaining('Saved card'),
        });
    }
    expect(fake).toHaveBeenCalledTimes(2);
    bay.name = 'Gemini';
    bay.character = 'carbon';
    bay.model = carbon;
    g.members = ['bay'];
    expect(mentions('@Gemini', seats())).toEqual([]);
});

test.each(languages)(
    '%s: manual helper, Flash, Pro and the historic main seat keep distinct addresses',
    lang => {
        const { bay, snap, g, seats, plan } = setup(lang);
        const pro = '["deepseek-account","deepseek-v4-pro"]';
        const flash = '["deepseek-account","deepseek-flash"]';
        const other = '["deepseek-official","deepseek-v4-pro"]';
        delete bay.residents;
        Object.assign(bay, { preset: 'dsh', model: pro, workerModel: flash, character: 'deepseek_s' });
        snap.models.bay = catalog(other, pro, flash);
        g.members = ['bay/deepseek_s', 'bay/deepseek_flash', 'bay/deepseek_pro'];
        const buttons = seats().reduce(appendMention, '');
        expect(buttons).toBe('@' + t(lang, 'arch.smallDeepSeek') + ' @DeepSeek Flash @DeepSeek Pro ');
        expect(plan(buttons).rows.map(r => [r.key, r.model])).toEqual([
            ['bay/deepseek_s', pro],
            ['bay/deepseek_flash', flash],
            ['bay/deepseek_pro', pro],
        ]);
        bay.character = '';
        expect(plan(buttons)).toMatchObject({ rows: [], issue: { kind: 'modelUnavailable' } });
        g.members = ['bay/deepseek', 'bay/deepseek_flash'];
        expect(plan('@DeepSeek Flash @DeepSeek').rows.map(r => r.model)).toEqual([flash, pro]);
        g.members.pop();
        expect(plan('@DeepSeek Flash @DeepSeek').rows).toEqual([]);
        expect(plan('@' + t(lang, 'arch.smallDeepSeek')).rows).toEqual([]);
    },
);
