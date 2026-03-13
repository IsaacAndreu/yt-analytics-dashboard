const API = '';
let currentChannelId = null;
let charts = {};
let selectedChannels = new Set();
let channelStatsCache = {};
let allChannels = [];
let activeTagFilter = '';

// ─── INIT ─────────────────────────────────────────────────────────────────

document.addEventListener('DOMContentLoaded', () => {
  checkUrlParams();
  loadChannelNav();
  showOverview();
  setupEventListeners();
});

function checkUrlParams() {
  const params = new URLSearchParams(window.location.search);
  if (params.get('success')) {
    showToast('Canal conectado correctamente', 'green');
    history.replaceState({}, '', '/');
  }
  if (params.get('error')) {
    showToast('Error: ' + decodeURIComponent(params.get('error')), 'red');
    history.replaceState({}, '', '/');
  }
}

function setupEventListeners() {
  document.getElementById('btn-add-channel').addEventListener('click', addChannel);
  document.getElementById('btn-sync').addEventListener('click', syncChannel);

  document.querySelectorAll('.tab').forEach(btn => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  document.querySelectorAll('.filter-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.filter-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      loadVideos(currentChannelId, btn.dataset.status);
    });
  });

  document.getElementById('period-select').addEventListener('change', (e) => {
    if (currentChannelId) loadAnalytics(currentChannelId, parseInt(e.target.value));
  });

  document.getElementById('ov-period-select').addEventListener('change', (e) => {
    loadOverviewCharts(parseInt(e.target.value));
  });

  const OV_TABS = ['ov-channels','ov-scheduled','ov-calendario','ov-monthly','ov-topvideos','ov-comparativa','ov-chart'];
  document.getElementById('overview-tabs').addEventListener('click', (e) => {
    const btn = e.target.closest('.tab');
    if (!btn) return;
    document.querySelectorAll('#overview-tabs .tab').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    const tab = btn.dataset.tab;
    OV_TABS.forEach(t => {
      document.getElementById(`tab-${t}`).style.display = tab === t ? '' : 'none';
    });
    if (tab === 'ov-chart') loadOverviewCharts(parseInt(document.getElementById('ov-period-select').value));
    if (tab === 'ov-monthly') loadOverviewMonthly(parseInt(document.getElementById('ov-monthly-months-select').value));
    if (tab === 'ov-topvideos') loadTopVideos(document.getElementById('topvideos-sort-select').value);
    if (tab === 'ov-scheduled') loadScheduled();
    if (tab === 'ov-calendario') loadCalendar();
    if (tab === 'ov-comparativa') loadComparativa(
      parseInt(document.getElementById('comparativa-period-select').value),
      document.getElementById('comparativa-metric-select').value
    );
  });

  document.getElementById('comparativa-period-select').addEventListener('change', () => {
    loadComparativa(parseInt(document.getElementById('comparativa-period-select').value), document.getElementById('comparativa-metric-select').value);
  });
  document.getElementById('comparativa-metric-select').addEventListener('change', () => {
    loadComparativa(parseInt(document.getElementById('comparativa-period-select').value), document.getElementById('comparativa-metric-select').value);
  });

  document.getElementById('topvideos-sort-select').addEventListener('change', (e) => {
    loadTopVideos(e.target.value);
  });

  document.getElementById('ov-monthly-months-select').addEventListener('change', (e) => {
    loadOverviewMonthly(parseInt(e.target.value));
  });

  document.getElementById('btn-refresh-overview').addEventListener('click', showOverview);
  document.querySelector('[data-view="overview"]').addEventListener('click', showOverview);
}

// ─── NAVIGATION ───────────────────────────────────────────────────────────

async function loadChannelNav() {
  const channels = await apiFetch('/api/channels');
  const nav = document.getElementById('channel-nav');
  nav.innerHTML = channels.map(ch => `
    <div class="nav-channel" data-id="${ch.id}" onclick="showChannel('${ch.id}', '${ch.name}', '${ch.gmail}', '${ch.thumbnail}')">
      <img src="${ch.thumbnail}" onerror="this.src='https://www.gstatic.com/youtube/img/branding/youtubelogo/svg/youtubelogo.svg'"/>
      <span>${ch.name}</span>
    </div>
  `).join('');
}

// ─── OVERVIEW ─────────────────────────────────────────────────────────────

async function showOverview() {
  setActiveNav('overview');
  document.getElementById('view-overview').style.display = '';
  document.getElementById('view-channel').style.display = 'none';

  const grid = document.getElementById('overview-cards');
  const empty = document.getElementById('empty-state');
  grid.innerHTML = '<div class="loading">Cargando canales...</div>';
  document.getElementById('overview-totals').innerHTML = '<div class="loading" style="font-size:13px">Cargando totales...</div>';

  channelStatsCache = {};
  allChannels = await apiFetch('/api/channels');

  if (!allChannels.length) {
    grid.innerHTML = '';
    empty.style.display = '';
    return;
  }
  empty.style.display = 'none';

  if (selectedChannels.size === 0) {
    allChannels.forEach(ch => selectedChannels.add(ch.id));
  }

  // Build tag filter bar
  buildTagFilterBar(allChannels);

  renderChannelCards(allChannels);
}

function renderChannelCards(channels) {
  const grid = document.getElementById('overview-cards');
  const filtered = activeTagFilter
    ? channels.filter(ch => (ch.tags || '').split(',').map(t => t.trim()).includes(activeTagFilter))
    : channels;

  grid.innerHTML = '';
  for (const ch of filtered) {
    const isSelected = selectedChannels.has(ch.id);
    const tagChips = renderTagChips(ch.tags || '');
    const card = document.createElement('div');
    card.className = 'channel-card' + (isSelected ? '' : ' excluded');
    card.id = `card-${ch.id}`;
    card.innerHTML = `
      <div class="card-header">
        <img src="${ch.thumbnail}" onerror="this.style.display='none'"/>
        <div style="flex:1;min-width:0">
          <div class="name">${ch.name}</div>
          <div class="email">${ch.gmail}</div>
        </div>
        <button class="ch-toggle ${isSelected ? 'active' : ''}" data-id="${ch.id}" title="Incluir en totales"></button>
      </div>
      <div class="card-tags" id="card-tags-${ch.id}">
        ${tagChips}
        <button class="tag-edit-btn" onclick="editTags('${ch.id}', event)" title="Editar etiquetas">✏</button>
      </div>
      <div class="card-stats" id="ov-stats-${ch.id}">
        <div class="loading" style="grid-column:1/-1; padding:10px 0; font-size:12px;">Cargando...</div>
      </div>
    `;
    card.querySelector('.ch-toggle').addEventListener('click', (e) => {
      e.stopPropagation();
      const id = e.currentTarget.dataset.id;
      if (selectedChannels.has(id)) {
        selectedChannels.delete(id);
        e.currentTarget.classList.remove('active');
        document.getElementById(`card-${id}`).classList.add('excluded');
      } else {
        selectedChannels.add(id);
        e.currentTarget.classList.add('active');
        document.getElementById(`card-${id}`).classList.remove('excluded');
      }
      recalcTotals();
    });
    card.addEventListener('click', () => showChannel(ch.id, ch.name, ch.gmail, ch.thumbnail));
    grid.appendChild(card);

    apiFetch(`/api/channels/${ch.id}/stats/realtime`).then(stats => {
      const el = document.getElementById(`ov-stats-${ch.id}`);
      if (!el) return;
      el.innerHTML = `
        <div class="stat-item"><label>Suscriptores</label><div class="val">${fmt(stats.subscribers)}</div></div>
        <div class="stat-item"><label>Vistas totales</label><div class="val">${fmt(stats.total_views)}</div></div>
        <div class="stat-item"><label>Videos</label><div class="val">${fmt(stats.video_count)}</div></div>
        <div class="stat-item"><label>Ingresos hoy</label><div class="val">€${(stats.estimated_revenue||0).toFixed(2)}</div></div>
      `;
      channelStatsCache[ch.id] = stats;
      recalcTotals();
    }).catch(() => {
      const el = document.getElementById(`ov-stats-${ch.id}`);
      if (el) el.innerHTML = '<span style="color:#888;font-size:12px">Error cargando stats</span>';
    });
  }
}

// ─── TAG SYSTEM ───────────────────────────────────────────────────────────

function renderTagChips(tags) {
  if (!tags || !tags.trim()) return '';
  return tags.split(',').map(t => t.trim()).filter(Boolean)
    .map(t => `<span class="tag-chip">${t}</span>`).join('');
}

function buildTagFilterBar(channels) {
  const bar = document.getElementById('tag-filter-bar');
  const allTags = [...new Set(
    channels.flatMap(ch => (ch.tags || '').split(',').map(t => t.trim()).filter(Boolean))
  )];

  if (!allTags.length) {
    bar.style.display = 'none';
    return;
  }
  bar.style.display = 'flex';
  bar.innerHTML = `
    <button class="tag-filter-btn ${!activeTagFilter ? 'active' : ''}" onclick="setTagFilter('')">Todos</button>
    ${allTags.map(t => `<button class="tag-filter-btn ${activeTagFilter === t ? 'active' : ''}" onclick="setTagFilter('${t}')">${t}</button>`).join('')}
  `;
}

function setTagFilter(tag) {
  activeTagFilter = tag;
  buildTagFilterBar(allChannels);
  renderChannelCards(allChannels);
}

async function editTags(channelId, event) {
  event.stopPropagation();
  const ch = allChannels.find(c => c.id === channelId);
  if (!ch) return;

  const container = document.getElementById(`card-tags-${channelId}`);
  const currentTags = ch.tags || '';

  container.innerHTML = `
    <input class="tag-input" id="tag-input-${channelId}" type="text" value="${currentTags}" placeholder="ej: español, cocina, travel" onclick="event.stopPropagation()"/>
    <button class="tag-save-btn" onclick="saveTags('${channelId}', event)">✓</button>
    <button class="tag-save-btn" style="background:#3a1a1a" onclick="cancelTagEdit('${channelId}', event)">✕</button>
  `;
  const input = document.getElementById(`tag-input-${channelId}`);
  input.focus();
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') saveTags(channelId, e);
    if (e.key === 'Escape') cancelTagEdit(channelId, e);
  });
}

async function saveTags(channelId, event) {
  event.stopPropagation();
  const input = document.getElementById(`tag-input-${channelId}`);
  const tags = input ? input.value.trim() : '';
  try {
    await apiFetch(`/api/channels/${channelId}/tags`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tags }),
    });
    const ch = allChannels.find(c => c.id === channelId);
    if (ch) ch.tags = tags;
    const container = document.getElementById(`card-tags-${channelId}`);
    container.innerHTML = renderTagChips(tags) + `<button class="tag-edit-btn" onclick="editTags('${channelId}', event)" title="Editar etiquetas">✏</button>`;
    buildTagFilterBar(allChannels);
    showToast('Etiquetas guardadas', 'green');
  } catch(e) {
    showToast('Error guardando etiquetas', 'red');
  }
}

function cancelTagEdit(channelId, event) {
  event.stopPropagation();
  const ch = allChannels.find(c => c.id === channelId);
  const container = document.getElementById(`card-tags-${channelId}`);
  container.innerHTML = renderTagChips(ch ? ch.tags || '' : '') + `<button class="tag-edit-btn" onclick="editTags('${channelId}', event)" title="Editar etiquetas">✏</button>`;
}

function recalcTotals() {
  const t = { subscribers: 0, total_views: 0, video_count: 0,
    views: 0, engaged_views: 0, watch_time_minutes: 0, estimated_revenue: 0 };
  for (const id of selectedChannels) {
    const s = channelStatsCache[id];
    if (!s) continue;
    t.subscribers += s.subscribers || 0;
    t.total_views += s.total_views || 0;
    t.video_count += s.video_count || 0;
    t.views += s.views || 0;
    t.engaged_views += s.engaged_views || 0;
    t.watch_time_minutes += s.watch_time_minutes || 0;
    t.estimated_revenue += s.estimated_revenue || 0;
  }
  const el = document.getElementById('overview-totals');
  if (!el) return;
  el.innerHTML = `
    <div class="stat-card"><label>Suscriptores totales</label><div class="val">${fmt(t.subscribers)}</div></div>
    <div class="stat-card"><label>Vistas totales</label><div class="val">${fmt(t.total_views)}</div></div>
    <div class="stat-card"><label>Videos</label><div class="val">${fmt(t.video_count)}</div></div>
    <div class="stat-card"><label>Vistas hoy</label><div class="val blue">${fmt(t.views)}</div></div>
    <div class="stat-card"><label>Vistas interesadas hoy</label><div class="val blue">${fmt(t.engaged_views)}</div></div>
    <div class="stat-card"><label>Watch time hoy</label><div class="val">${fmt(Math.round(t.watch_time_minutes))}m</div></div>
    <div class="stat-card"><label>Ingresos hoy</label><div class="val green">€${t.estimated_revenue.toFixed(2)}</div></div>
  `;
}

async function loadOverviewCharts(days = 30) {
  const data = await apiFetch(`/api/overview/analytics?days=${days}`);
  if (!data || !data.length) return;

  const labels = data.map(d => d.date);
  renderChart('ov-chart-views', labels, data.map(d => d.views), 'Vistas totales', '#ff0000');
  renderChart('ov-chart-engaged', labels, data.map(d => d.engaged_views || 0), 'Vistas interesadas', '#9b59b6');
  renderChart('ov-chart-watchtime', labels, data.map(d => Math.round(d.watch_time_minutes / 60 * 10) / 10), 'Watch time (horas)', '#3498db');
  renderChart('ov-chart-revenue', labels, data.map(d => d.estimated_revenue), 'Ingresos (€)', '#2ecc71');
}

async function loadOverviewMonthly(months = 12) {
  const wrap = document.getElementById('ov-monthly-table-wrap');
  const note = document.getElementById('ov-monthly-channels-note');
  wrap.innerHTML = '<div class="loading">Cargando datos mensuales...</div>';

  const channels = await apiFetch('/api/channels');
  const active = channels.filter(ch => selectedChannels.has(ch.id));
  note.textContent = `${active.length} canal${active.length !== 1 ? 'es' : ''} seleccionado${active.length !== 1 ? 's' : ''}`;

  if (!active.length) {
    wrap.innerHTML = '<div class="empty-state"><p>Selecciona al menos un canal.</p></div>';
    return;
  }

  const results = await Promise.all(
    active.map(ch => apiFetch(`/api/channels/${ch.id}/stats/monthly?months=${months}`)
      .then(rows => ({ name: ch.name, rows })).catch(() => ({ name: ch.name, rows: [] })))
  );

  const agg = {};
  for (const { rows } of results) {
    for (const r of rows) {
      if (!agg[r.month]) agg[r.month] = { views: 0, engaged_views: 0, watch_time_hours: 0, estimated_revenue: 0 };
      agg[r.month].views += r.views;
      agg[r.month].engaged_views += r.engaged_views;
      agg[r.month].watch_time_hours += r.watch_time_hours;
      agg[r.month].estimated_revenue += r.estimated_revenue;
    }
  }

  const sorted = Object.keys(agg).sort();
  if (!sorted.length) {
    wrap.innerHTML = '<div class="empty-state"><p>Sin datos disponibles.</p></div>';
    return;
  }

  wrap.innerHTML = buildMonthlyTable(sorted, agg);
}

// ─── CALENDAR ─────────────────────────────────────────────────────────────

async function loadCalendar() {
  const wrap = document.getElementById('calendar-wrap');
  wrap.innerHTML = '<div class="loading">Cargando calendario...</div>';
  try {
    const [videos, channels] = await Promise.all([
      apiFetch('/api/overview/scheduled'),
      apiFetch('/api/channels'),
    ]);

    // Map channel id → color
    const colorMap = {};
    channels.forEach((ch, i) => { colorMap[ch.id] = CHANNEL_COLORS[i % CHANNEL_COLORS.length]; });

    // Group videos by date
    const byDate = {};
    for (const v of videos) {
      const d = v.scheduled_at.slice(0, 10);
      if (!byDate[d]) byDate[d] = [];
      byDate[d].push(v);
    }

    // Channel legend
    const legend = channels.map((ch, i) => `
      <div class="cal-legend-item">
        <span class="cal-dot" style="background:${CHANNEL_COLORS[i % CHANNEL_COLORS.length]}"></span>
        <img src="${ch.thumbnail}" style="width:18px;height:18px;border-radius:50%;object-fit:cover" onerror="this.style.display='none'"/>
        <span>${ch.name}</span>
      </div>`).join('');

    // Render 3 months
    const today = new Date();
    let html = `<div class="cal-legend">${legend}</div><div class="cal-months">`;
    for (let m = 0; m < 3; m++) {
      const d = new Date(today.getFullYear(), today.getMonth() + m, 1);
      html += renderCalendarMonth(d, byDate, colorMap);
    }
    html += '</div>';
    wrap.innerHTML = html;
  } catch(e) {
    wrap.innerHTML = '<div class="empty-state"><p>Error cargando calendario.</p></div>';
  }
}

function renderCalendarMonth(firstDay, byDate, colorMap) {
  const MONTHS = ['Enero','Febrero','Marzo','Abril','Mayo','Junio','Julio','Agosto','Septiembre','Octubre','Noviembre','Diciembre'];
  const year = firstDay.getFullYear();
  const month = firstDay.getMonth();
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const todayStr = new Date().toISOString().slice(0, 10);

  let startDow = firstDay.getDay();
  startDow = (startDow + 6) % 7; // Mon=0

  const dayHeaders = 'LMXJVSD'.split('').map(d => `<div class="cal-hd">${d}</div>`).join('');
  let cells = Array(startDow).fill('<div class="cal-cell empty"></div>').join('');

  for (let d = 1; d <= daysInMonth; d++) {
    const ds = `${year}-${String(month+1).padStart(2,'0')}-${String(d).padStart(2,'0')}`;
    const vids = byDate[ds] || [];
    const dots = vids.slice(0, 5).map(v =>
      `<span class="cal-dot" style="background:${colorMap[v.channel_id]||'#888'}" title="${v.title} — ${v.channel_name}"></span>`
    ).join('') + (vids.length > 5 ? `<span class="cal-more">+${vids.length-5}</span>` : '');
    const cls = ['cal-cell', ds === todayStr ? 'cal-today' : '', vids.length ? 'has-vids' : ''].filter(Boolean).join(' ');
    cells += `<div class="${cls}"><span class="cal-day-num">${d}</span><div class="cal-dots">${dots}</div></div>`;
  }

  return `
    <div class="cal-month">
      <h3 class="cal-month-title">${MONTHS[month]} ${year}</h3>
      <div class="cal-grid">${dayHeaders}${cells}</div>
    </div>`;
}

// ─── CHANNEL DETAIL ───────────────────────────────────────────────────────

async function showChannel(id, name, gmail, thumbnail) {
  currentChannelId = id;
  setActiveNav(id);

  document.getElementById('view-overview').style.display = 'none';
  document.getElementById('view-channel').style.display = '';

  document.getElementById('ch-name').textContent = name;
  document.getElementById('ch-email').textContent = gmail;
  document.getElementById('ch-thumb').src = thumbnail;

  switchTab('analytics');
  document.querySelectorAll('.filter-btn').forEach(b => b.classList.remove('active'));
  document.querySelector('.filter-btn[data-status=""]').classList.add('active');

  loadRealtimeStats(id);
  loadAnalytics(id, 30);
  loadMilestone(id);
}

async function load7DayStats(channelId) {
  const data7 = await apiFetch(`/api/channels/${channelId}/stats/analytics?days=7`);
  const sum = arr => arr.reduce((acc, r) => {
    acc.views += r.views;
    acc.engaged_views += r.engaged_views || 0;
    acc.revenue += r.estimated_revenue;
    return acc;
  }, { views: 0, engaged_views: 0, revenue: 0 });
  const last2 = data7.slice(-2);
  return { h48: sum(last2), d7: sum(data7) };
}

async function loadRealtimeStats(channelId) {
  const row = document.getElementById('stats-row');
  row.innerHTML = '<div class="loading">Cargando...</div>';

  const [s, recent] = await Promise.all([
    apiFetch(`/api/channels/${channelId}/stats/realtime`),
    load7DayStats(channelId).catch(() => ({ h48: { views: 0, revenue: 0 }, d7: { views: 0, revenue: 0, engaged_views: 0 } })),
  ]);

  // Revenue forecast: project 7-day pace to full month
  const dailyAvgRevenue = recent.d7.revenue / 7;
  const forecast = (dailyAvgRevenue * 30).toFixed(2);

  row.innerHTML = `
    <div class="stat-card"><label>Suscriptores</label><div class="val">${fmt(s.subscribers)}</div></div>
    <div class="stat-card"><label>Vistas totales</label><div class="val">${fmt(s.total_views)}</div></div>
    <div class="stat-card"><label>Videos</label><div class="val">${fmt(s.video_count)}</div></div>
    <div class="stat-card"><label>Vistas hoy</label><div class="val blue">${fmt(s.views)}</div></div>
    <div class="stat-card"><label>Vistas interesadas</label><div class="val blue">${fmt(s.engaged_views||0)}</div></div>
    <div class="stat-card"><label>Vistas 48h</label><div class="val blue">${fmt(recent.h48.views)}</div></div>
    <div class="stat-card"><label>Vistas 7 días</label><div class="val blue">${fmt(recent.d7.views)}</div></div>
    <div class="stat-card"><label>V. Interesadas 7 días</label><div class="val blue">${fmt(recent.d7.engaged_views)}</div></div>
    <div class="stat-card"><label>Ingresos hoy</label><div class="val green">€${(s.estimated_revenue||0).toFixed(2)}</div></div>
    <div class="stat-card"><label>Ingresos 7 días</label><div class="val green">€${recent.d7.revenue.toFixed(2)}</div></div>
    <div class="stat-card forecast-card"><label>Proyección mensual</label><div class="val green">€${forecast}</div><div class="forecast-note">a ritmo actual</div></div>
    <div class="stat-card"><label>Watch time hoy</label><div class="val">${fmt(Math.round(s.watch_time_minutes))}m</div></div>
  `;
}

// ─── ANALYTICS CHARTS ────────────────────────────────────────────────────

async function loadAnalytics(channelId, days) {
  const data = await apiFetch(`/api/channels/${channelId}/stats/analytics?days=${days}`);
  if (!data || !data.length) return;

  const labels = data.map(d => d.date);
  renderChart('chart-views', labels, data.map(d => d.views), 'Vistas totales', '#ff0000');
  renderChart('chart-engaged', labels, data.map(d => d.engaged_views || 0), 'Vistas interesadas', '#9b59b6');
  renderChart('chart-revenue', labels, data.map(d => d.estimated_revenue), 'Ingresos (€)', '#2ecc71');
  renderChart('chart-watchtime', labels, data.map(d => Math.round(d.watch_time_minutes / 60 * 10) / 10), 'Watch time (horas)', '#3498db');

  const hasImpressions = data.some(d => d.impressions > 0);
  if (hasImpressions) {
    renderChart('chart-impressions', labels, data.map(d => d.impressions || 0), 'Impresiones', '#e67e22');
    renderChart('chart-ctr', labels, data.map(d => d.ctr || 0), 'CTR (%)', '#1abc9c');
  } else {
    ['chart-impressions', 'chart-ctr'].forEach(id => {
      const el = document.getElementById(id);
      if (el) el.parentElement.style.display = 'none';
    });
  }
}

function renderChart(canvasId, labels, data, label, color) {
  const ctx = document.getElementById(canvasId);
  if (!ctx) return;
  if (charts[canvasId]) charts[canvasId].destroy();
  charts[canvasId] = new Chart(ctx, {
    type: 'line',
    data: {
      labels,
      datasets: [{
        label, data,
        borderColor: color,
        backgroundColor: color + '22',
        borderWidth: 2, pointRadius: 2, fill: true, tension: 0.3,
      }]
    },
    options: {
      responsive: true,
      plugins: { legend: { labels: { color: '#888', font: { size: 12 } } } },
      scales: {
        x: { ticks: { color: '#666', maxTicksLimit: 8 }, grid: { color: '#222' } },
        y: { ticks: { color: '#666' }, grid: { color: '#222' } }
      }
    }
  });
}

// ─── BEST DAY TO PUBLISH ──────────────────────────────────────────────────

async function loadBestDay(channelId) {
  const wrap = document.getElementById('best-day-wrap');
  if (!wrap) return;
  try {
    const data = await apiFetch(`/api/channels/${channelId}/best-day`);
    if (!data || !data.length || data.every(d => d.count === 0)) {
      wrap.innerHTML = '';
      return;
    }
    const maxAvg = Math.max(...data.map(d => d.avg_views));
    if (maxAvg === 0) { wrap.innerHTML = ''; return; }

    const bars = data.map(d => {
      const pct = maxAvg > 0 ? Math.round((d.avg_views / maxAvg) * 100) : 0;
      const isBest = d.avg_views === maxAvg && d.count > 0;
      return `
        <div class="bestday-row">
          <span class="bestday-label">${d.day.slice(0, 3)}</span>
          <div class="bestday-bar-wrap">
            <div class="bestday-bar${isBest ? ' best' : ''}" style="width:${pct}%"></div>
          </div>
          <span class="bestday-val">${d.count > 0 ? fmt(d.avg_views) : '—'}</span>
          <span class="bestday-count">${d.count > 0 ? `(${d.count} vídeos)` : ''}</span>
        </div>`;
    }).join('');

    const bestDay = data.reduce((a, b) => b.avg_views > a.avg_views ? b : a, data[0]);
    wrap.innerHTML = `
      <div class="bestday-card">
        <h3 class="bestday-title">Mejor día para publicar</h3>
        <p class="bestday-subtitle">Media de vistas por día de la semana · Mejor día: <strong style="color:var(--green)">${bestDay.day}</strong></p>
        <div class="bestday-chart">${bars}</div>
      </div>`;
  } catch(e) {
    if (wrap) wrap.innerHTML = '';
  }
}

// ─── VIDEOS ───────────────────────────────────────────────────────────────

async function loadVideos(channelId, statusFilter = '') {
  const list = document.getElementById('videos-list');
  list.innerHTML = '<div class="loading">Cargando videos...</div>';

  let url = `/api/channels/${channelId}/videos`;
  if (statusFilter) url += `?status=${statusFilter}`;

  const videos = await apiFetch(url);
  if (!videos.length) {
    list.innerHTML = '<div class="loading">No hay videos. Haz clic en Sincronizar.</div>';
    return;
  }

  list.innerHTML = videos.map(v => {
    const badge = getBadge(v.status, v.privacy, v.scheduled_at);
    const date = v.scheduled_at
      ? `📅 Programado: ${fmtDate(v.scheduled_at)}`
      : v.published_at ? `📅 ${fmtDate(v.published_at)}` : '';
    return `
      <div class="video-item">
        <img src="${v.thumbnail}" onerror="this.style.display='none'"/>
        <div class="video-info">
          <div class="video-title">${v.title}</div>
          <div class="video-meta">${date} &nbsp; ${badge}</div>
        </div>
        <div class="video-stats">
          <span>👁 <strong>${fmt(v.views)}</strong></span>
          <span>👍 <strong>${fmt(v.likes)}</strong></span>
          <span>💬 <strong>${fmt(v.comments)}</strong></span>
        </div>
      </div>`;
  }).join('');
}

function getBadge(status, privacy, scheduledAt) {
  if (scheduledAt) return '<span class="badge badge-scheduled">Programado</span>';
  if (privacy === 'private') return '<span class="badge" style="background:#2a2a2a;color:#aaa">Privado</span>';
  if (status === 'processed' && privacy === 'public') return '<span class="badge badge-published">Publicado</span>';
  if (status === 'processing') return '<span class="badge badge-processing">Procesando</span>';
  return `<span class="badge" style="background:#222">${status}</span>`;
}

// ─── SYNC ──────────────────────────────────────────────────────────────────

async function syncChannel() {
  if (!currentChannelId) return;
  const btn = document.getElementById('btn-sync');
  btn.disabled = true; btn.textContent = '⟳ Sincronizando...';
  try {
    const res = await apiFetch(`/api/channels/${currentChannelId}/sync`, { method: 'POST' });
    showToast(`${res.synced} videos sincronizados`, 'green');
    loadRealtimeStats(currentChannelId);
    const activeTab = document.querySelector('.tab.active').dataset.tab;
    if (activeTab === 'videos') {
      const activeFilter = document.querySelector('.filter-btn.active').dataset.status;
      loadVideos(currentChannelId, activeFilter);
    }
  } catch(e) { showToast('Error al sincronizar', 'red'); }
  btn.disabled = false; btn.textContent = '⟳ Sincronizar';
}

// ─── ADD CHANNEL ──────────────────────────────────────────────────────────

async function addChannel() {
  const { url } = await apiFetch('/auth/login');
  window.location.href = url;
}

// ─── CSV EXPORT ───────────────────────────────────────────────────────────

function exportCSV() {
  window.location.href = '/api/overview/export-csv';
}

// ─── TABS ────────────────────────────────────────────────────────────────

function switchTab(tab) {
  document.querySelectorAll('.tab').forEach(b => b.classList.toggle('active', b.dataset.tab === tab));
  document.getElementById('tab-analytics').style.display = tab === 'analytics' ? '' : 'none';
  document.getElementById('tab-monthly').style.display = tab === 'monthly' ? '' : 'none';
  document.getElementById('tab-videos').style.display = tab === 'videos' ? '' : 'none';

  if (tab === 'videos' && currentChannelId) {
    const activeFilter = document.querySelector('.filter-btn.active').dataset.status;
    loadVideos(currentChannelId, activeFilter);
  }
  if (tab === 'monthly' && currentChannelId) {
    const months = parseInt(document.getElementById('monthly-months-select').value);
    loadMonthlyStats(currentChannelId, months);
  }
}

async function loadMonthlyStats(channelId, months = 12) {
  const wrap = document.getElementById('monthly-table-wrap');
  wrap.innerHTML = '<div class="loading">Cargando datos mensuales...</div>';

  document.getElementById('monthly-months-select').onchange = (e) => {
    loadMonthlyStats(channelId, parseInt(e.target.value));
  };

  try {
    const rows = await apiFetch(`/api/channels/${channelId}/stats/monthly?months=${months}`);
    if (!rows.length) {
      wrap.innerHTML = '<div class="empty-state"><p>Sin datos disponibles aún.</p></div>';
      return;
    }
    const agg = {};
    for (const r of rows) agg[r.month] = r;
    wrap.innerHTML = buildMonthlyTable(Object.keys(agg).sort(), agg);
    loadBestDay(channelId);
  } catch (e) {
    wrap.innerHTML = '<div class="empty-state"><p>Error cargando datos mensuales.</p></div>';
  }
}

// ─── TOP VIDEOS ───────────────────────────────────────────────────────────

async function syncAllChannels() {
  const btn = document.getElementById('btn-sync-all');
  if (btn) { btn.disabled = true; btn.textContent = '⟳ Sincronizando...'; }
  try {
    const res = await apiFetch('/api/overview/sync-all', { method: 'POST' });
    showToast(`${res.synced} videos sincronizados en todos los canales`, 'green');
    loadTopVideos(document.getElementById('topvideos-sort-select').value);
  } catch(e) {
    showToast('Error al sincronizar', 'red');
    if (btn) { btn.disabled = false; btn.textContent = '⟳ Sincronizar todos'; }
  }
}

async function loadTopVideos(sortBy = 'views') {
  const list = document.getElementById('topvideos-list');
  list.innerHTML = '<div class="loading">Cargando top videos...</div>';
  try {
    const videos = await apiFetch(`/api/overview/top-videos?limit=25&sort_by=${sortBy}`);
    if (!videos.length) {
      list.innerHTML = `<div class="empty-state">
        <p>Sin videos. Sincroniza los canales para ver el ranking.</p>
        <button id="btn-sync-all" class="btn-add" style="width:auto;padding:10px 24px;margin-top:8px" onclick="syncAllChannels()">⟳ Sincronizar todos los canales</button>
      </div>`;
      return;
    }
    list.innerHTML = videos.map((v, i) => `
      <div class="video-item">
        <div class="top-rank">#${i + 1}</div>
        <img src="${v.thumbnail}" onerror="this.style.display='none'"/>
        <div class="video-info">
          <div class="video-title">${v.title}</div>
          <div class="video-meta">
            <img src="${v.channel_thumb}" style="width:16px;height:16px;border-radius:50%;vertical-align:middle;margin-right:4px" onerror="this.style.display='none'"/>
            ${v.channel_name} &nbsp;·&nbsp; ${v.published_at ? fmtDate(v.published_at) : ''}
          </div>
        </div>
        <div class="video-stats">
          <span>👁 <strong>${fmt(v.views)}</strong></span>
          <span>👍 <strong>${fmt(v.likes)}</strong></span>
          <span>💬 <strong>${fmt(v.comments)}</strong></span>
        </div>
      </div>`).join('');
  } catch(e) {
    list.innerHTML = '<div class="empty-state"><p>Error cargando videos.</p></div>';
  }
}

// ─── MILESTONES ───────────────────────────────────────────────────────────

const MILESTONES = [1000, 10000, 50000, 100000, 500000, 1000000, 5000000, 10000000];

async function loadMilestone(channelId) {
  const bar = document.getElementById('milestone-bar');
  if (!bar) return;
  try {
    const s = await apiFetch(`/api/channels/${channelId}/stats/realtime`);
    const subs = s.subscribers || 0;
    const next = MILESTONES.find(m => m > subs) || MILESTONES[MILESTONES.length - 1];
    const prev = MILESTONES.filter(m => m <= subs).pop() || 0;
    const pct = prev === next ? 100 : Math.round(((subs - prev) / (next - prev)) * 100);
    const remaining = next - subs;
    bar.innerHTML = `
      <div class="milestone-bar">
        <span class="ms-label">Siguiente hito</span>
        <span class="ms-val">${fmt(subs)}</span>
        <div class="milestone-track"><div class="milestone-fill" style="width:${pct}%"></div></div>
        <span class="milestone-next">${fmt(next)} <span style="color:var(--muted);font-weight:400">(faltan ${fmt(remaining)})</span></span>
      </div>`;
  } catch(e) { bar.innerHTML = ''; }
}

// ─── SCHEDULED ────────────────────────────────────────────────────────────

async function loadScheduled() {
  const list = document.getElementById('scheduled-list');
  list.innerHTML = '<div class="loading">Cargando programados...</div>';
  try {
    const videos = await apiFetch('/api/overview/scheduled');
    if (!videos.length) {
      list.innerHTML = '<div class="empty-state"><p>No hay videos programados. Sincroniza los canales primero.</p></div>';
      return;
    }

    const byChannel = {};
    for (const v of videos) {
      if (!byChannel[v.channel_id]) byChannel[v.channel_id] = { name: v.channel_name, thumb: v.channel_thumb, videos: [] };
      byChannel[v.channel_id].videos.push(v);
    }

    const now = new Date();
    list.innerHTML = Object.values(byChannel).map(ch => {
      const last = new Date(ch.videos[ch.videos.length - 1].scheduled_at);
      const daysLeft = Math.ceil((last - now) / (1000 * 60 * 60 * 24));
      const runwayClass = daysLeft > 14 ? 'runway-ok' : daysLeft > 7 ? 'runway-warn' : 'runway-empty';
      const runwayLabel = daysLeft > 0 ? `${daysLeft}d de contenido` : 'Sin contenido';

      const items = ch.videos.map(v => {
        const d = new Date(v.scheduled_at);
        const daysUntil = Math.ceil((d - now) / (1000 * 60 * 60 * 24));
        const dayLabel = daysUntil === 0 ? 'Hoy' : daysUntil === 1 ? 'Mañana' : `en ${daysUntil}d`;
        return `
          <div class="scheduled-item">
            <img src="${v.thumbnail}" onerror="this.style.display='none'"/>
            <span class="s-title">${v.title}</span>
            <span class="scheduled-date">${d.toLocaleDateString('es-ES', {day:'2-digit',month:'short'})}</span>
            <span class="scheduled-days">${dayLabel}</span>
          </div>`;
      }).join('');

      return `
        <div class="scheduled-channel-block">
          <div class="scheduled-channel-header">
            <img src="${ch.thumb}" onerror="this.style.display='none'"/>
            <span class="ch-title">${ch.name}</span>
            <span class="ch-runway ${runwayClass}">${runwayLabel}</span>
          </div>
          ${items}
        </div>`;
    }).join('');
  } catch(e) {
    list.innerHTML = '<div class="empty-state"><p>Error cargando programados.</p></div>';
  }
}

// ─── COMPARATIVA ──────────────────────────────────────────────────────────

const CHANNEL_COLORS = ['#ff0000','#3498db','#2ecc71','#f39c12','#9b59b6','#1abc9c','#e74c3c','#e67e22'];

async function loadComparativa(days = 30, metric = 'views') {
  const wrap = document.getElementById('tab-ov-comparativa');
  const existing = document.getElementById('comparativa-loading');
  if (!existing) {
    const note = document.createElement('div');
    note.id = 'comparativa-loading';
    note.className = 'loading';
    note.textContent = 'Cargando comparativa...';
    wrap.insertBefore(note, wrap.querySelector('.chart-box'));
  }

  try {
    const channels = await apiFetch(`/api/overview/comparativa?days=${days}`);
    const loadingEl = document.getElementById('comparativa-loading');
    if (loadingEl) loadingEl.remove();
    if (!channels.length) return;

    const metricLabels = { views: 'Vistas', engaged_views: 'V. Interesadas', estimated_revenue: 'Ingresos (€)' };
    const allDates = [...new Set(channels.flatMap(ch => ch.data.map(d => d.date)))].sort();

    const datasets = channels.map((ch, i) => ({
      label: ch.name,
      data: allDates.map(date => {
        const row = ch.data.find(d => d.date === date);
        return row ? row[metric] : 0;
      }),
      borderColor: CHANNEL_COLORS[i % CHANNEL_COLORS.length],
      backgroundColor: 'transparent',
      borderWidth: 2, pointRadius: 1, tension: 0.3,
    }));

    const ctx = document.getElementById('chart-comparativa');
    if (!ctx) return;
    if (charts['chart-comparativa']) charts['chart-comparativa'].destroy();
    charts['chart-comparativa'] = new Chart(ctx, {
      type: 'line',
      data: { labels: allDates, datasets },
      options: {
        responsive: true,
        plugins: {
          legend: { labels: { color: '#aaa', font: { size: 12 } } },
          title: { display: true, text: metricLabels[metric] || metric, color: '#888', font: { size: 13 } },
        },
        scales: {
          x: { ticks: { color: '#666', maxTicksLimit: 10 }, grid: { color: '#222' } },
          y: { ticks: { color: '#666' }, grid: { color: '#222' } },
        },
      },
    });
  } catch(e) {
    const loadingEl = document.getElementById('comparativa-loading');
    if (loadingEl) loadingEl.textContent = 'Error cargando comparativa.';
  }
}

// ─── HELPERS ────────────────────────────────────────────────────────────

function rpm(revenue, engaged_views) {
  if (!engaged_views) return '—';
  return '€' + ((revenue / engaged_views) * 1000).toFixed(2);
}

function fmtDelta(current, previous) {
  if (!previous) return '<span class="delta-neutral">—</span>';
  const pct = ((current - previous) / previous) * 100;
  const sign = pct >= 0 ? '+' : '';
  const cls = pct >= 0 ? 'delta-up' : 'delta-down';
  return `<span class="${cls}">${sign}${pct.toFixed(1)}%</span>`;
}

function buildMonthlyTable(sorted, agg) {
  const monthNames = { '01':'Enero','02':'Febrero','03':'Marzo','04':'Abril','05':'Mayo',
    '06':'Junio','07':'Julio','08':'Agosto','09':'Septiembre','10':'Octubre','11':'Noviembre','12':'Diciembre' };
  const total = sorted.reduce((acc, k) => {
    acc.views += agg[k].views; acc.engaged_views += agg[k].engaged_views || 0; acc.revenue += agg[k].estimated_revenue; return acc;
  }, { views: 0, engaged_views: 0, revenue: 0 });

  const rowsHtml = [...sorted].reverse().map((k, i, arr) => {
    const prevKey = arr[i + 1];
    const prev = prevKey ? agg[prevKey] : null;
    const m = agg[k];
    const [year, mon] = k.split('-');
    const isCurrentMonth = k === new Date().toISOString().slice(0, 7);
    const rowStyle = isCurrentMonth ? ' style="background:rgba(255,0,0,0.04)"' : '';
    return `<tr${rowStyle}>
      <td>${monthNames[mon] || mon} <span style="color:var(--muted);font-weight:400">${year}</span>${isCurrentMonth ? ' <span style="font-size:10px;color:var(--red);font-weight:700;text-transform:uppercase">en curso</span>' : ''}</td>
      <td><span class="cell-val">${fmt(m.views)}</span><span class="cell-delta">${prev ? fmtDelta(m.views, prev.views) : '<span class="delta-neutral">—</span>'}</span></td>
      <td class="engaged-cell"><span class="cell-val">${fmt(m.engaged_views)}</span></td>
      <td><span class="cell-val">${fmt(Math.round(m.watch_time_hours))}h</span></td>
      <td class="revenue-cell"><span class="cell-val">€${m.estimated_revenue.toFixed(2)}</span><span class="cell-delta">${prev ? fmtDelta(m.estimated_revenue, prev.estimated_revenue) : '<span class="delta-neutral">—</span>'}</span></td>
      <td class="rpm-cell">${rpm(m.estimated_revenue, m.engaged_views)}</td>
    </tr>`;
  }).join('');

  const totalRpm = rpm(total.revenue, total.engaged_views);
  return `
    <div class="monthly-wrap">
      <table class="monthly-table">
        <thead><tr><th>Mes</th><th>Vistas</th><th>V. Interesadas</th><th>Watch Time</th><th>Ingresos</th><th>RPM</th></tr></thead>
        <tbody>${rowsHtml}</tbody>
        <tfoot><tr>
          <td><strong>Total ${sorted.length} meses</strong></td>
          <td><strong>${fmt(total.views)}</strong></td>
          <td class="engaged-cell"><strong>${fmt(total.engaged_views)}</strong></td>
          <td></td>
          <td class="revenue-cell"><strong>€${total.revenue.toFixed(2)}</strong></td>
          <td class="rpm-cell"><strong>${totalRpm}</strong></td>
        </tr></tfoot>
      </table>
    </div>
    <p class="monthly-note">⚠️ Ingresos = estimación preliminar de la API (puede diferir del pago final en YouTube Studio hasta un 10-15% tras filtrado de actividad inválida) · RPM = €/1.000 vistas interesadas</p>
  `;
}

function setActiveNav(id) {
  document.querySelectorAll('.nav-item, .nav-channel').forEach(el => el.classList.remove('active'));
  if (id === 'overview') {
    document.querySelector('[data-view="overview"]').classList.add('active');
  } else {
    const el = document.querySelector(`.nav-channel[data-id="${id}"]`);
    if (el) el.classList.add('active');
  }
}

async function apiFetch(url, opts = {}) {
  const res = await fetch(API + url, opts);
  if (!res.ok) throw new Error(await res.text());
  return res.json();
}

function fmt(n) {
  if (!n) return '0';
  if (n >= 1_000_000) return (n / 1_000_000).toFixed(1) + 'M';
  if (n >= 1_000) return (n / 1_000).toFixed(1) + 'K';
  return n.toString();
}

function fmtDate(iso) {
  if (!iso) return '';
  return new Date(iso).toLocaleDateString('es-ES', { day: '2-digit', month: 'short', year: 'numeric' });
}

function showToast(msg, color = 'green') {
  const t = document.createElement('div');
  t.textContent = msg;
  Object.assign(t.style, {
    position: 'fixed', bottom: '20px', right: '20px',
    background: color === 'green' ? '#2ecc71' : '#e74c3c',
    color: 'white', padding: '12px 20px', borderRadius: '8px',
    fontWeight: '600', fontSize: '14px', zIndex: 9999,
    boxShadow: '0 4px 12px rgba(0,0,0,0.3)'
  });
  document.body.appendChild(t);
  setTimeout(() => t.remove(), 3000);
}
