// Antigravity CLI (`agy acp --stdio`) JSON-RPC 2.0 client wrapper.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export function resolveAgyBinary(explicitBin = null) {
  const candidates = [];
  if (explicitBin) candidates.push(explicitBin);
  if (process.env.AGY_BIN) candidates.push(process.env.AGY_BIN);

  const locator = process.platform === 'win32' ? 'where' : 'which';
  const lookupName = process.platform === 'win32' ? 'agy.exe' : 'agy';
  try {
    const res = spawnSync(locator, [lookupName], { encoding: 'utf8', timeout: 3000 });
    if (res.status === 0 && res.stdout) {
      for (const line of res.stdout.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (trimmed) candidates.push(trimmed);
      }
    }
  } catch {
    // ignore lookup failure
  }

  if (process.platform === 'win32') {
    candidates.push(
      'D:\\AntigravityCLI\\agy.exe',
      join(process.env.LOCALAPPDATA || '', 'Programs', 'antigravity', 'agy.exe'),
      join(process.env.ProgramFiles || 'C:\\Program Files', 'Antigravity', 'agy.exe'),
    );
  } else {
    candidates.push(
      '/usr/local/bin/agy',
      '/opt/agy/agy',
      join(homedir(), '.local', 'bin', 'agy'),
      join(homedir(), '.antigravity', 'bin', 'agy'),
    );
  }

  for (const candidate of candidates) {
    if (candidate && existsSync(candidate)) {
      return candidate;
    }
  }
  return explicitBin || process.env.AGY_BIN || 'agy';
}

export class AcpClient {
  constructor(options = {}) {
    this.agyBin = resolveAgyBinary(options.agyBin);
    this.extraArgs = Array.isArray(options.extraArgs) ? options.extraArgs : [];
    this.env = options.env || {};
    this.transportFactory = options.transportFactory || null;
    this.clientInfo = options.clientInfo || { name: 'agy-go', version: '0.1.0' };
    this.onSessionUpdate = options.onSessionUpdate || null;
    this.onServerRequest = options.onServerRequest || null;
    this.onStderr = options.onStderr || null;
    this.onExit = options.onExit || null;

    this._transport = null;
    this._starting = null;
    this._ready = false;
    this._nextId = 1;
    this._pending = new Map();
    this.initializeResult = null;
  }

  async ensureStarted() {
    if (this._ready && this._transport) return this.initializeResult;
    if (this._starting) return this._starting;

    this._starting = (async () => {
      try {
        const transport = this.transportFactory ? await this.transportFactory() : this._spawnStdioTransport();
        this._transport = transport;
        transport.onMessage((msg) => this._handleMessage(msg));
        transport.onClose((code, signal) => this._handleClose(code, signal));

        const result = await this._sendRequest(
          'initialize',
          {
            protocolVersion: 1,
            clientCapabilities: {},
            clientInfo: this.clientInfo,
          },
          30_000,
        );
        this.initializeResult = result;
        await this._transport.write({
          jsonrpc: '2.0',
          method: 'notifications/initialized',
          params: {},
        });
        this._ready = true;
        return result;
      } catch (err) {
        this._ready = false;
        if (this._transport) {
          try {
            this._transport.close();
          } catch {
            // ignore
          }
          this._transport = null;
        }
        throw err;
      } finally {
        this._starting = null;
      }
    })();

    return this._starting;
  }

  _spawnStdioTransport() {
    const args = ['acp', '--stdio', ...this.extraArgs];
    const useShell = process.platform === 'win32' && /\.(cmd|bat)$/i.test(this.agyBin);
    const child = spawn(this.agyBin, args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, ...this.env },
      shell: useShell,
    });

    let buffer = '';
    const msgListeners = [];
    const closeListeners = [];

    child.stdout.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      let nl;
      while ((nl = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (!line) continue;
        let msg;
        try {
          msg = JSON.parse(line);
        } catch {
          continue;
        }
        for (const fn of msgListeners) fn(msg);
      }
    });

    child.stderr.on('data', (chunk) => {
      if (this.onStderr) {
        this.onStderr(chunk.toString('utf8'));
      }
    });

    const notifyClose = (code, signal) => {
      for (const fn of closeListeners) fn(code, signal);
    };
    child.on('error', (err) => {
      if (this.onStderr) this.onStderr(`spawn error: ${err.message}\n`);
      notifyClose(1, null);
    });
    child.on('exit', (code, signal) => notifyClose(code, signal));

    return {
      child,
      write(obj) {
        if (!child.stdin.writable) return Promise.reject(new Error('ACP stdin closed'));
        return new Promise((resolve, reject) => {
          child.stdin.write(JSON.stringify(obj) + '\n', (err) => (err ? reject(err) : resolve()));
        });
      },
      onMessage(fn) {
        msgListeners.push(fn);
      },
      onClose(fn) {
        closeListeners.push(fn);
      },
      close() {
        try {
          child.kill();
        } catch {
          // ignore
        }
      },
    };
  }

  async request(method, params = {}, timeoutMs = 30_000) {
    await this.ensureStarted();
    return this._sendRequest(method, params, timeoutMs);
  }

  _sendRequest(method, params, timeoutMs) {
    if (!this._transport) {
      return Promise.reject(new Error('ACP transport not connected'));
    }
    const id = this._nextId++;
    return new Promise((resolve, reject) => {
      const timer = timeoutMs > 0
        ? setTimeout(() => {
            this._pending.delete(id);
            reject(new Error(`ACP request timeout (${timeoutMs}ms): ${method}`));
          }, timeoutMs)
        : null;
      if (timer && typeof timer.unref === 'function') timer.unref();

      this._pending.set(id, { resolve, reject, timer, method });
      this._transport.write({ jsonrpc: '2.0', id, method, params }).catch((err) => {
        if (this._pending.has(id)) {
          this._pending.delete(id);
          if (timer) clearTimeout(timer);
          reject(err);
        }
      });
    });
  }

  async notify(method, params = {}) {
    await this.ensureStarted();
    await this._transport.write({ jsonrpc: '2.0', method, params });
  }

  _handleMessage(msg) {
    if (!msg || typeof msg !== 'object') return;

    // Response to an outgoing client request
    if (msg.id !== undefined && msg.method === undefined) {
      const pending = this._pending.get(msg.id);
      if (!pending) return;
      this._pending.delete(msg.id);
      if (pending.timer) clearTimeout(pending.timer);
      if (msg.error) {
        const err = new Error(msg.error.message || `ACP error in ${pending.method}`);
        err.code = msg.error.code;
        err.data = msg.error.data;
        pending.reject(err);
      } else {
        pending.resolve(msg.result);
      }
      return;
    }

    // Incoming notification from server
    if (msg.method && msg.id === undefined) {
      if (msg.method === 'session/update' && this.onSessionUpdate) {
        try {
          this.onSessionUpdate(msg.params);
        } catch {
          // keep loop running
        }
      }
      return;
    }

    // Server-initiated RPC request (e.g. session/request_permission)
    if (msg.method && msg.id !== undefined) {
      Promise.resolve()
        .then(async () => {
          if (!this.onServerRequest) {
            throw new Error(`Unhandled server request: ${msg.method}`);
          }
          const result = await this.onServerRequest(msg.method, msg.params || {});
          if (this._transport) {
            await this._transport.write({ jsonrpc: '2.0', id: msg.id, result: result ?? {} });
          }
        })
        .catch((err) => {
          if (this._transport) {
            this._transport.write({
              jsonrpc: '2.0',
              id: msg.id,
              error: { code: typeof err?.code === 'number' ? err.code : -32000, message: err?.message || String(err) },
            }).catch(() => {});
          }
        });
    }
  }

  _handleClose(code, signal) {
    this._ready = false;
    this._transport = null;
    const err = new Error(`ACP process closed (code=${code}, signal=${signal})`);
    for (const [, entry] of this._pending) {
      if (entry.timer) clearTimeout(entry.timer);
      entry.reject(err);
    }
    this._pending.clear();
    if (this.onExit) {
      this.onExit(code, signal);
    }
  }

  // Convenience ACP wrappers
  listSessions(params = {}) {
    return this.request('session/list', params, 30_000);
  }

  newSession(params = {}) {
    return this.request('session/new', params, 30_000);
  }

  loadSession(params = {}) {
    return this.request('session/load', params, 45_000);
  }

  closeSession(sessionId) {
    return this.request('session/close', { sessionId }, 15_000);
  }

  prompt(params) {
    return this.request('session/prompt', params, 30 * 60_000);
  }

  cancel(sessionId) {
    return this.request('session/cancel', { sessionId }, 10_000);
  }

  setModel(sessionId, modelId) {
    return this.request('session/set_model', { sessionId, modelId }, 15_000);
  }

  setMode(sessionId, modeId) {
    return this.request('session/set_mode', { sessionId, modeId }, 15_000);
  }

  setConfigOption(sessionId, configId, value) {
    return this.request('session/set_config_option', { sessionId, configId, value }, 15_000);
  }

  close() {
    this._ready = false;
    if (this._transport) {
      try {
        this._transport.close();
      } catch {
        // ignore
      }
      this._transport = null;
    }
  }
}
