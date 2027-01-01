import { afterEach, expect, test, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { tempDir } from '../fixtures/temp-dir';
import { Store, validIsland } from '../../src/main/store';
import { characterKeys } from '../../src/shared/island-art';
import { groupMembers } from '../../src/shared/group-chat';

const retired = [
    ['gpt_dragon_mini', 'gpt_dragon'],
    ['deepseek_winter', 'deepseek'],
    ['deepseek_staff', 'deepseek_pro'],
    ['mimo_maid', 'mimo'],
    ['longcat', 'kimi'],
    ['meta_muse', 'llama'],
] as const;
const directory = () => tempDir(path.resolve('.cache/test/appearance-'));
function sample() {
    const folder = directory();
    const db = new Store(folder, () => ['en']);
    const [owner, other] = db.settings.islands;
    const named = { ...owner, model: 'main', defaultPermission: 'read' as const };
    db.configure({ ...db.settings, islands: [named, other] });
    const settings = path.join(folder, 'settings.json'),
        members = path.join(folder, 'island-members.json');
    const raw = JSON.parse(fs.readFileSync(settings, 'utf8'));
    const put = (file: string, v: unknown) => fs.writeFileSync(file, JSON.stringify(v));
    const primary = (character: string) => {
        raw.islands[0].character = character;
        put(settings, raw);
    };
    const seats = (keys: string[]) =>
        put(members, {
            [owner.id]: {
                provider: owner.provider,
                workerModel: 'worker-1',
                residents: keys.map((key, n) => ({
                    role: key,
                    model: n ? 'worker-' + n : 'main',
                    character: key,
                })),
            },
        });
    return { folder, settings, members, owner: named, other, primary, seats };
}
test('1.4 settings stay on the ordinary folder and preserve existing appearance and access', () => {
    const { folder, primary, owner, other } = sample();
    primary('astra');
    const db = new Store(folder);
    expect(db.settings.islands).toEqual([{ ...owner, character: 'astra' }, other]);
    db.configure({ ...db.settings, language: 'de' });
    expect(new Store(folder).settings.islands).toEqual(db.settings.islands);
});
test.each(retired)(
    'a retired %s outfit displays %s, not a reassigned model or a second identity',
    (old, shown) => {
        const { folder, owner, settings, members, primary, seats, other } = sample();
        primary(old);
        seats([old, 'fable']);
        const firstSettings = fs.readFileSync(settings, 'utf8'),
            firstRoster = fs.readFileSync(members, 'utf8');
        const db = new Store(folder);
        const [i] = db.settings.islands;
        expect(i).toMatchObject({
            ...owner,
            character: shown,
            workerModel: 'worker-1',
            residents: [
                { role: old, model: 'main', character: shown },
                { role: 'fable', model: 'worker-1', character: 'fable' },
            ],
        });
        expect(db.settings.islands[1]).toEqual(other);
        expect(fs.readFileSync(settings, 'utf8')).toBe(firstSettings);
        expect(fs.readFileSync(members, 'utf8')).toBe(firstRoster);
        const key = owner.id + '/' + old;
        const [member] = groupMembers([i], 'en', { members: [key] }, undefined, {});
        expect(member).toMatchObject({ id: key, model: 'main', character: shown });
        db.saveFloatPosition(4, 8);
        db.configure({ ...db.settings, language: 'de' });
        expect(JSON.parse(fs.readFileSync(settings, 'utf8')).islands[0].character).toBe(old);
        expect(JSON.parse(fs.readFileSync(members, 'utf8'))[owner.id].residents[0].character).toBe(old);
        const second = new Store(folder);
        expect(second.settings.islands).toEqual(db.settings.islands);
        expect(() => validIsland({ ...i, character: old })).toThrow();
        const changed = {
            ...i,
            character: 'astra',
            residents: i.residents!.map((r, n) => (n ? r : { ...r, character: 'astra' })),
        };
        second.configure({ ...second.settings, islands: [changed, other] });
        expect(new Store(folder).settings.islands[0]).toEqual(changed);
        expect(JSON.parse(fs.readFileSync(members, 'utf8'))[owner.id].residents[0].character).toBe('astra');
    },
);
test('an existing look, seat, role suffix or worker route must not be displaced', () => {
    const { folder, owner, members, primary, seats } = sample();
    primary('deepseek_winter');
    seats(['deepseek_winter', 'deepseek', 'deepseek_classic', 'deepseek_bow']);
    const before = JSON.parse(fs.readFileSync(members, 'utf8'));
    before[owner.id].residents[0].role = 'deepseek_winter_';
    fs.writeFileSync(members, JSON.stringify(before));
    const db = new Store(folder);
    const [i] = db.settings.islands;
    expect(i.character).toBe('astra');
    expect(i.residents).toEqual(
        before[owner.id].residents.map((r: object, n: number) => (n ? r : { ...r, character: 'astra' })),
    );
    db.configure({ ...db.settings, language: 'fr' });
    expect(JSON.parse(fs.readFileSync(members, 'utf8'))[owner.id].residents).toEqual(
        before[owner.id].residents,
    );
    expect(new Store(folder).settings.islands[0]).toEqual(i);
});
test('a full legacy roster with no free picture, and future keys, never truncate or rewrite the originals', () => {
    for (const mode of ['full', 'new', 'new-member'] as const) {
        const { folder, settings, members, primary, seats } = sample();
        primary(mode === 'new' ? 'future_outfit' : 'deepseek_winter');
        seats(
            mode === 'full'
                ? [...characterKeys, 'deepseek_winter']
                : ['astra', mode === 'new-member' ? 'future_outfit' : 'mimo'],
        );
        const files = [settings, members, path.join(folder, 'state.json')],
            read = () => files.map(file => fs.readFileSync(file, 'utf8'));
        const before = read();
        expect(() => new Store(folder)).toThrow();
        expect(read()).toEqual(before);
    }
});
afterEach(() => {
    vi.unstubAllEnvs();
    vi.doUnmock('electron');
    vi.resetModules();
});
// Stop at the single-instance lock, before any service, model or actual Electron window.
test.each(['default', 'moved', 'missing', 'isolated', 'unsafe-fake'] as const)(
    'packaged %s data selection happens before startup',
    async mode => {
        vi.resetModules();
        const base = directory(),
            home = path.join(base, 'CoopLand'),
            moved = path.join(base, 'moved'),
            preview = path.join(base, 'CoopLand-Preview-test'),
            override = path.join(base, 'test');
        for (const folder of [home, preview]) fs.mkdirSync(folder);
        if (mode === 'moved') fs.mkdirSync(moved);
        if (mode !== 'default')
            fs.writeFileSync(path.join(home, 'location.json'), JSON.stringify({ path: moved }));
        vi.stubEnv('COOPLAND_DATA', mode === 'isolated' ? override : '');
        vi.stubEnv('COOPLAND_FAKE', mode === 'isolated' || mode === 'unsafe-fake' ? '1' : '0');
        const locked = vi.fn(() => false),
            error = vi.fn(),
            paths = new Map<string, string>();
        const app = {
            getPath: (k: string) => {
                expect(k).toBe('appData');
                return base;
            },
            setPath: (k: string, v: string) => paths.set(k, v),
            requestSingleInstanceLock: locked,
            getPreferredSystemLanguages: () => ['en'],
            setAppUserModelId: vi.fn(),
            isPackaged: true,
            exit: vi.fn(),
            quit: vi.fn(),
        };
        vi.doMock('electron', () => ({ app, dialog: { showErrorBox: error } }));
        if (mode === 'unsafe-fake') {
            await expect(import('../../src/main/index')).rejects.toThrow();
            expect(locked).not.toHaveBeenCalled();
        } else {
            await import('../../src/main/index');
            if (mode === 'missing') {
                expect(error).toHaveBeenCalledTimes(1);
                expect(app.exit).toHaveBeenCalledWith(1);
                expect(locked).not.toHaveBeenCalled();
                expect(fs.existsSync(moved)).toBe(false);
            } else {
                const active = mode === 'moved' ? moved : mode === 'isolated' ? override : home;
                expect(paths.get('userData')).toBe(active);
                expect(paths.get('sessionData')).toBe(path.join(active, 'session'));
                expect(paths.get('crashDumps')).toBe(path.join(active, 'crashes'));
                expect(app.quit).toHaveBeenCalledTimes(1);
                expect(locked).toHaveBeenCalledTimes(1);
            }
        }
        expect(fs.readdirSync(preview)).toEqual([]);
    },
);
