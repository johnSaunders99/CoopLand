import fs from 'node:fs';
import readline from 'node:readline';
import { randomUUID } from 'node:crypto';
export const uid = randomUUID,
    send = m => process.stdout.write(JSON.stringify(m) + '\n');
export const scenario = process.argv[process.argv.indexOf('--scenario') + 1] || 'plain';
export function rows(name) {
    return fs
        .readFileSync(new URL('../fixtures/cli-samples/' + name + '.jsonl', import.meta.url), 'utf8')
        .trim()
        .split(/\r?\n/)
        .map(x => JSON.parse(x));
}
export function listen(fn) {
    if (process.argv.includes('--version')) {
        console.log('fixture 1.0');
        return;
    }
    readline.createInterface({ input: process.stdin }).on('line', s => {
        try {
            fn(JSON.parse(s));
        } catch (e) {
            send({ error: { code: -32602, message: String(e.message) } });
        }
    });
}
export class Tape {
    timer;
    stopped = false;
    items;
    step;
    constructor(items, step) {
        this.items = items;
        this.step = step;
    }
    next(delay = this.delay || 16) {
        if (this.stopped) return;
        this.timer = setTimeout(() => {
            if (this.stopped || !this.items.length) return;
            const more = this.step(this.items.shift());
            if (more !== false) this.next();
        }, delay);
    }
    stop() {
        this.stopped = true;
        clearTimeout(this.timer);
    }
}
// 狀態只屬於模擬程序；從不使用真實供應者的資料夾。
export function sessionFile(kind, id) {
    if (!process.env.COOPLAND_DATA || !/^[a-f0-9-]{36}$/i.test(id)) return null;
    const base = join(process.env.COOPLAND_DATA, 'fixture-sessions');
    fs.mkdirSync(base, { recursive: true });
    return join(base, kind + '-' + id + '.json');
}
import { join } from 'node:path';
export function remember(kind, id, value) {
    const f = sessionFile(kind, id);
    if (f) fs.writeFileSync(f, JSON.stringify(value));
}
export function recall(kind, id) {
    const f = sessionFile(kind, id);
    if (!f || !fs.existsSync(f)) return null;
    return JSON.parse(fs.readFileSync(f, 'utf8'));
}
