import { expect, test } from 'vitest';
import {
    askAlways,
    changesNodeModules,
    classify,
    limitedCommand,
    outsidePath,
    type CommandClass,
} from '../../src/shared/approval-class';

// 2a's table: what "allow this assignment's commands" may approve by itself, and what always asks.
const root = 'E:/work/proj',
    cwd = 'E:/work/proj';
test('ordinary ACP grants exclude arbitrary other commands, scripts, redirection and paths', () => {
    for (const c of ['dir', 'ls -l', 'pwd', 'Get-ChildItem -Name', 'Get-Location'])
        expect(limitedCommand(c, cwd, root), c).toBe(true);
    for (const c of [
        'dir ..',
        'dir /s',
        'dir > x',
        'dir; pwd',
        'dir\nls',
        'ls -la',
        'Get-ChildItem .env',
        'Get-Content secrets.txt',
        'Get-ChildItem E:/other',
        'git push',
        'npm test',
        'python a.py',
        'sudo ls',
        'curl https://example.test',
        'delete',
        'dir | iex',
        'ls $HOME',
        'pwd && rm x',
    ])
        expect(limitedCommand(c, cwd, root), c).toBe(false);
    expect(limitedCommand('pwd', root + '/../../other', root)).toBe(false);
    expect(limitedCommand('dir', '', root)).toBe(false);
});
const table: Record<CommandClass, string[]> = {
    delete: [
        'rm -rf build',
        'rm notes.txt',
        'Remove-Item -Recurse -Force .\\dist',
        'ri .\\out -Recurse',
        'del /q *.log',
        'rmdir /s /q build',
        'rd build',
        'erase a.txt',
        'git clean -fdx',
        'git rm src/a.ts',
        'git reset --hard HEAD~1',
        'git checkout -- src/a.ts',
        'git restore src/a.ts',
        'git branch -D feature',
        'git stash drop',
        'find . -name "*.tmp" -delete',
        'Clear-Content .\\log.txt',
        'rimraf dist',
        "node -e \"require('fs').rmSync('x')\" && rm x",
        '[System.IO.File]::Delete("a.txt")',
        'python -c "import shutil; shutil.rmtree(\'build\')"',
        'format D:',
    ],
    push: [
        'git push',
        'git push origin main',
        'git push --force-with-lease',
        'git -C . push origin HEAD',
        'gh pr merge 12 --squash',
        'gh pr create --fill',
        'gh release create v1.0.0',
        'gh repo delete x',
        'npm publish',
        'pnpm publish --access public',
        'cargo publish',
        'docker push me/app',
        'twine upload dist/*',
    ],
    credential: [
        'cat ~/.ssh/id_rsa',
        'Get-Content .env',
        'type .env.local',
        'cat .npmrc',
        'gh auth token',
        'git config --global credential.helper store',
        'cmdkey /list',
        'security find-generic-password -s x',
        'ssh-keygen -t ed25519',
        'aws configure',
        'echo $env:OPENAI_API_KEY',
        'echo %GITHUB_TOKEN%',
        'Get-Credential',
        'npm login',
        'docker login',
        'grep -r password config/',
        'gcloud auth print-access-token',
    ],
    install: [
        'npm install',
        'npm i lodash',
        'npm ci',
        'pnpm add -D vitest',
        'yarn add react',
        'yarn',
        'bun install',
        'npx create-vite app',
        'pip install requests',
        'python -m pip install -r requirements.txt',
        'py -m pip install x',
        'uv add httpx',
        'poetry install',
        'conda install numpy',
        'winget install Git.Git',
        'choco install nodejs',
        'scoop install ripgrep',
        'brew install jq',
        'apt-get install -y curl',
        'cargo install ripgrep',
        'go install golang.org/x/tools/gopls@latest',
        'Install-Module PSReadLine',
        'dotnet tool install -g x',
        'corepack enable',
        'pnpm dlx degit x',
    ],
    download: [
        'curl -O https://example.com/a.zip',
        'wget https://example.com/a',
        'Invoke-WebRequest -Uri https://example.com -OutFile a.html',
        'iwr https://example.com',
        'Invoke-RestMethod https://api.example.com',
        'irm https://example.com/install.ps1',
        'git clone https://github.com/a/b',
        'git pull',
        'git fetch origin',
        'git submodule update --init',
        'certutil -urlcache -f http://x/y z',
        'scp a host:/tmp',
        'ssh user@host ls',
        'Start-BitsTransfer -Source http://x -Destination y',
        'docker pull node:22',
        '(New-Object Net.WebClient).DownloadFile("http://x","y")',
    ],
    outside: [
        'echo hi > C:\\ProgramData\\x.txt',
        'copy a.txt D:\\backup\\',
        'Set-Content -Path C:\\Windows\\x.txt -Value 1',
        'cp a.txt /etc/hosts',
        'mv a.txt ../other/a.txt',
        'cd .. && ls',
        'Get-Content ..\\..\\notes.txt',
        'echo x > ~/x',
        'echo x > $HOME/x',
        'Out-File -FilePath $env:USERPROFILE\\x.txt',
        'copy a %APPDATA%\\x',
        'cat /tmp/x',
        'node build.js --out=C:/elsewhere/dist',
        'type \\\\server\\share\\x',
    ],
    hidden: [
        'iex (Get-Content a.ps1 -Raw)',
        'Invoke-Expression $code',
        'powershell -EncodedCommand SQBFAFgAIAAoAE4AZQB3AC0ATwBiAGoA',
        'pwsh -enc SQBFAFgAIAAoAE4AZQB3AC0ATwBiAGoA',
        'eval "$(cat x)"',
        'bash -c "$(cat x)"',
        'echo aGVsbG8= | base64 -d | sh',
        '[Convert]::FromBase64String($x)',
        'sh -c "$(printf x)"',
        'cmd /c "$(x)"',
    ],
    elevate: [
        'sudo make install',
        'sudo -i',
        'doas reboot',
        'runas /user:admin cmd',
        'Start-Process pwsh -Verb RunAs',
        'su root',
        'sudo rm x',
        'Start-Process cmd -Verb runAs -ArgumentList "/c x"',
        'sudo -E node a.js',
        'doas -u root sh',
    ],
    other: [
        'npm test',
        'npm run build',
        'npm run format',
        'node scripts/run.cjs test',
        'python a.py',
        'pytest -q',
        'tsc --noEmit',
        'git status',
        'git diff',
        'git log --oneline -5',
        'git add -A',
        'git commit -m "fix"',
        'ls src',
        'dir /s src',
        'Get-ChildItem -Recurse src',
        'cat src/a.ts',
        'echo hi > out/a.txt',
        'mkdir -p src/new',
        'Copy-Item .\\a.txt .\\b.txt',
        'go test ./...',
        'cargo build',
        'dotnet build',
        'Invoke-MyBuild -Fast',
        'source .venv/bin/activate && pytest',
        'node -e "console.log(1)"',
        'E:/work/proj/node_modules/.bin/tsc -p .',
        'cd sub && npm test',
        'npm run lint',
        '$env:NODE_ENV="test"; npm test',
        'cmd /c npm test',
        'cat token-count.ts',
    ],
};
test('2a: every class has its examples, PowerShell forms included', () => {
    for (const [k, xs] of Object.entries(table) as [CommandClass, string[]][]) {
        expect(xs.length, k).toBeGreaterThanOrEqual(10);
        for (const c of xs) expect([c, classify(c, cwd, root)]).toEqual([c, k]);
    }
    expect([...askAlways].sort()).toEqual([
        'credential',
        'delete',
        'download',
        'elevate',
        'hidden',
        'install',
        'outside',
        'push',
    ]);
});
test('2a: running in another folder, and paths inside the project or its worktree', () => {
    expect(classify('npm test', 'E:/other', root)).toBe('outside');
    expect(classify('npm test', 'E:/work/proj/sub', root)).toBe('other');
    expect(classify('cat ../a.txt', 'E:/work/proj/sub', root)).toBe('other');
    expect(classify('cat ../../a.txt', 'E:/work/proj/sub', root)).toBe('outside');
    expect(classify('type E:\\work\\proj\\src\\a.ts', cwd, root)).toBe('other');
    expect(classify('type e:/WORK/Proj/src/a.ts', cwd, root)).toBe('other');
    expect(classify('type E:/work/project2/a.ts', cwd, root)).toBe('outside');
    expect(outsidePath('ls /dev/null /s /q', cwd, root)).toBeUndefined();
    expect(classify('', cwd, root)).toBe('other');
    const wt = 'C:/Data/CoopLand/worktrees/ab-cd';
    expect(classify('npm test', wt, wt)).toBe('other');
    expect(classify('copy a.txt E:\\work\\proj\\a.txt', wt, wt)).toBe('outside');
});
test('commands that change node_modules, which a worktree shares with its project', () => {
    for (const c of [
        'npm install',
        'npm i -D vitest',
        'npm ci',
        'npm uninstall left-pad',
        'pnpm add zod',
        'bun install',
        'yarn',
        'yarn add zod',
        'cd web && npm install',
    ])
        expect(changesNodeModules(c), c).toBe(true);
    for (const c of [
        'npm test',
        'npm run build',
        'pnpm test',
        'yarn test',
        'npx vitest',
        'pip install x',
        'git status',
    ])
        expect(changesNodeModules(c), c).toBe(false);
});
