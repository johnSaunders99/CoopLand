import fs from 'node:fs';
import path from 'node:path';
import { atomic, check, uuid } from './store';
import { history } from '../shared/history';
import {
    achievements,
    balance,
    cleanLife,
    earnings,
    purchase,
    spent,
    total,
    withAchievements,
    type LifeData,
    type Placement,
} from '../shared/life';
import type { Snapshot } from '../shared/types';
import {
    emptyTown,
    emptyDiary,
    homePlacements,
    isTownData,
    isTownDiary,
    type TownData,
    type TownDiary,
} from '../shared/town';

// F2: life.json beside settings.json holds what coins bought (purchases, affinity, placements) and announcements.
// Coins earned are never stored: main recomputes them from history before every purchase.
export const lifeFile = (root: string) => path.join(root, 'life.json');
export const townFile = (root: string) => path.join(root, 'town.json');
export const diaryFile = (root: string) => path.join(root, 'town-diary.json');
const placed = new Map<string, Placement[]>();
function readLocal<T>(root: string, file: string, decode: (v: unknown) => T | undefined, empty: () => T): T {
    let data: string;
    try {
        data = fs.readFileSync(file, 'utf8');
    } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') return empty();
        throw e;
    }
    try {
        const value = decode(JSON.parse(data));
        if (value) return value;
    } catch {
        /* set aside below */
    }
    // An unreadable file is renamed, never overwritten, so what was bought can still be recovered by hand.
    let stamp = Date.now(),
        backup: string;
    do {
        backup = path.join(root, `${path.basename(file, '.json')}.bad-${stamp++}.json`);
    } while (fs.existsSync(backup));
    fs.renameSync(file, backup);
    placed.delete(root);
    return empty();
}
export function readLife(root: string): LifeData {
    return readLocal(
        root,
        lifeFile(root),
        v => (v && typeof v === 'object' && !Array.isArray(v) ? cleanLife(v) : undefined),
        () => cleanLife({}),
    );
}
export function saveLife(root: string, d: LifeData) {
    atomic(lifeFile(root), d);
    placed.delete(root);
}
export function readTownData(root: string): TownData {
    return readLocal(root, townFile(root), v => (isTownData(v) ? v : undefined), emptyTown);
}
export function saveTownData(root: string, d: TownData) {
    atomic(townFile(root), d);
    placed.delete(root);
}
export function readDiary(root: string): TownDiary {
    return readLocal(root, diaryFile(root), v => (isTownDiary(v) ? v : undefined), emptyDiary);
}
export function saveDiary(root: string, d: TownDiary) {
    check(isTownDiary(d));
    atomic(diaryFile(root), d);
    placed.delete(root);
}
// For the snapshot index (the island drawing): kept in memory, so a frequent index push never reads the file.
export function lifePlacements(root: string): Placement[] {
    let p = placed.get(root);
    if (!p) {
        try {
            p = homePlacements(readLife(root), readTownData(root).positions, readDiary(root));
        } catch {
            p = [];
        }
        placed.set(root, p);
    }
    return p;
}
// Coins from history, and life.json with an announcement added for each newly reached achievement (saved then).
function current(root: string, s: Snapshot) {
    const rows = history(s),
        xs = earnings(s, rows),
        before = readLife(root),
        d = withAchievements(before, achievements(s, rows, xs), uuid);
    if (d !== before) saveLife(root, d);
    return { xs, d };
}
// What the 生活 page reads.
export const lifeState = (root: string, s: Snapshot): LifeData => current(root, s).d;
// The balance is checked here from history, never taken from the renderer.
export function buyLife(root: string, s: Snapshot, id: unknown, target: unknown): LifeData {
    check(typeof id === 'string' && typeof target === 'string' && id.length <= 40 && target.length <= 80);
    const { xs, d } = current(root, s);
    const next = purchase(d, id, target, {
        balance: balance(total(xs), spent(d)),
        islands: s.settings.islands,
        models: s.models,
        now: Date.now(),
        id: uuid(),
    });
    saveLife(root, next);
    return next;
}
