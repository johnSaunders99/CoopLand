import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
export function options(prompt, fallback) {
    const work = (
        prompt.split(/\n(?:你的工作：|Your assignment:|Votre mission\s*:|Ihr Teilauftrag:)\n/)[1] ?? prompt
    ).split(
        /\n(?:前項分工的結果：|前项分工的结果：|Prerequisite assignment results:|Résultats des missions préalables\s*:|Ergebnisse der vorherigen Teilaufträge:)/,
    )[0];
    const marker = work.match(/\[\[fake:([^\]]+)\]\]/)?.[1]?.split(/\s+/) || [];
    const mode = marker.find(x => !x.startsWith('deliver:')) || (marker.length ? 'plain' : fallback);
    let selected = mode;
    if (mode === 'crash' && marker.includes('once') && process.env.COOPLAND_DATA) {
        const id = createHash('sha256').update(work).digest('hex');
        const stamp = path.join(process.env.COOPLAND_DATA, 'fixture-crash-' + id);
        if (fs.existsSync(stamp)) selected = 'plain';
        else fs.writeFileSync(stamp, '1', { flag: 'wx' });
    }
    return { mode: selected, deliver: marker.find(x => x.startsWith('deliver:'))?.slice(8), prompt };
}
// Match the council's instructions and final answer contract, not pasted proposals or a
// discussion about a fence. Keep distinct drafts without putting the CLI name in a blind review.
function councilReply(prompt, variant) {
    if (!prompt.startsWith('You are a read-only participant in a project discussion.')) return;
    const tag = prompt.match(
        /\nEnd with this fenced JSON block, replacing the example values:\n```coopland-(proposal|review|synthesis)\n[^\n]+\n```$/,
    )?.[1];
    if (!tag) return;
    const block = value => ['```coopland-' + tag, JSON.stringify(value), '```'].join('\n');
    const steps = ['Reproduce the interruption', 'Check the recovered state'];
    if (tag === 'proposal') {
        const suffix = prompt.includes('\nYour previous proposal:') ? ' (revised)' : '';
        const summary = 'Proposal from fixture ' + variant + suffix;
        return summary + '\n\n' + block({ summary, steps, risks: ['Pending delivery'], effort: 'One day' });
    }
    if (tag === 'synthesis')
        return block({ summary: 'Combined fixture proposal', steps, disagreements: ['Retry policy'] });
    const reviews = [...prompt.matchAll(/^Proposal ([A-Z]): /gm)].map(([, proposal]) => ({
        proposal,
        correctness: 4,
        risk: 2,
        effort: 3,
        fit: 5,
        strengths: ['Clear scope'],
        risks: ['Race on recovery'],
        objection: 'Add a restart test',
    }));
    return block({ reviews, recommend: 'A', why: 'Simple rollout' });
}
export function finish(opt, cwd, variant) {
    const council = councilReply(opt.prompt, variant);
    if (council) return council;
    if (opt.deliver) {
        const root = process.env.COOPLAND_DATA;
        if (!root || !cwd) throw Error('模擬交付物必須位於隔離資料夾');
        const base = fs.realpathSync(cwd);
        const inside = (a, b) => {
            const r = path.relative(a, b);
            return !!r && r !== '..' && !r.startsWith('..' + path.sep) && !path.isAbsolute(r);
        };
        if (
            !inside(fs.realpathSync(root), base) ||
            !opt.deliver
                .split(/[\\/]/)
                .every(
                    s =>
                        /^[\p{L}\p{N}_.-]+$/u.test(s) &&
                        !/[. ]$/.test(s) &&
                        !/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(s),
                )
        )
            throw Error('不安全的模擬路徑');
        const f = path.resolve(base, opt.deliver);
        if (!inside(base, f)) throw Error('路徑超出範圍');
        let dir = base;
        for (const part of path.relative(base, path.dirname(f)).split(path.sep).filter(Boolean)) {
            dir = path.join(dir, part);
            if (!fs.existsSync(dir)) fs.mkdirSync(dir);
            if (fs.realpathSync(dir) !== dir) throw Error('不支援連結');
        }
        if (fs.existsSync(f) && (fs.realpathSync(f) !== f || fs.statSync(f).nlink !== 1))
            throw Error('不支援連結');
        fs.writeFileSync(f, '模擬交付物\n');
    }
    if (opt.mode === 'plan') {
        const plan = JSON.parse(
            fs.readFileSync(new URL('../fixtures/m2-plan.json', import.meta.url), 'utf8'),
        );
        const islands = [...opt.prompt.matchAll(/- id `([^`]+)`\s*[:：][^\n]*?[（(](codex|claude)[）)]/g)];
        for (const a of plan.assignments) a.island = islands.find(x => x[2] === a.island)?.[1] || a.island;
        return '```json\n' + JSON.stringify(plan, null, 2) + '\n```';
    }
}
// Only edit an isolated fake project; refuse links (including a dangling link) and hard links.
export function editFiles(cwd) {
    const root = process.env.COOPLAND_DATA;
    if (!root || !cwd) throw Error('模擬修改需要隔離資料夾');
    const base = fs.realpathSync(cwd),
        rel = path.relative(fs.realpathSync(root), base);
    if (!rel || rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel))
        throw Error('模擬路徑超出隔離範圍');
    const file = n => path.join(base, n);
    for (const n of ['README.md', 'old.txt', 'src', 'dist', 'src/fake-new.ts', 'dist/out.js']) {
        const s = fs.lstatSync(file(n), { throwIfNoEntry: false });
        if (
            s &&
            (s.isSymbolicLink() ||
                (['src', 'dist'].includes(n) ? !s.isDirectory() : !s.isFile() || s.nlink !== 1))
        )
            throw Error('不支援連結或特殊檔案');
    }
    const readme = file('README.md'),
        text = fs.existsSync(readme) ? fs.readFileSync(readme, 'utf8') : '',
        nl = text.includes('\r\n') ? '\r\n' : '\n';
    fs.appendFileSync(readme, (text && !text.endsWith('\n') ? nl : '') + 'fake edit' + nl);
    fs.mkdirSync(file('src'), { recursive: true });
    fs.writeFileSync(file('src/fake-new.ts'), 'export const fake = true;\n');
    const names = ['README.md', 'src/fake-new.ts'];
    if (fs.existsSync(file('old.txt'))) {
        fs.unlinkSync(file('old.txt'));
        names.push('old.txt');
    }
    fs.mkdirSync(file('dist'), { recursive: true });
    fs.writeFileSync(file('dist/out.js'), '// generated\n');
    return names;
}
