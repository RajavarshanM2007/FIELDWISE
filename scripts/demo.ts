// One command: local API (emulating API Gateway + Lambda + DynamoDB + EventBridge) + the web app pointed at it. No AWS resources.
import { spawn } from 'node:child_process';
const port = process.env.PORT ?? '8787';
const run = (cmd: string, env: Record<string, string> = {}) => spawn(cmd, { shell: true, stdio: 'inherit', env: { ...process.env, ...env } });
const api = run('npx tsx scripts/local-server.ts', { PORT: port });
const web = run('npm run dev -w web', { VITE_API_URL: `http://localhost:${port}` });
const stop = () => { api.kill(); web.kill(); process.exit(0); };
process.on('SIGINT', stop); process.on('SIGTERM', stop);
