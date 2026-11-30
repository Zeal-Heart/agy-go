import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { randomBytes, randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveAgyBinary } from '../lib/acp-client.mjs';
import { startBridgeServer } from '../lib/http-gateway.mjs';

function encodeClientWsFrame(text) {
  const payload = Buffer.from(text, 'utf8');
  const mask = randomBytes(4);
  let header;
  if (payload.length < 126) {
    header = Buffer.allocUnsafe(2);
    header[0] = 0x81;
    header[1] = 0x80 | payload.length;
  } else if (payload.length < 65536) {
    header = Buffer.allocUnsafe(4);
    header[0] = 0x81;
    header[1] = 0x80 | 126;
    header.writeUInt16BE(payload.length, 2);
  } else {
    header = Buffer.allocUnsafe(10);
    header[0] = 0x81;
    header[1] = 0x80 | 127;
    header.writeBigUInt64BE(BigInt(payload.length), 2);
  }
  const masked = Buffer.allocUnsafe(payload.length);
  for (let i = 0; i < payload.length; i++) masked[i] = payload[i] ^ mask[i & 3];
  return Buffer.concat([header, mask, masked]);
}

function connectWs(port, cookie) {
  return new Promise((resolve, reject) => {
    const sock = net.connect(port, '127.0.0.1');
    const key = randomBytes(16).toString('base64');
    let rawBuf = Buffer.alloc(0);
    let upgraded = false;
    const queue = [];
    const waiters = [];

    function push(msg) {
      if (waiters.length) waiters.shift()(msg);
      else queue.push(msg);
    }

    function drain() {
      while (rawBuf.length >= 2) {
        const op = rawBuf[0] & 0x0f;
        let len = rawBuf[1] & 0x7f;
        let off = 2;
        if (len === 126) {
          if (rawBuf.length < 4) return;
          len = rawBuf.readUInt16BE(2);
          off = 4;
        } else if (len === 127) {
          if (rawBuf.length < 10) return;
          len = Number(rawBuf.readBigUInt64BE(2));
          off = 10;
        }
        if (rawBuf.length < off + len) return;
        const payload = rawBuf.subarray(off, off + len);
        rawBuf = rawBuf.subarray(off + len);
        if (op === 0x9) {
          sock.write(Buffer.concat([Buffer.from([0x8a, 0x80 | payload.length, 0, 0, 0, 0]), payload]));
          continue;
        }
        if (op === 0x1) push(JSON.parse(payload.toString('utf8')));
      }
    }

    sock.on('connect', () => {
      sock.write(
        [
          'GET /api/remote.mux HTTP/1.1',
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
        const idx = rawBuf.indexOf('\r\n\r\n');
        if (idx === -1) return;
        upgraded = true;
        rawBuf = rawBuf.subarray(idx + 4);
        drain();
        resolve({
          send: (o) => sock.write(encodeClientWsFrame(JSON.stringify(o))),
          next: (ms = 25000) =>
            queue.length
              ? Promise.resolve(queue.shift())
              : new Promise((res, rej) => {
                  const t = setTimeout(() => rej(new Error('WS timeout waiting for live frame')), ms);
                  t.unref();
                  waiters.push((m) => {
                    clearTimeout(t);
                    res(m);
                  });
                }),
          close: () => sock.destroy(),
        });
      } else {
        drain();
      }
    });
    sock.on('error', reject);
  });
}

const agyBin = resolveAgyBinary();

test(
  'live agy acp --stdio end-to-end turn through agy-dsh-bridge',
  { skip: !existsSync(agyBin) ? `agy binary not found (${agyBin})` : false, timeout: 45000 },
  async () => {
    const stateDir = mkdtempSync(join(tmpdir(), 'agy-live-test-'));
    const token = 'live-token-' + randomUUID();
    const srv = await startBridgeServer({
      host: '127.0.0.1',
      port: 0,
      token,
      cwd: process.cwd(),
      stateDir,
      agyBin,
    });

    try {
      const base = `http://127.0.0.1:${srv.port}`;
      const login = await fetch(`${base}/?token=${token}`, { redirect: 'manual' });
      assert.equal(login.status, 303);
      const cookie = login.headers.get('set-cookie').split(';')[0];

      async function rpc(method, args = {}) {
        const rpcId = randomUUID();
        const res = await fetch(`${base}/api/${method}`, {
          method: 'POST',
          headers: { Cookie: cookie, 'Content-Type': 'application/json' },
          body: JSON.stringify({ type: 'client-request', rpcId, method, payload: { args } }),
        });
        assert.equal(res.status, 200);
        const body = await res.json();
        assert.equal(body.result.ok, true, `${method}: ${JSON.stringify(body)}`);
        return body.result.value;
      }

      const catalog = await rpc('session/modelCatalog');
      assert.ok(catalog.groups[0].models.length > 0, 'Expected at least 1 Antigravity model');

      const { sessionId } = await rpc('session/create', { request: {} });
      assert.ok(sessionId);

      const ws = await connectWs(srv.port, cookie);
      ws.send({ type: 'open', streamId: 'ev', endpoint: '$events', payload: { args: {} } });
      const ready = await ws.next();
      assert.equal(ready.value.type, 'ready');

      ws.send({
        type: 'open',
        streamId: 'sf',
        endpoint: 'session/follow',
        payload: { args: { request: { sessionId, assistantStream: true } } },
      });
      const snap = await ws.next();
      assert.equal(snap.value.type, 'snapshot');

      await rpc('session/prompt', {
        request: {
          requestId: randomUUID(),
          sessionId,
          mode: 'queue',
          content: [{ type: 'text', text: 'Reply with exactly: LIVE_OK' }],
        },
      });

      let streamedText = '';
      let durableAssistantText = '';
      let turnEnded = false;

      while (!turnEnded) {
        const f = await ws.next(30000);
        if (f.streamId !== 'sf') continue;
        if (f.value.type === 'assistant-stream' && f.value.frame.type === 'chunk') {
          if (f.value.frame.chunk.type === 'text-delta') {
            streamedText += f.value.frame.chunk.text;
          }
        } else if (f.value.type === 'event') {
          const ev = f.value.event;
          if (ev.type === 'assistant/message') {
            durableAssistantText += (ev.data.message?.content || [])
              .filter((p) => p.type === 'text')
              .map((p) => p.text)
              .join('');
          } else if (ev.type === 'turn/end') {
            assert.equal(ev.data.reason.kind, 'completed');
            turnEnded = true;
          }
        }
      }

      assert.ok(streamedText.includes('LIVE_OK') || durableAssistantText.includes('LIVE_OK'), `Unexpected output: ${durableAssistantText}`);

      await fetch(`${base}/dsh-go/v1/sessions/delete`, {
        method: 'POST',
        headers: { Cookie: cookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId }),
      });
      ws.close();
    } finally {
      await srv.close();
      rmSync(stateDir, { recursive: true, force: true });
    }
  },
);
