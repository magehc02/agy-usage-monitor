/**
 * Loopback-only CDP injector that mounts the Claude Code style context ring & popover
 * onto Antigravity Desktop windows launched with --remote-debugging-port.
 * Gracefully idles if DevToolsActivePort is absent (sidecar aux pane stays active).
 */
import { readFileSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { homedir } from 'node:os';
import { dirname, join, posix, win32 } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildComposerOverlayScript } from './composer_overlay.js';

const BINDING = '__umContextCall';
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);
const FALLBACK_CDP_PORTS = [9222, 9223, 9229];
const POLL_INTERVAL_MS = 2500;
const __dirname = dirname(fileURLToPath(import.meta.url));

function resolveCandidatePortFiles() {
  const candidates = [];
  const custom = typeof process.env.ANTIGRAVITY_DEVTOOLS_PORT_FILE === 'string'
    ? process.env.ANTIGRAVITY_DEVTOOLS_PORT_FILE.trim()
    : '';
  if (custom) candidates.push(custom);
  const home = homedir();
  if (process.platform === 'darwin') {
    if (home) candidates.push(posix.join(home, 'Library', 'Application Support', 'Antigravity', 'DevToolsActivePort'));
  } else if (process.platform === 'win32') {
    if (process.env.APPDATA) candidates.push(win32.join(process.env.APPDATA, 'Antigravity', 'DevToolsActivePort'));
    if (process.env.LOCALAPPDATA) candidates.push(win32.join(process.env.LOCALAPPDATA, 'Antigravity', 'DevToolsActivePort'));
    if (!process.env.APPDATA && !process.env.LOCALAPPDATA && home) {
      candidates.push(win32.join(home, 'AppData', 'Roaming', 'Antigravity', 'DevToolsActivePort'));
    }
  } else {
    if (process.env.XDG_CONFIG_HOME) candidates.push(posix.join(process.env.XDG_CONFIG_HOME, 'Antigravity', 'DevToolsActivePort'));
    if (home) candidates.push(posix.join(home, '.config', 'Antigravity', 'DevToolsActivePort'));
  }
  return Array.from(new Set(candidates));
}

function parsePort(raw) {
  const first = String(raw || '').split(/\r?\n/, 1)[0]?.trim() || '';
  if (!/^\d+$/.test(first)) return null;
  const p = Number.parseInt(first, 10);
  return Number.isInteger(p) && p >= 1 && p <= 65535 ? p : null;
}

function discoverPorts() {
  const ports = [];
  for (const file of resolveCandidatePortFiles()) {
    try {
      const p = parsePort(readFileSync(file, 'utf8'));
      if (p !== null) ports.push(p);
    } catch {
      // DevToolsActivePort may not exist.
    }
  }
  for (const fb of FALLBACK_CDP_PORTS) ports.push(fb);
  return Array.from(new Set(ports));
}

function isLoopbackHost(h) {
  return typeof h === 'string' && LOOPBACK_HOSTS.has(h.toLowerCase());
}

function isValidTarget(target, port) {
  if (!target || target.type !== 'page') return false;
  if (typeof target.url !== 'string' || typeof target.webSocketDebuggerUrl !== 'string') return false;
  try {
    const pageUrl = new URL(target.url);
    const wsUrl = new URL(target.webSocketDebuggerUrl);
    if (pageUrl.protocol !== 'http:' && pageUrl.protocol !== 'https:') return false;
    if (!isLoopbackHost(pageUrl.hostname)) return false;
    if (wsUrl.protocol !== 'ws:' || !isLoopbackHost(wsUrl.hostname)) return false;
    if (Number(wsUrl.port) !== Number(port)) return false;
    return true;
  } catch {
    return false;
  }
}

function httpGetJson(url, timeoutMs = 1200) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, { timeout: timeoutMs }, (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        reject(new Error(`HTTP ${res.statusCode}`));
        return;
      }
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { body += c; });
      res.on('end', () => {
        try { resolve(JSON.parse(body)); } catch (err) { reject(err); }
      });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
  });
}

function writeStatus(info) {
  try {
    const dir = process.env.ANTIGRAVITY_EXECUTABLE_DATA_DIR || __dirname;
    writeFileSync(
      join(dir, 'composer_status.json'),
      JSON.stringify({ ...info, pid: process.pid, updatedAt: new Date().toISOString() }, null, 2)
    );
  } catch {
    // Non-fatal.
  }
}

function connectCdp(rawWsUrl, onBinding, onClose) {
  const url = new URL(rawWsUrl);
  if (url.hostname.toLowerCase() === 'localhost') url.hostname = '127.0.0.1';
  const ws = new WebSocket(url.toString());
  let nextId = 1;
  let closed = false;
  const pending = new Map();

  const rejectAll = (err) => {
    for (const entry of pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(err);
    }
    pending.clear();
  };

  ws.addEventListener('message', async (ev) => {
    let msg;
    try { msg = JSON.parse(typeof ev.data === 'string' ? ev.data : String(ev.data)); } catch { return; }
    if (msg.id != null) {
      const entry = pending.get(msg.id);
      if (entry) {
        pending.delete(msg.id);
        clearTimeout(entry.timer);
        if (msg.error) entry.reject(new Error(msg.error.message || 'CDP error'));
        else entry.resolve(msg.result);
      }
      return;
    }
    if (msg.method === 'Runtime.bindingCalled' && msg.params) {
      await onBinding(msg.params);
    }
  });

  const handleClose = () => {
    if (closed) return;
    closed = true;
    rejectAll(new Error('closed'));
    onClose();
  };
  ws.addEventListener('close', handleClose);
  ws.addEventListener('error', handleClose);

  const openPromise = new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error('CDP open timeout'));
      try { ws.close(); } catch {}
    }, 2500);
    ws.addEventListener('open', () => { clearTimeout(timer); resolve(); }, { once: true });
    ws.addEventListener('error', () => { clearTimeout(timer); reject(new Error('CDP open error')); }, { once: true });
  });

  const send = (method, params = {}, timeoutMs = 4000) => {
    if (closed || ws.readyState !== WebSocket.OPEN) return Promise.reject(new Error('not open'));
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`CDP timeout: ${method}`));
      }, timeoutMs);
      pending.set(id, { resolve, reject, timer });
      try {
        ws.send(JSON.stringify({ id, method, params }));
      } catch (err) {
        clearTimeout(timer);
        pending.delete(id);
        reject(err);
      }
    });
  };

  const close = () => {
    if (closed) return;
    closed = true;
    rejectAll(new Error('shutdown'));
    try { ws.close(); } catch {}
  };

  return { openPromise, send, close };
}

export function startComposerBridge({ handleRequest }) {
  const connections = new Map();
  let shuttingDown = false;
  let pollInFlight = false;
  let pollTimer = null;
  let loggedNoPort = false;

  async function attach(target) {
    const key = target.webSocketDebuggerUrl;
    if (connections.has(key) || shuttingDown) return;
    const record = { key, scriptIdentifier: null, cdp: null };
    connections.set(key, record);

    const cdp = connectCdp(
      key,
      async (params) => {
        if (params.name !== BINDING) return;
        let req;
        try { req = JSON.parse(params.payload); } catch { return; }
        if (!req || req.id == null) return;
        try {
          const result = await handleRequest(req);
          await cdp
            .send('Runtime.evaluate', {
              expression: `window.__umComposerResolve?.(${JSON.stringify(req.id)}, ${JSON.stringify(result)})`,
            })
            .catch(() => {});
        } catch (err) {
          await cdp
            .send('Runtime.evaluate', {
              expression: `window.__umComposerResolve?.(${JSON.stringify(req.id)}, ${JSON.stringify({ ok: false, error: String(err?.message || err) })})`,
            })
            .catch(() => {});
        }
      },
      () => { connections.delete(key); }
    );
    record.cdp = cdp;

    try {
      await cdp.openPromise;
      await cdp.send('Page.enable');
      await cdp.send('Runtime.enable');
      await cdp.send('Runtime.addBinding', { name: BINDING });
      const script = buildComposerOverlayScript(BINDING);
      const docRes = await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: script });
      record.scriptIdentifier = docRes?.identifier ?? null;
      await cdp.send('Runtime.evaluate', { expression: script, awaitPromise: false });
      console.log(`[usage_monitor] composer ring attached to ${target.url}`);
    } catch {
      connections.delete(key);
      cdp.close();
    }
  }

  async function pollOnce() {
    if (shuttingDown || pollInFlight) return;
    pollInFlight = true;
    try {
      const ports = discoverPorts();
      let activePort = null;
      for (const port of ports) {
        try {
          const list = await httpGetJson(`http://127.0.0.1:${port}/json/list`);
          if (!Array.isArray(list)) continue;
          const valid = list.filter((t) => isValidTarget(t, port));
          if (valid.length > 0 && activePort === null) activePort = port;
          for (const target of valid) await attach(target);
        } catch {
          // Port unavailable.
        }
      }

      for (const record of Array.from(connections.values())) {
        if (!record.cdp) continue;
        try {
          const check = await record.cdp.send('Runtime.evaluate', {
            expression: 'Boolean(window.__umComposerInstalled)',
            returnByValue: true,
          });
          if (check?.result?.value === false) {
            await record.cdp.send('Runtime.evaluate', {
              expression: buildComposerOverlayScript(BINDING),
              awaitPromise: false,
            });
          }
        } catch {
          // Socket cleanup handles closed targets.
        }
      }

      if (activePort === null && connections.size === 0 && !loggedNoPort) {
        loggedNoPort = true;
        console.log('[usage_monitor] composer overlay waiting for DevToolsActivePort (aux pane remains active)');
      }

      writeStatus({
        state: connections.size > 0 ? 'attached' : 'waiting-cdp',
        activePort,
        connectedTargets: connections.size,
      });
    } finally {
      pollInFlight = false;
    }
  }

  async function shutdown() {
    if (shuttingDown) return;
    shuttingDown = true;
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    await Promise.all(
      Array.from(connections.values()).map(async (record) => {
        try {
          if (record.scriptIdentifier) {
            await record.cdp
              .send('Page.removeScriptToEvaluateOnNewDocument', { identifier: record.scriptIdentifier })
              .catch(() => {});
          }
          await record.cdp
            .send('Runtime.evaluate', { expression: 'window.__umComposerDispose?.()' })
            .catch(() => {});
        } finally {
          record.cdp.close();
        }
      })
    );
    connections.clear();
    writeStatus({ state: 'stopped', connectedTargets: 0 });
  }

  pollOnce();
  pollTimer = setInterval(() => { void pollOnce(); }, POLL_INTERVAL_MS);

  return { shutdown };
}
