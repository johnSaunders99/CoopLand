import { comparisonPath, covers, done, type Input, type Task } from './tasks';
import { validVerify, type VerifyConfig } from './verify';

// Facts are supplied separately by the trusted host. Never spread a proposal into this input.
export const capabilities = ['git', 'desktop', 'isolatedData', 'command'] as const;
export type Capability = (typeof capabilities)[number];
export const evidence = ['unknown', 'forbidden', 'unsupported', 'available'] as const;
export type Environment = Partial<Record<Capability, (typeof evidence)[number]>>;
export const requirements = [...capabilities, 'verify', 'write', 'manual'] as const;
type Finding = {
    need: string;
    source: 'requires' | 'isolate' | 'verify' | 'deliverables' | 'gate' | 'dependsOn' | 'brief';
    state:
        | (typeof evidence)[number]
        | 'missing'
        | 'scope'
        | 'read'
        | 'collision'
        | 'dependency'
        | 'configured'
        | 'manual'
        | 'review';
    blocking: boolean;
    index?: number;
    other?: string;
};
export type Preflight = {
    key: string;
    permission: Input['permission'];
    blocked: boolean;
    unverified: boolean;
    findings: Finding[];
};

// Hints only. No shell expansion, file access, tool discovery or command execution.
// An opaque script is not evidence that its transitive dependencies are available.
function commandNeeds(command: string) {
    const needs = new Set<Capability>();
    for (const part of command.split(/[&|;]/)) {
        const words = part.match(/"[^"]*"|'[^']*'|[^\s]+/g) ?? [];
        const program = (i: number) =>
            (words[i] ?? '')
                .replace(/["']/g, '')
                .split(/[\\/]/)
                .at(-1)!
                .replace(/\.(exe|cmd)$/i, '')
                .toLowerCase();
        const head = program(0);
        if (['pwsh', 'powershell', 'cmd', 'bash', 'sh', 'env'].includes(head)) {
            const wrapped = words.slice(1).join(' ');
            if (/(?:^|[\s"'\\/])git(?:\.exe)?(?=$|[\s"'])/i.test(wrapped)) needs.add('git');
            if (/(?:^|[\s"'\\/:])(?:electron(?:\.exe)?|playwright|e2e)(?=$|[\s"':])/i.test(wrapped))
                needs.add('desktop');
        }
        if (head === 'git') needs.add('git');
        const runner = ['npm', 'pnpm', 'yarn', 'npx', 'node'].includes(head);
        if (
            ['electron', 'playwright', 'e2e'].includes(head) ||
            (runner &&
                words.slice(1).some((_, i) => /(^|:)(e2e|electron|playwright)(:|$)/.test(program(i + 1))))
        )
            needs.add('desktop');
    }
    return needs;
}

export function preflight(
    rows: readonly Input[],
    env: Environment = {},
    verify?: VerifyConfig,
    finished: ReadonlySet<string> = new Set(),
): Preflight[] {
    const configured = validVerify(verify);
    const hints = configured ? commandNeeds(verify.command) : [];
    const results = rows.map(a => {
        const findings: Finding[] = [];
        const add = (
            need: string,
            source: Finding['source'],
            state: Finding['state'],
            blocking: boolean,
            index?: number,
            other?: string,
        ) => findings.push({ need, source, state, blocking, index, other });
        const checked = new Set<string>();
        function requireFact(need: string, source: Finding['source'], required = true) {
            if (checked.has(need)) return;
            checked.add(need);
            const value = capabilities.find(k => k === need);
            const state = (value && env[value]) || 'unknown';
            add(need, source, state, state !== 'available' && (required || state !== 'unknown'));
        }
        const required = a.requires ?? [];
        if (!finished.has(a.key)) {
            for (const need of required) {
                if (need === 'verify' || need === 'write') continue;
                if (need === 'manual')
                    add(need, 'requires', a.gate === 'review' ? 'manual' : 'review', a.gate !== 'review');
                else requireFact(need, 'requires');
            }
            if (a.isolate) requireFact('git', 'isolate');
            if (
                !configured &&
                (a.isolate || required.includes('git') || required.includes('desktop')) &&
                env.command &&
                env.command !== 'available'
            )
                requireFact('command', a.isolate ? 'isolate' : 'requires', false);
            if (configured || required.includes('verify')) {
                add(
                    'verify',
                    required.includes('verify') ? 'requires' : 'verify',
                    configured ? 'configured' : 'missing',
                    !configured,
                );
                if (configured) {
                    requireFact('command', 'verify', required.includes('verify'));
                    for (const need of hints) requireFact(need, 'verify');
                }
            }
            if (required.includes('write') || a.deliverables.length) {
                const read = a.permission === 'read';
                add(
                    'write',
                    required.includes('write') ? 'requires' : 'deliverables',
                    read ? 'read' : 'available',
                    read,
                );
                a.deliverables.forEach((file, index) => {
                    if (a.writeScope.length && !a.writeScope.some(p => covers(p, file)))
                        add('write', 'deliverables', 'scope', true, index);
                });
            }
            if (a.gate === 'review' && !required.includes('manual')) add('manual', 'gate', 'manual', false);
            if (!required.length && !configured && !a.isolate && a.gate !== 'review')
                add('brief', 'brief', 'manual', false);
        }
        return {
            key: a.key,
            permission: a.permission,
            unverified: findings.some(f =>
                ['unknown', 'manual', 'review', 'missing', 'configured'].includes(f.state),
            ),
            blocked: findings.some(f => f.blocking),
            findings,
        };
    });
    const byKey = new Map(rows.map((a, i) => [a.key, i]));
    const downstream = new Map<string, number[]>();
    const ancestors = new Map<string, Set<string>>();
    function deps(a: Input, seen = new Set<string>()) {
        if (ancestors.has(a.key)) return ancestors.get(a.key)!;
        const all = new Set<string>();
        seen.add(a.key);
        for (const k of a.dependsOn) {
            all.add(k);
            const i = byKey.get(k);
            if (i !== undefined && !seen.has(k)) for (const d of deps(rows[i], seen)) all.add(d);
        }
        seen.delete(a.key);
        ancestors.set(a.key, all);
        return all;
    }
    const collisions = rows.map(() => new Set<number>());
    const owners = new Map<string, { i: number; index: number }[]>();
    rows.forEach((a, i) => {
        if (finished.has(a.key)) return;
        for (const k of a.dependsOn) {
            if (!downstream.has(k)) downstream.set(k, []);
            downstream.get(k)!.push(i);
        }
        a.deliverables.forEach((file, index) => {
            let key: string;
            try {
                key = comparisonPath(file);
            } catch {
                // The plan validator supplies the detailed path error.
                results[i].blocked = true;
                results[i].findings.push({
                    need: 'write',
                    source: 'deliverables',
                    state: 'scope',
                    index,
                    blocking: true,
                });
                return;
            }
            const prior = owners.get(key) ?? [];
            if (prior.at(-1)?.i === i) return;
            for (const b of prior) {
                if (b.i === i || deps(a).has(rows[b.i].key) || deps(rows[b.i]).has(a.key)) continue;
                for (const [n, at, other] of [
                    [i, index, b.i],
                    [b.i, b.index, i],
                ]) {
                    if (collisions[n].has(at)) continue;
                    collisions[n].add(at);
                    results[n].blocked = true;
                    results[n].findings.push({
                        need: 'write',
                        source: 'deliverables',
                        state: 'collision',
                        index: at,
                        other: rows[other].key,
                        blocking: true,
                    });
                }
            }
            prior.push({ i, index });
            owners.set(key, prior);
        });
    });
    const queue = results.filter(r => r.blocked);
    for (const r of queue)
        for (const i of downstream.get(r.key) ?? []) {
            const target = results[i];
            if (target.blocked) continue;
            target.blocked = true;
            target.findings.push({
                need: 'dependsOn',
                source: 'dependsOn',
                state: 'dependency',
                other: r.key,
                blocking: true,
            });
            queue.push(target);
        }
    return results;
}

export function inspectPlan(t: Task, rows: readonly Input[], env?: Environment, verify?: VerifyConfig) {
    const finished = new Set(t.assignments.filter(done).map(a => a.key));
    return preflight(rows, env, verify, finished);
}
