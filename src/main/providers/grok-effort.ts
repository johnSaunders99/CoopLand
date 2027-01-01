import { effortName, modelEfforts } from '../../shared/agents';
import type { ModelList } from '../../shared/types';
import type { Option } from './acp-config';

type Fields = Record<string, unknown>;
const fields = (v: unknown): Fields => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Fields) : {});
type Model = { modelId: string; name: string; _meta: Fields };
type State = { currentModelId?: string; availableModels: Model[] };
const id = (v: unknown): v is string =>
    typeof v === 'string' && !!v.trim() && v.length <= 200 && !v.includes('\0');
const unavailable = (meta: Fields) =>
    meta.supportsReasoningEffort === false ||
    (Array.isArray(meta.reasoningEfforts) && meta.reasoningEfforts.length === 0);
const locked = (meta: Fields) => Array.isArray(meta.reasoningEfforts) && meta.reasoningEfforts.length === 1;

// Only retain the model directory, not the rest of initialize._meta (host, plugins, etc.).
function directory(raw: unknown): State | undefined {
    const { currentModelId, availableModels } = fields(raw);
    if (!Array.isArray(availableModels)) return;
    const models = new Map<string, Model>();
    for (const item of availableModels) {
        const { modelId, name, _meta } = fields(item);
        if (!id(modelId) || models.has(modelId)) continue;
        const meta = fields(_meta);
        const retained: Fields = {};
        for (const key of ['reasoningEfforts', 'reasoningEffort', 'supportsReasoningEffort'])
            if (Object.hasOwn(meta, key)) retained[key] = meta[key];
        models.set(modelId, { modelId, name: id(name) ? name : modelId, _meta: retained });
    }
    return {
        currentModelId: id(currentModelId) ? currentModelId : undefined,
        availableModels: [...models.values()],
    };
}

// Grok can finish fetching its account-specific catalog AFTER the initial handshake.
// Like 'grok models', ask the same authenticated ACP process, without creating or prompting a session.
export async function grokModelState(
    hello: unknown,
    rpc?: (method: string, params: object) => Promise<unknown>,
    grokPreset = false,
): Promise<unknown> {
    const meta = fields(fields(hello)._meta);
    const initial = directory(meta.modelState);
    // Build 2.0.25 can announce grokShell:false and only the Auto placeholder.
    // Only the configured Grok adapter may ask that peer for its real model IDs.
    if (
        meta.grokShell !== true &&
        !(
            grokPreset &&
            meta.grokShell === false &&
            initial?.availableModels.length === 1 &&
            initial.availableModels[0].modelId === 'default' &&
            initial.availableModels[0].name === 'Auto'
        )
    )
        return;
    const complete = initial?.availableModels.every(
        ({ _meta: m }) => unavailable(m) || Array.isArray(m.reasoningEfforts),
    );
    if (!rpc || (initial?.availableModels.length && complete)) return initial;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        const deadline = new Promise<undefined>(resolve => {
            timer = setTimeout(() => resolve(undefined), 2000);
        });
        let reply: unknown;
        try {
            reply = await Promise.race([rpc('x.ai/models/list', {}), deadline]);
        } catch (error) {
            if (fields(error).code !== -32601) return initial;
            reply = await Promise.race([rpc('_x.ai/models/list', {}), deadline]);
        }
        const { error, result } = fields(reply);
        if (error != null) return initial;
        const fresh = directory(result ?? reply);
        if (!fresh?.availableModels.length) return initial;
        // A lookup to fill a different model's missing metadata must not unlock this one.
        const previous = new Map(initial?.availableModels.map(m => [m.modelId, m]));
        fresh.availableModels = fresh.availableModels.map(model => {
            const prior = previous.get(model.modelId);
            if (!prior || unavailable(model._meta)) return model;
            return unavailable(prior._meta) || locked(prior._meta) ? prior : model;
        });
        return fresh;
    } catch {
        // An unavailable optional extension must not prevent standard ACP session discovery.
        return initial;
    } finally {
        clearTimeout(timer);
    }
}

// Only Grok's private x.ai/sessionConfig calls efforts "mode". Ordinary ACP modes are permissions.
const otherModes = new Set([
    'ask',
    'full',
    'read',
    'plan',
    'turbo',
    'accept-edits',
    'fast',
    'ultrafast',
    'priority',
    'standard',
]);
export function grokSessionState(state: unknown, session: unknown): unknown {
    const prior = directory(state);
    const reply = fields(session);
    const local = directory(reply.models);
    const meta = fields(reply._meta);
    const detail = fields(meta['x.ai/sessionDetail']);
    const options = fields(meta['x.ai/sessionConfig']).options;
    const items = Array.isArray(options) ? options.map(fields) : [];
    const models = items.filter(o => o.category === 'model' && id(o.id));
    const selected = models.filter(o => o.selected === true);
    const current = local?.currentModelId ?? detail.currentModelId ?? selected[0]?.id;
    // A private extension can trail the standard selector by one model switch.
    const controls = Array.isArray(reply.configOptions) ? reply.configOptions.map(fields) : [];
    const sameSession =
        (!detail.sessionId || detail.sessionId === reply.sessionId) &&
        (!detail.currentModelId || detail.currentModelId === current) &&
        controls.every(o => (o.category !== 'model' && o.id !== 'model') || o.currentValue === current);
    const modes =
        sameSession && selected.length === 1 && selected[0].id === current
            ? items.filter(o => o.category === 'mode' && effortName(o.id) && !otherModes.has(o.id))
            : [];
    const fromMenu =
        sameSession && models.length
            ? directory({
                  currentModelId: current,
                  availableModels: models.map(o => ({ modelId: o.id, name: o.label })),
              })
            : undefined;
    const source = local ?? fromMenu ?? prior;
    if (!source) return;
    const previous = new Map(prior?.availableModels.map(m => [m.modelId, m._meta]));
    return {
        ...source,
        availableModels: source.availableModels.map(model => {
            const data = model._meta;
            // A bare session model row does not revoke a known menu. An explicit denial or
            // replacement does, including a single locked value or a deliberately empty list.
            let merged = { ...previous.get(model.modelId), ...data };
            if (model.modelId === current && modes.length && !unavailable(merged) && !locked(merged)) {
                merged = {
                    supportsReasoningEffort: true,
                    reasoningEfforts: modes.map(o => o.id),
                    reasoningEffort: modes.find(o => o.selected === true)?.id,
                };
            }
            return { ...model, _meta: merged };
        }),
    };
}

function menu({ _meta: meta }: Model) {
    // A capability flag or a familiar model ID is not an account-specific selector.
    const entries = meta.reasoningEfforts;
    if (
        (meta.supportsReasoningEffort !== undefined && meta.supportsReasoningEffort !== true) ||
        !Array.isArray(entries)
    )
        return;
    const efforts: string[] = [];
    let recommended: string | undefined;
    let reported: string | undefined;
    for (const entry of entries) {
        const option = fields(entry);
        const sampling = typeof entry === 'string' ? entry : (option.value ?? option.id);
        // The selector is the id. The sampling value is only used for mapping the default.
        const selector = option.id ?? sampling;
        if (!effortName(selector) || !effortName(sampling) || efforts.includes(selector)) continue;
        efforts.push(selector);
        if (option.default === true) recommended ??= selector;
        if (sampling === meta.reasoningEffort) reported ??= selector;
    }
    return { efforts, defaultEffort: meta.reasoningEffort === undefined ? recommended : reported };
}

export function grokModels(rows: ModelList, state: unknown): ModelList {
    const catalog = directory(state);
    if (!catalog?.availableModels.length) return rows;
    const entries = new Map(catalog.availableModels.map(m => [m.modelId, m]));
    const base: ModelList = rows.length
        ? rows
        : catalog.availableModels.map(m => ({
              agentId: 'grok',
              model: m.modelId,
              name: m.name,
              default: m.modelId === catalog.currentModelId,
              efforts: [],
          }));
    return base.map(row => {
        const model = entries.get(row.model);
        const evidence = row.capabilities?.effort;
        if (
            !model ||
            (model.modelId === 'default' && model.name === 'Auto') ||
            (row.agentId && row.agentId !== 'grok') ||
            row.efforts.length ||
            (evidence && (evidence.state !== 'unknown' || evidence.reason))
        )
            return row;
        const values = menu(model);
        if (!values?.efforts.length && !unavailable(model._meta)) return row;
        return {
            ...row,
            ...values,
            capabilities: {
                ...row.capabilities,
                effort: {
                    state: values?.efforts.length ? 'available' : 'unsupported',
                    source: 'grok-models',
                    at: Date.now(),
                },
            },
        };
    });
}

// A request candidate only. A matching, fresh configOptions reply/update is required before prompt.
export function grokEffortOption(
    state: unknown,
    model: string,
    requested: string,
    catalog?: ModelList[number],
): Option | undefined {
    const match = directory(state)?.availableModels.find(m => m.modelId === model);
    const values = match && menu(match);
    // A restarted client can expose just the ID. Use only this model's still-valid,
    // version-matched directory as a *request*. Never fill an explicit or malformed menu.
    const levels =
        values?.efforts ??
        (match &&
        (match._meta.supportsReasoningEffort === undefined || match._meta.supportsReasoningEffort === true) &&
        match._meta.reasoningEfforts === undefined &&
        catalog?.acpCatalog &&
        catalog.model === model &&
        catalog.agentId === 'grok' &&
        catalog.capabilities?.effort?.source === 'grok-models' &&
        catalog.capabilities.effort.at
            ? modelEfforts({ provider: 'acp', preset: 'grok' }, catalog)
            : []);
    if (!levels.includes(requested)) return;
    return {
        id: 'reasoning_effort',
        category: 'thought_level',
        currentValue: '',
        options: levels.map(value => ({ value, name: value })),
    };
}
