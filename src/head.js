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
  // --- External subtitle translation (no YouTube tlang: 429-prone) ---
  // Maasea injects @Enhance track as baseUrl + &xlang=<target> (sync script
  // patches upstream &tlang= to &xlang=). YouTube ignores xlang and returns
  // the original timedtext; we translate it here via external APIs.
  var __ttUrl = (typeof $request !== 'undefined' && $request && $request.url) || '';
  var __ttMatch = /\/api\/timedtext\?/.test(__ttUrl) &&
    __ttUrl.match(/[?&]xlang=([^&]+)/);
  function __param(name) {
    var m = __ttUrl.match(new RegExp('[?&]' + name + '=([^&]+)'));
    return m ? decodeURIComponent(m[1]) : '';
  }
  function __decodeBody() {
    var raw = $response.bodyBytes != null ? $response.bodyBytes : $response.body;
    if (typeof raw === 'string') return raw;
    var bytes = __toBytes(raw);
    return bytes ? new TextDecoder().decode(new Uint8Array(bytes)) : '';
  }
  function __unescapeXml(t) {
    return t.replace(/<[^>]+>/g, '')
      .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
      .replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
  }
  function __escapeXml(t) {
    return t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }
  // Parse srv3 (<p ...>inner</p>) or json3 events into cue texts.
  function __parseCues(body) {
    if (body.indexOf('"events"') !== -1) {
      try {
        var data = JSON.parse(body), cues = [];
        (data.events || []).forEach(function (ev, i) {
          if (!ev.segs) return;
          var text = ev.segs.map(function (sg) { return sg.utf8 || ''; }).join('').trim();
          if (text) cues.push({ idx: i, text: text });
        });
        return { kind: 'json3', data: data, cues: cues };
      } catch (e) { return null; }
    }
    var cues = [], re = /<p(\s[^>]*)?>([\s\S]*?)<\/p>/g, m;
    while ((m = re.exec(body))) {
      var text = __unescapeXml(m[2]);
      if (text) cues.push({ attrs: m[1] || '', text: text });
    }
    return cues.length ? { kind: 'srv3', cues: cues } : null;
  }
  function __rebuild(parsed, translated) {
    if (parsed.kind === 'json3') {
      parsed.cues.forEach(function (cue, i) {
        parsed.data.events[cue.idx].segs = [{ utf8: translated[i] }];
      });
      return JSON.stringify(parsed.data);
    }
    var head = '<?xml version="1.0" encoding="utf-8" ?>' +
      '<timedtext format="3"><body>';
    var parts = parsed.cues.map(function (cue, i) {
      return '<p' + cue.attrs + '>' + __escapeXml(translated[i]) + '</p>';
    });
    return head + parts.join('') + '</body></timedtext>';
  }
  function __httpPost(url, headers, body, cb) {
    try {
      $httpClient.post({ url: url, headers: headers, body: body, timeout: 20 },
        function (err, resp, data) {
          if (err || !resp || resp.status !== 200) return cb(null);
          cb(typeof data === 'string' ? data
            : new TextDecoder().decode(new Uint8Array(__toBytes(data) || [])));
        });
    } catch (e) { cb(null); }
  }
  // Primary: Caiyun (works from datacenter IPs, batch array, ~4k chars/req).
  function __caiyun(lines, src, cb) {
    var type = (src && src !== 'zh-Hans' && src !== 'zh-Hant')
      ? src.split('-')[0] + '2zh' : 'auto2zh';
    __httpPost('https://api.interpreter.caiyunai.com/v1/translator',
      { 'Content-Type': 'application/json',
        'x-authorization': 'token 3975l6lr5pcbvidl6jl2' },
      JSON.stringify({ source: lines, trans_type: type,
        request_id: 'sirius', detect: type === 'auto2zh' }),
      function (data) {
        try {
          var r = JSON.parse(data);
          if (r.rc === 0 && Array.isArray(r.target) &&
              r.target.length === lines.length) return cb(r.target);
        } catch (e) {}
        cb(null);
      });
  }
  // Second fallback: Volcengine (no key, newline batch, <=30 lines/req).
  function __volcengine(lines, src, cb) {
    var lang = src ? src.split('-')[0] : 'auto';
    var chunks = [];
    for (var i = 0; i < lines.length; i += 30) chunks.push(lines.slice(i, i + 30));
    var out = [], idx = 0;
    (function next() {
      if (idx >= chunks.length) return cb(out);
      var chunk = chunks[idx++];
      var text = chunk.map(function (l) { return l.replace(/\s*\n\s*/g, ' '); }).join('\n');
      __httpPost('https://translate.volcengine.com/crx/translate/v1/',
        { 'Content-Type': 'application/json' },
        JSON.stringify({ source_language: lang, target_language: 'zh', text: text }),
        function (data) {
          try {
            var r = JSON.parse(data);
            var parts = r && r.base_resp && r.base_resp.status_code === 0 &&
              typeof r.translation === 'string' ? r.translation.split('\n') : null;
            if (parts && parts.length === chunk.length) {
              out = out.concat(parts);
              return next();
            }
          } catch (e) {}
          cb(null);
        });
    })();
  }
  // Last fallback: Google gtx (DualSubs default; clean exits only, separator batch).
  function __gtx(lines, src, target, cb) {
    var tl = target === 'zh-Hans' ? 'zh-CN' : target;
    var url = 'https://translate.googleapis.com/translate_a/single' +
      '?client=gtx&sl=' + encodeURIComponent(src || 'auto') +
      '&tl=' + encodeURIComponent(tl) + '&dt=t&q=' +
      encodeURIComponent(lines.join('\n@@@\n'));
    try {
      $httpClient.get({ url: url, timeout: 20 }, function (err, resp, data) {
        if (err || !resp || resp.status !== 200) return cb(null);
        try {
          var text = (typeof data === 'string' ? data
            : new TextDecoder().decode(new Uint8Array(__toBytes(data) || [])));
          var joined = JSON.parse(text)[0].map(function (x) { return x[0]; }).join('');
          var out = joined.split(/\s*@@@\s*/);
          if (out.length === lines.length) return cb(out);
        } catch (e) {}
        cb(null);
      });
    } catch (e) { cb(null); }
  }
  function __translateBatch(lines, src, target, cb) {
    if (target.indexOf('zh') === 0) {
      __caiyun(lines, src, function (out) {
        if (out) return cb(out);
        __volcengine(lines, src, function (out2) {
          if (out2) return cb(out2);
          __gtx(lines, src, target, cb);
        });
      });
    } else {
      __gtx(lines, src, target, cb);
    }
  }
  function __translateTimedtext() {
    var target = decodeURIComponent(__ttMatch[1]);
    var src = __param('lang');
    var body = __decodeBody();
    var parsed = body && __parseCues(body);
    if (!parsed) return __realDone({});
    // Dedupe identical cue texts; batch by ~3500 chars; max 8 parallel.
    var uniq = [], seen = {};
    parsed.cues.forEach(function (cue) {
      if (!(cue.text in seen)) { seen[cue.text] = uniq.length; uniq.push(cue.text); }
    });
    var batches = [], cur = [], curLen = 0;
    uniq.forEach(function (line) {
      if (cur.length && curLen + line.length > 3500) {
        batches.push(cur); cur = []; curLen = 0;
      }
      cur.push(line); curLen += line.length + 1;
    });
    if (cur.length) batches.push(cur);
    var results = new Array(batches.length), pending = batches.length;
    var next = 0, running = 0, doneAll = false;
    var guard = setTimeout(function () { finish(); }, 50000);
    function finish() {
      if (doneAll) return;
      doneAll = true;
      clearTimeout(guard);
      var map = {}, pos = 0;
      batches.forEach(function (batch, bi) {
        batch.forEach(function (line, li) {
          map[line] = (results[bi] && results[bi][li]) || line;
          pos++;
        });
      });
      var translated = parsed.cues.map(function (cue) { return map[cue.text]; });
      __realDone({ body: __rebuild(parsed, translated) });
    }
    function pump() {
      while (running < 8 && next < batches.length) {
        (function (bi) {
          running++;
          __translateBatch(batches[bi], src, target, function (out) {
            results[bi] = out;
            running--;
            if (--pending === 0) finish(); else pump();
          });
        })(next++);
      }
    }
    if (!batches.length) return __realDone({});
    pump();
  }
  // --- Comment click-to-translate -> Chinese ---
  // Official button returns English text at protobuf path
  // 777/1/1/3/40/10/1 (verified live captures 2027-01-01, 6 samples).
  // Sibling 777/1/1/1 is an opaque token, /2 varint, /4 unknown: untouched.
  // Only act when response metadata says PerformTranslate, so like/dislike
  // etc. perform_comment_action responses pass through byte-identical.
  var __commentMatch = /\/youtubei\/v1\/comment\/perform_comment_action(\?|$)/.test(__ttUrl);
  var __asyncPending = false;
  function __commentRuns(bytes, translated) {
    // translated=null: collect run texts. Else rebuild consuming queue.
    var queue = translated ? translated.slice() : null;
    var collected = [];
    function walk(buf, path) {
      var fields = parse(buf);
      if (!fields) return null;
      var changed = false;
      for (var i = 0; i < fields.length; i++) {
        var f = fields[i];
        if (f.wire !== 2) continue;
        var next = path.concat(f.num);
        var key = next.join('/');
        if (key === '777/1/1/3/40/10/1') {
          var text;
          try { text = new TextDecoder().decode(new Uint8Array(f.payload)); }
          catch (e) { return null; }
          if (!text || !/[A-Za-z]/.test(text)) continue;
          if (queue) {
            if (!queue.length) return null;
            f.payload = Array.prototype.slice.call(
              new TextEncoder().encode(queue.shift()));
            changed = true;
          } else collected.push(text);
        } else if ('777/1/1/3/40/10'.indexOf(key) === 0 &&
                   '777/1/1/3/40/10'.length >= key.length &&
                   ('777/1/1/3/40/10' === key ||
                    '777/1/1/3/40/10'.charAt(key.length) === '/')) {
          // Only descend along the verified path prefix.
          if (key.split('/').length <= 6) {
            var out = walk(f.payload, next);
            if (out === null) return null;
            if (out !== f.payload) { f.payload = out; changed = true; }
          }
        }
      }
      return changed ? encode(fields) : buf;
    }
    var result = walk(bytes, []);
    if (result === null) return null;
    if (queue) return queue.length ? null : result;
    return collected;
  }
  function __translateComment() {
    var raw = $response.bodyBytes != null ? $response.bodyBytes : $response.body;
    var bytes = __toBytes(raw);
    if (!bytes) return __realDone({});
    var marker = 'PerformTranslate';
    var hasMarker = false;
    outer: for (var i = 0; i + marker.length <= bytes.length; i++) {
      for (var j = 0; j < marker.length; j++) {
        if (bytes[i + j] !== marker.charCodeAt(j)) continue outer;
      }
      hasMarker = true; break;
    }
    if (!hasMarker) return __realDone({});
    var runs = __commentRuns(bytes, null);
    if (!runs || !runs.length) return __realDone({});
    // Translate line by line to preserve comment line breaks.
    var lines = [], shape = [];
    runs.forEach(function (run) {
      var parts = run.split('\n');
      shape.push(parts.length);
      parts.forEach(function (p) { lines.push(p); });
    });
    var todo = lines.filter(function (l) { return /[A-Za-z]/.test(l); });
    if (!todo.length) return __realDone({});
    __asyncPending = true;
    var guard = setTimeout(function () { finish(null); }, 50000);
    function finish(out) {
      if (__finished) return;
      __finished = true;
      __asyncPending = false;
      clearTimeout(guard);
      if (!out || out.length !== todo.length) return __realDone({});
      var ti = 0;
      var doneLines = lines.map(function (l) {
        return /[A-Za-z]/.test(l) ? out[ti++] : l;
      });
      var doneRuns = [], off = 0;
      shape.forEach(function (n) {
        doneRuns.push(doneLines.slice(off, off + n).join('\n'));
        off += n;
      });
      var rebuilt = null;
      try { rebuilt = __commentRuns(bytes, doneRuns); } catch (e) {}
      if (!rebuilt || rebuilt === bytes) return __realDone({});
      __realDone({ body: new Uint8Array(__fixLabels(rebuilt)) });
    }
    // Chunk by ~3500 chars like subtitles; sequential is fine (one comment).
    var batches = [], cur = [], curLen = 0;
    todo.forEach(function (line) {
      if (cur.length && curLen + line.length > 3500) {
        batches.push(cur); cur = []; curLen = 0;
      }
      cur.push(line); curLen += line.length + 1;
    });
    if (cur.length) batches.push(cur);
    var results = [], bi = 0;
    (function nextBatch() {
      if (bi >= batches.length) return finish(results);
      __translateBatch(batches[bi], '', 'zh-Hans', function (out) {
        if (!out || out.length !== batches[bi].length) return finish(null);
        results = results.concat(out);
        bi++;
        nextBatch();
      });
    })();
  }
  // --- Fix misleading comment-translate labels ---
  // Official labels in next responses (verified live capture 2027-01-01):
  // button 777/1/1/3/40/9/2 = "翻译成英语", translated-state string
  // 777/1/1/3/43/3/5 = "查看原文（由 Google 翻译）". Our result is Chinese
  // via Caiyun chain, so relabel. Exact-match only, path-restricted,
  // length-rebuilt, fail-open. perform_comment_action carries no labels
  // (verified), but running the same pass there is a harmless no-op.
  var __labelTargets = {
    '777/1/1/3/40/9/2': { '翻译成英语': '翻译成中文' },
    '777/1/1/3/43/3/5': { '查看原文（由 Google 翻译）': '查看原文（由彩云翻译）' }
  };
  function __fixLabels(bytes) {
    try {
      var dec = new TextDecoder(), enc = new TextEncoder();
      var probe = dec.decode(new Uint8Array(bytes));
      if (probe.indexOf('翻译成英语') === -1 &&
          probe.indexOf('查看原文（由 Google 翻译）') === -1) return bytes;
      function walk(buf, path) {
        var fields = parse(buf);
        if (!fields) return null;
        var changed = false;
        for (var i = 0; i < fields.length; i++) {
          var f = fields[i];
          if (f.wire !== 2) continue;
          var next = path.concat(f.num), key = next.join('/');
          var map = __labelTargets[key];
          if (map) {
            var text = dec.decode(new Uint8Array(f.payload));
            if (map[text]) {
              f.payload = Array.prototype.slice.call(enc.encode(map[text]));
              changed = true;
            }
            continue;
          }
          var descend = false;
          for (var t in __labelTargets) {
            if (t.indexOf(key + '/') === 0) { descend = true; break; }
          }
          if (descend) {
            var out = walk(f.payload, next);
            if (out === null) return null;
            if (out !== f.payload) { f.payload = out; changed = true; }
          }
        }
        return changed ? encode(fields) : buf;
      }
      var result = walk(bytes, []);
      return result === null ? bytes : result;
    } catch (e) { return bytes; }
  }
  function __labelFixResult(result) {
    try {
      if (!/\/youtubei\/v1\/next(\?|$)/.test(__ttUrl)) return result;
      var raw = result && result.body != null ? result.body
        : ($response.bodyBytes != null ? $response.bodyBytes : $response.body);
      if (typeof raw === 'string') {
        if (raw.indexOf('翻译成英语') === -1 &&
            raw.indexOf('查看原文（由 Google 翻译）') === -1) return result;
        var nextS = {};
        if (result) for (var k in result) nextS[k] = result[k];
        nextS.body = raw.split('翻译成英语').join('翻译成中文')
          .split('查看原文（由 Google 翻译）').join('查看原文（由彩云翻译）');
        return nextS;
      }
      var bytes = __toBytes(raw);
      if (!bytes) return result;
      var out = __fixLabels(bytes);
      if (out === bytes) return result;
      var next = {};
      if (result) for (var k2 in result) next[k2] = result[k2];
      next.body = new Uint8Array(out);
      return next;
    } catch (e) { return result; }
  }
  if (__commentMatch) {
    globalThis.$done = function () {};
    try { __translateComment(); }
    catch (e) { console.log('yt comment translate error: ' + e); if (!__finished) __realDone({}); }
  } else if (__ttMatch) {
    // Swallow upstream $done; translation finishes the response.
    globalThis.$done = function () {};
    globalThis.__ytCombinedFallback = function () {};
    try { __translateTimedtext(); }
    catch (e) { console.log('yt translate error: ' + e); __realDone({}); }
  } else {
  globalThis.$done = function (result) {
    if (__finished) return;
    __finished = true;
    __realDone(__labelFixResult(__strip(result || {})));
  };
  }
  globalThis.__ytCombinedFallback = function (e) {
    if (__asyncPending) return;
    console.log('yt-combined Maasea error, strip-only fallback: ' + e);
    if (__finished) return;
    __finished = true;
    __realDone(__strip({}));
  };
})();
try {
