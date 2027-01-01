// Session-only: share the acknowledgement across all send routes in this window,
// never persist it or treat two overlapping clicks as consent for two sends.
export function quotaNotice() {
    const accepted = new Set<string>();
    const pending = new Set<string>();
    return async (island: string, ask: () => Promise<boolean | null>) => {
        if (accepted.has(island)) return true;
        if (pending.has(island)) return false;
        pending.add(island);
        try {
            if ((await ask()) !== true) return false;
            accepted.add(island);
            return true;
        } finally {
            pending.delete(island);
        }
    };
}
