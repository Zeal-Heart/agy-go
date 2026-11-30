// Minimal zero-dependency RFC 6455 WebSocket server + /api/remote.mux multiplexer.
import { createHash } from 'node:crypto';

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

export function computeAcceptKey(key) {
  return createHash('sha1').update(String(key).trim() + WS_GUID).digest('base64');
}

export function encodeWsFrame(opcode, payload = Buffer.alloc(0)) {
  const data = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload), 'utf8');
  const len = data.length;
  let header;
  if (len < 126) {
    header = Buffer.allocUnsafe(2);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.allocUnsafe(4);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.allocUnsafe(10);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, data]);
}

export class WebSocketConnection {
  constructor(socket, { pingIntervalMs = 2000, maxFrameBytes = 16 * 1024 * 1024 } = {}) {
    this.socket = socket;
    this.maxFrameBytes = maxFrameBytes;
    this.closed = false;
    this._buffer = Buffer.alloc(0);
    this._fragOpcode = null;
    this._fragChunks = [];
    this._fragBytes = 0;
    this._handlers = { message: [], close: [], error: [] };

    if (typeof socket.setNoDelay === 'function') socket.setNoDelay(true);

    socket.on('data', (chunk) => this._onData(chunk));
    socket.on('error', (err) => this._emit('error', err));
    socket.on('close', () => this._handleClose());

    if (pingIntervalMs > 0) {
      this._pingTimer = setInterval(() => {
        if (!this.closed && !this.socket.destroyed) {
          this.ping();
        }
      }, pingIntervalMs);
      if (typeof this._pingTimer.unref === 'function') this._pingTimer.unref();
    } else {
      this._pingTimer = null;
    }
  }

  on(event, fn) {
    if (this._handlers[event]) this._handlers[event].push(fn);
    return this;
  }

  _emit(event, ...args) {
    for (const fn of this._handlers[event] || []) {
      try {
        fn(...args);
      } catch {
        // Keep socket loop intact even if a listener fails.
      }
    }
  }

  sendText(text) {
    if (this.closed || this.socket.destroyed) return false;
    try {
      return this.socket.write(encodeWsFrame(0x1, Buffer.from(String(text), 'utf8')));
    } catch {
      return false;
    }
  }

  sendJson(value) {
    return this.sendText(JSON.stringify(value));
  }

  ping(payload = Buffer.alloc(0)) {
    if (this.closed || this.socket.destroyed) return false;
    try {
      return this.socket.write(encodeWsFrame(0x9, payload));
    } catch {
      return false;
    }
  }

  close(code = 1000, reason = '') {
    if (this.closed) return;
    this.closed = true;
    if (this._pingTimer) clearInterval(this._pingTimer);
    try {
      if (!this.socket.destroyed) {
        const reasonBuf = Buffer.from(reason, 'utf8');
        const payload = Buffer.allocUnsafe(2 + reasonBuf.length);
        payload.writeUInt16BE(code, 0);
        reasonBuf.copy(payload, 2);
        this.socket.end(encodeWsFrame(0x8, payload));
      }
    } catch {
      try {
        this.socket.destroy();
      } catch {
        // ignore
      }
    }
    this._emit('close');
  }

  _handleClose() {
    if (this.closed) return;
    this.closed = true;
    if (this._pingTimer) clearInterval(this._pingTimer);
    this._emit('close');
  }

  _onData(chunk) {
    if (this.closed) return;
    this._buffer = this._buffer.length ? Buffer.concat([this._buffer, chunk]) : chunk;

    while (this._buffer.length >= 2) {
      const b0 = this._buffer[0];
      const b1 = this._buffer[1];
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let length = b1 & 0x7f;
      let offset = 2;

      if (length === 126) {
        if (this._buffer.length < 4) return;
        length = this._buffer.readUInt16BE(2);
        offset = 4;
      } else if (length === 127) {
        if (this._buffer.length < 10) return;
        const bigLen = this._buffer.readBigUInt64BE(2);
        if (bigLen > BigInt(this.maxFrameBytes)) {
          this.close(1009, 'frame too large');
          return;
        }
        length = Number(bigLen);
        offset = 10;
      }

      if (length > this.maxFrameBytes) {
        this.close(1009, 'frame too large');
        return;
      }

      const maskLen = masked ? 4 : 0;
      const totalLen = offset + maskLen + length;
      if (this._buffer.length < totalLen) return;

      let payload = this._buffer.subarray(offset + maskLen, totalLen);
      if (masked) {
        const mask = this._buffer.subarray(offset, offset + 4);
        const unmasked = Buffer.allocUnsafe(length);
        for (let i = 0; i < length; i++) {
          unmasked[i] = payload[i] ^ mask[i & 3];
        }
        payload = unmasked;
      }

      this._buffer = this._buffer.subarray(totalLen);

      if (opcode === 0x8) {
        this.close(1000, '');
        return;
      }
      if (opcode === 0x9) {
        if (!this.closed && !this.socket.destroyed) {
          this.socket.write(encodeWsFrame(0xa, payload));
        }
        continue;
      }
      if (opcode === 0xa) {
        continue;
      }

      if (opcode === 0x1 || opcode === 0x2) {
        if (fin) {
          this._emit('message', opcode === 0x1 ? payload.toString('utf8') : payload, opcode);
        } else {
          this._fragOpcode = opcode;
          this._fragChunks = [payload];
          this._fragBytes = payload.length;
        }
      } else if (opcode === 0x0) {
        if (this._fragOpcode === null) {
          this.close(1002, 'unexpected continuation');
          return;
        }
        this._fragBytes += payload.length;
        if (this._fragBytes > this.maxFrameBytes) {
          this.close(1009, 'message too large');
          return;
        }
        this._fragChunks.push(payload);
        if (fin) {
          const full = Buffer.concat(this._fragChunks);
          const op = this._fragOpcode;
          this._fragOpcode = null;
          this._fragChunks = [];
          this._fragBytes = 0;
          this._emit('message', op === 0x1 ? full.toString('utf8') : full, op);
        }
      }
    }
  }
}

export function upgradeToWebSocket(req, socket, head, options = {}) {
  const key = req.headers['sec-websocket-key'];
  const upgrade = String(req.headers.upgrade || '').toLowerCase();
  if (!key || upgrade !== 'websocket') {
    socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
    return null;
  }

  const accept = computeAcceptKey(key);
  const lines = [
    'HTTP/1.1 101 Switching Protocols',
    'Upgrade: websocket',
    'Connection: Upgrade',
    `Sec-WebSocket-Accept: ${accept}`,
    '',
    '',
  ];
  socket.write(lines.join('\r\n'));

  const ws = new WebSocketConnection(socket, options);
  if (head && head.length > 0) {
    ws._onData(head);
  }
  return ws;
}

export class MuxSession {
  constructor(ws, onOpenStream) {
    this.ws = ws;
    this.onOpenStream = onOpenStream;
    this.streams = new Map();

    ws.on('message', (data) => {
      if (typeof data !== 'string') return;
      let frame;
      try {
        frame = JSON.parse(data);
      } catch {
        return;
      }
      if (!frame || typeof frame !== 'object') return;
      this._handleFrame(frame);
    });

    ws.on('close', () => {
      for (const [, entry] of this.streams) {
        try {
          entry.close?.();
        } catch {
          // ignore
        }
      }
      this.streams.clear();
    });
  }

  sendItem(streamId, value) {
    return this.ws.sendJson({ type: 'item', streamId, value });
  }

  sendEnd(streamId) {
    this.streams.delete(streamId);
    return this.ws.sendJson({ type: 'end', streamId });
  }

  sendError(streamId, code, message, details = {}) {
    this.streams.delete(streamId);
    return this.ws.sendJson({
      type: 'error',
      streamId,
      error: { code: String(code || 'gateway/internal'), message: String(message || 'Stream error'), details },
    });
  }

  _handleFrame(frame) {
    const streamId = typeof frame.streamId === 'string' ? frame.streamId : '';
    if (!streamId) return;

    switch (frame.type) {
      case 'open': {
        const endpoint = typeof frame.endpoint === 'string' ? frame.endpoint : '';
        const args = (frame.payload && typeof frame.payload === 'object' && frame.payload.args) || {};
        const handle = {
          streamId,
          sendItem: (value) => {
            if (!this.streams.has(streamId) || this.ws.closed) return false;
            return this.sendItem(streamId, value);
          },
          end: () => {
            if (!this.streams.has(streamId)) return;
            this.sendEnd(streamId);
          },
          error: (code, message, details) => {
            if (!this.streams.has(streamId)) return;
            this.sendError(streamId, code, message, details);
          },
          close: null,
          onItem: null,
          onEnd: null,
        };
        this.streams.set(streamId, handle);
        Promise.resolve()
          .then(() => this.onOpenStream(endpoint, args, handle))
          .catch((err) => {
            if (this.streams.has(streamId)) {
              handle.error(err?.code || 'gateway/internal', err?.message || String(err));
            }
          });
        break;
      }
      case 'item': {
        const entry = this.streams.get(streamId);
        if (entry?.onItem) {
          try {
            entry.onItem(frame.value);
          } catch {
            // ignore
          }
        }
        break;
      }
      case 'end': {
        const entry = this.streams.get(streamId);
        if (entry?.onEnd) {
          try {
            entry.onEnd();
          } catch {
            // ignore
          }
        }
        break;
      }
      case 'cancel': {
        const entry = this.streams.get(streamId);
        if (entry) {
          this.streams.delete(streamId);
          try {
            entry.close?.();
          } catch {
            // ignore
          }
        }
        break;
      }
      default:
        break;
    }
  }
}
