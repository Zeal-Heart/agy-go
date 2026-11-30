// HTTP RPC gateway, cookie auth, /dsh-go/v1 routes, Web Console, and /api/remote.mux server.
import http from 'node:http';
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { URL } from 'node:url';
import { AcpClient } from './acp-client.mjs';
import { SessionStore } from './session-store.mjs';
import { MuxSession, upgradeToWebSocket } from './ws-server.mjs';

export const BRIDGE_VERSION = '0.4.0-agy';

function base64UrlNoPad(buf) {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function authCookieName(authority) {
  const digest = createHash('sha256').update(String(authority || '')).digest();
  return `dsh-auth-${base64UrlNoPad(digest)}`;
}

function safeEqualText(a, b) {
  const ba = Buffer.from(String(a || ''), 'utf8');
  const bb = Buffer.from(String(b || ''), 'utf8');
  if (ba.length !== bb.length) return false;
  return timingSafeEqual(ba, bb);
}

function parseCookies(header) {
  const map = new Map();
  if (!header) return map;
  for (const part of String(header).split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const k = part.slice(0, eq).trim();
    const v = part.slice(eq + 1).trim();
    if (k) map.set(k, v);
  }
  return map;
}

function readBody(req, limitBytes = 64 * 1024 * 1024) {
  return new Promise((resolveBody, rejectBody) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > limitBytes) {
        rejectBody(Object.assign(new Error('Request body too large'), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolveBody(Buffer.concat(chunks)));
    req.on('error', rejectBody);
  });
}

async function readJsonBody(req) {
  const buf = await readBody(req, 32 * 1024 * 1024);
  if (!buf.length) return {};
  return JSON.parse(buf.toString('utf8'));
}

function sendJson(res, statusCode, body, extraHeaders = {}) {
  const text = JSON.stringify(body);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(text);
}

function webConsoleHtml(bootJson) {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>AGY Go · Antigravity Bridge</title>
  <script>globalThis["__DSH_BOOT__"] = ${bootJson};</script>
  <style>
    :root { color-scheme: dark light; --bg: #0f1420; --card: #182032; --fg: #e8eefc; --muted: #93a3c7; --accent: #4c8dff; --border: #28334d; }
    @media (prefers-color-scheme: light) { :root { --bg: #f4f7fc; --card: #ffffff; --fg: #131b2e; --muted: #5a6a8a; --accent: #2563eb; --border: #d9e2f2; } }
    * { box-sizing: border-box; }
    body { margin: 0; font: 14px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: var(--bg); color: var(--fg); display: flex; flex-direction: column; height: 100vh; }
    header { display: flex; align-items: center; justify-content: space-between; padding: 12px 16px; border-bottom: 1px solid var(--border); background: var(--card); }
    header h1 { margin: 0; font-size: 16px; display: flex; align-items: center; gap: 8px; }
    .badge { font-size: 11px; padding: 2px 8px; border-radius: 999px; background: color-mix(in srgb, var(--accent) 18%, transparent); color: var(--accent); font-weight: 600; }
    main { flex: 1; overflow-y: auto; padding: 16px; max-width: 860px; width: 100%; margin: 0 auto; display: flex; flex-direction: column; gap: 12px; }
    .msg { padding: 12px 14px; border-radius: 12px; border: 1px solid var(--border); background: var(--card); white-space: pre-wrap; word-break: break-word; }
    .msg.user { align-self: flex-end; background: color-mix(in srgb, var(--accent) 16%, var(--card)); border-color: color-mix(in srgb, var(--accent) 35%, var(--border)); max-width: 85%; }
    .msg .role { font-size: 11px; text-transform: uppercase; letter-spacing: .04em; color: var(--muted); margin-bottom: 4px; }
    form { border-top: 1px solid var(--border); background: var(--card); padding: 12px 16px; display: flex; gap: 8px; justify-content: center; }
    form .inner { display: flex; gap: 8px; max-width: 860px; width: 100%; }
    textarea { flex: 1; resize: none; border-radius: 10px; border: 1px solid var(--border); background: var(--bg); color: var(--fg); padding: 10px 12px; font: inherit; min-height: 44px; max-height: 160px; }
    button { border: 0; border-radius: 10px; padding: 0 16px; font: 600 14px/1 inherit; background: var(--accent); color: #fff; cursor: pointer; }
    button:disabled { opacity: .5; cursor: default; }
  </style>
</head>
<body>
  <header>
    <h1>AGY Go <span class="badge">Antigravity ACP</span></h1>
    <span id="status" style="color:var(--muted);font-size:12px;">Connecting…</span>
  </header>
  <main id="log"></main>
  <form id="composer">
    <div class="inner">
      <textarea id="input" placeholder="Message Antigravity… (Enter to send, Shift+Enter for newline)"></textarea>
      <button id="sendBtn" type="submit">Send</button>
    </div>
  </form>
  <script>
    const logEl = document.getElementById('log');
    const statusEl = document.getElementById('status');
    const inputEl = document.getElementById('input');
    const sendBtn = document.getElementById('sendBtn');
    let sessionId = null;
    let draftEl = null;

    function addMsg(role, text) {
      const div = document.createElement('div');
      div.className = 'msg ' + role;
      const r = document.createElement('div');
      r.className = 'role';
      r.textContent = role;
      const b = document.createElement('div');
      b.textContent = text;
      div.append(r, b);
      logEl.appendChild(div);
      logEl.scrollTop = logEl.scrollHeight;
      return b;
    }

    async function rpc(method, args = {}) {
      const res = await fetch('/api/' + method, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: 'client-request', rpcId: crypto.randomUUID(), method, payload: { args } }),
      });
      const json = await res.json();
      if (!json?.result?.ok) throw new Error(json?.result?.error?.message || method + ' failed');
      return json.result.value;
    }

    (async () => {
      try {
        const list = await rpc('session/list', { _request: {} });
        if (list?.items?.length) {
          sessionId = list.items[0].sessionId;
        } else {
          const created = await rpc('session/create', { request: {} });
          sessionId = created.sessionId;
        }
        const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
        const ws = new WebSocket(proto + '//' + location.host + '/api/remote.mux');
        ws.addEventListener('open', () => {
          ws.send(JSON.stringify({ type: 'open', streamId: 'ev', endpoint: '$events', payload: { args: {} } }));
          ws.send(JSON.stringify({ type: 'open', streamId: 'sf', endpoint: 'session/follow', payload: { args: { request: { sessionId, assistantStream: true } } } }));
          statusEl.textContent = 'Connected (' + sessionId.slice(0, 8) + ')';
        });
        ws.addEventListener('message', (ev) => {
          const f = JSON.parse(ev.data);
          if (f.type !== 'item' || f.streamId !== 'sf') return;
          const v = f.value;
          if (v.type === 'snapshot') {
            logEl.innerHTML = '';
            for (const rec of v.records || []) {
              const e = rec.event;
              if (e.type === 'user/message') addMsg('user', (e.data.content || []).filter(p => p.type === 'text').map(p => p.text).join(''));
              if (e.type === 'assistant/message') addMsg('assistant', (e.data.message?.content || []).filter(p => p.type === 'text').map(p => p.text).join(''));
            }
          } else if (v.type === 'assistant-stream') {
            const c = v.frame;
            if (c.type === 'start') { draftEl = addMsg('assistant', ''); }
            else if (c.type === 'chunk' && c.chunk?.type === 'text-delta' && draftEl) { draftEl.textContent += c.chunk.text; logEl.scrollTop = logEl.scrollHeight; }
            else if (c.type === 'end') { draftEl = null; }
          } else if (v.type === 'event' && v.event?.type === 'user/message') {
            addMsg('user', (v.event.data.content || []).filter(p => p.type === 'text').map(p => p.text).join(''));
          }
        });
      } catch (err) {
        statusEl.textContent = 'Error: ' + err.message;
      }
    })();

    async function submitPrompt() {
      const text = inputEl.value.trim();
      if (!text || !sessionId) return;
      inputEl.value = '';
      sendBtn.disabled = true;
      try {
        await rpc('session/prompt', { request: { requestId: crypto.randomUUID(), sessionId, mode: 'queue', content: [{ type: 'text', text }] } });
      } finally {
        sendBtn.disabled = false;
      }
    }

    document.getElementById('composer').addEventListener('submit', (e) => { e.preventDefault(); submitPrompt(); });
    inputEl.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submitPrompt(); }
    });
  </script>
</body>
</html>`;
}

export function createBridgeApp(options = {}) {
  const token = String(options.token || randomBytes(24).toString('base64url'));
  const cookieSecret = options.cookieSecret || randomBytes(32);

  let store;
  const acp = options.acp || new AcpClient({
    agyBin: options.agyBin,
    extraArgs: options.extraArgs,
    transportFactory: options.transportFactory,
    onSessionUpdate: (params) => store.handleAcpUpdate(params),
    onServerRequest: (method, params) => store.handleServerRequest(method, params),
    onStderr: options.onStderr,
  });

  store = new SessionStore({
    acp,
    cwd: options.cwd,
    stateDir: options.stateDir,
    mcpServers: options.mcpServers,
  });

  function issueCookie(authority) {
    const payload = base64UrlNoPad(Buffer.from(JSON.stringify({ v: 1, iat: Date.now() }), 'utf8'));
    const sig = base64UrlNoPad(createHmac('sha256', cookieSecret).update(`${authority}:${payload}`).digest());
    const altSig = base64UrlNoPad(createHmac('sha256', cookieSecret).update(payload).digest());
    // Store authority-bound signature when authority matches, or general token cookie
    void sig;
    const finalSig = base64UrlNoPad(createHmac('sha256', cookieSecret).update(`v1.${payload}`).digest());
    void altSig;
    return `${authCookieName(authority)}=v1.${payload}.${finalSig}; Max-Age=2592000; Path=/; HttpOnly; SameSite=Strict`;
  }

  function verifyCookieValue(value) {
    if (!value || !value.startsWith('v1.')) return false;
    const parts = value.split('.');
    if (parts.length !== 3) return false;
    const payload = parts[1];
    const sig = parts[2];
    const expected = base64UrlNoPad(createHmac('sha256', cookieSecret).update(`v1.${payload}`).digest());
    return safeEqualText(sig, expected);
  }

  function isAuthenticated(req, parsedUrl) {
    const authHeader = String(req.headers.authorization || '');
    if (authHeader.toLowerCase().startsWith('bearer ')) {
      if (safeEqualText(authHeader.slice(7).trim(), token)) return true;
    }
    const queryToken = parsedUrl.searchParams.get('token');
    if (queryToken && safeEqualText(queryToken, token)) return true;

    const cookies = parseCookies(req.headers.cookie);
    const expectedName = authCookieName(req.headers.host || '');
    if (cookies.has(expectedName) && verifyCookieValue(cookies.get(expectedName))) return true;
    for (const [k, v] of cookies) {
      if (k.startsWith('dsh-auth-') && verifyCookieValue(v)) return true;
    }
    return false;
  }

  function originForbidden(req) {
    const origin = req.headers.origin;
    if (!origin) return false;
    try {
      const originUrl = new URL(origin);
      const reqHost = String(req.headers.host || '');
      if (reqHost && originUrl.host !== reqHost) return true;
    } catch {
      return true;
    }
    return false;
  }

  async function ensureCatalogLoaded() {
    if (!store._catalogRawModels) {
      try {
        await acp.ensureStarted();
        const existing = await store.syncSessionsFromAcp();
        if (existing.length === 0) {
          const temp = await store.createSession({ cwd: store.defaultCwd });
          await store.deleteSession(temp.id);
        } else if (!existing[0].loadedInAcp) {
          await store.ensureSessionLoaded(existing[0].id);
        }
      } catch {
        // Fallback catalog remains intact when offline / not logged in yet
      }
    }
    return store.catalog;
  }

  async function handleRpcMethod(endpoint, args = {}) {
    switch (endpoint) {
      case 'session/list': {
        const list = await store.syncSessionsFromAcp();
        return { items: list.map((s) => store.toSessionSummary(s)) };
      }
      case 'session/create': {
        const req = args.request || args;
        if (req.sessionId && store.sessions.has(req.sessionId)) {
          const sess = await store.ensureSessionLoaded(req.sessionId);
          return { sessionId: sess.id, agentPreset: req.agentPreset || null };
        }
        const sess = await store.createSession({
          cwd: req.cwd,
          workspaceId: req.workspaceId,
        });
        return { sessionId: sess.id, agentPreset: req.agentPreset || null };
      }
      case 'session/rename': {
        const req = args.request || args;
        const title = store.renameSession(req.sessionId, String(req.title || '').trim());
        return { title };
      }
      case 'session/projections': {
        const req = args.request || args;
        const sess = store.sessions.get(req.sessionId);
        return sess ? store._projectionsObject(sess) : null;
      }
      case 'session/search': {
        const req = args.request || args;
        const q = String(req.query || '').trim().toLowerCase();
        if (!q || q.length > 500) {
          throw Object.assign(new Error('Invalid search query'), { code: 'gateway/bad-request' });
        }
        const hits = [];
        for (const sess of store.sessions.values()) {
          if (sess.title?.toLowerCase().includes(q)) {
            hits.push({ sessionId: sess.id, snippet: sess.title.slice(0, 240) });
            continue;
          }
          for (const ev of sess.events) {
            if (ev.type === 'user/message' || ev.type === 'assistant/message') {
              const parts = ev.data.message?.content || ev.data.content || [];
              const text = parts.filter((p) => p.type === 'text').map((p) => p.text).join(' ');
              const idx = text.toLowerCase().indexOf(q);
              if (idx >= 0) {
                hits.push({ sessionId: sess.id, snippet: text.slice(Math.max(0, idx - 40), idx + 200) });
                break;
              }
            }
          }
          if (hits.length >= 20) break;
        }
        return { items: hits, hasMore: false };
      }
      case 'session/prompt': {
        const req = args.request || args;
        const requestId = await store.promptSession(req.sessionId, {
          content: req.content,
          text: req.text,
          requestId: req.requestId,
        });
        return { requestId };
      }
      case 'session/cancel': {
        const req = args.request || args;
        return store.cancelSession(req.sessionId);
      }
      case 'session/fork': {
        const req = args.request || args;
        const orig = store.sessions.get(req.sessionId);
        const created = await store.createSession({ cwd: orig?.cwd || store.defaultCwd });
        return { sessionId: created.id };
      }
      case 'session/page': {
        const req = args.request || args;
        const sess = await store.ensureSessionLoaded(req.sessionId);
        const beforeSeq = typeof req.beforeSeq === 'number' ? req.beforeSeq : sess.seq + 1;
        const limit = Math.min(200, Number(req.limit || 50));
        const filtered = sess.events.filter((e) => e.seq < beforeSeq);
        const slice = filtered.slice(-limit);
        return {
          records: slice.map((event) => ({ event })),
          hasMore: filtered.length > slice.length,
        };
      }
      case 'session/attachment': {
        throw Object.assign(new Error('Attachment not cached on bridge'), { code: 'attachment/not-found' });
      }
      case 'session/updateQueue': {
        return { removed: false };
      }
      case 'session/modelCatalog': {
        return ensureCatalogLoaded();
      }
      case 'session/selectModel': {
        const req = args.request || args;
        return store.selectModel(req.sessionId, {
          provider: req.provider,
          model: req.model,
          reasoningEffort: req.reasoningEffort,
        });
      }
      case 'permissionPresets/catalog': {
        return {
          options: [
            { value: 'read-only', name: 'Plan / Read-only', description: 'Plan carefully before making changes' },
            { value: 'workspace-write', name: 'Accept Edits', description: 'Approve workspace file edits automatically' },
            { value: 'default', name: 'Default (Ask)', description: 'Ask before edits and commands' },
            { value: 'auto', name: 'Auto', description: 'Approve edits and safe commands automatically' },
          ],
          defaultOptions: [
            { value: 'read-only', name: 'Plan / Read-only' },
            { value: 'workspace-write', name: 'Accept Edits' },
            { value: 'default', name: 'Default (Ask)' },
          ],
          defaultPreset: store.defaultPreset || 'default',
        };
      }
      case 'commands/execute': {
        const sessionId = args.agentId || args.sessionId;
        const line = String(args.line || '').trim();
        const permMatch = line.match(/^\/permission\s+(\S+)/);
        if (permMatch) {
          const preset = await store.setPermissionPreset(sessionId, permMatch[1]);
          return { commandId: 'permission', result: { kind: 'success', text: `Permission preset set to ${preset}` } };
        }
        if (line === '/compact' || line.startsWith('/compact ')) {
          await store.promptSession(sessionId, { text: '/compact' });
          return { commandId: 'compact', result: { kind: 'success', text: 'Compaction started' } };
        }
        if (line.startsWith('/')) {
          await store.promptSession(sessionId, { text: line });
          return { commandId: line.slice(1).split(/\s+/)[0], result: { kind: 'success', text: 'Sent to Antigravity' } };
        }
        return { commandId: null, result: { kind: 'error', text: 'Unknown command' } };
      }
      case '$events/result': {
        const ok = store.resolveWaterfall(args.eventId, args.outcome);
        return { accepted: ok };
      }
      case 'userQuestions/attachWait':
      case 'userQuestions/answer': {
        return { accepted: true };
      }
      case 'workspace/create': {
        const req = args.request || args;
        const target = resolve(req.path || store.defaultCwd);
        const existed = [...store.workspaces.values()].some((w) => resolve(w.path) === target);
        if (!existsSync(target)) {
          mkdirSync(target, { recursive: true });
        }
        const ws = store._ensureWorkspaceForCwd(target);
        return { workspace: ws, created: !existed };
      }
      case 'workspace/rename': {
        const req = args.request || args;
        const ws = store.workspaces.get(req.workspaceId);
        if (!ws) throw Object.assign(new Error('Workspace not found'), { code: 'workspace/not-found' });
        ws.title = String(req.title || ws.title);
        ws.updatedAt = new Date().toISOString();
        store._persistState();
        store._broadcastWorkspace({ type: 'upsert', workspace: ws });
        return { workspace: ws };
      }
      case 'workspace/delete': {
        const req = args.request || args;
        if (store.workspaces.delete(req.workspaceId)) {
          store.workspaceOrder = store.workspaceOrder.filter((id) => id !== req.workspaceId);
          store._persistState();
          store._broadcastWorkspace({ type: 'remove', workspaceId: req.workspaceId });
        }
        return { deleted: true };
      }
      case 'workspace/insertBefore': {
        const req = args.request || args;
        const moving = req.workspaceId;
        const before = req.beforeWorkspaceId;
        store.workspaceOrder = store.workspaceOrder.filter((id) => id !== moving);
        const idx = before ? store.workspaceOrder.indexOf(before) : -1;
        if (idx >= 0) store.workspaceOrder.splice(idx, 0, moving);
        else store.workspaceOrder.push(moving);
        store._persistState();
        store._broadcastWorkspace({ type: 'order', workspaceIds: store.workspaceOrder });
        return { workspaceIds: store.workspaceOrder };
      }
      case 'workspace/archiveSession': {
        const req = args.request || args;
        if (req.stopActivity) await store.cancelSession(req.sessionId);
        store.archivedSessionIds.add(req.sessionId);
        store._persistState();
        const archivedSessionIds = [...store.archivedSessionIds];
        store._broadcastWorkspace({ type: 'archived', archivedSessionIds });
        return { archivedSessionIds };
      }
      case 'workspace/unarchiveSession': {
        const req = args.request || args;
        store.archivedSessionIds.delete(req.sessionId);
        store._persistState();
        const archivedSessionIds = [...store.archivedSessionIds];
        store._broadcastWorkspace({ type: 'archived', archivedSessionIds });
        return { archivedSessionIds };
      }
      case 'workspace/pinSession': {
        const req = args.request || args;
        store.pinnedSessionIds.add(req.sessionId);
        store._persistState();
        const pinnedSessionIds = [...store.pinnedSessionIds];
        store._broadcastWorkspace({ type: 'pinned', pinnedSessionIds });
        return { pinnedSessionIds };
      }
      case 'workspace/unpinSession': {
        const req = args.request || args;
        store.pinnedSessionIds.delete(req.sessionId);
        store._persistState();
        const pinnedSessionIds = [...store.pinnedSessionIds];
        store._broadcastWorkspace({ type: 'pinned', pinnedSessionIds });
        return { pinnedSessionIds };
      }
      case 'directoryPicker/list': {
        return store.listDirectory(args.path);
      }
      case 'directoryPicker/createDirectory': {
        const dirPath = resolve(args.parentPath || store.defaultCwd, String(args.name || 'new-folder'));
        mkdirSync(dirPath, { recursive: true });
        return { path: dirPath, name: basename(dirPath) };
      }
      case 'workspaceFiles/list': {
        const root = resolve(args.cwd || args.path || store.defaultCwd);
        const entries = readdirSync(root, { withFileTypes: true }).slice(0, 300).map((e) => ({
          name: e.name,
          path: join(root, e.name),
          isDirectory: e.isDirectory(),
        }));
        return { entries };
      }
      case 'workspaceFiles/stat': {
        const target = resolve(args.path || store.defaultCwd);
        if (!existsSync(target)) {
          throw Object.assign(new Error('File not found'), { code: 'workspace-file/not-found' });
        }
        const st = statSync(target);
        return { path: target, size: st.size, mtimeMs: st.mtimeMs, isDirectory: st.isDirectory() };
      }
      case 'workspaceFiles/read':
      case 'workspaceFiles/readBytes': {
        const target = resolve(args.path || '');
        if (!target || !existsSync(target)) {
          throw Object.assign(new Error('File not found'), { code: 'workspace-file/not-found' });
        }
        const buf = readFileSync(target);
        return endpoint === 'workspaceFiles/read'
          ? { path: target, content: buf.toString('utf8') }
          : { path: target, data: buf.toString('base64'), size: buf.length };
      }
      case 'workspaceFiles/changes': {
        return { items: [] };
      }
      case 'fileUploads/upload': {
        const req = args.request || args;
        const buf = Buffer.from(String(req.data || ''), 'base64');
        return store.stageUpload(args.agentId || args.sessionId || 'global', buf, req.name);
      }
      case 'fileReferences/list': {
        const root = resolve(args.cwd || store.defaultCwd);
        const entries = existsSync(root)
          ? readdirSync(root, { withFileTypes: true }).slice(0, 100).map((e) => ({
              path: join(root, e.name),
              name: e.name,
              isDirectory: e.isDirectory(),
            }))
          : [];
        return { items: entries };
      }
      case 'sessionReferenceResolver/candidates': {
        return {
          items: [...store.sessions.values()].map((s) => ({
            sessionId: s.id,
            title: s.title || s.id,
            updatedAt: s.updatedAt,
          })),
        };
      }
      case 'llm/listProviders': {
        return [{ id: 'antigravity', name: 'Antigravity' }];
      }
      case 'llm/listConfigurableProviders': {
        return [];
      }
      case 'llm/discoverModels': {
        return { models: (await ensureCatalogLoaded()).groups?.[0]?.models || [] };
      }
      case 'credentials/describe': {
        const refs = Array.isArray(args.refs) ? args.refs : [];
        const out = {};
        for (const ref of refs) {
          out[ref] = {
            configured: store.credentials.has(ref) || ref === 'ANTIGRAVITY_AUTH' || Boolean(process.env[ref]),
            writable: !process.env[ref],
            source: process.env[ref] ? 'env' : 'file',
          };
        }
        return out;
      }
      case 'credentials/set': {
        if (args.ref && args.value) {
          store.credentials.set(String(args.ref), String(args.value));
          store._persistState();
          store._emitHostEvent({ type: 'emit', event: 'credentials/reference-updated', args: [String(args.ref)] });
        }
        return { ok: true };
      }
      case 'credentials/unset': {
        if (args.ref) {
          store.credentials.delete(String(args.ref));
          store._persistState();
          store._emitHostEvent({ type: 'emit', event: 'credentials/reference-updated', args: [String(args.ref)] });
        }
        return { ok: true };
      }
      case 'settings/describe': {
        return { values: store.settings, schemaVersion: 1 };
      }
      case 'settings/mutate':
      case 'settings/update': {
        if (args.patch && typeof args.patch === 'object') {
          store.settings = { ...store.settings, ...args.patch };
          store._persistState();
        }
        return { values: store.settings };
      }
      case 'pluginManager/listBundles':
      case 'pluginManager/listPlugins':
      case 'pluginManager/registries':
      case 'pluginInventory/list': {
        return { items: [], bundles: [], plugins: [], registries: [] };
      }
      case 'skills/list': {
        return { items: store.listSkills() };
      }
      case 'agentPresets/list': {
        return { items: [] };
      }
      case 'schedule/catalog':
      case 'schedule/history':
      case 'job/list':
      case 'subagentCatalog':
      case 'terminal/list': {
        return { items: [] };
      }
      case 'terminal/shells': {
        return {
          items: [
            { id: 'default', name: process.platform === 'win32' ? 'PowerShell' : 'bash' },
          ],
        };
      }
      case 'terminal/environment': {
        return { home: homedir(), cwd: store.defaultCwd, platform: process.platform };
      }
      default: {
        throw Object.assign(new Error(`Unsupported endpoint: ${endpoint}`), { code: 'gateway/not-found' });
      }
    }
  }

  function handleMuxOpen(endpoint, args, handle) {
    if (endpoint === '$events') {
      const clientId = randomUUID();
      handle.sendItem({
        type: 'ready',
        clientId,
        host: { home: homedir() },
      });
      // Redeliver any active approval waterfall immediately
      for (const pending of store.pendingApprovals.values()) {
        handle.sendItem({
          type: 'waterfall',
          event: 'approval/request',
          eventId: pending.eventId,
          agentId: pending.sessionId || '',
          request: {
            toolName: pending.toolName,
            callId: pending.callId,
            reason: pending.reason,
            displayReason: { en: pending.reason, zh: pending.reason },
          },
        });
      }
      const unsub = store.onHostEvent((frame) => handle.sendItem(frame));
      handle.close = unsub;
      return;
    }

    if (endpoint === 'session/follow') {
      const req = args.request || args;
      return store.subscribeSessionFollow(req.sessionId, args, handle);
    }

    if (endpoint === 'workspace/follow') {
      return store.subscribeWorkspaces(handle);
    }

    if (endpoint === 'session/control') {
      return store.subscribeSessionControl(handle);
    }

    if (endpoint === 'job/follow' || endpoint === 'terminal/follow') {
      handle.sendItem({ type: 'baseline', items: [] });
      handle.close = () => {};
      return;
    }

    handle.error('gateway/not-found', `Unknown stream endpoint: ${endpoint}`);
  }

  const server = http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
    const pathname = reqUrl.pathname;

    // CORS / Origin defense for browser requests
    if (req.method !== 'GET' && req.method !== 'HEAD' && originForbidden(req)) {
      sendJson(res, 403, { ok: false, error: { code: 'gateway/origin-forbidden', message: 'Cross-origin request forbidden' } });
      return;
    }

    // Login redirect: GET /?token=... -> 303 ./ with dsh-auth-* cookie
    if (pathname === '/' && req.method === 'GET' && reqUrl.searchParams.has('token')) {
      const supplied = reqUrl.searchParams.get('token') || '';
      if (!safeEqualText(supplied, token)) {
        res.writeHead(401, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Unauthorized');
        return;
      }
      const authority = req.headers.host || '127.0.0.1';
      res.writeHead(303, {
        Location: './',
        'Set-Cookie': issueCookie(authority),
        'Cache-Control': 'no-store',
      });
      res.end();
      return;
    }

    if (!isAuthenticated(req, reqUrl)) {
      res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: { code: 'auth/unauthorized', message: 'Valid token or auth cookie required' } }));
      return;
    }

    // Web Console landing page
    if (pathname === '/' && req.method === 'GET') {
      const bootJson = JSON.stringify({
        rev: 'agy-go-0.1.0',
        release: { version: '0.2.2-alpha.2' },
        engine: 'antigravity-acp',
      });
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(webConsoleHtml(bootJson));
      return;
    }

    // /dsh-go/v1/* bridge compatibility routes
    if (pathname === '/dsh-go/v1/capabilities' && req.method === 'GET') {
      sendJson(res, 200, {
        v: 1,
        bridge: BRIDGE_VERSION,
        capabilities: ['inventory', 'native-ui', 'native-stream', 'session-deletion'],
      });
      return;
    }

    if (pathname === '/dsh-go/v1/inventory' && req.method === 'GET') {
      sendJson(res, 200, {
        v: 1,
        bridge: BRIDGE_VERSION,
        release: { version: '0.2.2-alpha.2' },
        bootRev: 'agy-go-0.1.0',
        currentRev: 'agy-go-0.1.0',
        packages: [],
        slots: null,
        occupancy: null,
        routeGuard: true,
        routeGuardMode: 'bridge',
      });
      return;
    }

    if (pathname === '/dsh-go/v1/runtime-capabilities' && req.method === 'GET') {
      sendJson(res, 200, {
        v: 1,
        os: process.platform,
        arch: process.arch,
        shell: { kind: 'system', commands: [], pty: 'supported' },
        plugins: { bundled: 'unsupported', marketInstall: 'unsupported' },
      });
      return;
    }

    if (pathname === '/dsh-go/v1/contributions' && req.method === 'GET') {
      sendJson(res, 200, { v: 1, contributions: [] });
      return;
    }

    if (pathname === '/dsh-go/v1/views' && req.method === 'GET') {
      sendJson(res, 200, { v: 1, views: [] });
      return;
    }

    if (pathname === '/dsh-go/v1/sessions/deletion' && req.method === 'GET') {
      sendJson(res, 200, { version: 1, supported: true });
      return;
    }

    if (pathname === '/dsh-go/v1/sessions/delete' && req.method === 'POST') {
      try {
        const body = await readJsonBody(req);
        const result = await store.deleteSession(String(body.sessionId || ''));
        sendJson(res, 200, result);
      } catch (err) {
        sendJson(res, 400, { deleted: false, error: err?.message || String(err) });
      }
      return;
    }

    if (pathname === '/dsh-go/v1/usage' && req.method === 'GET') {
      let totalTokens = 0;
      for (const s of store.sessions.values()) totalTokens += Number(s.tokenUsage?.totalTokens || 0);
      sendJson(res, 200, { v: 1, totalTokens, sessions: store.sessions.size });
      return;
    }

    if (pathname === '/dsh-go/v1/speech/capabilities' && req.method === 'GET') {
      sendJson(res, 200, { v: 1, supported: false });
      return;
    }

    if (pathname.startsWith('/dsh-go/v1/')) {
      sendJson(res, 200, { v: 1, ok: false, error: { code: 'not-supported', message: `Unsupported route: ${pathname}` } });
      return;
    }

    // Raw binary file upload
    if (pathname === '/api/session/uploadFileBinary' && req.method === 'POST') {
      try {
        const sid = reqUrl.searchParams.get('sessionId') || 'global';
        const name = reqUrl.searchParams.get('name') || 'upload.bin';
        const buf = await readBody(req);
        const value = store.stageUpload(sid, buf, name);
        sendJson(res, 200, { ok: true, value });
      } catch (err) {
        sendJson(res, err?.statusCode || 500, {
          ok: false,
          error: { code: 'gateway/upload-failed', message: err?.message || String(err), details: {} },
        });
      }
      return;
    }

    // Standard Typert Remote unary RPC: POST /api/<endpoint>
    if (pathname.startsWith('/api/') && req.method === 'POST') {
      const endpoint = decodeURIComponent(pathname.slice('/api/'.length));
      let env;
      try {
        env = await readJsonBody(req);
      } catch (err) {
        sendJson(res, 400, {
          type: 'server-response',
          rpcId: '',
          result: { ok: false, error: { code: 'gateway/bad-request', message: err?.message || 'Invalid JSON', details: {} } },
        });
        return;
      }

      const rpcId = String(env.rpcId || '');
      const method = String(env.method || endpoint);
      const args = (env.payload && typeof env.payload === 'object' && env.payload.args) || {};

      try {
        const value = await handleRpcMethod(method, args);
        sendJson(res, 200, {
          type: 'server-response',
          rpcId,
          result: value === undefined ? { ok: true } : { ok: true, value },
        });
      } catch (err) {
        sendJson(res, 200, {
          type: 'server-response',
          rpcId,
          result: {
            ok: false,
            error: {
              code: String(err?.code || 'gateway/internal'),
              message: err?.message || String(err),
              details: err?.details || {},
            },
          },
        });
      }
      return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: false, error: { code: 'not-found', message: `Not found: ${pathname}` } }));
  });

  server.on('upgrade', (req, socket, head) => {
    const reqUrl = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
    if (!isAuthenticated(req, reqUrl)) {
      socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
      return;
    }

    if (reqUrl.pathname === '/api/remote.mux') {
      const ws = upgradeToWebSocket(req, socket, head, { pingIntervalMs: 2000 });
      if (!ws) return;
      new MuxSession(ws, handleMuxOpen);
      return;
    }

    if (reqUrl.pathname === '/dsh-go/v1/stream') {
      const ws = upgradeToWebSocket(req, socket, head, { pingIntervalMs: 5000 });
      if (!ws) return;
      ws.sendJson({ type: 'hello', v: 1, bridge: BRIDGE_VERSION });
      return;
    }

    socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
  });

  return { server, store, acp, token };
}

export async function startBridgeServer(options = {}) {
  const { server, store, acp, token } = createBridgeApp(options);
  const host = options.host || '127.0.0.1';
  const port = options.port ?? 3080;

  await new Promise((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(port, host, () => {
      server.removeListener('error', rejectListen);
      resolveListen();
    });
  });

  const addr = server.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : port;

  return {
    server,
    store,
    acp,
    token,
    host,
    port: actualPort,
    async close() {
      acp.close();
      await new Promise((resolveClose) => {
        server.close(() => resolveClose());
        if (typeof server.closeAllConnections === 'function') {
          server.closeAllConnections();
        }
      });
    },
  };
}
