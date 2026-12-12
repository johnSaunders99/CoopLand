import { tr } from './i18n';
export const exclusions =
    '.git\nnode_modules/\n.cache/\n.npm/\n.venv/\nvenv/\n__pycache__/\n.pytest_cache/\n.gradle/\n';
// keepDays and capMB drive the automatic cleanup of each project's checkpoints; 0 turns that limit off.
export const checkpointDefaults = {
    enabled: true,
    git: '',
    maxFileMB: 5,
    maxFiles: 20000,
    maxTotalMB: 300,
    exclude: '',
    keepDays: 30,
    capMB: 2048,
    worktreeLinks: true as boolean,
};
export type Config = typeof checkpointDefaults;
export type Point = {
    phase: string;
    ms: number;
    commit?: string;
    tree?: string;
    files?: number;
    bytes?: number;
    skipped?: 'disabled' | 'no-git' | 'too-many' | 'too-large' | 'timeout' | 'error';
    detail?: string;
    detailMsg?: import('./i18n').Msg;
    tooBig?: string[];
    tooBigCount?: number;
    nested?: string[];
};
export type Row = {
    path: string;
    oldPath?: string;
    status: 'modified' | 'added' | 'deleted' | 'renamed' | 'tooBig' | 'nested' | 'symlink';
    added?: number;
    removed?: number;
    binary?: boolean;
    byTurn: boolean;
    detail?: string;
    detailMsg?: import('./i18n').Msg;
    restorable: boolean;
};
export const statusText = {
    modified: 'file.modified',
    added: 'file.added',
    deleted: 'file.deleted',
    renamed: 'file.renamed',
    tooBig: 'file.tooLargeToCompare',
    nested: 'file.nestedRepositoryContentsNotCompared',
    symlink: 'file.linkNotCompared',
};
export type Diff = {
    overlap?: string[];
    rows: Row[];
    reason?: string;
};
export type Action = 'write' | 'trash' | 'create';
export type PlanRow = Row & {
    conflict: boolean;
    selected: boolean;
    operation: string;
    operationMsg?: import('./i18n').Msg;
};
export type Plan = {
    safety: string;
    rows: PlanRow[];
};
export type Receipt = {
    turn: string;
    source: 'turn' | 'undo';
    of?: number;
    safety: string;
    done: {
        path: string;
        action: Action;
    }[];
    failed: {
        path: string;
        message: string;
        messageMsg?: import('./i18n').Msg;
    }[];
    skipped: {
        path: string;
        reason: string;
        reasonMsg?: import('./i18n').Msg;
    }[];
    target: string;
};
export type Space = {
    id: string;
    name: string;
    mb: number;
    busy: boolean;
};
export interface CheckpointAPI {
    diff(t: string, u: string): Promise<Diff>;
    patch(t: string, u: string, p: string): Promise<string>;
    plan(t: string, u: string, of?: number): Promise<Plan>;
    restore(t: string, u: string, safety: string, paths: string[]): Promise<void>;
    storage(): Promise<{
        version: string;
        projects: Space[];
    }>;
    clear(p: string): Promise<void>;
    /** Cleans every idle project now with the given limits (0 = no limit). */
    prune(keepDays: number, capMB: number): Promise<{ removed: number; freed: number }>;
}
