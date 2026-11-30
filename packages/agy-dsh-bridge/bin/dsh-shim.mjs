#!/usr/bin/env node
// Drop-in `/usr/local/bin/dsh` compatibility shim backed by @agy-go/agy-dsh-bridge.
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
const cmd = args[0] || '';

if (cmd === '--version' || cmd === '-v' || cmd === 'version') {
  console.log('1.0.0-agy (Antigravity ACP Bridge)');
  process.exit(0);
}

if (cmd === 'plugin') {
  // No-op compatibility for DshProcess/Plugin CLI checks inside rootfs.
  console.log(JSON.stringify({ ok: true, plugins: [] }));
  process.exit(0);
}

if (cmd === 'web' || cmd === '' || cmd === 'serve' || cmd === 'bridge') {
  const here = dirname(fileURLToPath(import.meta.url));
  process.argv = [process.argv[0], join(here, 'agy-bridge.mjs'), ...args];
  await import('./agy-bridge.mjs');
} else {
  const agy = process.env.AGY_BIN || 'agy';
  const res = spawnSync(agy, args, { stdio: 'inherit' });
  process.exit(res.status ?? 1);
}
