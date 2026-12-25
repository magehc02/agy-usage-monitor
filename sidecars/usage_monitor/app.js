(() => {
  const SNAP_POLL_MS = 2200;
  const HIDDEN_POLL_MS = 20000;
  const COUNTDOWN_TICK_MS = 1000;

  const $ = (id) => document.getElementById(id);

  function readPref(key, fallback) {
    try {
      const v = localStorage.getItem(key);
      return v === null ? fallback : v;
    } catch {
      return fallback;
    }
  }
  function writePref(key, value) {
    try {
      localStorage.setItem(key, value);
    } catch {
      // Ignore storage denial inside sandboxed iframe.
    }
  }

  const rawSearch =
    (typeof window.__ANTIGRAVITY_SIDECAR_SEARCH__ === 'string' &&
      window.__ANTIGRAVITY_SIDECAR_SEARCH__) ||
    location.search;
  const urlParams = new URLSearchParams(rawSearch);

  const state = {
    lang: readPref('um_lang', 'zh') === 'en' ? 'en' : 'zh',
    tab: readPref('um_tab', 'overview'),
    limit: readPref('um_limit', 'auto'),
    rawKind: 'ascii',
    chartScale: readPref('um_chart_scale', 'auto'),
    selectedConv: urlParams.get('conversationId') || 'current',
    selectedTurnStep: null,
    turnsNewestFirst: true,
    etag: '',
    snapshot: null,
    conversations: [],
    lastPollOk: false,
    pollTimer: null,
    inFlight: false,
  };

  if (!['overview', 'context', 'turns', 'raw'].includes(state.tab)) state.tab = 'overview';

  const I18N = {
    zh: {
      title: '额度与上下文',
      tabOverview: '总览',
      tabContext: '上下文',
      tabTurns: '轮次',
      tabRaw: '原始',
      quotaSection: '账户额度',
      ctxSection: '当前会话上下文',
      quotaBadge: 'Exact',
      ctxBadge: 'Exact 总量 / ~Est. 拆分',
      windowLimit: '窗口上限',
      autoLabel: 'Auto',
      overrideNote: '手动覆盖',
      estimatedNote: '默认估算值',
      rawAscii: 'ASCII 快照',
      copy: '复制',
      copied: '已复制',
      copyFailed: '复制失败',
      currentConv: '当前会话',
      updated: '更新于',
      justNow: '刚刚',
      resetsIn: (t) => `${t}后重置`,
      resetSoon: '即将重置',
      win5h: '5 小时限额',
      winWeekly: '每周限额',
      remaining: '剩余',
      used: '已用',
      paceOnTrack: '节奏正常',
      paceElevated: '消耗偏快',
      paceHigh: '接近耗尽',
      paceResetSoon: '即将刷新',
      currentGroup: '当前使用',
      quotaUnavailable: '暂无法获取额度数据',
      quotaUnavailableSub: '请确认 Antigravity Language Server 正在运行',
      noConv: '未检测到当前会话日志',
      noConvSub: '在任意对话中发送消息后，上下文占用会自动显示在这里',
      ctxHealthy: '充裕',
      ctxWarn: '留意',
      ctxCrit: '偏高',
      compactRef: (pct, lim) => `压缩参考线: ${pct} of ~${lim}`,
      compactions: (n) => `已压缩 ${n} 次`,
      cacheHit: '缓存命中率',
      latestCacheSub: (avg) => `会话均值 ${avg}`,
      latestIO: '最新输入 / 输出',
      latestNewSub: (newTok, outTok) => `新输入 ${newTok} · 输出 ${outTok}`,
      cumulative: '累计 Token',
      cumSub: (inT, cT, outT) => `In ${inT} · Cache ${cT} · Out ${outT}`,
      sessionStats: '会话统计',
      sessionSub: (turns, tools, err) => `${turns} 轮 · ${tools} 工具${err ? ` · ${err} 错误` : ''}`,
      pendingNote: (tok) => `当前轮次进行中，另有约 ~${tok} token 将计入下一轮请求`,
      freeSpace: '剩余可用空间',
      hoverCell: '悬停任意方格查看分类估算',
      breakdownTitle: '分类占用明细',
      compactionHistory: '压缩历史 (CHECKPOINT)',
      contributorsTitle: '最大工具输出 (~Est.)',
      noContributors: '暂无大体积工具输出',
      truncatedTag: '已截断',
      fullTag: '完整',
      turnChartTitle: '每步上下文构成',
      scaleAuto: '自适应',
      scaleWindow: '按窗口',
      cacheLegend: 'Cache 命中',
      inputLegend: '新增 Input',
      compactLegend: '压缩点',
      newestFirst: '最新在前',
      oldestFirst: '时间正序',
      noTurns: '尚无模型推理记录',
      stepLabel: '步骤',
      deltaLabel: '增量',
      outLabel: '输出',
      toolsLabel: '工具',
      footerLive: '自动刷新 · 实时',
      footerPaused: '等待连接…',
      cats: {
        systemTools: '系统与工具',
        checkpoint: '压缩摘要',
        user: '用户消息',
        assistant: '回复与思考',
        tools: '工具返回',
        system: '系统通知',
        free: '空闲空间',
      },
      credits: 'AI Credits',
    },
    en: {
      title: 'Usage & Context',
      tabOverview: 'Overview',
      tabContext: 'Context',
      tabTurns: 'Turns',
      tabRaw: 'Raw',
      quotaSection: 'Account Quota',
      ctxSection: 'Session Context',
      quotaBadge: 'Exact',
      ctxBadge: 'Exact totals / ~Est. split',
      windowLimit: 'Window Limit',
      autoLabel: 'Auto',
      overrideNote: 'Manual override',
      estimatedNote: 'Estimated default',
      rawAscii: 'ASCII Box',
      copy: 'Copy',
      copied: 'Copied',
      copyFailed: 'Copy failed',
      currentConv: 'Current session',
      updated: 'Updated',
      justNow: 'just now',
      resetsIn: (t) => `Resets in ${t}`,
      resetSoon: 'Resetting soon',
      win5h: '5-Hour Limit',
      winWeekly: 'Weekly Limit',
      remaining: 'left',
      used: 'used',
      paceOnTrack: 'On pace',
      paceElevated: 'Burning fast',
      paceHigh: 'Near limit',
      paceResetSoon: 'Resetting',
      currentGroup: 'Active group',
      quotaUnavailable: 'Quota unavailable',
      quotaUnavailableSub: 'Check that the Antigravity Language Server is running',
      noConv: 'No conversation transcript found',
      noConvSub: 'Send a message in a conversation and live context metrics will appear here',
      ctxHealthy: 'Healthy',
      ctxWarn: 'Watch',
      ctxCrit: 'High',
      compactRef: (pct, lim) => `Compact ref: ${pct} of ~${lim}`,
      compactions: (n) => `${n} compaction${n === 1 ? '' : 's'}`,
      cacheHit: 'Cache Hit Rate',
      latestCacheSub: (avg) => `Session avg ${avg}`,
      latestIO: 'Latest In / Out',
      latestNewSub: (newTok, outTok) => `New ${newTok} · Out ${outTok}`,
      cumulative: 'Total Tokens',
      cumSub: (inT, cT, outT) => `In ${inT} · Cache ${cT} · Out ${outT}`,
      sessionStats: 'Activity',
      sessionSub: (turns, tools, err) => `${turns} turns · ${tools} tools${err ? ` · ${err} err` : ''}`,
      pendingNote: (tok) => `Mid-turn: ~${tok} pending tokens will enter the next request`,
      freeSpace: 'Free capacity',
      hoverCell: 'Hover any cell to inspect category estimate',
      breakdownTitle: 'Category Breakdown',
      compactionHistory: 'Compaction History (CHECKPOINT)',
      contributorsTitle: 'Top Tool Outputs (~Est.)',
      noContributors: 'No large tool outputs yet',
      truncatedTag: 'truncated',
      fullTag: 'full',
      turnChartTitle: 'Context per Step',
      scaleAuto: 'Fit',
      scaleWindow: 'Window',
      cacheLegend: 'Cache read',
      inputLegend: 'New input',
      compactLegend: 'Compact',
      newestFirst: 'Newest',
      oldestFirst: 'Oldest',
      noTurns: 'No planner steps recorded yet',
      stepLabel: 'Step',
      deltaLabel: 'Delta',
      outLabel: 'Out',
      toolsLabel: 'Tools',
      footerLive: 'Live polling',
      footerPaused: 'Waiting…',
      cats: {
        systemTools: 'System & tools',
        checkpoint: 'Compact summary',
        user: 'User messages',
        assistant: 'Assistant & think',
        tools: 'Tool results',
        system: 'System notices',
        free: 'Free space',
      },
      credits: 'AI Credits',
    },
  };

  const t = () => I18N[state.lang];
  const esc = (s) =>
    String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  // ---------- Host theme sync ----------
  function syncTheme() {
    const probe = document.createElement('span');
    probe.style.cssText = 'position:absolute;visibility:hidden;color:var(--background, #f6f7f9)';
    document.documentElement.appendChild(probe);
    const c = getComputedStyle(probe).color;
    probe.remove();
    const nums = (c.match(/[\d.]+/g) || []).map(Number);
    if (nums.length < 3) return;
    const scale = c.startsWith('color(') ? 1 : 255;
    const [r, g, b] = nums.slice(0, 3).map((v) => v / scale);
    const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    document.documentElement.dataset.theme = lum < 0.5 ? 'dark' : 'light';
  }
  syncTheme();
  new MutationObserver(syncTheme).observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['style'],
  });

  // ---------- Formatters ----------
  function fmtTok(n) {
    const num = Number(n) || 0;
    if (num >= 1_000_000) return `${(num / 1_000_000).toFixed(num >= 10_000_000 ? 1 : 2)}M`;
    if (num >= 1_000) return `${(num / 1_000).toFixed(num >= 100_000 ? 0 : 1)}K`;
    return String(Math.round(num));
  }
  function fmtPct(frac, dec = 1) {
    if (typeof frac !== 'number' || !Number.isFinite(frac)) return '—';
    const p = frac * 100;
    if (p <= 0) return '0%';
    if (p >= 100) return '100%';
    return `${p.toFixed(dec)}%`;
  }
  function fmtDuration(sec) {
    if (typeof sec !== 'number' || !Number.isFinite(sec)) return '—';
    if (sec <= 0) return t().resetSoon;
    const d = Math.floor(sec / 86400);
    const h = Math.floor((sec % 86400) / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = Math.floor(sec % 60);
    if (state.lang === 'zh') {
      if (d > 0) return `${d}天 ${h}小时`;
      if (h > 0) return `${h}小时 ${m}分`;
      if (m > 0) return `${m}分 ${s}秒`;
      return `${Math.max(0, s)}秒`;
    }
    if (d > 0) return `${d}d ${h}h`;
    if (h > 0) return `${h}h ${m}m`;
    if (m > 0) return `${m}m ${s}s`;
    return `${Math.max(0, s)}s`;
  }
  function fmtClock(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
  }
  function remTone(frac) {
    if (frac === null || frac === undefined) return 'ok';
    if (frac <= 0.12) return 'crit';
    if (frac <= 0.30) return 'warn';
    return 'ok';
  }
  function usedTone(frac) {
    if (frac >= 0.80) return 'crit';
    if (frac >= 0.50) return 'warn';
    return 'ok';
  }
  function catColor(key) {
    return `var(--cat-${key})`;
  }

  let toastTimer = null;
  function showToast(msg) {
    const el = $('toast');
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add('hidden'), 1800);
  }

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      showToast(t().copied);
    } catch {
      try {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.cssText = 'position:fixed;left:-9999px';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        ta.remove();
        showToast(t().copied);
      } catch {
        showToast(t().copyFailed);
      }
    }
  }

  // ---------- Networking ----------
  async function apiGet(path, { background = false } = {}) {
    const f = window.sidecar?.fetch ? window.sidecar.fetch.bind(window.sidecar) : fetch;
    const init = background
      ? { method: 'GET', headers: { 'X-Sidecar-Background-Poll': '1' } }
      : { method: 'GET' };
    const res = await f(path, init);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  }

  function effectiveConvQuery() {
    if (state.selectedConv && state.selectedConv !== 'current') return state.selectedConv;
    return window.sidecar?.conversationId || urlParams.get('conversationId') || '';
  }

  async function fetchSnapshot({ force = false, background = false } = {}) {
    if (state.inFlight && !force) return;
    state.inFlight = true;
    const refreshBtn = $('btn-refresh');
    if (force) refreshBtn.classList.add('spinning');
    try {
      const qs = new URLSearchParams();
      const conv = effectiveConvQuery();
      if (conv) qs.set('conversationId', conv);
      if (state.limit && state.limit !== 'auto') qs.set('limit', state.limit);
      qs.set('lang', state.lang);
      if (state.etag && !force) qs.set('etag', state.etag);
      if (force) qs.set('refresh', '1');

      const data = await apiGet(`/api/snapshot?${qs.toString()}`, { background });
      state.lastPollOk = true;
      if (data?.unchanged) {
        updateStatusIndicators();
        return;
      }
      state.etag = data.etag || '';
      state.snapshot = data;
      renderAll();
    } catch (err) {
      state.lastPollOk = false;
      updateStatusIndicators();
    } finally {
      state.inFlight = false;
      if (force) setTimeout(() => refreshBtn.classList.remove('spinning'), 220);
    }
  }

  async function fetchConversationsList() {
    try {
      const data = await apiGet('/api/conversations', { background: true });
      state.conversations = Array.isArray(data?.conversations) ? data.conversations : [];
      renderConversationSelect();
    } catch {
      // Non-critical.
    }
  }

  function schedulePoll() {
    clearTimeout(state.pollTimer);
    const ms = document.hidden ? HIDDEN_POLL_MS : SNAP_POLL_MS;
    state.pollTimer = setTimeout(async () => {
      await fetchSnapshot({ background: document.hidden });
      schedulePoll();
    }, ms);
  }

  // ---------- Rendering ----------
  function applyStaticStrings() {
    const tr = t();
    document.documentElement.lang = state.lang === 'zh' ? 'zh-CN' : 'en';
    $('ui-title').textContent = tr.title;
    $('btn-lang').textContent = state.lang === 'zh' ? 'EN' : '中';
    $('tab-btn-overview').childNodes[0].textContent = tr.tabOverview;
    $('tab-btn-context').textContent = tr.tabContext;
    $('tab-btn-turns').childNodes[0].textContent = tr.tabTurns;
    $('tab-btn-raw').textContent = tr.tabRaw;
    $('lbl-quota-section').textContent = tr.quotaSection;
    $('lbl-quota-badge').textContent = tr.quotaBadge;
    $('lbl-ctx-section').textContent = tr.ctxSection;
    $('lbl-ctx-badge').textContent = tr.ctxBadge;
    $('lbl-window-limit').textContent = tr.windowLimit;
    $('raw-btn-ascii').textContent = tr.rawAscii;
    $('btn-copy-raw').textContent = tr.copy;
    const autoBtn = document.querySelector('#limit-selector [data-limit="auto"]');
    if (autoBtn) autoBtn.textContent = tr.autoLabel;
    for (const btn of document.querySelectorAll('#limit-selector .seg-btn')) {
      btn.classList.toggle('active', btn.dataset.limit === String(state.limit));
    }
  }

  function updateStatusIndicators() {
    const tr = t();
    const dot = $('status-dot');
    const q = state.snapshot?.quota;
    const ctx = state.snapshot?.context;
    dot.classList.remove('warn', 'err');
    if (!state.lastPollOk) {
      dot.classList.add('err');
      $('footer-status').textContent = tr.footerPaused;
      return;
    }
    const worstRem = q?.ok
      ? Math.min(
          1,
          ...q.groups.flatMap((g) => (g.buckets || []).map((b) => (typeof b.remainingFraction === 'number' ? b.remainingFraction : 1)))
        )
      : 1;
    const ctxFrac = ctx?.ok ? ctx.exact.usedFraction : 0;
    if (worstRem <= 0.12 || ctxFrac >= 0.85) dot.classList.add('err');
    else if (worstRem <= 0.30 || ctxFrac >= 0.55) dot.classList.add('warn');
    $('footer-status').textContent = tr.footerLive;
  }

  function renderConversationSelect() {
    const tr = t();
    const sel = $('conv-select');
    const currentVal = state.selectedConv || 'current';
    const opts = [`<option value="current">${esc(tr.currentConv)}</option>`];
    const seen = new Set();
    for (const c of state.conversations) {
      if (!c.id || seen.has(c.id)) continue;
      seen.add(c.id);
      const label = (c.title || c.summary || c.id.slice(0, 8)).slice(0, 38);
      opts.push(`<option value="${esc(c.id)}">${esc(label)}</option>`);
    }
    sel.innerHTML = opts.join('');
    if ([...sel.options].some((o) => o.value === currentVal)) {
      sel.value = currentVal;
    } else {
      sel.value = 'current';
    }
  }

  function renderQuotaCards() {
    const tr = t();
    const q = state.snapshot?.quota;
    const activeGroupHint = state.snapshot?.context?.model?.groupHint || '';
    const host = $('quota-cards');

    if (q?.fetchedAt) {
      $('quota-updated').textContent = `${tr.updated} ${fmtClock(new Date(q.fetchedAt).toISOString())}`;
    } else {
      $('quota-updated').textContent = '—';
    }

    if (!q || !q.ok || !Array.isArray(q.groups) || q.groups.length === 0) {
      host.innerHTML = `<div class="empty-box"><strong>${esc(tr.quotaUnavailable)}</strong>${esc(q?.error || tr.quotaUnavailableSub)}</div>`;
      return;
    }

    const cards = q.groups.map((g) => {
      const lowerName = (g.displayName || '').toLowerCase();
      const isCurrent =
        (activeGroupHint === 'gemini' && lowerName.includes('gemini')) ||
        (activeGroupHint === '3p' && (lowerName.includes('claude') || lowerName.includes('gpt')));
      const shortModels = (g.models || []).map((m) =>
        m.replace(/^Gemini\s+/i, '').replace(/^Claude\s+/i, 'C. ')
      );
      const chips = shortModels.length
        ? `<div class="chip-row">${shortModels.map((m) => `<span class="model-tag">${esc(m)}</span>`).join('')}</div>`
        : '';

      const bucketsHtml = (g.buckets || [])
        .map((b) => {
          const rem = typeof b.remainingFraction === 'number' ? b.remainingFraction : null;
          const used = typeof b.usedFraction === 'number' ? b.usedFraction : null;
          const tone = remTone(rem);
          const label = b.window === '5h' ? tr.win5h : b.window === 'weekly' ? tr.winWeekly : b.displayName;
          const widthPct = rem === null ? 0 : Math.max(0, Math.min(100, rem * 100));
          // Show elapsed-pace marker on the remaining scale: expectedRemaining = 1 - elapsedFraction.
          const paceTick =
            b.pace && typeof b.pace.elapsedFraction === 'number' && b.window === 'weekly' && b.pace.elapsedFraction > 0.01 && b.pace.elapsedFraction < 0.99
              ? `<span class="bar-pace-tick" style="left:${((1 - b.pace.elapsedFraction) * 100).toFixed(1)}%" title="${esc(tr.paceOnTrack)}"></span>`
              : '';
          const paceText = b.pace
            ? {
                'on-track': tr.paceOnTrack,
                elevated: tr.paceElevated,
                high: tr.paceHigh,
                'reset-soon': tr.paceResetSoon,
              }[b.pace.status]
            : '';
          const resetAttr = b.resetAtMs ? `data-reset-ms="${b.resetAtMs}"` : '';
          const resetText = b.resetAtMs
            ? (() => {
                const secs = Math.max(0, Math.round((b.resetAtMs - Date.now()) / 1000));
                return secs <= 0 ? tr.resetSoon : tr.resetsIn(fmtDuration(secs));
              })()
            : '';
          return `
            <div class="bucket-row">
              <div class="bucket-top">
                <span class="bucket-label">${esc(label)}</span>
                <span class="bucket-pct ${tone}">${rem === null ? '—' : `${fmtPct(rem, 1)} ${esc(tr.remaining)}`}</span>
              </div>
              <div class="bar-track" title="${esc(`${label}: ${fmtPct(rem, 2)} ${tr.remaining}`)}">
                <div class="bar-fill ${tone}" style="width:${widthPct.toFixed(1)}%"></div>
                ${paceTick}
              </div>
              <div class="bucket-sub">
                <span class="mono" ${resetAttr}>${esc(resetText || (used !== null ? `${tr.used} ${fmtPct(used, 1)}` : ''))}</span>
                ${paceText ? `<span class="pace-pill ${b.pace.status}">${esc(paceText)}</span>` : ''}
              </div>
            </div>`;
        })
        .join('');

      return `
        <div class="card ${isCurrent ? 'highlight' : ''}">
          <div class="quota-card-head">
            <span class="quota-group-name">${esc(g.displayName)}</span>
            ${isCurrent ? `<span class="badge badge-active">${esc(tr.currentGroup)}</span>` : ''}
          </div>
          ${chips}
          ${bucketsHtml}
        </div>`;
    });

    if (q.credits != null && typeof q.credits === 'object') {
      cards.push(
        `<div class="card"><div class="quota-card-head"><span class="quota-group-name">${esc(tr.credits)}</span><span class="mono">${esc(JSON.stringify(q.credits))}</span></div></div>`
      );
    }
    host.innerHTML = cards.join('');
  }

  function buildMatrixCells(ctx, count = 100) {
    const windowLimit = ctx.exact.windowLimit || 1;
    const cats = ctx.categories || [];
    const cells = [];
    let usedCells = 0;
    for (const c of cats) {
      if (c.tokens <= 0) continue;
      const share = (c.tokens / windowLimit) * count;
      const n = Math.max(share >= 0.25 ? 1 : 0, Math.round(share));
      for (let i = 0; i < n && cells.length < count; i++) {
        cells.push({
          key: c.key,
          tokens: c.tokens,
          pctWindow: c.tokens / windowLimit,
          pctCtx: c.pctOfContext,
        });
        usedCells += 1;
      }
    }
    while (cells.length < count) {
      cells.push({
        key: 'free',
        tokens: Math.max(0, windowLimit - ctx.exact.contextUsed),
        pctWindow: Math.max(0, 1 - ctx.exact.usedFraction),
        pctCtx: 0,
      });
    }
    return { cells, usedCells };
  }

  function renderMatrixHtml(ctx, large = false) {
    const tr = t();
    const { cells } = buildMatrixCells(ctx, 100);
    const idAttr = large ? 'matrix-tip-lg' : 'matrix-tip-sm';
    const cellsHtml = cells
      .map((cell) => {
        const isFree = cell.key === 'free';
        const style = isFree ? '' : `style="background:${catColor(cell.key)}"`;
        const label = tr.cats[cell.key] || cell.key;
        const info = isFree
          ? `${label}: ~${fmtTok(cell.tokens)} (${fmtPct(cell.pctWindow, 1)})`
          : `${label}: ~${fmtTok(cell.tokens)} (${fmtPct(cell.pctWindow, 1)} / ${fmtPct(cell.pctCtx, 1)} ctx)`;
        return `<span class="matrix-cell ${isFree ? '' : 'filled'}" ${style} data-tip-target="${idAttr}" data-tip="${esc(info)}" title="${esc(info)}"></span>`;
      })
      .join('');
    return `
      <div class="matrix-wrap">
        <div class="matrix-grid ${large ? 'large' : ''}">${cellsHtml}</div>
        <div class="matrix-tooltip mono" id="${idAttr}">${esc(tr.hoverCell)}</div>
      </div>`;
  }

  function renderStackedBarHtml(ctx) {
    const limit = ctx.exact.windowLimit || 1;
    const segs = (ctx.categories || [])
      .filter((c) => c.tokens > 0)
      .map((c) => {
        const w = Math.max(0.4, (c.tokens / limit) * 100);
        return `<span class="seg" style="width:${Math.min(100, w).toFixed(2)}%;background:${catColor(c.key)}" title="${esc(t().cats[c.key] || c.key)}: ~${fmtTok(c.tokens)}"></span>`;
      })
      .join('');
    const compactMarker =
      ctx.model.compactRef && ctx.model.compactRef < limit
        ? `<span class="compact-marker" style="left:${((ctx.model.compactRef / limit) * 100).toFixed(1)}%" title="${esc(t().compactRef(fmtPct(ctx.exact.compactRefFraction, 1), fmtTok(ctx.model.compactRef)))}"></span>`
        : '';
    return `<div class="stacked-bar"><div class="stacked-inner">${segs}</div>${compactMarker}</div>`;
  }

  function renderLegendHtml(ctx) {
    const tr = t();
    const items = (ctx.categories || [])
      .filter((c) => c.tokens > 0)
      .map(
        (c) =>
          `<span class="legend-item"><span class="swatch" style="background:${catColor(c.key)}"></span><span>${esc(tr.cats[c.key] || c.key)}</span><span class="mono muted-xs">~${fmtTok(c.tokens)}</span></span>`
      );
    items.push(
      `<span class="legend-item"><span class="swatch" style="background:var(--cat-free);border:1px solid var(--cat-free-border)"></span><span>${esc(tr.cats.free)}</span><span class="mono muted-xs">${fmtTok(ctx.exact.remainingTokens)}</span></span>`
    );
    return `<div class="legend-grid">${items.join('')}</div>`;
  }

  function renderOverviewContext() {
    const tr = t();
    const ctx = state.snapshot?.context;
    const host = $('overview-context');
    if (!ctx || !ctx.ok) {
      host.innerHTML = `<div class="empty-box"><strong>${esc(tr.noConv)}</strong>${esc(tr.noConvSub)}</div>`;
      return;
    }
    const ex = ctx.exact;
    const tone = usedTone(ex.usedFraction);
    const statusLabel = tone === 'crit' ? tr.ctxCrit : tone === 'warn' ? tr.ctxWarn : tr.ctxHealthy;
    const badgeCls = tone === 'crit' ? 'badge-crit' : tone === 'warn' ? 'badge-warn' : 'badge-exact';
    const winPrefix = ctx.model.windowSource === 'override' ? '' : '~';

    const compactRow = ctx.model.compactRef
      ? `<div class="compact-note"><span>${esc(tr.compactRef(fmtPct(ex.compactRefFraction, 1), fmtTok(ctx.model.compactRef)))}</span><span>${esc(tr.compactions(ex.compactionCount))}</span></div>`
      : ex.compactionCount > 0
        ? `<div class="compact-note"><span></span><span>${esc(tr.compactions(ex.compactionCount))}</span></div>`
        : '';

    const pendingHtml =
      ex.pendingTokensEst > 0
        ? `<div class="pending-bar">${esc(tr.pendingNote(fmtTok(ex.pendingTokensEst)))}</div>`
        : '';

    host.innerHTML = `
      <div class="card">
        <div class="ctx-hero-top">
          <div class="ctx-figure">
            <span class="ctx-big">${fmtTok(ex.contextUsed)}</span>
            <span class="ctx-limit">/ ${winPrefix}${fmtTok(ex.windowLimit)}</span>
          </div>
          <div class="ctx-pct-wrap">
            <div class="ctx-pct-num ${tone}">${fmtPct(ex.usedFraction, 1)}</div>
            <span class="badge ${badgeCls}">${esc(statusLabel)}</span>
          </div>
        </div>
        ${renderStackedBarHtml(ctx)}
        ${compactRow}
        ${renderMatrixHtml(ctx, false)}
        ${renderLegendHtml(ctx)}
        <div class="kpi-grid">
          <div class="kpi">
            <div class="kpi-label">${esc(tr.cacheHit)}</div>
            <div class="kpi-val">${fmtPct(ex.latestCacheHitRate, 1)}</div>
            <div class="kpi-sub">${esc(tr.latestCacheSub(fmtPct(ex.sessionCacheHitRate, 1)))}</div>
          </div>
          <div class="kpi">
            <div class="kpi-label">${esc(tr.latestIO)}</div>
            <div class="kpi-val">${fmtTok(ex.latestCacheReadTokens)}c + ${fmtTok(ex.latestInputTokens)}i</div>
            <div class="kpi-sub">${esc(tr.latestNewSub(fmtTok(ex.latestInputTokens), fmtTok(ex.latestOutputTokens)))}</div>
          </div>
          <div class="kpi">
            <div class="kpi-label">${esc(tr.cumulative)}</div>
            <div class="kpi-val">${fmtTok(ex.totalProcessedTokens)}</div>
            <div class="kpi-sub">${esc(tr.cumSub(fmtTok(ex.totalInputTokens), fmtTok(ex.totalCacheReadTokens), fmtTok(ex.totalOutputTokens)))}</div>
          </div>
          <div class="kpi">
            <div class="kpi-label">${esc(tr.sessionStats)}</div>
            <div class="kpi-val">${ex.plannerSteps} steps · ${ex.toolCallCount} tools</div>
            <div class="kpi-sub">${esc(tr.sessionSub(ex.userTurns, ex.toolCallCount, ex.errorCount))}</div>
          </div>
        </div>
        ${pendingHtml}
      </div>`;
  }

  function renderContextDetail() {
    const tr = t();
    const ctx = state.snapshot?.context;
    const host = $('context-detail');
    if (!ctx || !ctx.ok) {
      $('window-source-note').textContent = '';
      host.innerHTML = `<div class="empty-box"><strong>${esc(tr.noConv)}</strong>${esc(tr.noConvSub)}</div>`;
      return;
    }

    $('window-source-note').textContent =
      ctx.model.windowSource === 'override' ? tr.overrideNote : tr.estimatedNote;

    const ex = ctx.exact;
    const winLimit = ex.windowLimit || 1;
    const rowsHtml = (ctx.categories || [])
      .map(
        (c) => `
        <div class="cat-row">
          <div class="cat-name"><span class="swatch" style="background:${catColor(c.key)}"></span><span>${esc(tr.cats[c.key] || c.key)}</span></div>
          <span class="mono">~${fmtTok(c.tokens)}</span>
          <span class="mono muted-xs">${fmtPct(c.pctOfContext, 1)}</span>
          <div class="cat-bar-bg"><div class="cat-bar-fill" style="width:${Math.min(100, (c.tokens / winLimit) * 100).toFixed(2)}%;background:${catColor(c.key)}"></div></div>
        </div>`
      )
      .join('');

    const cpHtml =
      (ctx.compactions || []).length > 0
        ? `
          <div class="section">
            <div class="section-head"><span class="section-title">${esc(tr.compactionHistory)}</span></div>
            <div class="stack-sm">
              ${ctx.compactions
                .map(
                  (cp) => `
                <div class="cp-row">
                  <span class="mono">#${cp.step} · ${esc(fmtClock(cp.createdAt))}</span>
                  <span class="mono">${fmtTok(cp.preCtx)} → ${cp.postCtx !== null ? fmtTok(cp.postCtx) : '—'}${cp.savedTokens ? ` (-${fmtTok(cp.savedTokens)})` : ''}</span>
                </div>`
                )
                .join('')}
            </div>
          </div>`
        : '';

    const contribHtml =
      (ctx.topContributors || []).length > 0
        ? ctx.topContributors
            .map(
              (item) => `
            <div class="contrib-row">
              <div class="contrib-top">
                <span class="contrib-tool">${esc(item.tool)} <span class="muted-xs">#${item.step}</span> ${item.truncated ? `<span class="badge badge-warn">${esc(tr.truncatedTag)}</span>` : item.fromFull ? `<span class="badge badge-exact">${esc(tr.fullTag)}</span>` : ''}</span>
                <span class="contrib-tok">~${fmtTok(item.estTokens)}</span>
              </div>
              <div class="contrib-preview">${esc(item.preview)}</div>
            </div>`
            )
            .join('')
        : `<div class="muted-xs">${esc(tr.noContributors)}</div>`;

    host.innerHTML = `
      <div class="section">
        <div class="card">
          ${renderMatrixHtml(ctx, true)}
          <div class="cat-table">${rowsHtml}</div>
          <div class="cat-row" style="margin-top:8px;padding-top:7px;border-top:1px solid var(--um-border)">
            <div class="cat-name"><span class="swatch" style="background:var(--cat-free);border:1px solid var(--cat-free-border)"></span><span>${esc(tr.freeSpace)}</span></div>
            <span class="mono">${fmtTok(ex.remainingTokens)}</span>
            <span class="mono muted-xs">${fmtPct(1 - ex.usedFraction, 1)}</span>
          </div>
        </div>
      </div>
      ${cpHtml}
      <div class="section">
        <div class="section-head"><span class="section-title">${esc(tr.contributorsTitle)}</span></div>
        <div class="card"><div class="contrib-list">${contribHtml}</div></div>
      </div>`;
  }

  function renderTurns() {
    const tr = t();
    const ctx = state.snapshot?.context;
    const host = $('turns-panel');
    const turns = ctx?.ok && Array.isArray(ctx.turns) ? ctx.turns : [];
    $('tab-count-turns').textContent = turns.length ? String(ctx.totalTurnsRecorded || turns.length) : '';

    if (turns.length === 0) {
      host.innerHTML = `<div class="empty-box"><strong>${esc(tr.noTurns)}</strong>${esc(tr.noConvSub)}</div>`;
      return;
    }

    const maxTurnCtx = Math.max(1, ...turns.map((x) => x.contextUsed || 0));
    const scaleMax = state.chartScale === 'window' ? Math.max(maxTurnCtx, ctx.exact.windowLimit || 1) : Math.max(maxTurnCtx * 1.12, 10_000);

    const W = 440;
    const H = 140;
    const padL = 4;
    const padR = 4;
    const padT = 10;
    const padB = 18;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;
    const gap = turns.length > 40 ? 1 : 2;
    const barW = Math.max(2, (plotW - gap * (turns.length - 1)) / turns.length);

    let refLine = '';
    let refBadgeHtml = '';
    if (ctx.model.compactRef && ctx.model.compactRef <= scaleMax) {
      const ry = padT + plotH - (ctx.model.compactRef / scaleMax) * plotH;
      refLine = `<line x1="${padL}" y1="${ry.toFixed(1)}" x2="${W - padR}" y2="${ry.toFixed(1)}" stroke="var(--cat-checkpoint)" stroke-width="1" stroke-dasharray="3 3" opacity="0.7"/>`;
      refBadgeHtml = `<span class="mono" style="color:var(--cat-checkpoint)">ref ~${fmtTok(ctx.model.compactRef)}</span>`;
    }

    const bars = turns
      .map((turn, i) => {
        const x = padL + i * (barW + gap);
        const totalH = Math.max(1, (turn.contextUsed / scaleMax) * plotH);
        const cacheH = (turn.cacheReadTokens / scaleMax) * plotH;
        const inputH = Math.max(0, totalH - cacheH);
        const yCache = padT + plotH - cacheH;
        const yInput = yCache - inputH;
        const isSel = state.selectedTurnStep === turn.step;
        const cpLine = turn.compactedBefore
          ? `<line x1="${(x - gap / 2).toFixed(1)}" y1="${padT}" x2="${(x - gap / 2).toFixed(1)}" y2="${padT + plotH}" stroke="var(--cat-checkpoint)" stroke-width="1.5" stroke-dasharray="2 2"/>`
          : '';
        return `
          ${cpLine}
          <g class="turn-bar" data-turn-step="${turn.step}" opacity="${isSel ? '1' : state.selectedTurnStep ? '0.68' : '0.94'}">
            <rect x="${x.toFixed(1)}" y="${yCache.toFixed(1)}" width="${barW.toFixed(1)}" height="${cacheH.toFixed(1)}" rx="1" fill="var(--cat-assistant)"/>
            <rect x="${x.toFixed(1)}" y="${yInput.toFixed(1)}" width="${barW.toFixed(1)}" height="${inputH.toFixed(1)}" rx="1" fill="var(--cat-tools)"/>
          </g>`;
      })
      .join('');

    const svg = `
      <svg class="chart-svg" viewBox="0 0 ${W} ${H - 14}" preserveAspectRatio="none" role="img" aria-label="${esc(tr.turnChartTitle)}">
        <line x1="${padL}" y1="${padT + plotH}" x2="${W - padR}" y2="${padT + plotH}" stroke="var(--um-border)" stroke-width="1"/>
        ${refLine}
        ${bars}
      </svg>
      <div class="bucket-sub mono" style="margin-top:2px">
        <span>0</span>
        <span>${refBadgeHtml} ${refBadgeHtml ? '· ' : ''}peak ${fmtTok(maxTurnCtx)} / max ${fmtTok(scaleMax)}</span>
      </div>`;

    const selectedTurn = turns.find((x) => x.step === state.selectedTurnStep) || turns[turns.length - 1];
    const inspector = selectedTurn
      ? `
        <div class="turn-inspector">
          <div style="display:flex;justify-content:space-between;gap:8px">
            <strong class="mono">#${selectedTurn.step} · ${esc(fmtClock(selectedTurn.createdAt))}</strong>
            <span class="mono muted-xs">${esc(selectedTurn.model)}</span>
          </div>
          <div class="turn-inspector-grid mono">
            <div>Ctx: <strong>${fmtTok(selectedTurn.contextUsed)}</strong></div>
            <div>Cache: ${fmtTok(selectedTurn.cacheReadTokens)} (${fmtPct(selectedTurn.cacheHitRate, 0)})</div>
            <div>New: ${fmtTok(selectedTurn.inputTokens)}</div>
            <div>${esc(tr.outLabel)}: ${fmtTok(selectedTurn.outputTokens)}</div>
            <div>${esc(tr.deltaLabel)}: ${selectedTurn.delta > 0 ? `+${fmtTok(selectedTurn.delta)}` : selectedTurn.delta < 0 ? fmtTok(selectedTurn.delta) : '—'}</div>
            <div>${esc(tr.toolsLabel)}: ${selectedTurn.toolCount}</div>
          </div>
          ${selectedTurn.tools?.length ? `<div class="muted-xs mono" style="margin-top:4px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(selectedTurn.tools.join(', '))}</div>` : ''}
        </div>`
      : '';

    const ordered = state.turnsNewestFirst ? [...turns].reverse() : turns;
    const rowsHtml = ordered
      .slice(0, 60)
      .map((turn) => {
        const deltaStr = turn.compactedBefore
          ? 'compact'
          : turn.delta > 0
            ? `+${fmtTok(turn.delta)}`
            : turn.delta < 0
              ? fmtTok(turn.delta)
              : '—';
        const deltaCls = turn.compactedBefore ? 'turn-delta-neg' : turn.delta > 20_000 ? 'turn-delta-pos' : 'muted-xs';
        return `
          <div class="turn-row ${turn.step === selectedTurn?.step ? 'selected' : ''} ${turn.compactedBefore ? 'compact-after' : ''}" data-turn-step="${turn.step}">
            <span class="mono muted-xs">#${turn.step}</span>
            <span class="mono" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${fmtTok(turn.contextUsed)} <span class="muted-xs">(${fmtPct(turn.cacheHitRate, 0)}c)</span></span>
            <span class="mono ${deltaCls}">${esc(deltaStr)}</span>
            <span class="mono muted-xs">${turn.toolCount}t</span>
          </div>`;
      })
      .join('');

    host.innerHTML = `
      <div class="card">
        <div class="chart-toolbar">
          <span class="section-title">${esc(tr.turnChartTitle)}</span>
          <div class="seg-group sm" id="chart-scale-toggle">
            <button type="button" class="seg-btn ${state.chartScale === 'auto' ? 'active' : ''}" data-scale="auto">${esc(tr.scaleAuto)}</button>
            <button type="button" class="seg-btn ${state.chartScale === 'window' ? 'active' : ''}" data-scale="window">${esc(tr.scaleWindow)}</button>
          </div>
        </div>
        ${svg}
        <div class="legend-grid" style="margin-top:4px">
          <span class="legend-item"><span class="swatch" style="background:var(--cat-assistant)"></span>${esc(tr.cacheLegend)}</span>
          <span class="legend-item"><span class="swatch" style="background:var(--cat-tools)"></span>${esc(tr.inputLegend)}</span>
          <span class="legend-item"><span class="swatch" style="background:var(--cat-checkpoint)"></span>${esc(tr.compactLegend)}</span>
        </div>
        ${inspector}
      </div>
      <div class="section">
        <div class="section-head">
          <span class="section-title">${esc(tr.tabTurns)}</span>
          <span class="spacer"></span>
          <button type="button" class="pill-toggle" id="btn-sort-turns">${esc(state.turnsNewestFirst ? tr.newestFirst : tr.oldestFirst)}</button>
        </div>
        <div class="turn-list">${rowsHtml}</div>
      </div>`;
  }

  function renderRaw() {
    const snap = state.snapshot;
    let text = '';
    if (state.rawKind === 'ascii') {
      text = snap?.ascii || '';
    } else if (state.rawKind === 'quota') {
      text = JSON.stringify(snap?.rawQuota ?? snap?.quota ?? {}, null, 2);
    } else {
      const { rawQuota, ascii, ...rest } = snap || {};
      text = JSON.stringify(rest, null, 2);
    }
    $('raw-content').textContent = text;
    for (const btn of document.querySelectorAll('[data-raw]')) {
      btn.classList.toggle('active', btn.dataset.raw === state.rawKind);
    }
  }

  function renderHeaderMeta() {
    const s = state.snapshot;
    const convName =
      s?.conversation?.title ||
      s?.conversation?.summary ||
      (s?.conversationId ? s.conversationId.slice(0, 8) : '—');
    $('conv-title').textContent = convName;
    const chip = $('header-model');
    if (s?.context?.ok && s.context.model?.displayName) {
      chip.textContent = s.context.model.displayName;
      chip.title = s.context.model.rawModel || '';
      chip.classList.remove('hidden');
    } else {
      chip.classList.add('hidden');
    }
  }

  function renderAll() {
    applyStaticStrings();
    renderHeaderMeta();
    renderQuotaCards();
    renderOverviewContext();
    renderContextDetail();
    renderTurns();
    renderRaw();
    updateStatusIndicators();
    activateTab(state.tab, false);
  }

  function activateTab(tab, persist = true) {
    state.tab = tab;
    if (persist) writePref('um_tab', tab);
    for (const btn of document.querySelectorAll('.tab[data-tab]')) {
      const on = btn.dataset.tab === tab;
      btn.classList.toggle('active', on);
      btn.setAttribute('aria-selected', on ? 'true' : 'false');
      btn.tabIndex = on ? 0 : -1;
    }
    for (const p of document.querySelectorAll('.panel')) {
      p.classList.toggle('active', p.id === `panel-${tab}`);
    }
  }

  // ---------- Event wiring ----------
  $('tablist').addEventListener('click', (e) => {
    const btn = e.target.closest('.tab[data-tab]');
    if (!btn) return;
    activateTab(btn.dataset.tab);
  });
  $('tablist').addEventListener('keydown', (e) => {
    const tabs = [...document.querySelectorAll('.tab[data-tab]')];
    const idx = tabs.indexOf(document.activeElement);
    if (idx < 0) return;
    let next = idx;
    if (e.key === 'ArrowRight') next = (idx + 1) % tabs.length;
    else if (e.key === 'ArrowLeft') next = (idx - 1 + tabs.length) % tabs.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = tabs.length - 1;
    else return;
    e.preventDefault();
    tabs[next].focus();
    activateTab(tabs[next].dataset.tab);
  });

  $('btn-lang').addEventListener('click', () => {
    state.lang = state.lang === 'zh' ? 'en' : 'zh';
    writePref('um_lang', state.lang);
    state.etag = '';
    applyStaticStrings();
    fetchSnapshot({ force: false });
  });

  $('btn-refresh').addEventListener('click', () => {
    fetchSnapshot({ force: true });
    fetchConversationsList();
  });

  $('btn-copy-quick').addEventListener('click', () => {
    copyText(state.snapshot?.ascii || '');
  });

  $('btn-copy-raw').addEventListener('click', () => {
    copyText($('raw-content').textContent || '');
  });

  $('limit-selector').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-limit]');
    if (!btn) return;
    state.limit = btn.dataset.limit;
    writePref('um_limit', state.limit);
    state.etag = '';
    for (const b of document.querySelectorAll('#limit-selector .seg-btn')) {
      b.classList.toggle('active', b === btn);
    }
    fetchSnapshot({ force: false });
  });

  document.querySelector('.raw-toolbar').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-raw]');
    if (!btn) return;
    state.rawKind = btn.dataset.raw;
    renderRaw();
  });

  $('conv-select').addEventListener('change', (e) => {
    state.selectedConv = e.target.value || 'current';
    state.selectedTurnStep = null;
    state.etag = '';
    fetchSnapshot({ force: false });
  });

  // Delegated interactions for dynamic elements (matrix hover, turn selection, chart scale, sort).
  $('main').addEventListener('mouseover', (e) => {
    const cell = e.target.closest('.matrix-cell[data-tip]');
    if (!cell) return;
    const tipEl = $(cell.dataset.tipTarget);
    if (tipEl) tipEl.textContent = cell.dataset.tip;
  });

  $('main').addEventListener('click', (e) => {
    const turnEl = e.target.closest('[data-turn-step]');
    if (turnEl) {
      state.selectedTurnStep = Number(turnEl.dataset.turnStep);
      renderTurns();
      return;
    }
    const scaleBtn = e.target.closest('[data-scale]');
    if (scaleBtn) {
      state.chartScale = scaleBtn.dataset.scale;
      writePref('um_chart_scale', state.chartScale);
      renderTurns();
      return;
    }
    if (e.target.closest('#btn-sort-turns')) {
      state.turnsNewestFirst = !state.turnsNewestFirst;
      renderTurns();
    }
  });

  // Tick live reset countdowns every second without polling the backend.
  setInterval(() => {
    const now = Date.now();
    for (const el of document.querySelectorAll('[data-reset-ms]')) {
      const target = Number(el.dataset.resetMs);
      if (!Number.isFinite(target)) continue;
      const secs = Math.max(0, Math.round((target - now) / 1000));
      el.textContent = secs <= 0 ? t().resetSoon : t().resetsIn(fmtDuration(secs));
    }
  }, COUNTDOWN_TICK_MS);

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) {
      fetchSnapshot({ background: false });
      schedulePoll();
    }
  });

  // Boot
  applyStaticStrings();
  activateTab(state.tab, false);
  fetchSnapshot({ force: true }).finally(schedulePoll);
  fetchConversationsList();
})();
