import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { Simulate } from 'react-dom/test-utils';
import { afterEach, expect, test, vi } from 'vitest';
import { StageSummary } from '../../src/renderer/promote-thread';
import { roundGroups, stageSummaryView } from '../../src/renderer/round-view';
import { tr } from '../../src/shared/i18n';
import { flowP0 } from '../fixtures/flow-p0';

// Small ReactDOM host, following the existing unit test pattern. No Electron, browser or layout engine.
class ElementStub extends EventTarget {
    namespaceURI = 'http://www.w3.org/1999/xhtml';
    ownerDocument = document;
    style = { setProperty() {} };
    attrs: Record<string, string> = {};
    childNodes: ElementStub[] = [];
    parentNode: ElementStub | null = null;
    value = '';
    nodeValue = '';
    disabled = false;
    checked = false;
    constructor(
        readonly tagName: string,
        readonly nodeType = 1,
    ) {
        super();
    }
    get nodeName() {
        return this.tagName;
    }
    get options() {
        return this.childNodes;
    }
    get firstChild() {
        return this.childNodes[0] ?? null;
    }
    get lastChild(): ElementStub | null {
        return this.childNodes.at(-1) ?? null;
    }
    get textContent(): string {
        return this.nodeValue + this.childNodes.map(n => n.textContent).join('');
    }
    set textContent(v: string) {
        this.nodeValue = v;
        this.childNodes = [];
    }
    appendChild(n: ElementStub) {
        this.insertBefore(n, null);
    }
    insertBefore(n: ElementStub, before: ElementStub | null) {
        n.parentNode?.removeChild(n);
        this.childNodes.splice(before ? this.childNodes.indexOf(before) : this.childNodes.length, 0, n);
        n.parentNode = this;
    }
    removeChild(n: ElementStub) {
        n.parentNode = null;
        this.childNodes = this.childNodes.filter(x => x !== n);
    }
    setAttribute(k: string, v: string) {
        this.attrs[k] = String(v);
    }
    removeAttribute(k: string) {
        delete this.attrs[k];
    }
    getAttribute(k: string) {
        return this.attrs[k] ?? null;
    }
    querySelector(tag: string) {
        return this.all().find(n => n.tagName === tag.toUpperCase());
    }
    closest(tag: string): ElementStub | undefined {
        return this.tagName === tag.toUpperCase() ? this : this.parentNode?.closest(tag);
    }
    focus() {}
    showModal() {
        this.setAttribute('open', '');
    }
    close() {
        this.removeAttribute('open');
    }
    scrollIntoView() {}
    all(): ElementStub[] {
        return [this, ...this.childNodes.flatMap(c => c.all())];
    }
    dom() {
        return this as unknown as HTMLElement;
    }
}

let root: Root | undefined;
afterEach(() => {
    if (root) act(() => root!.unmount());
    root = undefined;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

const cases = [
    { size: 128 as const, legacy: false, rounds: 8, latest: 5, done: 4 },
    { size: 97 as const, legacy: false, rounds: 6, latest: 11, done: 10 },
    { size: 128 as const, legacy: true, rounds: 8, latest: 5, done: 4 },
];

test.each(cases)(
    'StageSummary title and expanded rows share the latest round: $size, legacy=$legacy',
    ({ size, legacy, rounds, latest, done }) => {
        const { task, history, latest: rows } = flowP0({ size, legacy });
        const before = structuredClone(task);
        const label = tr(legacy ? 'board.estimatedRound' : 'board.round', { n: rounds });
        const expectedProgress =
            tr('board.roundProgress', { done, total: latest }) + ' · ' + tr('promote.count', { n: 0 });
        const view = stageSummaryView(task);
        expect(roundGroups(task)).toHaveLength(rounds);
        expect(view.focus).toMatchObject({
            round: rounds,
            assignments: rows,
            label,
            done,
            total: latest,
        });
        expect(view.latest).toBe(view.focus);
        expect(view.past).toBe(false);
        expect(view.history).toHaveLength(rounds - 1);
        expect(view.unresolved).toEqual([]);
        const html = renderToStaticMarkup(createElement(StageSummary, { t: task, finish() {} }));
        expect(html).toContain(tr('promote.stage') + ' · ' + label + ' · ' + expectedProgress);
        expect(html).toContain('<strong>' + label + ' · ' + expectedProgress + '</strong>');
        expect(html.match(/<bdi>/g)).toHaveLength(latest);
        for (const a of rows) expect(html).toContain('<bdi>' + a.key + '</bdi>');
        for (const a of history) expect(html).not.toContain('<bdi>' + a.key + '</bdi>');
        expect(html).not.toContain('Result H001');
        expect(html).toContain(tr('board3.history', { n: rounds }));
        expect(html).toContain(tr('board3.focus', { n: 1 }));
        expect(task).toEqual(before);
    },
);

test('an explicit history pick changes the title and detail together, with inferred labels preserved', () => {
    const { task, history } = flowP0({ legacy: true });
    const before = structuredClone(task);
    const roundOne = history.filter(a => a.round == null).slice(0, 18);
    const view = stageSummaryView(task, 1);
    expect(view.past).toBe(true);
    expect(view.focus).toMatchObject({
        round: 1,
        assignments: roundOne,
        label: tr('board.estimatedRound', { n: 1 }),
        done: 18,
        total: 18,
    });
    expect(stageSummaryView(task, 999).focus?.round).toBe(8);
    expect(stageSummaryView(task, 999).past).toBe(false);
    expect(task).toEqual(before);
});

test('old unresolved rows are listed separately and never change the latest denominator', () => {
    const { task, history, latest: rows, workspace } = flowP0({ unmerged: true });
    history[2].gate = 'review';
    const before = structuredClone(task);
    const html = renderToStaticMarkup(createElement(StageSummary, { t: task, finish() {} }));
    expect(html).toContain(
        tr('promote.stage') +
            ' · ' +
            tr('board.round', { n: 8 }) +
            ' · ' +
            tr('board.roundProgress', { done: 4, total: 5 }) +
            ' · ' +
            tr('promote.count', { n: 0 }),
    );
    const current = html.match(/<section data-round="8">[\s\S]*?<\/section>/)![0];
    expect(current.match(/<bdi>/g)).toHaveLength(5);
    for (const a of rows) expect(current).toContain('<bdi>' + a.key + '</bdi>');
    expect(current).not.toContain(workspace.key);
    const unresolved = html.split('data-testid="stage-unresolved"')[1];
    expect(unresolved).toContain(tr('promote.pending') + ' · 2');
    expect(unresolved).toContain('<bdi>' + workspace.key + '</bdi>');
    expect(unresolved).toContain(tr('worktree.awaitingMerge'));
    expect(unresolved).toContain('<bdi>' + history[2].key + '</bdi>');
    expect(unresolved).toContain(tr('inbox.awaitingReview'));
    const flow = stageSummaryView(task);
    expect(flow.focus).toMatchObject({ round: 8, done: 4, total: 5 });
    expect(flow.unresolved.map(u => [u.source.key, u.reason])).toEqual([
        [workspace.key, 'unmerged'],
        [history[2].key, 'review'],
    ]);
    expect(task).toEqual(before);
});

test('history lookup is local UI state and never calls a model or finishes the stage', async () => {
    const { task, latest: rows, history } = flowP0();
    const before = structuredClone(task);
    const finish = vi.fn();
    const doc = Object.assign(new EventTarget(), {
        nodeType: 9,
        activeElement: null,
        createElement: (tag: string) => new ElementStub(tag.toUpperCase()),
        createElementNS: (_: string, tag: string) => new ElementStub(tag.toUpperCase()),
        createTextNode: (text: string) => {
            const node = new ElementStub('#text', 3);
            node.nodeValue = text;
            return node;
        },
    });
    const coop = {
        task: vi.fn(),
        taskSummary: vi.fn(),
        cancelTaskSummary: vi.fn(),
        send: vi.fn(),
    };
    vi.stubGlobal('document', doc);
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal(
        'window',
        Object.assign(new EventTarget(), { document: doc, HTMLIFrameElement: class {}, coop }),
    );
    const container = new ElementStub('DIV');
    root = createRoot(container.dom());
    await act(async () => {
        root!.render(createElement(StageSummary, { t: task, finish }));
    });
    const summary = () => container.all().find(n => n.tagName === 'SUMMARY')!.textContent;
    expect(summary()).toContain(tr('board.round', { n: 8 }));
    expect(container.all().filter(n => n.tagName === 'BDI')).toHaveLength(5);
    const button = (round: number) =>
        container.all().find(n => n.tagName === 'BUTTON' && n.attrs['data-round'] === String(round))!;
    expect(button(1).textContent).toBe(tr('board3.focus', { n: 1 }));
    await act(async () => {
        Simulate.click(button(1).dom());
    });
    expect(summary()).toContain(tr('board.round', { n: 1 }));
    expect(summary()).toContain(tr('board.roundProgress', { done: 18, total: 18 }));
    expect(container.all().filter(n => n.tagName === 'BDI')).toHaveLength(18);
    for (const a of history.slice(0, 18)) expect(container.textContent).toContain(a.key);
    expect(container.textContent).not.toContain(rows[0].key);
    await act(async () => {
        Simulate.click(button(8).dom());
    });
    expect(summary()).toContain(tr('board.round', { n: 8 }));
    expect(container.all().filter(n => n.tagName === 'BDI')).toHaveLength(5);
    expect(finish).not.toHaveBeenCalled();
    for (const fn of Object.values(coop)) expect(fn).not.toHaveBeenCalled();
    expect(task).toEqual(before);
});
