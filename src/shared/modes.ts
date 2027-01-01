import { agents, isAgy, type Agent, type AgentStatus } from './agents';
import { removalPending, type Api, type Island, type Snapshot } from './types';
import { t, languages, type Lang } from './i18n';
import { autoCharacter } from './island-art';

export const featured = ['claude', 'codex', 'antigravity', 'deepseek'].map(id =>
    agents.find(a => a.id === id)!,
);
export type Scan = Record<string, AgentStatus>;
export const featuredFor = (scan: Scan) =>
    scan.dsh && scan.dsh.state !== 'missing'
        ? featured.map(a => (a.id === 'deepseek' ? agents.find(x => x.id === 'dsh')! : a))
        : featured;
export const agentName = (a: Agent, lang: Lang) => (a.name.includes('.') ? t(lang, a.name) : a.name);
export function islandPreset(i: Island) {
    if (i.preset) return i.preset;
    if (i.provider !== 'acp') return i.provider;
    if (isAgy(i)) return 'antigravity';
    const executable = i.exe
        .split(/[\\/]/)
        .pop()
        ?.toLowerCase()
        .replace(/\.(exe|cmd|bat)$/, '');
    return (
        agents.find(
            a =>
                a.kind === 'acp' &&
                a.id !== 'antigravity' &&
                a.id !== 'qoder' &&
                a.bin &&
                a.bin === executable,
        )?.id ?? 'custom-acp'
    );
}
export const available = (a: Agent, scan: Scan) =>
    a.id === 'deepseek' ? scan.claude?.state === 'installed' : scan[a.id]?.state === 'installed';
export function retainedIslands(s: Snapshot) {
    if (s.settings.onboarded) return s.settings.islands;
    // Only the two untouched native placeholders are disposable; never discard custom islands.
    const starter = (i: Island, n: number) =>
        !i.preset &&
        i.provider === (n === 0 ? 'codex' : n === 1 ? 'claude' : undefined) &&
        !i.home &&
        !i.exe &&
        !i.residents &&
        !i.workerModel &&
        !i.character &&
        !i.sidebarIcon &&
        !i.theme &&
        !i.room &&
        !i.model &&
        !i.effort &&
        !i.defaultPermission &&
        !i.proxyMode &&
        languages.some(l => t(l, 'island.' + i.provider) === i.name);
    return s.settings.islands.filter(
        (i, n) =>
            !starter(i, n) ||
            s.state.threads.some(th => th.island === i.id) ||
            s.state.tasks.some(
                task => task.coordinator?.island === i.id || task.assignments.some(a => a.island === i.id),
            ),
    );
}
export function choices(s: Snapshot, scan: Scan) {
    const used = new Set(retainedIslands(s).map(islandPreset));
    return agents.map(a => ({
        a,
        existing: used.has(a.id),
        enabled: !used.has(a.id) && available(a, scan),
        checked:
            !used.has(a.id) && available(a, scan) && featuredFor(scan).includes(a) && a.id !== 'deepseek',
    }));
}
// 12/11: a new island is automatic (its figure follows its model) unless automatic would not reach the catalog's character.
export async function catalogIsland(
    a: Agent,
    lang: Lang,
    row: AgentStatus | undefined,
    endpoint: Api['endpoint'],
): Promise<Partial<Island>> {
    const ep = a.kind === 'claude-endpoint',
        identity = ep ? await endpoint(a.id) : { id: crypto.randomUUID(), home: '' };
    const made = {
        ...identity,
        provider: ep ? 'claude' : (a.kind as Island['provider']),
        preset: a.id,
        name: a.id === 'dsh' ? t(lang, 'dsh.name') : agentName(a, lang),
        character: '',
        theme: '',
        room: '',
        args: [...a.args],
        exe: a.kind === 'acp' ? (row?.exe ?? '') : '',
        // Both catalog entry points use the first island as a template.
        proxyMode: undefined,
        defaultPermission: undefined,
        defaultMode: undefined,
        workerModel: undefined,
        residents: undefined,
        workerMemory: undefined,
        sidebarIcon: undefined,
        model: '',
        effort: '',
    };
    return { ...made, character: autoCharacter(made as Island, '')?.key === a.character ? '' : a.character };
}
export function mergeSelection(s: Snapshot, created: Island[]) {
    if (!created.length) return s.settings.islands;
    const kept = retainedIslands(s),
        used = new Set(kept.map(islandPreset));
    return [
        ...kept,
        ...created.filter(i => {
            const k = islandPreset(i);
            if (used.has(k)) return false;
            used.add(k);
            return true;
        }),
    ];
}
export function recentThreads(s: Snapshot, island: string, last?: string, includeArchived = false) {
    return [...s.state.threads]
        .reverse()
        .filter(
            th =>
                th.island === island &&
                (includeArchived || !th.archivedAt) &&
                !removalPending(s.state, th.id),
        )
        .sort(
            (a, b) =>
                Number(b.id === last) - Number(a.id === last) ||
                (s.logs[b.id]?.at(-1)?.at ?? 0) - (s.logs[a.id]?.at(-1)?.at ?? 0),
        );
}
export const threadIsland = (s: Snapshot, id: string) =>
    s.state.threads.find(th => th.id === id && !removalPending(s.state, id))?.island;
