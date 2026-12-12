import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { endpointHome, check } from './store';
import { agentFor } from '../shared/agents';
import { tr } from '../shared/i18n';
const configs: Record<string, [string, string, string, string]> = {
    deepseek: ['https://api.deepseek.com/anthropic', 'deepseek-flash[1m]', 'deepseek-flash', '786432'],
    glm: ['https://open.bigmodel.cn/api/anthropic', 'glm-5.2[1m]', 'glm-4.7', '1000000'],
    'kimi-api': ['https://api.moonshot.cn/anthropic', 'kimi-k3[1m]', 'kimi-k3[1m]', '1000000'],
    // Non-routable until the user supplies an endpoint; never fall back to the native service.
    'custom-endpoint': ['https://endpoint.invalid', '', '', ''],
};
// A draft endpoint already has its own file before the settings form is saved.
// Inspect metadata only. Refuse links/junctions in every component below root.
export function endpointFile(root: string, key: unknown) {
    const home = endpointHome(root, key),
        file = path.join(home, 'settings.json');
    const stat = (p: string) => fs.lstatSync(p, { throwIfNoEntry: false });
    check(
        stat(path.dirname(home))?.isDirectory() && stat(home)?.isDirectory() && stat(file)?.isFile(),
        tr('agents.fileUnavailable'),
    );
    return file;
}
export function createEndpoint(root: string, preset: string) {
    if (agentFor(preset)?.kind !== 'claude-endpoint') throw Error(tr('store.invalidIslandSettings'));
    const [url, model, small, window] = configs[preset];
    const env: Record<string, string> = {
        ANTHROPIC_BASE_URL: url,
        ANTHROPIC_AUTH_TOKEN: '',
        ANTHROPIC_MODEL: model,
        ANTHROPIC_DEFAULT_OPUS_MODEL: model,
        ANTHROPIC_DEFAULT_SONNET_MODEL: model,
        ANTHROPIC_DEFAULT_HAIKU_MODEL: small,
    };
    if (preset === 'glm') {
        env.API_TIMEOUT_MS = '3000000';
        env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = '1';
    }
    if (window) env.CLAUDE_CODE_AUTO_COMPACT_WINDOW = window;
    if (preset === 'kimi-api') env.ANTHROPIC_DEFAULT_FABLE_MODEL = model;
    if (preset !== 'glm') env.CLAUDE_CODE_SUBAGENT_MODEL = preset === 'deepseek' ? small : model;
    const dir = path.join(root, 'endpoints');
    fs.mkdirSync(dir, { recursive: true });
    if (fs.realpathSync(dir) !== path.join(fs.realpathSync(root), 'endpoints'))
        throw Error(tr('store.invalidIslandSettings'));
    const id = randomUUID(),
        home = endpointHome(root, id);
    fs.mkdirSync(home, { mode: 0o700 });
    const file = path.join(home, 'settings.json');
    fs.writeFileSync(file, JSON.stringify({ env }, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    return { id, home };
}
