import React from 'react';
import { Markdown } from '../markdown';

// Switching chats remounts every reply. A single literal paragraph needs no
// Markdown processor. Allow only ordinary words, spaces and inert punctuation;
// even a period can start a list or an autolink. Never parse partial markup here.
const literal = /^[\p{L}\p{N}\p{M} ,!?\uFF0C\u3001\u3002\uFF01\uFF1F\uFF1A\uFF1B\u2026]+$/u;

export const MessageText = React.memo(function MessageText(props: React.ComponentProps<typeof Markdown>) {
    const { text } = props;
    if (props.plans?.length || props.className || text.trim() !== text || !literal.test(text))
        return <Markdown {...props} />;
    return (
        <div className="markdown">
            <p>{text}</p>
        </div>
    );
});
