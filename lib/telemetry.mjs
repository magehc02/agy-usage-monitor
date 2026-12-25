/**
 * Shared read-only telemetry core for the Antigravity Usage & Context plugin.
 * Used by both the auxiliary-pane sidecar backend and the /usage-status CLI script.
 * Zero external dependencies; never writes files or contacts non-loopback hosts.
 */
import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve as resolvePath, sep } from 'node:path';

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);
const ID_RE = /^[0-9a-f-]{8,}$/i;
const V1_REALM_RE = /^[A-Za-z0-9_-]{1,64}$/;
const V2_HINT_RE = /^[A-Za-z0-9_-]{1,255}$/;
const V1_ACTOR_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}(?:@[A-Za-z0-9][A-Za-z0-9_.-]{0,63})?$/;
const V1_LEAF_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

const QUOTA_ERROR_RE = /RESOURCE_EXHAUSTED|quota|\b429\b|exhausted your capacity|rate.?limit/i;
const FULL_TRANSCRIPT_MAX_BYTES = 48 * 1024 * 1024;
const MAX_RETURNED_TURNS = 160;
const FS_META_TTL_MS = 2000;
const FIVE_HOUR_SECONDS = 5 * 3600;
const WEEKLY_SECONDS = 7 * 24 * 3600;

const CJK_RE = /[\u3000-\u9fff\uac00-\ud7af\uff00-\uffef]/g;

// ---------------------------------------------------------------------------
// Path & ID validation (mirrors Antigravity built-in sidecar safety rules)
// ---------------------------------------------------------------------------

export function isQualifiedId(id) {
  if (typeof id !== 'string' || id.includes('..')) return false;
  const parts = id.split('/');
  if (parts[0] === 'v1' && parts.length === 4) {
    return V1_REALM_RE.test(parts[1]) && V1_ACTOR_RE.test(parts[2]) && V1_LEAF_RE.test(parts[3]);
  }
  if (parts[0] === 'v2' && parts.length === 5) {
    return (
      V1_REALM_RE.test(parts[1]) &&
      V1_ACTOR_RE.test(parts[2]) &&
      V2_HINT_RE.test(parts[3]) &&
      V1_LEAF_RE.test(parts[4])
    );
  }
  return false;
}

export function isValidConversationId(id) {
  return typeof id === 'string' && (ID_RE.test(id) || isQualifiedId(id));
}

function safeReaddir(dirPath) {
  try {
    return readdirSync(dirPath);
  } catch {
    return [];
  }
}

function statSafe(filePath) {
  try {
    const s = statSync(filePath);
    return { size: s.size, mtime: s.mtimeMs, ino: s.ino, isFile: s.isFile() };
  } catch {
    return { size: -1, mtime: -1, ino: -1, isFile: false };
  }
}

function sidecarAppDataOverride() {
  const raw = process.env.ANTIGRAVITY_SIDECAR_APP_DATA_DIR;
  if (!raw) return null;
  if (raw.trim() !== raw || /[\0,;]/.test(raw) || !isAbsolute(raw)) return '';
  const rest = /^[A-Za-z]:[\\/]/.test(raw) ? raw.slice(2) : raw;
  return rest.includes(':') ? '' : resolvePath(raw);
}

let appDataCache = { key: '', at: 0, dirs: [] };

export function findAppDataDirs() {
  const now = Date.now();
  const key = [
    process.env.ANTIGRAVITY_SIDECAR_APP_DATA_DIR || '',
    process.env.ANTIGRAVITY_EXECUTABLE_DATA_DIR || '',
    process.env.ANTIGRAVITY_APP_DATA_DIR || '',
  ].join('\0');
  if (appDataCache.key === key && now - appDataCache.at < FS_META_TTL_MS && appDataCache.dirs.length) {
    return appDataCache.dirs;
  }

  const dirs = [];
  const override = sidecarAppDataOverride();
  if (override !== null) {
    if (override && existsSync(join(override, 'brain'))) dirs.push(override);
  } else if (process.env.ANTIGRAVITY_EXECUTABLE_DATA_DIR) {
    for (let d = process.env.ANTIGRAVITY_EXECUTABLE_DATA_DIR; d !== dirname(d); d = dirname(d)) {
      if (basename(d) !== 'sidecar_data') continue;
      const candidate = dirname(d);
      if (existsSync(join(candidate, 'brain'))) dirs.push(candidate);
      break;
    }
  } else if (process.env.ANTIGRAVITY_APP_DATA_DIR) {
    const candidate = resolvePath(process.env.ANTIGRAVITY_APP_DATA_DIR);
    if (existsSync(join(candidate, 'brain'))) dirs.push(candidate);
  } else {
    const geminiRoot = join(homedir(), '.gemini');
    for (const name of safeReaddir(geminiRoot).sort()) {
      const candidate = join(geminiRoot, name);
      if (existsSync(join(candidate, 'brain'))) dirs.push(candidate);
    }
  }

  if (dirs.length) appDataCache = { key, at: now, dirs };
  return dirs;
}

const brainPrefixCache = new Map();

function getBrainPrefix(appData) {
  const now = Date.now();
  const hit = brainPrefixCache.get(appData);
  if (hit && now - hit.at < FS_META_TTL_MS) return hit.prefix;
  try {
    const real = realpathSync(join(appData, 'brain'));
    const prefix = real.endsWith(sep) ? real : real + sep;
    brainPrefixCache.set(appData, { prefix, at: now });
    return prefix;
  } catch {
    brainPrefixCache.delete(appData);
    return '';
  }
}

export function resolveConversationLogPaths(conversationId) {
  if (!isValidConversationId(conversationId)) return null;
  for (const appData of findAppDataDirs()) {
    const brainRoot = resolvePath(appData, 'brain');
    const brainWithSep = brainRoot.endsWith(sep) ? brainRoot : brainRoot + sep;
    const convDir = resolvePath(brainRoot, ...conversationId.split('/'));
    if (!convDir.startsWith(brainWithSep)) continue;
    const logsDir = join(convDir, '.system_generated', 'logs');
    const compactPath = join(logsDir, 'transcript.jsonl');
    const fullPath = join(logsDir, 'transcript_full.jsonl');
    const prefix = getBrainPrefix(appData);
    if (!prefix) continue;
    try {
      if (existsSync(compactPath) && realpathSync(compactPath).startsWith(prefix)) {
        const fullExists = existsSync(fullPath) && realpathSync(fullPath).startsWith(prefix);
        return { appData, convDir, compactPath, fullPath: fullExists ? fullPath : null };
      }
    } catch {
      // Ignore unreadable path and check next appData dir.
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Loopback Antigravity Language Server RPC helpers
// ---------------------------------------------------------------------------

export function parseLoopbackAddress(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
  let parsed;
  try {
    parsed = new URL(withScheme);
  } catch {
    return null;
  }
  if (!LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())) return null;
  const port = Number(parsed.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  const host = parsed.hostname === 'localhost' ? '127.0.0.1' : parsed.hostname.replace(/^\[|\]$/g, '');
  return { host, port };
}

function postLoopbackJson(protocol, host, port, rpcPath, bodyObj, headersExtra = {}, timeoutMs = 2500) {
  const transport = protocol === 'https' ? https : http;
  const payload = JSON.stringify(bodyObj ?? {});
  return new Promise((resolve, reject) => {
    const req = transport.request(
      {
        hostname: host,
        port,
        path: rpcPath,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload),
          ...headersExtra,
        },
        timeout: timeoutMs,
        ...(protocol === 'https' ? { rejectUnauthorized: false } : {}),
      },
      (res) => {
        let raw = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          raw += chunk;
        });
        res.on('end', () => {
          if (res.statusCode < 200 || res.statusCode >= 300) {
            reject(new Error(`RPC HTTP ${res.statusCode}`));
            return;
          }
          try {
            resolve(raw ? JSON.parse(raw) : {});
          } catch (err) {
            reject(err);
          }
        });
      }
    );
    req.on('timeout', () => req.destroy(new Error('RPC timeout')));
    req.on('error', reject);
    req.end(payload);
  });
}

async function callLsRpc(rpcPath, bodyObj = {}, extraHeaders = {}, timeoutMs = 2500) {
  const addr = parseLoopbackAddress(process.env.ANTIGRAVITY_LS_ADDRESS);
  if (!addr) throw new Error('ANTIGRAVITY_LS_ADDRESS unavailable');
  const csrf = process.env.ANTIGRAVITY_CSRF_TOKEN || '';
  const headers = { ...extraHeaders };
  if (csrf && !headers['x-codeium-csrf-token'] && !headers['x-antigravity-csrf-token']) {
    headers['x-codeium-csrf-token'] = csrf;
  }
  let lastErr;
  for (const protocol of ['http', 'https']) {
    try {
      return await postLoopbackJson(protocol, addr.host, addr.port, rpcPath, bodyObj, headers, timeoutMs);
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr || new Error('RPC failed');
}

// ---------------------------------------------------------------------------
// Quota normalization (RetrieveUserQuotaSummary)
// ---------------------------------------------------------------------------

function clamp01(n) {
  return Math.max(0, Math.min(1, n));
}

function extractFraction(obj) {
  if (!obj || typeof obj !== 'object') return null;
  const direct = obj.remainingFraction ?? obj.remaining_fraction ?? obj.fraction;
  if (typeof direct === 'number' && Number.isFinite(direct)) return clamp01(direct);
  const percent = obj.remainingPercent ?? obj.remaining_percent;
  if (typeof percent === 'number' && Number.isFinite(percent)) return clamp01(percent / 100);
  const used = obj.usedFraction ?? obj.used_fraction;
  if (typeof used === 'number' && Number.isFinite(used)) return clamp01(1 - used);
  return null;
}

function extractResetInfo(obj, nowMs) {
  if (!obj || typeof obj !== 'object') return { resetTime: null, resetAtMs: null, resetInSeconds: null };
  const iso = obj.resetTime ?? obj.reset_time ?? obj.resetAt ?? obj.reset_at;
  if (typeof iso === 'string') {
    const parsed = Date.parse(iso);
    if (Number.isFinite(parsed)) {
      return {
        resetTime: iso,
        resetAtMs: parsed,
        resetInSeconds: Math.max(0, Math.round((parsed - nowMs) / 1000)),
      };
    }
  }
  const secs =
    obj.resetTimeSeconds ??
    obj.reset_time_seconds ??
    obj.resetInSeconds ??
    obj.reset_in_seconds;
  if (typeof secs === 'number' && Number.isFinite(secs)) {
    const clamped = Math.max(0, Math.round(secs));
    const resetAtMs = nowMs + clamped * 1000;
    return {
      resetTime: new Date(resetAtMs).toISOString(),
      resetAtMs,
      resetInSeconds: clamped,
    };
  }
  return { resetTime: null, resetAtMs: null, resetInSeconds: null };
}

function classifyWindow(bucket) {
  if (!bucket || typeof bucket !== 'object') return { window: 'other', windowSeconds: null };
  const rawSec = bucket.windowSeconds ?? bucket.window_seconds ?? bucket.durationSeconds;
  if (rawSec === FIVE_HOUR_SECONDS || rawSec === String(FIVE_HOUR_SECONDS)) {
    return { window: '5h', windowSeconds: FIVE_HOUR_SECONDS };
  }
  if (rawSec === WEEKLY_SECONDS || rawSec === String(WEEKLY_SECONDS)) {
    return { window: 'weekly', windowSeconds: WEEKLY_SECONDS };
  }
  const hint = [
    bucket.window,
    bucket.bucketId,
    bucket.id,
    bucket.displayName,
    bucket.name,
    bucket.label,
    bucket.period,
    bucket.duration,
  ]
    .filter((v) => typeof v === 'string')
    .join(' ');
  if (/\b5\s*h|five[-_\s]?hour|short[-_\s]?term|18000s?/i.test(hint)) {
    return { window: '5h', windowSeconds: FIVE_HOUR_SECONDS };
  }
  if (/week|7\s*d|seven[-_\s]?day|long[-_\s]?term|604800s?/i.test(hint)) {
    return { window: 'weekly', windowSeconds: WEEKLY_SECONDS };
  }
  return { window: 'other', windowSeconds: null };
}

function extractModelsFromGroup(group) {
  const out = [];
  const push = (val) => {
    if (typeof val !== 'string') return;
    const cleaned = val.trim().replace(/\.+$/, '').trim();
    if (cleaned) out.push(cleaned);
  };
  for (const list of [group.models, group.modelNames, group.model_names]) {
    if (Array.isArray(list)) {
      for (const item of list) {
        if (typeof item === 'string') push(item);
        else if (item && typeof item === 'object') {
          push(item.label ?? item.displayName ?? item.name ?? item.modelName ?? item.model_name);
        }
      }
    }
  }
  const texts = [
    group.description,
    group.summary,
    group.subtitle,
    ...(Array.isArray(group.buckets) ? group.buckets.map((b) => b?.description) : []),
  ];
  for (const src of texts) {
    if (typeof src !== 'string') continue;
    const m = src.match(/Models within this group:\s*([^\n\r]+)/i);
    if (m?.[1]) {
      for (const part of m[1].split(/[,;|•]+/)) push(part);
    }
  }
  return Array.from(new Set(out));
}

function computePace(usedFraction, resetAtMs, windowSeconds, nowMs) {
  if (usedFraction === null || resetAtMs === null || !windowSeconds) return null;
  const remainingMs = resetAtMs - nowMs;
  if (remainingMs <= 0) {
    return { elapsedFraction: 1, delta: usedFraction - 1, projectedUsed: usedFraction, status: 'reset-soon' };
  }
  const totalMs = windowSeconds * 1000;
  const elapsedFraction = clamp01(1 - remainingMs / totalMs);
  const delta = usedFraction - elapsedFraction;
  // Wait until at least 15% of the window has elapsed before projecting burn rate,
  // so early bursts don't falsely warn on a nearly full quota bucket.
  const projectedUsed = elapsedFraction >= 0.15 ? Math.min(9.99, usedFraction / elapsedFraction) : null;
  let status = 'on-track';
  if (usedFraction >= 0.9 || (projectedUsed !== null && usedFraction >= 0.35 && projectedUsed >= 1.25)) {
    status = 'high';
  } else if (usedFraction >= 0.7 || (projectedUsed !== null && usedFraction >= 0.2 && projectedUsed >= 1.08)) {
    status = 'elevated';
  }
  return { elapsedFraction, delta, projectedUsed, status };
}

export function parseQuotaSummary(raw, nowMs = Date.now()) {
  const root = raw?.response ?? raw;
  const rawGroups = root?.groups;
  if (!Array.isArray(rawGroups) || rawGroups.length === 0) {
    return {
      ok: false,
      error: 'summary-unavailable',
      description: typeof root?.description === 'string' ? root.description : '',
      fetchedAt: nowMs,
      groups: [],
    };
  }

  const groups = rawGroups
    .filter((g) => g && typeof g === 'object')
    .map((group) => {
      const displayName =
        group.displayName ?? group.display_name ?? group.groupName ?? group.name ?? group.title ?? 'Quota Group';
      const models = extractModelsFromGroup(group);
      const rawBuckets = [
        ...(Array.isArray(group.buckets) ? group.buckets : []),
        ...(Array.isArray(group.items) ? group.items : []),
        ...(Array.isArray(group.windows) ? group.windows : []),
        ...(Array.isArray(group.quotas) ? group.quotas : []),
      ];

      // Support alternate flat primary/secondary keys if buckets array is absent.
      if (rawBuckets.length === 0) {
        if (group.fiveHour || group.five_hour || group.shortTerm) {
          rawBuckets.push({ ...(group.fiveHour ?? group.five_hour ?? group.shortTerm), window: '5h' });
        }
        if (group.weekly || group.sevenDay || group.longTerm) {
          rawBuckets.push({ ...(group.weekly ?? group.sevenDay ?? group.longTerm), window: 'weekly' });
        }
      }

      const buckets = rawBuckets
        .filter((b) => b && typeof b === 'object')
        .map((bucket) => {
          const { window: win, windowSeconds } = classifyWindow(bucket);
          const remainingFraction = extractFraction(bucket);
          const usedFraction = remainingFraction === null ? null : clamp01(1 - remainingFraction);
          const { resetTime, resetAtMs, resetInSeconds } = extractResetInfo(bucket, nowMs);
          return {
            bucketId: String(bucket.bucketId ?? bucket.id ?? `${displayName}-${win}`),
            displayName: String(bucket.displayName ?? bucket.name ?? bucket.label ?? win),
            description: typeof bucket.description === 'string' ? bucket.description : '',
            window: win,
            windowSeconds,
            remainingFraction,
            usedFraction,
            resetTime,
            resetAtMs,
            resetInSeconds,
            pace: computePace(usedFraction, resetAtMs, windowSeconds, nowMs),
          };
        })
        .sort((a, b) => {
          const order = { '5h': 0, weekly: 1, other: 2 };
          return (order[a.window] ?? 9) - (order[b.window] ?? 9);
        });

      return {
        displayName: String(displayName),
        description: typeof group.description === 'string' ? group.description : '',
        models,
        buckets,
      };
    });

  // Surface optional credit info if the server returns any credit balance fields.
  const credits = root?.credits ?? root?.aiCredits ?? root?.workspaceCredits ?? null;

  return {
    ok: true,
    description: typeof root?.description === 'string' ? root.description : '',
    groups,
    credits,
    fetchedAt: nowMs,
    raw: root,
  };
}

export async function fetchQuotaSummary() {
  try {
    const payload = await callLsRpc(
      '/exa.language_server_pb.LanguageServerService/RetrieveUserQuotaSummary',
      {},
      { 'x-codeium-csrf-token': process.env.ANTIGRAVITY_CSRF_TOKEN || '' },
      2500
    );
    return parseQuotaSummary(payload);
  } catch (err) {
    return {
      ok: false,
      error: err?.message || 'quota-rpc-failed',
      fetchedAt: Date.now(),
      groups: [],
    };
  }
}

// ---------------------------------------------------------------------------
// Conversation list & metadata (ConversationService, with disk fallback)
// ---------------------------------------------------------------------------

function normalizeConversation(c) {
  return {
    id: String(c?.id || ''),
    title: String(c?.annotations?.title || c?.state?.summary || '').trim(),
    summary: String(c?.state?.summary || '').trim(),
    runState: String(c?.state?.runState || ''),
    updateTime: String(c?.state?.updateTime || c?.metadata?.createTime || ''),
    createTime: String(c?.metadata?.createTime || ''),
    projectId: String(c?.metadata?.projectId || ''),
    parentConversationId: String(c?.metadata?.parentConversationId || ''),
  };
}

function listConversationsFromDisk(limit = 20) {
  const rows = [];
  for (const appData of findAppDataDirs()) {
    const brain = join(appData, 'brain');
    for (const entry of safeReaddir(brain)) {
      if (!isValidConversationId(entry)) continue;
      const logPath = join(brain, entry, '.system_generated', 'logs', 'transcript.jsonl');
      const s = statSafe(logPath);
      if (!s.isFile) continue;
      rows.push({
        id: entry,
        title: entry.slice(0, 8),
        summary: '',
        runState: '',
        updateTime: new Date(s.mtime).toISOString(),
        createTime: '',
        projectId: '',
        parentConversationId: '',
        _mtime: s.mtime,
      });
    }
  }
  rows.sort((a, b) => b._mtime - a._mtime);
  return rows.slice(0, limit).map(({ _mtime, ...rest }) => rest);
}

export async function fetchConversations(limit = 20) {
  try {
    const payload = await callLsRpc(
      '/product.v1.ConversationService/ListConversations',
      { pageSize: limit, includeArchived: false },
      {
        'Connect-Protocol-Version': '1',
        'x-antigravity-csrf-token': process.env.ANTIGRAVITY_CSRF_TOKEN || '',
      },
      2000
    );
    const items = Array.isArray(payload?.conversations)
      ? payload.conversations.map(normalizeConversation).filter((c) => c.id)
      : [];
    if (items.length > 0) return { ok: true, source: 'rpc', conversations: items };
  } catch {
    // Fall back to brain directory listing.
  }
  return { ok: true, source: 'disk', conversations: listConversationsFromDisk(limit) };
}

export async function fetchConversationMeta(conversationId) {
  if (!isValidConversationId(conversationId)) return null;
  try {
    const payload = await callLsRpc(
      '/product.v1.ConversationService/GetConversation',
      { conversationId },
      {
        'Connect-Protocol-Version': '1',
        'x-antigravity-csrf-token': process.env.ANTIGRAVITY_CSRF_TOKEN || '',
      },
      1500
    );
    if (payload?.id || payload?.conversation?.id) {
      return normalizeConversation(payload.conversation ?? payload);
    }
  } catch {
    // Ignore when LS RPC unavailable.
  }
  return null;
}

// ---------------------------------------------------------------------------
// Model metadata & token estimation
// ---------------------------------------------------------------------------

const EFFORT_LABELS = {
  xhigh: 'XHigh',
  extra: 'Extra',
  high: 'High',
  medium: 'Medium',
  low: 'Low',
};

export function resolveModelInfo(rawModel, overrideLimit = null) {
  const raw = typeof rawModel === 'string' && rawModel.trim() ? rawModel.trim() : '';
  const lower = raw.toLowerCase();

  let displayName = raw || 'Unknown Model';
  let defaultWindow = 1_000_000;
  let compactRef = null;
  let groupHint = 'other';

  const effortMatch = lower.match(/-(xhigh|extra|high|medium|low)$/);
  const effort = effortMatch ? EFFORT_LABELS[effortMatch[1]] : null;
  const base = effortMatch ? lower.slice(0, -effortMatch[0].length) : lower;

  if (base.startsWith('gemini-4-neon') || base === 'gemini-neon') {
    displayName = 'Gemini 4 Neon';
    defaultWindow = 1_000_000;
    compactRef = 500_000;
    groupHint = 'gemini';
  } else if (base.startsWith('gemini-4-carbon') || base === 'gemini-carbon') {
    displayName = 'Gemini 4 Carbon';
    defaultWindow = 1_000_000;
    compactRef = 500_000;
    groupHint = 'gemini';
  } else if (base.startsWith('gemini-4-hydrogen') || base === 'gemini-hydrogen') {
    displayName = 'Gemini 4 Hydrogen';
    defaultWindow = 1_000_000;
    compactRef = 500_000;
    groupHint = 'gemini';
  } else if (base.startsWith('gemini-helium')) {
    displayName = 'Gemini Helium';
    defaultWindow = 1_000_000;
    compactRef = 500_000;
    groupHint = 'gemini';
  } else if (base.startsWith('gemini-')) {
    displayName = base
      .split('-')
      .map((p) => (p ? p[0].toUpperCase() + p.slice(1) : ''))
      .join(' ');
    defaultWindow = 1_000_000;
    compactRef = 500_000;
    groupHint = 'gemini';
  } else if (base.includes('claude-opus-5-5') || base.includes('claude-opus-5.5')) {
    displayName = 'Claude Opus 5.5';
    defaultWindow = 1_000_000;
    groupHint = '3p';
  } else if (base.includes('claude-sonnet-5-5') || base.includes('claude-sonnet-5.5')) {
    displayName = 'Claude Sonnet 5.5';
    defaultWindow = 1_000_000;
    groupHint = '3p';
  } else if (base.includes('claude')) {
    displayName = raw.replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
    defaultWindow = /claude-(3|4|opus-4|sonnet-4|haiku-4)/.test(base) ? 200_000 : 1_000_000;
    groupHint = '3p';
  } else if (base.includes('gpt') || base.includes('codex') || base.startsWith('o3') || base.startsWith('o4')) {
    displayName = raw;
    defaultWindow = 400_000;
    groupHint = '3p';
  } else if (base.includes('orchestrator')) {
    displayName = raw.replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
    defaultWindow = 1_000_000;
    compactRef = 500_000;
    groupHint = 'gemini';
  }

  if (effort && !displayName.includes(`(${effort})`)) {
    displayName = `${displayName} (${effort})`;
  }

  const hasOverride = Number.isFinite(overrideLimit) && overrideLimit >= 16_000;
  return {
    rawModel: raw || 'unknown',
    displayName,
    effort,
    groupHint,
    windowLimit: hasOverride ? Math.round(overrideLimit) : defaultWindow,
    defaultWindow,
    windowSource: hasOverride ? 'override' : 'estimated',
    compactRef,
  };
}

/**
 * CJK-aware lightweight token estimator (used only for relative category weights
 * and pending mid-turn text; API-reported totals stay exact).
 */
export function estimateTextTokens(text) {
  if (!text || typeof text !== 'string') return 0;
  const cjkMatches = text.match(CJK_RE);
  const cjkCount = cjkMatches ? cjkMatches.length : 0;
  const nonCjkCount = Math.max(0, text.length - cjkCount);
  return Math.max(1, Math.round(cjkCount / 1.55 + nonCjkCount / 3.85));
}

function cleanPreview(text, maxLen = 96) {
  if (!text || typeof text !== 'string') return '';
  const cleaned = text.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim();
  return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen - 1)}…` : cleaned;
}

function safeJsonLen(val) {
  if (!val) return 0;
  try {
    return JSON.stringify(val).length;
  } catch {
    return 0;
  }
}

// ---------------------------------------------------------------------------
// Transcript analyzer (cached by mtime + size + inode)
// ---------------------------------------------------------------------------

const transcriptCache = new Map();

function readJsonlRows(filePath) {
  const raw = readFileSync(filePath, 'utf-8');
  const rows = [];
  const lines = raw.split('\n');
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      rows.push(JSON.parse(trimmed));
    } catch {
      // Skip partially written trailing line during live flush.
    }
  }
  return rows;
}

function readFullRowTokenHints(fullPath, neededSteps) {
  const hints = new Map();
  if (!fullPath || neededSteps.size === 0) return hints;
  const s = statSafe(fullPath);
  if (!s.isFile || s.size <= 0 || s.size > FULL_TRANSCRIPT_MAX_BYTES) return hints;
  try {
    const raw = readFileSync(fullPath, 'utf-8');
    const lines = raw.split('\n');
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      // Fast pre-filter before JSON.parse on large full transcripts.
      const stepMatch = trimmed.match(/"step_index"\s*:\s*(\d+)/);
      if (!stepMatch) continue;
      const step = Number(stepMatch[1]);
      if (!neededSteps.has(step)) continue;
      try {
        const obj = JSON.parse(trimmed);
        const contentLen = typeof obj.content === 'string' ? estimateTextTokens(obj.content) : 0;
        const thinkLen = typeof obj.thinking === 'string' ? estimateTextTokens(obj.thinking) : 0;
        const toolsLen = obj.tool_calls ? Math.round(safeJsonLen(obj.tool_calls) / 3.85) : 0;
        hints.set(step, { content: contentLen, thinking: thinkLen, toolCalls: toolsLen, full: true });
      } catch {
        // Ignore malformed line.
      }
    }
  } catch {
    // Fallback to compact transcript weights.
  }
  return hints;
}

function computeNormalizedCategories(totalCtx, baseTokens, rawWeights) {
  const keys = ['systemTools', 'checkpoint', 'user', 'assistant', 'tools', 'system'];
  if (totalCtx <= 0) {
    return keys.map((key) => ({ key, tokens: 0, pctOfContext: 0 }));
  }

  const clampedBase = Math.max(0, Math.min(totalCtx, Math.round(baseTokens)));
  const remaining = Math.max(0, totalCtx - clampedBase);
  const weightKeys = ['checkpoint', 'user', 'assistant', 'tools', 'system'];
  const weightSum = weightKeys.reduce((acc, k) => acc + Math.max(0, rawWeights[k] || 0), 0);

  const alloc = { systemTools: clampedBase, checkpoint: 0, user: 0, assistant: 0, tools: 0, system: 0 };

  if (weightSum > 0 && remaining > 0) {
    let assigned = 0;
    const remainders = [];
    for (const k of weightKeys) {
      const exact = (Math.max(0, rawWeights[k] || 0) / weightSum) * remaining;
      const floored = Math.floor(exact);
      alloc[k] = floored;
      assigned += floored;
      remainders.push({ key: k, frac: exact - floored });
    }
    let leftover = remaining - assigned;
    remainders.sort((a, b) => b.frac - a.frac);
    for (let i = 0; i < leftover && i < remainders.length; i++) {
      alloc[remainders[i].key] += 1;
    }
  } else if (remaining > 0) {
    alloc.tools = remaining;
  }

  return keys
    .map((key) => ({
      key,
      tokens: alloc[key],
      pctOfContext: totalCtx > 0 ? alloc[key] / totalCtx : 0,
    }))
    .filter((item) => item.key !== 'checkpoint' || item.tokens > 0);
}

export function analyzeTranscript(conversationId, { overrideLimit = null } = {}) {
  if (!conversationId || !isValidConversationId(conversationId)) {
    return { ok: false, error: 'no-conversation', conversationId: conversationId || null };
  }
  const paths = resolveConversationLogPaths(conversationId);
  if (!paths) {
    return { ok: false, error: 'transcript-not-found', conversationId };
  }

  const compactStat = statSafe(paths.compactPath);
  const fullStat = paths.fullPath ? statSafe(paths.fullPath) : { size: -1, mtime: -1, ino: -1 };
  const limitKey = Number.isFinite(overrideLimit) ? Math.round(overrideLimit) : 'auto';
  const cacheKey = `${paths.compactPath}|${compactStat.mtime}:${compactStat.size}:${compactStat.ino}|${fullStat.mtime}:${fullStat.size}|${limitKey}`;

  const hit = transcriptCache.get(conversationId);
  if (hit && hit.key === cacheKey) return hit.data;

  let rows;
  try {
    rows = readJsonlRows(paths.compactPath);
  } catch (err) {
    return { ok: false, error: err?.message || 'transcript-read-failed', conversationId };
  }

  // Locate active segment (from the latest CHECKPOINT compaction onward).
  let lastCheckpointIdx = -1;
  for (let i = 0; i < rows.length; i++) {
    if (rows[i]?.type === 'CHECKPOINT') lastCheckpointIdx = i;
  }
  const activeStartIdx = lastCheckpointIdx >= 0 ? lastCheckpointIdx : 0;

  // Identify truncated rows in the active segment to refine weights using transcript_full.jsonl.
  const truncatedSteps = new Set();
  for (let i = activeStartIdx; i < rows.length; i++) {
    const r = rows[i];
    if (Array.isArray(r?.truncated_fields) && r.truncated_fields.length > 0 && Number.isInteger(r.step_index)) {
      truncatedSteps.add(r.step_index);
    }
  }
  const fullHints = readFullRowTokenHints(paths.fullPath, truncatedSteps);

  let userTurns = 0;
  let plannerSteps = 0;
  let toolCallCount = 0;
  let subagentCount = 0;
  let errorCount = 0;
  let quotaErrorCount = 0;

  let totalInputTokens = 0;
  let totalCacheReadTokens = 0;
  let totalOutputTokens = 0;
  let peakContextUsed = 0;
  let lastModel = '';
  let lastValidPlanner = null;
  let lastValidPlannerRowIdx = -1;
  let prevCtx = 0;
  let sawCheckpointSinceLastTurn = false;
  let pendingToolNames = [];

  const turns = [];
  const compactions = [];
  const contributors = [];

  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    if (!r || typeof r !== 'object') continue;

    if (r.type === 'USER_INPUT') {
      userTurns += 1;
      pendingToolNames = [];
    } else if (r.type === 'ERROR_MESSAGE') {
      errorCount += 1;
      const errText = String(r.error || r.content || '');
      if (QUOTA_ERROR_RE.test(errText)) quotaErrorCount += 1;
    } else if (r.type === 'CHECKPOINT') {
      const cpIn = Number(r.input_tokens) || 0;
      const cpCache = Number(r.cache_read_tokens) || 0;
      const cpOut = Number(r.output_tokens) || 0;
      totalInputTokens += cpIn;
      totalCacheReadTokens += cpCache;
      totalOutputTokens += cpOut;
      compactions.push({
        step: r.step_index ?? i,
        createdAt: r.created_at || '',
        preCtx: Math.max(prevCtx, cpIn + cpCache),
        postCtx: null,
        savedTokens: null,
        cpInputTokens: cpIn,
        cpCacheReadTokens: cpCache,
        cpOutputTokens: cpOut,
      });
      sawCheckpointSinceLastTurn = true;
      prevCtx = 0;
      pendingToolNames = [];
    } else if (r.type === 'PLANNER_RESPONSE') {
      plannerSteps += 1;
      const inTok = Number(r.input_tokens) || 0;
      const cacheTok = Number(r.cache_read_tokens) || 0;
      const outTok = Number(r.output_tokens) || 0;
      const ctxTok = inTok + cacheTok;
      const model = typeof r.model === 'string' && r.model ? r.model : lastModel;
      if (model) lastModel = model;

      totalInputTokens += inTok;
      totalCacheReadTokens += cacheTok;
      totalOutputTokens += outTok;
      if (ctxTok > peakContextUsed) peakContextUsed = ctxTok;

      const tcs = Array.isArray(r.tool_calls) ? r.tool_calls : [];
      const toolNames = tcs.map((t) => String(t?.name || 'tool'));
      toolCallCount += toolNames.length;
      for (const n of toolNames) {
        if (n === 'invoke_subagent') subagentCount += 1;
      }

      const delta = prevCtx > 0 && ctxTok > 0 ? ctxTok - prevCtx : 0;
      if (sawCheckpointSinceLastTurn && ctxTok > 0 && compactions.length > 0) {
        const lastCp = compactions[compactions.length - 1];
        lastCp.postCtx = ctxTok;
        lastCp.savedTokens = Math.max(0, lastCp.preCtx - ctxTok);
      }

      const turn = {
        idx: turns.length + 1,
        step: r.step_index ?? i,
        createdAt: r.created_at || '',
        model: model || 'unknown',
        inputTokens: inTok,
        cacheReadTokens: cacheTok,
        outputTokens: outTok,
        contextUsed: ctxTok,
        delta: sawCheckpointSinceLastTurn ? 0 : delta,
        cacheHitRate: ctxTok > 0 ? cacheTok / ctxTok : 0,
        toolCount: toolNames.length,
        tools: toolNames.slice(0, 8),
        hasError: Boolean(r.error),
        compactedBefore: sawCheckpointSinceLastTurn,
      };
      turns.push(turn);

      if (ctxTok > 0) {
        lastValidPlanner = turn;
        lastValidPlannerRowIdx = i;
        prevCtx = ctxTok;
        sawCheckpointSinceLastTurn = false;
      }
      pendingToolNames = toolNames;
    } else if (r.type === 'GENERIC' && i >= activeStartIdx) {
      const hint = fullHints.get(r.step_index);
      const isTruncated = Array.isArray(r.truncated_fields) && r.truncated_fields.includes('content');
      const estTokens = hint?.content || estimateTextTokens(r.content || '');
      const toolName = pendingToolNames.length > 0 ? pendingToolNames.shift() : 'tool';
      if (estTokens >= 150) {
        contributors.push({
          step: r.step_index ?? i,
          tool: toolName,
          estTokens,
          truncated: isTruncated && !hint?.full,
          fromFull: Boolean(hint?.full),
          createdAt: r.created_at || '',
          preview: cleanPreview(r.content || '', 90),
        });
      }
    }
  }

  // Estimate category weights within the active segment (from last CHECKPOINT onward).
  let firstActivePlannerIdx = -1;
  for (let i = activeStartIdx; i < rows.length; i++) {
    const r = rows[i];
    if (r?.type === 'PLANNER_RESPONSE' && (Number(r.input_tokens) || 0) + (Number(r.cache_read_tokens) || 0) > 0) {
      firstActivePlannerIdx = i;
      break;
    }
  }

  let baseSystemTokens = 0;
  const rawWeights = { checkpoint: 0, user: 0, assistant: 0, tools: 0, system: 0 };
  let pendingTokensEst = 0;

  if (firstActivePlannerIdx >= 0) {
    const firstPlanner = rows[firstActivePlannerIdx];
    const firstCtx = (Number(firstPlanner.input_tokens) || 0) + (Number(firstPlanner.cache_read_tokens) || 0);
    let preUserTokens = 0;
    let preCheckpointTokens = 0;
    let preSystemTokens = 0;
    for (let i = activeStartIdx; i < firstActivePlannerIdx; i++) {
      const r = rows[i];
      if (!r) continue;
      const hint = fullHints.get(r.step_index);
      const tok = hint?.content || estimateTextTokens(r.content || '');
      if (r.type === 'USER_INPUT') preUserTokens += tok;
      else if (r.type === 'CHECKPOINT') preCheckpointTokens += tok;
      else if (r.type === 'SYSTEM_MESSAGE' || r.type === 'ERROR_MESSAGE') preSystemTokens += tok;
    }
    baseSystemTokens = Math.max(0, firstCtx - preUserTokens - preCheckpointTokens - preSystemTokens);
    rawWeights.user += preUserTokens;
    rawWeights.checkpoint += preCheckpointTokens;
    rawWeights.system += preSystemTokens;

    // Count items up through the latest measured planner step (exclude trailing unmeasured mid-turn rows).
    const cutoffIdx = lastValidPlannerRowIdx >= firstActivePlannerIdx ? lastValidPlannerRowIdx : firstActivePlannerIdx;
    for (let i = firstActivePlannerIdx; i < cutoffIdx; i++) {
      const r = rows[i];
      if (!r) continue;
      const hint = fullHints.get(r.step_index);
      if (r.type === 'USER_INPUT') {
        rawWeights.user += hint?.content || estimateTextTokens(r.content || '');
      } else if (r.type === 'GENERIC') {
        rawWeights.tools += hint?.content || estimateTextTokens(r.content || '');
      } else if (r.type === 'SYSTEM_MESSAGE' || r.type === 'ERROR_MESSAGE') {
        rawWeights.system += hint?.content || estimateTextTokens(r.content || r.error || '');
      } else if (r.type === 'PLANNER_RESPONSE') {
        const txtTok = hint?.content || estimateTextTokens(r.content || '');
        const thinkTok = hint?.thinking || estimateTextTokens(r.thinking || '');
        const tcTok = hint?.toolCalls || Math.round(safeJsonLen(r.tool_calls) / 3.85);
        rawWeights.assistant += Math.max(Number(r.output_tokens) || 0, txtTok + thinkTok + tcTok);
      }
    }

    // Trailing items landed after the last measured API call (mid-turn pending context).
    for (let i = cutoffIdx + 1; i < rows.length; i++) {
      const r = rows[i];
      if (!r) continue;
      const hint = fullHints.get(r.step_index);
      if (r.type === 'USER_INPUT' || r.type === 'GENERIC' || r.type === 'SYSTEM_MESSAGE') {
        pendingTokensEst += hint?.content || estimateTextTokens(r.content || '');
      }
    }
  } else {
    // Conversation hasn't completed its first planner step yet.
    for (const r of rows) {
      if (r?.type === 'USER_INPUT' || r?.type === 'GENERIC' || r?.type === 'SYSTEM_MESSAGE') {
        pendingTokensEst += estimateTextTokens(r.content || '');
      }
    }
  }

  const latestContextUsed = lastValidPlanner ? lastValidPlanner.contextUsed : 0;
  const modelInfo = resolveModelInfo(lastModel, overrideLimit);
  const categories = computeNormalizedCategories(latestContextUsed, baseSystemTokens, rawWeights);
  const usedFraction = modelInfo.windowLimit > 0 ? latestContextUsed / modelInfo.windowLimit : 0;
  const compactRefFraction =
    modelInfo.compactRef && modelInfo.compactRef > 0 ? latestContextUsed / modelInfo.compactRef : null;

  const totalPromptTokens = totalInputTokens + totalCacheReadTokens;
  const sessionCacheHitRate = totalPromptTokens > 0 ? totalCacheReadTokens / totalPromptTokens : 0;

  // Sort top context contributors descending.
  contributors.sort((a, b) => b.estTokens - a.estTokens);
  const topContributors = contributors.slice(0, 10);

  const turnsTruncated = turns.length > MAX_RETURNED_TURNS;
  const visibleTurns = turnsTruncated ? turns.slice(-MAX_RETURNED_TURNS) : turns;

  const lastRow = rows.length > 0 ? rows[rows.length - 1] : null;
  const firstRow = rows.length > 0 ? rows[0] : null;

  const result = {
    ok: true,
    conversationId,
    transcriptBytes: compactStat.size,
    hasFullTranscript: Boolean(paths.fullPath),
    updatedAt: compactStat.mtime > 0 ? new Date(compactStat.mtime).toISOString() : '',
    startedAt: firstRow?.created_at || '',
    lastStepAt: lastRow?.created_at || '',
    stepCount: rows.length,
    model: modelInfo,
    exact: {
      contextUsed: latestContextUsed,
      windowLimit: modelInfo.windowLimit,
      remainingTokens: Math.max(0, modelInfo.windowLimit - latestContextUsed),
      usedFraction,
      compactRefFraction,
      pendingTokensEst,
      latestInputTokens: lastValidPlanner?.inputTokens || 0,
      latestCacheReadTokens: lastValidPlanner?.cacheReadTokens || 0,
      latestOutputTokens: lastValidPlanner?.outputTokens || 0,
      latestCacheHitRate: lastValidPlanner?.cacheHitRate || 0,
      peakContextUsed,
      totalInputTokens,
      totalCacheReadTokens,
      totalOutputTokens,
      totalProcessedTokens: totalInputTokens + totalCacheReadTokens + totalOutputTokens,
      sessionCacheHitRate,
      userTurns,
      plannerSteps,
      toolCallCount,
      subagentCount,
      errorCount,
      quotaErrorCount,
      compactionCount: compactions.length,
    },
    categories,
    compactions,
    topContributors,
    turns: visibleTurns,
    totalTurnsRecorded: turns.length,
    turnsTruncated,
  };

  transcriptCache.set(conversationId, { key: cacheKey, data: result });
  if (transcriptCache.size > 32) {
    transcriptCache.delete(transcriptCache.keys().next().value);
  }
  return result;
}

// ---------------------------------------------------------------------------
// Formatting & Claude Code / Codex style ASCII snapshot renderer
// ---------------------------------------------------------------------------

export function formatTokens(n) {
  const num = Number(n) || 0;
  if (num >= 1_000_000) return `${(num / 1_000_000).toFixed(num >= 10_000_000 ? 1 : 2)}M`;
  if (num >= 1_000) return `${(num / 1_000).toFixed(num >= 100_000 ? 0 : 1)}K`;
  return String(Math.round(num));
}

export function formatPercent(frac, decimals = 1) {
  if (typeof frac !== 'number' || !Number.isFinite(frac)) return '—';
  const pct = frac * 100;
  if (pct === 0) return '0%';
  if (pct >= 100) return '100%';
  return `${pct.toFixed(decimals)}%`;
}

export function formatDuration(seconds, lang = 'zh') {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds)) return '—';
  if (seconds <= 0) return lang === 'zh' ? '即将重置' : 'now';
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  if (lang === 'zh') {
    if (d > 0) return `${d}天 ${h}小时`;
    if (h > 0) return `${h}小时 ${m}分`;
    return `${Math.max(1, m)}分`;
  }
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  return `${Math.max(1, m)}m`;
}

function makeBar(fraction, width = 20, filled = '█', empty = '░') {
  const f = clamp01(typeof fraction === 'number' && Number.isFinite(fraction) ? fraction : 0);
  const count = Math.round(f * width);
  return filled.repeat(count) + empty.repeat(Math.max(0, width - count));
}

function displayWidth(str) {
  let w = 0;
  for (const ch of String(str ?? '')) {
    w += /[\u3000-\u9fff\uac00-\ud7af\uff00-\uffef]/.test(ch) ? 2 : 1;
  }
  return w;
}

function padEndDisplay(str, targetWidth) {
  const s = String(str ?? '');
  const pad = Math.max(0, targetWidth - displayWidth(s));
  return s + ' '.repeat(pad);
}

const CAT_LABELS = {
  zh: {
    systemTools: '系统与工具',
    checkpoint: '压缩摘要',
    user: '用户消息',
    assistant: '回复与思考',
    tools: '工具返回',
    system: '系统通知',
  },
  en: {
    systemTools: 'System & tools',
    checkpoint: 'Compact summary',
    user: 'User messages',
    assistant: 'Assistant & think',
    tools: 'Tool results',
    system: 'System notices',
  },
};

export function formatAsciiSnapshot({ quota, context, conversation }, lang = 'zh') {
  const isZh = lang === 'zh';
  const lines = [];
  const barW = 20;

  lines.push(isZh ? '╭─ Antigravity 额度与上下文 ─────────────────────────╮' : '╭─ Antigravity Usage & Context ──────────────────────╮');

  // Quota section
  lines.push(isZh ? '│ [账户额度 · Exact]' : '│ [Account Quota · Exact]');
  if (quota?.ok && Array.isArray(quota.groups) && quota.groups.length > 0) {
    for (const g of quota.groups) {
      lines.push(`│  ${g.displayName}`);
      for (const b of g.buckets || []) {
        const winLabel = b.window === '5h' ? '5h    ' : b.window === 'weekly' ? 'weekly' : `${b.window.slice(0, 6).padEnd(6)}`;
        const rem = b.remainingFraction;
        const bar = makeBar(rem ?? 0, barW);
        const pct = formatPercent(rem, 1).padStart(6);
        const resetTxt =
          b.resetInSeconds !== null
            ? isZh
              ? ` · ${formatDuration(b.resetInSeconds, 'zh')}后重置`
              : ` · resets ${formatDuration(b.resetInSeconds, 'en')}`
            : '';
        lines.push(`│    ${winLabel} [${bar}] ${pct}${resetTxt}`);
      }
    }
  } else {
    lines.push(isZh ? `│  无法获取额度（${quota?.error || 'LS 未连接'}）` : `│  Quota unavailable (${quota?.error || 'LS disconnected'})`);
  }

  lines.push('├────────────────────────────────────────────────────┤');

  // Context section
  lines.push(isZh ? '│ [当前会话上下文 · Exact 总量 / ~Est. 分类]' : '│ [Session Context · Exact Totals / ~Est. Split]');
  if (context?.ok) {
    const ex = context.exact;
    const title = conversation?.title ? ` (${conversation.title})` : '';
    lines.push(`│  ${context.model.displayName}${title}`);
    const pct = formatPercent(ex.usedFraction, 1);
    const ctxBar = makeBar(ex.usedFraction, barW, '◉', '□');
    const winTag = context.model.windowSource === 'override' ? '' : '~';
    lines.push(`│  [${ctxBar}] ${formatTokens(ex.contextUsed)} / ${winTag}${formatTokens(ex.windowLimit)} (${pct})`);
    if (context.model.compactRef) {
      lines.push(
        isZh
          ? `│  压缩参考线: ${formatPercent(ex.compactRefFraction, 1)} of ~${formatTokens(context.model.compactRef)} · 已压缩 ${ex.compactionCount} 次`
          : `│  Compact ref: ${formatPercent(ex.compactRefFraction, 1)} of ~${formatTokens(context.model.compactRef)} · Compactions: ${ex.compactionCount}`
      );
    }
    lines.push(
      isZh
        ? `│  最新 Cache: ${formatTokens(ex.latestCacheReadTokens)} (${formatPercent(ex.latestCacheHitRate, 1)}) · 新输入: ${formatTokens(ex.latestInputTokens)} · 输出: ${formatTokens(ex.latestOutputTokens)}`
        : `│  Latest cache: ${formatTokens(ex.latestCacheReadTokens)} (${formatPercent(ex.latestCacheHitRate, 1)}) · New in: ${formatTokens(ex.latestInputTokens)} · Out: ${formatTokens(ex.latestOutputTokens)}`
    );
    lines.push(
      isZh
        ? `│  累计: In ${formatTokens(ex.totalInputTokens)} · Cache ${formatTokens(ex.totalCacheReadTokens)} · Out ${formatTokens(ex.totalOutputTokens)} · ${ex.userTurns} 轮 / ${ex.toolCallCount} 次工具`
        : `│  Totals: In ${formatTokens(ex.totalInputTokens)} · Cache ${formatTokens(ex.totalCacheReadTokens)} · Out ${formatTokens(ex.totalOutputTokens)} · ${ex.userTurns} turns / ${ex.toolCallCount} tools`
    );

    if (ex.contextUsed > 0 && Array.isArray(context.categories)) {
      lines.push(isZh ? '│  分类估算:' : '│  Breakdown (~est.):');
      for (const c of context.categories) {
        const label = padEndDisplay(CAT_LABELS[isZh ? 'zh' : 'en'][c.key] || c.key, isZh ? 14 : 18);
        lines.push(`│    ${label} ~${formatTokens(c.tokens).padStart(6)}  (${formatPercent(c.pctOfContext, 1).padStart(5)})`);
      }
    }
  } else {
    lines.push(isZh ? `│  无法读取会话上下文（${context?.error || '未找到'}）` : `│  Context unavailable (${context?.error || 'not found'})`);
  }

  lines.push('╰────────────────────────────────────────────────────╯');
  return lines.join('\n');
}

export async function buildSnapshot({ conversationId = null, overrideLimit = null, includeQuota = true, lang = 'zh' } = {}) {
  const convId = conversationId || process.env.ANTIGRAVITY_CONVERSATION_ID || '';
  const [quota, convMeta] = await Promise.all([
    includeQuota ? fetchQuotaSummary() : Promise.resolve(null),
    convId ? fetchConversationMeta(convId) : Promise.resolve(null),
  ]);
  const context = analyzeTranscript(convId, { overrideLimit });
  const result = {
    generatedAt: new Date().toISOString(),
    conversationId: convId || null,
    conversation: convMeta,
    quota,
    context,
  };
  return {
    ...result,
    ascii: formatAsciiSnapshot(result, lang),
  };
}
