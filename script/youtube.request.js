// Sirius request script: auto initial quality (default 1080).
// Borrowed from your98k/Rule-Hub autoHd (group-shared, credit in
// README), deliberately weakened: your98k rewrites EVERY
// videoplayback request (sticky manual-selection fields 13/14/21/26=3),
// which locks quality and overrides manual selection. Sirius touches
// only the initial initplayback request (OnesieRequest field 2 =
// ClientAbrState), setting the non-sticky initial preference
// (16=maxHeight, 26=1, 30=0). All later videoplayback requests pass
// through untouched, so manual quality selection afterwards works
// exactly as stock. autoQuality argument: height number (1080
// default) or "off". Fail-open: any parse problem -> $done({}).
(function () {
  function readVarint(b, pos) {
    var result = 0, shift = 0;
    while (pos < b.length) {
      var byte = b[pos++];
      result += (byte & 0x7f) * Math.pow(2, shift);
      if (!(byte & 0x80)) return [result, pos];
      shift += 7;
      if (shift > 63) return null;
    }
    return null;
  }
  function parse(b) {
    var fields = [], pos = 0;
    while (pos < b.length) {
      var start = pos;
      var tag = readVarint(b, pos);
      if (!tag) return null;
      pos = tag[1];
      var num = Math.floor(tag[0] / 8), wire = tag[0] % 8;
      if (num <= 0 || num > 536870911) return null;
      if (wire === 0) {
        var v = readVarint(b, pos);
        if (!v) return null;
        fields.push({ num: num, wire: wire, value: v[0],
          raw: b.subarray(start, v[1]) });
        pos = v[1];
      } else if (wire === 1 || wire === 5) {
        pos += wire === 1 ? 8 : 4;
        if (pos > b.length) return null;
        fields.push({ num: num, wire: wire, raw: b.subarray(start, pos) });
      } else if (wire === 2) {
        var len = readVarint(b, pos);
        if (!len || len[1] + len[0] > b.length) return null;
        fields.push({ num: num, wire: wire,
          payload: b.subarray(len[1], len[1] + len[0]) });
        pos = len[1] + len[0];
      } else return null;
    }
    return pos === b.length ? fields : null;
  }
  function varintBytes(v) {
    var out = [];
    do {
      var byte = v % 128;
      v = Math.floor(v / 128);
      if (v > 0) byte |= 0x80;
      out.push(byte);
    } while (v > 0);
    return out;
  }
  function encode(fields) {
    var parts = [], total = 0;
    fields.forEach(function (f) {
      var part;
      if (f.wire !== 2) part = f.raw;
      else {
        var head = varintBytes(f.num * 8 + 2).concat(varintBytes(f.payload.length));
        part = new Uint8Array(head.length + f.payload.length);
        part.set(head, 0);
        part.set(f.payload, head.length);
      }
      parts.push(part);
      total += part.length;
    });
    var out = new Uint8Array(total), pos = 0;
    parts.forEach(function (p) { out.set(p, pos); pos += p.length; });
    return out;
  }
  function varFld(num, v) {
    return { num: num, wire: 0, value: v,
      raw: new Uint8Array(varintBytes(num * 8).concat(varintBytes(v))) };
  }
  function setVar(fields, num, value) {
    for (var i = 0; i < fields.length; i++) {
      if (fields[i].num === num && fields[i].wire === 0) {
        if (fields[i].value === value) return false;
        fields[i] = varFld(num, value);
        return true;
      }
    }
    fields.push(varFld(num, value));
    return true;
  }
  function autoQuality() {
    try {
      if (typeof $argument === 'string' && $argument.indexOf('{{{') === -1) {
        var a = JSON.parse($argument);
        if (a && a.autoQuality !== undefined) return a.autoQuality;
      } else if (typeof $argument === 'object' && $argument &&
                 $argument.autoQuality !== undefined) {
        return $argument.autoQuality;
      }
    } catch (e) {}
    return 1080;
  }
  try {
    var quality = autoQuality();
    var height = typeof quality === 'number' ? quality
      : parseInt(String(quality), 10);
    if (!height || height <= 0 || height > 4320) return $done({});
    var url = ($request && $request.url) || '';
    // Initial request only. videoplayback (per-segment) is never
    // matched by the module pattern and never rewritten here, so a
    // later manual quality change is never overridden.
    if (!/\/initplayback(\?|$)/.test(url)) return $done({});
    if ($request.method === 'GET' || $request.method === 'HEAD')
      return $done({});
    var raw = $request.bodyBytes != null ? $request.bodyBytes : $request.body;
    if (!raw || typeof raw === 'string' || !raw.length) return $done({});
    var bytes = raw instanceof Uint8Array ? raw
      : new Uint8Array(raw.buffer || raw, raw.byteOffset || 0,
          raw.byteLength != null ? raw.byteLength : raw.length);
    var fields = parse(bytes);
    if (!fields) return $done({});
    var states = fields.filter(function (f) {
      return f.num === 2 && f.wire === 2;
    });
    if (states.length !== 1) return $done({});
    var stateFields = parse(states[0].payload);
    if (!stateFields) return $done({});
    var changed = false;
    changed = setVar(stateFields, 16, height) || changed;
    changed = setVar(stateFields, 26, 1) || changed;
    changed = setVar(stateFields, 30, 0) || changed;
    if (!changed) return $done({});
    states[0].payload = encode(stateFields);
    $done({ body: encode(fields) });
  } catch (e) {
    try { $done({}); } catch (e2) {}
  }
})();
