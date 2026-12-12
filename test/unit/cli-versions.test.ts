import fs from 'node:fs';
import path from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { Store } from '../../src/main/store';
import { Service } from '../../src/main/service';
import {
    codexAgentVersion,
    compareVersions,
    findVersion,
    newerCli,
    parseVersion,
    verifiedCli,
    listedModelsOnly,
    type CliKind,
} from '../../src/shared/cli-versions';
import { view } from '../../src/renderer/view';
import { tempDir } from '../fixtures/temp-dir';

// 24c: CLI versions and model hints. Every turn here runs a fake CLI.
const services: Service[] = [];
afterEach(() => {
    for (const s of services.splice(0)) s.close();
    vi.unstubAllEnvs();
});
const until = async (f: () => unknown, ms = 30000) => {
    const start = Date.now();
    while (!f()) {
        if (Date.now() - start > ms) throw Error('timeout: ' + f);
        await new Promise(r => setTimeout(r, 15));
    }
};
const samples = path.resolve('test/fixtures/cli-samples');
const lines = (prefix: string) =>
    fs
        .readdirSync(samples)
        .filter(f => f.startsWith(prefix) && f.endsWith('.jsonl'))
        .flatMap(f =>
            fs
                .readFileSync(path.join(samples, f), 'utf8')
                .split('\n')
                .filter(Boolean)
                .map(l => JSON.parse(l)),
        );
const newest = (versions: (string | undefined)[]) =>
    [...new Set(versions.filter((v): v is string => !!v))].sort((a, b) =>
        compareVersions(parseVersion(b)!, parseVersion(a)!),
    )[0];

test('24c: the verified table is the newest version in the recorded samples', () => {
    const found: Record<CliKind, string> = {
        claude: newest(lines('claude-').map(r => r.msg?.claude_code_version ?? r.claude_code_version)),
        codex: newest(lines('codex-appserver-').map(r => codexAgentVersion(r.msg?.result?.userAgent))),
        agy: newest(lines('agy-acp-').map(r => r.msg?.result?.agentInfo?.version)),
        dsh: newest(lines('dsh-acp-').map(r => r.msg?.result?.agentInfo?.version)),
    };
    expect(found).toEqual(verifiedCli);
});

test('24c: versions are read from CLI output and compared as semantic versions', () => {
    expect(findVersion('2.1.335 (Claude Code)')).toBe('2.1.335');
    expect(findVersion('codex-cli 0.169.0-alpha.11.1')).toBe('0.169.0-alpha.11.1');
    expect(findVersion('C:\\tools\\codex.exe · codex-cli 0.175.0')).toBe('0.175.0');
    expect(findVersion('no version here')).toBeUndefined();
    expect(
        codexAgentVersion(
            'coopland/0.169.0-alpha.11.1 (Windows 10.0.19045; x86_64) unknown (coopland; 1.3.0)',
        ),
    ).toBe('0.169.0-alpha.11.1');
    expect(codexAgentVersion('coopland/unknown')).toBeUndefined();
    const codex = { provider: 'codex' as const, args: [] as string[], exe: '' },
        claude = { provider: 'claude' as const, args: [] as string[], exe: '' };
    expect(newerCli(codex, '0.175.0')).toBe(verifiedCli.codex);
    expect(newerCli(codex, '0.169.0')).toBe(verifiedCli.codex); // a release is newer than its own pre-releases
    expect(newerCli(codex, '0.169.0-alpha.11.1')).toBeUndefined();
    expect(newerCli(codex, '0.169.0-alpha.9')).toBeUndefined();
    expect(newerCli(claude, '2.1.336')).toBe(verifiedCli.claude);
    expect(newerCli(claude, '2.0.999')).toBeUndefined();
    expect(newerCli(claude, 'garbage')).toBeUndefined();
    expect(newerCli({ provider: 'acp', args: ['acp'], exe: '', preset: 'antigravity' }, '1.6.0')).toBe(
        verifiedCli.agy,
    );
    expect(
        newerCli({ provider: 'acp', args: ['--acp'], exe: 'C:\\other\\agent.exe' }, '9.0.0'),
    ).toBeUndefined();
    expect([
        listedModelsOnly(codex),
        listedModelsOnly(claude),
        listedModelsOnly({ provider: 'acp', args: ['acp'], exe: '', preset: 'antigravity' }),
    ]).toEqual([true, false, true]);
});

function setup(root = tempDir(path.resolve('.cache/test/cli-'))) {
    vi.stubEnv('COOPLAND_SCENARIO', 'plain');
    vi.stubEnv('COOPLAND_DATA', root);
    const cwd = path.join(root, 'project');
    fs.mkdirSync(cwd, { recursive: true });
    const db = new Store(root);
    db.settings.checkpoints.enabled = false;
    db.configure(db.settings);
    const s = new Service(db, () => {});
    services.push(s);
    return { s, db, root, project: s.project(cwd) };
}
const ended = (s: Service, t: string, n: number) =>
    (s.db.logs[t] ?? []).filter(e => e.kind === 'turn.ended').length >= n;

test("24c: handshakes record each island's CLI version once, and it survives a restart", async () => {
    const { s, db, root, project } = setup(),
        codex = db.settings.islands.find(i => i.provider === 'codex')!,
        claude = db.settings.islands.find(i => i.provider === 'claude')!;
    const a = s.thread(s.create(project, codex.id)),
        b = s.thread(s.create(project, claude.id));
    s.send(a.id, '[[fake:plain]]', a.options);
    s.send(b.id, '[[fake:plain]]', b.options);
    await until(() => ended(s, a.id, 1) && ended(s, b.id, 1));
    expect(s.index().cliVersions[codex.id].version).toBe(verifiedCli.codex);
    expect(s.index().cliVersions[claude.id].version).toBe(verifiedCli.claude);
    const file = path.join(root, 'cli-versions.json'),
        first = fs.statSync(file).mtimeMs,
        at = s.cliVersions[codex.id].at;
    s.send(a.id, '[[fake:plain]]', a.options);
    await until(() => ended(s, a.id, 2));
    expect([fs.statSync(file).mtimeMs, s.cliVersions[codex.id].at]).toEqual([first, at]); // the same version is not written again
    s.storeVersion(codex.id, 'not a version');
    s.storeVersion('no-such-island', '1.0.0');
    expect(Object.keys(s.cliVersions).sort()).toEqual([codex.id, claude.id].sort());
    s.close();
    services.splice(0);
    const again = new Service(new Store(root), () => {});
    services.push(again);
    expect(again.index().cliVersions[codex.id]).toEqual({ version: verifiedCli.codex, at });
});

test('24c: Codex running a model on fallback metadata is said once per conversation', async () => {
    const { s, db, project } = setup(),
        codex = db.settings.islands.find(i => i.provider === 'codex')!;
    const a = s.thread(s.create(project, codex.id)),
        b = s.thread(s.create(project, codex.id));
    s.send(a.id, '[[fake:fallback]]', a.options);
    await until(() => ended(s, a.id, 1));
    s.send(a.id, '[[fake:fallback]]', a.options);
    await until(() => ended(s, a.id, 2));
    s.send(b.id, '[[fake:fallback]]', b.options);
    await until(() => ended(s, b.id, 1));
    const notices = (t: string) => (s.db.logs[t] ?? []).filter(e => e.kind === 'notice').map(e => e.data);
    expect(notices(a.id)).toEqual([{ code: 'cli.fallbackModel', model: 'gpt-6.2-astra' }]);
    expect(notices(b.id)).toHaveLength(1);
    expect(view(s.db.logs[a.id]).cards.filter(c => c.kind === 'notice')).toHaveLength(1);
    // A plain turn sends no warning.
    const c = s.thread(s.create(project, codex.id));
    s.send(c.id, '[[fake:plain]]', c.options);
    await until(() => ended(s, c.id, 1));
    expect(notices(c.id)).toEqual([]);
});
