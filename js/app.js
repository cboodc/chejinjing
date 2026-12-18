/* 车进京 · 个人版 v0.1 —— 纯静态 PWA 主逻辑 */
(function () {
  'use strict';

  var CFG = window.CJJ_CONFIG || {};
  var G = window.CjjGeo;

  // ---------------- 小工具 ----------------
  function $(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (ch) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
    });
  }
  function loadJSON(key, fallback) {
    try { var v = localStorage.getItem(key); return v ? JSON.parse(v) : fallback; } catch (e) { return fallback; }
  }
  function saveJSON(key, val) {
    try { localStorage.setItem(key, JSON.stringify(val)); } catch (e) { /* 忽略配额/隐私模式异常 */ }
  }
  function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 6); }
  function fmtTime(sec) {
    if (!sec && sec !== 0) return '--';
    sec = Math.round(sec);
    var h = Math.floor(sec / 3600), m = Math.round((sec % 3600) / 60);
    if (h > 0) return h + ' 小时 ' + (m > 0 ? m + ' 分钟' : '');
    return Math.max(1, m) + ' 分钟';
  }
  function fmtDate(ts) {
    try {
      var d = new Date(ts);
      var p = function (n) { return n < 10 ? '0' + n : '' + n; };
      return (d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
    } catch (e) { return ''; }
  }

  var KEYS = {
    feedback: 'cjj.feedback.v1',
    history: 'cjj.history.v1',
    places: 'cjj.places.v1',
    settings: 'cjj.settings.v1'
  };

  var state = {
    map: null,
    amapReady: false,
    cameras: [],
    camById: {},
    version: '',
    updatedAt: '',
    dataCount: 0,
    filterMode: 'all',
    layers: {},          // 分组海量点图层
    feedback: loadJSON(KEYS.feedback, {}),
    history: loadJSON(KEYS.history, []),
    places: loadJSON(KEYS.places, []),
    settings: Object.assign({ permitValid: false, ignoreOuter: false }, loadJSON(KEYS.settings, {})),
    selectedCamera: null,
    viewPlace: null,
    origin: null,        // null 表示“我的位置”
    dest: null,
    routes: [],
    baseRoute: null,     // 直达基准路线（不展示，仅用于对比绕行收益与重算）
    probeLog: [],        // 逐条尝试绕行路线的过程记录
    probing: false,
    activeRouteIdx: 0,
    expandedIdx: -1,
    overlays: [],
    userLoc: null,
    userMarker: null,
    geoWatching: false,
    placeSearch: null,
    geocoder: null,
    search: { mode: null, seq: 0, timer: null, results: [], hint: '' },
    pickMode: null,
    openSheetId: null
  };

  // ---------------- 启动 ----------------
  function boot(text) { var el = $('bootText'); if (el) el.textContent = text; }
  function hideBoot() { var b = $('boot'); if (b) b.classList.add('hide'); }

  window.addEventListener('load', function () {
    bindEvents();
    registerSW();
    loadCameraData().then(function () {
      updateMapInfo();
      boot('正在加载地图…');
      return loadAMap();
    }).then(function () {
      state.amapReady = true;
      initMap();
      hideBoot();
      checkUpdate(false);
    }).catch(function (err) {
      hideBoot();
      showMapError(err && err.message ? err.message : String(err));
    });
  });

  function loadAMap() {
    return new Promise(function (resolve, reject) {
      if (window.AMap && window.AMap.Map) return resolve(window.AMap);
      var s = document.createElement('script');
      s.src = 'https://webapi.amap.com/maps?v=2.0&key=' + encodeURIComponent(CFG.amapKey) + '&plugin=' + encodeURIComponent(CFG.amapPlugins || '');
      var done = false;
      var timer = setTimeout(function () {
        if (done) return; done = true;
        reject(new Error('高德地图加载超时：请检查网络，或确认高德 Key 域名白名单包含 cboodc.github.io'));
      }, 15000);
      s.onload = function () {
        if (done) return; done = true; clearTimeout(timer);
        if (window.AMap && window.AMap.Map) resolve(window.AMap);
        else reject(new Error('高德地图返回异常：请确认 Key 的域名白名单包含 cboodc.github.io，且安全密钥正确'));
      };
      s.onerror = function () {
        if (done) return; done = true; clearTimeout(timer);
        reject(new Error('高德地图脚本加载失败：请检查网络，或确认高德 Key 域名白名单包含 cboodc.github.io'));
      };
      document.head.appendChild(s);
    });
  }

  function showMapError(msg) {
    var el = $('mapError');
    el.textContent = msg;
    el.classList.remove('hidden');
    var info = $('mapInfo');
    if (info) info.textContent = '摄像头数据已加载（' + state.cameras.length + ' 条），地图不可用';
  }

  // ---------------- 数据 ----------------
  function loadCameraData() {
    return fetch('data/cameras.json').then(function (r) {
      if (!r.ok) throw new Error('摄像头数据加载失败（HTTP ' + r.status + '）');
      return r.json();
    }).then(function (doc) {
      applyCameraDoc(doc);
    });
  }

  function applyCameraDoc(doc) {
    state.cameras = doc.data || [];
    state.camById = {};
    for (var i = 0; i < state.cameras.length; i++) state.camById[state.cameras[i].id] = state.cameras[i];
    state.version = doc.version || '';
    state.updatedAt = doc.updatedAt || '';
    state.dataCount = state.cameras.length;
    renderFilterCounts();
    if (state.amapReady) { applyFilters(); reanalyzeRoutes(); }
    if (state.selectedCamera) renderCameraSheet(state.selectedCamera);
  }

  function checkUpdate(manual) {
    return fetch('data/version.json?t=' + Date.now(), { cache: 'no-store' }).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    }).then(function (meta) {
      if (meta && meta.version && meta.version !== state.version) {
        return fetch('data/cameras.json?t=' + Date.now(), { cache: 'no-store' }).then(function (r) { return r.json(); }).then(function (doc) {
          applyCameraDoc(doc);
          updateMapInfo();
          renderMine();
          toast('摄像头数据已更新：' + doc.count + ' 条（' + doc.version + '）');
        });
      }
      if (manual) toast('已是最新数据（' + state.version + '）');
    }).catch(function (e) {
      if (manual) toast('检查更新失败：' + (e && e.message ? e.message : '网络异常'));
    });
  }

  function updateMapInfo() {
    var el = $('mapInfo');
    if (!el) return;
    el.textContent = 'v' + (CFG.version || '-') + ' · 数据 ' + (state.version || '-') + ' · 共 ' + state.cameras.length + ' 个点';
  }

  // ---------------- 地图 ----------------
  function initMap() {
    var AMap = window.AMap;
    state.map = new AMap.Map('map', {
      zoom: CFG.defaultZoom || 11,
      center: CFG.defaultCenter || [116.4074, 39.9042],
      viewMode: '2D',
      resizeEnable: true,
      doubleClickZoom: true
    });
    state.map.on('click', onMapClick);
    createLayers();
    applyFilters();
  }

  var LAYER_DEFS = [
    { key: 'general', color: 'blue', z: 112, pred: function (c) { return !c.inactive && !c.peak && c.scope !== 'outer'; } },
    { key: 'outer', color: 'teal', z: 111, pred: function (c) { return !c.inactive && !c.peak && c.scope === 'outer'; } },
    { key: 'peak', color: 'orange', z: 113, pred: function (c) { return !c.inactive && c.peak; } },
    { key: 'inactive', color: 'gray', z: 110, pred: function (c) { return !!c.inactive; } }
  ];

  function createLayers() {
    var AMap = window.AMap;
    LAYER_DEFS.forEach(function (def) {
      var style = [{
        url: 'icons/dot-' + def.color + '.svg',
        anchor: new AMap.Pixel(5, 5),
        size: new AMap.Size(10, 10)
      }];
      var layer = new AMap.MassMarks([], {
        opacity: 0.9,
        zIndex: def.z,
        cursor: 'pointer',
        style: style
      });
      layer.setMap(state.map);
      layer.on('click', function (e) {
        // 地图选点模式下，点到摄像头也按“选这个位置”处理
        if (state.pickMode) {
          var llp = e && e.data && e.data.lnglat;
          if (llp) {
            var p2 = window.CjjGeo.toLngLat(llp);
            pickAt(p2.lng, p2.lat);
            return;
          }
        }
        var id = e && e.data && e.data.id;
        if (!id) {
          var ll = e && e.data && e.data.lnglat;
          if (ll) {
            var c = nearestCamera(window.CjjGeo.toLngLat(ll), 80);
            if (c) id = c.id;
          }
        }
        if (id && state.camById[id]) {
          openCamera(id);
        }
      });
      state.layers[def.key] = layer;
    });
  }

  function nearestCamera(pt, maxMeters) {
    var best = null, bestD = maxMeters || 80;
    for (var i = 0; i < state.cameras.length; i++) {
      var c = state.cameras[i];
      var dx = (c.lng - pt.lng) * 111319.49 * Math.cos(pt.lat * Math.PI / 180);
      var dy = (c.lat - pt.lat) * 111319.49;
      var d = Math.sqrt(dx * dx + dy * dy);
      if (d < bestD) { bestD = d; best = c; }
    }
    return best;
  }

  var FILTERS = {
    all: function (c) { return !c.inactive; },
    peak: function (c) { return !c.inactive && !!c.peak; },
    outer: function (c) { return !c.inactive && c.scope === 'outer'; },
    inactive: function (c) { return !!c.inactive; }
  };

  function renderFilterCounts() {
    var counts = { all: 0, peak: 0, outer: 0, inactive: 0 };
    for (var i = 0; i < state.cameras.length; i++) {
      var c = state.cameras[i];
      if (c.inactive) { counts.inactive++; continue; }
      counts.all++;
      if (c.peak) counts.peak++;
      if (c.scope === 'outer') counts.outer++;
    }
    var chips = document.querySelectorAll('#filterChips .chip');
    Array.prototype.forEach.call(chips, function (chip) {
      var em = chip.querySelector('em');
      if (em) em.textContent = counts[chip.dataset.mode] != null ? counts[chip.dataset.mode] : '';
    });
  }

  function applyFilters() {
    if (!state.map) return;
    var pred = FILTERS[state.filterMode] || FILTERS.all;
    var shown = 0;
    LAYER_DEFS.forEach(function (def) {
      var layer = state.layers[def.key];
      if (!layer) return;
      var data = [];
      for (var i = 0; i < state.cameras.length; i++) {
        var c = state.cameras[i];
        if (pred(c) && def.pred(c)) data.push({ lnglat: [c.lng, c.lat], id: c.id });
      }
      shown += data.length;
      try {
        layer.setData(data);
        if (data.length) layer.show(); else layer.hide();
      } catch (e) { /* 忽略单层异常 */ }
    });
    var info = $('mapInfo');
    if (info) info.textContent = 'v' + (CFG.version || '-') + ' · 显示 ' + shown + ' · 共 ' + state.cameras.length + ' 点';
  }

  function onMapClick(e) {
    hidePlaceCard();
    if (state.pickMode) {
      pickAt(e.lnglat.getLng(), e.lnglat.getLat());
      return;
    }
    closeAllSheets();
  }

  /** 地图选点：反查地址后作为地点返回 */
  function pickAt(lng, lat) {
    if (!state.pickMode) return;
    var mode = state.pickMode;
    state.pickMode = null;
    reverseGeocode(lng, lat).then(function (name) {
      chooseLocation({ name: name, address: '', lng: lng, lat: lat }, mode);
    });
  }

  function reverseGeocode(lng, lat) {
    return new Promise(function (resolve) {
      if (!window.AMap || !AMap.Geocoder) return resolve('地图选点');
      if (!state.geocoder) state.geocoder = new AMap.Geocoder({ radius: 150 });
      state.geocoder.getAddress([lng, lat], function (status, result) {
        var name = '地图选点';
        if (status === 'complete' && result && result.regeocode) {
          var rg = result.regeocode;
          var poi = rg.pois && rg.pois.length ? rg.pois[0] : null;
          if (poi && poi.name) name = poi.name;
          else if (rg.formattedAddress) name = rg.formattedAddress;
        }
        resolve(name);
      });
    });
  }

  // ---------------- 弹层控制 ----------------
  function openSheet(id) {
    if (state.openSheetId && state.openSheetId !== id) {
      var prev = $(state.openSheetId);
      if (prev) prev.classList.remove('open');
    }
    state.openSheetId = id;
    var el = $(id);
    if (el) el.classList.add('open');
    document.body.classList.add('sheet-open');
  }
  function closeSheet(id) {
    var el = $(id);
    if (el) el.classList.remove('open');
    if (state.openSheetId === id) state.openSheetId = null;
    if (!document.querySelector('.sheet.open')) document.body.classList.remove('sheet-open');
  }
  function closeAllSheets() {
    Array.prototype.forEach.call(document.querySelectorAll('.sheet.open'), function (el) { el.classList.remove('open'); });
    state.openSheetId = null;
    state.pickMode = null;
    document.body.classList.remove('sheet-open');
  }

  var toastTimer = null;
  function toast(msg) {
    var el = $('toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    // 长提示（如权限指引）多停留一会儿
    var ms = msg.length > 24 ? Math.min(9000, 2400 + msg.length * 90) : 2400;
    toastTimer = setTimeout(function () { el.classList.remove('show'); }, ms);
  }

  // ---------------- 摄像头详情 ----------------
  function openCamera(id) {
    var c = state.camById[id];
    if (!c) return;
    state.selectedCamera = c;
    renderCameraSheet(c);
    openSheet('sheetCamera');
    if (state.map) {
      var z = Math.max(state.map.getZoom(), 14);
      state.map.setZoomAndCenter(z, [c.lng, c.lat]);
    }
  }

  function renderCameraSheet(c) {
    $('camTitle').textContent = c.name;
    var badges = [];
    if (c.inactive) badges.push('<span class="badge gray">已失效/存疑</span>');
    if (c.peak) badges.push('<span class="badge orange">高峰限行</span>');
    else if (c.scope === 'outer') badges.push('<span class="badge teal">六环外</span>');
    else badges.push('<span class="badge blue">进京证</span>');
    if (c.scope === 'outer' && c.peak) badges.push('<span class="badge teal">六环外</span>');
    if (c.trial) badges.push('<span class="badge gray">试用期/待核实</span>');
    var fb = state.feedback[c.id];
    if (fb) {
      var map = { caught: ['red', '你标记：我被拍了'], passed: ['teal', '你标记：走过没事'], removed: ['gray', '你标记：已拆除/不拍'] };
      if (map[fb.type]) badges.push('<span class="badge ' + map[fb.type][0] + '">' + map[fb.type][1] + '</span>');
    }
    $('camBadges').innerHTML = badges.join('');
    $('camMeta').textContent = '坐标 ' + c.lng.toFixed(5) + ', ' + c.lat.toFixed(5) +
      ' · 抓拍方向：' + G.dirsLabel(c.dirs) + (c.district ? ' · ' + c.district : '');
    var noteEl = $('camNote');
    if (c.text) { noteEl.textContent = '车友备注：' + c.text; noteEl.classList.remove('hidden'); }
    else noteEl.classList.add('hidden');

    Array.prototype.forEach.call(document.querySelectorAll('#camFeedback .fb-btn'), function (btn) {
      btn.classList.toggle('selected', !!(fb && fb.type === btn.dataset.fb));
    });
  }

  function setFeedback(type) {
    var c = state.selectedCamera;
    if (!c) return;
    if (state.feedback[c.id] && state.feedback[c.id].type === type) {
      delete state.feedback[c.id];
      toast('已取消本机标记');
    } else {
      state.feedback[c.id] = { type: type, at: Date.now() };
      toast('已记录到本机');
    }
    saveJSON(KEYS.feedback, state.feedback);
    renderCameraSheet(c);
    if (state.routes.length) reanalyzeRoutes();
  }

  // ---------------- 地点搜索 ----------------
  function openSearch(mode) {
    state.search.mode = mode;
    state.search.results = [];
    state.search.seq++;
    var input = $('searchInput');
    input.value = '';
    $('searchResults').innerHTML = '<div class="search-empty">输入地点名称开始搜索<br>例如：国贸、北京南站、天安门</div>';
    var hints = { dest: '选择终点', origin: '选择起点', view: '搜索地点', favorite: '收藏常用地点' };
    $('searchHint').textContent = hints[mode] || '搜索地点';
    openSheet('sheetSearch');
    setTimeout(function () { try { input.focus(); } catch (e) {} }, 180);
  }

  function doSearch(keyword) {
    keyword = (keyword || '').trim();
    var seq = ++state.search.seq;
    if (keyword.length < 2) {
      $('searchResults').innerHTML = '<div class="search-empty">至少输入 2 个字再搜索<br>也可以点右上角“在地图上选点”</div>';
      return;
    }
    if (!window.AMap || !AMap.PlaceSearch) {
      $('searchResults').innerHTML = '<div class="search-empty">地图服务未加载，无法搜索地点</div>';
      return;
    }
    if (!state.placeSearch) {
      state.placeSearch = new AMap.PlaceSearch({ pageSize: 12, pageIndex: 1, extensions: 'base' });
    }
    $('searchResults').innerHTML = '<div class="search-loading">搜索中…</div>';
    state.placeSearch.search(keyword, function (status, result) {
      if (seq !== state.search.seq) return;
      var box = $('searchResults');
      if (status === 'complete' && result && result.poiList && result.poiList.pois && result.poiList.pois.length) {
        var list = [];
        for (var i = 0; i < result.poiList.pois.length; i++) {
          var p = result.poiList.pois[i];
          if (!p.location) continue;
          var lng = typeof p.location.getLng === 'function' ? p.location.getLng() : p.location.lng;
          var lat = typeof p.location.getLat === 'function' ? p.location.getLat() : p.location.lat;
          list.push({
            name: p.name || '未命名地点',
            address: [p.pname, p.cityname && p.cityname !== p.pname ? p.cityname : '', p.adname, p.address].filter(Boolean).join(' '),
            lng: +lng, lat: +lat
          });
        }
        state.search.results = list;
        if (!list.length) { box.innerHTML = '<div class="search-empty">没有找到相关地点</div>'; return; }
        box.innerHTML = list.map(function (poi, idx) {
          return '<div class="poi-item" data-idx="' + idx + '"><div class="poi-name">' + esc(poi.name) + '</div><div class="poi-addr">' + esc(poi.address) + '</div></div>';
        }).join('');
      } else if (status === 'no_data') {
        box.innerHTML = '<div class="search-empty">没有找到相关地点，换个关键词试试</div>';
      } else {
        box.innerHTML = '<div class="search-empty">搜索失败：请检查网络后重试</div>';
      }
    });
  }

  function chooseLocation(loc, explicitMode) {
    var mode = explicitMode || state.search.mode;
    closeSheet('sheetSearch');
    if (mode === 'origin') {
      state.origin = loc;
      renderRouteInputs();
      openSheet('sheetRoute');
      toast('起点已设为：' + loc.name);
    } else if (mode === 'dest') {
      state.dest = loc;
      renderRouteInputs();
      openSheet('sheetRoute');
      toast('终点已设为：' + loc.name);
    } else if (mode === 'favorite') {
      addPlace(loc);
      renderMine();
      openSheet('sheetMine');
    } else {
      showPlaceCard(loc);
    }
  }

  function showPlaceCard(loc) {
    state.viewPlace = loc;
    $('placeName').textContent = loc.name;
    $('placeAddr').textContent = loc.address || ('坐标 ' + loc.lng.toFixed(5) + ', ' + loc.lat.toFixed(5));
    $('placeCard').classList.remove('hidden');
    if (state.map) state.map.setZoomAndCenter(15, [loc.lng, loc.lat], true);
  }
  function hidePlaceCard() {
    state.viewPlace = null;
    var el = $('placeCard');
    if (el) el.classList.add('hidden');
  }

  // ---------------- 定位 ----------------
  // 直接用浏览器原生定位（高德 Geolocation 组件在 iOS Safari 上超时/报错较多，且错误信息含糊）；
  // 拿到 WGS-84 坐标后自己换算成高德用的 GCJ-02。
  function geoErrText(code) {
    if (code === 1) {
      return '定位权限被拒绝。请点 Safari 地址栏左侧的“aA”/页面菜单按钮 →“网站设置”→“位置”改为“允许”；' +
        '再到 设置→隐私与安全性→定位服务→Safari 网站 选“使用 App 期间”。' +
        '若已“添加到主屏幕”，请先在 Safari 里打开本页允许一次定位，再从桌面图标进入。';
    }
    if (code === 2) return '暂时拿不到位置。请确认系统“定位服务”已开启，并到室外或窗边重试。';
    if (code === 3) return '定位超时。室内 GPS 信号弱，请到窗边或室外重试。';
    return '无法获取当前位置';
  }

  function nativeGeolocate(opts) {
    return new Promise(function (resolve, reject) {
      // 必须在用户点击的同步调用链里发起，Safari 才会弹出定位授权
      navigator.geolocation.getCurrentPosition(resolve, reject, opts);
    });
  }

  function getMyLocation(silent) {
    function fail(msg) {
      if (!silent) toast('定位失败：' + msg);
      return Promise.reject(new Error(msg));
    }
    if (!window.isSecureContext) return fail('当前不是 HTTPS 页面，浏览器不允许网页定位');
    if (!navigator.geolocation) return fail('当前浏览器不支持定位');

    // 第一步高精度短超时；iOS 室内 GPS 冷启动常超时，第二步换网络定位并放宽超时
    var tries = [
      { enableHighAccuracy: true, timeout: 12000, maximumAge: 30000 },
      { enableHighAccuracy: false, timeout: 20000, maximumAge: 300000 }
    ];
    function attempt(i) {
      return nativeGeolocate(tries[i]).catch(function (err) {
        var code = err && err.code;
        if (code === 1) throw new Error(geoErrText(1));
        if (i + 1 < tries.length) return attempt(i + 1);
        throw new Error(geoErrText(code));
      });
    }
    return attempt(0).then(function (pos) {
      var gcj = G.wgs84ToGcj02(pos.coords.longitude, pos.coords.latitude);
      state.userLoc = { lng: gcj.lng, lat: gcj.lat };
      drawUserMarker();
      return { name: '我的位置', lng: gcj.lng, lat: gcj.lat, address: '' };
    }).catch(function (err) {
      if (!silent && err && err.message) toast('定位失败：' + err.message);
      throw err;
    });
  }

  function drawUserMarker() {
    if (!state.map || !state.userLoc || !window.AMap) return;
    if (state.userMarker) { state.map.remove(state.userMarker); state.userMarker = null; }
    var p = [state.userLoc.lng, state.userLoc.lat];
    state.userMarker = new AMap.CircleMarker({
      center: p, radius: 7, strokeColor: '#fff', strokeWeight: 3,
      fillColor: '#1677ff', fillOpacity: 1, zIndex: 90
    });
    state.map.add(state.userMarker);
  }

  function locateMe() {
    var btn = $('locateBtn');
    btn.classList.add('busy');
    getMyLocation(false).then(function (loc) {
      if (state.map) state.map.setZoomAndCenter(14, [loc.lng, loc.lat]);
      toast('已定位到当前位置');
    }).catch(function () {}).then(function () { btn.classList.remove('busy'); });
  }

  // ---------------- 路线规划 ----------------
  function routeOptions() {
    return {
      radius: 35,
      dirTolerance: 45,
      ignoreOuter: !!state.settings.ignoreOuter,
      permitValid: !!state.settings.permitValid,
      feedback: state.feedback
    };
  }

  function renderRouteInputs() {
    var of = $('originField'), df = $('destField');
    if (state.origin) { of.textContent = state.origin.name; of.classList.remove('placeholder'); }
    else { of.textContent = '我的位置（自动定位）'; of.classList.add('placeholder'); }
    if (state.dest) { df.textContent = state.dest.name; df.classList.remove('placeholder'); }
    else { df.textContent = '选择终点'; df.classList.add('placeholder'); }
    $('optPermit').checked = !!state.settings.permitValid;
    $('optIgnoreOuter').checked = !!state.settings.ignoreOuter;
  }

  /** 调一次高德驾车规划（可带途经点），返回原始 route 或 null */
  function searchDriving(origin, dest, waypoints) {
    var AMap = window.AMap;
    return new Promise(function (resolve) {
      var d;
      try {
        var policy = (AMap.DrivingPolicy && AMap.DrivingPolicy.LEAST_TIME != null) ? AMap.DrivingPolicy.LEAST_TIME : 0;
        d = new AMap.Driving({ policy: policy, hideMarkers: true });
      } catch (e) { resolve(null); return; }
      var cb = function (status, result) {
        if (status === 'complete' && result && result.routes && result.routes.length) resolve(result.routes[0]);
        else resolve(null);
      };
      try {
        if (waypoints && waypoints.length) {
          d.search([origin.lng, origin.lat], [dest.lng, dest.lat], {
            waypoints: waypoints.map(function (p) { return [p.lng, p.lat]; })
          }, cb);
        } else {
          d.search([origin.lng, origin.lat], [dest.lng, dest.lat], cb);
        }
      } catch (e) { resolve(null); }
    });
  }

  /** 把高德原始 route 包装成程序内路线对象（含沿线风险匹配） */
  function makeRoute(raw, waypoints, tag) {
    if (!raw || !raw.steps || !raw.steps.length) return null;
    var geo = G.routeFromSteps(raw.steps);
    if (geo.points.length < 2) return null;
    var analysis = G.matchRoute(geo, state.cameras, routeOptions());
    return {
      dist: raw.distance,
      time: raw.time,
      tolls: raw.tolls,
      strategy: raw.strategy,
      geo: geo,
      hits: analysis.hits,
      summary: analysis.summary,
      waypoints: waypoints || [],
      tag: tag || 'direct'
    };
  }

  function planDirect(origin, dest) {
    return searchDriving(origin, dest, []).then(function (raw) {
      var r = makeRoute(raw, [], 'direct');
      if (!r) throw new Error('路线规划失败，请检查起终点或稍后重试');
      return r;
    });
  }

  function routeBetter(a, b) {
    if (a.summary.score !== b.summary.score) return a.summary.score < b.summary.score;
    if (a.summary.high !== b.summary.high) return a.summary.high < b.summary.high;
    return a.time < b.time;
  }

  /**
   * 避开摄像头：以直达路线为基准，在路线上取若干位置向道路两侧偏移生成“绕行途经点”，
   * 一条路一条路地按途经点让高德重新规划，逐条比较沿线风险：
   *  - 绕行代价可接受（多走 ≤ max(4km, 35%)、多花 ≤ max(15min, 40%)）且风险分更低才算“更好”；
   *  - 每试完一条通过 ui.onResult 回调返回结果（供界面实时展示尝试记录与候选路线）；
   *  - 一旦某条绕行路线高风险降到 0，就提前结束尝试。
   * 返回 { route, base, tried, improved, log }
   */
  function planAvoiding(origin, dest, ui) {
    ui = ui || {};
    var log = [];
    function jobLabel(job) {
      return '路线 ' + Math.round(job.f * 100) + '% 处' + (job.side > 0 ? '右侧' : '左侧') +
        '绕行 ' + (job.dist >= 1000 ? (job.dist / 1000).toFixed(1) + ' km' : Math.round(job.dist) + ' m');
    }
    return planDirect(origin, dest).then(function (base) {
      if (base.summary.score === 0) return { route: base, base: base, tried: 0, improved: false, log: log };
      var maxExtraDist = Math.max(4000, base.dist * 0.35);
      var maxExtraTime = Math.max(900, base.time * 0.4);
      var d1 = Math.max(600, Math.min(1800, base.geo.total * 0.075));
      var d2 = Math.min(3600, d1 * 2);
      var jobs = [];
      [0.2, 0.35, 0.5, 0.65, 0.8].forEach(function (f) {
        jobs.push({ f: f, side: 1, dist: d1 });
        jobs.push({ f: f, side: -1, dist: d1 });
      });
      var more = [
        { f: 0.35, side: 1, dist: d2 }, { f: 0.35, side: -1, dist: d2 },
        { f: 0.65, side: 1, dist: d2 }, { f: 0.65, side: -1, dist: d2 }
      ];
      var best = null, tried = 0, stopEarly = false;

      function runList(list, total) {
        var i = 0;
        function step() {
          if (i >= list.length || stopEarly) return Promise.resolve();
          var job = list[i++];
          var seq = tried + 1;
          tried++;
          var p = G.pointAtFraction(base.geo, job.f);
          if (!p) return step();
          var w = G.offsetLngLat(p.lng, p.lat, p.bearing + job.side * 90, job.dist);
          var info = { seq: seq, total: total, label: jobLabel(job) };
          ui.onAttempt && ui.onAttempt(info);
          ui.onProgress && ui.onProgress('正在一条一条尝试绕行路线：第 ' + seq + ' / ' + total + ' 条（' + info.label + '）…');
          return searchDriving(origin, dest, [w]).then(function (raw) {
            var c = makeRoute(raw, [{ lng: w.lng, lat: w.lat, name: '绕行点' }], 'avoid');
            var rec = { seq: seq, total: total, label: info.label, ok: !!c, accepted: false };
            if (!c) {
              rec.reason = '高德未能规划出路线';
            } else {
              var extraD = c.dist - base.dist, extraT = c.time - base.time;
              rec.high = c.summary.high; rec.normal = c.summary.normal; rec.trial = c.summary.trial;
              rec.score = c.summary.score; rec.dist = c.dist; rec.time = c.time;
              rec.extraD = extraD; rec.extraT = extraT;
              var over = extraD > maxExtraDist || extraT > maxExtraTime;
              var better = best ? routeBetter(c, best) : routeBetter(c, base);
              if (over) {
                rec.reason = '绕行代价太大（' + extraLabel(extraD, extraT) + '）';
              } else if (!better) {
                rec.reason = '风险没有比当前方案更低';
              } else {
                best = c;
                rec.accepted = true;
                if (c.summary.high === 0 || c.summary.score === 0) {
                  stopEarly = true;
                  rec.reason = '高风险已为 0，停止继续尝试';
                } else {
                  rec.reason = '暂定为最佳方案';
                }
              }
            }
            log.push(rec);
            ui.onResult && ui.onResult(rec, c);
            return step();
          });
        }
        return step();
      }

      function extraLabel(extraD, extraT) {
        return (extraD >= 0 ? '多 ' : '少 ') + G.formatDistance(Math.abs(extraD)) +
          ' / ' + (extraT >= 0 ? '多 ' : '少 ') + fmtTime(Math.abs(extraT));
      }

      return runList(jobs, jobs.length).then(function () {
        if (best || stopEarly) return null;
        return runList(more, jobs.length + more.length);
      }).then(function () {
        if (best) {
          best.vsBase = { high: base.summary.high, score: base.summary.score, dist: base.dist, time: base.time };
          return { route: best, base: base, tried: tried, improved: true, log: log };
        }
        return { route: base, base: base, tried: tried, improved: false, log: log };
      });
    });
  }

  function planRoutes() {
    var AMap = window.AMap;
    var statusEl = $('routeStatus');
    var btn = $('planBtn');
    if (!state.dest) { toast('请先选择终点'); openSearch('dest'); return; }
    if (!AMap || !AMap.Driving) { statusEl.textContent = '地图服务未加载，无法规划路线'; statusEl.className = 'route-status error'; return; }

    statusEl.className = 'route-status';
    statusEl.textContent = '正在定位并规划路线…';
    $('routeResults').innerHTML = '';
    state.probeLog = [];
    state.probing = true;
    renderProbeLog();
    if (state.map) clearOverlays();
    btn.disabled = true;

    var originPromise = state.origin ? Promise.resolve(state.origin) : getMyLocation(false);
    originPromise.then(function (origin) {
      statusEl.textContent = '正在规划绕行路线并避开摄像头…';
      return planAvoiding(origin, state.dest, {
        onProgress: function (msg) { statusEl.textContent = msg; },
        onAttempt: function (info) {
          state.probeLog.push({ seq: info.seq, total: info.total, label: info.label, trying: true });
          renderProbeLog();
        },
        onResult: function (rec, c) {
          var log = state.probeLog;
          var last = log[log.length - 1];
          if (last && last.trying && last.seq === rec.seq) log[log.length - 1] = rec;
          else log.push(rec);
          renderProbeLog();
          if (c) drawProbeCandidate(c);
        }
      }).then(function (out) { out.origin = origin; return out; });
    }).then(function (out) {
      var origin = out.origin;
      var route = out.route;
      var base = out.base;
      route.idx = 0;
      state.baseRoute = base;
      state.routes = [route];
      state.activeRouteIdx = 0;
      state.expandedIdx = -1;
      state.lastPlan = { origin: origin, dest: state.dest };
      state.probing = false;
      renderProbeLog();
      if (out.improved) {
        var gain = base.summary.high !== route.summary.high
          ? '高风险 ' + base.summary.high + ' → ' + route.summary.high
          : '风险分 ' + base.summary.score + ' → ' + route.summary.score;
        statusEl.textContent = '已逐条尝试 ' + out.tried + ' 条绕行路线，选中风险更低的一条：' + gain +
          '（多 ' + G.formatDistance(route.dist - base.dist) + ' / ' + fmtTime(route.time - base.time) + '）。';
      } else if (out.tried) {
        statusEl.textContent = '已逐条尝试 ' + out.tried + ' 条绕行路线，未找到比直达更低风险的路线，仍按推荐路线显示（下方风险点仅供参考）。';
      } else if (base.summary.score === 0) {
        statusEl.textContent = '此路线未匹配到摄像头（仅供参考）。';
      } else {
        statusEl.textContent = '已规划推荐路线，地图上标出了沿线风险点。';
      }
      saveHistory(origin, state.dest, state.routes);
      renderRouteCards();
      selectRoute(0);
    }).catch(function (err) {
      state.probing = false;
      renderProbeLog();
      statusEl.className = 'route-status error';
      statusEl.textContent = (err && err.message) ? err.message : '路线规划失败';
      // 定位失败不自动弹搜索盖住提示；用户可自行点“起点”手选位置
    }).then(function () { btn.disabled = false; });
  }

  /** 渲染“一条一条尝试绕行路线”的过程记录（规划中实时更新，完成后保留汇总） */
  function renderProbeLog() {
    var box = $('probeLog');
    if (!box) return;
    var log = state.probeLog || [];
    if (!log.length) { box.classList.add('hidden'); box.innerHTML = ''; return; }
    box.classList.remove('hidden');
    var done = 0;
    var rows = log.map(function (r) {
      if (r.trying) {
        return '<div class="probe-row trying"><span class="probe-seq">' + r.seq + '</span>' +
          '<div class="probe-main"><div class="probe-label">' + esc(r.label) + '</div>' +
          '<div class="probe-sub">正在计算这条路线并检查沿线摄像头…</div></div>' +
          '<span class="probe-flag trying">尝试中</span></div>';
      }
      done++;
      var cls = r.accepted ? 'ok' : (r.ok ? 'no' : 'fail');
      var sub;
      if (r.ok) {
        var extra = (r.extraD >= 0 ? '多 ' : '少 ') + G.formatDistance(Math.abs(r.extraD)) +
          ' / ' + (r.extraT >= 0 ? '多 ' : '少 ') + fmtTime(Math.abs(r.extraT));
        sub = '高风险 ' + r.high + ' · 一般 ' + r.normal + ' · 存疑 ' + r.trial + ' · ' + extra + ' · ' + r.reason;
      } else {
        sub = r.reason || '未能规划出路线';
      }
      return '<div class="probe-row ' + cls + '"><span class="probe-seq">' + r.seq + '</span>' +
        '<div class="probe-main"><div class="probe-label">' + esc(r.label) + '</div>' +
        '<div class="probe-sub">' + esc(sub) + '</div></div>' +
        '<span class="probe-flag ' + cls + '">' + (r.accepted ? '采用' : (r.ok ? '放弃' : '失败')) + '</span></div>';
    }).join('');
    var head = '<div class="probe-head"><span>绕行尝试记录</span><span>' +
      (state.probing ? '逐条尝试中 · 已试 ' + done + ' 条' : '共 ' + done + ' 条') + '</span></div>';
    box.innerHTML = head + '<div class="probe-rows">' + rows + '</div>';
    var rowsEl = box.querySelector('.probe-rows');
    if (rowsEl) rowsEl.scrollTop = rowsEl.scrollHeight;
  }

  /** 在规划过程中把“当前正在尝试的那条候选路线”画到地图上（虚线 + 途经点 + 高风险点） */
  function drawProbeCandidate(c) {
    if (!state.map || !window.AMap || !c) return;
    clearOverlays();
    var line = new AMap.Polyline({
      path: c.geo.points.map(function (p) { return [p.lng, p.lat]; }),
      strokeColor: '#7c3aed',
      strokeWeight: 5,
      strokeOpacity: 0.45,
      strokeStyle: 'dashed',
      zIndex: 40
    });
    state.map.add(line);
    state.overlays.push(line);
    (c.waypoints || []).forEach(function (w) {
      var wm = new AMap.CircleMarker({
        center: [w.lng, w.lat], radius: 5, strokeColor: '#fff', strokeWeight: 2,
        fillColor: '#7c3aed', fillOpacity: 0.85, zIndex: 60
      });
      state.map.add(wm);
      state.overlays.push(wm);
    });
    c.hits.forEach(function (h) {
      if (h.level !== 'high') return;
      var cm = new AMap.CircleMarker({
        center: [h.cam.lng, h.cam.lat], radius: 5.5, strokeColor: '#fff', strokeWeight: 2,
        fillColor: '#e5484d', fillOpacity: 0.9, zIndex: 62
      });
      state.map.add(cm);
      state.overlays.push(cm);
    });
  }

  function renderRouteCards() {
    var box = $('routeResults');
    if (!state.routes.length) { box.innerHTML = ''; return; }
    var lvLabel = { high: '高风险', normal: '一般', trial: '存疑' };
    var lvColor = { high: 'var(--red)', normal: 'var(--blue)', trial: 'var(--gray)' };
    box.innerHTML = state.routes.map(function (r, i) {
      var s = r.summary;
      var expanded = state.expandedIdx === i;
      var hitsHtml = '';
      if (expanded) {
        if (!r.hits.length) {
          hitsHtml = '<div class="hit-list"><div class="empty-tip">此路线未匹配到摄像头（仅供参考，请以现场标志为准）</div></div>';
        } else {
          hitsHtml = '<div class="hit-list">' + r.hits.map(function (h) {
            return '<div class="hit-item" data-cam="' + esc(h.cam.id) + '">' +
              '<span class="hit-dot ' + h.level + '"></span>' +
              '<div class="hit-main"><div class="hit-name">' + esc(h.cam.name) + '</div>' +
              '<div class="hit-sub">沿线 ' + (h.along >= 1000 ? (h.along / 1000).toFixed(1) + ' km' : Math.round(h.along) + ' m') +
              ' 处 · ' + esc(h.reason) + ' · 距路线约 ' + Math.round(h.dist) + ' m</div></div>' +
              '<span class="hit-lv ' + h.level + '">' + lvLabel[h.level] + '</span></div>';
          }).join('') + '</div>';
        }
      }
      var tagHtml = '';
      var compareHtml = '';
      if (r.tag === 'avoid' && r.vsBase) {
        var cmp = r.vsBase.high !== s.high
          ? '高风险 ' + r.vsBase.high + ' → ' + s.high
          : (r.vsBase.score !== s.score ? '风险分 ' + r.vsBase.score + ' → ' + s.score : '高风险 ' + s.high + '（数量未变）');
        compareHtml = '<div class="route-compare">对比直达：' + cmp +
          '，多 ' + G.formatDistance(r.dist - r.vsBase.dist) + ' / ' + fmtTime(r.time - r.vsBase.time) + '</div>';
      }
      return '<div class="route-card' + (i === state.activeRouteIdx ? ' active' : '') + '" data-idx="' + i + '">' +
        '<div class="route-card-head"><span class="route-name">' + (state.routes.length > 1 ? '方案 ' + (i + 1) : (r.tag === 'avoid' ? '绕行路线' : '推荐路线')) + '</span>' + tagHtml +
        '<span class="route-time">' + fmtTime(r.time) + '</span>' +
        '<span class="route-dist">' + G.formatDistance(r.dist) + (r.tolls ? ' · 过路费 ' + r.tolls + ' 元' : '') + '</span></div>' +
        compareHtml +
        '<div class="risk-chips">' +
        '<span class="rc high' + (s.high ? '' : ' zero') + '">高风险 ' + s.high + '</span>' +
        '<span class="rc normal' + (s.normal ? '' : ' zero') + '">一般 ' + s.normal + '</span>' +
        '<span class="rc trial' + (s.trial ? '' : ' zero') + '">存疑 ' + s.trial + '</span>' +
        '<span class="rc-total">共 ' + s.total + ' 处</span></div>' +
        '<div class="route-card-actions">' +
        '<button class="link-btn" data-act="toggle-hits" data-idx="' + i + '">' + (expanded ? '收起风险点' : '查看风险点（' + s.total + '）') + '</button>' +
        '<button class="btn tiny primary" data-act="nav" data-idx="' + i + '">高德导航</button>' +
        '</div>' + hitsHtml + '</div>';
    }).join('');
  }

  function selectRoute(i) {
    if (!state.routes[i]) return;
    state.activeRouteIdx = i;
    renderRouteCards();
    drawRoute();
  }

  function clearOverlays() {
    if (!state.map) return;
    state.overlays.forEach(function (o) { try { state.map.remove(o); } catch (e) {} });
    state.overlays = [];
  }

  function drawRoute() {
    if (!state.map || !window.AMap) return;
    var r = state.routes[state.activeRouteIdx];
    if (!r) return;
    clearOverlays();
    var path = r.geo.points.map(function (p) { return [p.lng, p.lat]; });
    var line = new AMap.Polyline({
      path: path,
      strokeColor: '#1677ff',
      strokeWeight: 6,
      strokeOpacity: 0.85,
      outlineColor: '#ffffff',
      outlineWeight: 2,
      lineJoin: 'round',
      lineCap: 'round',
      zIndex: 50
    });
    state.map.add(line);
    state.overlays.push(line);

    // 绕行途经点标记
    (r.waypoints || []).forEach(function (w) {
      var wm = new AMap.CircleMarker({
        center: [w.lng, w.lat],
        radius: 5,
        strokeColor: '#ffffff',
        strokeWeight: 2,
        fillColor: '#7c3aed',
        fillOpacity: 1,
        zIndex: 61,
        cursor: 'default'
      });
      state.map.add(wm);
      state.overlays.push(wm);
    });

    var colorOf = { high: '#e5484d', normal: '#1677ff', trial: '#8a94a6' };
    r.hits.forEach(function (h) {
      var cm = new AMap.CircleMarker({
        center: [h.cam.lng, h.cam.lat],
        radius: h.level === 'high' ? 7 : 5.5,
        strokeColor: '#fff',
        strokeWeight: 2,
        fillColor: colorOf[h.level] || '#1677ff',
        fillOpacity: 1,
        zIndex: 60,
        cursor: 'pointer'
      });
      cm.on('click', function () { openCamera(h.cam.id); });
      state.map.add(cm);
      state.overlays.push(cm);
    });

    try { fitRouteView(r.geo); } catch (e) { state.fitError = (e && e.message) || String(e); }
  }

  /** 自己算视野：把整条路线放进弹层上方可见区域（避免 setFitView 把海量点一起算进去） */
  function fitRouteView(geo) {
    if (!state.map || !geo || !geo.bbox) return;
    var map = state.map;
    var size = map.getSize();
    var W = size.width, H = size.height;
    var sheet = $('sheetRoute');
    var sheetTop = (sheet && sheet.classList.contains('open')) ? sheet.getBoundingClientRect().top : H;
    var topPad = 116;
    var bottomPad = 14;
    var visibleBottom = Math.max(topPad + 130, Math.min(H, sheetTop) - bottomPad);
    var usableW = Math.max(160, W - 64);
    var usableH = Math.max(120, visibleBottom - topPad);
    var minLng = geo.bbox.minLng, maxLng = geo.bbox.maxLng, minLat = geo.bbox.minLat, maxLat = geo.bbox.maxLat;
    var lat0 = (minLat + maxLat) / 2;
    var cosLat = Math.cos(lat0 * Math.PI / 180);
    var widthM = Math.max(300, (maxLng - minLng) * 111319.49 * cosLat);
    var heightM = Math.max(300, (maxLat - minLat) * 111319.49);
    var zoomW = Math.log2(156543.03392 * cosLat * usableW / widthM);
    var zoomH = Math.log2(156543.03392 * cosLat * usableH / heightM);
    var zoom = Math.max(10, Math.min(16.5, Math.min(zoomW, zoomH)));
    var centerY = (topPad + visibleBottom) / 2;
    var mpp = 156543.03392 * cosLat / Math.pow(2, zoom);
    var offsetPx = (H / 2) - centerY;
    var centerLat = lat0 - offsetPx * mpp / 111319.49;
    var centerLng = (minLng + maxLng) / 2;
    state.lastFit = { zoom: zoom, center: [centerLng, centerLat], sheetTop: sheetTop, usableW: usableW, usableH: usableH, widthM: widthM, heightM: heightM };
    map.setZoomAndCenter(zoom, [centerLng, centerLat], true);
  }

  function reanalyzeRoutes() {
    if (!state.routes.length) return;
    var opts = routeOptions();
    var base = state.baseRoute;
    if (base && state.routes.indexOf(base) === -1) {
      var ab = G.matchRoute(base.geo, state.cameras, opts);
      base.hits = ab.hits;
      base.summary = ab.summary;
    }
    state.routes.forEach(function (r) {
      var a = G.matchRoute(r.geo, state.cameras, opts);
      r.hits = a.hits;
      r.summary = a.summary;
      if (r.tag === 'avoid' && base && r !== base) {
        r.vsBase = { high: base.summary.high, score: base.summary.score, dist: base.dist, time: base.time };
      }
    });
    renderRouteCards();
    if (state.map) drawRoute();
  }

  function openAmapNav(origin, dest, route) {
    if (!dest) return;
    var url = 'https://uri.amap.com/navigation?';
    var parts = [];
    if (origin && origin !== 'my') {
      parts.push('from=' + origin.lng.toFixed(6) + ',' + origin.lat.toFixed(6) + ',' + encodeURIComponent(origin.name || '起点'));
    }
    parts.push('to=' + dest.lng.toFixed(6) + ',' + dest.lat.toFixed(6) + ',' + encodeURIComponent(dest.name || '终点'));
    if (route && route.waypoints && route.waypoints.length) {
      var w = route.waypoints[0];
      parts.push('via=' + w.lng.toFixed(6) + ',' + w.lat.toFixed(6) + ',' + encodeURIComponent(w.name || '绕行点'));
    }
    parts.push('mode=car');
    parts.push('policy=1');
    parts.push('src=chejinjing');
    parts.push('coordinate=gaode');
    parts.push('callnative=1');
    url += parts.join('&');
    window.open(url, '_blank');
  }

  // ---------------- 历史 / 常用地点 ----------------
  function saveHistory(origin, dest, routes) {
    try {
      var first = routes[0];
      var rec = {
        id: uid(),
        at: Date.now(),
        origin: origin && origin.name !== '我的位置' ? { name: origin.name, lng: origin.lng, lat: origin.lat } : null,
        dest: { name: dest.name, lng: dest.lng, lat: dest.lat },
        summary: { high: first.summary.high, normal: first.summary.normal, trial: first.summary.trial, total: first.summary.total },
        distance: first.dist,
        time: first.time
      };
      // 去重：最近一条起终点相同则替换
      if (state.history.length) {
        var h = state.history[0];
        var sameD = h.dest && Math.abs(h.dest.lng - rec.dest.lng) < 1e-5 && Math.abs(h.dest.lat - rec.dest.lat) < 1e-5;
        var sameO = (!h.origin && !rec.origin) || (h.origin && rec.origin && Math.abs(h.origin.lng - rec.origin.lng) < 1e-5 && Math.abs(h.origin.lat - rec.origin.lat) < 1e-5);
        if (sameD && sameO) state.history.shift();
      }
      state.history.unshift(rec);
      if (state.history.length > 30) state.history.length = 30;
      saveJSON(KEYS.history, state.history);
    } catch (e) {}
  }

  function addPlace(loc) {
    state.places.unshift({ id: uid(), name: loc.name, address: loc.address || '', lng: loc.lng, lat: loc.lat });
    if (state.places.length > 20) state.places.length = 20;
    saveJSON(KEYS.places, state.places);
    toast('已收藏常用地点：' + loc.name);
  }

  function renderMine() {
    var body = $('mineBody');
    if (!body) return;
    var html = '';

    // 历史路线
    html += '<div class="mine-section"><div class="sec-head"><h3>历史路线</h3>' +
      (state.history.length ? '<button class="link-btn danger" data-action="clear-history" type="button">清空</button>' : '') + '</div>';
    if (!state.history.length) {
      html += '<div class="empty-tip">还没有规划记录，去“路线”里规划一条吧。</div>';
    } else {
      html += state.history.map(function (h) {
        var title = (h.origin ? h.origin.name : '我的位置') + ' → ' + h.dest.name;
        return '<div class="list-item"><div class="li-main"><div class="li-title">' + esc(title) + '</div>' +
          '<div class="li-sub">' + fmtDate(h.at) + ' · ' + fmtTime(h.time) + ' · ' + G.formatDistance(h.distance) +
          ' · 风险 高' + h.summary.high + '/一般' + h.summary.normal + '/存疑' + h.summary.trial + '</div></div>' +
          '<div class="li-actions"><button class="li-btn" data-action="hist-plan" data-id="' + h.id + '" type="button">重排</button>' +
          '<button class="li-btn danger" data-action="hist-del" data-id="' + h.id + '" type="button">删除</button></div></div>';
      }).join('');
    }
    html += '</div>';

    // 常用地点
    html += '<div class="mine-section"><div class="sec-head"><h3>常用地点</h3>' +
      '<button class="link-btn" data-action="add-place" type="button">＋ 添加</button></div>';
    if (!state.places.length) {
      html += '<div class="empty-tip">还没有收藏地点。添加后可以一键设为起点或终点。</div>';
    } else {
      html += state.places.map(function (p) {
        return '<div class="list-item"><div class="li-main"><div class="li-title">' + esc(p.name) + '</div>' +
          (p.address ? '<div class="li-sub">' + esc(p.address) + '</div>' : '') + '</div>' +
          '<div class="li-actions"><button class="li-btn" data-action="place-origin" data-id="' + p.id + '" type="button">起点</button>' +
          '<button class="li-btn" data-action="place-dest" data-id="' + p.id + '" type="button">终点</button>' +
          '<button class="li-btn danger" data-action="place-del" data-id="' + p.id + '" type="button">删</button></div></div>';
      }).join('');
    }
    html += '</div>';

    // 数据与设置
    html += '<div class="mine-section"><div class="sec-head"><h3>数据与设置</h3></div>' +
      '<div class="data-box"><div>程序版本：<b>v' + esc(CFG.version || '-') + '</b></div>' +
      '<div>数据版本：<b>' + esc(state.version || '-') + '</b> · 共 <b>' + state.cameras.length + '</b> 条</div>' +
      '<div>更新时间：' + esc(state.updatedAt || '-') + '</div>' +
      '<div>本机标记：' + Object.keys(state.feedback).length + ' 条 · 历史路线：' + state.history.length + ' 条 · 常用地点：' + state.places.length + ' 个</div>' +
      '<div class="data-actions"><button class="btn tiny primary" data-action="check-update" type="button">检查摄像头数据更新</button>' +
      '<button class="btn tiny ghost" data-action="clear-local" type="button">清空本机标记/历史</button></div></div>' +
      '<div class="about-box">这是个人自用工具：无账号、无会员、无广告，数据只保存在本机浏览器。摄像头数据由样本 APK 的离线数据清洗而来，可能存在过期或误差，仅作出行参考；请以现场交通标志和交管部门规定为准，办进京证请使用官方渠道。<br>' +
      '源码仓库：<a href="' + esc(CFG.repoUrl || '#') + '" target="_blank" rel="noopener">' + esc((CFG.repoUrl || '').replace(/^https?:\/\//, '')) + '</a></div>' +
      '</div>';

    body.innerHTML = html;
  }

  // ---------------- 事件绑定 ----------------
  function bindEvents() {
    // 顶部
    $('searchBtn').addEventListener('click', function () { hidePlaceCard(); openSearch('view'); });
    $('locateBtn').addEventListener('click', locateMe);

    // 筛选
    $('filterChips').addEventListener('click', function (e) {
      var chip = e.target.closest ? e.target.closest('.chip') : null;
      if (!chip) return;
      state.filterMode = chip.dataset.mode || 'all';
      Array.prototype.forEach.call(document.querySelectorAll('#filterChips .chip'), function (c) { c.classList.toggle('active', c === chip); });
      applyFilters();
    });

    // 关闭按钮
    document.addEventListener('click', function (e) {
      var btn = e.target.closest ? e.target.closest('[data-close]') : null;
      if (btn) closeSheet(btn.dataset.close);
    });

    // 地点卡片按钮
    $('placeAsOrigin').addEventListener('click', function () {
      if (!state.viewPlace) return;
      state.origin = state.viewPlace; hidePlaceCard(); renderRouteInputs(); openSheet('sheetRoute');
    });
    $('placeAsDest').addEventListener('click', function () {
      if (!state.viewPlace) return;
      state.dest = state.viewPlace; hidePlaceCard(); renderRouteInputs(); openSheet('sheetRoute');
    });

    // 底部导航
    $('dockMap').addEventListener('click', function () { closeAllSheets(); hidePlaceCard(); setDockActive('dockMap'); });
    $('dockRoute').addEventListener('click', function () { setDockActive('dockRoute'); hidePlaceCard(); renderRouteInputs(); openSheet('sheetRoute'); });
    $('dockMine').addEventListener('click', function () { setDockActive('dockMine'); hidePlaceCard(); renderMine(); openSheet('sheetMine'); });

    // 摄像头详情
    $('camFeedback').addEventListener('click', function (e) {
      var b = e.target.closest ? e.target.closest('[data-fb]') : null;
      if (b) setFeedback(b.dataset.fb);
    });
    $('camToDest').addEventListener('click', function () {
      var c = state.selectedCamera; if (!c) return;
      state.dest = { name: c.name, lng: c.lng, lat: c.lat, address: '' };
      closeAllSheets(); setDockActive('dockRoute'); renderRouteInputs(); openSheet('sheetRoute');
    });
    $('camToOrigin').addEventListener('click', function () {
      var c = state.selectedCamera; if (!c) return;
      state.origin = { name: c.name, lng: c.lng, lat: c.lat, address: '' };
      closeAllSheets(); setDockActive('dockRoute'); renderRouteInputs(); openSheet('sheetRoute');
    });
    $('camToNav').addEventListener('click', function () {
      var c = state.selectedCamera; if (!c) return;
      openAmapNav('my', { name: c.name, lng: c.lng, lat: c.lat });
    });

    // 路线面板
    $('originField').addEventListener('click', function () { openSearch('origin'); });
    $('destField').addEventListener('click', function () { openSearch('dest'); });
    $('swapBtn').addEventListener('click', function () {
      if (!state.dest) { toast('请先选择终点'); return; }
      var o = state.origin, d = state.dest;
      state.origin = d;
      state.dest = o;
      renderRouteInputs();
    });
    $('optPermit').addEventListener('change', function (e) {
      state.settings.permitValid = !!e.target.checked;
      saveJSON(KEYS.settings, state.settings);
      reanalyzeRoutes();
    });
    $('optIgnoreOuter').addEventListener('change', function (e) {
      state.settings.ignoreOuter = !!e.target.checked;
      saveJSON(KEYS.settings, state.settings);
      reanalyzeRoutes();
    });
    $('planBtn').addEventListener('click', planRoutes);
    $('routeResults').addEventListener('click', function (e) {
      var t = e.target;
      var actBtn = t.closest ? t.closest('[data-act]') : null;
      if (actBtn) {
        var idx = parseInt(actBtn.dataset.idx, 10) || 0;
        if (actBtn.dataset.act === 'toggle-hits') {
          state.expandedIdx = state.expandedIdx === idx ? -1 : idx;
          renderRouteCards();
        } else if (actBtn.dataset.act === 'nav') {
          var org = state.origin ? state.origin : ((state.lastPlan && state.lastPlan.origin) ? state.lastPlan.origin : 'my');
          openAmapNav(org, state.dest, state.routes[idx]);
        }
        return;
      }
      var hit = t.closest ? t.closest('[data-cam]') : null;
      if (hit) { openCamera(hit.dataset.cam); return; }
      var card = t.closest ? t.closest('.route-card') : null;
      if (card) {
        var i = parseInt(card.dataset.idx, 10) || 0;
        if (i !== state.activeRouteIdx) selectRoute(i);
      }
    });

    // 我的
    $('mineBody').addEventListener('click', function (e) {
      var btn = e.target.closest ? e.target.closest('[data-action]') : null;
      if (!btn) return;
      var act = btn.dataset.action, id = btn.dataset.id;
      if (act === 'clear-history') {
        if (!confirm('确定清空全部历史路线？')) return;
        state.history = []; saveJSON(KEYS.history, state.history); renderMine();
      } else if (act === 'hist-plan') {
        var h = state.history.filter(function (x) { return x.id === id; })[0];
        if (!h) return;
        state.origin = h.origin ? { name: h.origin.name, lng: h.origin.lng, lat: h.origin.lat } : null;
        state.dest = { name: h.dest.name, lng: h.dest.lng, lat: h.dest.lat };
        closeAllSheets(); setDockActive('dockRoute'); renderRouteInputs(); openSheet('sheetRoute'); planRoutes();
      } else if (act === 'hist-del') {
        state.history = state.history.filter(function (x) { return x.id !== id; });
        saveJSON(KEYS.history, state.history); renderMine();
      } else if (act === 'add-place') {
        closeAllSheets(); openSearch('favorite');
      } else if (act === 'place-origin' || act === 'place-dest') {
        var p = state.places.filter(function (x) { return x.id === id; })[0];
        if (!p) return;
        var loc = { name: p.name, lng: p.lng, lat: p.lat, address: p.address || '' };
        if (act === 'place-origin') state.origin = loc; else state.dest = loc;
        closeAllSheets(); setDockActive('dockRoute'); renderRouteInputs(); openSheet('sheetRoute');
      } else if (act === 'place-del') {
        state.places = state.places.filter(function (x) { return x.id !== id; });
        saveJSON(KEYS.places, state.places); renderMine();
      } else if (act === 'check-update') {
        btn.disabled = true; btn.textContent = '检查中…';
        checkUpdate(true).then(function () { btn.disabled = false; btn.textContent = '检查摄像头数据更新'; });
      } else if (act === 'clear-local') {
        if (!confirm('确定清空本机标记、历史路线和常用地点？摄像头数据不受影响。')) return;
        state.feedback = {}; state.history = []; state.places = [];
        saveJSON(KEYS.feedback, state.feedback); saveJSON(KEYS.history, state.history); saveJSON(KEYS.places, state.places);
        if (state.routes.length) reanalyzeRoutes();
        renderMine();
      }
    });

    // 搜索
    $('searchBack').addEventListener('click', function () { closeSheet('sheetSearch'); });
    $('searchClear').addEventListener('click', function () { $('searchInput').value = ''; $('searchInput').focus(); doSearch(''); });
    $('searchInput').addEventListener('input', function (e) {
      clearTimeout(state.search.timer);
      var kw = e.target.value;
      state.search.timer = setTimeout(function () { doSearch(kw); }, 380);
    });
    $('searchInput').addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); clearTimeout(state.search.timer); doSearch(e.target.value); e.target.blur(); }
    });
    $('searchResults').addEventListener('click', function (e) {
      var item = e.target.closest ? e.target.closest('.poi-item') : null;
      if (!item) return;
      var idx = parseInt(item.dataset.idx, 10);
      var loc = state.search.results[idx];
      if (loc) chooseLocation(loc);
    });
    $('pickOnMap').addEventListener('click', function () {
      var mode = state.search.mode || 'dest';
      state.pickMode = mode;
      closeSheet('sheetSearch');
      toast('请在地图上点击要选择的位置');
    });
  }

  function setDockActive(id) {
    Array.prototype.forEach.call(document.querySelectorAll('.dock-btn'), function (b) { b.classList.toggle('active', b.id === id); });
  }

  // ---------------- 调试/测试入口（不影响使用） ----------------
  window.__CJJ__ = {
    state: state,
    openCamera: openCamera,
    chooseLocation: chooseLocation,
    planRoutes: planRoutes,
    reanalyzeRoutes: reanalyzeRoutes,
    checkUpdate: checkUpdate,
    toast: toast
  };

  // ---------------- Service Worker ----------------
  function registerSW() {
    if (!('serviceWorker' in navigator)) return;
    if (!/^https?:/.test(location.protocol)) return;
    var hadController = !!navigator.serviceWorker.controller;
    var reloaded = false;
    // 新版本 Service Worker 接管后自动刷新一次，避免手机一直用旧缓存的页面
    navigator.serviceWorker.addEventListener('controllerchange', function () {
      if (!hadController || reloaded) return;
      reloaded = true;
      location.reload();
    });
    navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' }).then(function (reg) {
      try { reg.update(); } catch (e) {}
      // 每次切回前台再检查一次更新
      document.addEventListener('visibilitychange', function () {
        if (document.visibilityState === 'visible') { try { reg.update(); } catch (e) {} }
      });
    }).catch(function () { /* 忽略注册失败（如 file:// 或隐私模式） */ });
  }
})();
