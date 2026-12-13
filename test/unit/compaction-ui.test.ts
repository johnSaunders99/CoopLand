import { expect, test } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { CompactionLine, ContextAdvice } from '../../src/renderer/compaction';
import { type Thread } from '../../src/shared/types';
import { catalogs, languages } from '../../src/shared/i18n';

test('the divider pairs localized counts and folds plain summary text; a missing count is not zero', () => {
    const html = renderToStaticMarkup(
        createElement(CompactionLine, {
            data: { trigger: 'auto', before: 38091, after: 7295, summary: '<img src="url">' },
        }),
    );
    expect(html).toContain('✻ 上下文已壓縮（自動）');
    expect(html).toContain('38,091 → 7,295 token');
    expect(html).toContain('<details>');
    expect(html).not.toContain('<img');
    const manual = renderToStaticMarkup(
        createElement(CompactionLine, { data: { trigger: 'manual', before: 50 } }),
    );
    expect(manual).toContain('上下文已壓縮（手動）');
    expect(manual).not.toContain('→');
});
test('advice offers only available actions, including the conversation menu handoff conditions', () => {
    const show = (thread: Partial<Thread>, commands = [{ name: 'compact' }]) =>
        renderToStaticMarkup(
            createElement(ContextAdvice, {
                thread: thread as Thread,
                commands,
                percent: 82,
                compact: () => {},
                handoff: () => {},
                dismiss: () => {},
            }),
        );
    expect(show({})).toContain('上下文已用 82%');
    expect(show({})).toContain('data-testid="context-compact"');
    expect(show({})).toContain('data-testid="context-handoff"');
    expect(show({}, [])).not.toContain('context-compact');
    for (const t of [{ task: 'x' }, { role: 'coordinator' as const }, { relayTo: 'other' }])
        expect(show(t)).not.toContain('context-handoff');
});
test('all locales teach the slash key in the individual composer', () => {
    for (const lang of languages) expect(catalogs[lang]['chat.enterAMessage']).toContain('/');
});
