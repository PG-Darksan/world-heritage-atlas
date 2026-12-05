/**
 * 世界遺産アトラス — メインアプリケーション
 *
 * 機能:
 *   - Leaflet + 同梱 Natural Earth ベクター白地図 + 3種マップ切替 (通常地図 / 衛星写真 / 白地図)
 *   - 45件の世界遺産ピン・地域ズーム・種別フィルタ・フリーワード検索・しおり・踏破記録
 *   - 衛星写真での上空フライイン機能
 *   - 時代別タイムライン / ユネスコ10基準・抹消遺産コラム / 20問プール10問出題クイズ
 *   - ライト（羊皮紙）/ ダーク（ナイトアトラス）テーマ切替 & URLディープリンク (?site=id)
 */
(function () {
  'use strict';

  const SITES = window.HERITAGE_SITES || [];
  const CRITERIA = window.UNESCO_CRITERIA || {};
  const REGIONS = window.REGION_PRESETS || {};
  const ERA_META = window.ERA_META || {};
  const DELISTED = window.DELISTED_SITES || [];
  const QUIZ_POOL = window.HERITAGE_QUIZ || [];

  const STORAGE_KEYS = {
    theme: 'wha_theme_v1',
    explored: 'wha_explored_ids_v1',
    bookmarks: 'wha_bookmark_ids_v1',
  };

  const CATEGORY_LABELS = {
    cultural: '文化遺産',
    natural: '自然遺産',
    mixed: '複合遺産',
  };

  // =========================================================================
  // Application State
  // =========================================================================
  const state = {
    theme: loadTheme(),
    mapStyle: 'voyager', // 'voyager' | 'satellite' | 'atlas'
    region: 'all',
    category: 'all',
    searchQuery: '',
    sortBy: 'region',
    bookmarkOnly: false,
    inspectorTab: 'dossier', // 'dossier' | 'directory'
    selectedSiteId: 'abu-simbel',
    eraFilter: 'all',
    exploredIds: loadIdSet(STORAGE_KEYS.explored),
    bookmarkIds: loadIdSet(STORAGE_KEYS.bookmarks),
    quiz: {
      questions: [],
      index: 0,
      score: 0,
      answered: false,
      selectedOpt: null,
      finished: false,
    },
  };

  let map = null;
  let vectorLayer = null;
  let graticuleLayer = null;
  let activeTileLayer = null;
  const markersById = new Map();
  let toastTimer = null;

  // =========================================================================
  // Storage & Utility Helpers
  // =========================================================================
  function loadTheme() {
    try {
      const saved = localStorage.getItem(STORAGE_KEYS.theme);
      if (saved === 'dark' || saved === 'light') return saved;
    } catch (_) {}
    return 'light';
  }

  function loadIdSet(key) {
    try {
      const raw = localStorage.getItem(key);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) return new Set(parsed);
      }
    } catch (_) {}
    return new Set();
  }

  function saveIdSet(key, set) {
    try {
      localStorage.setItem(key, JSON.stringify(Array.from(set)));
    } catch (_) {}
  }

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatCoords(lat, lng) {
    const ns = lat >= 0 ? 'N' : 'S';
    const ew = lng >= 0 ? 'E' : 'W';
    return `${Math.abs(lat).toFixed(2)}°${ns}, ${Math.abs(lng).toFixed(2)}°${ew}`;
  }

  function getSiteById(id) {
    return SITES.find((s) => s.id === id) || null;
  }

  function showToast(message) {
    const el = document.getElementById('toast');
    if (!el) return;
    el.textContent = message;
    el.classList.add('is-visible');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      el.classList.remove('is-visible');
    }, 2600);
  }

  // =========================================================================
  // Theme Handling
  // =========================================================================
  function applyTheme(theme) {
    state.theme = theme;
    document.documentElement.setAttribute('data-theme', theme);
    try {
      localStorage.setItem(STORAGE_KEYS.theme, theme);
    } catch (_) {}

    const btn = document.getElementById('theme-toggle-btn');
    const iconEl = document.getElementById('theme-icon');
    const isDark = theme === 'dark';

    if (btn) {
      btn.setAttribute('aria-label', isDark ? 'ライトテーマに切り替え' : 'ダークテーマに切り替え');
    }
    if (iconEl) {
      iconEl.innerHTML = isDark
        ? '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="5"></circle><line x1="12" y1="1" x2="12" y2="3"></line><line x1="12" y1="21" x2="12" y2="23"></line><line x1="4.22" y1="4.22" x2="5.64" y2="5.64"></line><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"></line><line x1="1" y1="12" x2="3" y2="12"></line><line x1="21" y1="12" x2="23" y2="12"></line><line x1="4.22" y1="19.78" x2="5.64" y2="18.36"></line><line x1="18.36" y1="5.64" x2="19.78" y2="4.22"></line></svg>'
        : '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"></path></svg>';
    }

    if (map) {
      updateVectorStyles();
      if (state.mapStyle === 'voyager') {
        setMapStyle('voyager');
      }
    }
  }

  // =========================================================================
  // Interactive Leaflet World Map
  // =========================================================================
  function getVectorStyle() {
    const isDark = state.theme === 'dark';
    return {
      fillColor: isDark ? '#1e2e3a' : '#e6decb',
      fillOpacity: 1,
      color: isDark ? '#354c5d' : '#bfb49f',
      weight: 0.9,
    };
  }

  function updateVectorStyles() {
    if (vectorLayer) {
      vectorLayer.setStyle(getVectorStyle());
    }
    if (graticuleLayer) {
      const isDark = state.theme === 'dark';
      graticuleLayer.setStyle({
        color: isDark ? 'rgba(238,232,220,0.08)' : 'rgba(28,36,41,0.08)',
        weight: 0.7,
        dashArray: '3 4',
      });
    }
  }

  function buildGraticuleLayer() {
    const lines = [];
    for (let lat = -60; lat <= 75; lat += 30) {
      lines.push([
        [lat, -180],
        [lat, 180],
      ]);
    }
    for (let lng = -180; lng <= 180; lng += 30) {
      lines.push([
        [-75, lng],
        [82, lng],
      ]);
    }
    const isDark = state.theme === 'dark';
    return L.polyline(lines, {
      color: isDark ? 'rgba(238,232,220,0.08)' : 'rgba(28,36,41,0.08)',
      weight: 0.7,
      dashArray: '3 4',
      interactive: false,
    });
  }

  function initMap() {
    const container = document.getElementById('heritage-map');
    if (!container || typeof L === 'undefined') return;

    map = L.map(container, {
      center: [22, 18],
      zoom: 2,
      minZoom: 2,
      maxZoom: 18,
      worldCopyJump: true,
      maxBounds: [
        [-80, -210],
        [84, 210],
      ],
      maxBoundsViscosity: 0.75,
      zoomControl: true,
    });

    // Prepare bundled Natural Earth Vector layers (used in 白地図 mode & offline tile fallback)
    graticuleLayer = buildGraticuleLayer();
    if (window.WORLD_GEOJSON) {
      vectorLayer = L.geoJSON(window.WORLD_GEOJSON, {
        style: getVectorStyle,
        interactive: false,
      });
    }

    setMapStyle('voyager');

    // Live coordinates readout
    const coordEl = document.getElementById('coord-readout');
    map.on('mousemove', (e) => {
      if (coordEl) {
        coordEl.textContent = formatCoords(e.latlng.lat, e.latlng.lng);
      }
    });

    createMarkers();
  }

  function showVectorBasemap(visible) {
    if (!map) return;
    if (graticuleLayer) {
      if (visible && !map.hasLayer(graticuleLayer)) graticuleLayer.addTo(map);
      if (!visible && map.hasLayer(graticuleLayer)) map.removeLayer(graticuleLayer);
    }
    if (vectorLayer) {
      if (visible && !map.hasLayer(vectorLayer)) vectorLayer.addTo(map);
      if (!visible && map.hasLayer(vectorLayer)) map.removeLayer(vectorLayer);
    }
  }

  function setMapStyle(styleName) {
    state.mapStyle = styleName;
    if (!map) return;

    if (activeTileLayer) {
      map.removeLayer(activeTileLayer);
      activeTileLayer = null;
    }

    if (styleName === 'atlas') {
      showVectorBasemap(true);
    } else if (styleName === 'voyager') {
      showVectorBasemap(false);
      const isDark = state.theme === 'dark';
      if (isDark) {
        const base = L.tileLayer(
          'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}',
          {
            attribution: 'Tiles &copy; Esri &mdash; Dark Gray Canvas',
            maxNativeZoom: 16,
            maxZoom: 18,
          }
        );
        const ref = L.tileLayer(
          'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}',
          {
            maxNativeZoom: 16,
            maxZoom: 18,
          }
        );
        activeTileLayer = L.layerGroup([base, ref]).addTo(map);
      } else {
        activeTileLayer = L.tileLayer(
          'https://server.arcgisonline.com/ArcGIS/rest/services/NatGeo_World_Map/MapServer/tile/{z}/{y}/{x}',
          {
            attribution: 'Tiles &copy; Esri &mdash; National Geographic',
            maxNativeZoom: 12,
            maxZoom: 16,
          }
        ).addTo(map);
      }
    } else if (styleName === 'satellite') {
      showVectorBasemap(false);
      activeTileLayer = L.tileLayer(
        'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
        {
          attribution: 'Tiles &copy; Esri &mdash; World Imagery',
          maxNativeZoom: 17,
          maxZoom: 18,
        }
      ).addTo(map);
    }

    document.querySelectorAll('[data-map-style]').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.mapStyle === styleName);
    });
  }

  function buildPinIcon(site) {
    const isSelected = state.selectedSiteId === site.id;
    const isVisited = state.exploredIds.has(site.id);
    const classes = [
      'heritage-pin',
      `heritage-pin--${site.category}`,
      site.inDanger ? 'is-danger' : '',
      isVisited ? 'is-visited' : '',
      isSelected ? 'is-selected' : '',
    ]
      .filter(Boolean)
      .join(' ');

    return L.divIcon({
      className: 'heritage-pin-wrapper',
      html: `<div class="${classes}" title="${escapeHtml(site.name)}"><span class="heritage-pin-halo"></span><span class="heritage-pin-core"></span></div>`,
      iconSize: [28, 28],
      iconAnchor: [14, 14],
    });
  }

  function createMarkers() {
    if (!map) return;
    SITES.forEach((site) => {
      const marker = L.marker([site.lat, site.lng], {
        icon: buildPinIcon(site),
        zIndexOffset: state.selectedSiteId === site.id ? 600 : 0,
      });

      const catLabel = CATEGORY_LABELS[site.category] || '';
      const dangerText = site.inDanger ? ' · 危機遺産' : '';
      marker.bindTooltip(
        `<span class="atlas-tooltip-title">${escapeHtml(site.name)}</span><span class="atlas-tooltip-meta">${escapeHtml(site.country)} / ${site.yearInscribed}年 · ${catLabel}${dangerText}</span>`,
        {
          direction: 'top',
          offset: [0, -10],
          className: 'atlas-tooltip',
          opacity: 0.98,
        }
      );

      marker.on('click', () => {
        selectSite(site.id, { fly: true, switchTab: true, markVisited: true });
      });

      marker.addTo(map);
      markersById.set(site.id, marker);
    });
  }

  function refreshMarkerVisibilityAndIcons() {
    if (!map) return;
    const visibleIds = new Set(getFilteredSites().map((s) => s.id));

    SITES.forEach((site) => {
      const marker = markersById.get(site.id);
      if (!marker) return;
      const shouldShow = visibleIds.has(site.id);
      const isOnMap = map.hasLayer(marker);

      if (shouldShow && !isOnMap) {
        marker.addTo(map);
      } else if (!shouldShow && isOnMap) {
        map.removeLayer(marker);
      }

      if (shouldShow) {
        marker.setIcon(buildPinIcon(site));
        marker.setZIndexOffset(state.selectedSiteId === site.id ? 650 : 0);
      }
    });
  }

  // =========================================================================
  // Filtering & Sorting
  // =========================================================================
  function getFilteredSites() {
    const q = state.searchQuery.trim().toLowerCase();

    const filtered = SITES.filter((site) => {
      if (state.region !== 'all' && site.region !== state.region) return false;

      if (state.category === 'danger') {
        if (!site.inDanger) return false;
      } else if (state.category !== 'all' && site.category !== state.category) {
        return false;
      }

      if (state.bookmarkOnly && !state.bookmarkIds.has(site.id)) return false;

      if (q) {
        const hay = [
          site.name,
          site.englishName,
          site.country,
          site.regionLabel,
          site.tagline,
          site.locationSummary,
          site.history,
          site.inscriptionStory,
          ...(site.trivia || []).map((t) => `${t.title} ${t.detail}`),
        ]
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }

      return true;
    });

    if (state.sortBy === 'year-asc') {
      filtered.sort((a, b) => a.yearInscribed - b.yearInscribed);
    } else if (state.sortBy === 'year-desc') {
      filtered.sort((a, b) => b.yearInscribed - a.yearInscribed);
    } else if (state.sortBy === 'name') {
      filtered.sort((a, b) => a.name.localeCompare(b.name, 'ja'));
    }
    return filtered;
  }

  // =========================================================================
  // Site Selection & Dossier Rendering
  // =========================================================================
  function selectSite(siteId, options) {
    const opts = Object.assign({ fly: true, zoom: null, switchTab: true, markVisited: true }, options);
    const site = getSiteById(siteId);
    if (!site) return;

    state.selectedSiteId = site.id;

    if (opts.markVisited) {
      state.exploredIds.add(site.id);
      saveIdSet(STORAGE_KEYS.explored, state.exploredIds);
      updateMetricsUI();
    }

    if (opts.switchTab) {
      setInspectorTab('dossier');
    }

    renderDossier(site);
    renderDirectory();
    refreshMarkerVisibilityAndIcons();

    const coordEl = document.getElementById('coord-readout');
    if (coordEl) {
      coordEl.textContent = formatCoords(site.lat, site.lng);
    }

    if (opts.fly && map) {
      const targetZoom = opts.zoom !== null ? opts.zoom : Math.max(map.getZoom(), 5);
      map.flyTo([site.lat, site.lng], targetZoom, {
        duration: 1.15,
        easeLinearity: 0.25,
      });
    }
  }

  function flyToSiteSatellite(siteId) {
    const site = getSiteById(siteId);
    if (!site || !map) return;

    if (state.region !== 'all' && state.region !== site.region) {
      state.region = 'all';
      syncRegionButtons();
    }
    if (state.category !== 'all') {
      state.category = 'all';
      syncCategoryButtons();
    }

    // Update UI & markers first without starting a competing flyTo animation
    selectSite(site.id, {
      fly: false,
      switchTab: true,
      markVisited: true,
    });

    // Move map to target monument BEFORE attaching satellite tile layer to prevent Leaflet flyTo tile-abort race
    const targetZoom = Math.min(site.satelliteZoom || 15, 16);
    map.stop();
    if (activeTileLayer) {
      map.removeLayer(activeTileLayer);
      activeTileLayer = null;
    }
    showVectorBasemap(false);
    map.setView([site.lat, site.lng], targetZoom, { animate: false, reset: true });
    requestAnimationFrame(() => {
      setMapStyle('satellite');
    });
    showToast(`${site.name} の上空へ衛星写真で移動しました`);
  }

  function jumpToSiteFromSection(siteId) {
    const site = getSiteById(siteId);
    if (!site) return;

    state.region = 'all';
    state.category = 'all';
    state.bookmarkOnly = false;
    syncRegionButtons();
    syncCategoryButtons();
    syncBookmarkButton();

    const mapSection = document.getElementById('map-explorer');
    if (mapSection) {
      mapSection.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
    setTimeout(() => {
      selectSite(site.id, { fly: true, zoom: 6, switchTab: true, markVisited: true });
    }, 260);
  }

  function renderDossier(site) {
    const panel = document.getElementById('panel-dossier');
    if (!panel || !site) return;

    const catLabel = CATEGORY_LABELS[site.category] || '';
    const isBookmarked = state.bookmarkIds.has(site.id);
    const historyParas = site.history
      .split('\n')
      .map((p) => `<p>${escapeHtml(p)}</p>`)
      .join('');

    const timelineHtml = (site.timeline || [])
      .map(
        (item) =>
          `<li><span class="mini-timeline-year">${escapeHtml(item.year)}</span>${escapeHtml(item.event)}</li>`
      )
      .join('');

    const triviaHtml = (site.trivia || [])
      .map(
        (tr) => `
          <div class="trivia-item">
            <h4 class="trivia-item-title">● ${escapeHtml(tr.title)}</h4>
            <p class="trivia-item-detail">${escapeHtml(tr.detail)}</p>
          </div>
        `
      )
      .join('');

    const criteriaHtml = (site.criteria || [])
      .map((code) => {
        const c = CRITERIA[code];
        return `<span class="criteria-pill" title="${escapeHtml(c ? c.detail : '')}">${escapeHtml(
          c ? `${c.code} ${c.short}` : `(${code})`
        )}</span>`;
      })
      .join('');

    panel.innerHTML = `
      <div class="dossier-hero">
        <img class="dossier-hero-img" src="${escapeHtml(site.plate)}" alt="${escapeHtml(site.regionLabel)}のイメージ図版" onerror="this.onerror=null;this.src='./assets/images/og-cover.webp';" />
        <div class="dossier-hero-scrim">
          <div class="dossier-kicker">
            <span class="badge badge--${escapeHtml(site.category)}">${escapeHtml(catLabel)}</span>
            ${site.inDanger ? '<span class="badge badge--danger">危機遺産</span>' : ''}
            <span class="badge badge--year">${site.yearInscribed}年登録</span>
          </div>
          <h2 class="dossier-title">${escapeHtml(site.name)}</h2>
          <p class="dossier-en">${escapeHtml(site.englishName)}</p>
        </div>
      </div>

      <div class="dossier-content">
        <p class="dossier-tagline">${escapeHtml(site.tagline)}</p>

        <div class="dossier-actions">
          <button type="button" class="btn btn-satellite" id="dossier-satellite-btn" data-sat-site="${escapeHtml(site.id)}">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"></circle><line x1="2" y1="12" x2="22" y2="12"></line><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"></path></svg>
            <span>衛星写真で上空から見る</span>
          </button>
          <button type="button" class="btn btn-primary" id="dossier-open-modal-btn" data-modal-site="${escapeHtml(site.id)}">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z"></path><path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"></path></svg>
            <span>全画面でじっくり読む</span>
          </button>
          <button type="button" class="btn" id="dossier-bookmark-btn" data-bookmark-site="${escapeHtml(site.id)}">
            ${isBookmarked ? '★ しおり保存済' : '☆ しおりに保存'}
          </button>
          <button type="button" class="btn" id="dossier-next-btn" data-next-site="${escapeHtml(site.id)}">
            次の世界遺産へ →
          </button>
        </div>

        <div class="dossier-meta-grid">
          <div>
            <span class="meta-cell-label">所在国・地域</span>
            <span class="meta-cell-val">${escapeHtml(
              site.country === site.regionLabel ? site.country : `${site.country}（${site.regionLabel}）`
            )}</span>
          </div>
          <div>
            <span class="meta-cell-label">座標（緯度・経度）</span>
            <span class="meta-cell-val meta-cell-val--mono">${escapeHtml(formatCoords(site.lat, site.lng))}</span>
          </div>
          <div>
            <span class="meta-cell-label">時代区分</span>
            <span class="meta-cell-val">${escapeHtml(site.eraLabel)}</span>
          </div>
          <div>
            <span class="meta-cell-label">標高・地形</span>
            <span class="meta-cell-val">${escapeHtml(site.elevation)}</span>
          </div>
        </div>

        <div class="dossier-block">
          <h3>場所と地理的特徴</h3>
          <p>${escapeHtml(site.locationSummary)}</p>
        </div>

        <div class="dossier-block">
          <h3>歴史と沿革</h3>
          ${historyParas}
          <ul class="mini-timeline">${timelineHtml}</ul>
        </div>

        <div class="dossier-block">
          <h3>世界遺産登録の経緯</h3>
          <p>${escapeHtml(site.inscriptionStory)}</p>
          <div class="criteria-pills">${criteriaHtml}</div>
        </div>

        <div class="dossier-block">
          <h3>知られざる雑学・トリビア（全${(site.trivia || []).length}選）</h3>
          <div class="trivia-list">${triviaHtml}</div>
        </div>
      </div>
    `;

    // Scroll dossier panel back to top on site change
    const bodyEl = document.querySelector('.inspector-body');
    if (bodyEl) bodyEl.scrollTop = 0;

    // Bind buttons inside Dossier
    const satBtn = panel.querySelector('#dossier-satellite-btn');
    if (satBtn) satBtn.addEventListener('click', () => flyToSiteSatellite(site.id));

    const modalBtn = panel.querySelector('#dossier-open-modal-btn');
    if (modalBtn) modalBtn.addEventListener('click', () => openReaderModal(site.id));

    const bmBtn = panel.querySelector('#dossier-bookmark-btn');
    if (bmBtn) bmBtn.addEventListener('click', () => toggleBookmark(site.id));

    const nextBtn = panel.querySelector('#dossier-next-btn');
    if (nextBtn) {
      nextBtn.addEventListener('click', () => {
        const list = getFilteredSites();
        const pool = list.length > 0 ? list : SITES;
        const idx = pool.findIndex((s) => s.id === site.id);
        const nextSite = pool[(idx + 1) % pool.length];
        if (nextSite) {
          selectSite(nextSite.id, { fly: true, zoom: 6, switchTab: true, markVisited: true });
        }
      });
    }
  }

  // =========================================================================
  // Directory List Rendering
  // =========================================================================
  function renderDirectory() {
    const listEl = document.getElementById('site-directory-list');
    const countLabel = document.getElementById('directory-result-label');
    const tabCount = document.getElementById('directory-tab-count');
    if (!listEl) return;

    const sites = getFilteredSites();
    if (countLabel) countLabel.textContent = `${sites.length}件を表示`;
    if (tabCount) tabCount.textContent = String(sites.length);

    if (sites.length === 0) {
      listEl.innerHTML =
        '<li style="padding:24px 12px;text-align:center;color:var(--text-muted);font-size:0.84rem;">条件に一致する世界遺産がありません。検索語やフィルタを変更してください。</li>';
      return;
    }

    listEl.innerHTML = sites
      .map((site) => {
        const isSelected = state.selectedSiteId === site.id;
        const isVisited = state.exploredIds.has(site.id);
        const isBookmarked = state.bookmarkIds.has(site.id);
        return `
          <li>
            <button type="button" class="site-list-item ${isSelected ? 'is-selected' : ''}" data-select-site="${escapeHtml(site.id)}">
              <div>
                <span class="site-list-title">${escapeHtml(site.name)}</span>
                <span class="site-list-meta">
                  <span class="cat-dot cat-dot--${escapeHtml(site.category)}" aria-hidden="true"></span>
                  <span>${escapeHtml(site.country)}</span>
                  <span>·</span>
                  <span>${site.yearInscribed}年</span>
                  ${site.inDanger ? '<span style="color:var(--cat-danger);font-weight:700;">· 危機</span>' : ''}
                </span>
              </div>
              <div class="site-list-badges">
                ${isBookmarked ? '<span title="しおり保存済" style="color:var(--brand-brass);">★</span>' : ''}
                ${isVisited ? '<span class="visited-mark">踏破</span>' : ''}
              </div>
            </button>
          </li>
        `;
      })
      .join('');
  }

  function setInspectorTab(tabName) {
    state.inspectorTab = tabName;
    const dossierTab = document.getElementById('tab-dossier');
    const dirTab = document.getElementById('tab-directory');
    const dossierPanel = document.getElementById('panel-dossier');
    const dirPanel = document.getElementById('panel-directory');

    const isDossier = tabName === 'dossier';
    if (dossierTab) {
      dossierTab.classList.toggle('is-active', isDossier);
      dossierTab.setAttribute('aria-selected', String(isDossier));
    }
    if (dirTab) {
      dirTab.classList.toggle('is-active', !isDossier);
      dirTab.setAttribute('aria-selected', String(!isDossier));
    }
    if (dossierPanel) dossierPanel.hidden = !isDossier;
    if (dirPanel) dirPanel.hidden = isDossier;
  }

  function toggleBookmark(siteId) {
    if (state.bookmarkIds.has(siteId)) {
      state.bookmarkIds.delete(siteId);
      showToast('しおりから解除しました');
    } else {
      state.bookmarkIds.add(siteId);
      showToast('しおりに保存しました');
    }
    saveIdSet(STORAGE_KEYS.bookmarks, state.bookmarkIds);
    updateMetricsUI();

    const current = getSiteById(state.selectedSiteId);
    if (current) renderDossier(current);
    renderDirectory();
    refreshReaderBookmarkButton(siteId);
  }

  function updateMetricsUI() {
    const exploredCount = state.exploredIds.size;
    const total = SITES.length;
    const progressText = `${exploredCount} / ${total}`;

    const heroEl = document.getElementById('metric-explored-progress');
    if (heroEl) heroEl.textContent = progressText;

    const footerEl = document.getElementById('footer-explored-count');
    if (footerEl) footerEl.textContent = progressText;

    const bmCount = document.getElementById('bookmark-count');
    if (bmCount) bmCount.textContent = String(state.bookmarkIds.size);
  }

  // =========================================================================
  // Full Archival Reader Modal
  // =========================================================================
  function openReaderModal(siteId) {
    const site = getSiteById(siteId);
    const backdrop = document.getElementById('reader-modal');
    const body = document.getElementById('reader-modal-body');
    const footer = document.getElementById('reader-modal-footer');
    const breadcrumb = document.getElementById('reader-breadcrumb');
    if (!site || !backdrop || !body) return;

    state.exploredIds.add(site.id);
    saveIdSet(STORAGE_KEYS.explored, state.exploredIds);
    updateMetricsUI();

    const catLabel = CATEGORY_LABELS[site.category] || '';
    const locLabel =
      site.country === site.regionLabel ? site.country : `${site.country}（${site.regionLabel}）`;
    if (breadcrumb) {
      breadcrumb.textContent =
        site.country === site.regionLabel
          ? `${site.country} / ${site.yearInscribed}年登録`
          : `${site.regionLabel} / ${site.country} / ${site.yearInscribed}年登録`;
    }

    const criteriaDetails = (site.criteria || [])
      .map((code) => {
        const c = CRITERIA[code];
        if (!c) return '';
        return `
          <div class="criteria-card">
            <div class="criteria-card-head">
              <span class="criteria-code criteria-code--${c.type}">${c.code}</span>
              <strong>${escapeHtml(c.short)}</strong>
            </div>
            <p>${escapeHtml(c.detail)}</p>
          </div>
        `;
      })
      .join('');

    const historyParas = site.history
      .split('\n')
      .map((p) => `<p>${escapeHtml(p)}</p>`)
      .join('');

    const timelineHtml = (site.timeline || [])
      .map(
        (item) =>
          `<li><span class="mini-timeline-year">${escapeHtml(item.year)}</span>${escapeHtml(item.event)}</li>`
      )
      .join('');

    const triviaHtml = (site.trivia || [])
      .map(
        (tr) => `
          <div class="trivia-item">
            <h4 class="trivia-item-title">● ${escapeHtml(tr.title)}</h4>
            <p class="trivia-item-detail">${escapeHtml(tr.detail)}</p>
          </div>
        `
      )
      .join('');

    body.innerHTML = `
      <div class="modal-hero">
        <img src="${escapeHtml(site.plate)}" alt="" decoding="async" />
        <div class="modal-hero-overlay">
          <div class="dossier-kicker">
            <span class="badge badge--${escapeHtml(site.category)}">${escapeHtml(catLabel)}</span>
            ${site.inDanger ? '<span class="badge badge--danger">危機遺産</span>' : ''}
            <span class="badge badge--year">${site.yearInscribed}年登録</span>
          </div>
          <h2 id="reader-modal-title">${escapeHtml(site.name)}</h2>
          <p style="margin:0;font-size:0.84rem;opacity:0.85;">${escapeHtml(site.englishName)} — ${escapeHtml(site.country)}</p>
        </div>
      </div>

      <div class="modal-article">
        <p class="dossier-tagline" style="font-size:1.02rem;">${escapeHtml(site.tagline)}</p>

        <div class="dossier-meta-grid">
          <div>
            <span class="meta-cell-label">所在地・国名</span>
            <span class="meta-cell-val">${escapeHtml(locLabel)}</span>
          </div>
          <div>
            <span class="meta-cell-label">世界地図の座標</span>
            <span class="meta-cell-val meta-cell-val--mono">${escapeHtml(formatCoords(site.lat, site.lng))}</span>
          </div>
          <div>
            <span class="meta-cell-label">歴史的時代</span>
            <span class="meta-cell-val">${escapeHtml(site.eraLabel)}</span>
          </div>
          <div>
            <span class="meta-cell-label">標高・自然環境</span>
            <span class="meta-cell-val">${escapeHtml(site.elevation)}</span>
          </div>
        </div>

        <section class="modal-section">
          <h3>場所と地理的背景</h3>
          <p>${escapeHtml(site.locationSummary)}</p>
        </section>

        <section class="modal-section">
          <h3>歴史ストーリーと年表</h3>
          ${historyParas}
          <ul class="mini-timeline" style="margin-top:12px;">${timelineHtml}</ul>
        </section>

        <section class="modal-section">
          <h3>世界遺産登録の経緯と適用基準</h3>
          <p>${escapeHtml(site.inscriptionStory)}</p>
          <div class="criteria-grid">${criteriaDetails}</div>
        </section>

        <section class="modal-section">
          <h3>知られざる雑学・トリビア</h3>
          <div class="modal-trivia-grid">${triviaHtml}</div>
        </section>

        <aside class="modal-pr-note" aria-label="PR：HisatorNotebook">
          <div class="modal-pr-left">
            <img src="./assets/images/hisator-logo.webp" width="28" height="28" alt="" decoding="async" />
            <div>
              <span class="pr-tag-mini" style="margin-right:6px;">PR</span>
              <strong>HisatorNotebook</strong> で世界遺産の歴史年表や旅メモをマインドマップ整理（Windows / Android）
            </div>
          </div>
          <a
            class="btn"
            href="https://hisator-notebook.com/"
            target="_blank"
            rel="sponsored noopener noreferrer"
            style="white-space:nowrap;"
          >
            公式サイト ↗
          </a>
        </aside>
      </div>
    `;

    const idx = SITES.findIndex((s) => s.id === site.id);
    const prevSite = SITES[(idx - 1 + SITES.length) % SITES.length];
    const nextSite = SITES[(idx + 1) % SITES.length];

    if (footer) {
      footer.innerHTML = `
        <button type="button" class="btn" id="modal-prev-btn">← ${escapeHtml(prevSite.name.slice(0, 12))}</button>
        <button type="button" class="btn btn-satellite" id="modal-sat-btn">🛰 衛星写真で見る</button>
        <button type="button" class="btn" id="modal-next-btn">${escapeHtml(nextSite.name.slice(0, 12))} →</button>
      `;

      footer.querySelector('#modal-prev-btn').addEventListener('click', () => openReaderModal(prevSite.id));
      footer.querySelector('#modal-next-btn').addEventListener('click', () => openReaderModal(nextSite.id));
      footer.querySelector('#modal-sat-btn').addEventListener('click', () => {
        closeReaderModal();
        flyToSiteSatellite(site.id);
      });
    }

    backdrop.dataset.activeSiteId = site.id;
    refreshReaderBookmarkButton(site.id);
    backdrop.classList.add('is-open');
    backdrop.setAttribute('aria-hidden', 'false');
    document.body.style.overflow = 'hidden';
    body.scrollTop = 0;
  }

  function refreshReaderBookmarkButton(siteId) {
    const backdrop = document.getElementById('reader-modal');
    const bmBtn = document.getElementById('reader-bookmark-btn');
    if (!backdrop || !bmBtn || backdrop.dataset.activeSiteId !== siteId) return;
    bmBtn.textContent = state.bookmarkIds.has(siteId) ? '★ しおり保存済' : '☆ しおりに保存';
  }

  function closeReaderModal() {
    const backdrop = document.getElementById('reader-modal');
    if (!backdrop) return;
    backdrop.classList.remove('is-open');
    backdrop.setAttribute('aria-hidden', 'true');
    document.body.style.overflow = '';
  }

  // =========================================================================
  // Era Timeline Section
  // =========================================================================
  function renderEraSection() {
    const tabsEl = document.getElementById('era-tabs');
    const gridEl = document.getElementById('timeline-grid');
    if (!tabsEl || !gridEl) return;

    const eraKeys = ['all', 'ancient', 'medieval', 'early-modern', 'modern', 'earth-history'];
    tabsEl.innerHTML = eraKeys
      .map((key) => {
        const isActive = state.eraFilter === key;
        if (key === 'all') {
          return `<button type="button" class="era-tab ${isActive ? 'is-active' : ''}" data-era="all">すべての時代<span>全${SITES.length}件</span></button>`;
        }
        const meta = ERA_META[key];
        const count = SITES.filter((s) => s.era === key).length;
        return `<button type="button" class="era-tab ${isActive ? 'is-active' : ''}" data-era="${key}">${escapeHtml(meta.label)}<span>${escapeHtml(meta.span)} (${count})</span></button>`;
      })
      .join('');

    const filtered = state.eraFilter === 'all' ? SITES : SITES.filter((s) => s.era === state.eraFilter);

    gridEl.innerHTML = filtered
      .map((site) => {
        const catLabel = CATEGORY_LABELS[site.category] || '';
        return `
          <article class="timeline-card">
            <div>
              <div class="timeline-card-top">
                <span class="timeline-card-era">${escapeHtml(site.eraLabel)}</span>
                <span class="timeline-card-year">${site.yearInscribed}年登録</span>
              </div>
              <h3 class="timeline-card-title">${escapeHtml(site.name)}</h3>
              <p class="timeline-card-summary">${escapeHtml(site.tagline)}</p>
            </div>
            <div class="timeline-card-foot">
              <span class="timeline-card-country" title="${escapeHtml(site.country)} · ${escapeHtml(catLabel)}">
                <span class="cat-dot cat-dot--${escapeHtml(site.category)}"></span>
                ${escapeHtml(site.country)} · ${escapeHtml(catLabel)}
              </span>
              <div class="timeline-card-actions">
                <button type="button" class="text-link-btn" data-fly-site="${escapeHtml(site.id)}">地図で見る →</button>
                <button type="button" class="text-link-btn" data-read-site="${escapeHtml(site.id)}" style="color:var(--text-secondary);">詳細</button>
              </div>
            </div>
          </article>
        `;
      })
      .join('');
  }

  // =========================================================================
  // UNESCO Guide Criteria & Delisted Section
  // =========================================================================
  function renderUnescoGuideData() {
    const criteriaGrid = document.getElementById('criteria-grid');
    if (criteriaGrid) {
      const keys = ['i', 'ii', 'iii', 'iv', 'v', 'vi', 'vii', 'viii', 'ix', 'x'];
      criteriaGrid.innerHTML = keys
        .map((k) => {
          const c = CRITERIA[k];
          if (!c) return '';
          return `
            <div class="criteria-card">
              <div class="criteria-card-head">
                <span class="criteria-code criteria-code--${c.type}">${c.code}</span>
                <strong>${escapeHtml(c.short)}</strong>
              </div>
              <p>${escapeHtml(c.detail)}</p>
            </div>
          `;
        })
        .join('');
    }

    const delistedGrid = document.getElementById('delisted-grid');
    if (delistedGrid) {
      delistedGrid.innerHTML = DELISTED.map(
        (d) => `
          <article class="delisted-card">
            <span class="delisted-years">${escapeHtml(d.years)}</span>
            <h4>${escapeHtml(d.name)}（${escapeHtml(d.country)}）</h4>
            <p>${escapeHtml(d.reason)}</p>
          </article>
        `
      ).join('');
    }
  }

  // =========================================================================
  // Interactive World Heritage Trivia Quiz
  // =========================================================================
  function startNewQuiz() {
    const shuffled = QUIZ_POOL.slice().sort(() => Math.random() - 0.5);
    state.quiz = {
      questions: shuffled.slice(0, Math.min(10, shuffled.length)),
      index: 0,
      score: 0,
      answered: false,
      selectedOpt: null,
      finished: false,
    };
    renderQuiz();
  }

  function renderQuiz() {
    const container = document.getElementById('quiz-container');
    if (!container) return;

    const qState = state.quiz;
    if (qState.questions.length === 0) return;

    if (qState.finished) {
      const pct = Math.round((qState.score / qState.questions.length) * 100);
      let rank = '見習い世界遺産トラベラー';
      if (pct >= 90) rank = '世界遺産グランドマスター';
      else if (pct >= 70) rank = '熟練の文明探検家';
      else if (pct >= 50) rank = '知的好奇心旺盛な旅人';

      container.innerHTML = `
        <div class="quiz-topbar">
          <span class="quiz-progress-text">QUIZ COMPLETE</span>
          <span>正答率 ${pct}%</span>
        </div>
        <h3 class="quiz-question">結果：${qState.questions.length}問中 ${qState.score}問 正解！（称号：${escapeHtml(rank)}）</h3>
        <p style="color:var(--text-secondary);font-size:0.9rem;margin:0 0 18px;">
          気になった世界遺産は、上の世界地図や衛星写真で実際の場所をじっくり探索してみてください。
        </p>
        <div class="quiz-feedback-actions">
          <button type="button" class="btn btn-primary" id="quiz-retry-inline">もう一度10問に挑戦する</button>
          <a class="btn" href="#map-explorer">世界地図へ戻る</a>
        </div>
      `;
      const retryBtn = container.querySelector('#quiz-retry-inline');
      if (retryBtn) retryBtn.addEventListener('click', startNewQuiz);
      return;
    }

    const q = qState.questions[qState.index];
    const letters = ['A', 'B', 'C', 'D'];
    const relatedSite = getSiteById(q.siteId);

    const optionsHtml = q.options
      .map((opt, i) => {
        let cls = 'quiz-opt-btn';
        if (qState.answered) {
          if (i === q.answer) cls += ' is-correct';
          else if (i === qState.selectedOpt) cls += ' is-wrong';
        }
        return `
          <button type="button" class="${cls}" data-quiz-opt="${i}" ${qState.answered ? 'disabled' : ''}>
            <span class="quiz-opt-letter">${letters[i]}</span>
            <span>${escapeHtml(opt)}</span>
          </button>
        `;
      })
      .join('');

    let feedbackHtml = '';
    if (qState.answered) {
      const isOk = qState.selectedOpt === q.answer;
      const isLast = qState.index === qState.questions.length - 1;
      feedbackHtml = `
        <div class="quiz-feedback">
          <div class="quiz-feedback-head ${isOk ? 'is-ok' : 'is-ng'}">
            ${isOk ? '正解！' : `惜しい！ 正解は「${letters[q.answer]}」です`}
          </div>
          <p>${escapeHtml(q.explanation)}</p>
          <div class="quiz-feedback-actions">
            <button type="button" class="btn btn-primary" id="quiz-next-btn">
              ${isLast ? '結果を見る →' : '次の問題へ →'}
            </button>
            ${
              relatedSite
                ? `<button type="button" class="btn" data-fly-site="${escapeHtml(relatedSite.id)}">🗺 「${escapeHtml(relatedSite.name)}」を地図で見る</button>`
                : ''
            }
          </div>
        </div>
      `;
    }

    container.innerHTML = `
      <div class="quiz-topbar">
        <span class="quiz-progress-text">Q${qState.index + 1} / ${qState.questions.length}</span>
        <span>現在のスコア：<strong>${qState.score}</strong> 問正解</span>
      </div>
      <h3 class="quiz-question">${escapeHtml(q.question)}</h3>
      <div class="quiz-options">${optionsHtml}</div>
      ${feedbackHtml}
    `;

    container.querySelectorAll('[data-quiz-opt]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (state.quiz.answered) return;
        const chosen = Number(btn.dataset.quizOpt);
        state.quiz.answered = true;
        state.quiz.selectedOpt = chosen;
        if (chosen === q.answer) state.quiz.score += 1;
        renderQuiz();
      });
    });

    const nextBtn = container.querySelector('#quiz-next-btn');
    if (nextBtn) {
      nextBtn.addEventListener('click', () => {
        if (state.quiz.index + 1 >= state.quiz.questions.length) {
          state.quiz.finished = true;
        } else {
          state.quiz.index += 1;
          state.quiz.answered = false;
          state.quiz.selectedOpt = null;
        }
        renderQuiz();
      });
    }
  }

  // =========================================================================
  // Sync UI Helpers & Event Bindings
  // =========================================================================
  function syncRegionButtons() {
    document.querySelectorAll('[data-region]').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.region === state.region);
    });
  }

  function syncCategoryButtons() {
    document.querySelectorAll('[data-category]').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.category === state.category);
    });
  }

  function syncBookmarkButton() {
    const btn = document.getElementById('bookmark-only-btn');
    if (btn) btn.classList.toggle('is-active', state.bookmarkOnly);
  }

  function bindEvents() {
    // Theme toggle
    const themeBtn = document.getElementById('theme-toggle-btn');
    if (themeBtn) {
      themeBtn.addEventListener('click', () => {
        applyTheme(state.theme === 'dark' ? 'light' : 'dark');
      });
    }

    // Region tabs
    document.querySelectorAll('[data-region]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.region = btn.dataset.region;
        syncRegionButtons();
        renderDirectory();
        refreshMarkerVisibilityAndIcons();

        const preset = REGIONS[state.region];
        if (preset && map) {
          map.flyTo(preset.center, preset.zoom, { duration: 1.0 });
        }
      });
    });

    // Category filter buttons
    document.querySelectorAll('[data-category]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.category = btn.dataset.category;
        syncCategoryButtons();
        renderDirectory();
        refreshMarkerVisibilityAndIcons();
      });
    });

    // Map style switcher
    document.querySelectorAll('[data-map-style]').forEach((btn) => {
      btn.addEventListener('click', () => {
        setMapStyle(btn.dataset.mapStyle);
      });
    });

    // Random Surprise Journey button
    const randomBtn = document.getElementById('random-journey-btn');
    if (randomBtn) {
      randomBtn.addEventListener('click', () => {
        const list = getFilteredSites();
        const pool = list.length > 1 ? list.filter((s) => s.id !== state.selectedSiteId) : SITES;
        const picked = pool[Math.floor(Math.random() * pool.length)];
        if (picked) {
          selectSite(picked.id, { fly: true, zoom: 6, switchTab: true, markVisited: true });
          showToast(`🎲 ${picked.country}の「${picked.name}」へ到着しました`);
        }
      });
    }

    // Inspector tabs
    const tabDossier = document.getElementById('tab-dossier');
    const tabDir = document.getElementById('tab-directory');
    if (tabDossier) tabDossier.addEventListener('click', () => setInspectorTab('dossier'));
    if (tabDir) tabDir.addEventListener('click', () => setInspectorTab('directory'));

    // Search input
    const searchInput = document.getElementById('site-search-input');
    const searchClear = document.getElementById('site-search-clear');
    if (searchInput) {
      searchInput.addEventListener('input', () => {
        state.searchQuery = searchInput.value;
        if (searchClear) searchClear.classList.toggle('is-visible', state.searchQuery.length > 0);
        renderDirectory();
        refreshMarkerVisibilityAndIcons();
      });
    }
    if (searchClear) {
      searchClear.addEventListener('click', () => {
        state.searchQuery = '';
        if (searchInput) {
          searchInput.value = '';
          searchInput.focus();
        }
        searchClear.classList.remove('is-visible');
        renderDirectory();
        refreshMarkerVisibilityAndIcons();
      });
    }

    // Sort & Bookmark filter
    const sortSelect = document.getElementById('site-sort-select');
    if (sortSelect) {
      sortSelect.addEventListener('change', () => {
        state.sortBy = sortSelect.value;
        renderDirectory();
      });
    }

    const bmOnlyBtn = document.getElementById('bookmark-only-btn');
    if (bmOnlyBtn) {
      bmOnlyBtn.addEventListener('click', () => {
        state.bookmarkOnly = !state.bookmarkOnly;
        syncBookmarkButton();
        renderDirectory();
        refreshMarkerVisibilityAndIcons();
      });
    }

    // Directory list clicks (delegated)
    const dirList = document.getElementById('site-directory-list');
    if (dirList) {
      dirList.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-select-site]');
        if (!btn) return;
        selectSite(btn.dataset.selectSite, { fly: true, zoom: 6, switchTab: true, markVisited: true });
      });
    }

    // Era tabs (delegated)
    const eraTabs = document.getElementById('era-tabs');
    if (eraTabs) {
      eraTabs.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-era]');
        if (!btn) return;
        state.eraFilter = btn.dataset.era;
        renderEraSection();
      });
    }

    // Global delegated actions: fly to site / open reader modal
    document.addEventListener('click', (e) => {
      const flyBtn = e.target.closest('[data-fly-site]');
      if (flyBtn) {
        jumpToSiteFromSection(flyBtn.dataset.flySite);
        return;
      }
      const readBtn = e.target.closest('[data-read-site]');
      if (readBtn) {
        openReaderModal(readBtn.dataset.readSite);
      }
    });

    // Quiz restart button
    const quizRestart = document.getElementById('quiz-restart-btn');
    if (quizRestart) quizRestart.addEventListener('click', startNewQuiz);

    // Reader modal controls
    const modalBackdrop = document.getElementById('reader-modal');
    const modalClose = document.getElementById('reader-close-btn');
    const modalBm = document.getElementById('reader-bookmark-btn');
    const modalCopy = document.getElementById('reader-copy-btn');

    if (modalClose) modalClose.addEventListener('click', closeReaderModal);
    if (modalBackdrop) {
      modalBackdrop.addEventListener('click', (e) => {
        if (e.target === modalBackdrop) closeReaderModal();
      });
    }
    if (modalBm) {
      modalBm.addEventListener('click', () => {
        const id = modalBackdrop && modalBackdrop.dataset.activeSiteId;
        if (id) toggleBookmark(id);
      });
    }
    if (modalCopy) {
      modalCopy.addEventListener('click', () => {
        const id = modalBackdrop && modalBackdrop.dataset.activeSiteId;
        if (!id) return;
        const url = new URL(window.location.href);
        url.searchParams.set('site', id);
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard
            .writeText(url.toString())
            .then(() => showToast('この世界遺産の共有URLをコピーしました'))
            .catch(() => showToast('URLのコピーに失敗しました'));
        }
      });
    }

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') closeReaderModal();
    });
  }

  // =========================================================================
  // Initialization
  // =========================================================================
  function init() {
    applyTheme(state.theme);

    // Populate totals
    const totalSitesEl = document.getElementById('metric-total-sites');
    if (totalSitesEl) totalSitesEl.textContent = String(SITES.length);

    const totalTriviaEl = document.getElementById('metric-total-trivia');
    if (totalTriviaEl) {
      const triviaCount = SITES.reduce((acc, s) => acc + (s.trivia ? s.trivia.length : 0), 0);
      totalTriviaEl.textContent = String(triviaCount);
    }

    // Check URL deep link (?site=...)
    let initialSiteId = 'abu-simbel';
    let shouldFlyInitially = false;
    try {
      const params = new URLSearchParams(window.location.search);
      const paramSite = params.get('site');
      if (paramSite && getSiteById(paramSite)) {
        initialSiteId = paramSite;
        shouldFlyInitially = true;
      }
    } catch (_) {}

    state.selectedSiteId = initialSiteId;

    initMap();
    bindEvents();
    renderUnescoGuideData();
    renderEraSection();
    startNewQuiz();

    // Render initial dossier without forcing map zoom away from full world view (unless deep-linked)
    selectSite(initialSiteId, {
      fly: shouldFlyInitially,
      zoom: shouldFlyInitially ? 6 : null,
      switchTab: true,
      markVisited: false,
    });
    updateMetricsUI();

    // Warm browser cache for all regional plates
    const uniquePlates = Array.from(new Set(SITES.map((s) => s.plate).filter(Boolean)));
    uniquePlates.forEach((src) => {
      const img = new Image();
      img.src = src;
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
