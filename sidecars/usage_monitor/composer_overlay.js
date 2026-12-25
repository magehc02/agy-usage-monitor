/**
 * Shadow DOM composer context-ring + quota/context popover for Antigravity Desktop.
 * Inspired by Claude Code (/context, /usage) and Codex (/status).
 *
 * Mounts on document.body as a position:fixed overlay tracked to the composer card's
 * bottom-right toolbar — zero DOM mutations inside React's fiber tree.
 * Zero external dependencies.
 */
export function buildComposerOverlayScript(bindingName = '__umContextCall') {
  const serializedBinding = JSON.stringify(String(bindingName || '__umContextCall'));

  return `(() => {
  'use strict';

  try {
    if (typeof window.__umComposerDispose === 'function') {
      window.__umComposerDispose();
    }
  } catch (_) {}

  const BINDING = ${serializedBinding};
  const HOST_ATTR = 'data-um-composer-host';
  const STORAGE_LANG = 'um:composer:lang:v1';
  const STORAGE_LIMIT = 'um:composer:limit:v1';
  const POLL_MS = 2200;
  const QUOTA_REFRESH_MS = 25000;
  const TRACK_POLL_MS = 600;

  let disposed = false;
  let popoverOpen = false;
  let reqSeq = 0;
  const pending = new Map();
  let lastSnapshot = null;
  let lastQuotaFetchAt = 0;
  let currentConvId = '';
  let lastAnchorKey = '';
  let rafId = 0;
  let isFetching = false;
  let lastFetchError = '';

  function readStorage(k, fb) {
    try {
      const v = window.localStorage ? window.localStorage.getItem(k) : null;
      return v === null ? fb : v;
    } catch (_) { return fb; }
  }
  function writeStorage(k, v) {
    try { if (window.localStorage) window.localStorage.setItem(k, v); } catch (_) {}
  }

  let lang = readStorage(STORAGE_LANG, 'zh') === 'en' ? 'en' : 'zh';
  let limitOverride = readStorage(STORAGE_LIMIT, 'auto');

  const I18N = {
    zh: {
      title: '上下文与额度',
      remaining: '剩余',
      used: '已用',
      ctxLeft: '上下文剩余',
      compactRef: (pct, lim) => \`压缩线 \${pct} / ~\${lim}\`,
      compactions: (n) => \`已压缩 \${n} 次\`,
      noConvTitle: '当前尚未开始对话',
      noConvSub: '发送首条消息后，这里会实时显示上下文剩余与占比',
      quotaTitle: '账户额度',
      quotaUnavailable: '暂无法获取额度',
      win5h: '5h',
      winWeekly: '周额度',
      resetIn: (d) => \`\${d}后重置\`,
      resetSoon: '即将重置',
      active: '当前',
      cache: 'Cache 命中',
      newIn: '新输入',
      out: '输出',
      activity: '活动',
      turnsTools: (t, tc) => \`\${t} 轮 · \${tc} 工具\`,
      pending: (tok) => \`本轮进行中 +~\${tok} 待计入\`,
      copy: '复制快照',
      copied: '已复制',
      copyFail: '复制失败',
      refresh: '刷新',
      close: '关闭',
      honesty: 'Exact: 额度/Token · ~Est.: 拆分/上限',
      cats: {
        systemTools: '系统/工具',
        checkpoint: '压缩摘要',
        user: '用户',
        assistant: '回复/思考',
        tools: '工具返回',
        system: '通知',
        free: '剩余',
      },
      pace: {
        'on-track': '正常',
        elevated: '偏快',
        high: '紧张',
        'reset-soon': '将刷新',
      },
      ringTitle: (pct, rem) => \`上下文占用 \${pct} · 剩余 \${rem}（点击展开）\`,
      ringIdleTitle: '查看账户额度与上下文（点击展开）',
    },
    en: {
      title: 'Context & Usage',
      remaining: 'left',
      used: 'used',
      ctxLeft: 'Context remaining',
      compactRef: (pct, lim) => \`Compact \${pct} / ~\${lim}\`,
      compactions: (n) => \`\${n} compact\${n === 1 ? '' : 's'}\`,
      noConvTitle: 'No active conversation yet',
      noConvSub: 'Send a message to track live context usage and remaining space',
      quotaTitle: 'Account Usage',
      quotaUnavailable: 'Quota unavailable',
      win5h: '5h',
      winWeekly: 'Weekly',
      resetIn: (d) => \`resets \${d}\`,
      resetSoon: 'resetting',
      active: 'Active',
      cache: 'Cache hit',
      newIn: 'New in',
      out: 'Out',
      activity: 'Activity',
      turnsTools: (t, tc) => \`\${t}t · \${tc} tools\`,
      pending: (tok) => \`Mid-turn +~\${tok} pending\`,
      copy: 'Copy snapshot',
      copied: 'Copied',
      copyFail: 'Copy failed',
      refresh: 'Refresh',
      close: 'Close',
      honesty: 'Exact: quota/tokens · ~Est.: split/limit',
      cats: {
        systemTools: 'System',
        checkpoint: 'Summary',
        user: 'User',
        assistant: 'Assistant',
        tools: 'Tools',
        system: 'Notices',
        free: 'Free',
      },
      pace: {
        'on-track': 'On pace',
        elevated: 'Fast',
        high: 'High',
        'reset-soon': 'Soon',
      },
      ringTitle: (pct, rem) => \`Context \${pct} used · \${rem} left (click to expand)\`,
      ringIdleTitle: 'View usage & context (click to expand)',
    },
  };

  const t = () => I18N[lang];
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  function fmtTok(n) {
    const num = Number(n) || 0;
    if (num >= 1_000_000) return (num / 1_000_000).toFixed(num >= 10_000_000 ? 1 : 2) + 'M';
    if (num >= 1_000) return (num / 1_000).toFixed(num >= 100_000 ? 0 : 1) + 'K';
    return String(Math.round(num));
  }
  function fmtPct(frac, dec = 1) {
    if (typeof frac !== 'number' || !Number.isFinite(frac)) return '—';
    const p = frac * 100;
    if (p <= 0) return '0%';
    if (p >= 100) return '100%';
    return p.toFixed(dec) + '%';
  }
  function fmtDuration(sec) {
    if (typeof sec !== 'number' || !Number.isFinite(sec)) return '—';
    if (sec <= 0) return t().resetSoon;
    const d = Math.floor(sec / 86400);
    const h = Math.floor((sec % 86400) / 3600);
    const m = Math.floor((sec % 3600) / 60);
    if (lang === 'zh') {
      if (d > 0) return d + '天' + h + '小时';
      if (h > 0) return h + '小时' + m + '分';
      return Math.max(1, m) + '分';
    }
    if (d > 0) return d + 'd ' + h + 'h';
    if (h > 0) return h + 'h ' + m + 'm';
    return Math.max(1, m) + 'm';
  }
  function usedTone(frac) {
    if (frac >= 0.80) return 'crit';
    if (frac >= 0.50) return 'warn';
    return 'ok';
  }
  function remTone(frac) {
    if (frac === null || frac === undefined) return 'ok';
    if (frac <= 0.12) return 'crit';
    if (frac <= 0.30) return 'warn';
    return 'ok';
  }

  // ---------- Bridge RPC ----------
  window.__umComposerResolve = (id, payload) => {
    const entry = pending.get(id);
    if (!entry) return;
    pending.delete(id);
    clearTimeout(entry.timer);
    entry.resolve(payload);
  };

  function callBackend(type, payload = {}) {
    return new Promise((resolve, reject) => {
      const fn = window[BINDING];
      if (typeof fn !== 'function') {
        reject(new Error('binding-unavailable'));
        return;
      }
      const id = ++reqSeq;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error('timeout'));
      }, 4500);
      pending.set(id, { resolve, reject, timer });
      try {
        fn(JSON.stringify({ id, type, ...payload }));
      } catch (err) {
        pending.delete(id);
        clearTimeout(timer);
        reject(err);
      }
    });
  }

  // ---------- Active conversation detection ----------
  function detectConversationId() {
    const pathMatch = location.pathname.match(/^\\/c\\/([^/?#]+)/);
    if (pathMatch && pathMatch[1]) {
      try { return decodeURIComponent(pathMatch[1]); } catch (_) { return pathMatch[1]; }
    }
    const qp = new URLSearchParams(location.search);
    if (qp.get('conversationId')) return qp.get('conversationId');
    return '';
  }

  // ---------- Theme detection ----------
  function detectTheme() {
    try {
      const probe = document.createElement('span');
      probe.style.cssText = 'position:fixed;left:-9999px;visibility:hidden;color:var(--background, #0f1216)';
      document.documentElement.appendChild(probe);
      const c = getComputedStyle(probe).color;
      probe.remove();
      const nums = (c.match(/[\\d.]+/g) || []).map(Number);
      if (nums.length >= 3) {
        const scale = c.startsWith('color(') ? 1 : 255;
        const [r, g, b] = nums.slice(0, 3).map((v) => v / scale);
        const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        return lum < 0.5 ? 'dark' : 'light';
      }
    } catch (_) {}
    return window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  }

  // ---------- Shadow DOM host & styles ----------
  const host = document.createElement('div');
  host.setAttribute(HOST_ATTR, '1');
  host.style.cssText = 'position:fixed;top:-200px;left:-200px;z-index:35;display:none;pointer-events:auto;';
  const shadow = host.attachShadow({ mode: 'open' });

  const CSS = \`
    :host {
      --um-bg: #141418;
      --um-surface: #1b1c22;
      --um-fg: #f4f5f7;
      --um-fg2: #c8cbd2;
      --um-muted: #8b8f99;
      --um-border: rgba(255,255,255,0.10);
      --um-border-strong: rgba(255,255,255,0.16);
      --um-hover: rgba(255,255,255,0.07);
      --um-track: rgba(255,255,255,0.12);
      --um-primary: #3b82f6;
      --um-ok: #34d399;
      --um-warn: #fbbf24;
      --um-crit: #f87171;
      --um-shadow: 0 18px 46px rgba(0,0,0,0.52), 0 0 0 1px rgba(255,255,255,0.06);
      --cat-systemTools: #818cf8;
      --cat-checkpoint: #c084fc;
      --cat-user: #2dd4bf;
      --cat-assistant: #60a5fa;
      --cat-tools: #fbbf24;
      --cat-system: #fb7185;
      --font: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", system-ui, sans-serif;
      --mono: "Google Sans Code", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      font-family: var(--font);
      color: var(--um-fg);
      font-size: 12px;
      line-height: 1.4;
      -webkit-font-smoothing: antialiased;
    }
    :host([data-theme="light"]) {
      --um-bg: #ffffff;
      --um-surface: #f4f5f7;
      --um-fg: #14171a;
      --um-fg2: #374151;
      --um-muted: #64707d;
      --um-border: rgba(15,23,42,0.10);
      --um-border-strong: rgba(15,23,42,0.18);
      --um-hover: rgba(15,23,42,0.06);
      --um-track: rgba(15,23,42,0.11);
      --um-primary: #2563eb;
      --um-ok: #16a34a;
      --um-warn: #d97706;
      --um-crit: #dc2626;
      --um-shadow: 0 16px 40px rgba(15,23,42,0.16), 0 0 0 1px rgba(15,23,42,0.06);
      --cat-systemTools: #6366f1;
      --cat-checkpoint: #9333ea;
      --cat-user: #0d9488;
      --cat-assistant: #2563eb;
      --cat-tools: #d97706;
      --cat-system: #e11d48;
    }
    * { box-sizing: border-box; }
    button { font: inherit; color: inherit; background: none; border: none; padding: 0; cursor: pointer; }
    .mono { font-family: var(--mono); font-variant-numeric: tabular-nums; }

    /* Composer trigger pill */
    .trigger {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      height: 26px;
      padding: 0 7px 0 5px;
      border-radius: 999px;
      color: var(--um-fg2);
      background: transparent;
      border: 1px solid transparent;
      transition: background 120ms ease, border-color 120ms ease, color 120ms ease;
      white-space: nowrap;
      user-select: none;
    }
    .trigger:hover, .trigger[aria-expanded="true"] {
      background: var(--um-hover);
      border-color: var(--um-border);
      color: var(--um-fg);
    }
    .trigger.compact { padding: 0 5px; gap: 0; }
    .trigger.compact .trig-pct { display: none; }
    .ring-sm { width: 15px; height: 15px; flex: none; display: block; transform: rotate(-90deg); }
    .ring-track { fill: none; stroke: var(--um-track); stroke-width: 2.3; }
    .ring-val { fill: none; stroke-width: 2.3; stroke-linecap: round; transition: stroke-dashoffset 220ms ease, stroke 180ms ease; }
    .ring-val.ok { stroke: var(--um-ok); }
    .ring-val.warn { stroke: var(--um-warn); }
    .ring-val.crit { stroke: var(--um-crit); }
    .ring-val.idle { stroke: var(--um-muted); opacity: 0.45; }
    .trig-pct {
      font-family: var(--mono);
      font-variant-numeric: tabular-nums;
      font-size: 11px;
      font-weight: 500;
      letter-spacing: -0.01em;
    }
    .trig-pct.ok { color: var(--um-fg2); }
    .trig-pct.warn { color: var(--um-warn); }
    .trig-pct.crit { color: var(--um-crit); }
    .trig-pct.idle { color: var(--um-muted); }

    /* Popover */
    .popover {
      position: fixed;
      width: 316px;
      max-width: calc(100vw - 16px);
      max-height: calc(100vh - 24px);
      overflow-y: auto;
      background: var(--um-bg);
      border: 1px solid var(--um-border-strong);
      border-radius: 12px;
      box-shadow: var(--um-shadow);
      padding: 11px 12px 10px;
      z-index: 2147483000;
      display: none;
      backdrop-filter: blur(16px);
      scrollbar-width: thin;
    }
    .popover.open { display: block; }

    .pop-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      margin-bottom: 9px;
    }
    .pop-title-wrap { display: flex; align-items: center; gap: 6px; min-width: 0; }
    .pop-title { font-size: 12.5px; font-weight: 600; white-space: nowrap; }
    .model-badge {
      font-size: 10px;
      padding: 1px 6px;
      border-radius: 999px;
      background: var(--um-surface);
      border: 1px solid var(--um-border);
      color: var(--um-muted);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      max-width: 126px;
    }
    .head-actions { display: flex; align-items: center; gap: 3px; flex: none; }
    .mini-btn {
      height: 21px;
      padding: 0 5px;
      border-radius: 5px;
      font-size: 10.5px;
      color: var(--um-muted);
      border: 1px solid transparent;
      display: inline-flex;
      align-items: center;
      justify-content: center;
    }
    .mini-btn:hover { background: var(--um-hover); color: var(--um-fg); border-color: var(--um-border); }
    .mini-btn.spinning svg { animation: um-spin 0.7s linear infinite; }
    @keyframes um-spin { to { transform: rotate(360deg); } }

    /* Context Hero */
    .ctx-box {
      background: var(--um-surface);
      border: 1px solid var(--um-border);
      border-radius: 9px;
      padding: 9px 10px;
      margin-bottom: 9px;
    }
    .ctx-hero {
      display: flex;
      align-items: center;
      gap: 10px;
      margin-bottom: 8px;
    }
    .ring-lg-wrap { position: relative; width: 48px; height: 48px; flex: none; }
    .ring-lg { width: 48px; height: 48px; transform: rotate(-90deg); display: block; }
    .ring-lg-track { fill: none; stroke: var(--um-track); stroke-width: 4.5; }
    .ring-lg-val { fill: none; stroke-width: 4.5; stroke-linecap: round; transition: stroke-dashoffset 240ms ease; }
    .ring-lg-val.ok { stroke: var(--um-ok); }
    .ring-lg-val.warn { stroke: var(--um-warn); }
    .ring-lg-val.crit { stroke: var(--um-crit); }
    .ring-lg-center {
      position: absolute;
      inset: 0;
      display: flex;
      align-items: center;
      justify-content: center;
      font-family: var(--mono);
      font-size: 11px;
      font-weight: 700;
    }
    .ctx-info { min-width: 0; flex: 1 1 auto; }
    .ctx-rem-line { display: flex; align-items: baseline; gap: 5px; }
    .ctx-rem-label { font-size: 10.5px; color: var(--um-muted); }
    .ctx-rem-val { font-family: var(--mono); font-size: 17px; font-weight: 700; letter-spacing: -0.02em; line-height: 1.1; }
    .ctx-used-sub { font-size: 10.5px; color: var(--um-fg2); margin-top: 2px; }
    .ctx-compact-sub { font-size: 10px; color: var(--um-muted); margin-top: 1px; }

    /* Stacked bar + mini matrix */
    .stk-bar {
      position: relative;
      height: 7px;
      border-radius: 999px;
      background: var(--um-track);
      margin-bottom: 7px;
      overflow: visible;
    }
    .stk-inner { display: flex; height: 100%; width: 100%; border-radius: 999px; overflow: hidden; }
    .stk-seg { height: 100%; }
    .stk-mark {
      position: absolute;
      top: -2px;
      bottom: -2px;
      width: 2px;
      border-radius: 1px;
      background: var(--cat-checkpoint);
      transform: translateX(-1px);
    }

    .cat-legend {
      display: flex;
      flex-wrap: wrap;
      gap: 3px 8px;
      font-size: 10px;
      color: var(--um-muted);
      margin-bottom: 7px;
    }
    .cat-item { display: inline-flex; align-items: center; gap: 3px; }
    .sw { width: 6px; height: 6px; border-radius: 1.5px; flex: none; }

    .kpi-strip {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 4px;
      padding-top: 6px;
      border-top: 1px solid var(--um-border);
      font-size: 10px;
    }
    .kpi-k { color: var(--um-muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .kpi-v { font-family: var(--mono); font-weight: 600; color: var(--um-fg2); white-space: nowrap; }

    .limit-row {
      display: flex;
      align-items: center;
      gap: 3px;
      margin-top: 6px;
    }
    .limit-btn {
      flex: 1 1 auto;
      font-size: 9.5px;
      padding: 2px 3px;
      border-radius: 4px;
      color: var(--um-muted);
      background: transparent;
      border: 1px solid transparent;
    }
    .limit-btn:hover { background: var(--um-hover); color: var(--um-fg); }
    .limit-btn.active {
      background: var(--um-bg);
      color: var(--um-fg);
      border-color: var(--um-border-strong);
      font-weight: 600;
    }

    .pending-note {
      margin-top: 5px;
      font-size: 10px;
      color: var(--um-primary);
    }

    /* Quota section */
    .sec-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      font-size: 10px;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      color: var(--um-muted);
      margin: 2px 0 5px;
    }
    .q-group {
      background: var(--um-surface);
      border: 1px solid var(--um-border);
      border-radius: 9px;
      padding: 7px 9px;
    }
    .q-group + .q-group { margin-top: 6px; }
    .q-group.active { border-color: color-mix(in srgb, var(--um-primary) 45%, var(--um-border)); }
    .q-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      font-size: 11px;
      font-weight: 600;
      margin-bottom: 5px;
    }
    .q-pill {
      font-size: 9.5px;
      padding: 0 5px;
      border-radius: 999px;
      background: color-mix(in srgb, var(--um-primary) 16%, transparent);
      color: var(--um-primary);
      font-weight: 600;
    }
    .q-row + .q-row { margin-top: 6px; }
    .q-row-top {
      display: flex;
      align-items: center;
      gap: 6px;
      font-size: 10.5px;
    }
    .q-win { width: 38px; color: var(--um-muted); flex: none; }
    .q-bar {
      position: relative;
      flex: 1 1 auto;
      height: 6px;
      border-radius: 999px;
      background: var(--um-track);
      overflow: visible;
    }
    .q-fill { height: 100%; border-radius: 999px; transition: width 220ms ease; }
    .q-fill.ok { background: var(--um-ok); }
    .q-fill.warn { background: var(--um-warn); }
    .q-fill.crit { background: var(--um-crit); }
    .q-tick {
      position: absolute;
      top: -2px;
      bottom: -2px;
      width: 1.5px;
      background: var(--um-fg);
      opacity: 0.45;
    }
    .q-pct { width: 40px; text-align: right; font-family: var(--mono); font-weight: 600; flex: none; }
    .q-pct.ok { color: var(--um-ok); }
    .q-pct.warn { color: var(--um-warn); }
    .q-pct.crit { color: var(--um-crit); }
    .q-sub {
      display: flex;
      justify-content: space-between;
      font-size: 9.5px;
      color: var(--um-muted);
      margin-top: 2px;
      padding-left: 44px;
    }
    .empty-msg {
      text-align: center;
      padding: 10px 6px;
      color: var(--um-muted);
      font-size: 11px;
    }
    .empty-msg strong { display: block; color: var(--um-fg2); margin-bottom: 2px; }

    .pop-foot {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      margin-top: 8px;
      padding-top: 7px;
      border-top: 1px solid var(--um-border);
      font-size: 9.5px;
      color: var(--um-muted);
    }
    .foot-btn {
      font-size: 10px;
      padding: 2px 7px;
      border-radius: 5px;
      border: 1px solid var(--um-border);
      background: var(--um-surface);
      color: var(--um-fg2);
      white-space: nowrap;
    }
    .foot-btn:hover { background: var(--um-hover); color: var(--um-fg); }

    @media (prefers-reduced-motion: reduce) {
      .ring-val, .ring-lg-val, .q-fill { transition: none; }
      .mini-btn.spinning svg { animation: none; }
    }
  \`;

  const styleEl = document.createElement('style');
  styleEl.textContent = CSS;
  shadow.appendChild(styleEl);

  const trigBtn = document.createElement('button');
  trigBtn.type = 'button';
  trigBtn.className = 'trigger';
  trigBtn.setAttribute('aria-haspopup', 'dialog');
  trigBtn.setAttribute('aria-expanded', 'false');
  const SMALL_R = 6;
  const SMALL_C = 2 * Math.PI * SMALL_R;
  trigBtn.innerHTML = \`
    <svg class="ring-sm" viewBox="0 0 16 16" aria-hidden="true">
      <circle class="ring-track" cx="8" cy="8" r="\${SMALL_R}"/>
      <circle class="ring-val idle" id="um-ring-arc" cx="8" cy="8" r="\${SMALL_R}" stroke-dasharray="\${SMALL_C.toFixed(2)}" stroke-dashoffset="\${SMALL_C.toFixed(2)}"/>
    </svg>
    <span class="trig-pct idle" id="um-ring-pct">—</span>
  \`;
  shadow.appendChild(trigBtn);

  const popover = document.createElement('div');
  popover.className = 'popover';
  popover.setAttribute('role', 'dialog');
  popover.setAttribute('aria-label', 'Context and usage');
  shadow.appendChild(popover);

  document.body.appendChild(host);

  const ringArcEl = shadow.getElementById('um-ring-arc');
  const ringPctEl = shadow.getElementById('um-ring-pct');

  // ---------- Render ----------
  function syncTheme() {
    host.setAttribute('data-theme', detectTheme());
  }

  function renderRing() {
    const tr = t();
    const ctx = lastSnapshot?.context;
    if (ctx && ctx.ok && ctx.exact && ctx.exact.contextUsed > 0) {
      const frac = Math.max(0, Math.min(1, ctx.exact.usedFraction || 0));
      const tone = usedTone(frac);
      const offset = SMALL_C * (1 - Math.max(0.03, frac));
      ringArcEl.setAttribute('class', 'ring-val ' + tone);
      ringArcEl.style.strokeDashoffset = offset.toFixed(2);
      const pctText = frac < 0.01 ? '<1%' : Math.round(frac * 100) + '%';
      ringPctEl.textContent = pctText;
      ringPctEl.className = 'trig-pct ' + tone;
      trigBtn.title = tr.ringTitle(fmtPct(frac, 1), fmtTok(ctx.exact.remainingTokens));
    } else {
      ringArcEl.setAttribute('class', 'ring-val idle');
      ringArcEl.style.strokeDashoffset = SMALL_C.toFixed(2);
      ringPctEl.textContent = '—';
      ringPctEl.className = 'trig-pct idle';
      trigBtn.title = tr.ringIdleTitle;
    }
  }

  function renderPopover() {
    if (!popoverOpen) return;
    const tr = t();
    const snap = lastSnapshot;
    const ctx = snap?.context;
    const q = snap?.quota;

    const modelBadge = ctx?.ok && ctx.model?.displayName
      ? \`<span class="model-badge" title="\${esc(ctx.model.rawModel || '')}">\${esc(ctx.model.displayName)}</span>\`
      : '';

    let ctxHtml = '';
    if (ctx && ctx.ok && ctx.exact) {
      const ex = ctx.exact;
      const frac = Math.max(0, Math.min(1, ex.usedFraction || 0));
      const tone = usedTone(frac);
      const lgR = 20;
      const lgC = 2 * Math.PI * lgR;
      const lgOff = lgC * (1 - (ex.contextUsed > 0 ? Math.max(0.02, frac) : 0));
      const winPrefix = ctx.model.windowSource === 'override' ? '' : '~';

      const segs = (ctx.categories || [])
        .filter((c) => c.tokens > 0)
        .map((c) => \`<span class="stk-seg" style="width:\${Math.min(100, Math.max(0.6, (c.tokens / (ex.windowLimit || 1)) * 100)).toFixed(2)}%;background:var(--cat-\${esc(c.key)})" title="\${esc(tr.cats[c.key] || c.key)}: ~\${fmtTok(c.tokens)}"></span>\`)
        .join('');
      const compactMark = ctx.model.compactRef && ctx.model.compactRef < ex.windowLimit
        ? \`<span class="stk-mark" style="left:\${((ctx.model.compactRef / ex.windowLimit) * 100).toFixed(1)}%" title="\${esc(tr.compactRef(fmtPct(ex.compactRefFraction, 1), fmtTok(ctx.model.compactRef)))}"></span>\`
        : '';

      const legend = (ctx.categories || [])
        .filter((c) => c.tokens > 0)
        .map((c) => \`<span class="cat-item"><span class="sw" style="background:var(--cat-\${esc(c.key)})"></span>\${esc(tr.cats[c.key] || c.key)} <span class="mono">~\${fmtTok(c.tokens)}</span></span>\`)
        .join('');

      const compactLine = ctx.model.compactRef
        ? \`<div class="ctx-compact-sub mono">\${esc(tr.compactRef(fmtPct(ex.compactRefFraction, 1), fmtTok(ctx.model.compactRef)))} · \${esc(tr.compactions(ex.compactionCount))}</div>\`
        : (ex.compactionCount > 0 ? \`<div class="ctx-compact-sub mono">\${esc(tr.compactions(ex.compactionCount))}</div>\` : '');

      const pendingLine = ex.pendingTokensEst > 0
        ? \`<div class="pending-note mono">\${esc(tr.pending(fmtTok(ex.pendingTokensEst)))}</div>\`
        : '';

      const limits = [
        ['auto', 'Auto'],
        ['200000', '200K'],
        ['500000', '500K'],
        ['1000000', '1M'],
        ['2000000', '2M'],
      ].map(([v, label]) => \`<button type="button" class="limit-btn \${String(limitOverride) === v ? 'active' : ''}" data-limit="\${v}">\${label}</button>\`).join('');

      ctxHtml = \`
        <div class="ctx-box">
          <div class="ctx-hero">
            <div class="ring-lg-wrap">
              <svg class="ring-lg" viewBox="0 0 48 48" aria-hidden="true">
                <circle class="ring-lg-track" cx="24" cy="24" r="\${lgR}"/>
                <circle class="ring-lg-val \${tone}" cx="24" cy="24" r="\${lgR}" stroke-dasharray="\${lgC.toFixed(2)}" stroke-dashoffset="\${lgOff.toFixed(2)}"/>
              </svg>
              <div class="ring-lg-center">\${ex.contextUsed > 0 ? (frac < 0.01 ? '<1%' : Math.round(frac * 100) + '%') : '0%'}</div>
            </div>
            <div class="ctx-info">
              <div class="ctx-rem-line">
                <span class="ctx-rem-val">\${fmtTok(ex.remainingTokens)}</span>
                <span class="ctx-rem-label">\${esc(tr.ctxLeft)}</span>
              </div>
              <div class="ctx-used-sub mono">\${esc(tr.used)} \${fmtTok(ex.contextUsed)} / \${winPrefix}\${fmtTok(ex.windowLimit)} (\${fmtPct(frac, 1)})</div>
              \${compactLine}
            </div>
          </div>
          <div class="stk-bar"><div class="stk-inner">\${segs}</div>\${compactMark}</div>
          <div class="cat-legend">\${legend}</div>
          <div class="kpi-strip">
            <div><div class="kpi-k">\${esc(tr.cache)}</div><div class="kpi-v">\${fmtPct(ex.latestCacheHitRate, 1)}</div></div>
            <div><div class="kpi-k">\${esc(tr.newIn)} / \${esc(tr.out)}</div><div class="kpi-v">\${fmtTok(ex.latestInputTokens)} / \${fmtTok(ex.latestOutputTokens)}</div></div>
            <div><div class="kpi-k">\${esc(tr.activity)}</div><div class="kpi-v">\${esc(tr.turnsTools(ex.userTurns, ex.toolCallCount))}</div></div>
          </div>
          \${pendingLine}
          <div class="limit-row" role="group" aria-label="Window limit">\${limits}</div>
        </div>
      \`;
    } else {
      ctxHtml = \`
        <div class="ctx-box">
          <div class="empty-msg">
            <strong>\${esc(tr.noConvTitle)}</strong>
            \${esc(tr.noConvSub)}
          </div>
        </div>
      \`;
    }

    let quotaHtml = '';
    const activeGroup = ctx?.ok ? ctx.model?.groupHint : '';
    if (q && q.ok && Array.isArray(q.groups) && q.groups.length > 0) {
      quotaHtml = q.groups.map((g) => {
        const lower = (g.displayName || '').toLowerCase();
        const isCurrent = (activeGroup === 'gemini' && lower.includes('gemini')) ||
                          (activeGroup === '3p' && (lower.includes('claude') || lower.includes('gpt')));
        const rows = (g.buckets || []).map((b) => {
          const rem = typeof b.remainingFraction === 'number' ? b.remainingFraction : null;
          const tone = remTone(rem);
          const wPct = rem === null ? 0 : Math.max(0, Math.min(100, rem * 100));
          const winLbl = b.window === '5h' ? tr.win5h : b.window === 'weekly' ? tr.winWeekly : b.displayName;
          const tick = b.pace && b.window === 'weekly' && b.pace.elapsedFraction > 0.01 && b.pace.elapsedFraction < 0.99
            ? \`<span class="q-tick" style="left:\${((1 - b.pace.elapsedFraction) * 100).toFixed(1)}%"></span>\`
            : '';
          const resetAttr = b.resetAtMs ? \`data-reset-ms="\${b.resetAtMs}"\` : '';
          const resetStr = b.resetAtMs
            ? (() => {
                const secs = Math.max(0, Math.round((b.resetAtMs - Date.now()) / 1000));
                return secs <= 0 ? tr.resetSoon : tr.resetIn(fmtDuration(secs));
              })()
            : '';
          const paceStr = b.pace && tr.pace[b.pace.status] ? tr.pace[b.pace.status] : '';
          return \`
            <div class="q-row">
              <div class="q-row-top">
                <span class="q-win">\${esc(winLbl)}</span>
                <div class="q-bar"><div class="q-fill \${tone}" style="width:\${wPct.toFixed(1)}%"></div>\${tick}</div>
                <span class="q-pct \${tone}">\${rem === null ? '—' : fmtPct(rem, 1)}</span>
              </div>
              \${(resetStr || paceStr) ? \`<div class="q-sub"><span class="mono" \${resetAttr}>\${esc(resetStr)}</span><span>\${esc(paceStr)}</span></div>\` : ''}
            </div>
          \`;
        }).join('');
        return \`
          <div class="q-group \${isCurrent ? 'active' : ''}">
            <div class="q-head">
              <span>\${esc(g.displayName)}</span>
              \${isCurrent ? \`<span class="q-pill">\${esc(tr.active)}</span>\` : ''}
            </div>
            \${rows}
          </div>
        \`;
      }).join('');
    } else {
      quotaHtml = \`<div class="q-group"><div class="empty-msg"><strong>\${esc(tr.quotaUnavailable)}</strong>\${esc(lastFetchError || q?.error || '')}</div></div>\`;
    }

    popover.innerHTML = \`
      <div class="pop-head">
        <div class="pop-title-wrap">
          <span class="pop-title">\${esc(tr.title)}</span>
          \${modelBadge}
        </div>
        <div class="head-actions">
          <button type="button" class="mini-btn" id="um-lang-btn" title="中/EN">\${lang === 'zh' ? 'EN' : '中'}</button>
          <button type="button" class="mini-btn \${isFetching ? 'spinning' : ''}" id="um-ref-btn" title="\${esc(tr.refresh)}" aria-label="\${esc(tr.refresh)}">
            <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M13 8a5 5 0 1 1-1.46-3.54"/><path d="M13 3.2V6h-2.8"/></svg>
          </button>
          <button type="button" class="mini-btn" id="um-close-btn" title="\${esc(tr.close)}" aria-label="\${esc(tr.close)}">✕</button>
        </div>
      </div>
      \${ctxHtml}
      <div class="sec-head"><span>\${esc(tr.quotaTitle)}</span><span>Exact</span></div>
      \${quotaHtml}
      <div class="pop-foot">
        <span>\${esc(tr.honesty)}</span>
        <button type="button" class="foot-btn" id="um-copy-btn">\${esc(tr.copy)}</button>
      </div>
    \`;

    positionPopover();
  }

  // ---------- Composer anchoring (zero React DOM mutation!) ----------
  function findComposerAnchor() {
    // Prefer the right-side toolbar group inside the composer card (holds Turbo / Voice / Send).
    const permBtn = document.querySelector('[data-testid="permissions-selector-trigger"]');
    const cancelOrSend = document.querySelector('[data-testid="input-cancel-button"], [data-testid="input-send-button"], [data-testid="voice-start-button"]');
    const rightAnchor = (permBtn && permBtn.parentElement) || (cancelOrSend && cancelOrSend.closest('.shrink-0')) || null;

    if (rightAnchor) {
      const rr = rightAnchor.getBoundingClientRect();
      if (rr.width > 0 && rr.height > 0 && rr.bottom > 0 && rr.top < window.innerHeight) {
        const modelBtn = document.querySelector('[data-testid="model-selector-trigger"]');
        const mr = modelBtn ? modelBtn.getBoundingClientRect() : null;
        // Same horizontal band check.
        const sameRow = mr && Math.abs((mr.top + mr.height / 2) - (rr.top + rr.height / 2)) < 24;
        const gap = sameRow ? rr.left - mr.right : 200;
        if (gap >= 24) {
          return {
            top: rr.top + (rr.height - 26) / 2,
            right: window.innerWidth - rr.left + 4,
            compact: gap < 68,
          };
        }
      }
    }

    // Fallback: bottom-right corner of the composer card above the toolbar.
    const card = document.querySelector('.surface-composer-card');
    if (card) {
      const cr = card.getBoundingClientRect();
      if (cr.width > 120 && cr.height > 40 && cr.bottom > 0 && cr.top < window.innerHeight) {
        return {
          top: cr.bottom - 34,
          right: window.innerWidth - cr.right + 10,
          compact: true,
        };
      }
    }
    return null;
  }

  function updateAnchorPosition() {
    if (disposed) return;
    const anchor = findComposerAnchor();
    if (!anchor) {
      if (host.style.display !== 'none') host.style.display = 'none';
      if (popoverOpen) closePopover();
      lastAnchorKey = '';
      return;
    }
    const key = \`\${Math.round(anchor.top)}:\${Math.round(anchor.right)}:\${anchor.compact ? 1 : 0}\`;
    if (key === lastAnchorKey && host.style.display === 'inline-flex') return;
    lastAnchorKey = key;
    host.style.display = 'inline-flex';
    host.style.left = 'auto';
    host.style.top = Math.round(anchor.top) + 'px';
    host.style.right = Math.round(anchor.right) + 'px';
    trigBtn.classList.toggle('compact', anchor.compact);
    if (popoverOpen) positionPopover();
  }

  function positionPopover() {
    if (!popoverOpen) return;
    const tr = trigBtn.getBoundingClientRect();
    if (tr.width === 0) return;
    const popW = Math.min(316, window.innerWidth - 16);
    popover.style.width = popW + 'px';
    let right = window.innerWidth - tr.right;
    right = Math.max(8, Math.min(window.innerWidth - popW - 8, right));
    popover.style.left = 'auto';
    popover.style.right = Math.round(right) + 'px';
    const bottomOffset = window.innerHeight - tr.top + 8;
    popover.style.bottom = Math.max(8, Math.round(bottomOffset)) + 'px';
    popover.style.top = 'auto';
    popover.style.maxHeight = Math.max(180, Math.round(tr.top - 18)) + 'px';
  }

  function schedulePosition() {
    if (rafId || disposed) return;
    rafId = requestAnimationFrame(() => {
      rafId = 0;
      updateAnchorPosition();
    });
  }

  function openPopover() {
    popoverOpen = true;
    popover.classList.add('open');
    trigBtn.setAttribute('aria-expanded', 'true');
    syncTheme();
    renderPopover();
    refreshData(true);
  }

  function closePopover() {
    popoverOpen = false;
    popover.classList.remove('open');
    trigBtn.setAttribute('aria-expanded', 'false');
  }

  // ---------- Data polling ----------
  async function refreshData(forceQuota = false) {
    if (disposed || isFetching) return;
    isFetching = true;
    try {
      const convId = detectConversationId();
      currentConvId = convId;
      const now = Date.now();
      const shouldForce = forceQuota || (now - lastQuotaFetchAt > QUOTA_REFRESH_MS);
      const res = await callBackend(shouldForce ? 'refresh' : 'snapshot', {
        conversationId: convId,
        limit: limitOverride,
        lang,
      });
      if (res && typeof res === 'object') {
        lastSnapshot = res;
        lastFetchError = '';
        if (shouldForce || res.quota?.fetchedAt) {
          lastQuotaFetchAt = res.quota?.fetchedAt || now;
        }
      }
    } catch (err) {
      lastFetchError = String(err?.message || err);
    } finally {
      isFetching = false;
      if (!disposed) {
        renderRing();
        if (popoverOpen) renderPopover();
      }
    }
  }

  // ---------- Event listeners ----------
  trigBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    if (popoverOpen) closePopover();
    else openPopover();
  });

  popover.addEventListener('click', async (e) => {
    const target = e.target;
    if (!(target instanceof Element)) return;
    if (target.closest('#um-close-btn')) {
      closePopover();
      return;
    }
    if (target.closest('#um-lang-btn')) {
      lang = lang === 'zh' ? 'en' : 'zh';
      writeStorage(STORAGE_LANG, lang);
      renderRing();
      renderPopover();
      refreshData(false);
      return;
    }
    if (target.closest('#um-ref-btn')) {
      renderPopover();
      await refreshData(true);
      return;
    }
    if (target.closest('#um-copy-btn')) {
      const btn = shadow.getElementById('um-copy-btn');
      const text = lastSnapshot?.ascii || '';
      try {
        await navigator.clipboard.writeText(text);
        if (btn) btn.textContent = t().copied;
      } catch (_) {
        if (btn) btn.textContent = t().copyFail;
      }
      setTimeout(() => { if (btn) btn.textContent = t().copy; }, 1400);
      return;
    }
    const limBtn = target.closest('[data-limit]');
    if (limBtn) {
      limitOverride = limBtn.getAttribute('data-limit') || 'auto';
      writeStorage(STORAGE_LIMIT, limitOverride);
      await refreshData(false);
    }
  });

  function onDocPointerDown(e) {
    if (!popoverOpen) return;
    const path = typeof e.composedPath === 'function' ? e.composedPath() : [];
    if (path.includes(host) || path.includes(popover) || path.includes(trigBtn)) return;
    closePopover();
  }
  function onDocKeyDown(e) {
    if (e.key === 'Escape' && popoverOpen) {
      e.stopPropagation();
      closePopover();
    }
  }
  function onWindowResize() {
    lastAnchorKey = '';
    schedulePosition();
  }

  document.addEventListener('pointerdown', onDocPointerDown, true);
  document.addEventListener('keydown', onDocKeyDown, true);
  window.addEventListener('resize', onWindowResize, { passive: true });
  window.addEventListener('scroll', schedulePosition, { passive: true, capture: true });

  // Theme & DOM observers
  const themeObserver = new MutationObserver(syncTheme);
  themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['style', 'class', 'data-theme'] });

  const domObserver = new MutationObserver(schedulePosition);
  domObserver.observe(document.body, { childList: true, subtree: true });

  // Route & anchor watcher (catches SPA conversation switches + countdown ticks)
  const routeTimer = setInterval(() => {
    if (disposed) return;
    updateAnchorPosition();
    const conv = detectConversationId();
    if (conv !== currentConvId) {
      currentConvId = conv;
      refreshData(false);
    }
    if (popoverOpen) {
      const now = Date.now();
      for (const el of popover.querySelectorAll('[data-reset-ms]')) {
        const ms = Number(el.getAttribute('data-reset-ms'));
        if (!Number.isFinite(ms)) continue;
        const secs = Math.max(0, Math.round((ms - now) / 1000));
        el.textContent = secs <= 0 ? t().resetSoon : t().resetIn(fmtDuration(secs));
      }
    }
  }, TRACK_POLL_MS);

  const pollTimer = setInterval(() => {
    if (!disposed && !document.hidden) refreshData(false);
  }, POLL_MS);

  function onVisibility() {
    if (!document.hidden && !disposed) {
      updateAnchorPosition();
      refreshData(false);
    }
  }
  document.addEventListener('visibilitychange', onVisibility);

  // Initial boot
  syncTheme();
  updateAnchorPosition();
  refreshData(true);

  window.__umComposerInstalled = true;
  window.__umComposerDispose = () => {
    disposed = true;
    window.__umComposerInstalled = false;
    clearInterval(routeTimer);
    clearInterval(pollTimer);
    if (rafId) cancelAnimationFrame(rafId);
    themeObserver.disconnect();
    domObserver.disconnect();
    document.removeEventListener('pointerdown', onDocPointerDown, true);
    document.removeEventListener('keydown', onDocKeyDown, true);
    document.removeEventListener('visibilitychange', onVisibility);
    window.removeEventListener('resize', onWindowResize);
    window.removeEventListener('scroll', schedulePosition, { passive: true, capture: true });
    for (const entry of pending.values()) clearTimeout(entry.timer);
    pending.clear();
    host.remove();
    delete window.__umComposerResolve;
  };
})();`;
}
