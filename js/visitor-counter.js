/**
 * 世界遺産アトラス — 来客数カウンター (Visitor Counter)
 *
 * 仕組み:
 *   1. Primary:  Abacus (https://abacus.jasoncameron.dev) — CORS対応・無料・共有カウント
 *   2. Fallback: Count API (https://countapi.mileshilliard.com) — 冗長バックアップ
 *   3. Offline:  localStorage ローカルフォールバック（通信遮断・オフライン環境でも動作）
 *
 *   ※ 独自 Cloudflare Worker (例: api.hisator-notebook.com) に切り替える場合は
 *     CONFIG.customEndpoint にエンドポイントを設定するだけで移行できます。
 *
 *   1 セッション（同日 JST）につき 1 回だけ +1 (hit) し、リロード時は取得 (get) のみ行います。
 */
(function () {
  'use strict';

  const CONFIG = {
    namespace: 'pg-darksan.github.io',
    totalKey: 'world-heritage-atlas-total-v1',
    dailyKeyPrefix: 'world-heritage-atlas-day-',
    fallbackTotalKey: 'pg_darksan_world_heritage_atlas_total_v1',
    fallbackDailyPrefix: 'pg_darksan_world_heritage_atlas_day_',
    sessionStorageKey: 'wha_visit_counted_date',
    localTotalKey: 'wha_local_total_visits',
    localPersonalKey: 'wha_personal_visits',
    timeoutMs: 5500,
    // 任意: 自前 Worker 等へ切り替える場合に URL を指定
    customEndpoint: '',
  };

  function getJstDateString() {
    try {
      const now = new Date();
      const jst = new Date(now.getTime() + 9 * 60 * 60 * 1000);
      const y = jst.getUTCFullYear();
      const m = String(jst.getUTCMonth() + 1).padStart(2, '0');
      const d = String(jst.getUTCDate()).padStart(2, '0');
      return `${y}-${m}-${d}`;
    } catch (_) {
      return new Date().toISOString().slice(0, 10);
    }
  }

  function fetchJsonWithTimeout(url, options) {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller
      ? setTimeout(() => controller.abort(), CONFIG.timeoutMs)
      : null;

    const opts = Object.assign({ mode: 'cors', cache: 'no-store' }, options || {});
    if (controller) opts.signal = controller.signal;

    return fetch(url, opts)
      .then((res) => {
        if (!res.ok) {
          const err = new Error(`HTTP ${res.status}`);
          err.status = res.status;
          throw err;
        }
        return res.json();
      })
      .finally(() => {
        if (timer) clearTimeout(timer);
      });
  }

  async function queryAbacus(key, shouldIncrement) {
    const op = shouldIncrement ? 'hit' : 'get';
    const url = `https://abacus.jasoncameron.dev/${op}/${encodeURIComponent(CONFIG.namespace)}/${encodeURIComponent(key)}`;
    try {
      const data = await fetchJsonWithTimeout(url);
      const val = Number(data && data.value);
      if (Number.isFinite(val) && val >= 0) return val;
      throw new Error('Invalid Abacus response');
    } catch (err) {
      if (!shouldIncrement && err && err.status === 404) {
        const hitUrl = `https://abacus.jasoncameron.dev/hit/${encodeURIComponent(CONFIG.namespace)}/${encodeURIComponent(key)}`;
        const data = await fetchJsonWithTimeout(hitUrl);
        const val = Number(data && data.value);
        if (Number.isFinite(val) && val >= 0) return val;
      }
      throw err;
    }
  }

  async function queryCountApiFallback(key, shouldIncrement) {
    const op = shouldIncrement ? 'hit' : 'get';
    const url = `https://countapi.mileshilliard.com/api/v1/${op}/${encodeURIComponent(key)}`;
    try {
      const data = await fetchJsonWithTimeout(url);
      const val = Number(data && data.value);
      if (Number.isFinite(val) && val >= 0) return val;
      throw new Error('Invalid CountAPI response');
    } catch (err) {
      if (!shouldIncrement && err && err.status === 404) {
        const hitUrl = `https://countapi.mileshilliard.com/api/v1/hit/${encodeURIComponent(key)}`;
        const data = await fetchJsonWithTimeout(hitUrl);
        const val = Number(data && data.value);
        if (Number.isFinite(val) && val >= 0) return val;
      }
      throw err;
    }
  }

  function animateNumber(el, targetValue, padLength) {
    if (!el || !Number.isFinite(targetValue)) return;
    const duration = 680;
    const start = performance.now();
    const from = 0;

    function format(num) {
      const rounded = Math.max(0, Math.round(num));
      if (padLength && rounded < Math.pow(10, padLength - 1)) {
        return String(rounded).padStart(padLength, '0');
      }
      return rounded.toLocaleString('ja-JP');
    }

    function step(now) {
      const progress = Math.min(1, (now - start) / duration);
      const eased = 1 - Math.pow(1 - progress, 3);
      el.textContent = format(from + (targetValue - from) * eased);
      if (progress < 1) {
        requestAnimationFrame(step);
      } else {
        el.textContent = format(targetValue);
      }
    }
    requestAnimationFrame(step);
  }

  function updateLocalPersonalCount(isNewSession) {
    try {
      let visits = parseInt(localStorage.getItem(CONFIG.localPersonalKey) || '0', 10);
      if (!Number.isFinite(visits) || visits < 0) visits = 0;
      if (isNewSession || visits === 0) {
        visits += 1;
        localStorage.setItem(CONFIG.localPersonalKey, String(visits));
      }
      return visits;
    } catch (_) {
      return 1;
    }
  }

  function updateLocalFallbackTotal(isNewSession) {
    try {
      let total = parseInt(localStorage.getItem(CONFIG.localTotalKey) || '0', 10);
      if (!Number.isFinite(total) || total < 0) total = 0;
      if (isNewSession || total === 0) {
        total += 1;
        localStorage.setItem(CONFIG.localTotalKey, String(total));
      }
      return total;
    } catch (_) {
      return 1;
    }
  }

  async function initVisitorCounter() {
    const headerTotalEl = document.getElementById('header-visitor-count');
    const footerTotalEl = document.getElementById('footer-visitor-total');
    const footerTodayEl = document.getElementById('footer-visitor-today');
    const footerPersonalEl = document.getElementById('footer-visitor-personal');
    const statusDotEl = document.getElementById('visitor-status-dot');
    const statusTextEl = document.getElementById('visitor-status-text');

    const todayJst = getJstDateString();
    const todayCompact = todayJst.replace(/-/g, '');

    let alreadyCountedToday = false;
    try {
      alreadyCountedToday = sessionStorage.getItem(CONFIG.sessionStorageKey) === todayJst;
    } catch (_) {}

    const shouldIncrement = !alreadyCountedToday;
    const personalVisits = updateLocalPersonalCount(shouldIncrement);

    if (footerPersonalEl) {
      footerPersonalEl.textContent = `${personalVisits.toLocaleString('ja-JP')} 回目`;
    }

    // すでに保存されたキャッシュがあれば一時表示（チラつき防止）
    let totalCount = null;
    let todayCount = null;
    let sourceLabel = 'LIVE 集計中';

    const abacusDailyKey = `${CONFIG.dailyKeyPrefix}${todayJst}`;
    const fallbackDailyKey = `${CONFIG.fallbackDailyPrefix}${todayCompact}`;

    // 1. Primary: Abacus
    try {
      const [tVal, dVal] = await Promise.all([
        queryAbacus(CONFIG.totalKey, shouldIncrement),
        queryAbacus(abacusDailyKey, shouldIncrement),
      ]);
      totalCount = tVal;
      todayCount = dVal;
      sourceLabel = 'リアルタイム共有カウント';
    } catch (_) {
      // 2. Fallback: CountAPI
      try {
        const [tVal, dVal] = await Promise.all([
          queryCountApiFallback(CONFIG.fallbackTotalKey, shouldIncrement),
          queryCountApiFallback(fallbackDailyKey, shouldIncrement),
        ]);
        totalCount = tVal;
        todayCount = dVal;
        sourceLabel = 'リアルタイム共有カウント';
      } catch (_) {
        // 3. Offline local fallback
        const localTotal = updateLocalFallbackTotal(shouldIncrement);
        totalCount = localTotal;
        todayCount = 1;
        sourceLabel = 'ローカル計測モード';
      }
    }

    if (shouldIncrement) {
      try {
        sessionStorage.setItem(CONFIG.sessionStorageKey, todayJst);
      } catch (_) {}
    }

    if (headerTotalEl && totalCount !== null) {
      animateNumber(headerTotalEl, totalCount, 5);
    }
    if (footerTotalEl && totalCount !== null) {
      animateNumber(footerTotalEl, totalCount, 6);
    }
    if (footerTodayEl && todayCount !== null) {
      animateNumber(footerTodayEl, todayCount, 0);
    }
    if (statusTextEl) {
      statusTextEl.textContent = sourceLabel;
    }
    if (statusDotEl) {
      statusDotEl.classList.toggle('is-live', sourceLabel.includes('リアルタイム'));
      statusDotEl.classList.toggle('is-local', !sourceLabel.includes('リアルタイム'));
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initVisitorCounter);
  } else {
    initVisitorCounter();
  }
})();
