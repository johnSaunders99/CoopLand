// ACP has no subagent kind: a harness opens a subagent with a tool call of its own (kind "other"). Recorded 2026-12-11
// (test/fixtures/cli-samples/agy-acp-subagent.jsonl, dsh-acp-subagent.jsonl):
// - agy: name "invoke_subagent", input {Model: inherit | flash_lite | flash | pro, Prompt, Role, TypeName}. The tiers are
//   Gemini tiers; inherit runs on the session's own model, which may be a Claude model on agy.
// - dsh: title "subagent" or "subagent_fork", input {description, name, prompt, provider?, model?}; no model means the
//   session's own model.
// Other harnesses: a tool named like a subagent or delegation call, with model or Model in its input when they give one.
// Neither agy nor dsh reports when a subagent ends (the call completes as soon as it starts), so the turn's end closes it.
import { plainModel } from '../../shared/model-name';
export { plainModel };
const str = (v: unknown, max = 200) =>
    typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined;
const general =
    /^(?:(?:invoke|spawn|start|launch|create|run)[_-]?)?sub[_-]?agent(?:[_-]fork)?$|^(?:spawn|launch|start)[_-]?agent$|^delegate(?:[_-]task)?$/i;
export interface AcpSubagent {
    title: string;
    model?: string;
    agentType?: string;
}
export function acpSubagent(u: any, sessionModel?: string): AcpSubagent | undefined {
    if (u?.kind && !['other', 'think'].includes(u.kind)) return undefined;
    const name = str(u?.name) ?? str(u?.title)?.replace(/^run\s+/i, '');
    if (!name || !general.test(name)) return undefined;
    const input = u.rawInput ?? u.args;
    if (!input || typeof input !== 'object') return undefined;
    const own = plainModel(sessionModel),
        asked = str(input.model) ?? str(input.Model);
    // agy tiers name Gemini models by size; inherit (or no model at all) is the session's own model.
    const model =
        !asked || /^inherit$/i.test(asked)
            ? own
            : name === 'invoke_subagent' && /^(?:flash_lite|flash|pro)$/i.test(asked)
              ? `Gemini ${asked.toLowerCase()}`
              : asked;
    const title =
        str(input.Role) ??
        str(input.description) ??
        str(input.name) ??
        str(input.Prompt) ??
        str(input.prompt) ??
        name;
    const agentType = str(input.TypeName, 60) ?? (str(input.description) ? str(input.name, 60) : undefined);
    return { title, ...(model ? { model } : {}), ...(agentType ? { agentType } : {}) };
}
