// Isolated ACP peers for the model picker. The trace intentionally excludes prompts, paths and tools.
import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

const grok = 'grok-4.7';
const mimo = 'opencode/mimo-v2.6-flash-free';
const deep = 'opencode/deepseek-v4.1-flash-free';
const qwen = 'qwen4-max';
const sessions = new Map();
const choices = values => values.map(value => ({ value, name: value }));
const option = (id, category, currentValue, values) => ({
    id,
    category,
    currentValue,
    type: 'select',
    options: choices(values),
});
const levels = {
    [deep]: ['effort', ['low', 'high', 'max', 'default']],
    [grok]: ['reasoning_effort', ['low', 'medium', 'high', 'xhigh']],
    [qwen]: ['depth', ['xhigh', 'high', 'low', 'none']],
};
function menu({ model, level, ready }, scenario) {
    const oc = model === mimo || model === deep;
    const field = option('model', 'model', model, oc ? [mimo, deep] : [model]);
    const configOptions = [field];
    if (levels[model] && ready) {
        const [id, values] = levels[model];
        configOptions.push(option(id, 'thought_level', level ?? (oc ? 'default' : 'high'), values));
    }
    if (oc) configOptions.push(option('mode', 'mode', 'build', ['build']));
    if (scenario.includes('legacy'))
        return {
            models: { currentModelId: model, availableModels: [{ modelId: model }] },
            configOptions: configOptions.slice(1),
        };
    return { configOptions };
}

export function modelMenu({ id, method, params }, scenario, out) {
    if (!method) return;
    if (process.env.COOPLAND_FAKE !== '1') throw Error('fixture only');
    const [, preset, variant] = scenario.split('-');
    // The 2.0.25 session-free replies are ID-only. Both outcomes below for
    // session/new are synthetic; they say nothing about a real account's plan.
    const build = preset === 'grok' && variant?.startsWith('build');
    const start = { opencode: mimo, grok, qoder: qwen }[preset];
    const { sessionId, configId, value } = params ?? {};
    const scratch = process.cwd().includes('acp-probe-');
    appendFileSync(
        join(process.env.COOPLAND_DATA, 'menu.jsonl'),
        JSON.stringify({
            method,
            scratch,
            sessionId,
            configId,
            value,
            servers: params?.mcpServers?.length,
            args: method === 'initialize' ? process.argv.slice(4) : undefined,
        }) + '\n',
    );
    const send = result => out({ id, result });
    const fail = (code = -32601) => out({ id, error: { code, message: 'not offered' } });
    const metadata = () => {
        if (variant === 'flag') return { supportsReasoningEffort: true };
        if (variant === 'missing') return {};
        if (!scratch) {
            if (variant === 'flaglive') return { supportsReasoningEffort: true };
            if (variant === 'locked') return { supportsReasoningEffort: true, reasoningEfforts: ['low'] };
            if (variant === 'denied') return { supportsReasoningEffort: false };
            if (variant !== 'new') return {};
        }
        return { supportsReasoningEffort: true, reasoningEfforts: levels[grok][1], reasoningEffort: 'high' };
    };
    const directory = _meta => ({
        currentModelId: grok,
        availableModels: [{ modelId: grok, name: 'Grok 4.7', _meta }],
    });
    if (method === 'initialize') {
        if (scratch && variant === 'failure') return fail(-32000);
        return send({
            protocolVersion: 1,
            agentCapabilities: {
                sessionCapabilities: {
                    resume: {},
                    close: {},
                    ...(variant === 'options' ? { options: {} } : {}),
                },
            },
            ...(build
                ? {
                      _meta: {
                          grokShell: false,
                          agentVersion: '2.0.25',
                          modelState: {
                              currentModelId: 'default',
                              availableModels: [{ modelId: 'default', name: 'Auto' }],
                          },
                      },
                  }
                : preset === 'grok'
                  ? {
                        _meta: {
                            grokShell: true,
                            agentVersion: variant === 'upgrade' && scratch ? '0.2.0' : '0.1.0',
                            modelState: directory(variant === 'list' ? {} : metadata()),
                        },
                    }
                  : { agentInfo: { name: preset, version: { opencode: '2.6.7', qoder: '1.2.7' }[preset] } }),
        });
    }
    if (method === 'x.ai/models/list') return build ? fail() : send(directory(metadata()));
    if (build && method === '_x.ai/models/list') return send({ result: directory() });
    if (method === 'session/options') return send(menu({ model: start }, scenario));
    if (method === 'session/new' || method === 'session/resume') {
        const key = sessionId || randomUUID();
        const row = { model: start, ready: build ? variant === 'buildlive' : scratch && preset !== 'grok' };
        sessions.set(key, row);
        return send({ sessionId: key, ...menu(row, scenario) });
    }
    const row = sessions.get(sessionId);
    if (!row) return fail();
    if (method === 'session/set_config_option') {
        if (
            configId === 'model' &&
            menu(row, scenario).configOptions[0]?.options.some(
                o => o.value === value || o.options?.some(a => a.value === value),
            )
        ) {
            if (scratch && variant === 'late' && value === deep && !row.tried) {
                row.tried = true;
                return send(menu(row, scenario));
            }
            row.model = value;
            row.ready = preset !== 'grok';
            row.level = variant === 'literal' && value === deep ? 'high' : undefined;
        } else if (configId === levels[row.model]?.[0] && levels[row.model][1].includes(value)) {
            if (variant === 'ack') return send({});
            if (variant === 'reject') return fail(-32002);
            row.ready = true;
            row.level = variant === 'drift' ? 'low' : value;
            if (variant === 'foreign') return send({ sessionId: randomUUID(), ...menu(row, scenario) });
        } else return fail();
        return send(menu(row, scenario));
    }
    if (method === 'session/prompt') return send({ stopReason: 'end_turn' });
    if (method === 'session/close') return send({});
    return fail();
}
