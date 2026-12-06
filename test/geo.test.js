const test = require('node:test');
const assert = require('node:assert/strict');
const g = require('../js/geo.js');
const s = require('../js/sensors.js');

function east(lat, lon, meters) {
  const dLon = meters / (6371000 * Math.PI / 180 * Math.cos(lat * Math.PI / 180));
  return { lat: lat, lon: lon + dLon };
}

const cfg = { maxAcc: 30, autoPause: true, pauseKmh: 2, lapM: 0, elapsedMs: 0 };

test('haversine matches one degree of latitude', function () {
  const d = g.haversine({ lat: 0, lon: 0 }, { lat: 1, lon: 0 });
  assert.ok(Math.abs(d - 111194.93) < 0.1);
});

test('distance, moving time, and max speed follow accepted fixes', function () {
  const track = g.freshTrack();
  g.applyFix(track, { t: 0, lat: 0, lon: 0, acc: 5 }, cfg);
  let lat = 0, lon = 0;
  for (let i = 1; i <= 10; i++) {
    const n = east(lat, lon, 100);
    const res = g.applyFix(track, { t: i * 10000, lat: n.lat, lon: n.lon, acc: 5 }, cfg);
    assert.equal(res.ok, true);
    lat = n.lat; lon = n.lon;
  }
  assert.ok(Math.abs(track.dist - 1000) < 2, 'dist ' + track.dist);
  assert.equal(track.mov, 100000);
  assert.ok(Math.abs(track.max - 10) < 0.05);
});

test('rejects a GPS jump and a poor accuracy fix', function () {
  const track = g.freshTrack();
  g.applyFix(track, { t: 0, lat: 0, lon: 0, acc: 5 }, cfg);
  const far = east(0, 0, 500);
  const jump = g.applyFix(track, { t: 1000, lat: far.lat, lon: far.lon, acc: 5 }, cfg);
  assert.equal(jump.reason, 'jump');
  assert.equal(track.dist, 0);
  assert.equal(track.pts.length, 1);
  const bad = g.applyFix(track, { t: 2000, lat: 0, lon: 0, acc: 80 }, cfg);
  assert.equal(bad.reason, 'accuracy');
  assert.equal(track.pts.length, 1);
});

test('a long gap does not add distance and splits the line', function () {
  const track = g.freshTrack();
  g.applyFix(track, { t: 0, lat: 0, lon: 0, acc: 5 }, cfg);
  const n = east(0, 0, 10);
  const res = g.applyFix(track, { t: 60000, lat: n.lat, lon: n.lon, acc: 5 }, cfg);
  assert.equal(res.gap, true);
  assert.equal(track.dist, 0);
  assert.equal(track.pts[1].brk, 1);
  assert.equal(g.segments(track.pts).length, 2);
});

test('standing still does not add distance or moving time', function () {
  const track = g.freshTrack();
  g.applyFix(track, { t: 0, lat: 0, lon: 0, acc: 8 }, cfg);
  for (let i = 1; i <= 8; i++) {
    g.applyFix(track, { t: i * 1000, lat: 0, lon: 0.00001, acc: 8 }, cfg);
  }
  assert.equal(track.dist, 0);
  assert.equal(track.mov, 0);
  assert.equal(track.auto, true);
});

test('auto lap closes when the distance is reached', function () {
  const track = g.freshTrack();
  const lapCfg = Object.assign({}, cfg, { lapM: 1000 });
  g.applyFix(track, { t: 0, lat: 0, lon: 0, acc: 5 }, lapCfg);
  let lat = 0, lon = 0;
  for (let i = 1; i <= 12; i++) {
    const n = east(lat, lon, 100);
    lapCfg.elapsedMs = i * 10000;
    g.applyFix(track, { t: i * 10000, lat: n.lat, lon: n.lon, acc: 5 }, lapCfg);
    lat = n.lat; lon = n.lon;
  }
  assert.equal(track.laps.length, 1);
  assert.ok(Math.abs(track.laps[0].d - 1000) < 5);
  assert.ok(track.laps[0].mov > 0);
});

test('fastest window does not cross a break', function () {
  const clean = [];
  for (let i = 0; i <= 10; i++) clean.push({ t: i * 10000, d: i * 100 });
  assert.equal(g.fastest(clean, 1000), 100000);
  const broken = clean.map(function (p, i) { return Object.assign({}, p, { brk: i === 6 ? 1 : 0 }); });
  assert.equal(g.fastest(broken, 1000), null);
  assert.equal(g.fastest(broken, 400), 40000);
});

test('elevation climb counts and a spike does not', function () {
  const track = g.freshTrack();
  g.applyFix(track, { t: 0, lat: 0, lon: 0, acc: 5, alt: 100 }, cfg);
  let lon = 0;
  for (let i = 1; i <= 6; i++) {
    lon = east(0, lon, 20).lon;
    g.applyFix(track, { t: i * 5000, lat: 0, lon: lon, acc: 5, alt: 100 + i * 4 }, cfg);
  }
  assert.ok(track.gain > 5, 'gain ' + track.gain);
  const before = track.gain;
  const spike = east(0, lon, 20);
  g.applyFix(track, { t: 40000, lat: 0, lon: spike.lon, acc: 5, alt: 900 }, cfg);
  assert.ok(track.gain - before < 1);
});

test('gpx export and import keep the points', function () {
  const track = g.freshTrack();
  g.applyFix(track, { t: 1700000000000, lat: 1, lon: 2, acc: 5, alt: 12, hr: 140 }, cfg);
  const n = east(1, 2, 30);
  g.applyFix(track, { t: 1700000005000, lat: n.lat, lon: n.lon, acc: 5, alt: 14, hr: 142 }, cfg);
  const xml = g.toGpx({ start: 1700000000000, pts: track.pts });
  const parsed = g.parseGpx(xml);
  assert.equal(parsed.segments.length, 1);
  assert.equal(parsed.segments[0].length, track.pts.length);
  assert.equal(parsed.segments[0][0].hr, 140);
  const again = g.replay(parsed.segments, { maxAcc: 1000, autoPause: true, pauseKmh: 2, lapM: 0, elapsedMs: 0 });
  assert.ok(again.pts.length >= 2);
});

test('backup keeps valid rides and drops junk', function () {
  const ride = {
    id: 'abc', start: 10,
    pts: [{ t: 10, lat: 1, lon: 2 }, { t: 20, lat: 1.01, lon: 2 }]
  };
  const text = g.backupPayload([ride], [{ id: 'r', name: 'Loop', pts: ride.pts }], { u: 'km' });
  const back = g.parseBackup(text);
  assert.equal(back.rides.length, 1);
  assert.equal(back.routes.length, 1);
  assert.equal(back.settings.u, 'km');
  const mixed = g.parseBackup(JSON.stringify({ rides: [ride, { id: 'no' }], routes: [] }));
  assert.equal(mixed.rides.length, 1);
  assert.equal(mixed.skipped, 1);
  const legacy = g.parseBackup(JSON.stringify([ride]));
  assert.equal(legacy.rides.length, 1);
});

test('legacy active ride recovers without bridging the gap', function () {
  const a = g.normalizeActive({
    status: 'rec', start: 1000,
    pts: [{ t: 1000, lat: 1, lon: 2 }, { t: 2000, lat: 1.001, lon: 2 }],
    dist: 100, mov: 1000, max: 5, gain: 3, loss: 1, v: 4,
    laps: [], ls: { d: 40, el: 500, mov: 400 }, lapMax: 4
  });
  assert.equal(a.track.dist, 100);
  assert.equal(a.track.gap, true);
  assert.equal(a.track.lap.d, 40);
  assert.equal(a.status, 'rec');
});

test('route distance remaining and off-route distance', function () {
  const line = [{ lat: 0, lon: 0, t: 0 }, east(0, 0, 1000)];
  line[1].t = 1;
  const mid = east(0, 0, 400);
  const rem = g.routeRemaining(mid, line);
  assert.ok(Math.abs(rem - 600) < 30, 'rem ' + rem);
  const off = east(0.001, 0, 0);
  assert.ok(g.distToPolyline(off, line) > 50);
});

function view(bytes) {
  return new DataView(Uint8Array.from(bytes).buffer);
}

test('heart rate, power, and cadence parsers', function () {
  assert.equal(s.parseHr(view([0, 72])), 72);
  assert.equal(s.parseHr(view([1, 180, 0])), 180);
  assert.equal(s.parsePower(view([0, 0, 250, 0])), 250);
  const a = { crankRevs: 10, crankTime: 0 };
  const b = { crankRevs: 11, crankTime: 1024 };
  assert.equal(s.cadenceRpm(a, b), 60);
  const wrapPrev = { crankRevs: 1, crankTime: 65000 };
  const wrapCur = { crankRevs: 2, crankTime: 488 };
  const rpm = s.cadenceRpm(wrapPrev, wrapCur);
  assert.ok(Math.abs(rpm - 60) < 1);
  const w0 = { wheelRevs: 100, wheelTime: 0 };
  const w1 = { wheelRevs: 101, wheelTime: 1024 };
  assert.ok(Math.abs(s.wheelMps(w0, w1, 2.105) - 2.105) < 0.001);
});
