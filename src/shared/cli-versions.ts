import type { Island } from './types';
import { isAgy } from './agents';

// 24c: the newest CLI versions CoopLand was last checked against. They are the versions in the recorded samples under
// test/fixtures/cli-samples; test/unit/cli-versions.test.ts keeps this table equal to them. Record new samples, then
// raise the number here.
export const verifiedCli = {
    claude: '2.1.335',
    codex: '0.169.0-alpha.11.1',
    agy: '1.5.27',
    dsh: '0.0.1',
} as const;
export type CliKind = keyof typeof verifiedCli;
export type Version = { core: number[]; pre: string };
export type SeenVersion = { version: string; at: number };

export function cliKind(i: Pick<Island, 'provider' | 'preset' | 'args' | 'exe'>): CliKind | undefined {
    if (i.provider === 'claude') return 'claude';
    if (i.provider === 'codex') return 'codex';
    if (i.preset === 'dsh') return 'dsh';
    return isAgy(i) ? 'agy' : undefined;
}
// "2.1.335", "v1.5.25" or "0.169.0-alpha.11.1" at the start; null otherwise.
export function parseVersion(text: string): Version | null {
    const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(text.trim());
    return m ? { core: [+m[1], +m[2], +m[3]], pre: m[4] ?? '' } : null;
}
// The first version-looking word in a CLI's output, e.g. "2.1.335 (Claude Code)" or "codex-cli 0.175.0".
export function findVersion(text: string) {
    return /(?:^|[\s/v])(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)(?=$|[\s(),;])/.exec(text)?.[1];
}
// Semantic-version order: a release is newer than its own pre-releases (0.174.0 > 0.174.0-alpha.17).
export function compareVersions(a: Version, b: Version) {
    for (let k = 0; k < 3; k++) if (a.core[k] !== b.core[k]) return a.core[k] - b.core[k];
    if (a.pre === b.pre) return 0;
    if (!a.pre || !b.pre) return a.pre ? -1 : 1;
    const x = a.pre.split('.'),
        y = b.pre.split('.');
    for (let k = 0; k < Math.max(x.length, y.length); k++) {
        if (x[k] === undefined || y[k] === undefined) return x[k] === undefined ? -1 : 1;
        if (x[k] === y[k]) continue;
        const n = /^\d+$/.test(x[k]),
            m = /^\d+$/.test(y[k]);
        return n && m ? +x[k] - +y[k] : n !== m ? (n ? -1 : 1) : x[k] < y[k] ? -1 : 1;
    }
    return 0;
}
// The verified version when the detected one is newer; undefined when it is not, or when either cannot be read.
export function newerCli(
    i: Pick<Island, 'provider' | 'preset' | 'args' | 'exe'>,
    version: string | undefined,
) {
    const kind = cliKind(i);
    if (!kind || !version) return;
    const seen = parseVersion(version),
        known = parseVersion(verifiedCli[kind]);
    return seen && known && compareVersions(seen, known) > 0 ? verifiedCli[kind] : undefined;
}
// Codex reports its own version in the initialize result: "coopland/0.169.0-alpha.11.1 (Windows 10.0.19045; x86_64) ...".
export function codexAgentVersion(userAgent: unknown) {
    if (typeof userAgent !== 'string') return;
    const v = /^[^/\s]+\/(\S+)/.exec(userAgent)?.[1];
    return v && parseVersion(v) ? v : undefined;
}
// Whether the island's model list can say a model is unknown. Claude accepts full model ids that its list of aliases
// leaves out, and other ACP agents may expose different selectors per session.
export const listedModelsOnly = (i: Pick<Island, 'provider' | 'preset' | 'args' | 'exe'>) =>
    i.provider === 'codex' || isAgy(i);
