import { version } from '../../../package.json';
import { capabilityAgent, allowedLevel, effortName, isAgy } from '../../shared/agents';
import { plainModel } from '../../shared/model-name';
import { msg } from '../../shared/i18n';
import type {
    AcpInfo,
    CapabilityEvidence,
    Island,
    ModelList,
    ProviderCapabilities,
} from '../../shared/types';
import { imageModalities } from './image-input';
import { grokEffortOption, grokModels, grokSessionState } from './grok-effort';
import { openCodeEvidence, openCodeNoVariants } from '../../shared/opencode-effort';

export const acpInitialize = {
    protocolVersion: 1,
    clientInfo: { name: 'coopland', title: 'CoopLand', version },
    clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
};

// Only the interactive adapter consumes plan operations, not discovery or group chat.
export const acpTurnInitialize = {
    ...acpInitialize,
    clientCapabilities: { ...acpInitialize.clientCapabilities, plan: {} },
};

export function acpVersion(i: Island, hello: any): string | undefined {
    const value =
        hello?.agentInfo?.version ??
        (i.preset === 'grok' && typeof hello?._meta?.grokShell === 'boolean'
            ? hello._meta.agentVersion
            : undefined);
    return typeof value === 'string' && value.length <= 100 ? value : undefined;
}

// A handshake advertises transport features, not actual usage, plans or permission grants.
export function acpFeatures(caps: any): ProviderCapabilities {
    const advertised = (value: unknown): CapabilityEvidence => ({
        state: value === true ? 'available' : value === false ? 'unsupported' : 'unknown',
        source: 'acp-initialize',
        at: Date.now(),
    });
    const resume = caps?.sessionCapabilities?.resume;
    return {
        images: advertised(caps?.promptCapabilities?.image),
        resume: advertised(resume && typeof resume === 'object' && !Array.isArray(resume) ? true : resume),
        // Lack of HTTP transport does not exclude stdio.
        mcp: advertised(caps?.mcpCapabilities?.http === true ? true : undefined),
    };
}

export const categories = ['model', 'thought_level', 'mode'] as const;
type Category = (typeof categories)[number];
type Choice = {
    value: string;
    name: string;
    description?: string;
    group?: string;
    groupName?: string;
    images?: boolean;
};
export type Option = {
    id: string;
    category: Category;
    currentValue?: string;
    options: Choice[];
    legacy?: 'model' | 'mode';
};
export function optionRequest(sessionId: string, o: Option, value: string): [string, object] {
    return o.legacy
        ? ['session/set_' + o.legacy, { sessionId, [o.legacy + 'Id']: value }]
        : ['session/set_config_option', { sessionId, configId: o.id, value }];
}

export function choiceError(field: 'model' | 'thought_level', value: string) {
    return msg(field === 'model' ? 'provider.acpModel' : 'provider.acpEffort', { value });
}

// The category is optional. Recognise conventional IDs too, but never guess from a translated label.
function category(id: string): Category | undefined {
    switch (
        id
            .replace(/([a-z])([A-Z])/g, '$1_$2')
            .replaceAll('-', '_')
            .toLowerCase()
    ) {
        case 'model':
        case 'mode':
            return id === 'model' || id === 'mode' ? id : undefined;
        case 'thought_level':
        case 'reasoning_level':
        case 'thinking_effort':
        case 'effort':
        case 'thinking_level':
        case 'reasoning_effort':
            return 'thought_level';
    }
}
const string = (v: unknown): v is string => typeof v === 'string' && !!v && !v.includes('\0');
function choices(items: any[], legacy?: 'model' | 'mode') {
    const out = new Map<string, Choice>();
    const add = (item: any, group?: any) => {
        const value = legacy === 'model' ? item?.modelId : legacy === 'mode' ? item?.id : item?.value;
        if (!string(value) || out.has(value)) return;
        out.set(value, {
            value,
            name: string(item.name) ? item.name : value,
            description: string(item.description) ? item.description : undefined,
            group: string(group?.group) ? group.group : undefined,
            groupName: string(group?.name) ? group.name : undefined,
            ...imageModalities(item.inputModalities ?? item._meta?.inputModalities),
        });
    };
    for (const item of items) {
        if (Array.isArray(item?.options)) {
            for (const child of item.options) add(child, item);
        } else add(item);
    }
    return [...out.values()];
}

// Shared by the isolated catalog query and live sessions. The wire's IDs and values are opaque.
type Observation = Pick<ModelList[number], 'efforts' | 'defaultEffort'> & {
    evidence: CapabilityEvidence;
    noVariants?: boolean;
};
export class AcpConfig {
    options = new Map<Category, Option>();
    revision = 0;
    defaults: Record<string, string> = {};
    private initialLevels = new Map<string, string>();
    private observed = new Map<string, Observation>();
    private changes = new Set<() => void>();
    private combos?: Set<string>;
    private tier?: string;
    grokState?: unknown;
    grokRequest(model: string, level: string, refreshed?: unknown, catalog?: ModelList[number]) {
        if (
            this.island.preset !== 'grok' ||
            !level ||
            this.options.has('thought_level') ||
            this.mismatch(model)
        )
            return;
        const seen = this.observed.get(model)?.evidence;
        if (!seen || seen.state !== 'unknown' || seen.reason) return;
        const live = grokModels([{ model, default: false, efforts: [] }], this.grokState)[0];
        if (
            live.capabilities?.effort?.state === 'unsupported' ||
            (live.efforts.length && !live.efforts.includes(level))
        )
            return;
        return grokEffortOption(refreshed ?? this.grokState, model, level, catalog);
    }
    // A provider-wide catalog has no session identity. Defaults and selections must
    // come from this session, including on resume/load.
    constructor(
        private island: Island,
        _previous?: AcpInfo,
        _resumed = false,
    ) {}

    // Some peers acknowledge first, then replace the selectors in another stdout read.
    // Bound both the missing-menu wait and the short quiet period after a switch.
    settle(ready: () => boolean, quiet = 0) {
        if (!quiet && ready()) return Promise.resolve();
        return new Promise<void>(resolve => {
            let timer: ReturnType<typeof setTimeout> | undefined;
            const done = () => {
                clearTimeout(timer);
                clearTimeout(limit);
                this.changes.delete(changed);
                resolve();
            };
            const changed = () => {
                clearTimeout(timer);
                if (ready()) timer = setTimeout(done, quiet);
            };
            const limit = setTimeout(done, 350);
            this.changes.add(changed);
            changed();
        });
    }

    failed(model: string) {
        this.observed.set(model, {
            efforts: [],
            evidence: { state: 'failed', source: 'acp-config', at: Date.now() },
        });
    }

    setupReply(v: any) {
        if (!this.revision || !v?.configOptions) return v;
        const { configOptions, ...rest } = v;
        return rest;
    }

    update(v: any) {
        if (this.island.preset === 'grok') this.grokState = grokSessionState(this.grokState, v);
        if (v?.sessionUpdate === 'current_mode_update') {
            const mode = this.options.get('mode');
            if (mode && string(v.currentModeId))
                this.options.set('mode', { ...mode, currentValue: v.currentModeId });
            return false;
        }
        const select = v?.sessionUpdate === 'config_option_update' || v?.configOptions !== undefined;
        if (!select && !v?.models && !v?.modes) return false;
        this.revision++;
        const previous = this.options.get('model')?.currentValue;
        const oldControl = this.options.get('thought_level')?.id;
        let unreadable = false;
        if (select) {
            // A config update replaces the select list, not legacy fields supplied separately.
            for (const [key, o] of this.options) if (!o.legacy) this.options.delete(key);
            const controls = Array.isArray(v.configOptions) ? v.configOptions : [];
            unreadable = !Array.isArray(v.configOptions);
            let selector = false;
            for (const o of controls) {
                const tag = string(o?.category) ? o.category : undefined;
                if (o?.category != null && !tag) {
                    if (string(o?.id) && category(o.id) === 'thought_level') unreadable = true;
                    continue;
                }
                const variant =
                    this.island.preset === 'opencode' && (tag === 'variant' || o?.id === 'variant');
                const byId = string(o?.id) ? category(o.id) : undefined;
                const key =
                    !tag || tag === 'other'
                        ? (byId ?? (variant ? 'thought_level' : undefined))
                        : tag === 'variant' && variant
                          ? 'thought_level'
                          : category(tag);
                if (key === 'thought_level') {
                    if (
                        selector ||
                        controls.some((x: any) => x !== o && x?.id === o.id) ||
                        !string(o.id) ||
                        (o.type && o.type !== 'select') ||
                        !Array.isArray(o.options)
                    ) {
                        unreadable = true;
                        selector = true;
                        this.options.delete('thought_level');
                        continue;
                    }
                    selector = true;
                } else if (!key && (byId === 'thought_level' || variant || tag === 'variant'))
                    unreadable = true;
                if (
                    !key ||
                    !string(o?.id) ||
                    (o.type && o.type !== 'select') ||
                    !Array.isArray(o.options) ||
                    (this.options.has(key) && !this.options.get(key)?.legacy)
                )
                    continue;
                const values = choices(o.options);
                const empty = o.options.every(
                    (group: any) => Array.isArray(group?.options) && !group.options.length,
                );
                if (!values.length && !(key === 'thought_level' && empty)) {
                    if (key === 'thought_level') unreadable = true;
                    continue;
                }
                this.options.set(key, {
                    id: o.id,
                    category: key,
                    currentValue: string(o.currentValue) ? o.currentValue : undefined,
                    options: values,
                });
            }
        }
        // Some servers mix new and old fields. Prefer configOptions independently for each field.
        for (const key of ['model', 'mode'] as const) {
            const rows = key === 'model' ? v.models?.availableModels : v.modes?.availableModes;
            if (!Array.isArray(rows)) continue;
            const values = choices(rows, key);
            if (this.options.has(key) && !this.options.get(key)?.legacy) {
                if (key === 'model' && isAgy(this.island)) this.combos = new Set(values.map(o => o.value));
                continue;
            }
            const current = key === 'model' ? v.models.currentModelId : v.modes.currentModeId;
            this.options.set(key, {
                id: key,
                category: key,
                legacy: key,
                currentValue: string(current) ? current : undefined,
                options: values,
            });
        }
        for (const [key, o] of this.options)
            if (key !== 'thought_level' && o.options.some(c => c.value === o.currentValue))
                this.defaults[key] ??= o.currentValue!;
        const model = this.options.get('model')?.currentValue ?? '';
        if (previous && model !== previous) this.initialLevels.delete(model);
        if (!select && previous && model !== previous) this.options.delete('thought_level');
        const thought = this.options.get('thought_level');
        if (thought?.id !== oldControl) this.initialLevels.delete(model);
        const level = thought?.currentValue;
        const initial = this.initialLevels.get(model);
        if (!thought || (initial && !this.offersLevel(initial))) this.initialLevels.delete(model);
        // Remember absence too: an explicit setter must not become the default on its own reply.
        if (thought?.options.length && !this.initialLevels.has(model))
            this.initialLevels.set(model, level && this.offersLevel(level) ? level : '');
        if (select && (!model || !this.offersModel(model))) {
            this.observed.clear();
            this.initialLevels.clear();
            delete this.defaults.thought_level;
        }
        if (model && this.offersModel(model)) {
            const efforts = thought?.options.map(o => o.value).filter(e => this.offersLevel(e)) ?? [];
            const defaultEffort = this.defaultLevel();
            this.observed.set(model, {
                noVariants:
                    this.island.preset === 'opencode' &&
                    !thought &&
                    !unreadable &&
                    openCodeNoVariants(v, model),
                efforts,
                defaultEffort,
                evidence: {
                    ...(!efforts.length && (unreadable || thought?.options.length)
                        ? { reason: 'unrecognized' as const }
                        : {}),
                    state: efforts.length
                        ? 'available'
                        : thought?.options.length === 0
                          ? 'unsupported'
                          : 'unknown',
                    source:
                        this.island.preset === 'opencode' && thought?.id === 'variant'
                            ? 'acp-variant'
                            : 'acp-config',
                    at: Date.now(),
                },
            });
            if (model === this.defaults.model) {
                if (defaultEffort) this.defaults.thought_level = defaultEffort;
                else delete this.defaults.thought_level;
            }
        }
        for (const notify of this.changes) notify();
        if (string(v._meta?.antigravity?.tier?.name)) this.tier = v._meta.antigravity.tier.name;
        return true;
    }

    // Legacy set_model can acknowledge with {}. This is sufficient to proceed,
    // but it is not an independent selection report and cannot carry old levels.
    private acknowledged?: Option;
    acknowledge(option: Option, value: string) {
        if (!option.legacy || this.options.get(option.category) !== option) return;
        option.currentValue = value;
        if (option.legacy === 'model') {
            this.acknowledged = option;
            this.options.delete('thought_level');
        }
    }
    selection() {
        const field = this.options.get('model');
        if (
            !field ||
            field === this.acknowledged ||
            !field.currentValue ||
            !this.offersModel(field.currentValue)
        )
            return;
        const name = plainModel(field.currentValue);
        if (!name) return;
        const effort = this.options.get('thought_level')?.currentValue;
        return {
            name,
            ...(effort && this.offersLevel(effort) ? { effort } : {}),
        };
    }

    offersModel(value: string) {
        return this.options.get('model')?.options.some(o => o.value === value);
    }
    offersLevel(level: string) {
        if (!allowedLevel(this.island, level)) return false;
        const model = this.options.get('model')?.currentValue;
        if (!model || !this.offersModel(model)) return false;
        if (this.combos && !this.combos.has(model + '-' + level)) return false;
        return this.options.get('thought_level')?.options.some(o => o.value === level);
    }
    defaultLevel() {
        const initial = this.initialLevels.get(this.options.get('model')?.currentValue ?? '');
        return initial && this.offersLevel(initial) ? initial : undefined;
    }
    // A currentValue alone is not proof: the latest menu must still offer the exact wire ID.
    mismatch(model?: string, effort?: string) {
        if (model && (!this.offersModel(model) || this.options.get('model')?.currentValue !== model))
            return choiceError('model', model);
        if (
            effort &&
            (!this.offersLevel(effort) || this.options.get('thought_level')?.currentValue !== effort)
        )
            return choiceError('thought_level', effort);
    }
    catalog(version?: string, images?: boolean): AcpInfo {
        const levels =
            this.options
                .get('thought_level')
                ?.options.map(o => o.value)
                .filter(effortName) ?? [];
        const info: AcpInfo = {
            version: string(version) ? version : undefined,
            ...(images !== undefined ? { images } : {}),
            tier: this.tier,
            defaults: { ...this.defaults },
            modes: this.options.get('mode')?.options.map(({ value, name }) => ({ value, name })) ?? [],
            models: (this.options.get('model')?.options ?? []).map(o => {
                const seen = this.observed.get(o.value);
                const efforts = this.combos
                    ? levels.filter(e => this.combos!.has(o.value + '-' + e))
                    : (seen?.efforts ?? []);
                const effort: CapabilityEvidence = this.combos
                    ? {
                          state: efforts.length ? 'available' : 'unknown',
                          source: 'acp-combinations',
                          at: Date.now(),
                      }
                    : seen
                      ? openCodeEvidence(seen.evidence, version, !!seen.noVariants)
                      : { state: 'unknown' };
                return {
                    agentId: capabilityAgent(this.island),
                    capabilities: { effort },
                    model: o.value,
                    name: o.name,
                    description: o.description,
                    group: o.group,
                    groupName: o.groupName,
                    ...(o.images !== undefined ? { images: o.images } : {}),
                    default: o.value === this.defaults.model,
                    defaultEffort:
                        seen?.defaultEffort && efforts.includes(seen.defaultEffort)
                            ? seen.defaultEffort
                            : undefined,
                    efforts: [...efforts],
                };
            }),
        };
        if (this.island.preset === 'grok' && info.models.length)
            info.models = grokModels(info.models, this.grokState);
        return info;
    }
}
