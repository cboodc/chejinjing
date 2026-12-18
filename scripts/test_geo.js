/* 运行：node scripts/test_geo.js */
const assert = require('assert');
const path = require('path');
const G = require(path.join(__dirname, '..', 'js', 'geo.js'));

function approx(a, b, tol, msg) {
  assert.ok(Math.abs(a - b) <= tol, `${msg || ''} expected ${b}±${tol}, got ${a}`);
}

// 1. 基本方位角
approx(G.bearing(116.4, 39.9, 116.41, 39.9), 90, 0.5, 'east bearing');
approx(G.bearing(116.4, 39.9, 116.4, 39.91), 0, 0.5, 'north bearing');
approx(G.bearing(116.4, 39.9, 116.41, 39.91), 37.5, 1.0, 'northeast bearing (lng shrinks with latitude)');

// 2. 点到线段距离
let r = G.pointToSegment({ lng: 116.4005, lat: 39.9002 }, { lng: 116.4, lat: 39.9 }, { lng: 116.41, lat: 39.9 });
approx(r.dist, 22.2, 1.0, 'distance to east-west segment');
approx(r.bearing, 90, 0.5, 'segment bearing');

// 3. 合成一条向东的路线
const route = G.buildRoute([[116.40, 39.90], [116.41, 39.90], [116.42, 39.90]]);
assert.ok(route.total > 1600 && route.total < 1800, 'route total ~1.7km');

const cameras = [
  { id: 'match', name: '同向', lng: 116.405, lat: 39.9001, dirs: [90], scope: '' },        // 距路线 ~11m，同向
  { id: 'opposite', name: '对向', lng: 116.406, lat: 39.9001, dirs: [270], scope: '' },    // 对向
  { id: 'nodir', name: '方向未知', lng: 116.407, lat: 39.9001, scope: '' },                 // 无方向
  { id: 'far', name: '太远', lng: 116.408, lat: 39.9020, dirs: [90], scope: '' },           // ~210m
  { id: 'peak', name: '高峰', lng: 116.409, lat: 39.9000, dirs: [90], scope: '', peak: true },
  { id: 'outer', name: '六环外', lng: 116.411, lat: 39.9000, dirs: [90], scope: 'outer' },
  { id: 'trial', name: '试用', lng: 116.412, lat: 39.9000, dirs: [90], scope: '', trial: true },
  { id: 'dead', name: '失效', lng: 116.413, lat: 39.9000, dirs: [90], scope: '', inactive: true },
];

let res = G.matchRoute(route, cameras, { radius: 35 });
let ids = res.hits.map(h => h.cam.id);
assert.deepStrictEqual(ids, ['match', 'nodir', 'peak', 'outer', 'trial'], 'default hits order');
assert.strictEqual(res.summary.high, 4, 'high count (no permit: match,nodir,peak,outer)');
assert.strictEqual(res.summary.trial, 1, 'trial count');
assert.strictEqual(res.summary.total, 5, 'total hits');
assert.strictEqual(res.hits.find(h => h.cam.id === 'match').reason, '进京证摄像头');

// 4. 已办进京证：进京证/六环外降级，高峰仍高风险
res = G.matchRoute(route, cameras, { radius: 35, permitValid: true });
assert.strictEqual(res.hits.find(h => h.cam.id === 'match').level, 'normal');
assert.strictEqual(res.hits.find(h => h.cam.id === 'outer').level, 'normal');
assert.strictEqual(res.hits.find(h => h.cam.id === 'peak').level, 'high');
assert.strictEqual(res.hits.find(h => h.cam.id === 'trial').level, 'trial');

// 5. 忽略六环外
res = G.matchRoute(route, cameras, { radius: 35, ignoreOuter: true });
assert.ok(!res.hits.some(h => h.cam.id === 'outer'), 'outer ignored');

// 6. 本地反馈
res = G.matchRoute(route, cameras, { radius: 35, feedback: { match: { type: 'passed' }, peak: { type: 'caught' }, nodir: { type: 'removed' } } });
assert.strictEqual(res.hits.find(h => h.cam.id === 'match').level, 'normal', 'passed demotes');
assert.ok(res.hits.find(h => h.cam.id === 'peak').reason.includes('你标记被拍'));
assert.ok(!res.hits.some(h => h.cam.id === 'nodir'), 'removed skipped');

// 7. 距离过滤
res = G.matchRoute(route, cameras, { radius: 5 });
assert.ok(!res.hits.some(h => h.cam.id === 'match'), 'match is ~11m away, radius 5 excludes');

// 8. dirsLabel
assert.strictEqual(G.dirsLabel([0, 180]), '南北双向');
assert.strictEqual(G.dirsLabel([90, 270]), '东西双向');
assert.strictEqual(G.dirsLabel([0]), '南→北');
assert.strictEqual(G.dirsLabel([270]), '东→西');
assert.strictEqual(G.dirsLabel([]), '方向未知');

// 9. 绕行辅助：偏移点与按比例取点
let off = G.offsetLngLat(116.40, 39.90, 90, 1000);
approx(off.lat, 39.90, 1e-6, 'east offset keeps latitude');
approx(G.haversine(116.40, 39.90, off.lng, off.lat), 1000, 2, 'east offset distance ~1000m');
off = G.offsetLngLat(116.40, 39.90, 0, 1000);
approx(off.lng, 116.40, 1e-6, 'north offset keeps longitude');
approx(off.lat - 39.90, 1000 / 111319.49, 1e-5, 'north offset ~1000m');

const mid = G.pointAtFraction(route, 0.5);
approx(mid.lng, 116.41, 0.0002, 'mid point lng');
approx(mid.lat, 39.90, 1e-6, 'mid point lat');
approx(mid.bearing, 90, 0.5, 'mid point bearing');
approx(G.pointAtFraction(route, 0).lng, 116.40, 1e-6, 'start point');
approx(G.pointAtFraction(route, 1).lng, 116.42, 1e-6, 'end point');

// WGS-84 -> GCJ-02
(function () {
  var p = G.wgs84ToGcj02(116.391349, 39.907325); // 天安门附近 WGS84
  approx(p.lng, 116.39746, 0.0003, 'gcj lng');
  approx(p.lat, 39.90868, 0.0003, 'gcj lat');
  var o = G.wgs84ToGcj02(-0.1276, 51.5072); // 伦敦：境外不偏移
  approx(o.lng, -0.1276, 1e-9, 'outside china lng');
  approx(o.lat, 51.5072, 1e-9, 'outside china lat');
})();
console.log('all geo tests passed');
