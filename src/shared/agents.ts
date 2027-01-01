import { efforts, type Island, type ModelList, type Provider } from './types';
import type { CapabilityEvidence, ProviderCapabilities, Snapshot } from './types';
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
    loginCommand?: string;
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
export const capabilityAgent = (i: AgentIdentity) =>
    i.provider === 'acp' ? i.preset || 'custom-acp' : i.provider;
export const catalogLifetime = 43200000;
const nativeEfforts = [...efforts, 'minimal', 'none'];
const acpEfforts = efforts.filter(k => k !== 'max');
// Effort IDs also index plain objects (budgets and quiet minutes). Don't accept prototype keys.
export const effortName = (value: unknown): value is string =>
    typeof value === 'string' &&
    /^[a-z][a-z0-9_-]{0,23}$/.test(value) &&
    !Object.hasOwn(Object.prototype, value);

type Status = NonNullable<Snapshot['modelStatus']>[string] & { withdrawn?: true };
type Row = ModelList[number];

// Only Service has both the status and the retained catalog. Keep the last good
// rows intact for display and persistence. List-only main-process consumers (e.g.
// Store.validOptions) must see expiry/failure too, even without a new IPC snapshot.
const statusOf = new WeakMap<Row, () => Status | undefined>();
export function trackCatalog(list: ModelList, status: () => Status | undefined) {
    return list.map(row => {
        const copy = { ...row };
        statusOf.set(copy, status);
        return copy;
    });
}
export function catalogStatus(s: Pick<Snapshot, 'modelStatus' | 'acp'>, id: string): Status | undefined {
    const status = s.modelStatus?.[id];
    const clear = s.acp?.[id]?.capabilities?.model;
    if (!status?.failed && clear?.state === 'stale' && (clear.at ?? 0) >= (status?.at ?? 0))
        return { at: clear.at, withdrawn: true };
    return status;
}
function invalidStatus(status?: Status, now = Date.now()) {
    if (status?.failed) return 'failed';
    if (status?.withdrawn) return 'stale';
    const at = status?.at;
    if (at !== undefined && (!Number.isFinite(at) || at > now || now - at >= catalogLifetime)) return 'stale';
}
function invalidRoute(row: Row, now = Date.now()) {
    const model = row.capabilities?.model;
    return (
        invalidStatus(statusOf.get(row)?.(), now) ??
        invalidStatus(model, now) ??
        (model && model.state !== 'available' ? model.state : undefined)
    );
}

// Serialize status for list-only renderer consumers. Never export an expired tier.
export function snapshotModels(s: Pick<Snapshot, 'models' | 'modelStatus' | 'acp'>) {
    const result = { ...s.models };
    for (const [id, rows] of Object.entries(result)) {
        const state = invalidStatus(catalogStatus(s, id));
        if (!state) continue;
        result[id] = rows.map(({ fastTier, ...m }) => ({
            ...m,
            capabilities: {
                ...m.capabilities,
                model: { state },
                effort: { ...m.capabilities?.effort, state },
            },
        }));
    }
    return result;
}

export function modelEntry(
    i: AgentIdentity | undefined,
    list: ModelList = [],
    model?: string,
): ModelList[number] | undefined {
    const id = model || i?.model;
    // Match the route selected by the DeepSeek adapter, not the CLI's API-key default.
    const row = id
        ? list.find(m => m.model === id)
        : (i?.provider === 'acp' && i.preset === 'dsh' && list.find(m => m.group === 'deepseek-account')) ||
          list.find(m => m.default);
    if (
        typeof row?.model !== 'string' ||
        !row.model.trim() ||
        (i && row.agentId && row.agentId !== capabilityAgent(i))
    )
        return;
    // A cached or imported catalog may have stale provider metadata. Never mutate the cache
    // or let a foreign / malformed tier satisfy a caller's explicit route check.
    if (row.fastTier !== undefined && !modelFast(i, row)) {
        const { fastTier, ...rest } = row;
        const status = statusOf.get(row);
        if (status) statusOf.set(rest, status);
        return rest;
    }
    return row;
}

// null means there is no concrete catalog answer, not that the provider served this tier.
export function modelFast(i?: AgentIdentity, row?: ModelList[number]): boolean | null {
    if (!i) return null;
    if (i.provider !== 'codex') return false;
    if (typeof row?.model !== 'string' || !row.model.trim()) return null;
    if ((row.agentId && row.agentId !== capabilityAgent(i)) || invalidRoute(row)) return null;
    return row.fastTier === 'priority' || row.fastTier === 'fast';
}

// Keep ACP wire values intact. The static DSh list describes legacy settings, not a live menu.
export function allowedLevel(i: AgentIdentity, e: string) {
    return (
        effortName(e) &&
        (i.provider === 'acp'
            ? i.preset !== 'antigravity' || e !== 'max'
            : !['ultracode', 'fast', 'ultrafast', 'priority', 'standard'].includes(e))
    );
}

export function modelEfforts(i?: AgentIdentity, row?: Row, now = Date.now()) {
    if (!i || typeof row?.model !== 'string' || !row.model.trim() || invalidRoute(row, now)) return [];
    if (row.agentId && row.agentId !== capabilityAgent(i)) return [];

    const evidence = row.capabilities?.effort;
    if (evidence && (evidence.state !== 'available' || invalidStatus(evidence, now))) return [];
    const source = evidence?.source;
    if (i.provider === 'acp') {
        // Untagged pre-preset in-memory menus are accepted only as direct per-row lists.
        // Legacy disk rows are marked unknown when loaded, never treated as live.
        if (!source && (i.preset || row.agentId || evidence)) return [];
        if (
            source &&
            !(
                source === 'acp-config' ||
                source === 'provider-event' ||
                (source === 'acp-variant' && i.preset === 'opencode') ||
                (source === 'grok-models' && i.preset === 'grok') ||
                ((source === 'agy-models' || source === 'acp-combinations') &&
                    (!i.preset || i.preset === 'antigravity'))
            )
        )
            return [];
    } else if (
        source &&
        source !== 'provider-event' &&
        source !== (i.provider === 'codex' ? 'codex-model-list' : 'claude-initialize')
    )
        return [];
    return [...new Set(row.efforts.filter(e => effortName(e) && allowedLevel(i, e)))];
}

// A past per-model observation is a recheck candidate, never an effort permission.
// Strip the tracked catalog status only on this copy, then apply the normal source/id filters.
export function lastKnownEfforts(i: AgentIdentity, row?: Row, now = Date.now()) {
    const e = row?.capabilities?.effort;
    if (
        !scopedAcp(i) ||
        row?.agentId !== capabilityAgent(i) ||
        !e ||
        !['available', 'stale', 'failed'].includes(e.state) ||
        e.reason ||
        !e.at ||
        !Number.isFinite(e.at) ||
        e.at <= 0 ||
        e.at > now ||
        statusOf.get(row)?.()?.withdrawn
    )
        return [];
    return modelEfforts(i, { ...row, capabilities: { effort: { ...e, state: 'available' } } }, e.at);
}

export function effortChoices(i?: AgentIdentity, list?: ModelList, model?: string) {
    // Syntax only for Store.validIsland and backwards-compatible settings serialization.
    // Turn validation supplies a model string, including '' for the default route.
    if (!list && model === undefined && i && 'effort' in i && effortName(i.effort)) {
        const syntax = i.provider !== 'acp' ? nativeEfforts : i.preset === 'dsh' ? dshEfforts : acpEfforts;
        return syntax.includes(i.effort) ? [i.effort] : [];
    }
    const row = modelEntry(i, list, model);
    const offered = modelEfforts(i, row);
    if (offered.length || !i || i.provider === 'acp' || isEndpoint(i)) return offered;
    // A partial native catalog is not a denial. Never reinterpret a withdrawn row, a
    // foreign catalog, or a concrete refusal as permission to use compatibility levels.
    if (
        !row &&
        list?.length &&
        (i.provider === 'codex' ||
            !(model || i.model) ||
            list.some(m => m.agentId && m.agentId !== capabilityAgent(i)))
    )
        return [];
    if (row) {
        const e = row.capabilities?.effort;
        if (
            invalidRoute(row) ||
            row.efforts.length ||
            invalidStatus(e) ||
            (e &&
                (e.state !== 'unknown' ||
                    e.reason ||
                    (e.source &&
                        e.source !== (i.provider === 'codex' ? 'codex-model-list' : 'claude-initialize'))))
        )
            return [];
    }
    return [...efforts];
}

// Match Service.refreshModels. Reading one model must not renew a different model's evidence.
export function modelCapabilities(
    i: AgentIdentity,
    list: ModelList | undefined,
    model?: string,
    status?: NonNullable<Snapshot['modelStatus']>[string],
    now = Date.now(),
) {
    const row = modelEntry(i, list, model);
    const levels = modelEfforts(i, row, now);
    status ??= row && statusOf.get(row)?.();
    const project = (e: CapabilityEvidence): CapabilityEvidence => {
        const at = e.at ?? status?.at;
        const state = invalidStatus(status, now) ?? invalidStatus(e, now);
        if (state) return { ...e, at, state };
        return { ...e, at };
    };
    // Old ACP lists copied one menu onto every model. They cannot attest to a route.
    const evidence: CapabilityEvidence =
        row?.capabilities?.effort ??
        (levels.length
            ? {
                  state: 'available',
                  source:
                      i.provider === 'codex'
                          ? 'codex-model-list'
                          : i.provider === 'claude'
                            ? 'claude-initialize'
                            : undefined,
              }
            : { state: 'unknown' });
    const route = project(row?.capabilities?.model ?? { state: row ? 'available' : 'unknown' });
    const effort =
        row && route.state !== 'available'
            ? route
            : project(
                  evidence.state === 'available' && !levels.length
                      ? { ...evidence, state: 'unknown' }
                      : evidence,
              );
    const available = effort.state === 'available' ? levels : [];
    const capabilities: ProviderCapabilities = { ...row?.capabilities };
    // An ACP model may narrow a handshake, never enable image input on its own.
    if (row?.images === false || (row?.images === true && i.provider !== 'acp'))
        capabilities.images = project({
            state: row.images ? 'available' : 'unsupported',
            source:
                i.provider === 'acp'
                    ? 'acp-config'
                    : i.provider === 'codex'
                      ? 'codex-model-list'
                      : 'claude-initialize',
        });
    return {
        agentId: capabilityAgent(i),
        model: row?.model,
        capabilities: {
            ...capabilities,
            model: route,
            effort,
        },
        efforts: available,
        defaultEffort:
            row?.defaultEffort && available.includes(row.defaultEffort) ? row.defaultEffort : undefined,
    };
}

// Entry point for snapshot consumers. A cleared live menu invalidates the old picker
// even if Service kept a last-known list on disk. A refresh failure remains distinct.
export function snapshotCapabilities(
    s: Pick<Snapshot, 'models' | 'modelStatus' | 'acp'>,
    i: Island,
    model?: string,
    now = Date.now(),
) {
    const info = i.provider === 'acp' ? s.acp?.[i.id] : undefined;
    const status = catalogStatus(s, i.id);
    const result = modelCapabilities(i, s.models[i.id], model, status, now);
    const capabilities: ProviderCapabilities = { ...info?.capabilities, ...result.capabilities };
    if (info?.cached) {
        for (const key of ['images', 'resume', 'mcp'] as const) {
            const e = capabilities[key];
            if (e?.source === 'acp-initialize') capabilities[key] = { ...e, state: 'stale' };
        }
    }
    const clear = info?.capabilities?.model;
    if (status?.withdrawn && clear) {
        capabilities.model = capabilities.effort = clear;
        return { ...result, capabilities, efforts: [], lastKnownEfforts: [], defaultEffort: undefined };
    }
    const pending =
        !result.efforts.length &&
        (!s.models[i.id]?.length ||
            (capabilities.effort?.state === 'unknown' &&
                !invalidStatus(status, now) &&
                !invalidStatus(capabilities.effort, now)))
            ? effortChoices(i, s.models[i.id], model)
            : [];
    const state = capabilities.effort?.state;
    const previous =
        state === 'stale' || state === 'failed' ? modelEntry(i, s.models[i.id], model) : undefined;
    const known = previous ? lastKnownEfforts(i, previous, now) : [];
    if (known.length && capabilities.effort)
        capabilities.effort = { ...capabilities.effort, at: previous?.capabilities?.effort?.at };
    return {
        ...result,
        capabilities,
        efforts: pending.length ? pending : result.efforts,
        lastKnownEfforts: known,
    };
}
// Compatibility choices are not evidence for multi-seat dispatch or cost estimates.
export function verifiedCapabilities(...args: Parameters<typeof snapshotCapabilities>) {
    const info = snapshotCapabilities(...args);
    return info.capabilities.effort?.state === 'available'
        ? info
        : { ...info, efforts: [], defaultEffort: undefined };
}
// Never coerce an explicit choice. An inherited island setting may not apply to a different model.
export function effectiveEffort(
    i: Island,
    list: ModelList | undefined,
    model: string | undefined,
    effort: string,
) {
    return effort || (i.effort && effortChoices(i, list, model ?? '').includes(i.effort) ? i.effort : '');
}
export const scopedAcp = (i: AgentIdentity) =>
    i.provider === 'acp' && ['dsh', 'grok', 'opencode', 'qoder'].includes(i.preset ?? '');

// A disconnected conversation may use an independent catalog, but not the last
// selector published by a different live session (including pre-upgrade caches).
export function conversationModels(i: AgentIdentity, rows: ModelList = [], remote?: string) {
    if (!remote || !scopedAcp(i)) return rows;
    return rows.map(m =>
        m.acpCatalog
            ? m
            : {
                  ...m,
                  efforts: [],
                  defaultEffort: undefined,
                  capabilities: { ...m.capabilities, effort: { state: 'unknown' as const } },
              },
    );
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
    {
        ...entry(
            'qoder',
            'Qoder CLI',
            'acp',
            'qoder',
            ['--acp'],
            '',
            'https://docs.qoder.com/cli/acp',
            'https://docs.qoder.com/cli/installation',
        ),
        loginCommand: 'qoder login',
        verified: '2026-12-28',
    },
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
export const pwshReleases = 'https://github.com/PowerShell/PowerShell/releases';
const official = new Set([
    nodeDocs,
    pwshDocs,
    pwshReleases,
    'https://github.com/chen-006/meow-ai-arena',
    'https://github.com/chen-006/meow-ai-arena/tree/ca1158c812a69a0cc3e4c8dc2a53366a5fdf30ad',
    'https://github.com/FYJAVA-ai/3D-AIChanModel',
    'https://github.com/FYJAVA-ai/3D-AIChanModel/tree/af54e8123c2825b80bc6f188f36659da0335d8ae',
    'https://github.com/MJorgin/aigirls-commons',
    'https://creativecommons.org/licenses/by/4.0/',
    'https://github.com/MJorgin/aigirls-commons/blob/main/LICENSE-ASSETS.md',
    'https://github.com/MJorgin/aigirls-commons/blob/main/docs/upstream-catalog.md',
    'https://creativecommons.org/licenses/by-nc-sa/4.0/',
    'https://github.com/shuaizenge/ai-girls/blob/0e4d101171fa1ee6034288748343346131cff62c/NOTICE.md',
    'https://github.com/MJorgin/aigirls-commons/blob/main/characters/mimo-rabbit-girl/README.md',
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
              mode: modes?.some(m => m.value === 'accept-edits')
                  ? 'accept-edits'
                  : !modes || modes.some(m => m.value === 'default')
                    ? 'default'
                    : undefined,
          }
        : { permission: 'ask', ...(value ? { mode: value } : {}) };
}
export function islandAccess(
    i: Island,
    modes?: { value: string }[],
): Pick<import('./types').Options, 'permission' | 'mode'> {
    if (i.provider !== 'acp') return { permission: i.defaultPermission ?? 'ask' };
    if (i.preset === 'dsh') return { permission: i.defaultMode === 'turbo' ? 'full' : 'ask' };
    return modeOptions(i.defaultMode || '', modes);
}
// At creation, islandOptions/turnOptions already copy the current default. An empty model
// saved on a thread therefore means the provider default, not a later island owner's route.
export function conversationIsland(i: Island, saved?: { model: string }) {
    return saved?.model === '' && i.model ? { ...i, model: '' } : i;
}
export function islandOptions(
    i: Island,
    modes?: { value: string }[],
    models?: ModelList,
): import('./types').Options {
    // A saved, explicit ACP route stays pending even if a new menu narrows.
    // Don't turn a missing level into an implicit default. This is not a grant:
    // validOptions must still verify the exact choice before sending.
    const pinned = i.model && i.effort;
    const evidence = pinned && modelCapabilities(i, models, i.model).capabilities.effort?.state;
    return {
        model: i.model,
        effort:
            (pinned && scopedAcp(i)) || evidence === 'stale' || evidence === 'failed'
                ? i.effort
                : effectiveEffort(i, models, i.model, ''),
        ...islandAccess(i, modes),
    };
}
