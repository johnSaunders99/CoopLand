import { readFileSync } from 'node:fs';
import { parse } from 'postcss';
import { expect, test } from 'vitest';

function luminance(hex: string) {
    expect(hex).toMatch(/^#[0-9a-f]{6}$/i);
    const [r, g, b] = [1, 3, 5].map(start => {
        const c = parseInt(hex.slice(start, start + 2), 16) / 255;
        return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

test('island secondary text stays readable on selected threads and hovered options', () => {
    const css = parse(readFileSync('src/renderer/style.css', 'utf8'));
    const schemes = new Set<string>();
    css.walkRules(':root', rule => {
        const tokens = new Map<string, string>();
        rule.walkDecls(d => {
            tokens.set(d.prop, d.value);
        });
        if (!tokens.has('--active') && !tokens.has('--muted')) return;
        const scheme = rule.parent?.type === 'atrule' ? rule.parent.params : 'default';
        schemes.add(scheme);
        const fg = luminance(tokens.get('--muted')!);
        const bg = luminance(tokens.get('--active')!);
        expect((Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05), scheme).toBeGreaterThanOrEqual(4.5);
    });
    expect(schemes).toEqual(new Set(['default', '(prefers-color-scheme: dark)']));
});
