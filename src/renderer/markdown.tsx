import React, { memo, useEffect, useMemo, useRef, useState } from 'react';
import ReactMarkdown, { type Components, type ExtraProps } from 'react-markdown';
import type { Parents, Root, RootContent } from 'mdast';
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
import type { PlanBlock } from '../shared/task-plan-blocks';
import { TaskPlanCard } from './task-plan-card';
import { Reveal } from './flow';
import { ReplyImage, replyImagePath } from './reply-image';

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

// Some agents omit <...> around paths with spaces. Recover only literal
// image syntax, never rewriting code, escaped examples or plan offsets.
function replyDestinations() {
    const unescape = (s: string) => s.replace(/\\([._-])/g, '$1');
    return (root: Root, file: { value: unknown }) => {
        const source = String(file.value);
        if (!source.includes('![')) return;
        const visit = (parent: Parents) => {
            const result: RootContent[] = [];
            for (const child of parent.children) {
                if ('children' in child) visit(child);
                if (child.type !== 'image' && !(child.type === 'text' && child.value.includes('!['))) {
                    result.push(child);
                    continue;
                }
                const raw = source.slice(child.position?.start.offset, child.position?.end.offset);
                // CommonMark consumes the Windows separator before .cache, _art, etc.
                if (child.type === 'image') {
                    const native = /^!\[[^\]]*\]\(<?([^<>\r\n]+?)>?\)$/.exec(raw)?.[1];
                    if (native && /^(?:[a-z]:\\|\.\\)|\\.*\\/i.test(native) && unescape(native) === child.url)
                        child.url = native;
                    result.push(child);
                    continue;
                }
                if (unescape(raw) !== child.value) {
                    result.push(child);
                    continue;
                }
                let last = 0;
                const pattern = /!\[([^\[\]\r\n]*)\]\(([^()<>\r\n\[\]]+\.(?:png|jpe?g|webp))\)/gi;
                for (const match of raw.matchAll(pattern)) {
                    if (!match[2].includes(' ')) continue;
                    if (match.index! > last)
                        result.push({ type: 'text', value: unescape(raw.slice(last, match.index)) });
                    result.push({ type: 'image', alt: unescape(match[1]), url: match[2] });
                    last = match.index! + match[0].length;
                }
                if (!last) result.push(child);
                else if (last < raw.length) result.push({ type: 'text', value: unescape(raw.slice(last)) });
            }
            parent.children = result;
        };
        visit(root);
    };
}
const replyPlugins = [...remarkPlugins, replyDestinations];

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

// A drive letter looks like a URL scheme to react-markdown. Keep local destinations
// only as button data; never pass them to a DOM href, image, or shell.openExternal.
function localTarget(url: string, key: string, node: { tagName: string }) {
    if (node.tagName !== 'a' || key !== 'href') return;
    let path: string;
    try {
        path = decodeURIComponent(url.split('#', 1)[0]).replaceAll('\\', '/');
    } catch {
        return;
    }
    if (/^file:\/\/\//i.test(path)) path = path.slice('file://'.length);
    if (/^\/[a-z]:\//i.test(path)) path = path.slice(1);
    // Line/column anchors from coding agents identify the same file in Explorer.
    path = path.replace(/(\.[^./:]+):\d+(?::\d+)?$/, '$1');
    const local = path.replace(/^[a-z]:\//i, '');
    if (
        !local ||
        path.length > 4096 ||
        local.startsWith('//') ||
        path !== path.trim() ||
        /[:?*<>|"\u0000-\u001f\u007f]/.test(local) ||
        /(?:^|\/)\.\.(?:\/|$)|\.(?:lnk|url)(?:\/|$)/i.test(local)
    )
        return;
    return path;
}

const components: Components = {
    a: ({ children }) => <span>{children}</span>,
    img: ({ alt }) => <span>{alt}</span>,
    pre: CodeBlock,
    table: ({ children }) => (
        <div className="md-table">
            <table>{children}</table>
        </div>
    ),
};

function hasImage(node: ExtraProps['node']): boolean {
    return !!node && (node.tagName === 'img' || node.children.some(n => n.type === 'element' && hasImage(n)));
}

export const Markdown = memo(function Markdown({
    text,
    className,
    thread,
    reply,
    workspace,
    plans,
}: {
    text: string;
    className?: string;
    thread?: string;
    reply?: string;
    workspace?: string;
    plans?: readonly PlanBlock[];
}) {
    const t = useT();
    const renderers = useMemo<Components>(
        () =>
            thread
                ? {
                      ...components,
                      pre: plans?.length
                          ? props => {
                                const offset = props.node?.position?.start.offset;
                                const plan = plans.find(
                                    p => p.source.thread === thread && p.source.offset === offset,
                                );
                                const code = <CodeBlock {...props} />;
                                return plan ? <TaskPlanCard plan={plan}>{code}</TaskPlanCard> : code;
                            }
                          : CodeBlock,
                      img: ({ src, alt }) => {
                          if (!reply) return <span>{alt}</span>;
                          if (!src) return <BlockedImage alt={alt} />;
                          const identity = JSON.stringify([thread, reply, workspace, src]);
                          return (
                              <ReplyImage
                                  key={identity}
                                  identity={identity}
                                  thread={thread}
                                  path={src}
                                  alt={alt}
                              />
                          );
                      },
                      a: ({ href, children, node }) =>
                          href && reply && hasImage(node) ? (
                              <span>
                                  {children} <Reveal thread={thread} path={href} />
                              </span>
                          ) : href ? (
                              <Reveal key={href} thread={thread} path={href}>
                                  {children}
                              </Reveal>
                          ) : (
                              <span>{children}</span>
                          ),
                  }
                : components,
        [thread, plans, reply, workspace],
    );
    return (
        <ReactMarkdown
            className={className ? 'markdown ' + className : 'markdown'}
            skipHtml
            components={renderers}
            urlTransform={(url, key, node) => {
                if (!thread) return;
                if (key === 'src' && node.tagName === 'img')
                    return reply && workspace ? replyImagePath(url, workspace) : undefined;
                return localTarget(url, key, node);
            }}
            remarkPlugins={thread && reply ? replyPlugins : remarkPlugins}
            remarkRehypeOptions={{ footnoteLabel: t('markdown.footnotes') }}
            rehypePlugins={rehypePlugins}
        >
            {text}
        </ReactMarkdown>
    );
});

function BlockedImage({ alt }: { alt?: string }) {
    const t = useT();
    return (
        <span className="reply-image-note" title={t('fileAction.unavailable')}>
            {alt && <b>{alt} </b>}
            {t('replyImage.blocked')}
        </span>
    );
}
