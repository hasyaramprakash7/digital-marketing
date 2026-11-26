// Uploads the secrets in worker/.env.production to the digital-marketing Worker (npm run env:push).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execSync } from 'node:child_process';

const SECRETS = ['ADMIN_API_KEY', 'TOKEN_ENCRYPTION_KEY', 'WHATSAPP_VERIFY_TOKEN', 'META_APP_SECRET', 'VAPID_PUBLIC_KEY', 'VAPID_PRIVATE_KEY'];
const file = new URL('../.env.production', import.meta.url);
const env = Object.fromEntries(fs.readFileSync(file, 'utf8').split(/\r?\n/).filter((l) => /^[A-Z_]+=/.test(l)).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim()]));
const out = Object.fromEntries(SECRETS.filter((k) => env[k]).map((k) => [k, env[k]]));
const missing = SECRETS.filter((k) => !env[k]);
if (missing.length) console.warn(`Not set in .env.production (skipped): ${missing.join(', ')}`);
const tmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'env-')), 'secrets.json');
fs.writeFileSync(tmp, JSON.stringify(out));
try { execSync(`npx wrangler secret bulk "${tmp}"`, { stdio: 'inherit', cwd: new URL('..', import.meta.url) }); }
finally { fs.rmSync(path.dirname(tmp), { recursive: true, force: true }); }
