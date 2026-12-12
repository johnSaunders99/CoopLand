import path from 'node:path';
import { execFile } from 'node:child_process';
import { agents, type Agent, type AgentStatus } from '../shared/agents';
import { locate, fake } from './providers/wire';
import { launchArgs } from './providers/shim';
import { tr } from '../shared/i18n';

function belowMinimum(version: string, minimum: string) {
    const [core, pre] = version.split('-'),
        want = minimum.split('.').map(Number);
    for (const [n, value] of core.split('.').map(Number).entries())
        if (value !== want[n]) return value < want[n];
    return pre !== undefined;
}
export async function probeAgent(
    a: Agent,
    exe: string | null,
    run: (exe: string, args: string[]) => Promise<string>,
): Promise<AgentStatus> {
    if (!a.bin) return { state: 'setup' };
    if (!exe) return { state: 'missing' };
    let node: string | undefined;
    try {
        const cmd = launchArgs(exe, [...a.versionArgs]);
        if (a.id === 'dsh' && /\.cmd$/i.test(exe) && /node\.exe$/i.test(cmd.exe)) node = cmd.exe;
        const out = await run(cmd.exe, cmd.args);
        const version = out.match(/\bv?(\d+\.\d+\.\d+(?:-[\da-z.-]+)?)/i)?.[1];
        if (!version) throw Error('VERSION');
        return {
            state:
                a.minimum && belowMinimum(version, a.minimum)
                    ? 'old'
                    : a.kind === 'claude-endpoint'
                      ? 'setup'
                      : 'installed',
            exe,
            version,
        };
    } catch (e) {
        if (node)
            try {
                const v = (await run(node, ['--version'])).trim().match(/^v?(\d+\.\d+\.\d+)/);
                if (v && belowMinimum(v[1], '24.9.0')) return { state: 'old', exe, reason: 'dsh.node' };
            } catch {
                /* Keep original probe failure. */
            }
        const reason = ['agents.node', 'agents.badShim'].find(
            key => e instanceof Error && e.message === tr(key),
        );
        return { state: 'setup', exe, reason: reason ?? 'agents.probeFailed' };
    }
}
async function scan(a: Agent, demo: boolean): Promise<AgentStatus> {
    if (demo && a.id === 'dsh' && process.env.COOPLAND_SCENARIO === 'dsh-delayed')
        await new Promise(r => setTimeout(r, 1000));
    try {
        const exe = demo
            ? a.bin === 'qwen' || (a.id === 'dsh' && !process.env.COOPLAND_SCENARIO?.startsWith('dsh'))
                ? null
                : process.execPath
            : locate({
                  provider: a.kind === 'claude-endpoint' ? 'claude' : a.kind,
                  preset: a.id,
                  exe: '',
                  args: a.args,
              });
        const fixture = path.join(__dirname, '../../test/fakes/catalog-version.cjs');
        const status = await probeAgent(
            a,
            exe,
            (bin, args) =>
                new Promise((ok, fail) => {
                    const env = { ...process.env };
                    delete env.ELECTRON_RUN_AS_NODE;
                    if (a.id === 'antigravity') env.AGY_CLI_DISABLE_AUTO_UPDATE = 'true';
                    if (demo) env.ELECTRON_RUN_AS_NODE = '1';
                    const child = execFile(
                        bin,
                        demo ? [fixture, a.bin, ...args] : args,
                        { timeout: 5000, maxBuffer: 32768, shell: false, windowsHide: true, env },
                        (e, out, err) => (e ? fail(e) : ok(out + '\n' + err)),
                    );
                    child.stdin?.end();
                }),
        );
        if (demo) delete status.exe;
        return status;
    } catch {
        return { state: 'setup', reason: 'agents.probeFailed' };
    }
}
export async function probeCatalog() {
    const demo = fake(),
        scans = new Map<string, Promise<AgentStatus>>();
    if (demo && !process.env.COOPLAND_DATA) throw Error(tr('app.simulationRequiresAnIsolatedFolder'));
    // The native Claude row and all endpoint rows share exactly one version-only child.
    return Object.fromEntries(
        await Promise.all(
            agents.map(async a => {
                if (!a.bin) return [a.id, { state: 'setup' }];
                if (!scans.has(a.bin)) scans.set(a.bin, scan(a, demo));
                const p = await scans.get(a.bin)!;
                return [
                    a.id,
                    a.kind === 'claude-endpoint' && p.state === 'installed' ? { ...p, state: 'setup' } : p,
                ];
            }),
        ),
    ) as Record<string, AgentStatus>;
}
