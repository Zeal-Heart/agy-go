import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startBridgeServer, authCookieName } from '../lib/http-gateway.mjs';

function encodeClientWsFrame(text) {
  const payload = Buffer.from(text, 'utf8');
  const mask = randomBytes(4);
  let header;
  if (payload.length < 126) {
    header = Buffer.allocUnsafe(2);
    header[0] = 0x81;
    header[1] = 0x80 | payload.length;
  } else {
    header = Buffer.allocUnsafe(4);
    header[0] = 0x81;
    header[1] = 0x80 | 126;
    header.writeUInt16BE(payload.length, 2);
  }
  const masked = Buffer.allocUnsafe(payload.length);
  for (let i = 0; i < payload.length; i++) masked[i] = payload[i] ^ mask[i & 3];
  return Buffer.concat([header, mask, masked]);
}

function connectWs({ port, path, cookie, timeoutMs = 15000 }) {
  return new Promise((resolve, reject) => {
    const sock = net.connect(port, '127.0.0.1');
    const key = randomBytes(16).toString('base64');
    let rawBuf = Buffer.alloc(0);
    let upgraded = false;
    const frames = [];
    const waiters = [];

    const timer = setTimeout(() => {
      sock.destroy();
      reject(new Error('WS timeout'));
    }, timeoutMs);
    timer.unref();

    function dispatchFrame(msg) {
      if (waiters.length > 0) {
        const w = waiters.shift();
        w(msg);
      } else {
        frames.push(msg);
      }
    }

    function drainWs() {
      while (rawBuf.length >= 2) {
        const b0 = rawBuf[0];
        const b1 = rawBuf[1];
        const opcode = b0 & 0x0f;
        let len = b1 & 0x7f;
        let offset = 2;
        if (len === 126) {
          if (rawBuf.length < 4) return;
          len = rawBuf.readUInt16BE(2);
          offset = 4;
        } else if (len === 127) {
          if (rawBuf.length < 10) return;
          len = Number(rawBuf.readBigUInt64BE(2));
          offset = 10;
        }
        if (rawBuf.length < offset + len) return;
        const payload = rawBuf.subarray(offset, offset + len);
        rawBuf = rawBuf.subarray(offset + len);
        if (opcode === 0x9) {
          // Pong client reply
          const h = Buffer.from([0x8a, 0x80 | payload.length, 0, 0, 0, 0]);
          sock.write(Buffer.concat([h, payload]));
          continue;
        }
        if (opcode === 0x1) {
          dispatchFrame(JSON.parse(payload.toString('utf8')));
        }
      }
    }

    sock.on('connect', () => {
      sock.write(
        [
          `GET ${path} HTTP/1.1`,
          `Host: 127.0.0.1:${port}`,
          'Upgrade: websocket',
          'Connection: Upgrade',
          `Sec-WebSocket-Key: ${key}`,
          'Sec-WebSocket-Version: 13',
          `Cookie: ${cookie}`,
          '',
          '',
        ].join('\r\n'),
      );
    });

    sock.on('data', (chunk) => {
      rawBuf = Buffer.concat([rawBuf, chunk]);
      if (!upgraded) {
        const end = rawBuf.indexOf('\r\n\r\n');
        if (end === -1) return;
        const head = rawBuf.subarray(0, end).toString('utf8');
        if (!head.startsWith('HTTP/1.1 101')) {
          reject(new Error(`WS handshake failed: ${head.split('\r\n')[0]}`));
          sock.destroy();
          return;
        }
        upgraded = true;
        rawBuf = rawBuf.subarray(end + 4);
        drainWs();
        resolve({
          send(obj) {
            sock.write(encodeClientWsFrame(JSON.stringify(obj)));
          },
          next(deadlineMs = 10000) {
            if (frames.length > 0) return Promise.resolve(frames.shift());
            return new Promise((resNext, rejNext) => {
              const t = setTimeout(() => rejNext(new Error('WS next() timed out')), deadlineMs);
              t.unref();
              waiters.push((m) => {
                clearTimeout(t);
                resNext(m);
              });
            });
          },
          close() {
            clearTimeout(timer);
            sock.destroy();
          },
        });
      } else {
        drainWs();
      }
    });

    sock.on('error', reject);
  });
}

function createFakeAcpFactory(onBehavior) {
  return async () => {
    const msgListeners = [];
    const closeListeners = [];
    const emit = (msg) => {
      for (const fn of msgListeners) fn(msg);
    };
    const api = {
      emit,
      pendingServerRequests: new Map(),
      requestServer(method, params) {
        const id = `srv-${randomUUID().slice(0, 8)}`;
        return new Promise((resolve) => {
          api.pendingServerRequests.set(id, resolve);
          emit({ jsonrpc: '2.0', id, method, params });
        });
      },
    };
    return {
      async write(obj) {
        if (obj.id !== undefined && obj.method === undefined) {
          const resolveSrv = api.pendingServerRequests.get(obj.id);
          if (resolveSrv) {
            api.pendingServerRequests.delete(obj.id);
            resolveSrv(obj.result);
          }
          return;
        }
        if (obj.method === 'initialize') {
          emit({
            jsonrpc: '2.0',
            id: obj.id,
            result: { protocolVersion: 1, agentCapabilities: { loadSession: true } },
          });
        } else if (onBehavior) {
          await onBehavior(obj, api);
        }
      },
      onMessage(fn) {
        msgListeners.push(fn);
      },
      onClose(fn) {
        closeListeners.push(fn);
      },
      close() {
        for (const fn of closeListeners) fn(0, null);
      },
    };
  };
}

test('agy-dsh-bridge enforces auth cookie, Origin fence, RPC envelopes, and mux streaming + approval waterfall', async () => {
  const stateDir = mkdtempSync(join(tmpdir(), 'agy-bridge-test-'));
  const token = 'test-secret-token-12345';
  const sid = 'sess-unit-1';

  const srv = await startBridgeServer({
    host: '127.0.0.1',
    port: 0,
    token,
    cwd: stateDir,
    stateDir,
    transportFactory: createFakeAcpFactory(async (msg, api) => {
      if (msg.method === 'session/list') {
        api.emit({ jsonrpc: '2.0', id: msg.id, result: { sessions: [] } });
      } else if (msg.method === 'session/new') {
        api.emit({
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            sessionId: sid,
            models: { availableModels: [{ modelId: 'gemini-4-neon-high', name: 'Gemini 4 Neon (High)' }] },
            modes: { currentModeId: 'default', availableModes: [{ id: 'default', name: 'Default' }, { id: 'auto', name: 'Auto' }] },
            configOptions: [
              { id: 'model', category: 'model', currentValue: 'gemini-4-neon', options: [{ value: 'gemini-4-neon', name: 'Gemini 4 Neon' }] },
              { id: 'thought_level', category: 'thought_level', currentValue: 'high', options: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }] },
            ],
          },
        });
      } else if (msg.method === 'session/set_config_option') {
        api.emit({ jsonrpc: '2.0', id: msg.id, result: {} });
      } else if (msg.method === 'session/close') {
        api.emit({ jsonrpc: '2.0', id: msg.id, result: {} });
      } else if (msg.method === 'session/prompt') {
        setTimeout(async () => {
          api.emit({
            jsonrpc: '2.0',
            method: 'session/update',
            params: { sessionId: sid, update: { sessionUpdate: 'session_info_update', title: 'Unit Turn' } },
          });
          api.emit({
            jsonrpc: '2.0',
            method: 'session/update',
            params: { sessionId: sid, update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Planning step...' } } },
          });
          const callId = 'call-perm-1';
          api.emit({
            jsonrpc: '2.0',
            method: 'session/update',
            params: {
              sessionId: sid,
              update: { sessionUpdate: 'tool_call', toolCallId: callId, name: 'read_file', args: { Path: 'a.txt' }, status: 'in_progress' },
            },
          });
          const perm = await api.requestServer('session/request_permission', {
            sessionId: sid,
            toolCall: { toolCallId: callId, name: 'read_file', title: 'Read a.txt' },
            options: [{ optionId: 'allow_once', kind: 'allow_once', name: 'Allow once' }, { optionId: 'reject', kind: 'reject_once', name: 'Deny' }],
          });
          assert.equal(perm?.outcome?.outcome, 'selected');
          assert.equal(perm?.outcome?.optionId, 'allow_once');
          api.emit({
            jsonrpc: '2.0',
            method: 'session/update',
            params: {
              sessionId: sid,
              update: { sessionUpdate: 'tool_call_update', toolCallId: callId, status: 'completed', content: [{ type: 'content', content: { type: 'text', text: 'FILE_BODY' } }] },
            },
          });
          api.emit({
            jsonrpc: '2.0',
            method: 'session/update',
            params: { sessionId: sid, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Answer OK' } } },
          });
          api.emit({
            jsonrpc: '2.0',
            id: msg.id,
            result: { stopReason: 'end_turn', usage: { inputTokens: 12, outputTokens: 8, cachedReadTokens: 0 } },
          });
        }, 20);
      }
    }),
  });

  try {
    const base = `http://127.0.0.1:${srv.port}`;

    // 1. Unauthenticated access rejected with 401
    const unauth = await fetch(`${base}/api/session/list`, { method: 'POST', body: '{}' });
    assert.equal(unauth.status, 401);

    // 2. GET /?token=... returns 303 + dsh-auth-<base64url(sha256(authority))> cookie
    const loginRes = await fetch(`${base}/?token=${token}`, { redirect: 'manual' });
    assert.equal(loginRes.status, 303);
    assert.equal(loginRes.headers.get('location'), './');
    const setCookie = loginRes.headers.get('set-cookie');
    assert.ok(setCookie);
    const expectedCookieName = authCookieName(`127.0.0.1:${srv.port}`);
    assert.ok(setCookie.startsWith(expectedCookieName + '='), `got cookie ${setCookie}`);
    const cookiePair = setCookie.split(';')[0];

    // 3. Origin mismatch rejected with 403
    const originBad = await fetch(`${base}/api/session/list`, {
      method: 'POST',
      headers: { Cookie: cookiePair, Origin: 'https://evil.example' },
      body: '{}',
    });
    assert.equal(originBad.status, 403);

    // 4. GET / serves __DSH_BOOT__ HTML
    const homeRes = await fetch(`${base}/`, { headers: { Cookie: cookiePair } });
    assert.equal(homeRes.status, 200);
    const html = await homeRes.text();
    assert.ok(html.includes('globalThis["__DSH_BOOT__"]'));

    // 5. Unary RPC helper
    async function rpc(method, args = {}) {
      const rpcId = randomUUID();
      const res = await fetch(`${base}/api/${method}`, {
        method: 'POST',
        headers: { Cookie: cookiePair, 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: 'client-request', rpcId, method, payload: { args } }),
      });
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.equal(body.type, 'server-response');
      assert.equal(body.rpcId, rpcId);
      assert.equal(body.result.ok, true, `${method} failed: ${JSON.stringify(body.result)}`);
      return body.result.value;
    }

    const caps = await (await fetch(`${base}/dsh-go/v1/capabilities`, { headers: { Cookie: cookiePair } })).json();
    assert.ok(caps.capabilities.includes('session-deletion'));

    const catalog = await rpc('session/modelCatalog');
    assert.equal(catalog.groups[0].id, 'antigravity');

    const created = await rpc('session/create', { request: {} });
    assert.equal(created.sessionId, sid);

    await rpc('session/selectModel', {
      request: { sessionId: sid, provider: 'antigravity', model: 'gemini-4-neon', reasoningEffort: 'low' },
    });

    // 6. WebSocket mux: $events + session/follow + prompt + approval waterfall + cancel + turn/end
    const ws = await connectWs({ port: srv.port, path: '/api/remote.mux', cookie: cookiePair });
    ws.send({ type: 'open', streamId: 'ev', endpoint: '$events', payload: { args: {} } });
    const readyFrame = await ws.next();
    assert.equal(readyFrame.streamId, 'ev');
    assert.equal(readyFrame.value.type, 'ready');
    const clientId = readyFrame.value.clientId;
    assert.ok(readyFrame.value.host.home);

    ws.send({ type: 'open', streamId: 'sf', endpoint: 'session/follow', payload: { args: { request: { sessionId: sid, assistantStream: true } } } });
    const snapFrame = await ws.next();
    assert.equal(snapFrame.streamId, 'sf');
    assert.equal(snapFrame.value.type, 'snapshot');
    assert.equal(snapFrame.value.header.version, 4);

    // Send prompt
    const promptReqId = randomUUID();
    await rpc('session/prompt', {
      request: { requestId: promptReqId, sessionId: sid, mode: 'queue', content: [{ type: 'text', text: 'Read a.txt' }] },
    });

    let lastSeq = snapFrame.value.cursor;
    let lastRev = snapFrame.value.assistantStream.revision;
    const seenTypes = [];
    let turnEnded = false;
    let approvalResolved = false;

    while (!turnEnded) {
      const f = await ws.next();
      if (f.streamId === 'ev' && f.value.type === 'waterfall' && f.value.event === 'approval/request') {
        assert.ok(!approvalResolved);
        await rpc('$events/result', {
          clientId,
          eventId: f.value.eventId,
          outcome: { kind: 'result', value: 'allowed-once' },
        });
        approvalResolved = true;
      } else if (f.streamId === 'sf') {
        if (f.value.type === 'event') {
          const ev = f.value.event;
          assert.equal(ev.seq, lastSeq + 1, `non-contiguous seq: ${ev.seq} after ${lastSeq}`);
          lastSeq = ev.seq;
          seenTypes.push(ev.type);
          if (ev.type === 'turn/end') {
            assert.equal(ev.data.reason.kind, 'completed');
            turnEnded = true;
          }
        } else if (f.value.type === 'assistant-stream') {
          const frame = f.value.frame;
          assert.equal(frame.revision, lastRev + 1, `non-contiguous revision: ${frame.revision} after ${lastRev}`);
          lastRev = frame.revision;
          if (frame.type === 'chunk') {
            assert.ok(Number.isInteger(frame.index), `frame.index is not integer: ${JSON.stringify(frame)}`);
            if (frame.chunk.type !== 'usage' && frame.chunk.type !== 'finish') {
              assert.ok(Number.isInteger(frame.chunk.index), `chunk.index is not integer: ${JSON.stringify(frame.chunk)}`);
            }
          }
        }
      }
    }

    assert.ok(approvalResolved);
    assert.ok(seenTypes.includes('user/message'));
    assert.ok(seenTypes.includes('approval/asked'));
    assert.ok(seenTypes.includes('approval/decided'));
    assert.ok(seenTypes.includes('tool/call'));
    assert.ok(seenTypes.includes('tool/result'));
    assert.ok(seenTypes.includes('assistant/message'));

    // Delete session via /dsh-go/v1/sessions/delete
    const delRes = await (
      await fetch(`${base}/dsh-go/v1/sessions/delete`, {
        method: 'POST',
        headers: { Cookie: cookiePair, 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: sid }),
      })
    ).json();
    assert.equal(delRes.deleted, true);

    ws.close();
  } finally {
    await srv.close();
    rmSync(stateDir, { recursive: true, force: true });
  }
});
