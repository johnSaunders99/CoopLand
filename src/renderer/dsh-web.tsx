import React, { useState } from 'react';
import { tr } from '../shared/i18n';
export function DshWeb() {
    const [copied, set] = useState(false);
    return (
        <button
            type="button"
            onClick={() =>
                window.coop.copyDshWeb().then(
                    () => set(true),
                    () => set(false),
                )
            }
        >
            <code>dsh web</code> · {tr(copied ? 'agents.copied' : 'agents.copy')}
        </button>
    );
}
