import fs from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';
import { claudeModels } from '../../src/main/model-probe';
import { defaults } from '../../src/main/store';
import { ModelFields } from '../../src/renderer/model-fields';
import { t, language } from '../../src/shared/i18n';
import type { Snapshot } from '../../src/shared/types';

const models = claudeModels(
    fs
        .readFileSync('test/fixtures/cli-samples/claude-stream-plain.jsonl', 'utf8')
        .trim()
        .split(/\r?\n/)
        .map(line => JSON.parse(line).msg.response?.response?.models)
        .find(Array.isArray),
);
function options(list: typeof models, model = '') {
    const settings = defaults(language()),
        island = settings.islands.find(i => i.provider === 'claude')!;
    const s: Snapshot = {
        settings,
        models: { [island.id]: list },
        state: { projects: [], threads: [], tasks: [] },
        logs: {},
        inbox: [],
        waits: {},
        minuteMs: 60000,
    };
    const menu = renderToStaticMarkup(
        createElement(ModelFields, { s, island, model, effort: '', onChange: () => {} }),
    ).split('</select>')[0];
    return [...menu.matchAll(/<option value="([^"]*)"([^>]*)>([^<]*)<\/option>/g)].map(
        ([, id, attrs, label]) => ({ id, label, selected: attrs.includes('selected=""') }),
    );
}
test('the Claude default label resolves from the catalog, without a second selectable Opus 5.5', () => {
    const items = options(models);
    expect(items[0]).toEqual({
        id: '',
        label: t(language(), 'r61Cap.cli') + ' · Opus 5.5',
        selected: true,
    });
    expect(
        items.filter(i => i.label === 'Opus 5.5 · ' + t(language(), 'r61Cap.alias') + ' opus').map(i => i.id),
    ).toEqual(['opus']);
    expect(items.some(i => i.id === 'claude-opus-5-5')).toBe(false);
});
test('matching family labels across groups never replace the fixed version or alias', () => {
    const list = models.map(m =>
        m.model === 'claude-opus-5' ? { ...m, name: 'Opus 5.5', group: 'legacy' } : m,
    );
    const items = options(list);
    const label = (id: string) => items.find(i => i.id === id)?.label;
    expect(label('opus')).toBe('Opus 5.5 · ' + t(language(), 'r61Cap.alias') + ' opus');
    expect(label('claude-opus-5')).toBe('Opus 5 · ' + t(language(), 'r61Cap.fixed') + ' claude-opus-5');
    expect(label('sonnet')).toBe('Sonnet 5.5 · ' + t(language(), 'r61Cap.alias') + ' sonnet');
});
test('a saved resolved ID stays selected as a current-value option before Other model', () => {
    const id = 'claude-opus-5-5',
        items = options(models, id);
    expect(items.filter(i => i.selected)).toEqual([
        { id, label: 'Opus 5.5 · ' + t(language(), 'r61Cap.fixed') + ' ' + id, selected: true },
    ]);
    expect(items.at(-2)?.id).toBe(id);
    expect(items.at(-1)?.label).toBe(t(language(), 'models.other'));
});
// 24c: a model the island's own list leaves out gets a quiet hint; Claude accepts full ids its alias list leaves out.
test('24c: a Codex model missing from the model list is pointed out; listed models, Claude ids and empty lists are not', () => {
    const settings = defaults(language()),
        codex = settings.islands.find(i => i.provider === 'codex')!,
        claude = settings.islands.find(i => i.provider === 'claude')!;
    const list = [{ model: 'gpt-6.2', efforts: ['high'], default: true }];
    const hint = (island: typeof codex, model: string, rows: typeof list, settingsMode = false) => {
        const s: Snapshot = {
            settings,
            models: { [island.id]: rows },
            state: { projects: [], threads: [], tasks: [] },
            logs: {},
            inbox: [],
            waits: {},
            minuteMs: 60000,
        };
        return /data-testid="model-missing"[^>]*>([^<]*)</.exec(
            renderToStaticMarkup(
                createElement(ModelFields, {
                    s,
                    island,
                    model,
                    effort: '',
                    settings: settingsMode,
                    onChange: () => {},
                }),
            ),
        )?.[1];
    };
    expect(hint(codex, 'gpt-6.2-astra', list)).toBe(
        t(language(), 'models.notListed', { model: 'gpt-6.2-astra' }).replace(/"/g, '&quot;'),
    );
    expect(hint(codex, 'gpt-6.2', list)).toBeUndefined();
    expect(hint({ ...codex, model: 'gpt-old' }, '', list)).toBe(
        t(language(), 'models.notListed', { model: 'gpt-old' }).replace(/"/g, '&quot;'),
    );
    expect(hint({ ...codex, model: 'gpt-old' }, '', list, true)).toBeUndefined(); // in settings an empty value means the CLI default
    expect(hint(codex, 'gpt-6.2-astra', [])).toBeUndefined();
    expect(hint(claude, 'claude-opus-5-5', models)).toBeUndefined();
});
