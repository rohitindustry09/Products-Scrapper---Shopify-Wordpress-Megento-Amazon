// Production start: listens on $PORT when the host provides one (containers and PaaS usually do) and on 4173 otherwise,
// which is the address the browser extension expects locally. Bound to all interfaces so a container can be reached.
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const port = process.env.PORT || '4173';
// Shown in the deploy log, so it is obvious which port the app picked and why.
console.log(`[start] PORT=${process.env.PORT ?? '(not set)'} -> listening on ${port}`);
const nextBin = require.resolve('next/dist/bin/next');

const child = spawn(process.execPath, [nextBin, 'start', '-p', port, '-H', '0.0.0.0'], { stdio: 'inherit', env: process.env });
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal));
child.on('exit', (code) => process.exit(code ?? 0));
