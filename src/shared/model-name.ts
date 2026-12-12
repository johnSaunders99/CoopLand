// dsh names its model as a ["provider","model"] pair (12/11); people know the model part. Any other name is kept.
export function plainModel(v: unknown) {
    const s = typeof v === 'string' ? v.trim().slice(0, 200) : '';
    if (!s) return undefined;
    if (s.startsWith('['))
        try {
            const a = JSON.parse(s);
            if (Array.isArray(a) && a.length && a.every(x => typeof x === 'string' && x.trim()))
                return a.at(-1).trim().slice(0, 200);
        } catch {
            /* not a pair */
        }
    return s;
}
