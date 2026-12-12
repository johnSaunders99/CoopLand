import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline'; // The fixture accepts only the endpoint injected for this session. Never persist it.
export const marker = '[[coop-tool]] ';
export async function toolReply(config, text) {
    try {
        const url = config?.url,
            token =
                config?.headers?.Authorization ??
                config?.http_headers?.Authorization ??
                config?.headers?.find?.(h => h.name === 'Authorization')?.value;
        const env = config?.env ?? [],
            address = url ?? env.find(v => v.name === 'COOPLAND_MCP_URL')?.value,
            auth = token ?? 'Bearer ' + env.find(v => v.name === 'COOPLAND_MCP_TOKEN')?.value;
        if (!/^http:\/\/127\.0\.0\.1:\d+\/mcp$/.test(address)) throw Error('No local endpoint');
        const { name, args = {} } = JSON.parse(text.slice(marker.length));
        const message = {
            jsonrpc: '2.0',
            id: 1,
            method: 'tools/call',
            params: { name: 'coopland_' + name, arguments: args },
        };
        if (config.command) {
            if (
                config.command !== process.execPath ||
                config.args.length !== 1 ||
                !/[\\/]collab-(?:bridge\.js|stdio\.cjs)$/.test(config.args[0])
            )
                throw Error('Unexpected bridge');
            const child = spawn(process.execPath, config.args, {
                stdio: ['pipe', 'pipe', 'ignore'],
                windowsHide: true,
                env: { ...process.env, ...Object.fromEntries(env.map(v => [v.name, v.value])) },
            });
            const result = new Promise((ok, fail) => {
                child.once('error', fail);
                child.once('exit', () => fail(Error('Bridge closed')));
                createInterface({ input: child.stdout }).once('line', line => {
                    try {
                        ok(JSON.parse(line).result.content[0].text);
                    } catch (e) {
                        fail(e);
                    }
                });
            });
            child.stdin.end(JSON.stringify(message) + '\n');
            return await result;
        }
        const r = await fetch(address, {
            method: 'POST',
            redirect: 'error',
            headers: { Authorization: auth, 'Content-Type': 'application/json' },
            body: JSON.stringify(message),
        });
        return (await r.json()).result.content[0].text;
    } catch {
        return 'Fixture tool request failed';
    }
}
