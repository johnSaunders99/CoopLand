// Line marks for the read-only project view: which lines of the shown file are new or changed, and where lines
// were removed. Pure and local (no git): the "before" text comes from a shadow checkpoint, the "after" text from
// another checkpoint or the file on disk.
export type LineMark = 'added' | 'modified';
/** Lines removed just before after-line `at` (0-based; `at === after length` means at the end). `replaced` marks a
 * hunk whose new lines are shown as modified. */
export type Removed = { at: number; lines: string[]; replaced: boolean };
export type LineDiff = {
    marks: (LineMark | undefined)[];
    removed: Removed[];
    added: number;
    deleted: number;
    /** First changed after-line, or the anchor of the first removal: where the view scrolls to. */
    first?: number;
    /** Too many differences to line up: the changed middle is marked as one replaced block. */
    coarse?: true;
};

export const splitLines = (text: string) => {
    if (!text) return [];
    const lines = text.replace(/\r\n?/g, '\n').split('\n');
    if (lines[lines.length - 1] === '') lines.pop();
    return lines;
};

// Myers' O(ND) diff on the trimmed middle. Each step keeps only the diagonals it can reach (2d+3 entries), so the
// trace stays O(D²). Returns matched index pairs in order, or null when more than maxD edits are needed.
function matches(a: string[], b: string[], maxD: number): [number, number][] | null {
    const n = a.length,
        m = b.length,
        off = n + m + 1,
        v = new Int32Array(2 * (n + m) + 3),
        trace: Int32Array[] = [];
    for (let d = 0; d <= n + m; d++) {
        if (d > maxD) return null;
        trace.push(v.slice(off - d - 1, off + d + 2));
        for (let k = -d; k <= d; k += 2) {
            let x =
                    k === -d || (k !== d && v[off + k - 1] < v[off + k + 1])
                        ? v[off + k + 1]
                        : v[off + k - 1] + 1,
                y = x - k;
            while (x < n && y < m && a[x] === b[y]) {
                x++;
                y++;
            }
            v[off + k] = x;
            if (x >= n && y >= m) return walk(trace, n, m);
        }
    }
    return walk(trace, n, m);
}
function walk(trace: Int32Array[], n: number, m: number) {
    const pairs: [number, number][] = [];
    let x = n,
        y = m;
    for (let d = trace.length - 1; d >= 0; d--) {
        const t = trace[d],
            at = (k: number) => t[k + d + 1],
            k = x - y;
        const prev = k === -d || (k !== d && at(k - 1) < at(k + 1)) ? k + 1 : k - 1,
            px = at(prev),
            py = px - prev;
        while (x > px && y > py) {
            x--;
            y--;
            pairs.push([x, y]);
        }
        if (d > 0) {
            x = px;
            y = py;
        }
    }
    return pairs.reverse();
}

export function lineDiff(before: string | null, after: string, maxD = 2000): LineDiff {
    const a = before === null ? [] : splitLines(before),
        b = splitLines(after);
    const out: LineDiff = { marks: new Array(b.length).fill(undefined), removed: [], added: 0, deleted: 0 };
    let head = 0,
        tail = 0;
    while (head < a.length && head < b.length && a[head] === b[head]) head++;
    while (
        tail < a.length - head &&
        tail < b.length - head &&
        a[a.length - 1 - tail] === b[b.length - 1 - tail]
    )
        tail++;
    const midA = a.slice(head, a.length - tail),
        midB = b.slice(head, b.length - tail);
    let pairs = matches(midA, midB, maxD);
    if (!pairs) {
        out.coarse = true;
        pairs = [];
    }
    const hunk = (i0: number, i1: number, j0: number, j1: number) => {
        const gone = midA.slice(i0, i1),
            at = head + j0,
            replaced = gone.length > 0 && j1 > j0;
        // A replaced block marks as many new lines as were removed as modified, and the rest as added.
        for (let j = j0; j < j1; j++) out.marks[head + j] = j - j0 < gone.length ? 'modified' : 'added';
        if (gone.length) out.removed.push({ at, lines: gone, replaced });
        out.added += j1 - j0;
        out.deleted += gone.length;
        if (out.first === undefined && (gone.length || j1 > j0)) out.first = at;
    };
    let i = 0,
        j = 0;
    for (const [pi, pj] of [...pairs, [midA.length, midB.length] as [number, number]]) {
        if (pi > i || pj > j) hunk(i, pi, j, pj);
        i = pi + 1;
        j = pj + 1;
    }
    return out;
}
