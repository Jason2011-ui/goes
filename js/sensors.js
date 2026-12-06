(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.VSens = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  function parseHr(view) {
    if (!view || view.byteLength < 2) return null;
    const flags = view.getUint8(0);
    const hr = flags & 1 ? (view.byteLength >= 3 ? view.getUint16(1, true) : NaN) : view.getUint8(1);
    return hr > 0 && hr < 250 ? hr : null;
  }

  function parsePower(view) {
    if (!view || view.byteLength < 4) return null;
    const w = view.getInt16(2, true);
    return w >= 0 && w < 3000 ? w : null;
  }

  function parseCsc(view) {
    if (!view || view.byteLength < 1) return null;
    const flags = view.getUint8(0);
    let o = 1;
    const out = {};
    if (flags & 1) {
      if (view.byteLength < o + 6) return null;
      out.wheelRevs = view.getUint32(o, true); o += 4;
      out.wheelTime = view.getUint16(o, true); o += 2;
    }
    if (flags & 2) {
      if (view.byteLength < o + 4) return null;
      out.crankRevs = view.getUint16(o, true); o += 2;
      out.crankTime = view.getUint16(o, true);
    }
    return out;
  }

  function wrapDelta(now, prev, mod) {
    return (now - prev + mod) % mod;
  }

  function cadenceRpm(prev, cur) {
    if (!prev || !cur || cur.crankRevs == null || prev.crankRevs == null) return null;
    const dRevs = wrapDelta(cur.crankRevs, prev.crankRevs, 65536);
    const dT = wrapDelta(cur.crankTime, prev.crankTime, 65536);
    if (dT === 0 || dRevs === 0) return null;
    const rpm = dRevs / (dT / 1024) * 60;
    return rpm > 0 && rpm < 250 ? rpm : null;
  }

  function wheelMps(prev, cur, circM) {
    if (!prev || !cur || cur.wheelRevs == null || prev.wheelRevs == null) return null;
    if (!(circM > 0)) return null;
    const dRevs = wrapDelta(cur.wheelRevs, prev.wheelRevs, 4294967296);
    const dT = wrapDelta(cur.wheelTime, prev.wheelTime, 65536);
    if (dT === 0 || dRevs === 0) return null;
    const mps = (dRevs * circM) / (dT / 1024);
    return mps >= 0 && mps <= 40 ? mps : null;
  }

  return {
    parseHr: parseHr, parsePower: parsePower, parseCsc: parseCsc,
    cadenceRpm: cadenceRpm, wheelMps: wheelMps
  };
});
