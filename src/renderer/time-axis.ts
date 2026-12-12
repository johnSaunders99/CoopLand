const intervals = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600].map(s => s * 1000);
export function axisTicks(from: number, end: number) {
    // Align to local clock boundaries, including zones with half-hour offsets.
    const origin = new Date(from).getTimezoneOffset() * 60000;
    const first = (step: number) => origin + Math.ceil((from - origin) / step) * step;
    const count = (step: number) => Math.floor((end - first(step)) / step) + 1;
    const step = intervals.find(n => count(n) <= 6) ?? 3600000;
    const stride = Math.max(1, Math.ceil(count(step) / 6)) * step;
    const seen = new Set<string>(),
        ticks: { at: number; label: string }[] = [];
    for (let at = first(step); at <= end; at += stride) {
        const d = new Date(at),
            parts = [d.getHours(), d.getMinutes()];
        if (step < 60000) parts.push(d.getSeconds());
        const label = parts.map(n => String(n).padStart(2, '0')).join(':');
        if (!seen.has(label)) {
            seen.add(label);
            ticks.push({ at, label });
        }
    }
    return ticks;
}
export function shortLane(name: string) {
    const chars = Array.from(name);
    return chars.length > 10 ? chars.slice(0, 10).join('') + '…' : name;
}
