/* 几何与路线风险匹配（纯函数，无 DOM 依赖；浏览器挂到 window.CjjGeo，Node 可 require 测试） */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.CjjGeo = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var M_PER_DEG_LAT = 111319.49;
  var EARTH_R = 6371008.8;

  function rad(d) { return d * Math.PI / 180; }
  function deg(r) { return r * 180 / Math.PI; }

  function isNum(v) { return typeof v === 'number' && isFinite(v); }

  /** 接受 [lng,lat] 或 {lng,lat} / AMap.LngLat，返回 {lng,lat} */
  function toLngLat(p) {
    if (Array.isArray(p)) return { lng: +p[0], lat: +p[1] };
    if (p && typeof p.getLng === 'function') return { lng: +p.getLng(), lat: +p.getLat() };
    return { lng: +p.lng, lat: +p.lat };
  }

  function haversine(lng1, lat1, lng2, lat2) {
    var dLat = rad(lat2 - lat1), dLng = rad(lng2 - lng1);
    var a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
    return 2 * EARTH_R * Math.asin(Math.min(1, Math.sqrt(a)));
  }

  /** 前进方向方位角：0=北，90=东，180=南，270=西 */
  function bearing(lng1, lat1, lng2, lat2) {
    var y = Math.sin(rad(lng2 - lng1)) * Math.cos(rad(lat2));
    var x = Math.cos(rad(lat1)) * Math.sin(rad(lat2)) - Math.sin(rad(lat1)) * Math.cos(rad(lat2)) * Math.cos(rad(lng2 - lng1));
    return (deg(Math.atan2(y, x)) + 360) % 360;
  }

  function angDiff(a, b) {
    var d = Math.abs(a - b) % 360;
    return d > 180 ? 360 - d : d;
  }

  /** 点到线段距离（米），返回 {dist, t, bearing}；局部等距投影，城市尺度足够精确 */
  function pointToSegment(p, a, b) {
    var lat0 = rad(p.lat);
    var kx = M_PER_DEG_LAT * Math.cos(lat0);
    var ky = M_PER_DEG_LAT;
    var ax = (a.lng - p.lng) * kx, ay = (a.lat - p.lat) * ky;
    var bx = (b.lng - p.lng) * kx, by = (b.lat - p.lat) * ky;
    var dx = bx - ax, dy = by - ay;
    var len2 = dx * dx + dy * dy;
    var t = 0;
    if (len2 > 1e-9) t = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2));
    var cx = ax + t * dx, cy = ay + t * dy;
    var dist = Math.sqrt(cx * cx + cy * cy);
    var segBearing = null;
    var segLen = Math.sqrt(len2);
    if (segLen > 1) {
      segBearing = (deg(Math.atan2(dx, dy)) + 360) % 360; // x=东, y=北 -> atan2(east, north)
    }
    return { dist: dist, t: t, bearing: segBearing, segLen: segLen };
  }

  /** 由若干段路径点构造路线几何信息：points/cum/total/bbox */
  function buildRoute(points) {
    var pts = [];
    for (var i = 0; i < points.length; i++) {
      var p = toLngLat(points[i]);
      if (!isNum(p.lng) || !isNum(p.lat)) continue;
      var last = pts[pts.length - 1];
      if (last && Math.abs(last.lng - p.lng) < 1e-8 && Math.abs(last.lat - p.lat) < 1e-8) continue;
      pts.push(p);
    }
    var cum = [0];
    var total = 0;
    var minLng = 999, maxLng = -999, minLat = 999, maxLat = -999;
    for (var j = 0; j < pts.length; j++) {
      var q = pts[j];
      if (q.lng < minLng) minLng = q.lng;
      if (q.lng > maxLng) maxLng = q.lng;
      if (q.lat < minLat) minLat = q.lat;
      if (q.lat > maxLat) maxLat = q.lat;
      if (j > 0) {
        total += haversine(pts[j - 1].lng, pts[j - 1].lat, q.lng, q.lat);
        cum.push(total);
      }
    }
    return {
      points: pts, cum: cum, total: total,
      bbox: pts.length ? { minLng: minLng, maxLng: maxLng, minLat: minLat, maxLat: maxLat } : null
    };
  }

  /** 把 AMap.Driving 的 steps 合并成一条路线几何 */
  function routeFromSteps(steps) {
    var all = [];
    for (var i = 0; i < steps.length; i++) {
      var path = steps[i].path || [];
      for (var j = 0; j < path.length; j++) all.push(toLngLat(path[j]));
    }
    return buildRoute(all);
  }

  var LEVEL = {
    high: { label: '高风险', weight: 10, cls: 'high' },
    normal: { label: '一般', weight: 3, cls: 'normal' },
    trial: { label: '存疑', weight: 1, cls: 'trial' }
  };

  /**
   * 判定单个命中的风险等级
   * opts: { permitValid, feedback: { [id]: {type:'caught'|'passed'|'removed'} } }
   */
  function classify(cam, opts) {
    opts = opts || {};
    var fb = (opts.feedback || {})[cam.id];
    if (fb && fb.type === 'removed') return null;
    if (cam.inactive) return null;

    var level, reason;
    if (cam.peak) {
      level = 'high';
      reason = opts.permitValid ? '高峰限行（进京证不豁免）' : '高峰限行';
    } else if (cam.scope === 'outer') {
      level = opts.permitValid ? 'normal' : 'high';
      reason = opts.permitValid ? '六环外摄像头（已办证）' : '六环外摄像头';
    } else {
      level = opts.permitValid ? 'normal' : 'high';
      reason = opts.permitValid ? '进京证摄像头（已办证）' : '进京证摄像头';
    }

    if (cam.trial && !cam.peak) {
      level = 'trial';
      reason += '·试用期';
    }

    if (fb && fb.type === 'caught') {
      level = 'high';
      reason = '你标记被拍 · ' + reason;
    } else if (fb && fb.type === 'passed') {
      if (level === 'high') level = 'normal';
      else if (level === 'normal') level = 'trial';
      reason = '你标记走过没事 · ' + reason;
    }

    return { level: level, reason: reason, weight: LEVEL[level].weight };
  }

  /**
   * 沿线匹配摄像头
   * route: buildRoute() 的结果
   * cameras: 清洗后的摄像头数组
   * opts: { radius=35, dirTolerance=45, ignoreOuter=false, permitValid=false, feedback={}, maxHits? }
   * 返回 { hits, summary }
   */
  function matchRoute(route, cameras, opts) {
    opts = opts || {};
    var radius = opts.radius == null ? 35 : opts.radius;
    var dirTol = opts.dirTolerance == null ? 45 : opts.dirTolerance;
    var feedback = opts.feedback || {};
    var pts = route.points || [];
    var cum = route.cum || [0];
    var hits = [];
    var summary = { high: 0, normal: 0, trial: 0, score: 0, total: 0 };

    if (pts.length < 2) return { hits: hits, summary: summary };

    var pad = 0.004; // ~350m，覆盖匹配半径
    var bbox = route.bbox;
    var minLng = bbox.minLng - pad, maxLng = bbox.maxLng + pad;
    var minLat = bbox.minLat - pad, maxLat = bbox.maxLat + pad;

    for (var ci = 0; ci < cameras.length; ci++) {
      var cam = cameras[ci];
      if (cam.inactive) continue;
      if (opts.ignoreOuter && cam.scope === 'outer') continue;
      if (feedback[cam.id] && feedback[cam.id].type === 'removed') continue;
      if (cam.lng < minLng || cam.lng > maxLng || cam.lat < minLat || cam.lat > maxLat) continue;

      var bestDist = Infinity, bestAlong = 0, bestBearing = null, bestSeg = -1;
      for (var si = 0; si < pts.length - 1; si++) {
        var res = pointToSegment(cam, pts[si], pts[si + 1]);
        if (res.dist < bestDist) {
          bestDist = res.dist;
          bestBearing = res.bearing;
          bestSeg = si;
          var segLen = res.segLen;
          var along = cum[si] + res.t * segLen;
          bestAlong = along;
        }
        if (bestDist < 1) break;
      }
      if (bestDist > radius) continue;

      // 方向过滤：摄像头有方向数据时，只统计同向行驶的抓拍
      if (cam.dirs && cam.dirs.length && bestBearing != null) {
        var ok = false;
        for (var di = 0; di < cam.dirs.length; di++) {
          if (angDiff(cam.dirs[di], bestBearing) <= dirTol) { ok = true; break; }
        }
        if (!ok) continue;
      }

      var risk = classify(cam, opts);
      if (!risk) continue;

      hits.push({
        cam: cam,
        dist: bestDist,
        along: bestAlong,
        bearing: bestBearing,
        level: risk.level,
        reason: risk.reason,
        weight: risk.weight
      });
    }

    hits.sort(function (a, b) { return a.along - b.along; });
    for (var h = 0; h < hits.length; h++) {
      summary[hits[h].level] += 1;
      summary.score += hits[h].weight;
      summary.total += 1;
    }
    return { hits: hits, summary: summary };
  }

  /** 以给定方位角（0=北，90=东）偏移一段距离（米），返回 {lng,lat} */
  function offsetLngLat(lng, lat, bearingDeg, distM) {
    var dLat = distM * Math.cos(rad(bearingDeg)) / M_PER_DEG_LAT;
    var dLng = distM * Math.sin(rad(bearingDeg)) / (M_PER_DEG_LAT * Math.cos(rad(lat)));
    return { lng: lng + dLng, lat: lat + dLat };
  }

  /** 在路线上按里程比例 f（0~1）取点，并给出该处行进方向方位角 */
  function pointAtFraction(route, f) {
    var pts = (route && route.points) || [], cum = (route && route.cum) || [];
    if (pts.length < 2) return null;
    var total = cum[cum.length - 1] || 0;
    var target = Math.max(0, Math.min(total, total * f));
    for (var i = 0; i < pts.length - 1; i++) {
      if (cum[i + 1] >= target) {
        var len = Math.max(1e-6, cum[i + 1] - cum[i]);
        var t = (target - cum[i]) / len;
        var a = pts[i], b = pts[i + 1];
        return {
          lng: a.lng + (b.lng - a.lng) * t,
          lat: a.lat + (b.lat - a.lat) * t,
          bearing: bearing(a.lng, a.lat, b.lng, b.lat)
        };
      }
    }
    var n = pts.length;
    return {
      lng: pts[n - 1].lng, lat: pts[n - 1].lat,
      bearing: bearing(pts[n - 2].lng, pts[n - 2].lat, pts[n - 1].lng, pts[n - 1].lat)
    };
  }

  /** 判断是否在中国境外（境外不做 WGS84→GCJ-02 偏移） */
  function outOfChina(lng, lat) {
    return lng < 72.004 || lng > 137.8347 || lat < 0.8293 || lat > 55.8271;
  }
  function _tLat(x, y) {
    var r = -100 + 2 * x + 3 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * Math.sqrt(Math.abs(x));
    r += (20 * Math.sin(6 * x * Math.PI) + 20 * Math.sin(2 * x * Math.PI)) * 2 / 3;
    r += (20 * Math.sin(y * Math.PI) + 40 * Math.sin(y / 3 * Math.PI)) * 2 / 3;
    r += (160 * Math.sin(y / 12 * Math.PI) + 320 * Math.sin(y * Math.PI / 30)) * 2 / 3;
    return r;
  }
  function _tLng(x, y) {
    var r = 300 + x + 2 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * Math.sqrt(Math.abs(x));
    r += (20 * Math.sin(6 * x * Math.PI) + 20 * Math.sin(2 * x * Math.PI)) * 2 / 3;
    r += (20 * Math.sin(x * Math.PI) + 40 * Math.sin(x / 3 * Math.PI)) * 2 / 3;
    r += (150 * Math.sin(x / 12 * Math.PI) + 300 * Math.sin(x / 30 * Math.PI)) * 2 / 3;
    return r;
  }
  /**
   * 浏览器原生定位给的是 WGS-84，高德地图用 GCJ-02（国测局坐标），
   * 直接拿去画点会偏几百米，所以这里做标准偏移换算；境外坐标原样返回。
   */
  function wgs84ToGcj02(lng, lat) {
    lng = +lng; lat = +lat;
    if (outOfChina(lng, lat)) return { lng: lng, lat: lat };
    var a = 6378245.0, ee = 0.00669342162296594323;
    var dLat = _tLat(lng - 105.0, lat - 35.0);
    var dLng = _tLng(lng - 105.0, lat - 35.0);
    var radLat = lat / 180.0 * Math.PI;
    var magic = Math.sin(radLat);
    magic = 1 - ee * magic * magic;
    var sqrtMagic = Math.sqrt(magic);
    dLat = (dLat * 180.0) / ((a * (1 - ee)) / (magic * sqrtMagic) * Math.PI);
    dLng = (dLng * 180.0) / (a / sqrtMagic * Math.cos(radLat) * Math.PI);
    return { lng: lng + dLng, lat: lat + dLat };
  }

  function formatDistance(m) {
    if (m == null || !isFinite(m)) return '';
    if (m < 1000) return Math.round(m) + ' 米';
    return (m / 1000).toFixed(m < 10000 ? 1 : 0) + ' 公里';
  }

  var BEARING_NAMES = ['北', '东北', '东', '东南', '南', '西南', '西', '西北'];
  function bearingName(b) {
    if (b == null) return '';
    var idx = Math.round(((b % 360) + 360) % 360 / 45) % 8;
    return BEARING_NAMES[idx];
  }
  /** 方位角数组 -> 文字：南向北 / 南北双向 等 */
  function dirsLabel(dirs) {
    if (!dirs || !dirs.length) return '方向未知';
    if (dirs.length >= 2) {
      var n1 = bearingName(dirs[0]), n2 = bearingName(dirs[1]);
      var pair = [n1, n2].sort().join('');
      if (pair === '北南') return '南北双向';
      if (pair === '东西') return '东西双向';
      return n1 + '、' + n2 + '双向';
    }
    var d = ((dirs[0] % 360) + 360) % 360;
    var opp = (d + 180) % 360;
    return bearingName(opp) + '→' + bearingName(d);
  }

  return {
    toLngLat: toLngLat,
    haversine: haversine,
    bearing: bearing,
    angDiff: angDiff,
    pointToSegment: pointToSegment,
    buildRoute: buildRoute,
    routeFromSteps: routeFromSteps,
    classify: classify,
    matchRoute: matchRoute,
    offsetLngLat: offsetLngLat,
    pointAtFraction: pointAtFraction,
    wgs84ToGcj02: wgs84ToGcj02,
    formatDistance: formatDistance,
    bearingName: bearingName,
    dirsLabel: dirsLabel,
    LEVEL: LEVEL
  };
});
