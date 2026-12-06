(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.VGeo = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const RAD = Math.PI / 180;
  const EARTH = 6371000;
  const MAX_SPEED = 25;
  // ponytail: a straight line across a gap longer than this is not counted.
  // A tunnel can under-count distance; raise GAP_S if real rides show that.
  const GAP_S = 30;
  const ENTER_MS = 3000;
  const EXIT_MS = 2000;

  function haversine(a, b) {
    const h = Math.sin((b.lat - a.lat) * RAD / 2) ** 2
      + Math.cos(a.lat * RAD) * Math.cos(b.lat * RAD) * Math.sin((b.lon - a.lon) * RAD / 2) ** 2;
    return 2 * EARTH * Math.asin(Math.min(1, Math.sqrt(h)));
  }

  function num(v) { return Number.isFinite(v) ? v : 0; }

  function freshTrack() {
    return {
      pts: [], dist: 0, mov: 0, max: 0, gain: 0, loss: 0, v: 0,
      ele: null, ref: null, gap: false, auto: false,
      slowSince: null, fastSince: null,
      laps: [],
      lap: { d: 0, mov: 0, el: 0, max: 0 }
    };
  }

  function validPoint(p) {
    return !!p && Number.isFinite(p.t) && Number.isFinite(p.lat) && Number.isFinite(p.lon)
      && p.lat >= -90 && p.lat <= 90 && p.lon >= -180 && p.lon <= 180;
  }

  function validStoredRide(r) {
    return !!r && typeof r.id === 'string' && r.id && Number.isFinite(r.start)
      && Array.isArray(r.pts) && r.pts.length >= 2 && r.pts.every(validPoint);
  }

  function validRoute(r) {
    return !!r && typeof r.id === 'string' && r.id && typeof r.name === 'string'
      && Array.isArray(r.pts) && r.pts.length >= 2 && r.pts.every(validPoint);
  }

  function project(origin, p) {
    const x = (p.lon - origin.lon) * Math.cos(origin.lat * RAD) * (EARTH * RAD);
    const y = (p.lat - origin.lat) * (EARTH * RAD);
    return { x: x, y: y };
  }

  function distToSeg(p, a, b) {
    const P = project(a, p);
    const B = project(a, b);
    const len2 = B.x * B.x + B.y * B.y;
    let t = len2 ? (P.x * B.x + P.y * B.y) / len2 : 0;
    t = Math.max(0, Math.min(1, t));
    return { dist: Math.hypot(P.x - t * B.x, P.y - t * B.y), t: t };
  }

  function distToPolyline(p, line) {
    if (!line || !line.length) return Infinity;
    if (line.length === 1) return haversine(p, line[0]);
    let best = Infinity;
    for (let i = 1; i < line.length; i++) best = Math.min(best, distToSeg(p, line[i - 1], line[i]).dist);
    return best;
  }

  function routeRemaining(p, line) {
    if (!line || line.length < 2) return 0;
    let best = Infinity, bestI = 0, bestT = 0;
    const seglen = [];
    for (let i = 1; i < line.length; i++) {
      const hit = distToSeg(p, line[i - 1], line[i]);
      seglen.push(haversine(line[i - 1], line[i]));
      if (hit.dist < best) { best = hit.dist; bestI = i - 1; bestT = hit.t; }
    }
    let rem = seglen[bestI] * (1 - bestT);
    for (let i = bestI + 1; i < seglen.length; i++) rem += seglen[i];
    return rem;
  }

  function pathLength(pts) {
    let d = 0;
    for (let i = 1; i < pts.length; i++) d += haversine(pts[i - 1], pts[i]);
    return d;
  }

  function segments(pts) {
    const out = [];
    let cur = [];
    (pts || []).forEach(function (p) {
      if (p.brk && cur.length) { out.push(cur); cur = []; }
      cur.push(p);
    });
    if (cur.length) out.push(cur);
    return out;
  }

  function closeLap(track, elapsedMs, minDist) {
    const d = track.dist - track.lap.d;
    if (d < (minDist == null ? 1 : minDist)) return null;
    const t = Math.max(0, elapsedMs - track.lap.el);
    const mov = Math.max(0, track.mov - track.lap.mov);
    const lap = {
      n: track.laps.length + 1,
      d: d, t: t, mov: mov,
      avg: mov > 0 ? d / (mov / 1000) : 0,
      max: track.lap.max
    };
    track.laps.push(lap);
    track.lap = { d: track.dist, mov: track.mov, el: elapsedMs, max: 0 };
    return lap;
  }

  function bumpEle(track, fix) {
    if (fix.alt == null || !Number.isFinite(fix.alt)) return;
    if (track.ele == null) track.ele = fix.alt;
    else if (Math.abs(fix.alt - track.ele) <= 40) track.ele = track.ele * 0.7 + fix.alt * 0.3;
    else return;
    if (track.ref == null) track.ref = track.ele;
    else if (Math.abs(track.ele - track.ref) >= 3) {
      const delta = track.ele - track.ref;
      if (delta > 0) track.gain += delta;
      else track.loss -= delta;
      track.ref = track.ele;
    }
  }

  function pushPoint(track, fix, spd, extra) {
    bumpEle(track, fix);
    const p = {
      t: fix.t, lat: fix.lat, lon: fix.lon,
      alt: track.ele, acc: Number.isFinite(fix.acc) ? fix.acc : null,
      spd: spd || 0, d: track.dist
    };
    if (fix.hr != null) p.hr = fix.hr;
    if (fix.cad != null) p.cad = fix.cad;
    if (fix.pwr != null) p.pwr = fix.pwr;
    if (fix.sensorSpd != null) p.sensorSpd = fix.sensorSpd;
    if (extra) Object.keys(extra).forEach(function (k) { p[k] = extra[k]; });
    track.pts.push(p);
  }

  function applyFix(track, fix, cfg) {
    cfg = cfg || {};
    const maxAcc = cfg.maxAcc == null ? 30 : cfg.maxAcc;
    const pauseOn = cfg.autoPause !== false && cfg.autoPause !== 0;
    const enter = (cfg.pauseKmh == null ? 2 : cfg.pauseKmh) / 3.6;
    const exit = enter + 0.5 / 3.6;
    const lapM = cfg.lapM || 0;
    const elapsedMs = cfg.elapsedMs || 0;

    if (!fix || !Number.isFinite(fix.t) || !Number.isFinite(fix.lat) || !Number.isFinite(fix.lon)) {
      return { ok: false, reason: 'invalid' };
    }
    if (fix.lat < -90 || fix.lat > 90 || fix.lon < -180 || fix.lon > 180) {
      return { ok: false, reason: 'range' };
    }
    if (fix.acc != null && Number.isFinite(fix.acc) && fix.acc > maxAcc) {
      return { ok: false, reason: 'accuracy' };
    }

    const last = track.pts[track.pts.length - 1];
    if (!last || track.gap) {
      const brk = !!(track.gap && last);
      track.gap = false;
      if (brk) {
        track.v = 0;
        track.auto = false;
        track.slowSince = null;
        track.fastSince = null;
      }
      pushPoint(track, fix, 0, brk ? { brk: 1 } : null);
      return { ok: true, stored: true };
    }

    const dt = (fix.t - last.t) / 1000;
    if (dt <= 0) return { ok: false, reason: 'time' };
    if (dt > GAP_S) {
      track.v = 0;
      track.auto = false;
      track.slowSince = null;
      track.fastSince = null;
      pushPoint(track, fix, 0, { brk: 1 });
      return { ok: true, stored: true, gap: true };
    }

    let d = haversine(last, fix);
    if (d / dt > MAX_SPEED) return { ok: false, reason: 'jump' };
    const noise = Math.max(4, (Number.isFinite(fix.acc) ? fix.acc : 12) * 0.4);
    let spd;
    if (d < noise) {
      d = 0;
      spd = 0;
    } else if (fix.speed != null && fix.speed >= 0 && fix.speed <= MAX_SPEED
      && Math.abs(fix.speed - d / dt) < Math.max(2, (d / dt) * 0.5)) {
      spd = fix.speed;
    } else spd = d / dt;

    if (d === 0 && dt < 1 && Math.abs(fix.lat - last.lat) < 1e-7 && Math.abs(fix.lon - last.lon) < 1e-7) {
      return { ok: true, stored: false, reason: 'duplicate' };
    }

    if (!pauseOn) {
      track.auto = false;
      track.slowSince = null;
      track.fastSince = null;
    } else if (spd <= enter) {
      track.fastSince = null;
      if (!track.auto) {
        if (track.slowSince == null) track.slowSince = fix.t;
        else if (fix.t - track.slowSince >= ENTER_MS) track.auto = true;
      }
    } else if (spd >= exit) {
      track.slowSince = null;
      if (track.auto) {
        if (track.fastSince == null) track.fastSince = fix.t;
        else if (fix.t - track.fastSince >= EXIT_MS) track.auto = false;
      }
    } else {
      track.slowSince = null;
      track.fastSince = null;
    }

    if (spd >= enter) track.mov += dt * 1000;
    if (d > 0) track.dist += d;
    track.v = spd === 0 ? track.v * 0.45 : track.v * 0.6 + spd * 0.4;
    if (spd > track.max) track.max = spd;
    if (spd > track.lap.max) track.lap.max = spd;

    const store = d > 0 || fix.t - last.t >= 5000;
    if (store) pushPoint(track, fix, spd, null);
    else bumpEle(track, fix);

    let lap = null;
    if (lapM >= 200 && track.dist - track.lap.d >= lapM) lap = closeLap(track, elapsedMs, 1);
    return { ok: true, stored: store, lap: lap };
  }

  function replay(segments, cfg) {
    const track = freshTrack();
    (segments || []).forEach(function (seg, si) {
      if (si > 0) track.gap = true;
      seg.forEach(function (fix) { applyFix(track, fix, cfg); });
    });
    return track;
  }

  function fastest(pts, distM) {
    if (!pts || pts.length < 2 || !(distM > 0)) return null;
    let best = null, j = 0;
    for (let i = 0; i < pts.length; i++) {
      if (j < i) j = i;
      while (j < pts.length && pts[j].d - pts[i].d < distM) j++;
      if (j >= pts.length) break;
      let broken = false;
      for (let k = i + 1; k <= j; k++) if (pts[k].brk) { broken = true; break; }
      if (broken) continue;
      const t = pts[j].t - pts[i].t;
      if (t > 0 && (best == null || t < best)) best = t;
    }
    return best;
  }

  function pointsIn(chunk) {
    const pts = [];
    const re = /<trkpt\b([^>]*)>([\s\S]*?)<\/trkpt>|<rtept\b([^>]*)>([\s\S]*?)<\/rtept>/gi;
    let m;
    while ((m = re.exec(chunk))) {
      const attrs = m[1] || m[3];
      const body = m[2] || m[4] || '';
      const latM = /lat="([^"]+)"/.exec(attrs);
      const lonM = /lon="([^"]+)"/.exec(attrs);
      const lat = latM ? Number(latM[1]) : NaN;
      const lon = lonM ? Number(lonM[1]) : NaN;
      const eleM = /<ele>([^<]+)<\/ele>/i.exec(body);
      const timeM = /<time>([^<]+)<\/time>/i.exec(body);
      const hrM = /<(?:[\w-]+:)?hr>([^<]+)<\/(?:[\w-]+:)?hr>/i.exec(body);
      const t = timeM ? Date.parse(timeM[1]) : NaN;
      if (!Number.isFinite(lat) || !Number.isFinite(lon) || !Number.isFinite(t)) continue;
      const p = { t: t, lat: lat, lon: lon, acc: null };
      if (eleM && Number.isFinite(Number(eleM[1]))) p.alt = Number(eleM[1]);
      if (hrM && Number.isFinite(Number(hrM[1]))) p.hr = Number(hrM[1]);
      pts.push(p);
    }
    return pts;
  }

  function parseGpx(xml) {
    const segments = [];
    const segRe = /<trkseg\b[^>]*>([\s\S]*?)<\/trkseg>/gi;
    let m, found = false;
    while ((m = segRe.exec(xml))) {
      found = true;
      const pts = pointsIn(m[1]);
      if (pts.length) segments.push(pts);
    }
    if (!found) {
      const pts = pointsIn(xml);
      if (pts.length) segments.push(pts);
    }
    return { segments: segments };
  }

  function xmlEsc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  function pointXml(p) {
    let inner = '';
    if (p.alt != null && Number.isFinite(p.alt)) inner += '<ele>' + p.alt.toFixed(1) + '</ele>';
    inner += '<time>' + new Date(p.t).toISOString() + '</time>';
    if (p.hr != null) {
      inner += '<extensions><gpxtpx:TrackPointExtension><gpxtpx:hr>'
        + Math.round(p.hr) + '</gpxtpx:hr></gpxtpx:TrackPointExtension></extensions>';
    }
    return '<trkpt lat="' + p.lat + '" lon="' + p.lon + '">' + inner + '</trkpt>';
  }

  function toGpx(ride) {
    const body = segments(ride.pts).map(function (seg) {
      return '<trkseg>' + seg.map(pointXml).join('') + '</trkseg>';
    }).join('');
    const name = xmlEsc(ride.name || new Date(ride.start).toISOString());
    return '<?xml version="1.0" encoding="UTF-8"?>'
      + '<gpx version="1.1" creator="VELOCITY" xmlns="http://www.topografix.com/GPX/1/1"'
      + ' xmlns:gpxtpx="http://www.garmin.com/xmlschemas/TrackPointExtension/v1">'
      + '<trk><name>' + name + '</name>' + body + '</trk></gpx>';
  }

  function parseBackup(text) {
    const j = JSON.parse(text);
    const rides = [], routes = [];
    let settings = null, skipped = 0;
    function takeRides(list) {
      (list || []).forEach(function (r) { if (validStoredRide(r)) rides.push(r); else skipped++; });
    }
    function takeRoutes(list) {
      (list || []).forEach(function (r) { if (validRoute(r)) routes.push(r); else skipped++; });
    }
    if (Array.isArray(j)) takeRides(j);
    else if (j && typeof j === 'object') {
      takeRides(j.rides);
      takeRoutes(j.routes);
      if (j.settings && typeof j.settings === 'object') settings = j.settings;
    } else throw new Error('Unrecognized file');
    return { rides: rides, routes: routes, settings: settings, skipped: skipped };
  }

  function backupPayload(rides, routes, settings) {
    return JSON.stringify({ velocity: 1, rides: rides || [], routes: routes || [], settings: settings || {} });
  }

  function normalizeActive(a) {
    if (!a || typeof a !== 'object' || !Number.isFinite(a.start)) return null;
    if (a.status !== 'rec' && a.status !== 'pause') return null;
    const src = a.track && Array.isArray(a.track.pts) ? a.track : a;
    if (!Array.isArray(src.pts)) return null;
    const pts = src.pts.filter(validPoint);
    const legacy = src === a;
    return {
      id: typeof a.id === 'string' ? a.id : '',
      status: a.status,
      start: a.start,
      pauseAt: Number.isFinite(a.pauseAt) ? a.pauseAt : (pts.length ? pts[pts.length - 1].t : a.start),
      paused: num(a.paused),
      notes: typeof a.notes === 'string' ? a.notes : '',
      plan: a.plan && validRoute(a.plan) ? a.plan : null,
      track: {
        pts: pts,
        dist: num(src.dist),
        mov: num(src.mov),
        max: num(src.max),
        gain: num(src.gain),
        loss: num(src.loss),
        v: num(src.v),
        ele: Number.isFinite(src.ele) ? src.ele : null,
        ref: Number.isFinite(src.ref) ? src.ref : null,
        gap: true,
        auto: !legacy && !!src.auto,
        slowSince: !legacy && Number.isFinite(src.slowSince) ? src.slowSince : null,
        fastSince: !legacy && Number.isFinite(src.fastSince) ? src.fastSince : null,
        laps: Array.isArray(src.laps) ? src.laps : [],
        lap: src.lap && Number.isFinite(src.lap.d) ? {
          d: num(src.lap.d), mov: num(src.lap.mov), el: num(src.lap.el), max: num(src.lap.max)
        } : {
          d: num(a.ls && a.ls.d),
          mov: num(a.ls && a.ls.mov),
          el: num(a.ls && a.ls.el),
          max: num(a.lapMax)
        }
      }
    };
  }

  return {
    haversine: haversine, freshTrack: freshTrack, validPoint: validPoint,
    validStoredRide: validStoredRide, validRoute: validRoute,
    distToPolyline: distToPolyline, routeRemaining: routeRemaining, pathLength: pathLength,
    segments: segments, closeLap: closeLap, applyFix: applyFix, replay: replay, fastest: fastest,
    parseGpx: parseGpx, toGpx: toGpx, parseBackup: parseBackup, backupPayload: backupPayload,
    normalizeActive: normalizeActive, MAX_SPEED: MAX_SPEED, GAP_S: GAP_S
  };
});
