/**
 * Usage & Context auxiliary-pane sidecar backend.
 * Serves the static web UI and read-only JSON telemetry routes backed by lib/telemetry.mjs.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SidecarApp, Response } from 'sidecar_sdk';
import {
  analyzeTranscript,
  fetchConversationMeta,
  fetchConversations,
  fetchQuotaSummary,
  findAppDataDirs,
  formatAsciiSnapshot,
  isValidConversationId,
} from '../../lib/telemetry.mjs';
import { startComposerBridge } from './cdp_bridge.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const STATIC_FILES = {
  '/styles.css': ['styles.css', 'text/css; charset=utf-8'],
  '/app.js': ['app.js', 'application/javascript; charset=utf-8'],
};

const QUOTA_CACHE_TTL_MS = 20_000;
const CONV_LIST_TTL_MS = 10_000;

let quotaCache = { data: null, fetchedAt: 0, inFlight: null };
let convListCache = { data: null, fetchedAt: 0, inFlight: null };

async function getQuota(forceRefresh = false) {
  const now = Date.now();
  if (!forceRefresh && quotaCache.data && now - quotaCache.fetchedAt < QUOTA_CACHE_TTL_MS) {
    return quotaCache.data;
  }
  if (quotaCache.inFlight) return quotaCache.inFlight;
  quotaCache.inFlight = fetchQuotaSummary()
    .then((res) => {
      quotaCache.data = res;
      quotaCache.fetchedAt = Date.now();
      return res;
    })
    .finally(() => {
      quotaCache.inFlight = null;
    });
  return quotaCache.inFlight;
}

async function getConversations(forceRefresh = false) {
  const now = Date.now();
  if (!forceRefresh && convListCache.data && now - convListCache.fetchedAt < CONV_LIST_TTL_MS) {
    return convListCache.data;
  }
  if (convListCache.inFlight) return convListCache.inFlight;
  convListCache.inFlight = fetchConversations(25)
    .then((res) => {
      convListCache.data = res;
      convListCache.fetchedAt = Date.now();
      return res;
    })
    .finally(() => {
      convListCache.inFlight = null;
    });
  return convListCache.inFlight;
}

function parseOverrideLimit(raw) {
  if (raw === undefined || raw === null || raw === '' || raw === 'auto') return null;
  const num = Number(raw);
  if (!Number.isFinite(num) || num < 16_000 || num > 10_000_000) return null;
  return Math.round(num);
}

console.log(`[usage_monitor] app data dirs: ${findAppDataDirs().join(', ') || '(none)'}`);

// Warm quota cache quietly in background.
getQuota(false).catch(() => {});

const app = new SidecarApp();

app.page('/', () => readFileSync(join(__dirname, 'index.html'), 'utf-8'));

for (const [route, [file, contentType]] of Object.entries(STATIC_FILES)) {
  app.api(
    route,
    () => new Response(readFileSync(join(__dirname, file), 'utf-8'), { contentType }),
    'GET'
  );
}

app.api(
  '/api/quota',
  async (data) => {
    const force = data?.refresh === '1' || data?.refresh === 'true';
    const quota = await getQuota(force);
    return {
      ...quota,
      cacheAgeMs: quotaCache.fetchedAt ? Math.max(0, Date.now() - quotaCache.fetchedAt) : 0,
    };
  },
  'GET'
);

app.api(
  '/api/conversations',
  async (data) => {
    const force = data?.refresh === '1' || data?.refresh === 'true';
    const list = await getConversations(force);
    return {
      currentConversationId: app.config?.conversationId || process.env.ANTIGRAVITY_CONVERSATION_ID || null,
      ...list,
    };
  },
  'GET'
);

app.api(
  '/api/snapshot',
  async (data) => {
    const requestedConv = typeof data?.conversationId === 'string' ? data.conversationId.trim() : '';
    const defaultConv = app.config?.conversationId || process.env.ANTIGRAVITY_CONVERSATION_ID || '';
    const convId = requestedConv && requestedConv !== 'current' ? requestedConv : defaultConv;
    const overrideLimit = parseOverrideLimit(data?.limit);
    const forceQuota = data?.refresh === '1' || data?.refresh === 'true';
    const lang = data?.lang === 'en' ? 'en' : 'zh';

    const quotaPromise = getQuota(forceQuota);
    const metaPromise = isValidConversationId(convId) ? fetchConversationMeta(convId) : Promise.resolve(null);
    const context = analyzeTranscript(convId, { overrideLimit });
    const [quota, convMeta] = await Promise.all([quotaPromise, metaPromise]);

    // Build compact etag so UI can skip redundant DOM rebuilds when unchanged.
    const etagSource = JSON.stringify({
      convId,
      lang,
      limit: overrideLimit || 'auto',
      qAt: quota?.fetchedAt || 0,
      qOk: quota?.ok || false,
      cAt: context?.updatedAt || '',
      cSteps: context?.stepCount || 0,
      cUsed: context?.exact?.contextUsed || 0,
      cErr: context?.error || '',
    });
    const etag = createHash('sha256').update(etagSource).digest('hex').slice(0, 24);
    if (data?.etag && data.etag === etag && !forceQuota) {
      return { unchanged: true, etag, conversationId: convId || null, serverTime: Date.now() };
    }

    const payload = {
      generatedAt: new Date().toISOString(),
      serverTime: Date.now(),
      etag,
      conversationId: convId || null,
      isCurrentConversation: Boolean(defaultConv && convId === defaultConv),
      conversation: convMeta,
      quota: quota
        ? {
            ok: quota.ok,
            error: quota.error || null,
            description: quota.description || '',
            groups: quota.groups || [],
            credits: quota.credits || null,
            fetchedAt: quota.fetchedAt || 0,
          }
        : null,
      context,
    };

    return {
      ...payload,
      ascii: formatAsciiSnapshot(payload, lang),
      rawQuota: quota?.raw ?? null,
    };
  },
  'GET'
);

app.run();

// Also attach the Claude Code style composer ring + popover via loopback CDP
// when Antigravity Desktop exposes DevToolsActivePort (gracefully idles otherwise).
const composerBridge = startComposerBridge({
  handleRequest: async (req) => {
    const convId = typeof req.conversationId === 'string' ? req.conversationId.trim() : '';
    const overrideLimit = parseOverrideLimit(req.limit);
    const forceQuota = req.type === 'refresh';
    const lang = req.lang === 'en' ? 'en' : 'zh';
    const quotaPromise = getQuota(forceQuota);
    const metaPromise = isValidConversationId(convId) ? fetchConversationMeta(convId) : Promise.resolve(null);
    const context = analyzeTranscript(convId, { overrideLimit });
    const [quota, conversation] = await Promise.all([quotaPromise, metaPromise]);
    const payload = {
      generatedAt: new Date().toISOString(),
      conversationId: convId || null,
      conversation,
      quota: quota
        ? {
            ok: quota.ok,
            error: quota.error || null,
            description: quota.description || '',
            groups: quota.groups || [],
            credits: quota.credits || null,
            fetchedAt: quota.fetchedAt || 0,
          }
        : null,
      context,
    };
    return {
      ...payload,
      ascii: formatAsciiSnapshot(payload, lang),
    };
  },
});

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    void composerBridge.shutdown().finally(() => process.exit(0));
  });
}
