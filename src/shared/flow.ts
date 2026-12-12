export type ReceiptState =
    'queued' | 'sending' | 'accepted' | 'failed' | 'notSent' | 'uncertain' | 'resent' | 'dismissed';
export interface Receipt {
    id: string;
    kind: 'report' | 'relay' | 'worker';
    thread: string;
    task?: string;
    source?: string;
    turn?: string;
    fingerprint: string;
    chars: number;
    state: ReceiptState;
    createdAt: number;
    updatedAt: number;
    resendOf?: string;
}
export type ReceiptAction = { action: 'resend'; confirmed: true } | { action: 'dismiss' };
export type Stamp =
    | {
          at: number;
          commit?: string;
          branch?: string;
          initial?: boolean;
          detached?: boolean;
          tracked: number;
          untracked: number;
      }
    | { at: number; error: 'notRepo' | 'timeout' | 'gitMissing' | 'unsafe' | 'failed' };
export interface PreviewFile {
    path: string;
    kind: 'add' | 'update' | 'delete' | 'move' | 'write';
    movePath?: string;
    lines: { t: '+' | '-' | ' ' | '@'; s: string }[];
    note?: 'replaceAll' | 'binary' | 'notebook';
    truncated?: boolean;
}
export interface Preview {
    files: PreviewFile[];
    truncated?: boolean;
}
export const actionable = (r: Receipt) => ['failed', 'uncertain', 'notSent'].includes(r.state);
