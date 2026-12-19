import { efforts, type Island, type ModelList, type Provider } from './types';
export interface Agent {
    id: string;
    name: string;
    kind: Provider | 'claude-endpoint';
    bin: string;
    args: string[];
    character: string;
    lookup: 'path' | 'agy' | 'claude' | 'codex';
    versionArgs: readonly ['--version'];
    source: string;
    install: string;
    command?: string;
    macCommand?: string;
    account: string;
    verified: string;
    minimum?: string;
    keys?: string;
}
export type AgentStatus = {
    state: 'installed' | 'old' | 'missing' | 'setup';
    version?: string;
    exe?: string;
    reason?: string;
};
const claudeDocs = 'https://code.claude.com/docs/en/setup';
const claudeInstall = 'winget install Anthropic.ClaudeCode';
// macOS commands copied from each install page on 2026-12-09. npm commands are the same on both systems;
// an agent without a verified macOS command shows only its install guide there.
const macCommands: Record<string, string> = {
    claude: 'curl -fsSL https://claude.ai/install.sh | bash',
    agy: 'curl -fsSL https://antigravity.google/cli/install.sh | bash',
    kimi: 'curl -fsSL https://code.kimi.com/kimi-code/install.sh | bash',
    grok: 'curl -fsSL https://x.ai/cli/unified/install.sh | bash',
};
function entry(
    id: string,
    name: string,
    kind: Agent['kind'],
    bin: string,
    args: string[],
    character: string,
    source: string,
    install: string,
    command?: string,
    account = 'agents.login',
): Agent {
    return {
        id,
        name,
        kind,
        bin,
        args,
        character,
        lookup: bin === 'agy' || bin === 'claude' || bin === 'codex' ? bin : 'path',
        versionArgs: ['--version'],
        source,
        install,
        command,
        macCommand: command?.startsWith('npm ') ? command : command && macCommands[bin],
        account,
        verified: '2026-12-07',
    };
}
export const installCommand = (a: Agent, platform: string) =>
    platform === 'win32' ? a.command : a.macCommand;
function endpoint(id: string, name: string, character: string, source: string, keys?: string): Agent {
    return {
        ...entry(
            id,
            name,
            'claude-endpoint',
            'claude',
            [],
            character,
            source,
            claudeDocs,
            claudeInstall,
            id === 'custom-endpoint'
                ? 'agents.customSetup'
                : id === 'glm'
                  ? 'agents.glmSetup'
                  : 'agents.endpointSetup',
        ),
        keys,
    };
}
const harness = 'https://github.com/deepseek-ai/deepseek-harness';
export const dshEfforts = ['off', 'low', 'high', 'max'];
type AgentIdentity = Pick<Island, 'provider' | 'preset'> & { model?: string };
const nativeEfforts = [...efforts, 'minimal', 'none'];
const acpEfforts = efforts.filter(k => k !== 'max');
// Effort IDs also index plain objects (budgets and quiet minutes). Don't accept prototype keys.
export const effortName = (value: unknown): value is string =>
    typeof value === 'string' &&
    /^[a-z][a-z0-9_-]{0,23}$/.test(value) &&
    !Object.hasOwn(Object.prototype, value);

export function modelEntry(i: AgentIdentity | undefined, list: ModelList = [], model?: string) {
    const id = model || i?.model;
    if (id) return list.find(m => m.model === id);
    // Match the route selected by the DeepSeek adapter, not the CLI's API-key default.
    return (
        (i?.preset === 'dsh' && list.find(m => m.group === 'deepseek-account')) || list.find(m => m.default)
    );
}

export function modelEfforts(i?: AgentIdentity, row?: ModelList[number]) {
    const dsh = i?.provider === 'acp' && i.preset === 'dsh';
    // An explicit empty offering (e.g. Haiku) means default only. Older dsh caches only stored
    // levels on the active route; its fixed levels apply across the account routes.
    if (!row || (dsh && !row.efforts.length))
        return dsh ? dshEfforts : i?.provider === 'acp' ? acpEfforts : nativeEfforts;
    return [
        ...new Set(
            row.efforts.filter(
                e => effortName(e) && (dsh ? dshEfforts.includes(e) : i?.provider !== 'acp' || e !== 'max'),
            ),
        ),
    ];
}

export const effortChoices = (i?: AgentIdentity, list?: ModelList, model?: string) =>
    modelEfforts(i, modelEntry(i, list, model));
// Never coerce an explicit choice. An inherited island setting may not apply to a different model.
export function effectiveEffort(
    i: Island,
    list: ModelList | undefined,
    model: string | undefined,
    effort: string,
) {
    return effort || (i.effort && effortChoices(i, list, model).includes(i.effort) ? i.effort : '');
}
export const isAgy = (i: Pick<Island, 'provider' | 'preset' | 'args' | 'exe'>) =>
    i.preset
        ? i.preset === 'antigravity'
        : i.provider === 'acp' && i.args[0] === 'acp' && (!i.exe || /(?:^|[\\/])agy(?:\.exe)?$/i.test(i.exe));
export const agents: Agent[] = [
    {
        ...entry(
            'dsh',
            'DeepSeek Harness',
            'acp',
            'dsh',
            ['--profile', 'acp'],
            'deepseek',
            harness,
            harness,
            'npm install -g @deepseek-ai/dsh',
            'dsh.account',
        ),
        verified: '2026-12-08',
    },
    entry(
        'codex',
        'Codex',
        'codex',
        'codex',
        [],
        'astra',
        'https://github.com/openai/codex',
        'https://developers.openai.com/codex/cli',
        'npm install -g @openai/codex',
    ),
    entry('claude', 'Claude Code', 'claude', 'claude', [], 'fable', claudeDocs, claudeDocs, claudeInstall),
    {
        ...entry(
            'antigravity',
            'Antigravity',
            'acp',
            'agy',
            ['acp'],
            'gemini',
            'https://antigravity.google/docs/ide/extensions/acp/',
            'https://antigravity.google/docs/cli/tutorial',
            'irm https://antigravity.google/cli/install.ps1 | iex',
            'settings.runsOfficialAgyOverAcpUsingYour',
        ),
        minimum: '1.5.1',
    },
    entry(
        'gemini',
        'Gemini CLI',
        'acp',
        'gemini',
        ['--acp'],
        'gemini',
        'https://github.com/google-gemini/gemini-cli/blob/main/docs/cli/acp-mode.md',
        'https://github.com/google-gemini/gemini-cli',
        'npm install -g @google/gemini-cli',
    ),
    entry(
        'qwen',
        'Qwen Code',
        'acp',
        'qwen',
        ['--acp'],
        'qwen',
        'https://github.com/QwenLM/qwen-code/blob/main/docs/users/qwen-serve.md',
        'https://qwenlm.github.io/qwen-code-docs/en/developers/development/npm/',
        'npm install -g @qwen-code/qwen-code',
    ),
    entry(
        'opencode',
        'OpenCode',
        'acp',
        'opencode',
        ['acp'],
        '',
        'https://opencode.ai/docs/cli/acp/',
        'https://opencode.ai/docs/',
        'npm install -g @opencode/cli',
    ),
    entry(
        'kiro',
        'Kiro CLI',
        'acp',
        'kiro-cli',
        ['acp'],
        '',
        'https://kiro.dev/docs/cli/acp/',
        'https://kiro.dev/docs/getting-started/installation/',
    ),
    entry(
        'kimi-code',
        'Kimi Code',
        'acp',
        'kimi',
        ['acp'],
        'kimi',
        'https://www.kimi.com/code/docs/en/kimi-code-cli/reference/kimi-acp',
        'https://www.kimi.com/en/help/kimi-code/preparation',
        'irm https://code.kimi.com/kimi-code/install.ps1 | iex',
    ),
    entry(
        'grok',
        'Grok Build',
        'acp',
        'grok',
        ['agent', 'stdio'],
        'grok',
        'https://github.com/xai-org/grok-build/blob/main/crates/codegen/xai-grok-pager/docs/user-guide/15-agent-mode.md',
        'https://docs.grok.com/build/overview',
        'irm https://x.ai/cli/unified/install.ps1 | iex',
        'agents.grokPlan',
    ),
    endpoint(
        'deepseek',
        'dsh.endpoint',
        'deepseek',
        'https://api-docs.deepseek.com/quick_start/agent_integrations/claude_code/',
        'https://platform.deepseek.com/api_keys',
    ),
    endpoint(
        'glm',
        'GLM',
        'glm',
        'https://docs.bigmodel.cn/cn/guide/develop/claude',
        'https://bigmodel.cn/apikey/coding-plan-per',
    ),
    endpoint(
        'kimi-api',
        'Kimi API',
        'kimi',
        'https://platform.kimi.com/docs/guide/claude-code-kimi.md',
        'https://platform.kimi.com/console/api-keys',
    ),
    endpoint('custom-endpoint', 'agents.customEndpoint', '', 'https://code.claude.com/docs/en/llm-gateway'),
    entry(
        'custom-acp',
        'settings.acpIsland',
        'acp',
        '',
        [],
        '',
        'https://agentclientprotocol.com/get-started/registry',
        'https://agentclientprotocol.com/get-started/registry',
        undefined,
        'agents.customAcp',
    ),
];
export const agentFor = (id?: string) => agents.find(a => a.id === id);
export const isEndpoint = (i?: Pick<Island, 'preset' | 'provider'>) =>
    i?.provider === 'claude' && agentFor(i.preset)?.kind === 'claude-endpoint';
export const nodeDocs = 'https://nodejs.org/en/download';
export const pwshDocs =
    'https://learn.microsoft.com/powershell/scripting/install/installing-powershell-on-windows';
const official = new Set([
    nodeDocs,
    pwshDocs,
    'https://github.com/chen-006/meow-ai-arena',
    ...agents.flatMap(a => [a.source, a.install, ...(a.keys ? [a.keys] : [])]),
]);
export const allowedAgentLink = (url: unknown): url is string => typeof url === 'string' && official.has(url);

// Turbo is a local permission policy, never an ACP mode identifier.
export function modeOptions(
    value: string,
    modes?: { value: string }[],
): Pick<import('./types').Options, 'permission' | 'mode'> {
    return value === 'turbo'
        ? {
              permission: 'full',
              mode: modes?.some(m => m.value === 'accept-edits') ? 'accept-edits' : 'default',
          }
        : { permission: 'ask', ...(value ? { mode: value } : {}) };
}
export function islandOptions(
    i: Island,
    modes?: { value: string }[],
    models?: ModelList,
): import('./types').Options {
    return {
        model: i.model,
        effort: effectiveEffort(i, models, i.model, ''),
        ...modeOptions(
            i.provider !== 'acp'
                ? ''
                : i.preset === 'dsh'
                  ? i.defaultMode === 'turbo'
                      ? 'turbo'
                      : ''
                  : i.defaultMode || '',
            modes,
        ),
    };
}
