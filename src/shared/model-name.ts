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

// Only a versioned CLI identifier may expand a family name. Never infer
// an alias from the newest model in a family, or parse a marketing description.
export function claudeName(id: string, name?: string, resolved?: string) {
    const label = typeof name === 'string' ? name.trim() : '';
    const version = /^claude-([a-z]+)-(\d{1,2})(?:[.-](\d{1,2}))?(?:-\d{8})?(?:\[[\w-]+\])?$/i;
    const fixed = version.exec(id);
    const match = fixed ?? (resolved && version.exec(resolved));
    const alias = /^(opus|sonnet|haiku|fable|opusplan)(?:\[[\w-]+\])?$/i.exec(id)?.[1].toLowerCase();
    if (alias && (!match || match[1].toLowerCase() !== (alias === 'opusplan' ? 'opus' : alias)))
        return alias === 'opusplan' ? 'OpusPlan' : alias[0].toUpperCase() + alias.slice(1);
    if (id === 'default' && !match && /\d/.test(label)) return id;
    if (!match) return label || id;
    const [, family, major, minor] = match;
    const number = minor ? major + '.' + minor : major;
    if (
        label &&
        label !== id &&
        label.toLowerCase().includes(family.toLowerCase()) &&
        label.match(/\d+(?:\.\d+)?/)?.[0] === number
    )
        return label;
    return family[0].toUpperCase() + family.slice(1) + ' ' + number;
}

// Display the readable route without ever using it in place of the CLI's exact ID.
export function modelLabel(
    id: string,
    list?: readonly { model: string; name?: string; groupName?: string; group?: string }[],
): string {
    const row = list?.find(m => m.model === id);
    const name = row?.name && row.name !== id ? row.name : plainModel(id) || id;
    const group = row?.groupName || row?.group;
    return group ? name + ' · ' + group : name;
}
