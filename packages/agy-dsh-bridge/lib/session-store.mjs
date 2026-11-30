// Session state, DSH v4 durable log builder, AssistantStream mapper, and workspace manager.
import { randomUUID, createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';

export const DEFAULT_MODEL_CATALOG_FALLBACK = {
  default: { provider: 'antigravity', model: 'gemini-4-neon', reasoningEffort: 'high' },
  routableProviders: ['antigravity'],
  groups: [
    {
      id: 'antigravity',
      name: 'Antigravity',
      models: [
        {
          id: 'gemini-4-neon',
          name: 'Gemini 4 Neon',
          reasoning: {
            defaultEffort: 'high',
            efforts: [
              { id: 'low', name: 'Low' },
              { id: 'medium', name: 'Medium' },
              { id: 'high', name: 'High' },
              { id: 'xhigh', name: 'Extra' },
            ],
          },
        },
        {
          id: 'gemini-4-carbon',
          name: 'Gemini 4 Carbon',
          reasoning: {
            defaultEffort: 'medium',
            efforts: [
              { id: 'low', name: 'Low' },
              { id: 'medium', name: 'Medium' },
              { id: 'high', name: 'High' },
            ],
          },
        },
        {
          id: 'gemini-3.8-flash',
          name: 'Gemini 3.8 Flash',
          reasoning: {
            defaultEffort: 'medium',
            efforts: [
              { id: 'low', name: 'Low' },
              { id: 'medium', name: 'Medium' },
              { id: 'high', name: 'High' },
            ],
          },
        },
        {
          id: 'claude-opus-5-5',
          name: 'Claude Opus 5.5',
          reasoning: {
            defaultEffort: 'high',
            efforts: [
              { id: 'low', name: 'Low' },
              { id: 'medium', name: 'Medium' },
              { id: 'high', name: 'High' },
            ],
          },
        },
        {
          id: 'claude-sonnet-5-5',
          name: 'Claude Sonnet 5.5',
          reasoning: {
            defaultEffort: 'medium',
            efforts: [
              { id: 'low', name: 'Low' },
              { id: 'medium', name: 'Medium' },
              { id: 'high', name: 'High' },
            ],
          },
        },
      ],
    },
  ],
  failures: [],
};

const ACP_TO_DSH_MODE = {
  plan: 'read-only',
  'accept-edits': 'workspace-write',
  default: 'default',
  auto: 'auto',
};

const DSH_TO_ACP_MODE = {
  'read-only': 'plan',
  'workspace-write': 'accept-edits',
  'danger-full-access': 'auto',
  auto: 'auto',
  default: 'default',
  plan: 'plan',
  'accept-edits': 'accept-edits',
};

export function acpModeToPreset(modeId) {
  return ACP_TO_DSH_MODE[modeId] || 'default';
}

export function presetToAcpMode(preset) {
  return DSH_TO_ACP_MODE[preset] || 'default';
}

export class SessionStore {
  constructor(options = {}) {
    this.acp = options.acp;
    this.defaultCwd = resolve(options.cwd || process.cwd());
    this.stateDir = resolve(options.stateDir || join(homedir(), '.agy-go', 'bridge'));
    this.uploadsDir = join(this.stateDir, 'uploads');
    this.stateFile = join(this.stateDir, 'bridge-state.json');
    this.mcpServers = Array.isArray(options.mcpServers) ? options.mcpServers : [];

    mkdirSync(this.stateDir, { recursive: true });
    mkdirSync(this.uploadsDir, { recursive: true });

    this.sessions = new Map();
    this.workspaces = new Map();
    this.workspaceOrder = [];
    this.archivedSessionIds = new Set();
    this.pinnedSessionIds = new Set();
    this.credentials = new Map();
    this.uploads = new Map();
    this.settings = {
      'llm-pi-ai': { providers: {} },
      'dsh-go': { provider: 'antigravity' },
    };
    this.pendingApprovals = new Map();
    this.catalog = structuredClone(DEFAULT_MODEL_CATALOG_FALLBACK);
    this.defaultSelection = structuredClone(DEFAULT_MODEL_CATALOG_FALLBACK.default);
    this.defaultPreset = 'default';
    this.availableCommands = [];
    this._catalogRawModels = null;

    this._eventListeners = new Set();
    this._workspaceSubscribers = new Set();
    this._controlSubscribers = new Set();
    this._promptRequests = new Map(); // sessionId:requestId -> boolean

    this._loadPersistedState();
  }

  _loadPersistedState() {
    if (!existsSync(this.stateFile)) {
      this._ensureWorkspaceForCwd(this.defaultCwd);
      return;
    }
    try {
      const raw = JSON.parse(readFileSync(this.stateFile, 'utf8'));
      if (Array.isArray(raw.workspaces)) {
        for (const ws of raw.workspaces) {
          if (ws?.workspaceId && ws?.path) {
            this.workspaces.set(ws.workspaceId, {
              workspaceId: ws.workspaceId,
              path: ws.path,
              title: ws.title || basename(ws.path) || ws.path,
              sessionIds: Array.isArray(ws.sessionIds) ? ws.sessionIds : [],
              createdAt: ws.createdAt || new Date().toISOString(),
              updatedAt: ws.updatedAt || new Date().toISOString(),
            });
          }
        }
      }
      if (Array.isArray(raw.workspaceOrder)) {
        this.workspaceOrder = raw.workspaceOrder.filter((id) => this.workspaces.has(id));
      } else {
        this.workspaceOrder = [...this.workspaces.keys()];
      }
      if (Array.isArray(raw.archivedSessionIds)) {
        for (const id of raw.archivedSessionIds) this.archivedSessionIds.add(id);
      }
      if (Array.isArray(raw.pinnedSessionIds)) {
        for (const id of raw.pinnedSessionIds) this.pinnedSessionIds.add(id);
      }
      if (raw.defaultSelection?.model) {
        this.defaultSelection = {
          provider: raw.defaultSelection.provider || 'antigravity',
          model: raw.defaultSelection.model,
          ...(raw.defaultSelection.reasoningEffort ? { reasoningEffort: raw.defaultSelection.reasoningEffort } : {}),
        };
      }
      if (raw.defaultPreset) this.defaultPreset = raw.defaultPreset;
      if (raw.credentials && typeof raw.credentials === 'object') {
        for (const [k, v] of Object.entries(raw.credentials)) {
          if (typeof v === 'string' && v) this.credentials.set(k, v);
        }
      }
      if (raw.settings && typeof raw.settings === 'object') {
        this.settings = { ...this.settings, ...raw.settings };
      }
    } catch {
      // Ignore corrupt persisted metadata and recreate defaults.
    }
    this._ensureWorkspaceForCwd(this.defaultCwd);
  }

  _persistState() {
    const payload = {
      v: 1,
      workspaces: this.workspaceOrder.map((id) => this.workspaces.get(id)).filter(Boolean),
      workspaceOrder: this.workspaceOrder,
      archivedSessionIds: [...this.archivedSessionIds],
      pinnedSessionIds: [...this.pinnedSessionIds],
      defaultSelection: this.defaultSelection,
      defaultPreset: this.defaultPreset,
      credentials: Object.fromEntries(this.credentials.entries()),
      settings: this.settings,
    };
    const tmp = `${this.stateFile}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(payload, null, 2), 'utf8');
    renameSync(tmp, this.stateFile);
  }

  _workspaceIdForPath(dirPath) {
    return 'ws-' + createHash('sha256').update(resolve(dirPath)).digest('hex').slice(0, 12);
  }

  _ensureWorkspaceForCwd(dirPath, title = null) {
    const norm = resolve(dirPath);
    for (const ws of this.workspaces.values()) {
      if (resolve(ws.path) === norm) return ws;
    }
    const workspaceId = this._workspaceIdForPath(norm);
    const now = new Date().toISOString();
    const ws = {
      workspaceId,
      path: norm,
      title: title || basename(norm) || norm,
      sessionIds: [],
      createdAt: now,
      updatedAt: now,
    };
    this.workspaces.set(workspaceId, ws);
    this.workspaceOrder.push(workspaceId);
    this._persistState();
    this._broadcastWorkspace({ type: 'upsert', workspace: ws });
    return ws;
  }

  _attachSessionToWorkspace(sessionId, cwd, explicitWorkspaceId = null) {
    const target = explicitWorkspaceId && this.workspaces.get(explicitWorkspaceId)
      ? this.workspaces.get(explicitWorkspaceId)
      : this._ensureWorkspaceForCwd(cwd || this.defaultCwd);
    if (!target.sessionIds.includes(sessionId)) {
      target.sessionIds.push(sessionId);
      target.updatedAt = new Date().toISOString();
      this._persistState();
      this._broadcastWorkspace({ type: 'upsert', workspace: target });
    }
    return target;
  }

  onHostEvent(listener) {
    this._eventListeners.add(listener);
    return () => this._eventListeners.delete(listener);
  }

  _emitHostEvent(frame) {
    for (const fn of this._eventListeners) {
      try {
        fn(frame);
      } catch {
        // ignore listener failure
      }
    }
  }

  subscribeWorkspaces(handle) {
    const sub = { handle };
    this._workspaceSubscribers.add(sub);
    handle.close = () => this._workspaceSubscribers.delete(sub);
    handle.sendItem({
      type: 'baseline',
      value: {
        items: this.workspaceOrder.map((id) => this.workspaces.get(id)).filter(Boolean),
        archivedSessionIds: [...this.archivedSessionIds],
        pinnedSessionIds: [...this.pinnedSessionIds],
      },
    });
  }

  _broadcastWorkspace(frame) {
    for (const sub of this._workspaceSubscribers) {
      sub.handle.sendItem(frame);
    }
  }

  subscribeSessionControl(handle) {
    const sub = { handle };
    this._controlSubscribers.add(sub);
    handle.close = () => this._controlSubscribers.delete(sub);
    const projections = {};
    for (const [id, sess] of this.sessions) {
      projections[id] = this._projectionsObject(sess);
    }
    handle.sendItem({ type: 'baseline', value: { projections } });
  }

  _broadcastSessionControl(sess, key, val) {
    const frame = { type: 'projection', sessionId: sess.id, seq: sess.seq, key, value: val };
    for (const sub of this._controlSubscribers) {
      sub.handle.sendItem(frame);
    }
  }

  _makeSessionRecord(sessionId, { cwd, createdAt, updatedAt, title, modelSelection, permissionPreset } = {}) {
    const now = Date.now();
    return {
      id: sessionId,
      cwd: resolve(cwd || this.defaultCwd),
      createdAt: createdAt ?? now,
      updatedAt: updatedAt ?? now,
      title: title || null,
      titleSource: 'fallback',
      running: false,
      loadedInAcp: false,
      loadingPromise: null,
      permissionPreset: permissionPreset || this.defaultPreset || 'default',
      acpModeId: presetToAcpMode(permissionPreset || this.defaultPreset || 'default'),
      modelSelection: modelSelection ? structuredClone(modelSelection) : structuredClone(this.defaultSelection),
      seq: -1,
      events: [],
      turnCount: 0,
      activeTurn: null,
      subscribers: new Set(), // { handle, streamRevision }
      replayingLoad: false,
      replayState: null,
      tokenUsage: null,
      todos: [],
    };
  }

  _getOrCreateLocalRecord(sessionId, meta = {}) {
    let sess = this.sessions.get(sessionId);
    if (!sess) {
      sess = this._makeSessionRecord(sessionId, meta);
      this.sessions.set(sessionId, sess);
    } else {
      if (meta.cwd) sess.cwd = resolve(meta.cwd);
      if (meta.updatedAt) sess.updatedAt = Math.max(sess.updatedAt, meta.updatedAt);
      if (meta.title && !sess.title) sess.title = meta.title;
    }
    return sess;
  }

  _projectionsObject(sess) {
    return {
      asOfSeq: sess.seq,
      values: {
        title: sess.title,
        permissions: { currentValue: sess.permissionPreset },
        modelSelection: {
          lastUsed: sess.modelSelection,
          next: sess.modelSelection,
        },
        sessionListMetadata: { blank: sess.turnCount === 0 && sess.events.length === 0 },
        inbox: { 'next-turn': [], 'next-step': [] },
        ...(sess.tokenUsage ? { tokenUsage: sess.tokenUsage } : {}),
        ...(sess.todos?.length ? { todos: sess.todos } : {}),
      },
    };
  }

  toSessionSummary(sess) {
    return {
      sessionId: sess.id,
      updatedAt: sess.updatedAt,
      running: sess.running,
      blank: sess.turnCount === 0 && sess.events.length === 0,
      agentAvailable: true,
      cwd: sess.cwd,
      origin: 'user',
      projections: {
        kind: 'sequenced',
        ...this._projectionsObject(sess),
      },
    };
  }

  _appendEvent(sess, type, data, time = Date.now()) {
    sess.seq += 1;
    sess.updatedAt = Math.max(sess.updatedAt, time);
    const event = { seq: sess.seq, time, type, data };
    sess.events.push(event);
    if (!sess.replayingLoad) {
      for (const sub of sess.subscribers) {
        sub.handle.sendItem({ type: 'event', event });
      }
      this._emitHostEvent({ type: 'emit', event: 'api-session/activity', args: [sess.id, time] });
    }
    return event;
  }

  _emitStreamFrame(sess, frameWithoutRev) {
    if (sess.replayingLoad) return;
    for (const sub of sess.subscribers) {
      const rev = ++sub.streamRevision;
      sub.handle.sendItem({
        type: 'assistant-stream',
        frame: { ...frameWithoutRev, revision: rev },
      });
    }
  }

  _updateCatalogFromAcp(acpMeta) {
    if (!acpMeta) return;
    const configOptions = Array.isArray(acpMeta.configOptions) ? acpMeta.configOptions : [];
    const modelCfg = configOptions.find((c) => c.id === 'model');
    const thoughtCfg = configOptions.find((c) => c.id === 'thought_level');
    const availModels = acpMeta.models?.availableModels || [];

    this._catalogRawModels = availModels;

    const effortOptions = Array.isArray(thoughtCfg?.options)
      ? thoughtCfg.options.map((o) => ({ id: o.value, name: o.name || o.value }))
      : [];

    const models = [];
    if (Array.isArray(modelCfg?.options) && modelCfg.options.length > 0) {
      for (const opt of modelCfg.options) {
        const prefix = `${opt.value}-`;
        const matchingAvail = availModels.filter((m) => m.modelId === opt.value || m.modelId.startsWith(prefix));
        let modelEfforts = [];
        if (matchingAvail.length > 1 && effortOptions.length > 0) {
          modelEfforts = effortOptions.filter((e) =>
            matchingAvail.some((m) => m.modelId === `${opt.value}-${e.id}`),
          );
          if (modelEfforts.length === 0) modelEfforts = effortOptions;
        }
        models.push({
          id: opt.value,
          name: opt.name || opt.value,
          ...(modelEfforts.length > 0
            ? {
                reasoning: {
                  defaultEffort: thoughtCfg?.currentValue || modelEfforts[0].id,
                  efforts: modelEfforts,
                },
              }
            : {}),
        });
      }
    } else if (availModels.length > 0) {
      for (const m of availModels) {
        models.push({ id: m.modelId, name: m.name || m.modelId });
      }
    }

    if (models.length > 0) {
      const currentModel = modelCfg?.currentValue || availModels[0]?.modelId || this.defaultSelection.model;
      const currentEffort = thoughtCfg?.currentValue || null;
      this.catalog = {
        default: {
          provider: 'antigravity',
          model: currentModel,
          ...(currentEffort ? { reasoningEffort: currentEffort } : {}),
        },
        routableProviders: ['antigravity'],
        groups: [{ id: 'antigravity', name: 'Antigravity', models }],
        failures: [],
      };
      if (!this.defaultSelection?.model) {
        this.defaultSelection = structuredClone(this.catalog.default);
      }
    }
  }

  _applyAcpSessionMeta(sess, acpRes) {
    this._updateCatalogFromAcp(acpRes);
    const configOptions = Array.isArray(acpRes?.configOptions) ? acpRes.configOptions : [];
    const modelCfg = configOptions.find((c) => c.id === 'model');
    const thoughtCfg = configOptions.find((c) => c.id === 'thought_level');
    const modeCfg = configOptions.find((c) => c.id === 'mode');
    if (modelCfg?.currentValue) {
      sess.modelSelection = {
        provider: 'antigravity',
        model: modelCfg.currentValue,
        ...(thoughtCfg?.currentValue ? { reasoningEffort: thoughtCfg.currentValue } : {}),
      };
    } else if (acpRes?.models?.currentModelId) {
      sess.modelSelection = { provider: 'antigravity', model: acpRes.models.currentModelId };
    }
    const modeId = acpRes?.modes?.currentModeId || modeCfg?.currentValue;
    if (modeId) {
      sess.acpModeId = modeId;
      sess.permissionPreset = acpModeToPreset(modeId);
    }
  }

  async syncSessionsFromAcp() {
    if (!this.acp) return [...this.sessions.values()];
    try {
      const res = await this.acp.listSessions({ cwd: this.defaultCwd });
      const items = Array.isArray(res?.sessions) ? res.sessions : [];
      for (const s of items) {
        if (!s?.sessionId) continue;
        const parsedTime = s.updatedAt ? Date.parse(s.updatedAt) : Date.now();
        const sess = this._getOrCreateLocalRecord(s.sessionId, {
          cwd: s.cwd || this.defaultCwd,
          updatedAt: Number.isFinite(parsedTime) ? parsedTime : Date.now(),
          title: s.title || null,
        });
        if (s.title && !sess.title) {
          sess.title = s.title;
        }
        if (sess.turnCount === 0 && s.title) {
          // Existing remote session with title is not blank even before replay.
          sess.turnCount = 1;
        }
        this._attachSessionToWorkspace(sess.id, sess.cwd);
      }
    } catch {
      // Keep cached sessions if ACP session/list is temporarily unavailable.
    }
    const list = [...this.sessions.values()].sort((a, b) => b.updatedAt - a.updatedAt);
    return list;
  }

  async createSession({ cwd, workspaceId } = {}) {
    const ws = workspaceId ? this.workspaces.get(workspaceId) : null;
    const targetCwd = resolve(cwd || ws?.path || this.defaultCwd);
    const res = await this.acp.newSession({ cwd: targetCwd, mcpServers: this.mcpServers });
    const sessionId = res?.sessionId || randomUUID();
    const sess = this._makeSessionRecord(sessionId, { cwd: targetCwd });
    sess.loadedInAcp = true;
    this._applyAcpSessionMeta(sess, res);
    this.sessions.set(sessionId, sess);
    this._attachSessionToWorkspace(sessionId, targetCwd, workspaceId);
    this._emitHostEvent({ type: 'emit', event: 'api-session/added', args: [this.toSessionSummary(sess)] });
    return sess;
  }

  async ensureSessionLoaded(sessionId) {
    const sess = this.sessions.get(sessionId);
    if (!sess) {
      const err = new Error(`Session not found: ${sessionId}`);
      err.code = 'session/not-found';
      throw err;
    }
    if (sess.loadedInAcp) return sess;
    if (sess.loadingPromise) return sess.loadingPromise;

    sess.loadingPromise = (async () => {
      sess.replayingLoad = true;
      sess.replayState = {
        turn: 1,
        step: 1,
        role: null,
        parts: [],
        text: '',
        reasoning: '',
        toolCalls: new Map(),
      };
      sess.events = [];
      sess.seq = -1;
      try {
        const res = await this.acp.loadSession({
          sessionId,
          cwd: sess.cwd,
          mcpServers: this.mcpServers,
        });
        this._flushReplaySegment(sess);
        this._applyAcpSessionMeta(sess, res);
        sess.loadedInAcp = true;
      } finally {
        sess.replayingLoad = false;
        sess.replayState = null;
        sess.loadingPromise = null;
      }
      return sess;
    })();

    return sess.loadingPromise;
  }

  _flushReplaySegment(sess) {
    const r = sess.replayState;
    if (!r) return;
    if (r.role === 'user' && r.text) {
      this._appendEvent(sess, 'user/message', {
        id: `u-${sess.seq + 1}`,
        role: 'user',
        source: { kind: 'user' },
        content: [{ type: 'text', text: r.text }],
      });
      this._appendEvent(sess, 'turn/start', { turn: r.turn });
      sess.turnCount = Math.max(sess.turnCount, r.turn);
      r.turn += 1;
      r.step = 1;
    } else if (r.role === 'assistant') {
      const content = [];
      if (r.reasoning) content.push({ type: 'reasoning', text: r.reasoning });
      if (r.text) content.push({ type: 'text', text: r.text });
      for (const tc of r.toolCalls.values()) {
        content.push({
          type: 'tool-call',
          id: tc.id,
          name: tc.name,
          arguments: tc.arguments,
        });
      }
      if (content.length > 0) {
        const turnNum = Math.max(1, r.turn - 1);
        this._appendEvent(sess, 'assistant/message', {
          turn: turnNum,
          step: r.step,
          interrupted: false,
          message: {
            id: `a-${sess.seq + 1}`,
            role: 'assistant',
            source: { kind: 'model', provider: 'antigravity', model: sess.modelSelection.model },
            content,
          },
        });
        for (const tc of r.toolCalls.values()) {
          this._appendEvent(sess, 'tool/call', {
            turn: turnNum,
            step: r.step,
            callId: tc.id,
            name: tc.name,
            arguments: tc.arguments,
          });
          if (tc.status === 'completed' || tc.status === 'failed') {
            this._appendEvent(sess, 'tool/result', {
              turn: turnNum,
              step: r.step,
              message: {
                id: `tr-${tc.id}`,
                role: 'tool',
                toolCallId: tc.id,
                isError: tc.status === 'failed',
                source: { kind: 'tool' },
                content: tc.output ? [{ type: 'text', text: tc.output }] : [],
              },
              ...(tc.status === 'failed' ? { error: { name: 'ToolError', code: 'FAILED', reason: tc.output || 'failed' } } : {}),
            });
          }
        }
        r.step += 1;
      }
    }
    r.role = null;
    r.text = '';
    r.reasoning = '';
    r.toolCalls.clear();
  }

  _beginDraftStep(sess, active) {
    const step = active.step;
    const attemptId = `att-${active.turn}-${step}-${randomUUID().slice(0, 8)}`;
    const draft = {
      attemptId,
      turn: active.turn,
      step,
      startedAfterSeq: sess.seq,
      nextIndex: 0,
      nextBlockIndex: 0,
      blocks: [],
      reasoningIndex: -1,
      textIndex: -1,
      reasoningText: '',
      textText: '',
      toolBlocks: new Map(), // callId -> { index, id, name, arguments }
      usage: null,
    };
    active.draft = draft;
    this._appendEvent(sess, 'step/start', { turn: active.turn, step });
    this._emitStreamFrame(sess, {
      type: 'start',
      attemptId,
      turn: active.turn,
      step,
      startedAfterSeq: draft.startedAfterSeq,
    });
    return draft;
  }

  _pushChunk(sess, draft, chunk) {
    const index = draft.nextIndex++;
    const time = Date.now();
    draft.blocks.push({ type: 'chunk', time, chunk });
    this._emitStreamFrame(sess, {
      type: 'chunk',
      attemptId: draft.attemptId,
      index,
      time,
      chunk,
    });
  }

  _finalizeDraftStep(sess, active, { interrupted = false, stopReason = 'stop' } = {}) {
    const draft = active.draft;
    if (!draft) return null;
    active.draft = null;

    if (draft.reasoningIndex >= 0) {
      this._pushChunk(sess, draft, {
        type: 'block-end',
        index: draft.reasoningIndex,
        block: { type: 'reasoning', text: draft.reasoningText },
      });
    }
    if (draft.textIndex >= 0) {
      this._pushChunk(sess, draft, {
        type: 'block-end',
        index: draft.textIndex,
        block: { type: 'text', text: draft.textText },
      });
    }
    for (const tb of draft.toolBlocks.values()) {
      this._pushChunk(sess, draft, {
        type: 'block-end',
        index: tb.index,
        block: { type: 'tool-call', id: tb.id, name: tb.name, arguments: tb.arguments },
      });
    }
    if (draft.usage) {
      this._pushChunk(sess, draft, { type: 'usage', usage: draft.usage });
    }
    this._pushChunk(sess, draft, { type: 'finish', reason: { kind: stopReason } });

    const content = [];
    if (draft.reasoningText) content.push({ type: 'reasoning', text: draft.reasoningText });
    if (draft.textText) content.push({ type: 'text', text: draft.textText });
    for (const tb of draft.toolBlocks.values()) {
      content.push({ type: 'tool-call', id: tb.id, name: tb.name, arguments: tb.arguments });
    }

    const msgEvent = this._appendEvent(sess, 'assistant/message', {
      turn: active.turn,
      step: draft.step,
      interrupted,
      ...(draft.usage ? { usage: draft.usage } : {}),
      stream: draft.blocks,
      message: {
        id: `msg-${draft.attemptId}`,
        role: 'assistant',
        source: { kind: 'model', provider: 'antigravity', model: sess.modelSelection.model },
        content,
      },
    });

    this._emitStreamFrame(sess, {
      type: 'end',
      attemptId: draft.attemptId,
      index: draft.nextIndex,
      outcome: { kind: 'committed', eventType: 'assistant/message', seq: msgEvent.seq },
    });

    for (const tb of draft.toolBlocks.values()) {
      this._appendEvent(sess, 'tool/call', {
        turn: active.turn,
        step: draft.step,
        callId: tb.id,
        name: tb.name,
        arguments: tb.arguments,
      });
    }

    this._appendEvent(sess, 'step/end', { turn: active.turn, step: draft.step });
    return msgEvent;
  }

  handleAcpUpdate(params) {
    const sessionId = params?.sessionId;
    const u = params?.update;
    if (!sessionId || !u) return;
    const sess = this._getOrCreateLocalRecord(sessionId);
    const kind = u.sessionUpdate;

    if (kind === 'available_commands_update' && Array.isArray(u.availableCommands)) {
      this.availableCommands = u.availableCommands;
      return;
    }

    if (kind === 'session_info_update' && typeof u.title === 'string' && u.title.trim()) {
      sess.title = u.title.trim();
      if (!sess.replayingLoad) {
        this._appendEvent(sess, 'session/title', { title: sess.title, source: { kind: 'provider' } });
        this._broadcastSessionControl(sess, 'title', sess.title);
      }
      return;
    }

    if (kind === 'current_mode_update' && u.currentModeId) {
      sess.acpModeId = u.currentModeId;
      sess.permissionPreset = acpModeToPreset(u.currentModeId);
      if (!sess.replayingLoad) {
        this._appendEvent(sess, 'permission/preset', { preset: sess.permissionPreset });
        this._broadcastSessionControl(sess, 'permissions', { currentValue: sess.permissionPreset });
      }
      return;
    }

    if (kind === 'usage_update') {
      const used = Number(u.used || 0);
      const size = Number(u.size || 0);
      sess.tokenUsage = { totalTokens: used, contextWindow: size };
      if (!sess.replayingLoad) {
        this._broadcastSessionControl(sess, 'tokenUsage', sess.tokenUsage);
      }
      return;
    }

    if (kind === 'plan' && Array.isArray(u.entries)) {
      const todos = u.entries.map((e, i) => ({
        id: String(i + 1),
        content: e.content || '',
        status: e.status || 'pending',
        priority: e.priority || 'medium',
      }));
      sess.todos = todos;
      if (!sess.replayingLoad) {
        this._appendEvent(sess, 'todo/write', { todos });
        this._broadcastSessionControl(sess, 'todos', todos);
      }
      return;
    }

    // Handle session/load historical replay notifications
    if (sess.replayingLoad && sess.replayState) {
      const r = sess.replayState;
      const chunkText = u.content?.type === 'text' ? (u.content.text || '') : '';
      if (kind === 'user_message_chunk') {
        if (r.role !== 'user') {
          this._flushReplaySegment(sess);
          r.role = 'user';
        }
        r.text += chunkText;
      } else if (kind === 'agent_thought_chunk') {
        if (r.role === 'user') this._flushReplaySegment(sess);
        r.role = 'assistant';
        r.reasoning += chunkText;
      } else if (kind === 'agent_message_chunk') {
        if (r.role === 'user') this._flushReplaySegment(sess);
        r.role = 'assistant';
        r.text += chunkText;
      } else if (kind === 'tool_call' || kind === 'tool_call_update') {
        if (r.role === 'user') this._flushReplaySegment(sess);
        r.role = 'assistant';
        const callId = u.toolCallId || `call-${r.toolCalls.size + 1}`;
        const existing = r.toolCalls.get(callId) || {
          id: callId,
          name: u.name || u.title || 'tool',
          arguments: JSON.stringify(u.args || u.rawInput || {}),
          status: u.status || 'in_progress',
          output: '',
        };
        if (u.name) existing.name = u.name;
        if (u.args || u.rawInput) existing.arguments = JSON.stringify(u.args || u.rawInput);
        if (u.status) existing.status = u.status;
        if (Array.isArray(u.content)) {
          existing.output = u.content.map((c) => c?.content?.text || c?.text || '').filter(Boolean).join('\n');
        } else if (u.rawOutput !== undefined) {
          existing.output = typeof u.rawOutput === 'string' ? u.rawOutput : JSON.stringify(u.rawOutput);
        }
        r.toolCalls.set(callId, existing);
      }
      return;
    }

    // Live turn streaming
    const active = sess.activeTurn;
    if (!active) return;

    if (kind === 'agent_thought_chunk') {
      const txt = u.content?.type === 'text' ? (u.content.text || '') : '';
      if (!txt) return;
      if (!active.draft) this._beginDraftStep(sess, active);
      const draft = active.draft;
      if (draft.reasoningIndex < 0) {
        draft.reasoningIndex = draft.nextBlockIndex++;
        this._pushChunk(sess, draft, { type: 'block-start', index: draft.reasoningIndex, blockType: 'reasoning' });
      }
      draft.reasoningText += txt;
      this._pushChunk(sess, draft, { type: 'reasoning-delta', index: draft.reasoningIndex, text: txt });
      return;
    }

    if (kind === 'agent_message_chunk') {
      const txt = u.content?.type === 'text' ? (u.content.text || '') : '';
      if (!txt) return;
      if (!active.draft) this._beginDraftStep(sess, active);
      const draft = active.draft;
      if (draft.textIndex < 0) {
        draft.textIndex = draft.nextBlockIndex++;
        this._pushChunk(sess, draft, { type: 'block-start', index: draft.textIndex, blockType: 'text' });
      }
      draft.textText += txt;
      this._pushChunk(sess, draft, { type: 'text-delta', index: draft.textIndex, text: txt });
      return;
    }

    if (kind === 'tool_call' || kind === 'tool_call_update') {
      const callId = u.toolCallId || `call-${randomUUID().slice(0, 8)}`;
      const toolName = u.name || u.title || active.pendingToolCalls.get(callId)?.name || 'tool';
      const argsObj = u.args || u.rawInput;
      const argsStr = argsObj !== undefined ? (typeof argsObj === 'string' ? argsObj : JSON.stringify(argsObj)) : '{}';

      if (kind === 'tool_call') {
        if (!active.draft) this._beginDraftStep(sess, active);
        const draft = active.draft;
        let tb = draft.toolBlocks.get(callId);
        if (!tb) {
          const bIdx = draft.nextBlockIndex++;
          tb = { index: bIdx, id: callId, name: toolName, arguments: argsStr };
          draft.toolBlocks.set(callId, tb);
          this._pushChunk(sess, draft, { type: 'block-start', index: bIdx, blockType: 'tool-call' });
          this._pushChunk(sess, draft, {
            type: 'tool-call-delta',
            index: bIdx,
            id: callId,
            name: toolName,
            argumentsDelta: argsStr,
          });
        }
        active.pendingToolCalls.set(callId, {
          id: callId,
          name: toolName,
          arguments: argsStr,
          step: draft.step,
        });
      }

      if (u.status === 'completed' || u.status === 'failed') {
        // Commit the step that emitted the tool call before logging tool/result,
        // then advance step so subsequent assistant text gets a fresh step row.
        if (active.draft && active.draft.toolBlocks.has(callId)) {
          this._finalizeDraftStep(sess, active, { stopReason: 'tool-calls' });
          active.step += 1;
        }
        const meta = active.pendingToolCalls.get(callId) || { id: callId, name: toolName, arguments: argsStr, step: active.step - 1 };
        if (sess.events.every((e) => !(e.type === 'tool/call' && e.data?.callId === callId))) {
          this._appendEvent(sess, 'tool/call', {
            turn: active.turn,
            step: meta.step,
            callId,
            name: meta.name,
            arguments: meta.arguments,
          });
        }
        let output = '';
        if (Array.isArray(u.content)) {
          output = u.content.map((c) => c?.content?.text || c?.text || '').filter(Boolean).join('\n');
        } else if (u.rawOutput !== undefined) {
          output = typeof u.rawOutput === 'string' ? u.rawOutput : JSON.stringify(u.rawOutput);
        } else if (u.title) {
          output = String(u.title);
        }
        const isError = u.status === 'failed';
        this._appendEvent(sess, 'tool/result', {
          turn: active.turn,
          step: meta.step,
          message: {
            id: `tr-${callId}`,
            role: 'tool',
            toolCallId: callId,
            isError,
            source: { kind: 'tool' },
            content: output ? [{ type: 'text', text: output }] : [],
          },
          ...(isError ? { error: { name: 'ToolError', code: 'FAILED', reason: output || 'Tool call failed' } } : {}),
        });
      }
    }
  }

  async handleServerRequest(method, params) {
    if (method !== 'session/request_permission') {
      throw new Error(`Unsupported ACP server request: ${method}`);
    }
    const sessionId = params?.sessionId;
    const sess = sessionId ? this._getOrCreateLocalRecord(sessionId) : null;
    const options = Array.isArray(params?.options) ? params.options : [];
    const allowOpt = options.find((o) => String(o.kind || '').startsWith('allow')) || options[0];

    if (sess && sess.permissionPreset === 'auto' && allowOpt) {
      return { outcome: { outcome: 'selected', optionId: allowOpt.optionId } };
    }

    const approvalId = randomUUID();
    const tc = params?.toolCall || {};
    const toolName = tc.name || tc.title || 'tool';
    const callId = tc.toolCallId || null;
    const reason = tc.title || `Allow ${toolName}?`;

    if (sess) {
      this._appendEvent(sess, 'approval/asked', {
        id: approvalId,
        toolName,
        callId,
        reason,
      });
    }

    const decisionPromise = new Promise((resolve) => {
      this.pendingApprovals.set(approvalId, {
        eventId: approvalId,
        sessionId,
        toolName,
        callId,
        reason,
        options,
        resolve,
      });
    });

    this._emitHostEvent({
      type: 'waterfall',
      event: 'approval/request',
      eventId: approvalId,
      agentId: sessionId || '',
      request: {
        toolName,
        callId,
        reason,
        displayReason: { en: reason, zh: reason },
      },
    });

    const outcomeValue = await decisionPromise;
    this.pendingApprovals.delete(approvalId);
    this._emitHostEvent({ type: 'cancel', eventId: approvalId });

    const allowed = outcomeValue === 'allowed-once';
    if (sess) {
      this._appendEvent(sess, 'approval/decided', {
        id: approvalId,
        outcome: allowed ? 'allowed-once' : 'rejected',
      });
    }

    if (allowed && allowOpt) {
      return { outcome: { outcome: 'selected', optionId: allowOpt.optionId } };
    }
    const rejectOpt = options.find((o) => String(o.kind || '').startsWith('reject'));
    if (rejectOpt) {
      return { outcome: { outcome: 'selected', optionId: rejectOpt.optionId } };
    }
    return { outcome: { outcome: 'cancelled' } };
  }

  resolveWaterfall(eventId, outcome) {
    const entry = this.pendingApprovals.get(eventId);
    if (!entry) return false;
    if (outcome?.kind === 'next') return true;
    const val = outcome?.kind === 'result' ? outcome.value : 'rejected';
    entry.resolve(val);
    return true;
  }

  async promptSession(sessionId, { text = '', content = [], requestId } = {}) {
    const sess = await this.ensureSessionLoaded(sessionId);
    const reqKey = requestId ? `${sessionId}:${requestId}` : null;
    if (reqKey && this._promptRequests.has(reqKey)) {
      return requestId;
    }
    if (reqKey) this._promptRequests.set(reqKey, true);

    const blocks = [];
    const userContentParts = [];
    if (Array.isArray(content) && content.length > 0) {
      for (const c of content) {
        if (c?.type === 'text' && c.text) {
          blocks.push({ type: 'text', text: c.text });
          userContentParts.push({ type: 'text', text: c.text });
        } else if (c?.type === 'image' && c.data) {
          blocks.push({ type: 'image', data: c.data, mimeType: c.mediaType || c.mimeType || 'image/png' });
          userContentParts.push({
            type: 'image',
            attachment: {
              attachmentId: randomUUID(),
              mediaType: c.mediaType || c.mimeType || 'image/png',
            },
          });
        } else if (c?.type === 'file' && c.receiptId) {
          const upload = this.uploads.get(c.receiptId);
          if (upload) {
            blocks.push({
              type: 'text',
              text: `[Attached file: ${upload.name} (${upload.path}, ${upload.size} bytes)]`,
            });
            userContentParts.push({ type: 'file', attachment: upload.attachment });
          }
        }
      }
    } else if (text) {
      blocks.push({ type: 'text', text });
      userContentParts.push({ type: 'text', text });
    }

    if (blocks.length === 0) {
      const err = new Error('Prompt content must not be empty');
      err.code = 'gateway/bad-request';
      throw err;
    }

    sess.turnCount += 1;
    const turn = sess.turnCount;

    this._appendEvent(sess, 'user/message', {
      id: `user-${randomUUID().slice(0, 8)}`,
      role: 'user',
      source: { kind: 'user', ...(requestId ? { rpcId: requestId } : {}) },
      content: userContentParts,
    });

    if (!sess.title) {
      const firstText = userContentParts.find((p) => p.type === 'text')?.text || '';
      if (firstText) {
        const autoTitle = firstText.trim().slice(0, 60);
        sess.title = autoTitle;
        this._appendEvent(sess, 'session/title', { title: autoTitle, source: { kind: 'fallback' } });
        this._broadcastSessionControl(sess, 'title', autoTitle);
      }
    }

    this._appendEvent(sess, 'turn/start', { turn });
    sess.running = true;
    this._emitHostEvent({ type: 'emit', event: 'api-session/status', args: [sess.id, true] });

    const active = {
      turn,
      step: 1,
      draft: null,
      pendingToolCalls: new Map(),
      aborted: false,
    };
    active.draft = this._beginDraftStep(sess, active);
    active.draft.nextBlockIndex = 0;
    sess.activeTurn = active;

    // Run turn asynchronously so session/prompt returns promptly with accepted requestId.
    Promise.resolve()
      .then(async () => {
        const res = await this.acp.prompt({ sessionId: sess.id, prompt: blocks });
        const stopReason = res?.stopReason || 'end_turn';
        const interrupted = stopReason === 'cancelled' || active.aborted;
        const dshStop = interrupted ? 'aborted' : 'stop';
        if (res?.usage && active.draft) {
          active.draft.usage = {
            inputTokens: Number(res.usage.inputTokens || 0),
            outputTokens: Number(res.usage.outputTokens || 0),
            cachedReadTokens: Number(res.usage.cachedReadTokens || 0),
          };
        }
        if (active.draft) {
          this._finalizeDraftStep(sess, active, { interrupted, stopReason: dshStop });
        }
        this._appendEvent(sess, 'turn/end', {
          turn,
          reason: interrupted
            ? { kind: 'aborted', reason: { kind: 'user' } }
            : { kind: 'completed' },
        });
      })
      .catch((err) => {
        if (active.draft) {
          this._finalizeDraftStep(sess, active, { interrupted: true, stopReason: 'error' });
        }
        this._appendEvent(sess, 'turn/end', {
          turn,
          reason: {
            kind: 'error',
            error: {
              code: String(err?.code || 'ACP_ERROR'),
              message: err?.message || String(err),
            },
          },
        });
        this._emitHostEvent({ type: 'emit', event: 'api-session/error', args: [sess.id, err?.message || String(err)] });
      })
      .finally(() => {
        sess.activeTurn = null;
        sess.running = false;
        this._emitHostEvent({ type: 'emit', event: 'api-session/status', args: [sess.id, false] });
        this._broadcastSessionControl(sess, 'sessionListMetadata', { blank: false });
      });

    return requestId || randomUUID();
  }

  async cancelSession(sessionId) {
    const sess = this.sessions.get(sessionId);
    if (!sess) return { accepted: true };
    if (sess.activeTurn) {
      sess.activeTurn.aborted = true;
    }
    try {
      await this.acp.cancel(sessionId);
    } catch {
      // Ignore if session already idle
    }
    return { accepted: true };
  }

  async selectModel(sessionId, { provider = 'antigravity', model, reasoningEffort } = {}) {
    const sess = await this.ensureSessionLoaded(sessionId);
    let selected = { provider, model, ...(reasoningEffort ? { reasoningEffort } : {}) };
    try {
      await this.acp.setConfigOption(sessionId, 'model', model);
      if (reasoningEffort) {
        await this.acp.setConfigOption(sessionId, 'thought_level', reasoningEffort);
      }
    } catch {
      // Fallback to session/set_model with composite id if set_config_option isn't supported.
      const composite = reasoningEffort ? `${model}-${reasoningEffort}` : model;
      try {
        await this.acp.setModel(sessionId, composite);
      } catch {
        await this.acp.setModel(sessionId, model);
      }
    }
    sess.modelSelection = selected;
    this.defaultSelection = selected;
    this._persistState();
    this._appendEvent(sess, 'model/selection', selected);
    this._broadcastSessionControl(sess, 'modelSelection', { lastUsed: selected, next: selected });
    return { selected, defaultSave: { status: 'saved' } };
  }

  async setPermissionPreset(sessionId, preset) {
    const sess = await this.ensureSessionLoaded(sessionId);
    const acpMode = presetToAcpMode(preset);
    await this.acp.setMode(sessionId, acpMode);
    sess.acpModeId = acpMode;
    sess.permissionPreset = acpModeToPreset(acpMode);
    this._appendEvent(sess, 'permission/preset', { preset: sess.permissionPreset });
    this._broadcastSessionControl(sess, 'permissions', { currentValue: sess.permissionPreset });
    return sess.permissionPreset;
  }

  renameSession(sessionId, title) {
    const sess = this.sessions.get(sessionId);
    if (!sess) {
      const err = new Error(`Session not found: ${sessionId}`);
      err.code = 'session/not-found';
      throw err;
    }
    sess.title = title;
    this._appendEvent(sess, 'session/title', { title, source: { kind: 'user' } });
    this._broadcastSessionControl(sess, 'title', title);
    return title;
  }

  async deleteSession(sessionId) {
    const sess = this.sessions.get(sessionId);
    if (!sess) {
      return { deleted: false, sessionId };
    }
    if (sess.running) {
      await this.cancelSession(sessionId);
    }
    try {
      await this.acp.closeSession(sessionId);
    } catch {
      // Best-effort ACP close
    }
    this.sessions.delete(sessionId);
    this.archivedSessionIds.delete(sessionId);
    this.pinnedSessionIds.delete(sessionId);
    for (const ws of this.workspaces.values()) {
      const before = ws.sessionIds.length;
      ws.sessionIds = ws.sessionIds.filter((id) => id !== sessionId);
      if (ws.sessionIds.length !== before) {
        this._broadcastWorkspace({ type: 'upsert', workspace: ws });
      }
    }
    this._persistState();
    this._emitHostEvent({ type: 'emit', event: 'api-session/removed', args: [sessionId] });
    return { deleted: true, sessionId };
  }

  async subscribeSessionFollow(sessionId, args, handle) {
    const sess = await this.ensureSessionLoaded(sessionId);
    const sub = { handle, streamRevision: 0 };
    sess.subscribers.add(sub);
    handle.close = () => sess.subscribers.delete(sub);

    const req = args?.request || args || {};
    const limit = Number(req.historyLimit || 200);
    const slice = sess.events.length > limit ? sess.events.slice(-limit) : sess.events;
    const hasMore = sess.events.length > slice.length;

    const snapshot = {
      type: 'snapshot',
      header: {
        id: sess.id,
        version: 4,
        createdAt: sess.createdAt,
        isSeeded: false,
        cwd: sess.cwd,
        origin: 'user',
      },
      cursor: sess.seq,
      records: slice.map((e) => ({ event: e })),
      hasMore,
      projections: this._projectionsObject(sess),
      assistantStream: {
        revision: sub.streamRevision,
        ...(sess.activeTurn?.draft
          ? {
              activeAttempt: {
                attemptId: sess.activeTurn.draft.attemptId,
                startedAfterSeq: sess.activeTurn.draft.startedAfterSeq,
                turn: sess.activeTurn.turn,
                step: sess.activeTurn.draft.step,
                nextIndex: sess.activeTurn.draft.nextIndex,
                stream: sess.activeTurn.draft.blocks,
              },
            }
          : {}),
      },
    };
    handle.sendItem(snapshot);
  }

  stageUpload(sessionId, buffer, name = 'attachment.bin') {
    const cleanName = basename(String(name || 'attachment.bin')) || 'attachment.bin';
    const receiptId = `rcpt-${randomUUID()}`;
    const dest = join(this.uploadsDir, `${receiptId}-${cleanName}`);
    writeFileSync(dest, buffer);
    const attachment = {
      attachmentId: receiptId,
      name: cleanName,
      size: buffer.length,
      mediaType: 'application/octet-stream',
      path: dest,
    };
    this.uploads.set(receiptId, {
      receiptId,
      sessionId,
      name: cleanName,
      size: buffer.length,
      path: dest,
      attachment,
    });
    return { receiptId, file: attachment };
  }

  listSkills() {
    const dirs = [
      join(this.defaultCwd, '.agents', 'skills'),
      join(homedir(), '.agents', 'skills'),
      join(homedir(), '.gemini', 'antigravity', 'builtin', 'skills'),
    ];
    const seen = new Set();
    const items = [];
    for (const dir of dirs) {
      if (!existsSync(dir)) continue;
      let entries;
      try {
        entries = readdirSync(dir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const ent of entries) {
        if (!ent.isDirectory() && !ent.isSymbolicLink()) continue;
        const skillMd = join(dir, ent.name, 'SKILL.md');
        if (!existsSync(skillMd)) continue;
        if (seen.has(ent.name)) continue;
        seen.add(ent.name);
        let desc = '';
        try {
          const text = readFileSync(skillMd, 'utf8');
          const m = text.match(/^description:\s*(.+)$/m);
          if (m) desc = m[1].trim().replace(/^["']|["']$/g, '');
        } catch {
          // ignore
        }
        items.push({
          id: ent.name,
          name: ent.name,
          description: desc || `Skill (${ent.name})`,
          path: dirname(skillMd),
          source: dir,
        });
      }
    }
    return items;
  }

  listDirectory(dirPath = null) {
    const home = homedir();
    const target = resolve(dirPath || home);
    const raw = readdirSync(target, { withFileTypes: true });
    const entries = [];
    let truncated = false;
    for (const ent of raw) {
      let isDir = ent.isDirectory();
      if (!isDir && ent.isSymbolicLink()) {
        try {
          isDir = statSync(join(target, ent.name)).isDirectory();
        } catch {
          isDir = false;
        }
      }
      if (!isDir) continue;
      entries.push({
        name: ent.name,
        path: join(target, ent.name),
        hidden: ent.name.startsWith('.'),
      });
      if (entries.length >= 400) {
        truncated = true;
        break;
      }
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    return { path: target, home, entries, truncated };
  }
}
