import { optionRequest, type AcpConfig } from './acp-config';

type Rpc = (method: string, params: object, received?: () => void) => Promise<any>;

// Only for the disposable, permission-denying discovery session, never a chat.
// The model is the input to OpenCode's variant menu, not an effort in its own right.
export async function probeOpenCodeRoutes(
    config: AcpConfig,
    sid: string,
    saved: string,
    signal: AbortSignal,
    rpc: Rpc,
    only?: string,
) {
    const ready = () =>
        config.options.has('model') && (config.options.has('thought_level') || config.options.has('mode'));
    await config.settle(ready, 45);
    const initial = config.options.get('model');
    const original = initial?.currentValue;
    if (!initial || !original || !config.offersModel(original)) return;
    // Pre-selector OpenCode lists variant routes as full model IDs. Preserve
    // those IDs; a legacy route alone cannot attest to a separate effort control.
    if (initial.legacy && !config.options.has('thought_level')) return;
    if (only && !config.offersModel(only)) return;

    async function select(target: string) {
        try {
            // A busy catalog can return the preceding model on the first write.
            // Retry this one case once. Never retry a denial or trust an empty ACK.
            for (let attempt = 0; attempt < 2; attempt++) {
                if (signal.aborted) throw Error('ACP probe stopped');
                const field = config.options.get('model');
                if (!field || field.legacy !== initial?.legacy || !config.offersModel(target)) break;
                const revision = config.revision;
                const reply = await rpc(...optionRequest(sid, field, target));
                if (signal.aborted) throw Error('ACP probe stopped');
                if (reply?.sessionId !== undefined && reply.sessionId !== sid) break;
                // A same-session notification may already supersede the RPC response.
                if (revision === config.revision) config.update(reply);
                const refreshed = () => config.options.get('model') !== field;
                await config.settle(() => refreshed() && !config.mismatch(target) && ready(), 45);
                if (signal.aborted) throw Error('ACP probe stopped');
                const actual = config.options.get('model');
                if (!refreshed() || !actual?.currentValue || !config.offersModel(actual.currentValue)) break;
                if (!config.mismatch(target)) return;
                if (actual.currentValue !== field.currentValue) break;
            }
        } catch (error) {
            if (signal.aborted || (error as { code?: number })?.code === -32000) throw error;
        }
        config.failed(target);
    }

    // A thread refresh reads exactly one chosen route, even past the bounded
    // directory scan. Reselect a missing control on the initial route as well.
    if (only) {
        if (only !== original || !config.options.has('thought_level')) await select(only);
    } else {
        if ((!saved || saved === original) && !config.options.has('thought_level')) await select(original);
        const targets = initial.options.map(o => o.value).filter(id => id !== original);
        const index = targets.indexOf(saved);
        if (index > 0) targets.unshift(...targets.splice(index, 1));
        for (const target of targets.slice(0, 24)) {
            if (!config.offersModel(target)) continue;
            await select(target);
        }
    }
    if (config.options.get('model')?.currentValue !== original && config.offersModel(original))
        await select(original);
}
