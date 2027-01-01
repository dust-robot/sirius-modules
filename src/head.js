// Combined: Maasea script + targeted sponsor strip for streaming_browse.
// Concord runs only first matching http-response script, so one file.
(function () {
  var __realDone = $done;
  var __finished = false;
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
  function writeVarint(out, value) {
    var v = value;
    do {
      var byte = v % 128;
      v = Math.floor(v / 128);
      if (v > 0) byte |= 0x80;
      out.push(byte);
    } while (v > 0);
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
        pos = v[1];
        fields.push({ num: num, wire: wire, raw: b.slice(start, pos) });
      } else if (wire === 1) {
        if (pos + 8 > b.length) return null;
        pos += 8;
        fields.push({ num: num, wire: wire, raw: b.slice(start, pos) });
      } else if (wire === 5) {
        if (pos + 4 > b.length) return null;
        pos += 4;
        fields.push({ num: num, wire: wire, raw: b.slice(start, pos) });
      } else if (wire === 2) {
        var len = readVarint(b, pos);
        if (!len) return null;
        pos = len[1];
        if (pos + len[0] > b.length) return null;
        var payload = b.slice(pos, pos + len[0]);
        pos += len[0];
        fields.push({ num: num, wire: wire, payload: payload });
      } else return null;
    }
    return pos === b.length ? fields : null;
  }
  function encode(fields) {
    var out = [];
    fields.forEach(function (f) {
      if (f.wire !== 2) { for (var i=0;i<f.raw.length;i++) out.push(f.raw[i]); return; }
      writeVarint(out, f.num * 8 + 2);
      writeVarint(out, f.payload.length);
      for (var j=0;j<f.payload.length;j++) out.push(f.payload[j]);
    });
    return out;
  }
  function isAd(payload) {
    var text = '';
    for (var i = 0; i < payload.length; i++) text += String.fromCharCode(payload[i]);
    return text.indexOf('pagead') !== -1 || text.indexOf('aclk') !== -1 ||
      text.indexOf('\xe8\xb5\x9e\xe5\x8a\xa9\xe5\x95\x86') !== -1;
  }
  // Recursively locate sectionListRenderer (ext 49399797) at any depth:
  // wrappers vary (f10 direct, or f9 -> 58173949 -> 58174010 -> f4).
  function process(buf, depth) {
    if (depth > 10 || buf.length === 0) return buf;
    var fields = parse(buf);
    if (!fields) return buf;
    var changed = false;
    fields.forEach(function (f) {
      if (f.wire !== 2) return;
      if (f.num === 49399797) {
        var section = parse(f.payload);
        if (!section) return;
        var kept = section.filter(function (item) {
          var meta = {2:1,4:1,13:1,23:1,29:1,31:1,47:1,48:1};
          return !(item.wire === 2 && !meta[item.num] && isAd(item.payload));
        });
        if (kept.length !== section.length) {
          f.payload = encode(kept);
          changed = true;
        }
        return;
      }
      if (f.payload.length > 1000) {
        var out = process(f.payload, depth + 1);
        if (out !== f.payload) { f.payload = out; changed = true; }
      }
    });
    return changed ? encode(fields) : buf;
  }
  function strip(bytes) {
    return process(bytes, 0);
  }
  function __toBytes(raw) {
    if (!raw || raw.length === 0) return null;
    return Array.prototype.slice.call(
      raw instanceof ArrayBuffer ? new Uint8Array(raw) : raw);
  }
  function __strip(result) {
    try {
      var url = ($request && $request.url) || '';
      if (!/\/youtubei\/v1\/streaming_browse(\?|$)/.test(url)) return result;
      var raw = result && result.body != null ? result.body
        : ($response.bodyBytes != null ? $response.bodyBytes : $response.body);
      var bytes = __toBytes(raw);
      if (!bytes) return result;
      var out = strip(bytes);
      if (out === bytes) return result;
      var next = {};
      if (result) for (var k in result) next[k] = result[k];
      next.body = new Uint8Array(out);
      return next;
    } catch (e) {
      console.log('yt strip error: ' + e);
      return result;
    }
  }
  globalThis.$done = function (result) {
    if (__finished) return;
    __finished = true;
    __realDone(__strip(result || {}));
  };
  globalThis.__ytCombinedFallback = function (e) {
    console.log('yt-combined Maasea error, strip-only fallback: ' + e);
    if (__finished) return;
    __finished = true;
    __realDone(__strip({}));
  };
})();
try {
