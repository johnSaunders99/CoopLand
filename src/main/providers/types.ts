import { tr, fields, type Msg } from '../../shared/i18n';
import { type Decision, type Island, type Options, type Thread, type Snapshot } from '../../shared/types';
import { Normalizer } from './normalize';
export interface Run {
    fixtureHold?:boolean;handoff?:()=>void;accepted?:()=>void;
    thread: Thread;
    island: Island;
    cwd: string;
    text: string;
    options: Options;
    n: Normalizer;
    budget?:import('../../shared/quota').Budget;cancel: boolean;
    localTurn?: string;
    remoteTurn?: string;
    interrupting?: Promise<void>;
    inputs:Map<string,{questions:import('../../shared/types').Question[];answer:(v:Record<string,string>|null)=>void}>;
    approvals: Map<string, (d: Decision) => void>;
}
export interface Hooks {
    serverChanged?:()=>void;
    refresh?:(id:string)=>Promise<unknown>;quota?:(id:string,source:import('../../shared/quota').Quota['source'],raw:any)=>void;
    raw: (id: string, d: string, m: any) => void;
    save: () => void;
    models: (id: string, list: Snapshot['models'][string]) => void;
}
export interface ProviderAdapter {
    alive?():boolean;
    send(r: Run): Promise<void>;
    stop(r: Run): Promise<void>;
    close(): void;
}
export function approval(r: Run, id: string, title: string|Msg, reason: string|Msg, answer: (d: Decision) => void, session = true, rawCommand?:string,preview?:import('../../shared/flow').Preview) {
    r.approvals.set(id, (d) => {
        if (d === 'session' && !session)
            throw Error(tr("provider.cannotGrantThreadWidePermissionForThis"));
        answer(d);
        r.approvals.delete(id);
        r.n.emit('approval.resolved', { id, decision: d, by: 'user' });
    });
    r.n.emit('approval.requested', { id, ...fields('title',title),...fields('reason',reason), session,...(preview?{preview}:{}), ...(rawCommand&&rawCommand!==title?{rawCommand}:{}) });
}
