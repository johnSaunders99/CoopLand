import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { defaults } from '../../src/main/store';
import { Wire } from '../../src/main/providers/wire';

// 24d (2026-12-11): a CLI that dies shows the last stderr line that reads like an error, not its closing info log.
const dirs: string[] = [];
afterEach(() => {
    vi.unstubAllEnvs();
    for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});
function exitReason(lines: string[]) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'coop-wire-'));
    dirs.push(root);
    vi.stubEnv('COOPLAND_DATA', root);
    vi.stubEnv('COOPLAND_FAKE', '0');
    const script = path.join(root, 'dies.mjs');
    fs.writeFileSync(
        script,
        `for(const l of ${JSON.stringify(lines)})process.stderr.write(l+'\\n');setTimeout(()=>process.exit(1),20);`,
    );
    const i = { ...defaults().islands[0], provider: 'acp' as const, exe: process.execPath, args: [script] };
    return new Promise<unknown>(done => {
        new Wire(
            i,
            i.args,
            root,
            'test',
            () => {},
            () => undefined,
            () => {},
            done,
        );
    });
}
const detail = (m: unknown) => (m as { args?: { value2?: unknown } }).args?.value2;
test('a tagged info log as the last stderr line is not shown as the reason', async () => {
    expect(
        detail(
            await exitReason(['[llm-deepseek-account] model listing loaded 2 model(s), skipped 0 row(s)']),
        ),
    ).toBe('');
});
test('the last error-like line wins over later log lines', async () => {
    expect(
        JSON.stringify(detail(await exitReason(['Error: invalid API key', '[llm-x] shutting down']))),
    ).toContain('Error: invalid API key');
});
test('a plain last line with no error words is still shown', async () => {
    expect(JSON.stringify(detail(await exitReason(['Please run setup first'])))).toContain(
        'Please run setup first',
    );
});
