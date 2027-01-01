// Sirius request script: auto quality (default 1080), manual override
// respected. Borrowed from your98k/Rule-Hub autoHd (group-shared,
// credit in README). Device evidence 2027-01-02: non-sticky initial
// preference only (16=maxHeight, 26=1, 30=0 on initplayback) is a
// CAP, not a floor -- ABR still picked 720p. So Sirius now sets the
// sticky manual-selection field set your98k uses (13=0, 14=2,
// 16=height, 21=height, 26=3, 30=0) on initplayback (OnesieRequest
// field 2 = ClientAbrState) and on videoplayback segment requests
// (field 1 = ClientAbrState), EXCEPT when the incoming state already
// carries a sticky selection (26=3) for a different height: that is
// the user manually picking a quality, so it passes through untouched
// and is remembered per video id, never forced again for that video.
// autoQuality argument: height number (1080 default) or "off".
// enhancedAudio argument (default true): set ClientAbrState
// minAudioQuality (field 24) and maxAudioQuality (field 25) to
// AudioQuality HIGH (30; enum ULTRALOW=5 LOW=10 MEDIUM=20 HIGH=30,
// LuanRT/googlevideo client_abr_state.proto). Device capture
// 2027-01-02: Android sends neither field and the player response
// offers only MEDIUM audio (itag 140/251, ~128-140kbps); the 256kbps
// formats (itag 141/774) are Premium-entitled server-side, so this
// only asks SABR for HIGH -- whether the server honours it for a
// non-Premium account is unverified on device. Independent of
// autoQuality/manual video quality. Fail-open: parse error -> $done({}).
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
  function args() {
    try {
      if (typeof $argument === 'string' && $argument.indexOf('{{{') === -1) {
        var a = JSON.parse($argument);
        if (a && typeof a === 'object') return a;
      } else if (typeof $argument === 'object' && $argument) {
        return $argument;
      }
    } catch (e) {}
    return {};
  }
  try {
    var arg = args();
    var quality = arg.autoQuality !== undefined ? arg.autoQuality : 1080;
    var height = typeof quality === 'number' ? quality
      : parseInt(String(quality), 10);
    if (!height || height <= 0 || height > 4320) height = 0;
    var enhancedAudio = !(arg.enhancedAudio === false ||
      arg.enhancedAudio === 'false' || arg.enhancedAudio === 0 ||
      arg.enhancedAudio === 'off');
    if (!height && !enhancedAudio) return $done({});
    var url = ($request && $request.url) || '';
    var isInit = /\/initplayback(\?|$)/.test(url);
    var isSeg = /\/videoplayback(\?|$)/.test(url);
    if (!isInit && !isSeg) return $done({});
    if ($request.method === 'GET' || $request.method === 'HEAD')
      return $done({});
    var raw = $request.bodyBytes != null ? $request.bodyBytes : $request.body;
    if (!raw || typeof raw === 'string' || !raw.length) return $done({});
    var bytes = raw instanceof Uint8Array ? raw
      : new Uint8Array(raw.buffer || raw, raw.byteOffset || 0,
          raw.byteLength != null ? raw.byteLength : raw.length);
    var fields = parse(bytes);
    if (!fields) return $done({});
    // ClientAbrState: field 2 in OnesieRequest (initplayback),
    // field 1 in segment requests (videoplayback).
    var stateNum = isInit ? 2 : 1;
    var states = fields.filter(function (f) {
      return f.num === stateNum && f.wire === 2;
    });
    if (states.length !== 1) return $done({});
    var stateFields = parse(states[0].payload);
    if (!stateFields) return $done({});
    function getVar(num) {
      for (var i = 0; i < stateFields.length; i++)
        if (stateFields[i].num === num && stateFields[i].wire === 0)
          return stateFields[i].value;
      return undefined;
    }
    var idMatch = /[?&]id=([^&]+)/.exec(url);
    var videoId = idMatch ? decodeURIComponent(idMatch[1]) : '';
    var manual = {};
    try {
      manual = JSON.parse($persistentStore.read('siriusManualQuality') || '{}') || {};
    } catch (e) { manual = {}; }
    var forceVideo = !!height && !(videoId && manual[videoId]);
    // Incoming sticky selection for another height = user picked it
    // manually. Respect it now and for the rest of this video.
    if (forceVideo && getVar(26) === 3 && getVar(21) !== undefined &&
        getVar(21) !== height) {
      if (videoId) {
        manual[videoId] = getVar(21);
        var keys = Object.keys(manual);
        while (keys.length > 20) delete manual[keys.shift()];
        try {
          $persistentStore.write(JSON.stringify(manual),
            'siriusManualQuality');
        } catch (e) {}
      }
      forceVideo = false;
    }
    var changed = false;
    if (forceVideo) {
      changed = setVar(stateFields, 13, 0) || changed;
      changed = setVar(stateFields, 14, 2) || changed;
      changed = setVar(stateFields, 16, height) || changed;
      changed = setVar(stateFields, 21, height) || changed;
      changed = setVar(stateFields, 26, 3) || changed;
      changed = setVar(stateFields, 30, 0) || changed;
    }
    if (enhancedAudio) {
      changed = setVar(stateFields, 24, 30) || changed;
      changed = setVar(stateFields, 25, 30) || changed;
    }
    if (!changed) return $done({});
    states[0].payload = encode(stateFields);
    $done({ body: encode(fields) });
  } catch (e) {
    try { $done({}); } catch (e2) {}
  }
})();
