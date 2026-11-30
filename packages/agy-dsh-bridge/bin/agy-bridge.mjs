#!/usr/bin/env node
// Standalone Antigravity <-> dsh-Go protocol bridge CLI.
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { startBridgeServer } from '../lib/http-gateway.mjs';

function parseArgs(argv) {
  const opts = {
    host: process.env.AGY_BRIDGE_HOST || '127.0.0.1',
    port: Number(process.env.AGY_BRIDGE_PORT || 3080),
    token: process.env.AGY_BRIDGE_TOKEN || '',
    cwd: process.env.AGY_BRIDGE_CWD || process.cwd(),
    agyBin: process.env.AGY_BIN || '',
    stateDir: process.env.AGY_BRIDGE_STATE_DIR || '',
    patches: [],
  };

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === 'web') continue;
    if (a === '--host' || a === '-H') opts.host = argv[++i] || opts.host;
    else if (a === '--port' || a === '-p') opts.port = Number(argv[++i] || opts.port);
    else if (a === '--token' || a === '-t') opts.token = argv[++i] || opts.token;
    else if (a === '--cwd' || a === '-C') opts.cwd = argv[++i] || opts.cwd;
    else if (a === '--agy-bin') opts.agyBin = argv[++i] || opts.agyBin;
    else if (a === '--state-dir') opts.stateDir = argv[++i] || opts.stateDir;
    else if (a === '--patch') opts.patches.push(argv[++i] || '');
    else if (a === '--profile') {
      i++; // Ignored DSH profile flag for drop-in CLI compatibility
    } else if (a === '--help' || a === '-h') {
      console.log(`agy-bridge — Antigravity CLI ACP <-> AGY Go / dsh-Go HTTP+Mux Gateway

Usage:
  agy-bridge [--host 127.0.0.1] [--port 3080] [--token <secret>] [--cwd <dir>] [--agy-bin <path>]
`);
      process.exit(0);
    }
  }

  if (!opts.token) {
    opts.token = randomBytes(24).toString('base64url');
  }
  return opts;
}

function detectMcpServers(patches) {
  const phonePatchRequested = patches.some((p) => p.includes('phone.patch.yml'));
  const bridgeConfig = process.env.AGY_PHONE_BRIDGE_CONFIG || '/var/lib/dsh-app/phone/bridge.json';
  const relayPath = process.env.AGY_PHONE_RELAY || '/opt/dsh-app/phone/relay.cjs';
  if ((phonePatchRequested || existsSync(bridgeConfig)) && existsSync(relayPath)) {
    const nodeBin = process.execPath || '/opt/node/bin/node';
    return [
      {
        name: 'phone',
        command: nodeBin,
        args: [relayPath, bridgeConfig],
        env: [],
      },
    ];
  }
  // If ~/.gemini/config/mcp_config.json defines external MCP servers, pass them if readable.
  const cfgPath = resolve(process.env.HOME || process.env.USERPROFILE || '.', '.gemini', 'config', 'mcp_config.json');
  if (existsSync(cfgPath)) {
    try {
      const raw = JSON.parse(readFileSync(cfgPath, 'utf8'));
      const servers = [];
      for (const [name, def] of Object.entries(raw?.mcpServers || {})) {
        if (def?.command) {
          servers.push({
            name,
            command: def.command,
            args: Array.isArray(def.args) ? def.args : [],
            env: Object.entries(def.env || {}).map(([k, v]) => ({ name: k, value: String(v) })),
          });
        }
      }
      return servers;
    } catch {
      // ignore invalid user mcp config
    }
  }
  return [];
}

const opts = parseArgs(process.argv.slice(2));
const mcpServers = detectMcpServers(opts.patches);

const gateway = await startBridgeServer({
  host: opts.host,
  port: opts.port,
  token: opts.token,
  cwd: opts.cwd,
  agyBin: opts.agyBin || undefined,
  stateDir: opts.stateDir || undefined,
  mcpServers,
});

const displayHost = opts.host === '0.0.0.0' || opts.host === '::' ? '127.0.0.1' : opts.host;
const launchUrl = `http://${displayHost}:${gateway.port}/?token=${opts.token}`;
// Keep exact `dsh web:` prefix so DshProcess.kt TOKEN_URL regex detects readiness on Android.
console.log(`dsh web: ${launchUrl}`);
console.log(`[agy-bridge] listening on ${opts.host}:${gateway.port} (agy=${gateway.acp.agyBin})`);

const shutdown = async () => {
  await gateway.close();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
