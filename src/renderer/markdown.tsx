import React, { memo, useEffect, useRef, useState } from 'react';
import ReactMarkdown, { type Components, type ExtraProps } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import rehypeHighlight from 'rehype-highlight';
import bash from 'highlight.js/lib/languages/bash';
import c from 'highlight.js/lib/languages/c';
import cpp from 'highlight.js/lib/languages/cpp';
import csharp from 'highlight.js/lib/languages/csharp';
import css from 'highlight.js/lib/languages/css';
import diff from 'highlight.js/lib/languages/diff';
import go from 'highlight.js/lib/languages/go';
import java from 'highlight.js/lib/languages/java';
import javascript from 'highlight.js/lib/languages/javascript';
import json from 'highlight.js/lib/languages/json';
import markdown from 'highlight.js/lib/languages/markdown';
import powershell from 'highlight.js/lib/languages/powershell';
import python from 'highlight.js/lib/languages/python';
import rust from 'highlight.js/lib/languages/rust';
import sql from 'highlight.js/lib/languages/sql';
import typescript from 'highlight.js/lib/languages/typescript';
import xml from 'highlight.js/lib/languages/xml';
import yaml from 'highlight.js/lib/languages/yaml';
import { useT } from './language';

// ReactMarkdown builds a processor on each delta. Register the grammars once, never guess a language.
const highlight = rehypeHighlight({
    languages: {
        bash,
        c,
        cpp,
        csharp,
        css,
        diff,
        go,
        java,
        javascript,
        json,
        markdown,
        powershell,
        python,
        rust,
        sql,
        typescript,
        xml,
        yaml,
    },
    aliases: { bash: ['shell'] },
    detect: false,
    plainText: ['text', 'txt', 'plaintext'],
});
const remarkPlugins = [remarkGfm];
const rehypePlugins = [() => highlight];

// The app declines permission requests. Use the user's native copy gesture, without selecting
// the toolbar, changing focus or sending code to the main process.
async function copyText(text: string) {
    if (!document.queryCommandSupported?.('copy')) return navigator.clipboard.writeText(text);
    let copied = false;
    const write = (event: ClipboardEvent) => {
        event.preventDefault();
        if (!event.clipboardData) return;
        event.clipboardData.setData('text/plain', text);
        copied = true;
    };
    document.addEventListener('copy', write);
    try {
        if (!document.execCommand('copy') || !copied) throw new Error('Copy unavailable');
    } finally {
        document.removeEventListener('copy', write);
    }
}

function CodeBlock({ node, children }: React.PropsWithChildren<ExtraProps>) {
    const t = useT(),
        pre = useRef<HTMLPreElement>(null),
        [action, setAction] = useState('markdown.copy');
    const code = node?.children[0],
        classes = code?.type === 'element' && code.properties.className,
        language = Array.isArray(classes) && classes.find(c => String(c).startsWith('language-'));
    useEffect(() => {
        if (action === 'markdown.copy') return;
        const timer = setTimeout(() => setAction('markdown.copy'), 2000);
        return () => clearTimeout(timer);
    }, [action]);
    const copy = async () => {
        if (!pre.current) return;
        try {
            // Drop only the newline added by Markdown, not indentation or intentional blank lines.
            await copyText((pre.current.textContent ?? '').replace(/\n$/, ''));
            setAction('markdown.copied');
        } catch {
            setAction('markdown.copyFailed');
        }
    };
    return (
        <div className="md-code">
            <div className="md-bar">
                <span>{language ? String(language).slice('language-'.length) : t('markdown.plain')}</span>
                <button type="button" onClick={copy} aria-live="polite">
                    {t(action)}
                </button>
            </div>
            <pre ref={pre}>{children}</pre>
        </div>
    );
}

const components: Components = {
    a: ({ children }) => <span>{children}</span>,
    img: () => null,
    pre: CodeBlock,
    table: ({ children }) => (
        <div className="md-table">
            <table>{children}</table>
        </div>
    ),
};

export const Markdown = memo(function Markdown({ text, className }: { text: string; className?: string }) {
    const t = useT();
    return (
        <ReactMarkdown
            className={className ? 'markdown ' + className : 'markdown'}
            skipHtml
            components={components}
            remarkPlugins={remarkPlugins}
            remarkRehypeOptions={{ footnoteLabel: t('markdown.footnotes') }}
            rehypePlugins={rehypePlugins}
        >
            {text}
        </ReactMarkdown>
    );
});
