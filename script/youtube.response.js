// Sirius head: runs before Maasea upstream in one combined script
// (Concord runs only the first matching http-response script).
// Features: home sponsor-ad strip (streaming_browse), external-API
// subtitle translation (timedtext xlang) + default caption track
// (player/get_watch), comment click-to-translate + label fix +
// translate-button injection for buttonless comments (next /
// perform_comment_action), upstream update-notice suppression.
// Every path fail-open; exactly one $done per response (__doneOnce).
(function () {
  var __realDone = $done;
  var __finished = false;
  var __asyncPending = false;
  // Single exit point: async translation (timedtext/comment) finishes
  // after upstream code has run, and upstream may throw synchronously
  // into the tail fallback meanwhile. __asyncPending makes the fallback
  // stand down; __doneOnce guarantees the response ends exactly once
  // whichever path (translation, early return, catch, fallback) wins.
  function __doneOnce(result) {
    if (__finished) return;
    __finished = true;
    __asyncPending = false;
    __realDone(result);
  }
  // Drop upstream "script needs update" notice for endpoints it does not
  // recognize (perform_comment_action etc.); pass other notifications.
  try {
    if (typeof $notification !== 'undefined' && $notification.post) {
      var __realPost = $notification.post.bind($notification);
      $notification.post = function (title, subtitle, body, opts) {
        var text = [title, subtitle, body].join(' ');
        if (text.indexOf('脚本需要更新') >= 0) return;
        return __realPost(title, subtitle, body, opts);
      };
    }
  } catch (e) {}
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
  // Zero-copy field scan: payload/raw are subarray views, never copies.
  // Plain JS arrays of byte numbers cost ~10x the bytes in QuickJS and
  // OOM-killed the script on 2.5MB get_watch responses (2027-01-01).
  function parse(b) {
    var fields = [], pos = 0;
    var view = function (s, e) {
      return b.subarray ? b.subarray(s, e) : b.slice(s, e);
    };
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
        fields.push({ num: num, wire: wire, raw: view(start, pos) });
      } else if (wire === 1) {
        if (pos + 8 > b.length) return null;
        pos += 8;
        fields.push({ num: num, wire: wire, raw: view(start, pos) });
      } else if (wire === 5) {
        if (pos + 4 > b.length) return null;
        pos += 4;
        fields.push({ num: num, wire: wire, raw: view(start, pos) });
      } else if (wire === 2) {
        var len = readVarint(b, pos);
        if (!len) return null;
        pos = len[1];
        if (pos + len[0] > b.length) return null;
        var payload = view(pos, pos + len[0]);
        pos += len[0];
        fields.push({ num: num, wire: wire, payload: payload });
      } else return null;
    }
    return pos === b.length ? fields : null;
  }
  function varintLen(v) {
    var n = 1;
    while (v >= 128) { v = Math.floor(v / 128); n++; }
    return n;
  }
  function encode(fields) {
    var total = 0;
    fields.forEach(function (f) {
      total += f.wire !== 2 ? f.raw.length
        : varintLen(f.num * 8 + 2) + varintLen(f.payload.length) +
          f.payload.length;
    });
    var out = new Uint8Array(total), pos = 0;
    var putVarint = function (v) {
      while (v >= 128) { out[pos++] = (v % 128) | 0x80; v = Math.floor(v / 128); }
      out[pos++] = v;
    };
    fields.forEach(function (f) {
      if (f.wire !== 2) { out.set(f.raw, pos); pos += f.raw.length; return; }
      putVarint(f.num * 8 + 2);
      putVarint(f.payload.length);
      out.set(f.payload, pos);
      pos += f.payload.length;
    });
    return out;
  }
  function __indexOfBytes(hay, needle, from) {
    var i = from || 0, last = hay.length - needle.length;
    while (i <= last) {
      i = hay.indexOf ? hay.indexOf(needle[0], i) : -1;
      if (i === -1 || i > last) return -1;
      var ok = true;
      for (var j = 1; j < needle.length; j++)
        if (hay[i + j] !== needle[j]) { ok = false; break; }
      if (ok) return i;
      i++;
    }
    return -1;
  }
  var __adMarkers = [
    [112, 97, 103, 101, 97, 100],              // pagead
    [97, 99, 108, 107],                        // aclk
    [232, 181, 158, 229, 138, 169, 229, 149, 134] // 赞助商
  ];
  function isAd(payload) {
    for (var i = 0; i < __adMarkers.length; i++)
      if (__indexOfBytes(payload, __adMarkers[i]) !== -1) return true;
    return false;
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
      // Only descend where a sectionListRenderer tag actually occurs.
      if (f.payload.length > 1000 &&
          __indexOfBytes(f.payload, [170, 255, 184, 188, 1]) !== -1) {
        var out = process(f.payload, depth + 1);
        if (out !== f.payload) { f.payload = out; changed = true; }
      }
    });
    return changed ? encode(fields) : buf;
  }
  function __toBytes(raw) {
    if (!raw || raw.length === 0 || typeof raw === 'string') return null;
    if (raw instanceof Uint8Array) return raw;
    if (raw instanceof ArrayBuffer) return new Uint8Array(raw);
    if (typeof ArrayBuffer !== 'undefined' && ArrayBuffer.isView(raw))
      return new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
    return Uint8Array.from(raw);
  }
  function __strip(result) {
    try {
      var url = ($request && $request.url) || '';
      if (!/\/youtubei\/v1\/streaming_browse(\?|$)/.test(url)) return result;
      var raw = result && result.body != null ? result.body
        : ($response.bodyBytes != null ? $response.bodyBytes : $response.body);
      var bytes = __toBytes(raw);
      if (!bytes || !isAd(bytes)) return result;
      var out = process(bytes, 0);
      if (out === bytes) return result;
      var next = {};
      if (result) for (var k in result) next[k] = result[k];
      next.body = out;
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
    return bytes ? new TextDecoder().decode(bytes) : '';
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
      $httpClient.post({ url: url, headers: headers, body: body, timeout: 12 },
        function (err, resp, data) {
          if (err || !resp || resp.status !== 200) return cb(null);
          cb(typeof data === 'string' ? data
            : new TextDecoder().decode(__toBytes(data) || new Uint8Array(0)));
        });
    } catch (e) { cb(null); }
  }
  // Second fallback: Caiyun (demo token, batch array, ~4k chars/req;
  // suspected rate-limiting 2027-01-01, hence not primary).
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
  // Primary: Volcengine (no key, newline batch, <=30 lines/req).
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
      $httpClient.get({ url: url, timeout: 12 }, function (err, resp, data) {
        if (err || !resp || resp.status !== 200) return cb(null);
        try {
          var text = (typeof data === 'string' ? data
            : new TextDecoder().decode(__toBytes(data) || new Uint8Array(0)));
          var joined = JSON.parse(text)[0].map(function (x) { return x[0]; }).join('');
          var out = joined.split(/\s*@@@\s*/);
          if (out.length === lines.length) return cb(out);
        } catch (e) {}
        cb(null);
      });
    } catch (e) { cb(null); }
  }
  // Split overlong lines into <=1000-char segments (sentence/space
  // boundary preferred) so one huge line cannot blow a whole batch
  // (Volcengine line limits / Caiyun 413). rebuild() rejoins segments,
  // restoring a space only where the original split consumed one.
  function __expandLines(lines) {
    var flat = [], meta = [];
    lines.forEach(function (line) {
      var segs = [], rest = line;
      while (rest.length > 1000) {
        var cut = -1;
        var window = rest.slice(0, 1000);
        var m = window.match(/[\s\S]*[.!?。！？;；]\s/);
        if (m && m[0].length > 200) cut = m[0].length;
        else {
          var sp = window.lastIndexOf(' ');
          cut = sp > 200 ? sp + 1 : 1000;
        }
        segs.push(rest.slice(0, cut));
        rest = rest.slice(cut);
      }
      segs.push(rest);
      meta.push(segs.map(function (seg, i) {
        flat.push(seg.trim());
        return /\s$/.test(seg) && i < segs.length - 1 ? ' ' : '';
      }));
    });
    return {
      flat: flat,
      rebuild: function (translated) {
        var pos = 0;
        return meta.map(function (seps) {
          var out = '';
          seps.forEach(function (sep, i) {
            out += (translated[pos] != null ? translated[pos] : flat[pos]) + sep;
            pos++;
          });
          return out;
        });
      }
    };
  }
  function __translateBatch(lines, src, target, cb) {
    if (target.indexOf('zh') === 0) {
      __volcengine(lines, src, function (out) {
        if (out) return cb(out);
        __caiyun(lines, src, function (out2) {
          if (out2) return cb(out2);
          __gtx(lines, src, target, cb);
        });
      });
    } else {
      __gtx(lines, src, target, cb);
    }
  }
  function __translateTimedtext() {
    __asyncPending = true;
    var target = decodeURIComponent(__ttMatch[1]);
    var src = __param('lang');
    var body = __decodeBody();
    var parsed = body && __parseCues(body);
    if (!parsed) return __doneOnce({});
    // Dedupe identical cue texts; batch by ~3500 chars; max 8 parallel.
    var uniq = [], seen = {};
    parsed.cues.forEach(function (cue) {
      if (!(cue.text in seen)) { seen[cue.text] = uniq.length; uniq.push(cue.text); }
    });
    var expanded = __expandLines(uniq);
    var batches = [], cur = [], curLen = 0;
    expanded.flat.forEach(function (line) {
      if (cur.length && curLen + line.length > 3500) {
        batches.push(cur); cur = []; curLen = 0;
      }
      cur.push(line); curLen += line.length + 1;
    });
    if (cur.length) batches.push(cur);
    var results = new Array(batches.length), pending = batches.length;
    var next = 0, running = 0, doneAll = false;
    var guard = setTimeout(function () { finish(); }, 45000);
    function finish() {
      if (doneAll) return;
      doneAll = true;
      clearTimeout(guard);
      var flatOut = [];
      batches.forEach(function (batch, bi) {
        batch.forEach(function (line, li) {
          flatOut.push((results[bi] && results[bi][li]) || line);
        });
      });
      var uniqOut = expanded.rebuild(flatOut);
      var map = {};
      uniq.forEach(function (line, i) { map[line] = uniqOut[i]; });
      var translated = parsed.cues.map(function (cue) { return map[cue.text]; });
      __doneOnce({ body: __rebuild(parsed, translated) });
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
    if (!batches.length) return __doneOnce({});
    pump();
  }
  // --- Comment click-to-translate -> Chinese ---
  // Official button returns English text at protobuf path
  // 777/1/1/3/40/10/1 (verified live captures 2027-01-01, 6 samples).
  // Sibling 777/1/1/1 is an opaque token, /2 varint, /4 unknown: untouched.
  // Only act when response metadata says PerformTranslate, so like/dislike
  // etc. perform_comment_action responses pass through byte-identical.
  var __commentMatch = /\/youtubei\/v1\/comment\/perform_comment_action(\?|$)/.test(__ttUrl);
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
          try { text = new TextDecoder().decode(f.payload); }
          catch (e) { return null; }
          if (!text || !/[A-Za-z]/.test(text)) continue;
          if (queue) {
            if (!queue.length) return null;
            f.payload = new TextEncoder().encode(queue.shift());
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
    __asyncPending = true;
    var raw = $response.bodyBytes != null ? $response.bodyBytes : $response.body;
    var bytes = __toBytes(raw);
    if (!bytes) return __doneOnce({});
    if (__indexOfBytes(bytes,
        [80, 101, 114, 102, 111, 114, 109, 84, 114, 97, 110, 115, 108,
         97, 116, 101]) === -1) return __doneOnce({});
    var runs = __commentRuns(bytes, null);
    if (!runs || !runs.length) return __doneOnce({});
    // Translate line by line to preserve comment line breaks.
    var lines = [], shape = [];
    runs.forEach(function (run) {
      var parts = run.split('\n');
      shape.push(parts.length);
      parts.forEach(function (p) { lines.push(p); });
    });
    var todo = lines.filter(function (l) { return /[A-Za-z]/.test(l); });
    if (!todo.length) return __doneOnce({});
    var guard = setTimeout(function () { finish(null); }, 45000);
    function finish(out) {
      if (__finished) return;
      clearTimeout(guard);
      if (!out || out.length !== expanded.flat.length) return __doneOnce({});
      out = expanded.rebuild(out);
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
      if (!rebuilt || rebuilt === bytes) return __doneOnce({});
      __doneOnce({ body: __fixLabels(rebuilt) });
    }
    // Chunk by ~3500 chars like subtitles; sequential is fine (one comment).
    var expanded = __expandLines(todo);
    var batches = [], cur = [], curLen = 0;
    expanded.flat.forEach(function (line) {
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
  // via Volcengine-first chain, so relabel. Exact-match only, path-restricted,
  // length-rebuilt, fail-open. perform_comment_action carries no labels
  // (verified), but running the same pass there is a harmless no-op.
  var __labelTargets = {
    '777/1/1/3/40/9/2': { '翻译成英语': '翻译成中文' },
    '777/1/1/3/43/3/5': { '查看原文（由 Google 翻译）': '查看原文' }
  };
  function __fixLabels(bytes) {
    try {
      var dec = new TextDecoder(), enc = new TextEncoder();
      // Byte probe instead of decoding the whole (up to ~1MB) body.
      if (__indexOfBytes(bytes,
            [231, 191, 187, 232, 175, 145, 230, 136, 144, 232, 139, 177,
             232, 175, 173]) === -1 &&
          __indexOfBytes(bytes,
            [230, 159, 165, 231, 156, 139, 229, 142, 159, 230, 150, 135,
             239, 188, 136, 231, 148, 177, 32, 71, 111, 111, 103, 108,
             101, 32, 231, 191, 187, 232, 175, 145, 239, 188, 137]) === -1)
        return bytes;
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
            var text = dec.decode(f.payload);
            if (map[text]) {
              f.payload = enc.encode(map[text]);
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

  // --- Inject translate button for comments lacking official one ---
  // English comments get no button (official target is en); Chinese
  // comments DO get the official button, which we strip instead (below).
  // Verified live
  // capture 2027-01-01: comment 777/1/1/3/40, body 40/2/3/1, id 40/2/1,
  // marker 40/7 varint=1, button 40/9={1:action,2:label}; action =
  // {169495254:{2:<tracking, identical across comments>,
  // 65929205:{1:<token>}}}; token = base64url(%3D-escaped) protobuf
  // {1:22,31:{2:commentId,3:{1:body wrapper 40/2/3},4:'en',
  // 5:reply?1:0,6:session}}; session={1:videoId,4:channelId,5:12}
  // identical for all comments in one response. Copy tracking+session
  // from a sibling button; persist for pages with no sibling (replies).
  // Tapping injected button hits perform_comment_action, handled above.
  function __b64url(bytes) {
    var chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    var out = '';
    for (var i = 0; i < bytes.length; i += 3) {
      var a = bytes[i], b = i + 1 < bytes.length ? bytes[i + 1] : 0,
          c = i + 2 < bytes.length ? bytes[i + 2] : 0;
      out += chars[a >> 2] + chars[((a & 3) << 4) | (b >> 4)];
      out += i + 1 < bytes.length ? chars[((b & 15) << 2) | (c >> 6)] : '=';
      out += i + 2 < bytes.length ? chars[c & 63] : '=';
    }
    return out.split('=').join('%3D');
  }
  function __fld(num, payload) { return { num: num, wire: 2, payload: payload }; }
  function __varFld(num, v) {
    var raw = []; writeVarint(raw, num * 8); writeVarint(raw, v);
    return { num: num, wire: 0, raw: raw };
  }
  function __getFld(fields, num) {
    for (var i = 0; i < fields.length; i++)
      if (fields[i].num === num && fields[i].wire === 2) return fields[i].payload;
    return null;
  }
  function __isChinese(text) {
    var han = 0, kana = 0, other = 0;
    for (var i = 0; i < text.length; i++) {
      var c = text.charCodeAt(i);
      if (c >= 0x4e00 && c <= 0x9fff) han++;
      else if (c >= 0x3040 && c <= 0x30ff) kana++;
      else if ((c >= 65 && c <= 90) || (c >= 97 && c <= 122) ||
               (c >= 0x0400 && c <= 0x04ff) || (c >= 0xac00 && c <= 0xd7af)) other++;
    }
    // Already Chinese: Han-dominant with no kana (latin brand/model
    // words like "4k HDR" do not outweigh the Han text).
    return han > 0 && !kana && han / (han + other) >= 0.5;
  }
  function __needsButton(text) {
    var letters = 0;
    for (var i = 0; i < text.length; i++) {
      var c = text.charCodeAt(i);
      if ((c >= 0x4e00 && c <= 0x9fff) || (c >= 0x3040 && c <= 0x30ff) ||
          (c >= 65 && c <= 90) || (c >= 97 && c <= 122) ||
          (c >= 0x0400 && c <= 0x04ff) || (c >= 0xac00 && c <= 0xd7af)) letters++;
    }
    if (!letters) return false;
    return !__isChinese(text);
  }
  function __injectButtons(bytes) {
    try {
      // Byte probe: field 777 tag (varint 6218). No comments, no parse.
      if (__indexOfBytes(bytes, [202, 48]) === -1) return bytes;
      var dec = new TextDecoder(), enc = new TextEncoder();
      // Single collecting pass: parse each level once, remember branch
      // refs + comment fields, and capture a sibling template (tracking
      // + session) wherever it appears (pinned comment may precede it).
      var tracking = null, session = null;
      var branches = [];
      var top = parse(bytes);
      if (!top) return bytes;
      top.forEach(function (f777) {
        if (f777.num !== 777 || f777.wire !== 2) return;
        var l1 = parse(f777.payload); if (!l1) return;
        l1.forEach(function (f1) {
          if (f1.num !== 1 || f1.wire !== 2) return;
          var l2 = parse(f1.payload); if (!l2) return;
          l2.forEach(function (f1b) {
            if (f1b.num !== 1 || f1b.wire !== 2) return;
            var items = parse(f1b.payload); if (!items) return;
            var comments = [];
            items.forEach(function (item) {
              if (item.num !== 3 || item.wire !== 2) return;
              var itemFields = parse(item.payload); if (!itemFields) return;
              var c40 = __getFld(itemFields, 40); if (!c40) return;
              var cFields = parse(c40); if (!cFields) return;
              comments.push({ item: item, itemFields: itemFields, cFields: cFields });
              if (tracking) return;
              var btn = __getFld(cFields, 9); if (!btn) return;
              var btnFields = parse(btn); if (!btnFields) return;
              var action = __getFld(btnFields, 1); if (!action) return;
              var actFields = parse(action); if (!actFields) return;
              var inner = __getFld(actFields, 169495254); if (!inner) return;
              var innerFields = parse(inner); if (!innerFields) return;
              var track = __getFld(innerFields, 2);
              var tokWrap = __getFld(innerFields, 65929205);
              if (!track || !tokWrap) return;
              var tokFields = parse(tokWrap); if (!tokFields) return;
              var tok = __getFld(tokFields, 1); if (!tok) return;
              try {
                var tokStr = dec.decode(tok).split('%3D').join('=');
                var raw = [];
                var bin = atob(tokStr.split('-').join('+').split('_').join('/'));
                for (var i = 0; i < bin.length; i++) raw.push(bin.charCodeAt(i));
                var tokProto = parse(raw); if (!tokProto) return;
                var f31 = __getFld(tokProto, 31); if (!f31) return;
                var f31Fields = parse(f31); if (!f31Fields) return;
                var sess = __getFld(f31Fields, 6); if (!sess) return;
                tracking = track; session = sess;
              } catch (e) {}
            });
            if (comments.length)
              branches.push({ f777: f777, l1: l1, f1: f1, l2: l2,
                f1b: f1b, items: items, comments: comments });
          });
        });
      });
      if (!branches.length) return bytes;
      if (tracking && session) {
        try {
          if (typeof $persistentStore !== 'undefined')
            $persistentStore.write(JSON.stringify({
              t: __b64url(tracking), s: __b64url(session)
            }), 'sirius-yt-comment-btn');
        } catch (e) {}
      } else {
        try {
          var saved = typeof $persistentStore !== 'undefined' &&
            $persistentStore.read('sirius-yt-comment-btn');
          if (saved) {
            var obj = JSON.parse(saved);
            var un = function (str) {
              var bin = atob(str.split('%3D').join('=')
                .split('-').join('+').split('_').join('/'));
              var arr = [];
              for (var i = 0; i < bin.length; i++) arr.push(bin.charCodeAt(i));
              return arr;
            };
            tracking = un(obj.t); session = un(obj.s);
          }
        } catch (e) {}
      }
      var changedTop = false;
      branches.forEach(function (br) {
        var changedItems = false;
        br.comments.forEach(function (cm) {
          var cFields = cm.cFields;
          var has7 = cFields.some(function (f) { return f.num === 7; });
          var has9 = cFields.some(function (f) { return f.num === 9; });
          var props = __getFld(cFields, 2); if (!props) return;
          var propFields = parse(props); if (!propFields) return;
          var id = __getFld(propFields, 1);
          var wrapper = __getFld(propFields, 3);
          if (!id || !wrapper) return;
          var wrapFields = parse(wrapper); if (!wrapFields) return;
          var body = __getFld(wrapFields, 1); if (!body) return;
          var text = dec.decode(body);
          if (!text.trim()) return;
          // Official button also appears on Chinese comments (target en);
          // relabeling it "翻译成中文" is wrong there. Drop marker+button
          // so Chinese comments show no translate button at all.
          if (__isChinese(text)) {
            if (!has7 && !has9) return;
            cm.cFields = cFields = cFields.filter(function (f) {
              return f.num !== 7 && f.num !== 9;
            });
            cm.itemFields.forEach(function (f) {
              if (f.num === 40 && f.wire === 2) f.payload = encode(cFields);
            });
            cm.item.payload = encode(cm.itemFields);
            changedItems = true;
            return;
          }
          if (has7 || has9) return;
          if (!tracking || !session) return;
          if (!__needsButton(text)) return;
          var idStr = dec.decode(id);
          var f31 = encode([
            __fld(2, id),
            __fld(3, encode([__fld(1, wrapper)])),
            __fld(4, enc.encode('en')),
            __varFld(5, idStr.indexOf('.') !== -1 ? 1 : 0),
            __fld(6, session)
          ]);
          var token = __b64url(encode([__varFld(1, 22), __fld(31, f31)]));
          var action = encode([__fld(169495254, encode([
            __fld(2, tracking),
            __fld(65929205, encode([
              __fld(1, enc.encode(token))
            ]))
          ]))]);
          var button = encode([
            __fld(1, action),
            __fld(2, enc.encode('翻译成中文'))
          ]);
          var pos = cFields.length;
          for (var i = 0; i < cFields.length; i++)
            if (cFields[i].num > 9) { pos = i; break; }
          cFields.splice(pos, 0, __varFld(7, 1), __fld(9, button));
          cm.itemFields.forEach(function (f) {
            if (f.num === 40 && f.wire === 2) f.payload = encode(cFields);
          });
          cm.item.payload = encode(cm.itemFields);
          changedItems = true;
        });
        if (changedItems) {
          br.f1b.payload = encode(br.items);
          br.f1.payload = encode(br.l2);
          br.f777.payload = encode(br.l1);
          changedTop = true;
        }
      });
      return changedTop ? encode(top) : bytes;
    } catch (e) { return bytes; }
  }
  // --- Default captions on (captionLang track) ---
  // Upstream sets audioTracks[].defaultCaptionTrackIndex + captionsInitial
  // State=3, but live capture (2027-01-01) shows renderer-level
  // defaultCaptionTrackIndex (field 6) absent and audioTrack visibility
  // (field 5) absent; Android then does not auto-select. DualSubs sets
  // visibility=2 (ON), hasDefaultTrack=true, initialState=3
  // (ON_RECOMMENDED) and renderer default index. Mirror that here, pointing
  // at the captionLang track (@Enhance injected or native). No forced track,
  // no track removal: user can still switch tracks manually. Fail-open.
  function __varVal(f) {
    var tag = readVarint(f.raw, 0);
    if (!tag) return null;
    var v = readVarint(f.raw, tag[1]);
    return v ? v[0] : null;
  }
  function __setVar(fields, num, value) {
    for (var i = 0; i < fields.length; i++) {
      if (fields[i].num === num && fields[i].wire === 0) {
        if (__varVal(fields[i]) === value) return false;
        fields[i] = __varFld(num, value);
        return true;
      }
    }
    var pos = fields.length;
    for (var j = 0; j < fields.length; j++)
      if (fields[j].num > num) { pos = j; break; }
    fields.splice(pos, 0, __varFld(num, value));
    return true;
  }
  function __captionLang() {
    try {
      if (typeof $argument === 'string' && $argument.indexOf('{{{') === -1) {
        var a = JSON.parse($argument);
        if (a && a.captionLang) return a.captionLang;
      }
    } catch (e) {}
    // No usable $argument (Quantumult X has no module arguments):
    // default zh-Hans, matching the sync-patched upstream default.
    // Platforms passing captionLang explicitly (incl. off) are honored.
    return 'zh-Hans';
  }
  function __fixRenderer(payload, lang) {
    var fields = parse(payload);
    if (!fields) return null;
    var tracks = [], target = -1, dec = new TextDecoder();
    fields.forEach(function (f) {
      if (f.num !== 1 || f.wire !== 2) return;
      var idx = tracks.length, code = null, enhance = false;
      var tf = parse(f.payload);
      if (tf) tf.forEach(function (x) {
        if (x.num === 4 && x.wire === 2) code = dec.decode(x.payload);
        if (x.num === 1 && x.wire === 2 &&
            dec.decode(x.payload).indexOf('&xlang=') !== -1)
          enhance = true;
      });
      tracks.push(code);
      if (code === lang && (target === -1 || enhance)) target = idx;
    });
    if (!tracks.length || target === -1) return null;
    var changed = __setVar(fields, 6, target);
    fields.forEach(function (f) {
      if (f.num !== 2 || f.wire !== 2) return;
      var af = parse(f.payload);
      if (!af) return;
      var has = false;
      af.forEach(function (x) {
        if (x.num === 2 && x.wire === 0 && __varVal(x) === target) has = true;
      });
      var c = false;
      if (!has) { af.push(__varFld(2, target)); c = true; }
      c = __setVar(af, 3, target) || c;
      c = __setVar(af, 5, 2) || c;
      c = __setVar(af, 6, 1) || c;
      c = __setVar(af, 11, 3) || c;
      if (c) { f.payload = encode(af); changed = true; }
    });
    return changed ? encode(fields) : null;
  }
  // Targeted renderer fix. The old version recursively parsed every
  // >100B field in the whole response; on 2.5MB get_watch that built
  // >100MB of plain-array copies and OOM-killed the script, taking
  // ad-strip/background (upstream result) down with it. Now: byte-search
  // the renderer extension tag, validate the ~0.5KB renderer, then
  // rebuild only the ancestor chain containing it (zero-copy scans,
  // one typed-array copy per ancestor level). Any failure returns the
  // upstream body untouched, so captions can never break playback.
  function __scanRange(b, start, end) {
    var fields = [], pos = start;
    while (pos < end) {
      var tagStart = pos;
      var tag = readVarint(b, pos);
      if (!tag || tag[1] > end) return null;
      pos = tag[1];
      var num = Math.floor(tag[0] / 8), wire = tag[0] % 8;
      if (num <= 0 || num > 536870911) return null;
      if (wire === 0) {
        var v = readVarint(b, pos);
        if (!v || v[1] > end) return null;
        pos = v[1];
        fields.push({ num: num, wire: wire, tagStart: tagStart, end: pos });
      } else if (wire === 1 || wire === 5) {
        pos += wire === 1 ? 8 : 4;
        if (pos > end) return null;
        fields.push({ num: num, wire: wire, tagStart: tagStart, end: pos });
      } else if (wire === 2) {
        var len = readVarint(b, pos);
        if (!len || len[1] + len[0] > end) return null;
        fields.push({ num: num, wire: wire, tagStart: tagStart,
          payloadStart: len[1], payloadEnd: len[1] + len[0],
          end: len[1] + len[0] });
        pos = len[1] + len[0];
      } else return null;
    }
    return pos === end ? fields : null;
  }
  function __concatParts(parts) {
    var total = 0;
    parts.forEach(function (p) { total += p.length; });
    var out = new Uint8Array(total), pos = 0;
    parts.forEach(function (p) { out.set(p, pos); pos += p.length; });
    return out;
  }
  function __rebuildAround(b, start, end, tStart, tEnd, replacement, depth) {
    if (depth > 12) return null;
    var fields = __scanRange(b, start, end);
    if (!fields) return null;
    for (var i = 0; i < fields.length; i++) {
      var f = fields[i];
      if (f.tagStart > tStart || tEnd > f.end) continue;
      if (f.tagStart === tStart && f.end === tEnd) {
        if (f.num !== 51621377 || f.wire !== 2) return null;
        return __concatParts([b.subarray(start, tStart), replacement,
          b.subarray(tEnd, end)]);
      }
      if (f.wire !== 2) return null;
      var sub = __rebuildAround(b, f.payloadStart, f.payloadEnd,
        tStart, tEnd, replacement, depth + 1);
      if (!sub) return null;
      var head = new Uint8Array(varintLen(f.num * 8 + 2) +
        varintLen(sub.length));
      var hp = 0;
      [f.num * 8 + 2, sub.length].forEach(function (v) {
        while (v >= 128) { head[hp++] = (v % 128) | 0x80; v = Math.floor(v / 128); }
        head[hp++] = v;
      });
      return __concatParts([b.subarray(start, f.tagStart), head, sub,
        b.subarray(f.end, end)]);
    }
    return null;
  }
  function __defaultCaptions(bytes) {
    try {
      var lang = __captionLang();
      if (!lang || lang === 'off' || bytes.length > 8388608) return bytes;
      var tag = [138, 224, 245, 196, 1]; // field 51621377, wire 2
      var cur = bytes, pos = 0, fixed = 0;
      while (fixed < 8) {
        var occ = __indexOfBytes(cur, tag, pos);
        if (occ === -1) break;
        var len = readVarint(cur, occ + tag.length);
        if (!len || len[0] > 65536 || len[1] + len[0] > cur.length) {
          pos = occ + 1; continue;
        }
        var payload = __fixRenderer(cur.subarray(len[1], len[1] + len[0]), lang);
        if (!payload) { pos = occ + 1; continue; }
        var replacement = encode([{ num: 51621377, wire: 2, payload: payload }]);
        var rebuilt = __rebuildAround(cur, 0, cur.length, occ,
          len[1] + len[0], replacement, 0);
        if (!rebuilt) { pos = occ + 1; continue; }
        cur = rebuilt;
        fixed++;
        pos = occ + replacement.length;
      }
      return cur;
    } catch (e) { return bytes; }
  }

  // --- your98k feature merge (blockAi/Games/Store/VerticalLive,
  // jumpAhead, onTheGo, Music lyrics) ---
  // Field numbers/markers borrowed from your98k/Rule-Hub
  // YouTube-ADBlock-Enhanced (group-shared, credit in README),
  // reimplemented with Sirius zero-copy/fail-open discipline.
  function __args() {
    var d = { blockAi: true, blockGames: true, blockStore: true,
      blockVerticalLive: true, jumpAhead: true, onTheGo: true,
      lyricLang: 'zh-Hans', autoQuality: 1080 };
    try {
      if (typeof $argument === 'string' && $argument.indexOf('{{{') === -1) {
        var a = JSON.parse($argument);
        if (a) for (var k in d) if (a[k] !== undefined) d[k] = a[k];
      } else if (typeof $argument === 'object' && $argument) {
        for (var k2 in d) if ($argument[k2] !== undefined) d[k2] = $argument[k2];
      }
    } catch (e) {}
    return d;
  }
  function __encStr(t) { return new TextEncoder().encode(t); }
  var __markers = {
    game: __encStr('mini_game_card.eml'),
    storeCard: __encStr('shopping_item_card_list.eml'),
    shoppingEml: __encStr('shopping_'),
    productsEml: __encStr('products_in_video_'),
    eml: __encStr('.eml'),
    liveBadge: __encStr('youtube_outline_experimental/live_24pt'),
    immersiveLive: __encStr('immersive_live'),
    aiPanel: __encStr('PAyouchat'),
    aiSummary: __encStr('ai_summary_'),
    mplyt: __encStr('MPLYt')
  };
  function __has(bytes, marker) { return __indexOfBytes(bytes, marker) !== -1; }
  function __tagBytes(num) {
    var raw = []; writeVarint(raw, num * 8 + 2); return raw;
  }
  // Jump Ahead unlock: SmartSkipButton 512694658 {1:actions{3:items
  // {9:displayLimit}},13:controller{7:promotionMode},17:displayLimit}.
  // promotionMode true = promo placeholder; false = real button.
  // displayLimit unlimited sentinel 0x7fffffff (your98k).
  function __unlockJumpAhead(payload) {
    var fields = parse(payload);
    if (!fields) return null;
    var changed = __setVar(fields, 17, 0x7fffffff);
    fields.forEach(function (f) {
      if (f.wire !== 2) return;
      if (f.num === 13) {
        var cf = parse(f.payload);
        if (cf && __setVar(cf, 7, 0)) { f.payload = encode(cf); changed = true; }
      } else if (f.num === 1) {
        var af = parse(f.payload);
        if (!af) return;
        var ac = false;
        af.forEach(function (item) {
          if (item.num !== 3 || item.wire !== 2) return;
          var itf = parse(item.payload);
          if (itf && __setVar(itf, 9, 0x7fffffff)) {
            item.payload = encode(itf); ac = true;
          }
        });
        if (ac) { f.payload = encode(af); changed = true; }
      }
    });
    return changed ? encode(fields) : null;
  }
  // AI carousel 408379376: field1 body {1:headers,2:cards} parallel;
  // drop header+card pairs whose card references PAyouchat.
  function __stripAiCarousel(payload) {
    var fields = parse(payload);
    if (!fields) return null;
    var changed = false;
    fields.forEach(function (f) {
      if (f.num !== 1 || f.wire !== 2) return;
      var body = parse(f.payload);
      if (!body) return;
      var headers = body.filter(function (x) { return x.num === 1 && x.wire === 2; });
      var cards = body.filter(function (x) { return x.num === 2 && x.wire === 2; });
      if (!cards.length || headers.length !== cards.length) return;
      var drop = [];
      cards.forEach(function (card, i) {
        if (__has(card.payload, __markers.aiPanel)) {
          drop.push(card); drop.push(headers[i]);
        }
      });
      if (!drop.length) return;
      f.payload = encode(body.filter(function (x) { return drop.indexOf(x) === -1; }));
      changed = true;
    });
    return changed ? encode(fields) : null;
  }
  function __isAiPanel(payload) {
    // EngagementPanel {138681066:renderer{1:identifier}}
    var fields = parse(payload);
    if (!fields) return false;
    var renderer = __getFld(fields, 138681066);
    if (!renderer) return false;
    var rf = parse(renderer);
    if (!rf) return false;
    var id = __getFld(rf, 1);
    return !!id && id.length === __markers.aiPanel.length &&
      __indexOfBytes(id, __markers.aiPanel) === 0;
  }
  function __contentTransform(bytes) {
    try {
      var args = __args();
      if (!args.blockAi && !args.blockGames && !args.blockStore &&
          !args.blockVerticalLive && !args.jumpAhead && !args.onTheGo)
        return bytes;
      if (bytes.length > 8388608) return bytes;
      var probes = [];
      if (args.blockGames) probes.push(__markers.game);
      if (args.blockStore) probes.push(__markers.storeCard, __markers.shoppingEml,
        __tagBytes(400157044));
      if (args.blockVerticalLive) probes.push(__markers.liveBadge);
      if (args.blockAi) probes.push(__markers.aiPanel, __markers.aiSummary);
      if (args.jumpAhead) probes.push(__tagBytes(512694658));
      if (args.onTheGo) probes.push(__encStr('menu_item_playback_speed'));
      var any = probes.some(function (m) { return __has(bytes, m); });
      if (!any) return bytes;
      var out = __contentWalk(bytes, 0, args);
      return out || bytes;
    } catch (e) { return bytes; }
  }
  function __itemBlocked(payload, args) {
    if (args.blockGames && __has(payload, __markers.game)) return true;
    if (args.blockStore && (__has(payload, __markers.storeCard) ||
        ((__has(payload, __markers.shoppingEml) ||
          __has(payload, __markers.productsEml)) &&
         __has(payload, __markers.eml)))) return true;
    if (args.blockVerticalLive && __has(payload, __markers.liveBadge) &&
        __has(payload, __markers.immersiveLive)) return true;
    return false;
  }
  function __contentWalk(buf, depth, args) {
    if (depth > 12) return buf;
    var fields = parse(buf);
    if (!fields) return buf;
    var changed = false, kept = [];
    for (var i = 0; i < fields.length; i++) {
      var f = fields[i];
      if (f.wire !== 2) { kept.push(f); continue; }
      // Whole-field drops (your98k extension numbers).
      if (args.blockStore && (f.num === 400157044 || f.num === 1829)) {
        changed = true; continue;
      }
      if (args.blockVerticalLive && f.num === 519005951 &&
          __has(f.payload, __markers.liveBadge)) { changed = true; continue; }
      if (args.blockAi && f.num === 25 && depth <= 2 &&
          __isAiPanel(f.payload)) { changed = true; continue; }
      // Item-level drops: only reasonably small subtrees at depth>=2,
      // so a whole section containing one card is never dropped.
      if (depth >= 2 && f.payload.length < 200000 &&
          __itemBlocked(f.payload, args)) { changed = true; continue; }
      if (args.blockStore && f.num === 33 && depth >= 2) {
        var att = parse(f.payload);
        if (att && att.some(function (x) { return x.num === 9 && x.wire === 2; })) {
          changed = true; continue;
        }
      }
      if (args.jumpAhead && f.num === 512694658) {
        var unlocked = __unlockJumpAhead(f.payload);
        if (unlocked) { f.payload = unlocked; changed = true; }
        kept.push(f); continue;
      }
      if (args.blockAi && f.num === 408379376 &&
          __has(f.payload, __markers.aiPanel)) {
        var stripped = __stripAiCarousel(f.payload);
        if (stripped) { f.payload = stripped; changed = true; }
        kept.push(f); continue;
      }
      if (args.blockAi && (f.num === 386137609 || f.num === 2185) &&
          __has(f.payload, __markers.aiPanel)) {
        // Quick-actions / action-bar: drop button entries referencing AI.
        var btns = parse(f.payload);
        if (btns) {
          var btnNum = f.num === 386137609 ? 10 : 1;
          var keepBtns = btns.filter(function (b) {
            return !(b.num === btnNum && b.wire === 2 &&
                     __has(b.payload, __markers.aiPanel));
          });
          if (keepBtns.length !== btns.length) {
            f.payload = encode(keepBtns); changed = true;
          }
        }
        kept.push(f); continue;
      }
      // Recurse only where a relevant marker/tag actually occurs.
      if (f.payload.length > 8 && depth < 12 &&
          (__has(f.payload, __markers.game) ||
           __has(f.payload, __markers.storeCard) ||
           __has(f.payload, __markers.shoppingEml) ||
           __has(f.payload, __markers.liveBadge) ||
           __has(f.payload, __markers.aiPanel) ||
           __has(f.payload, __markers.aiSummary) ||
           __has(f.payload, __tagBytes(512694658)) ||
           __has(f.payload, __tagBytes(400157044)) ||
           __has(f.payload, __encStr('menu_item_playback_speed')))) {
        var sub = __contentWalk(f.payload, depth + 1, args);
        if (sub && sub !== f.payload) { f.payload = sub; changed = true; }
      }
      kept.push(f);
    }
    return changed ? encode(kept) : buf;
  }

  // --- On-the-go (通勤模式) ---
  // Raw-protobuf port of your98k enableOnTheGo/makeOnTheGoPanel/
  // prepareOnTheGoResources (YouTube.Stash.response.js): inject an
  // "On-the-go" entry into the player overflow menu, append a synthetic
  // engagement panel (transport/speed/chapters/audio-video buttons),
  // and attach the two bundled EML layouts to frameworkUpdates,
  // rebinding public-component dependencies to the versions the
  // response reports as available. Native action shapes were verified
  // upstream against YouTube iOS captures; Android is unverified, so
  // every structural check is strict and any mismatch/exception
  // returns the original bytes untouched (fail-open).
  // Top level is a Next message (14 playerOverlays, 25 engagement
  // Panels, 7 content, 9 endpoint, 777 frameworkUpdates); a get_watch
  // Watch wrapper (1 contents -> 3 next) is unwrapped per content.
  // Note on field 777: upstream bails when 777 is an *unknown* field
  // (duplicate or wrong wire type, since its schema declares a single
  // bytes 777). Raw equivalent: require exactly one wire-2 field 777
  // carrying exactly one field-2 updates message; mere presence of
  // 777 is required, not a bail reason.
  var __otgTemplate = 'on_the_go_controls.eml-fe|f87c8ecdb154dadd';
  var __otgResourcesB64 =
    'CteBAdqBiO8Fz4EBCj5lbmdhZ2VtZW50X3BhbmVsX2xhcmdlX3BsYXllcl9jb250cm9scy5lbWwtZmV8ZWFhNmUwNWM5MmU2ZWU3OBKJgQGyx86HBYGBARLzgAEKBAgGEAkKBAgHEAUKBAgKEAgKBAgYEA4KBAgZEAIKBAgfEA4KBAggEA4KBAgoEA4KBAgtEA4KBAgwEA4KBAgxEA4KBAgyEA4KBAg0EA4KBAg6EA4KBAg/EA4KBAhMEA4KBAhREA4KBAhUEA4KBAhVEA4KBAhZEA4SBAgBGAESiGIIAhgCIoFiGv5hChEIARINGgsKCQjEyOFMEgIaAAofCAISGxoZChcI65i9UBIQGg4KDAgHEggILTIECgIIAwrHYQgDEsJhWr9hCAESumEat2EKEQgBEg0aCwoJCKeU3EsSAhoACoEBCAISfRp7CnkIhIu9UBJyGnAKDAgKEggIMDIECgIIAQoMCAsSCAgxMgQKAggFCgwIDBIICDIyBAoCCAQKEAgCEgwaCgoICAESBBICCBAKDAgTEggINDIECgIIAQokCAkSIBoeChwIBxIYGhYKFAgBEhASDggEEgIIBBICCAESAggECp1gCAMSmGBalWAIARK6FiK3Fgq0FgoKUggIARIEEgIIFRKlFhqiFgoRCAESDRoLCgkIp5TcSxICGgAKLQgCEikaJwolCISLvVASHhocCgwIChIICDAyBAoCCAMKDAgMEggIMjIECgIIBArdFQgDEtgVWtUVCAES0BUazRUKtREIARKwERqtEQqqEQi5lNxLEqIRGp8RCpwRCAESlxEalBEKDAgCEggIOjIECgIIAgqzCQgBEq4JIqsJCjwKKFImCAESIkogCAESCAgHMgQKAggAGhJSEAgCEgwSCggGEgIIARICCDMSEBIOCAYSAggBEgIIMxICCAES6gha5wgIARLiCCLfCArmBwrMBlrJBggCEp0GWpoGCAISgQFafwgCEmBaXggCEiwS' +
    'KggBEgIIAxICCAESDhoMCAcyCAoGCKPTn44CEgIIARIKGggIBzIECgIIBhIsEioIARICCAMSAggBEg0aCwgHMgcKBQie2L9GEgIIARILGgkIBzIFCgMI6gcSGRIXCAESAggHEgYIiJfhpwESAggBEgMIigISkQVajgUIAxLOBFrLBAgDEosEWogECAMSyANaxQMIAxKFA1qCAwgDEsICWr8CCAMS/wFa/AEIAxK8AVq5AQgDEnpaeAgDEjlaNwgCEhhKFggBEggIPzIECgIIAxoICD8yBAoCCAESGRIXCAESAggHEgYIiJfhpwESAggBEgMIpgISOVo3CAISGEoWCAESCAg/MgQKAggDGggIPzIECgIIAhIZEhcIARICCAcSBgiIl+GnARICCAESAwipAhI5WjcIAhIYShYIARIICD8yBAoCCAMaCAg/MgQKAggDEhkSFwgBEgIIBxIGCIiX4acBEgIIARIDCKoCEjlaNwgCEhhKFggBEggIPzIECgIIAxoICD8yBAoCCAQSGRIXCAESAggHEgYIiJfhpwESAggBEgMIswISOVo3CAISGEoWCAESCAg/MgQKAggDGggIPzIECgIIBRIZEhcIARICCAcSBgiIl+GnARICCAESAwi9AhI5WjcIAhIYShYIARIICD8yBAoCCAMaCAg/MgQKAggGEhkSFwgBEgIIBxIGCIiX4acBEgIIARIDCL8CEjlaNwgCEhhKFggBEggIPzIECgIIAxoICD8yBAoCCAcSGRIXCAESAggHEgYIiJfhpwESAggBEgMIxAISOVo3CAISGEoWCAESCAg/MgQKAggDGggIPzIECgIICBIZEhcIARICCAcSBgiIl+GnARICCAESAwjFAhI5WjcIAhIYShYIARIICD8yBAoCCAMaCAg/MgQKAggJEhkSFwgBEgIIBxIGCIiX4acBEgIIARIDCMYCEjlaNwgCEhhKFggBEggIPzIECgIIAxoICD8yBAoCCAoS' +
    'GRIXCAESAggHEgYIiJfhpwESAggBEgMI4QISJVIjCAESH0odCAESCAgHMgQKAggAGg9SDQgCEgkIKDIFCgMIgwMSlAEikQEKjgEKYFpeCAISLBIqCAESAggDEgIIARIOGgwIBzIICgYIo9OfjgISAggBEgoaCAgHMgQKAggGEiwSKggBEgIIAxICCAESDRoLCAcyBwoFCJ7Yv0YSAggBEgsaCQgHMgUKAwjqBxIqGigKJggGEiIaIAoeCOoHEhkaFwoVCAESERoPCg0IARIJCCgyBQoDCIMDEnQacgpwCAMSbBpqChAIAhIMEgoIBhICCAESAggCCiIIAxIeIhwKFAoMEgoIARICCAQSAggLEgQSAggIEgQSAggLCjIIARIuIiwKKgoeUhwIARIYShYIARIICAYyBAoCCgAaCAgGMgQKAgoAEggIBjIECgIKAArNBwgDEsgHGsUHCsIHCPmj3EkSugcatwcKtAcIBhKvByKsBwqpBwr+Blr7BggDEihSJggBEiJKIAgBEggIBzIECgIIABoSUhAIAhIMEgoIBhICCAESAggzEswGWskGCAISnQZamgYIAhKBAVp/CAISYFpeCAISLBIqCAESAggDEgIIARIOGgwIBzIICgYIo9OfjgISAggBEgoaCAgHMgQKAggGEiwSKggBEgIIAxICCAESDRoLCAcyBwoFCJ7Yv0YSAggBEgsaCQgHMgUKAwjqBxIZEhcIARICCAcSBgiIl+GnARICCAESAwiKAhKRBVqOBQgDEs4EWssECAMSiwRaiAQIAxLIA1rFAwgDEoUDWoIDCAMSwgJavwIIAxL/AVr8AQgDErwBWrkBCAMSelp4CAMSOVo3CAISGEoWCAESCAg/MgQKAggDGggIPzIECgIIARIZEhcIARICCAcSBgiIl+GnARICCAESAwimAhI5WjcIAhIYShYIARIICD8yBAoCCAMaCAg/MgQKAggCEhkSFwgBEgIIBxIGCIiX4acB' +
    'EgIIARIDCKkCEjlaNwgCEhhKFggBEggIPzIECgIIAxoICD8yBAoCCAMSGRIXCAESAggHEgYIiJfhpwESAggBEgMIqgISOVo3CAISGEoWCAESCAg/MgQKAggDGggIPzIECgIIBBIZEhcIARICCAcSBgiIl+GnARICCAESAwizAhI5WjcIAhIYShYIARIICD8yBAoCCAMaCAg/MgQKAggFEhkSFwgBEgIIBxIGCIiX4acBEgIIARIDCL0CEjlaNwgCEhhKFggBEggIPzIECgIIAxoICD8yBAoCCAYSGRIXCAESAggHEgYIiJfhpwESAggBEgMIvwISOVo3CAISGEoWCAESCAg/MgQKAggDGggIPzIECgIIBxIZEhcIARICCAcSBgiIl+GnARICCAESAwjEAhI5WjcIAhIYShYIARIICD8yBAoCCAMaCAg/MgQKAggIEhkSFwgBEgIIBxIGCIiX4acBEgIIARIDCMUCEjlaNwgCEhhKFggBEggIPzIECgIIAxoICD8yBAoCCAkSGRIXCAESAggHEgYIiJfhpwESAggBEgMIxgISOVo3CAISGEoWCAESCAg/MgQKAggDGggIPzIECgIIChIZEhcIARICCAcSBgiIl+GnARICCAESAwjhAhIlUiMIARIfSh0IARIICAcyBAoCCAAaD1INCAISCQgoMgUKAwiDAxImGiQKIggBEh4iHAoUCgwSCggBEgIIBBICCAsSBBICCAgSBBICCAsKkgQIAhKNBBqKBApcCISLvVASVRpTChgIAhIUGhIKEAgBEgxSCggFEgYIBxICCAMKGAgDEhQaEgoQCAESDFIKCAUSBggHEgIIAwoPCA4SCwgZMgcKBQ0AAAAACgwIEBIICDIyBAoCCAIKzQEIuZe9UBLFARrCAQq/AQgBEroBIrcBCrQBCgwSCggBEgIIBBICCAsSowEaoAEKnQEI4KqfURKVARqSAQqPAQgBEooBWocBCAESdSJzCnEKLhIs' +
    'CAESAggDEgIIARINGgsIBzIHCgUI/5zcexICCAESDRoLCAcyBwoFCJuNpXMSPxo9CjsIm42lcxI0GjIKDAgBEggITDIECgIIAQoQCAMSDBIKCAYSAggBEgIIBgoQCAISDBIKCAYSAggBEgIICBIMEgoIBhICCAESAggECj4IlZe9UBI3GjUKMwgGEi8aLQorCNygiloSJBoiCggIAhIEEgIIAwoMCAMSCAgKMgQKAggACggIARIEEgIICgp9COuYvVASdhp0CkAIBRI8IjoKHgoMEgoIARICCAQSAggLEg5aDAgBEggIUTIECgIIAhIYWhYIARIICFEyBAoCCAISCAhRMgQKAggHChAIARIMEgoIBhICCAESAggFChAIBBIMEgoIBhICCAESAggRCgwIBhIICAoyBAoCCAEKGwiWkelQEhQaEgoQCAESDBIKCAYSAggBEgIICBLfFSLcFQrZFQoKUggIARIEEgIIFRLKFRrHFQoRCAESDRoLCgkIp5TcSxICGgAKLQgCEikaJwolCISLvVASHhocCgwIChIICDAyBAoCCAMKDAgMEggIMjIECgIIBAqCFQgDEv0UWvoUCAES9RQa8hQK6hAIARLlEBriEArfEAi5lNxLEtcQGtQQCtEQCAESzBAayRAKDAgCEggIOjIECgIIAgqHCQgBEoIJIv8ICjwKKFImCAESIkogCAESCAgHMgQKAggAGhJSEAgCEgwSCggGEgIIAhICCDMSEBIOCAYSAggCEgIIMxICCAESvghauwgIARK2CCKzCArcBwrHBlrEBggCEp0GWpoGCAISgQFafwgCEmBaXggCEiwSKggBEgIIAxICCAESDhoMCAcyCAoGCKPTn44CEgIIARIKGggIBzIECgIIBhIsEioIARICCAMSAggBEg0aCwgHMgcKBQie2L9GEgIIARILGgkIBzIFCgMI6gcSGRIXCAESAggHEgYIiJfhpwESAggBEgMIigISkQVajgUI' +
    'AxLOBFrLBAgDEosEWogECAMSyANaxQMIAxKFA1qCAwgDEsICWr8CCAMS/wFa/AEIAxK8AVq5AQgDEnpaeAgDEjlaNwgCEhhKFggBEggIPzIECgIIAxoICD8yBAoCCAESGRIXCAESAggHEgYIiJfhpwESAggBEgMIpgISOVo3CAISGEoWCAESCAg/MgQKAggDGggIPzIECgIIAhIZEhcIARICCAcSBgiIl+GnARICCAESAwipAhI5WjcIAhIYShYIARIICD8yBAoCCAMaCAg/MgQKAggDEhkSFwgBEgIIBxIGCIiX4acBEgIIARIDCKoCEjlaNwgCEhhKFggBEggIPzIECgIIAxoICD8yBAoCCAQSGRIXCAESAggHEgYIiJfhpwESAggBEgMIswISOVo3CAISGEoWCAESCAg/MgQKAggDGggIPzIECgIIBRIZEhcIARICCAcSBgiIl+GnARICCAESAwi9AhI5WjcIAhIYShYIARIICD8yBAoCCAMaCAg/MgQKAggGEhkSFwgBEgIIBxIGCIiX4acBEgIIARIDCL8CEjlaNwgCEhhKFggBEggIPzIECgIIAxoICD8yBAoCCAcSGRIXCAESAggHEgYIiJfhpwESAggBEgMIxAISOVo3CAISGEoWCAESCAg/MgQKAggDGggIPzIECgIICBIZEhcIARICCAcSBgiIl+GnARICCAESAwjFAhI5WjcIAhIYShYIARIICD8yBAoCCAMaCAg/MgQKAggJEhkSFwgBEgIIBxIGCIiX4acBEgIIARIDCMYCEjlaNwgCEhhKFggBEggIPzIECgIIAxoICD8yBAoCCAoSGRIXCAESAggHEgYIiJfhpwESAggBEgMI4QISIFIeCAESGkoYCAESCAgHMgQKAggAGgpSCAgCEgQSAggZEo8BIowBCokBCmBaXggCEiwSKggBEgIIAxICCAESDhoMCAcyCAoGCKPTn44CEgIIARIKGggIBzIECgIIBhIs' +
    'EioIARICCAMSAggBEg0aCwgHMgcKBQie2L9GEgIIARILGgkIBzIFCgMI6gcSJRojCiEIBhIdGhsKGQjqBxIUGhIKEAgBEgwaCgoICAESBBICCBkSUhpQCk4IAxJKGkgKCAgCEgQSAggYCggIAxIEEgIICAoyCAESLiIsCioKHlIcCAESGEoWCAESCAgGMgQKAgoAGggIBjIECgIKABIICAYyBAoCCgAKrgcIAxKpBxqmBwqjBwj5o9xJEpsHGpgHCpUHCAYSkAcijQcKigcK+QZa9gYIAxIoUiYIARIiSiAIARIICAcyBAoCCAAaElIQCAISDBIKCAYSAggCEgIIMxLHBlrEBggCEp0GWpoGCAISgQFafwgCEmBaXggCEiwSKggBEgIIAxICCAESDhoMCAcyCAoGCKPTn44CEgIIARIKGggIBzIECgIIBhIsEioIARICCAMSAggBEg0aCwgHMgcKBQie2L9GEgIIARILGgkIBzIFCgMI6gcSGRIXCAESAggHEgYIiJfhpwESAggBEgMIigISkQVajgUIAxLOBFrLBAgDEosEWogECAMSyANaxQMIAxKFA1qCAwgDEsICWr8CCAMS/wFa/AEIAxK8AVq5AQgDEnpaeAgDEjlaNwgCEhhKFggBEggIPzIECgIIAxoICD8yBAoCCAESGRIXCAESAggHEgYIiJfhpwESAggBEgMIpgISOVo3CAISGEoWCAESCAg/MgQKAggDGggIPzIECgIIAhIZEhcIARICCAcSBgiIl+GnARICCAESAwipAhI5WjcIAhIYShYIARIICD8yBAoCCAMaCAg/MgQKAggDEhkSFwgBEgIIBxIGCIiX4acBEgIIARIDCKoCEjlaNwgCEhhKFggBEggIPzIECgIIAxoICD8yBAoCCAQSGRIXCAESAggHEgYIiJfhpwESAggBEgMIswISOVo3CAISGEoWCAESCAg/MgQKAggDGggIPzIECgIIBRIZEhcIARIC' +
    'CAcSBgiIl+GnARICCAESAwi9AhI5WjcIAhIYShYIARIICD8yBAoCCAMaCAg/MgQKAggGEhkSFwgBEgIIBxIGCIiX4acBEgIIARIDCL8CEjlaNwgCEhhKFggBEggIPzIECgIIAxoICD8yBAoCCAcSGRIXCAESAggHEgYIiJfhpwESAggBEgMIxAISOVo3CAISGEoWCAESCAg/MgQKAggDGggIPzIECgIICBIZEhcIARICCAcSBgiIl+GnARICCAESAwjFAhI5WjcIAhIYShYIARIICD8yBAoCCAMaCAg/MgQKAggJEhkSFwgBEgIIBxIGCIiX4acBEgIIARIDCMYCEjlaNwgCEhhKFggBEggIPzIECgIIAxoICD8yBAoCCAoSGRIXCAESAggHEgYIiJfhpwESAggBEgMI4QISIFIeCAESGkoYCAESCAgHMgQKAggAGgpSCAgCEgQSAggZEgwaCgoICAESBBICCAgKggQIAhL9Axr6AwpcCISLvVASVRpTChgIAhIUGhIKEAgBEgxSCggFEgYIBxICCAMKGAgDEhQaEgoQCAESDFIKCAUSBggHEgIIAwoPCA4SCwgZMgcKBQ0AAAAACgwIEBIICDIyBAoCCAIKyQEIuZe9UBLBARq+AQq7AQgBErYBIrMBCrABCggICjIECgIIARKjARqgAQqdAQjgqp9REpUBGpIBCo8BCAESigFahwEIARJ1InMKcQouEiwIARICCAMSAggBEg0aCwgHMgcKBQj/nNx7EgIIARINGgsIBzIHCgUIm42lcxI/Gj0KOwibjaVzEjQaMgoMCAESCAhMMgQKAggBChAIAxIMEgoIBhICCAISAggGChAIAhIMEgoIBhICCAISAggIEgwSCggGEgIIAhICCAQKPgiVl71QEjcaNQozCAYSLxotCisI3KCKWhIkGiIKCAgCEgQSAggDCgwIAxIICAoyBAoCCAAKCAgBEgQSAggKCnEI65i9UBJqGmgKPAgF' +
    'EjgiNgoaCggICjIECgIIARIOWgwIARIICFEyBAoCCAISGFoWCAESCAhRMgQKAggCEggIUTIECgIIBwoICAESBBICCBYKEAgEEgwSCggGEgIIAhICCBEKDAgGEggICjIECgIIAQobCJaR6VASFBoSChAIARIMEgoIBhICCAISAggIEtIHGs8HChEIARINGgsKCQinlNxLEgIaAApfCAISWxpZClcIhIu9UBJQGk4KDAgKEggIMDIECgIIAwoMCAwSCAgyMgQKAggECgwICxIICDEyBAoCCAMKEAgDEgwaCgoICAESBBICCBIKEAgCEgwaCgoICAESBBICCBIK2AYIAxLTBlrQBggBEtcDItQDCtEDCgQSAggHEsgDGsUDChEIARINGgsKCQinlNxLEgIaAAqvAwgCEqoDGqcDCjsIhIu9UBI0GjIKDAgREggIVDIECgIIAgoQCAMSDBoKCggIARIEEgIIDgoQCAISDBoKCggIARIEEgIIDgrnAgiVl71QEt8CGtwCCggIBRIEEgIIDwrPAggBEsoCIscCCrABChpKGAgBEgoIVRIGCAQSAggGGggIVTIECgIIAhKRASKOAQpECihSJggBEiJKIAgBEggIBzIECgIIABoSUhAIAhIMEgoIBBICCAcSAghsEhgSFggEEgIIBxICCGwSChoICAcyBAoCCC8SRiJECjQKJFIiCAESHkocCAESCAgHMgQKAggAGg5SDAgCEggSBggEEgIIBxIMEgoIBBICCAcSAggvEgwSCggEEgIIARICCDcSkQEijgEKRAooUiYIARIiSiAIARIICAcyBAoCCAAaElIQCAISDBIKCAQSAggHEgIIbBIYEhYIBBICCAcSAghsEgoaCAgHMgQKAggqEkYiRAo0CiRSIggBEh5KHAgBEggIBzIECgIIABoOUgwIAhIIEgYIBBICCAcSDBIKCAQSAggHEgIIKhIMEgoIBBICCAESAghJEvECGu4CCrABCAES' +
    'qwEaqAEKpQEIoLrkpQESnAEamQEKEAgDEgwSCggBEgIIBBICCAcKKwgEEicaJQojCNaV6VASHBoaChgImtiVnAESEBoOCgwIARIICFkyBAoCCAEKKwgFEicaJQojCNaV6VASHBoaChgImtiVnAESEBoOCgwIARIICFkyBAoCCAIKKwgGEicaJQojCNaV6VASHBoaChgImtiVnAESEBoOCgwIARIICFkyBAoCCAcKuAEIAhKzARqwAQotCISLvVASJhokChAIAxIMGgoKCAgBEgQSAggMChAIAhIMGgoKCAgBEgQSAggMCj4IlZe9UBI3GjUKMwgGEi8aLQorCNygiloSJBoiCgwIAxIICAoyBAoCCAAKCAgCEgQSAggNCggIARIEEgIICgo/COuYvVASOBo2ChIIBRIOWgwIARIICFEyBAoCCAIKDAgGEggICjIECgIIAQoICAESBBICCBMKCAgEEgQSAggUEt8VItwVCtkVCgpSCAgBEgQSAggVEsoVGscVChEIARINGgsKCQinlNxLEgIaAAotCAISKRonCiUIhIu9UBIeGhwKDAgKEggIMDIECgIIAwoMCAwSCAgyMgQKAggECoIVCAMS/RRa+hQIARL1FBryFArqEAgBEuUQGuIQCt8QCLmU3EsS1xAa1BAK0RAIARLMEBrJEAoMCAISCAg6MgQKAggCCocJCAESggki/wgKPAooUiYIARIiSiAIARIICAcyBAoCCAAaElIQCAISDBIKCAYSAggDEgIIMxIQEg4IBhICCAMSAggzEgIIARK+CFq7CAgBErYIIrMICtwHCscGWsQGCAISnQZamgYIAhKBAVp/CAISYFpeCAISLBIqCAESAggDEgIIARIOGgwIBzIICgYIo9OfjgISAggBEgoaCAgHMgQKAggGEiwSKggBEgIIAxICCAESDRoLCAcyBwoFCJ7Yv0YSAggBEgsaCQgHMgUKAwjqBxIZEhcIARICCAcSBgiIl+Gn' +
    'ARICCAESAwiKAhKRBVqOBQgDEs4EWssECAMSiwRaiAQIAxLIA1rFAwgDEoUDWoIDCAMSwgJavwIIAxL/AVr8AQgDErwBWrkBCAMSelp4CAMSOVo3CAISGEoWCAESCAg/MgQKAggDGggIPzIECgIIARIZEhcIARICCAcSBgiIl+GnARICCAESAwimAhI5WjcIAhIYShYIARIICD8yBAoCCAMaCAg/MgQKAggCEhkSFwgBEgIIBxIGCIiX4acBEgIIARIDCKkCEjlaNwgCEhhKFggBEggIPzIECgIIAxoICD8yBAoCCAMSGRIXCAESAggHEgYIiJfhpwESAggBEgMIqgISOVo3CAISGEoWCAESCAg/MgQKAggDGggIPzIECgIIBBIZEhcIARICCAcSBgiIl+GnARICCAESAwizAhI5WjcIAhIYShYIARIICD8yBAoCCAMaCAg/MgQKAggFEhkSFwgBEgIIBxIGCIiX4acBEgIIARIDCL0CEjlaNwgCEhhKFggBEggIPzIECgIIAxoICD8yBAoCCAYSGRIXCAESAggHEgYIiJfhpwESAggBEgMIvwISOVo3CAISGEoWCAESCAg/MgQKAggDGggIPzIECgIIBxIZEhcIARICCAcSBgiIl+GnARICCAESAwjEAhI5WjcIAhIYShYIARIICD8yBAoCCAMaCAg/MgQKAggIEhkSFwgBEgIIBxIGCIiX4acBEgIIARIDCMUCEjlaNwgCEhhKFggBEggIPzIECgIIAxoICD8yBAoCCAkSGRIXCAESAggHEgYIiJfhpwESAggBEgMIxgISOVo3CAISGEoWCAESCAg/MgQKAggDGggIPzIECgIIChIZEhcIARICCAcSBgiIl+GnARICCAESAwjhAhIgUh4IARIaShgIARIICAcyBAoCCAAaClIICAISBBICCBsSjwEijAEKiQEKYFpeCAISLBIqCAESAggDEgIIARIOGgwIBzIICgYIo9OfjgIS' +
    'AggBEgoaCAgHMgQKAggGEiwSKggBEgIIAxICCAESDRoLCAcyBwoFCJ7Yv0YSAggBEgsaCQgHMgUKAwjqBxIlGiMKIQgGEh0aGwoZCOoHEhQaEgoQCAESDBoKCggIARIEEgIIGxJSGlAKTggDEkoaSAoICAISBBICCBoKCAgDEgQSAggICjIIARIuIiwKKgoeUhwIARIYShYIARIICAYyBAoCCgAaCAgGMgQKAgoAEggIBjIECgIKAAquBwgDEqkHGqYHCqMHCPmj3EkSmwcamAcKlQcIBhKQByKNBwqKBwr5Blr2BggDEihSJggBEiJKIAgBEggIBzIECgIIABoSUhAIAhIMEgoIBhICCAMSAggzEscGWsQGCAISnQZamgYIAhKBAVp/CAISYFpeCAISLBIqCAESAggDEgIIARIOGgwIBzIICgYIo9OfjgISAggBEgoaCAgHMgQKAggGEiwSKggBEgIIAxICCAESDRoLCAcyBwoFCJ7Yv0YSAggBEgsaCQgHMgUKAwjqBxIZEhcIARICCAcSBgiIl+GnARICCAESAwiKAhKRBVqOBQgDEs4EWssECAMSiwRaiAQIAxLIA1rFAwgDEoUDWoIDCAMSwgJavwIIAxL/AVr8AQgDErwBWrkBCAMSelp4CAMSOVo3CAISGEoWCAESCAg/MgQKAggDGggIPzIECgIIARIZEhcIARICCAcSBgiIl+GnARICCAESAwimAhI5WjcIAhIYShYIARIICD8yBAoCCAMaCAg/MgQKAggCEhkSFwgBEgIIBxIGCIiX4acBEgIIARIDCKkCEjlaNwgCEhhKFggBEggIPzIECgIIAxoICD8yBAoCCAMSGRIXCAESAggHEgYIiJfhpwESAggBEgMIqgISOVo3CAISGEoWCAESCAg/MgQKAggDGggIPzIECgIIBBIZEhcIARICCAcSBgiIl+GnARICCAESAwizAhI5WjcIAhIYShYIARIICD8yBAoCCAMa' +
    'CAg/MgQKAggFEhkSFwgBEgIIBxIGCIiX4acBEgIIARIDCL0CEjlaNwgCEhhKFggBEggIPzIECgIIAxoICD8yBAoCCAYSGRIXCAESAggHEgYIiJfhpwESAggBEgMIvwISOVo3CAISGEoWCAESCAg/MgQKAggDGggIPzIECgIIBxIZEhcIARICCAcSBgiIl+GnARICCAESAwjEAhI5WjcIAhIYShYIARIICD8yBAoCCAMaCAg/MgQKAggIEhkSFwgBEgIIBxIGCIiX4acBEgIIARIDCMUCEjlaNwgCEhhKFggBEggIPzIECgIIAxoICD8yBAoCCAkSGRIXCAESAggHEgYIiJfhpwESAggBEgMIxgISOVo3CAISGEoWCAESCAg/MgQKAggDGggIPzIECgIIChIZEhcIARICCAcSBgiIl+GnARICCAESAwjhAhIgUh4IARIaShgIARIICAcyBAoCCAAaClIICAISBBICCBsSDBoKCggIARIEEgIICAqCBAgCEv0DGvoDClwIhIu9UBJVGlMKGAgCEhQaEgoQCAESDFIKCAUSBggHEgIIAwoYCAMSFBoSChAIARIMUgoIBRIGCAcSAggDCg8IDhILCBkyBwoFDQAAAAAKDAgQEggIMjIECgIIAgrJAQi5l71QEsEBGr4BCrsBCAEStgEiswEKsAEKCAgKMgQKAggBEqMBGqABCp0BCOCqn1ESlQEakgEKjwEIARKKAVqHAQgBEnUicwpxCi4SLAgBEgIIAxICCAESDRoLCAcyBwoFCP+c3HsSAggBEg0aCwgHMgcKBQibjaVzEj8aPQo7CJuNpXMSNBoyCgwIARIICEwyBAoCCAEKEAgDEgwSCggGEgIIAxICCAYKEAgCEgwSCggGEgIIAxICCAgSDBIKCAYSAggDEgIIBAo+CJWXvVASNxo1CjMIBhIvGi0KKwjcoIpaEiQaIgoICAISBBICCAMKDAgDEggICjIECgIIAAoICAESBBIC' +
    'CAoKcQjrmL1QEmoaaAo8CAUSOCI2ChoKCAgKMgQKAggBEg5aDAgBEggIUTIECgIIAhIYWhYIARIICFEyBAoCCAISCAhRMgQKAggHCggIARIEEgIIFwoQCAQSDBIKCAYSAggDEgIIEQoMCAYSCAgKMgQKAggBChsIlpHpUBIUGhIKEAgBEgwSCggGEgIIAxICCAgSuhYitxYKtBYKClIICAESBBICCBUSpRYaohYKEQgBEg0aCwoJCKeU3EsSAhoACi0IAhIpGicKJQiEi71QEh4aHAoMCAoSCAgwMgQKAggDCgwIDBIICDIyBAoCCAQK3RUIAxLYFVrVFQgBEtAVGs0VCrURCAESsBEarREKqhEIuZTcSxKiERqfEQqcEQgBEpcRGpQRCgwIAhIICDoyBAoCCAIKswkIARKuCSKrCQo8CihSJggBEiJKIAgBEggIBzIECgIIABoSUhAIAhIMEgoIBhICCAQSAggzEhASDggGEgIIBBICCDMSAggBEuoIWucICAES4ggi3wgK5gcKzAZayQYIAhKdBlqaBggCEoEBWn8IAhJgWl4IAhIsEioIARICCAMSAggBEg4aDAgHMggKBgij05+OAhICCAESChoICAcyBAoCCAYSLBIqCAESAggDEgIIARINGgsIBzIHCgUInti/RhICCAESCxoJCAcyBQoDCOoHEhkSFwgBEgIIBxIGCIiX4acBEgIIARIDCIoCEpEFWo4FCAMSzgRaywQIAxKLBFqIBAgDEsgDWsUDCAMShQNaggMIAxLCAlq/AggDEv8BWvwBCAMSvAFauQEIAxJ6WngIAxI5WjcIAhIYShYIARIICD8yBAoCCAMaCAg/MgQKAggBEhkSFwgBEgIIBxIGCIiX4acBEgIIARIDCKYCEjlaNwgCEhhKFggBEggIPzIECgIIAxoICD8yBAoCCAISGRIXCAESAggHEgYIiJfhpwESAggBEgMIqQISOVo3CAISGEoWCAESCAg/' +
    'MgQKAggDGggIPzIECgIIAxIZEhcIARICCAcSBgiIl+GnARICCAESAwiqAhI5WjcIAhIYShYIARIICD8yBAoCCAMaCAg/MgQKAggEEhkSFwgBEgIIBxIGCIiX4acBEgIIARIDCLMCEjlaNwgCEhhKFggBEggIPzIECgIIAxoICD8yBAoCCAUSGRIXCAESAggHEgYIiJfhpwESAggBEgMIvQISOVo3CAISGEoWCAESCAg/MgQKAggDGggIPzIECgIIBhIZEhcIARICCAcSBgiIl+GnARICCAESAwi/AhI5WjcIAhIYShYIARIICD8yBAoCCAMaCAg/MgQKAggHEhkSFwgBEgIIBxIGCIiX4acBEgIIARIDCMQCEjlaNwgCEhhKFggBEggIPzIECgIIAxoICD8yBAoCCAgSGRIXCAESAggHEgYIiJfhpwESAggBEgMIxQISOVo3CAISGEoWCAESCAg/MgQKAggDGggIPzIECgIICRIZEhcIARICCAcSBgiIl+GnARICCAESAwjGAhI5WjcIAhIYShYIARIICD8yBAoCCAMaCAg/MgQKAggKEhkSFwgBEgIIBxIGCIiX4acBEgIIARIDCOECEiVSIwgBEh9KHQgBEggIBzIECgIIABoPUg0IAhIJCCgyBQoDCPMCEpQBIpEBCo4BCmBaXggCEiwSKggBEgIIAxICCAESDhoMCAcyCAoGCKPTn44CEgIIARIKGggIBzIECgIIBhIsEioIARICCAMSAggBEg0aCwgHMgcKBQie2L9GEgIIARILGgkIBzIFCgMI6gcSKhooCiYIBhIiGiAKHgjqBxIZGhcKFQgBEhEaDwoNCAESCQgoMgUKAwjzAhJ0GnIKcAgDEmwaagoQCAISDBIKCAYSAggEEgIIAgoiCAMSHiIcChQKDBIKCAESAggEEgIIChIEEgIICBIEEgIICwoyCAESLiIsCioKHlIcCAESGEoWCAESCAgGMgQKAgoAGggIBjIE' +
    'CgIKABIICAYyBAoCCgAKzQcIAxLIBxrFBwrCBwj5o9xJEroHGrcHCrQHCAYSrwcirAcKqQcK/gZa+wYIAxIoUiYIARIiSiAIARIICAcyBAoCCAAaElIQCAISDBIKCAYSAggEEgIIMxLMBlrJBggCEp0GWpoGCAISgQFafwgCEmBaXggCEiwSKggBEgIIAxICCAESDhoMCAcyCAoGCKPTn44CEgIIARIKGggIBzIECgIIBhIsEioIARICCAMSAggBEg0aCwgHMgcKBQie2L9GEgIIARILGgkIBzIFCgMI6gcSGRIXCAESAggHEgYIiJfhpwESAggBEgMIigISkQVajgUIAxLOBFrLBAgDEosEWogECAMSyANaxQMIAxKFA1qCAwgDEsICWr8CCAMS/wFa/AEIAxK8AVq5AQgDEnpaeAgDEjlaNwgCEhhKFggBEggIPzIECgIIAxoICD8yBAoCCAESGRIXCAESAggHEgYIiJfhpwESAggBEgMIpgISOVo3CAISGEoWCAESCAg/MgQKAggDGggIPzIECgIIAhIZEhcIARICCAcSBgiIl+GnARICCAESAwipAhI5WjcIAhIYShYIARIICD8yBAoCCAMaCAg/MgQKAggDEhkSFwgBEgIIBxIGCIiX4acBEgIIARIDCKoCEjlaNwgCEhhKFggBEggIPzIECgIIAxoICD8yBAoCCAQSGRIXCAESAggHEgYIiJfhpwESAggBEgMIswISOVo3CAISGEoWCAESCAg/MgQKAggDGggIPzIECgIIBRIZEhcIARICCAcSBgiIl+GnARICCAESAwi9AhI5WjcIAhIYShYIARIICD8yBAoCCAMaCAg/MgQKAggGEhkSFwgBEgIIBxIGCIiX4acBEgIIARIDCL8CEjlaNwgCEhhKFggBEggIPzIECgIIAxoICD8yBAoCCAcSGRIXCAESAggHEgYIiJfhpwESAggBEgMIxAISOVo3CAISGEoWCAESCAg/' +
    'MgQKAggDGggIPzIECgIICBIZEhcIARICCAcSBgiIl+GnARICCAESAwjFAhI5WjcIAhIYShYIARIICD8yBAoCCAMaCAg/MgQKAggJEhkSFwgBEgIIBxIGCIiX4acBEgIIARIDCMYCEjlaNwgCEhhKFggBEggIPzIECgIIAxoICD8yBAoCCAoSGRIXCAESAggHEgYIiJfhpwESAggBEgMI4QISJVIjCAESH0odCAESCAgHMgQKAggAGg9SDQgCEgkIKDIFCgMI8wISJhokCiIIARIeIhwKFAoMEgoIARICCAQSAggKEgQSAggIEgQSAggLCpIECAISjQQaigQKXAiEi71QElUaUwoYCAISFBoSChAIARIMUgoIBRIGCAcSAggDChgIAxIUGhIKEAgBEgxSCggFEgYIBxICCAMKDwgOEgsIGTIHCgUNAAAAAAoMCBASCAgyMgQKAggCCs0BCLmXvVASxQEawgEKvwEIARK6ASK3AQq0AQoMEgoIARICCAQSAggKEqMBGqABCp0BCOCqn1ESlQEakgEKjwEIARKKAVqHAQgBEnUicwpxCi4SLAgBEgIIAxICCAESDRoLCAcyBwoFCP+c3HsSAggBEg0aCwgHMgcKBQibjaVzEj8aPQo7CJuNpXMSNBoyCgwIARIICEwyBAoCCAEKEAgDEgwSCggGEgIIBBICCAYKEAgCEgwSCggGEgIIBBICCAgSDBIKCAYSAggEEgIIBAo+CJWXvVASNxo1CjMIBhIvGi0KKwjcoIpaEiQaIgoICAISBBICCAMKDAgDEggICjIECgIIAAoICAESBBICCAoKfQjrmL1QEnYadApACAUSPCI6Ch4KDBIKCAESAggEEgIIChIOWgwIARIICFEyBAoCCAISGFoWCAESCAhRMgQKAggCEggIUTIECgIIBwoQCAESDBIKCAYSAggEEgIIBQoQCAQSDBIKCAYSAggEEgIIEQoMCAYSCAgKMgQKAggBChsIlpHp' +
    'UBIUGhIKEAgBEgwSCggGEgIIBBICCAgSEAgDEAcYBCIICAcyBAoCCCQSVAgEGAQiTiJMCkAKLFIqCAESJkokCAESCAgHMgQKAggAGhZSFAgCEhASDggBEgIIBxIGCMul76cBEhASDggBEgIIBxIGCMul76cBEggSBggBEgIIAhIsCAUQChgEIiRSIggBEh5KHAgBEggIBzIECgIIABoOUgwIAhIIEgYIBBICCAkSnAIIBhgEIpUCIpICCoUCCiRSIggBEh5KHAgBEggIBzIECgIIABoOUgwIAhIIEgYIARICCAUS3AEa2QEKIwgBEh9SHQgEEhkSFwgBEgIIBRIDCJkSEgIIARIGCP/C7NsBCiMIAhIfUh0IBBIZEhcIARICCAUSAwiZEhICCAISBgj/wuzbAQojCAMSH1IdCAQSGRIXCAESAggFEgMImRISAggDEgYI/8Ls2wEKIwgEEh9SHQgEEhkSFwgBEgIIBRIDCJkSEgIIBBIGCP/C7NsBChUIBRIREg8IARICCAUSAwiZEhICCAUKFQgGEhESDwgBEgIIBRIDCJkSEgIIBgoVCAcSERIPCAESAggFEgMImRISAggHEggSBggBEgIIARIsCAcQChgEIiRSIggBEh5KHAgBEggIBzIECgIIABoOUgwIAhIIEgYIARICCAUSmAEICBgEIpEBIo4BCkQKKFImCAESIkogCAESCAgHMgQKAggAGhJSEAgCEgwSCggEEgIIBxICCGwSGBIWCAQSAggHEgIIbBIKGggIBzIECgIIRhJGIkQKNAokUiIIARIeShwIARIICAcyBAoCCAAaDlIMCAISCBIGCAQSAggHEgwSCggEEgIIBxICCEYSDBIKCAQSAggBEgIITxIrCAkQChgEIiNKIQgBEhMIGBIPCAESAggHEgMI7wcSAggBGggIGDIECgIIHRKnAQgKGAQioAEinQEKmgEKBBICCAkSkQEijgEKRAooUiYIARIiSiAIARII' +
    'CAcyBAoCCAAaElIQCAISDBIKCAQSAggHEgIIbBIYEhYIBBICCAcSAghsEgoaCAgHMgQKAggBEkYiRAo0CiRSIggBEh5KHAgBEggIBzIECgIIABoOUgwIAhIIEgYIBBICCAcSDBIKCAQSAggHEgIIARIMEgoIBBICCAESAghWEhIICxgEIgwSCggEEgIIARICCA4SkgEIDBAZGAQiiQEihgEKEwoEEgIIBxILCBkyBwoFDQAAMEISbyJtCl4KBBICCAUSViJUCkQKKFImCAESIkogCAESCAgHMgQKAggAGhJSEAgCEgwSCggEEgIICRICCCYSGBIWCAQSAggJEgIIJhIKGggIBzIECgIIAhIMEgoIBBICCAkSAggCEgsIGTIHCgUNAABgQhImCA0QBxgEIh4iHAoQCgQSAggHEggIBzIECgIIJBIICAcyBAoCCCwSEwgOEBkYBCILCBkyBwoFDQAAkEISEwgPEBkYBCILCBkyBwoFDQAAEEISEwgQEBkYBCILCBkyBwoFDQAAtEISHwgREAoYBCIXEhUIARICCAcSAwj+BxICCB8SBAjp0x0SJAgSEBkYBCIcIhoKGAoQWg4IAhIEEgIIERIEEgIIBxIEEgIIDhLHAQgTEAYYBCK+ASK7AQoqCh5KHAgBEg4IHxIKCAESAggEEgIIBxoICB8yBAoCCAISCBIGCAYSAggGCioKHkocCAESDggfEgoIARICCAQSAggHGggIHzIECgIIAxIIEgYIBhICCAUKKgoeShwIARIOCB8SCggBEgIIBBICCAcaCAgfMgQKAggHEggSBggGEgIIBQoqCh5KHAgBEg4IHxIKCAESAggEEgIIBxoICB8yBAoCCAYSCBIGCAYSAggHEgkIBjIFCgMKASASMggUEAYYBCIqCAYyJgokCiJpZC5wbGF5ZXJfY29udHJvbHMucGxheWJhY2suYnV0dG9uEhQIFRAKGAQiDBIKCAESAggEEgIIHhJSCBYQ' +
    'BhgEIkoiSAo4CihSJggBEiJKIAgBEggIBzIECgIIABoSUhAIAhIMEgoIARICCAQSAggREgwSCggBEgIIBBICCBESDBIKCAYSAggCEgIIBRJSCBcQBhgEIkoiSAo4CihSJggBEiJKIAgBEggIBzIECgIIABoSUhAIAhIMEgoIARICCAQSAggSEgwSCggBEgIIBBICCBISDBIKCAYSAggDEgIIBRL0AggYEAYYBCLrAiLoAgrWAgooUiYIARIiSiAIARIICAcyBAoCCAAaElIQCAISDBIKCAESAggEEgIIDxKpAiKmAgovCh5KHAgBEg4IIBIKCAESAggEEgIIDxoICCAyBAoCCAESDRILCAQSAggDEgMI2AMKLwoeShwIARIOCCASCggBEgIIBBICCA8aCAggMgQKAggCEg0SCwgEEgIIAxIDCJcBCi8KHkocCAESDgggEgoIARICCAQSAggPGggIIDIECgIIAxINEgsIBBICCAMSAwjZAwovCh5KHAgBEg4IIBIKCAESAggEEgIIDxoICCAyBAoCCAQSDRILCAQSAggDEgMI2gMKLwoeShwIARIOCCASCggBEgIIBBICCA8aCAggMgQKAggFEg0SCwgEEgIIAxIDCNsDCi8KHkocCAESDgggEgoIARICCAQSAggPGggIIDIECgIIBhINEgsIBBICCAMSAwjcAxINEgsIBBICCAMSAwiXARLHBQgZECgYBCK+BSK7BQr8BAooUiYIARIiSiAIARIICAcyBAoCCAAaElIQCAISDBIKCAESAggEEgIIDxLPBCLMBApgCh5KHAgBEg4IIBIKCAESAggEEgIIDxoICCAyBAoCCAESPiI8CjoKLRIrCAESAggDEgIIARIOGgwIBzIICgYIi5fg4wISAggBEgsaCQgHMgUKAwipAxIJCCgyBQoDCKkDCmAKHkocCAESDgggEgoIARICCAQSAggPGggIIDIECgIIAhI+IjwKOgotEisIARIC' +
    'CAMSAggBEg4aDAgHMggKBgiLl+DjAhICCAESCxoJCAcyBQoDCKEDEgkIKDIFCgMIoQMKYAoeShwIARIOCCASCggBEgIIBBICCA8aCAggMgQKAggDEj4iPAo6Ci0SKwgBEgIIAxICCAESDhoMCAcyCAoGCIuX4OMCEgIIARILGgkIBzIFCgMIowMSCQgoMgUKAwijAwpgCh5KHAgBEg4IIBIKCAESAggEEgIIDxoICCAyBAoCCAQSPiI8CjoKLRIrCAESAggDEgIIARIOGgwIBzIICgYIi5fg4wISAggBEgsaCQgHMgUKAwilAxIJCCgyBQoDCKUDCmAKHkocCAESDgggEgoIARICCAQSAggPGggIIDIECgIIBRI+IjwKOgotEisIARICCAMSAggBEg4aDAgHMggKBgiLl+DjAhICCAESCxoJCAcyBQoDCKcDEgkIKDIFCgMIpwMKYAoeShwIARIOCCASCggBEgIIBBICCA8aCAggMgQKAggGEj4iPAo6Ci0SKwgBEgIIAxICCAESDhoMCAcyCAoGCIuX4OMCEgIIARILGgkIBzIFCgMIqwMSCQgoMgUKAwirAwo6Ci0SKwgBEgIIAxICCAESDhoMCAcyCAoGCIuX4OMCEgIIARILGgkIBzIFCgMIoQMSCQgoMgUKAwihAxL0AggaEAYYBCLrAiLoAgrWAgooUiYIARIiSiAIARIICAcyBAoCCAAaElIQCAISDBIKCAESAggEEgIIDxKpAiKmAgovCh5KHAgBEg4IIBIKCAESAggEEgIIDxoICCAyBAoCCAESDRILCAQSAggDEgMI3QMKLwoeShwIARIOCCASCggBEgIIBBICCA8aCAggMgQKAggCEg0SCwgEEgIIAxIDCJgBCi8KHkocCAESDgggEgoIARICCAQSAggPGggIIDIECgIIAxINEgsIBBICCAMSAwjeAwovCh5KHAgBEg4IIBIKCAESAggEEgIIDxoICCAyBAoCCAQS' +
    'DRILCAQSAggDEgMI3wMKLwoeShwIARIOCCASCggBEgIIBBICCA8aCAggMgQKAggFEg0SCwgEEgIIAxIDCOADCi8KHkocCAESDgggEgoIARICCAQSAggPGggIIDIECgIIBhINEgsIBBICCAMSAwjhAxINEgsIBBICCAMSAwiYARLHBQgbECgYBCK+BSK7BQr8BAooUiYIARIiSiAIARIICAcyBAoCCAAaElIQCAISDBIKCAESAggEEgIIDxLPBCLMBApgCh5KHAgBEg4IIBIKCAESAggEEgIIDxoICCAyBAoCCAESPiI8CjoKLRIrCAESAggDEgIIARIOGgwIBzIICgYIi5fg4wISAggBEgsaCQgHMgUKAwiqAxIJCCgyBQoDCKoDCmAKHkocCAESDgggEgoIARICCAQSAggPGggIIDIECgIIAhI+IjwKOgotEisIARICCAMSAggBEg4aDAgHMggKBgiLl+DjAhICCAESCxoJCAcyBQoDCKIDEgkIKDIFCgMIogMKYAoeShwIARIOCCASCggBEgIIBBICCA8aCAggMgQKAggDEj4iPAo6Ci0SKwgBEgIIAxICCAESDhoMCAcyCAoGCIuX4OMCEgIIARILGgkIBzIFCgMIpAMSCQgoMgUKAwikAwpgCh5KHAgBEg4IIBIKCAESAggEEgIIDxoICCAyBAoCCAQSPiI8CjoKLRIrCAESAggDEgIIARIOGgwIBzIICgYIi5fg4wISAggBEgsaCQgHMgUKAwimAxIJCCgyBQoDCKYDCmAKHkocCAESDgggEgoIARICCAQSAggPGggIIDIECgIIBRI+IjwKOgotEisIARICCAMSAggBEg4aDAgHMggKBgiLl+DjAhICCAESCxoJCAcyBQoDCKgDEgkIKDIFCgMIqAMKYAoeShwIARIOCCASCggBEgIIBBICCA8aCAggMgQKAggGEj4iPAo6Ci0SKwgBEgIIAxICCAESDhoMCAcyCAoGCIuX' +
    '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' +
    'YrECEqMCGqACChEIARINEgsIARICCAMSAwjyBwoRCAISDRILCAESAggDEgMI7wcKDAgDEggSBggBEgIIBgoICAQSBBICCDAKDAgGEggIVTIECgIIQQoMCAcSCBIGCAESAggECsMBCAUSvgEauwEKqgEIBRKlASKiAQpMCixSKggBEiZKJAgBEggIGDIECgIIABoWUhQIAhIQEg4IARICCAQSAggHEgIIbBIcEhoIARICCAQSAggHEgIIbBIKGggIGDIECgIIRhJSIlAKPAooUiYIARIiSiAIARIICBgyBAoCCAAaElIQCAISDBIKCAESAggEEgIIBxIQEg4IARICCAQSAggHEgIIRhIQEg4IARICCAQSAggBEgIITwoMCAESCAglMgQKAggAKJaakduv9ezy3AES3AIq2QIISBIMEgoIAxICCAESAggFGsICYr8CErECGq4CChEIARINEgsIARICCAMSAwjyBwoRCAISDRILCAESAggDEgMI7wcKDAgDEggSBggBEgIIBgoICAQSBBICCDAKDAgGEggIVTIECgIIQQoMCAcSCBIGCAESAggECtEBCAUSzAEayQEKDAgBEggSBghIEgIIAQoMCAISCBIGCEgSAggCCqoBCAUSpQEiogEKTAosUioIARImSiQIARIICBgyBAoCCAAaFlIUCAISEBIOCAESAggEEgIIBxICCGwSHBIaCAESAggEEgIIBxICCGwSChoICBgyBAoCCAYSUiJQCjwKKFImCAESIkogCAESCAgYMgQKAggAGhJSEAgCEgwSCggBEgIIBBICCAcSEBIOCAESAggEEgIIBxICCAYSEBIOCAESAggEEgIIARICCDgolpqR26/17PLcASBJKEoKFAgFEhAaDgoMCAMSCAhpMgQKAggFKMqn+8eRyseEOQoiCAISHiIcChAKBBICCAoSCAglMgQKAggDEggIJTIECgIIAQpJCAISRRpDCkEIhIu9UBI6GjgKKAgI' +
    'EiQaIgogCAESHBoaChgIARIUEhIIARICCAQSAggEEgIIARICCAMKDAgQEggISTIECgIIAhK8Axq5AwrrAggBEuYCGuMCCuACCNyU3EsS2AIa1QIKxAIIARK/AmK8AhKuAhqrAgoRCAESDRILCAESAggDEgMI8gcKEQgCEg0SCwgBEgIIAxIDCO8HCgwIAxIIEgYIARICCAYKDAgEEggSBggDEgIIAgqqAQgFEqUBIqIBCkwKLFIqCAESJkokCAESCAgYMgQKAggAGhZSFAgCEhASDggBEgIIBBICCAcSAghsEhwSGggBEgIIBBICCAcSAghsEgoaCAgYMgQKAghIElIiUAo8CihSJggBEiJKIAgBEggIGDIECgIIABoSUhAIAhIMEgoIARICCAQSAggHEhASDggBEgIIBBICCAcSAghIEhASDggBEgIIBBICCAESAghOCggIBxIEEgIIMQoMCAgSCAhVMgQKAggZCgwICRIIEgYIARICCAQKFAgGEhAaDgoMCAMSCAhpMgQKAggFKNiMkrnOnfLviQEKDAgCEggIJTIECgIIAQpJCAISRRpDCkEIhIu9UBI6GjgKKAgIEiQaIgogCAESHBoaChgIARIUEhIIARICCAQSAggEEgIIARICCAEKDAgQEggISTIECgIIAhLQDSLNDQrKDQoQWg4IAxIEEgIIGxIEEgIIHBK1DRqyDQoRCAESDRoLCgkIp5TcSxICGgAKcAgCEmwaagpoCISLvVASYRpfCgwIChIICEYyBAoCCAEKDAgQEggISTIECgIIBApBCAgSPRo7CjkIARI1GjMKMQgBEi0iKwoTCgQSAggaEgsIHzIHCgUNAAAAABIUEhIIARICCAQSAggEEgIIARICCAMKqgwIAxKlDFqiDAgBEo0GIooGCocGCgQSAggbEv4FGvsFCssFCAESxgUawwUKwAUIua29UBK4BRq1BQo8CAMSOBo2CjQIspmEUhItGisKKQgBEiUI' +
    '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' +
    'GQoXCAcSExoRCg8IARILCB8yBwoFDQAAwEEKFwjrmL1QEhAaDgoMCAYSCAgRMgQKAggACvItCAMS7S1a6i0IARKZByKWBwqTBwokUiIIARIeShwIARIICBgyBAoCCAAaDlIMCAISCBIGCAMSAggNEuoGGucGChEIARINGgsKCQinlNxLEgIaAApVCAISURpPCk0IhIu9UBJGGkQKEAgEEgwaCgoICAESBBICCEYKEAgDEgwaCgoICAESBBICCB8KEAgCEgwaCgoICAESBBICCB8KDAgMEggISTIECgIIBAr6BQgDEvUFWvIFCAES7QUa6gUK5wUIARLiBRrfBQrcBQi5rb1QEtQFGtEFCkYIAxJCGkAKPgiymYRSEjcaNQozCAESLwgGMisKKQonZG93bmxvYWRfYnV0dG9uLmVtbC1mZXwxMzUyNjFhZDcwMjU4NDM5CjwIBRI4GjYKNAjEosiCARIsGioKDAgKEggSBggDEgIIDQoMCAMSCBIGCAESAggECgwIBhIIEgYIARICCAMKyAQIBhLDBBrABAqsAgj3wvBZEqQCGqECChAIAhIMCBgyCAoGCMSiyIIBCowCCAEShwI6hAIKiAEihQEKggEKKEomCAYSGAgYUhQIAxIQEg4IARICCAMSBgjHtL7gARoICBgyBAoCCAASVhpUChQIARIQEg4IARICCAMSBgjHtL7gAQoeCAMSGjoYCggIGDIECgIIBgoMCBgyCAoGCMul76cBCg0IBBIJCIEBMgQKAggBCg0IBhIJCIIBMgQKAggBCncidQpzCihKJggGEhgIGFIUCAMSEBIOCAESAggDEgYIwuKu9gEaCAgYMgQKAggAEkcaRQoUCAESEBIOCAESAggDEgYIwuKu9gEKDAgCEggIGDIECgIICQoQCAMSDDoKCggIGDIECgIICQoNCAYSCQiCATIECgIIAgqQAQiV/pu4ARKHARqEAQoQCAISDAgYMggKBgjEosiCAQpw' +
    'CAESbDpqCmgiZgpkCihKJggGEhgIGFIUCAMSEBIOCAESAggDEgYIx7S+4AEaCAgYMgQKAggAEjgaNgoUCAESEBIOCAESAggDEgYIx7S+4AEKHggCEho6GAoICBgyBAoCCAYKDAgYMggKBgjLpe+nAQp8CJb+m7gBEnQacgoQCAISDAgYMggKBgjEosiCAQpeCAESWiJYClYKKEomCAYSGAgYUhQIAxIQEg4IARICCAMSBgjC4q72ARoICBgyBAoCCAASKhooChQIARIQEg4IARICCAMSBgjC4q72AQoQCAISDDoKCggIGDIECgIICRKvCRqsCQrRBwgBEswHGskHCsYHCLmtvVASvgcauwcKSQgDEkUaQwpBCLKZhFISOho4CjYIARIyCAYyLgosCip2aWRlb19hY3Rpb25fYnV0dG9uLmVtbC1mZXxhOTZlY2NiNjc4NmVhMzMKdggFEnIacApuCLr3oK0BEmYaZAoQCAUSDBoKCggIEBIEEgIIQgo0CAcSMAgGMiwKKgoob25fdGhlX2dvX2NvbnRyb2xzX2VuYWJsZW1lbnRfZW50aXR5X2tleQoMCAESCBIGCAESAggECgwICxIIEgYIARICCAMK9QUIBhLwBRrtBQrZAwj3wvBZEtEDGs4DChAIAhIMCBgyCAoGCLr3oK0BCrkDCAEStAM6sQMKqgEipwEKpAEKSEpGCAYSOAgYUjQIAxIwCAYyLAoqCihvbl90aGVfZ29fY29udHJvbHNfZW5hYmxlbWVudF9lbnRpdHlfa2V5GggIGDIECgIIABJYGlYKNAgBEjAIBjIsCioKKG9uX3RoZV9nb19jb250cm9sc19lbmFibGVtZW50X2VudGl0eV9rZXkKDAgCEggIGDIECgIIBgoQCAMSDDoKCggIGDIECgIIBgp3InUKcwooSiYIBhIYCBhSFAgDEhASDggBEgIIAxIGCMLirvYBGggIGDIECgIIABJHGkUKFAgBEhAS' +
    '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' +
    'ZXJfc3RhdGUSNwgFEAYYBCIvCAYyKwopCicveW91dHViZS9hcHAvb25fdGhlX2dvX2F1ZGlvX29ubHlfc3RhdGUSQAgGEAsYBCI4GjYKNAjWlelQEi0aKwopCLXhn48BEiEaHwodCAISGRoXChUIAxIRCAYyDQoLCglvbi10aGUtZ28SJggHEBEYBCIeShwIARIOCBASCggBEgIIBRICCAUaCAgQMgQKAggAEiYICBARGAQiHkocCAESDggQEgoIARICCAUSAggFGggIEDIECgIIARImCAkQERgEIh5KHAgBEg4IEhIKCAESAggFEgIIBhoICBIyBAoCCAESVAgKEBEYBCJMWkoIAxIiSiAIARISCBQSDggBEgIIBRICCAMSAggBGggIFDIECgIIAxIiSiAIARISCBQSDggBEgIIBRICCAMSAggBGggIFDIECgIIBBJUCAsQERgEIkxaSggDEiJKIAgBEhIIFBIOCAESAggFEgIIAxICCAEaCAgUMgQKAggBEiJKIAgBEhIIFBIOCAESAggFEgIIAxICCAEaCAgUMgQKAggCEhgIDBARGAQiEFoOCAISBBICCAsSBBICCAgSZwgNEBEYBCJfIl0KUQorEikIARICCAYSAggBEg0aCwgYMgcKBQjd5bR7EgIIARIKGggIGDIECgIIChIiSiAIARISCB0SDggBEgIIBRICCAoSAggDGggIHTIECgIIAxIICBEyBAoCCAASGAgOEB8YBCIQEg4IARICCAUSAggEEgIIAhIyCA8QERgEIipKKAgEEhIIHxIOCAESBgj+3cLgARICCAEaEBIOCAESBgj+3cLgARICCAMSNwgQEBEYBCIvEi0IARICCAYSAggBEg0aCwgYMgcKBQjdrbJ1EgIIARIOGgwIGDIICgYInKzQ+AESEwgREB8YBCILCB8yBwoFDQAANEISEwgSEB8YBCILCB8yBwoFDQAAcEESWwgTEB8YBCJTIlEKSQokUiII' +
    'ARIeShwIARIICBgyBAoCCAAaDlIMCAISCBIGCAMSAggIEiEIH1odCAQSDQgGMgkKBwoFYSBiICsSBBICCBESBBICCBISBBICCBESLAgUEB8YBCIkIiIKEwoEEgIICRILCB8yBwoFDQAASEMSCwgfMgcKBQ0AAIJDEhMIFRAfGAQiCwgfMgcKBQ0AAFBAEkgIFhAfGAQiQAgfWjwIBBIPCAYyCwoJCgdhIGIgbWF4EiEIH1odCAQSDQgGMgkKBwoFYSBiIC8SBBICCA4SBBICCBUSBBICCBQSNwgXEB8YBCIvCB9aKwgEEg8IBjILCgkKB2EgYiBtYXgSEBIOCAESBgj+3cLgARICCAESBBICCBYSEwgYEB8YBCILCB8yBwoFDQAAcEISygEIGRAfGAQiwQEIH1q8AQgEEg8IBjILCgkKB2EgYiBtYXgSoAEIH1qbAQgEEg0IBjIJCgcKBWEgYiAtEoEBCB9afQgEEg0IBjIJCgcKBWEgYiAtEhASDggBEgIIBRICCAQSAggCElgIH1pUCAQSDQgGMgkKBwoFYSBiICoSLwgfWisIBBINCAYyCQoHCgVhIGIgLxILCB8yBwoFDQAAEEESCwgfMgcKBQ0AAIBBEhASDggBEgIIBRICCAQSAggBEgQSAggYEgQSAggUEiYIGhARGAQiHkocCAQSEggfEg4IARIGCP7dwuABEgIIARoEEgIIFBJECBsQERgEIjxaOggCEhASDggBEgYI/93C4AESAggWEiRSIggBEh5KHAgBEggIGDIECgIIABoOUgwIAhIIEgYIAxICCA8SRAgcEBEYBCI8WjoIAhIQEg4IARIGCP/dwuABEgIIGBIkUiIIARIeShwIARIICBgyBAoCCAAaDlIMCAISCBIGCAMSAggQEhwIHRAfGAQiFBISCAESAggEEgIIBBICCAESAggBEhMIHhAfGAQiCwgfMgcKBQ0AAChCEhMIHxAfGAQiCwgfMgcKBQ0AAIhC' +
    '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' +
    'EipKKAgBEggIGDIECgIIABoaUhgIAhIUEhIIAxICCAwSBgj/wuzbARICCAQSBAg4GAMSBgg5EDIYAxIGCDoQMBgDEgYIOxAyGAMSagg8GAQiZCJiClYKClIICAESBBICCDYSSEJGCDgSCBIGCAMSAggGGjYaNAoyCP/C7NsBEioIMEImCDoSEBIOCAMSAggGEgYI/8Ls2wEaDhoMCgoIBBIGCAsSAgg0IDsgORIIEgYIAxICCAYSBAg9GAMSBgg+EDIYAxIGCD8QMBgDEgYIQBAyGAMSaghBGAQiZCJiClYKClIICAESBBICCDcSSEJGCD0SCBIGCAMSAggMGjYaNAoyCP/C7NsBEioIMEImCD8SEBIOCAMSAggMEgYI/8Ls2wEaDhoMCgoIBBIGCAsSAgg1IEAgPhIIEgYIAxICCAwSkAEIQhgEIokBIoYBCmQKBBICCAwSXCJaClIKSlpICAISLVIrCAESJ0olCAESCAgYMgQKAggAGhdSFQgCEhESDwgBEgIIARIDCJUSEgIIEhIVEhMIARICCAESAwiVEhICCBISAggCEgQSAghBEgQSAgg8Eh4iHAoQCgQSAgguEggSBggDEgIIDBIIEgYIAxICCAYScghDEAsYBCJqImgKZgoVEhMIARICCAESAwiVEhICCA4SAggCEk0aSwpJCOCqn1ESQhpACj4IARI6WjgIARIcIhoKGAoQWg4IAxIEEgIICxIEEgIIDRIEEgIIBhIQIg4KDAoEEgIIDBIEEgIIMxIEEgIIMhIfCEQQERgEIhcSFQgBEgIIAxIDCP4HEgIIHxIECOnTHRIfCEUQHxgEIhciFQoTCgQSAghEEgsIHzIHCgUNAACAPxIYCEYQHxgEIhAiDgoMCgQSAghEEgQSAggeEh4IRxAfGAQiFiIUCgwKBBICCEQSBBICCB8SBBICCB4SBAhIGAMSBghJEBgYAxIGCEoQGBgDGIz3tbWrvsOEkgEg3bXTitvZo774' +
    'ASonZG93bmxvYWRfYnV0dG9uLmVtbC1mZXwxMzUyNjFhZDcwMjU4NDM5Kj5lbmdhZ2VtZW50X3BhbmVsX2xhcmdlX3BsYXllcl9jb250cm9scy5lbWwtZmV8ZWFhNmUwNWM5MmU2ZWU3OCoqdmlkZW9fYWN0aW9uX2J1dHRvbi5lbWwtZmV8YTk2ZWNjYjY3ODZlYTMzKh1iYWRnZS5lbWwtZmV8NTI5MWNmZWFiY2UzOGIyZioQMzkwOTFlNTExOGZlZDNjYSoQODlkZmM4ZWNlNzI0ODY1OCoQZGNlNWIzYWFmYjY0NGQxNjAB';
  var __otgBundledCache = null;
  var __otgId = 'on-the-go';
  var __otgMenuId = '/youtube/app/player_overflow_menu/menu_item_on_the_go';
  var __otgModelPath = [153515154, 172660663, 1, 168777401, 5, 407694004];
  var __otgContextPath = [153515154, 172660663, 1, 168777401];
  var __otgDecoder = null;
  function __otgDec(bytes) {
    if (!__otgDecoder) {
      try {
        __otgDecoder = new TextDecoder('utf-8', { fatal: true });
      } catch (e) {
        __otgDecoder = new TextDecoder();
      }
    }
    return __otgDecoder.decode(bytes);
  }
  function __otgEndsWith(s, suffix) {
    return s.length >= suffix.length &&
      s.slice(s.length - suffix.length) === suffix;
  }
  function __otgSame(a, b) {
    if (!a || !b || a.length !== b.length) return false;
    for (var i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
  }
  // Payload of the single wire-2 field num, or null when absent,
  // duplicated, or present with a wrong wire type (strict).
  function __otgUniq(fields, num) {
    var found = null;
    for (var i = 0; i < fields.length; i++) {
      if (fields[i].num !== num) continue;
      if (fields[i].wire !== 2 || found) return null;
      found = fields[i].payload;
    }
    return found;
  }
  // Upstream binaryAt: unique wire-2 field at each path step.
  function __otgPath(bytes, path) {
    var cur = bytes;
    for (var i = 0; i < path.length; i++) {
      if (!cur) return null;
      var fields = parse(cur);
      if (!fields) return null;
      cur = __otgUniq(fields, path[i]);
    }
    return cur;
  }
  // First wire-2 field num (upstream unknownFields().find), or null.
  function __otgFirst(fields, num) {
    for (var i = 0; i < fields.length; i++)
      if (fields[i].num === num && fields[i].wire === 2)
        return fields[i].payload;
    return null;
  }
  // nativeField: number -> varint, string -> utf8, bytes -> raw.
  function __otgFld(num, value) {
    if (typeof value === 'number') return encode([__varFld(num, value)]);
    if (typeof value === 'string') value = __encStr(value);
    return encode([__fld(num, value)]);
  }
  function __otgWrap(path, value) {
    for (var i = path.length - 1; i >= 0; i--)
      value = __otgFld(path[i], value);
    return value;
  }
  // Upstream rewriteBinaryPath: rewrite every occurrence along path,
  // keep all siblings; absent path leaves bytes unchanged.
  function __otgRewrite(bytes, path, transform) {
    if (!path.length) return transform(bytes);
    var fields = parse(bytes);
    if (!fields) return bytes;
    var changed = false;
    var out = fields.map(function (f) {
      if (f.num !== path[0] || f.wire !== 2) return f;
      var sub = __otgRewrite(f.payload, path.slice(1), transform);
      if (sub === f.payload) return f;
      changed = true;
      return __fld(f.num, sub);
    });
    return changed ? encode(out) : bytes;
  }
  function __otgB64Decode(text) {
    var table = {};
    var chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ' +
      'abcdefghijklmnopqrstuvwxyz0123456789+/';
    for (var i = 0; i < chars.length; i++) table[chars[i]] = i;
    var clean = text.replace(/[-_\s=]/g, function (c) {
      return c === '-' ? '+' : c === '_' ? '/' : '';
    });
    var out = new Uint8Array(Math.floor(clean.length * 3 / 4));
    var pos = 0, acc = 0, bits = 0;
    for (var j = 0; j < clean.length; j++) {
      var v = table[clean[j]];
      if (v === undefined) return null;
      acc = (acc << 6) | v;
      bits += 6;
      if (bits >= 8) {
        bits -= 8;
        out[pos++] = (acc >> bits) & 0xff;
      }
    }
    return out.subarray(0, pos);
  }
  function __otgPanelId(panelPayload) {
    var fields = parse(panelPayload);
    if (!fields) return null;
    var renderer = __otgUniq(fields, 138681066);
    if (!renderer) return null;
    var rf = parse(renderer);
    if (!rf) return null;
    var structured = __otgFirst(rf, 18);
    var id = structured ? __otgPath(structured, [3]) : null;
    if (!id) id = __otgFirst(rf, 1);
    return id ? __otgDec(id) : null;
  }
  function __otgAction() {
    // Native serial action: log the click, dismiss the menu, set the
    // trigger entity, then open the panel (template observes it).
    var state = '/youtube/app/on_the_go_menu_trigger_state';
    return __otgFld(170382688, __concatParts([
      __otgWrap([1, 241780379, 1], 1),
      __otgWrap([1, 169495254, 423731020], new Uint8Array(0)),
      __otgWrap([1, 169495254, 204158123, 170382688], __concatParts([
        __otgWrap([1, 170382720], __concatParts([
          __otgFld(1, state),
          __otgFld(2, __concatParts([
            __otgFld(1, state), __otgFld(2, 1)]))
        ])),
        __otgWrap([1, 169495254, 138681778, 10], __concatParts([
          __otgFld(1, 1), __otgFld(3, __otgId)]))
      ]))
    ]));
  }
  function __otgButton(icon, label, command, id) {
    var parts = [
      __otgFld(2, icon),
      __otgFld(4, command),
      __otgFld(5, label)
    ];
    if (id) parts.push(__otgFld(17, 'id.player_controls.' + id + '.button'));
    else parts.push(__otgFld(28, 1), __otgFld(29, 1));
    return __otgFld(461054335, __concatParts(parts));
  }
  function __otgResourceId(updatePayload) {
    var resource = __otgPath(updatePayload, [196886555]);
    if (!resource) resource = __otgPath(updatePayload, [426171394]);
    if (!resource) return null;
    var fields = parse(resource);
    if (!fields) return null;
    var id = __otgUniq(fields, 1);
    return id ? __otgDec(id) : null;
  }
  // Rebind exact dependency-id byte strings anywhere nested in the
  // layout (upstream bindTemplateReferences, depth-capped; literal
  // text/opaque data that does not parse as protobuf is left alone).
  function __otgBindRefs(bytes, replacements, depth) {
    for (var i = 0; i < replacements.length; i++)
      if (__otgSame(bytes, replacements[i][0])) return replacements[i][1];
    if (depth >= 96) return bytes;
    var fields = parse(bytes);
    if (!fields) return bytes;
    var changed = false;
    var out = fields.map(function (f) {
      if (f.wire !== 2) return f;
      var sub = __otgBindRefs(f.payload, replacements, depth + 1);
      if (sub === f.payload) return f;
      changed = true;
      return __fld(f.num, sub);
    });
    return changed ? encode(out) : bytes;
  }
  // Returns { template, framework } or null. framework is the (maybe
  // extended) field-777 payload.
  function __otgPrepareResources(topFields) {
    var framework = __otgUniq(topFields, 777);
    if (!framework) return null;
    var fwFields = parse(framework);
    if (!fwFields) return null;
    var updates = __otgUniq(fwFields, 2);
    if (!updates) return null;
    var updateFields = parse(updates);
    if (!updateFields) return null;
    var available = Object.create(null), defined = Object.create(null);
    for (var i = 0; i < updateFields.length; i++) {
      var upd = updateFields[i];
      if (upd.num !== 1 || upd.wire !== 2) continue;
      var uid = __otgResourceId(upd.payload);
      if (uid) { available[uid] = true; defined[uid] = true; }
      var report = __otgPath(upd.payload, [328964737]);
      if (!report) continue;
      var reportFields = parse(report);
      if (!reportFields) return null;
      for (var j = 0; j < reportFields.length; j++) {
        var item = reportFields[j];
        if (item.num !== 1 || item.wire !== 2) continue;
        var name = __otgPath(item.payload, [1]);
        var itemFields = parse(item.payload);
        if (!itemFields) return null;
        var status = null;
        for (var k = 0; k < itemFields.length; k++)
          if (itemFields[k].num === 2 && itemFields[k].wire === 0) {
            status = __varVal(itemFields[k]);
            break;
          }
        // 1 = already available to the client; 2 = attached here.
        if (name && (status === 1 || status === 2))
          available[__otgDec(name)] = true;
      }
    }
    if (!__otgBundledCache) {
      __otgBundledCache = __otgB64Decode(__otgResourcesB64);
      if (!__otgBundledCache) return null;
    }
    var bundled = parse(__otgBundledCache);
    if (!bundled || !bundled.length) return null;
    var bundledIds = Object.create(null);
    var entries = [];
    for (var b = 0; b < bundled.length; b++) {
      if (bundled[b].num !== 1 || bundled[b].wire !== 2) return null;
      var bid = __otgResourceId(bundled[b].payload);
      var bres = __otgPath(bundled[b].payload, [196886555]);
      if (!bid || !bres) return null;
      bundledIds[bid] = true;
      entries.push({ id: bid, resource: bres });
    }
    var missing = [], template = __otgTemplate;
    for (var e = 0; e < entries.length; e++) {
      var resource = entries[e].resource, id = entries[e].id;
      var resFields = parse(resource);
      if (!resFields) return null;
      var replacements = [];
      for (var d = 0; d < resFields.length; d++) {
        var dep = resFields[d];
        if (dep.num !== 5 || dep.wire !== 2) continue;
        var depName = __otgDec(dep.payload);
        if (bundledIds[depName] || available[depName]) continue;
        // Match a public component by name; fragment ids (no '|')
        // have no interchangeable version and must match exactly.
        var bar = depName.indexOf('|');
        var prefix = bar >= 0 ? depName.slice(0, bar + 1) : '';
        var matches = [];
        if (prefix) {
          for (var key in available)
            if (key.slice(0, prefix.length) === prefix) matches.push(key);
        }
        // Android frameworkUpdates does not report the iOS layout's
        // public components (verified 2027-01-02 capture); attach the
        // bundled layouts anyway and let the client resolve deps from
        // its app bundle. Unmatched dep = keep original id.
        if (matches.length !== 1) continue;
        replacements.push([dep.payload, __encStr(matches[0])]);
      }
      if (replacements.length) {
        resource = __otgBindRefs(resource, replacements, 0);
        for (var r = 0; r < replacements.length; r++)
          if (__has(resource, replacements[r][0])) return null;
        var bound = __otgPath(resource, [2]);
        if (!bound) return null;
        // Separate cache identity for each rebound layout.
        var hash = 2166136261;
        for (var h = 0; h < bound.length; h++)
          hash = Math.imul(hash ^ bound[h], 16777619);
        var newId = id.split('|')[0] + '|' + (hash >>> 0).toString(16);
        var reboundFields = parse(resource);
        if (!reboundFields) return null;
        var kept = [];
        reboundFields.forEach(function (f) {
          if (f.num === 4) return;
          kept.push(f.num === 1 && f.wire === 2
            ? __fld(1, __encStr(newId)) : f);
        });
        resource = encode(kept);
        if (id === template) template = newId;
        id = newId;
      }
      if (!defined[id]) missing.push(__otgWrap([1, 196886555], resource));
    }
    var newFramework = framework;
    if (missing.length) {
      var extended = __concatParts([updates].concat(missing));
      newFramework = __otgRewrite(framework, [2], function () {
        return extended;
      });
      if (newFramework === framework) return null;
    }
    return { template: template, framework: newFramework };
  }
  // Returns the EngagementPanel payload (field-25 content) or null.
  function __otgMakePanel(topFields, sourceItem, template, speedCommand,
                          panelIds) {
    var content = __otgUniq(topFields, 7);
    if (!content) return null;
    var nextResult = __otgPath(content, [51779735]);
    if (!nextResult) return null;
    var nrFields = parse(nextResult);
    if (!nrFields) return null;
    var rawMeta = __otgFirst(nrFields, 4);
    var metadata = rawMeta ? __otgPath(rawMeta, [61479009]) : null;
    var endpoint = __otgFirst(topFields, 9);
    var video = endpoint ? __otgPath(endpoint, [48687757, 1]) : null;
    if (!metadata || !video) return null;
    var metadataVideo = __otgPath(metadata, [17]);
    var title = __otgPath(metadata, [1, 1, 1]);
    var author = __otgPath(metadata, [10, 1, 1]);
    var metaFields = parse(metadata);
    if (!metaFields) return null;
    var thumbnails = __otgUniq(metaFields, 2);
    // Android metadata has no field-17 video id (verified 2027-01-02
    // capture); only cross-check when present.
    if ((metadataVideo && !__otgSame(video, metadataVideo)) ||
        !/^[\w-]{11}$/.test(__otgDec(video)) || !title || !thumbnails)
      return null;
    var context = __otgPath(sourceItem, __otgContextPath);
    if (!context) return null;
    var theme = __otgPath(context, [6, 386334485, 1, 1, 1]);
    var capabilities = __otgPath(context, [6, 386334486, 1, 1]);
    if (!theme || !capabilities) return null;
    var transport = [
      [1, 6, 176991, 'youtube_fill_experimental/skip_previous_24pt',
        'Previous video', 'previous'],
      [2, 4, 176993, 'youtube_outline_experimental/skip10_back_24pt',
        'Rewind', 'seek.backward'],
      [3, 3, 176994, 'youtube_outline_experimental/skip10_forward_24pt',
        'Fast forward', 'seek.forward'],
      [4, 5, 176988, 'youtube_fill_experimental/skip_next_24pt',
        'Next video', 'next']
    ];
    var panelTarget = __concatParts([
      __otgFld(1, 1), __otgFld(3, __otgId)]);
    var thumbFields = parse(thumbnails);
    if (!thumbFields) return null;
    var thumbnailModel = encode(thumbFields.map(function (field) {
      if (field.num !== 1 || field.wire !== 2) return field;
      var parts = parse(field.payload);
      if (!parts) throw new Error('onTheGo thumbnails');
      return __fld(1, encode(parts.map(function (part) {
        if (part.wire === 0 && (part.num === 2 || part.num === 3)) {
          var v = __varVal(part);
          if (v === null || v > 9007199254740991)
            throw new Error('onTheGo thumbnail size');
          return __varFld(part.num + 2, v);
        }
        return part;
      })));
    }));
    var models = [
      __otgWrap([1, 1], title)
    ];
    if (author) models.push(__otgFld(2, author));
    models.push(__otgWrap([3, 2329], __concatParts(
      transport.map(function (t) {
        return __otgFld(t[0], __otgButton(t[3], t[4],
          __otgWrap([169495254, 327511066], __concatParts([
            __otgFld(1, t[1]), __otgFld(2, t[2])])), t[5]));
      }).concat([
        __otgFld(5, 'Play'),
        __otgFld(6, 'Pause'),
        __otgFld(7, 'Replay')
      ]))));
    models.push(__otgFld(5, thumbnailModel));
    models.push(__otgFld(6, __otgButton(
      'youtube_outline_experimental/headset_24pt',
      'Switch to audio mode',
      __otgWrap([169495254, 300135747, 2], panelTarget))));
    models.push(__otgFld(12, __otgButton(
      'youtube_outline_experimental/video_24pt',
      'Switch to video mode',
      __otgWrap([169495254, 300413109, 2], panelTarget))));
    if (speedCommand)
      models.push(__otgFld(9, __otgButton(
        'youtube_outline_experimental/speedometer_24pt',
        'Playback speed', speedCommand)));
    var chapters = null;
    panelIds.forEach(function (pid) {
      if (!chapters && (pid ===
          'engagement-panel-macro-markers-auto-chapters' || pid ===
          'engagement-panel-macro-markers-description-chapters'))
        chapters = pid;
    });
    if (chapters)
      models.push(__otgFld(8, __otgButton(
        'youtube_outline_experimental/view_list_24pt', 'Chapters',
        __otgWrap([169495254, 138681778], __concatParts([
          __otgFld(3, __otgId),
          __otgFld(10, __concatParts([
            __otgFld(1, 1), __otgFld(3, chapters)]))
        ])))));
    var subscriptions = [
      __otgFld(1, __concatParts([
        __otgFld(1, '/youtube/app/engagement_panel'),
        __otgFld(2, 470855422), __otgFld(3, 470855422)])),
      __otgFld(1, __concatParts([
        __otgFld(1, '/youtube/app/player_overlay'),
        __otgFld(2, 470855423), __otgFld(3, 470855423)]))
    ];
    [['menu_trigger', 14], ['audio_only', 18]].forEach(function (s) {
      subscriptions.push(__otgFld(1, __concatParts([
        __otgFld(1, '/youtube/app/on_the_go_' + s[0] + '_state'),
        __otgFld(3, 1), __otgFld(3, 2325), __otgFld(3, s[1])
      ])));
    });
    subscriptions.push(__otgFld(2, 413471385));
    var bindings = __concatParts([
      __otgFld(188490103, __concatParts(subscriptions)),
      __otgFld(212323971, __concatParts([
        __otgFld(1, 413471385), __otgFld(2, 5)])),
      __otgFld(386334485, __concatParts([
        __otgFld(1, __concatParts([
          __otgWrap([1, 1], theme), __otgFld(2, 4)])),
        __otgFld(2, 413471385)
      ])),
      __otgFld(386334486, __concatParts([
        __otgFld(1, __concatParts([
          __otgFld(1, capabilities), __otgFld(2, 6)])),
        __otgFld(2, 413471385)
      ]))
    ]);
    var renderer = __concatParts([
      __otgWrap([2, 138681548, 1, 1, 1], 'On-the-go'),
      __otgWrap([3, 49399797, 1, 50195462, 1, 153515154, 172660663],
        __concatParts([
          __otgWrap([1, 168777401], __concatParts([
            __otgWrap([3, 172035250, 1], template),
            __otgWrap([5, 413471385, 1, 2325], __concatParts(models)),
            __otgFld(6, bindings)
          ])),
          __otgWrap([2, 183314536, 1], template)
        ])),
      __otgFld(5, 282218),
      __otgFld(6, 1),
      __otgFld(15, 1),
      __otgFld(17, 3),
      __otgFld(18, panelTarget),
      __otgFld(20, 1),
      __otgFld(21, 2),
      __otgFld(21, 1),
      __otgFld(36, 2)
    ]);
    return encode([__fld(138681066, renderer)]);
  }
  // Replace every exact string payload `from` with `to`, recursively.
  function __otgReplaceString(bytes, from, to, depth) {
    if (__otgSame(bytes, from)) return to;
    if (depth > 24) return bytes;
    var fields = parse(bytes);
    if (!fields) return bytes;
    var changed = false;
    var out = fields.map(function (f) {
      if (f.wire !== 2) return f;
      var sub = __otgReplaceString(f.payload, from, to, depth + 1);
      if (sub === f.payload) return f;
      changed = true;
      return __fld(f.num, sub);
    });
    return changed ? encode(out) : bytes;
  }
  // Replace get_panel subcommands (443434441) with local panel-open
  // (138681778 {1:1, 3:panelId}), recursively; also inject a
  // menu-trigger entity update as a serial entry when the Android
  // serial shape (174116574 repeated field 1) is present.
  function __otgSwapPanelCommand(bytes, depth) {
    if (depth > 24) return bytes;
    var fields = parse(bytes);
    if (!fields) return bytes;
    var changed = false;
    var out = fields.map(function (f) {
      if (f.wire !== 2) return f;
      if (f.num === 443434441) {
        changed = true;
        return __fld(138681778, __concatParts([
          __otgFld(1, 1), __otgFld(3, __otgId)]));
      }
      var sub = __otgSwapPanelCommand(f.payload, depth + 1);
      if (f.num === 174116574) {
        var serial = parse(sub);
        if (serial && serial.some(function (e) {
              return e.num === 1 && e.wire === 2; })) {
          var state = '/youtube/app/on_the_go_menu_trigger_state';
          var trigger = __otgWrap([204158123, 170382688, 1, 170382720],
            __concatParts([
              __otgFld(1, state),
              __otgFld(2, __concatParts([
                __otgFld(1, state), __otgFld(2, 1)]))
            ]));
          var entries = serial.slice();
          entries.splice(1, 0, __fld(1, trigger));
          sub = encode(entries);
          changed = true;
          return __fld(f.num, sub);
        }
      }
      if (sub === f.payload) return f;
      changed = true;
      return __fld(f.num, sub);
    });
    return changed ? encode(out) : bytes;
  }
  // Next message -> new bytes, or null on any mismatch.
  function __otgEnableNext(bytes) {
    var top = parse(bytes);
    if (!top) return null;
    var overlay = __otgUniq(top, 14);
    if (!overlay) return null;
    var renderer = __otgPath(overlay, [78882851]);
    if (!renderer) return null;
    var rendererFields = parse(renderer);
    if (!rendererFields) return null;
    var overflow = __otgUniq(rendererFields, 2);
    if (!overflow) return null;
    var panelIds = [], panelCount = 0;
    for (var i = 0; i < top.length; i++) {
      if (top[i].num !== 25) continue;
      if (top[i].wire !== 2) return null;
      panelCount++;
      var pid = __otgPanelId(top[i].payload);
      if (pid === __otgId) return null;
      panelIds.push(pid);
    }
    var menu = __otgPath(overflow, [66439850]);
    if (!menu) return null;
    var menuFields = parse(menu);
    if (!menuFields) return null;
    var source = null, speed = null, insertion = menuFields.length;
    var nativeIndex = -1;
    for (var m = 0; m < menuFields.length; m++) {
      var item = menuFields[m];
      if (item.num !== 1 || item.wire !== 2) continue;
      var model = __otgPath(item.payload, __otgModelPath);
      if (!model) continue;
      var modelFields = parse(model);
      if (!modelFields) continue;
      var state = __otgUniq(modelFields, 10);
      if (!state) continue;
      var menuId = __otgDec(state);
      // Android already ships a native 外出模式 item whose command
      // opens the PApremium_upsell paywall panel (verified 2027-01-02
      // capture); rewrite it in place instead of bailing/inserting.
      if (menuId === __otgMenuId) nativeIndex = m;
      if (__otgEndsWith(menuId, '/menu_item_additional_settings'))
        insertion = m;
      if (!source) source = item.payload;
      if (__otgEndsWith(menuId, '/menu_item_playback_speed')) {
        var commands = __otgPath(model, [4, 4, 170382688]);
        if (commands) {
          var commandFields = parse(commands);
          if (commandFields) commandFields.forEach(function (command) {
            if (command.num === 1 && command.wire === 2 &&
                __otgPath(command.payload, [169495254, 443434441]))
              speed = command.payload;
          });
        }
        // Android shape: model field4.4 is the whole 169495254 command.
        if (!speed) speed = __otgPath(model, [4, 4]);
      }
    }
    if (!source) return null;
    var resources = __otgPrepareResources(top);
    if (!resources) return null;
    var panel = __otgMakePanel(top, source, resources.template, speed,
      panelIds);
    if (!panel) return null;
    var entry;
    if (nativeIndex >= 0) {
      // Native Android item: point its panel-open command at our
      // synthetic panel and drop the Premium subtitle (model field
      // 25). Label/icon/tracking stay native.
      entry = __otgRewrite(menuFields[nativeIndex].payload,
        __otgModelPath, function (model) {
          var fields = parse(model);
          if (!fields) throw new Error('onTheGo native model');
          var kept = fields.filter(function (f) { return f.num !== 25; });
          var out = encode(kept);
          // The native command is a server get_panel fetch
          // (443434441); pointing it at the synthetic id makes the
          // client request get_panel('on-the-go'), which the server
          // rejects 400 and nothing renders (verified 2027-01-02
          // captures 10330/10335). Swap that subcommand for the
          // local panel-open command (138681778) so the preloaded
          // field-25 panel opens on-device, and set the menu
          // trigger entity the template observes.
          out = __otgSwapPanelCommand(out, 0);
          if (__has(out, __encStr('PApremium_upsell')) ||
              !__has(out, __tagBytes(138681778)))
            throw new Error('onTheGo native paywall not replaced');
          return out;
        });
    } else {
    entry = __otgRewrite(source, __otgModelPath, function (model) {
      var fields = parse(model);
      if (!fields) throw new Error('onTheGo menu model');
      var kept = fields.filter(function (f) {
        return f.num === 1 || f.num === 2 || f.num === 13 || f.num === 17;
      }).map(function (f) { return encode([f]); });
      kept.push(__otgFld(4, __concatParts([
        __otgFld(2, 'youtube_outline_experimental/headset_24pt'),
        __otgFld(3, 'On-the-go'),
        __otgFld(4, __otgAction())
      ])));
      kept.push(__otgFld(10, __otgMenuId));
      kept.push(__otgFld(12, 1));
      return __concatParts(kept);
    });
    entry = __otgRewrite(entry,
      __otgContextPath.concat([6, 188490103, 1, 1]),
      function () { return __encStr(__otgMenuId); });
    entry = __otgRewrite(entry, [153515154, 3, 396644439, 1],
      function () { return __encStr('menu_item_on_the_go'); });
    }
    var newMenuFields = menuFields.slice();
    if (nativeIndex >= 0) newMenuFields[nativeIndex] = __fld(1, entry);
    else newMenuFields.splice(insertion, 0, __fld(1, entry));
    var newMenu = encode(newMenuFields);
    var newOverflow = __otgRewrite(overflow, [66439850], function () {
      return newMenu;
    });
    if (newOverflow === overflow) return null;
    var newRenderer = encode(rendererFields.map(function (f) {
      return f.num === 2 && f.wire === 2 ? __fld(2, newOverflow) : f;
    }));
    var newOverlay = __otgRewrite(overlay, [78882851], function () {
      return newRenderer;
    });
    if (newOverlay === overlay) return null;
    // Replace 14/777 in place, append the panel last (upstream
    // encodeMessage order for a newly appended repeated field).
    var outFields = top.map(function (f) {
      if (f.num === 14 && f.wire === 2) return __fld(14, newOverlay);
      if (f.num === 777 && f.wire === 2)
        return __fld(777, resources.framework);
      return f;
    });
    outFields.push(__fld(25, panel));
    var out = encode(outFields);
    // Sanity: result re-parses and carries both injected markers.
    if (!parse(out) || !__has(out, __encStr(__otgMenuId)) ||
        !__has(out, __encStr(__otgTemplate.split('|')[0])))
      return null;
    return out;
  }
  function __enableOnTheGo(bytes) {
    try {
      if (!bytes || !bytes.length || bytes.length > 8388608) return bytes;
      if (!__args().onTheGo) return bytes;
      if (!__has(bytes, __encStr('menu_item_playback_speed'))) return bytes;
      var top = parse(bytes);
      if (!top) return bytes;
      var isNext = top.some(function (f) {
        return f.num === 14 && f.wire === 2;
      });
      if (isNext) return __otgEnableNext(bytes) || bytes;
      // get_watch Watch wrapper: 1 contents (repeated) -> 3 next.
      var changed = false;
      var outFields = top.map(function (f) {
        if (f.num !== 1 || f.wire !== 2) return f;
        var contentFields = parse(f.payload);
        if (!contentFields) return f;
        var next = __otgUniq(contentFields, 3);
        if (!next) return f;
        var enabled = __otgEnableNext(next);
        if (!enabled) return f;
        changed = true;
        return __fld(1, encode(contentFields.map(function (c) {
          return c.num === 3 && c.wire === 2 ? __fld(3, enabled) : c;
        })));
      });
      return changed ? encode(outFields) : bytes;
    } catch (e) {
      return bytes;
    }
  }

  // --- YouTube Music lyrics translation (browse, MPLYt marker) ---
  // Renderer fields borrowed from your98k: timed lyrics 465160965
  // {4:content{1:runs{1:text},2:footer}}, description fallback
  // 221496734 {3:description{1:runs{1:text}},10:footer}. Translation
  // via Sirius Volcengine->Caiyun->gtx chain (not their gtx-only).
  // Bilingual append: original line + translated line. Fail-open.
  function __lyricRuns(renderer, contentNum) {
    var fields = parse(renderer);
    if (!fields) return null;
    var content = __getFld(fields, contentNum);
    if (!content) return null;
    var cf = parse(content);
    if (!cf) return null;
    var runs = [], dec = new TextDecoder();
    cf.forEach(function (f) {
      if (f.num !== 1 || f.wire !== 2) return;
      var rf = parse(f.payload);
      var text = '';
      if (rf) {
        var t = __getFld(rf, 1);
        if (t) text = dec.decode(t);
      }
      runs.push({ field: f, parts: rf, text: text });
    });
    return runs.length ? { fields: fields, contentFields: cf, runs: runs } : null;
  }
  function __rebuildLyrics(parsed, contentNum, translated, footerNum) {
    var enc = new TextEncoder(), changed = false;
    parsed.runs.forEach(function (run, i) {
      var seg = translated[i];
      if (!seg || !run.parts || seg === run.text) return;
      var newText = run.text ? run.text + '\n' + seg : seg;
      var parts = run.parts.filter(function (x) { return x.num !== 1; });
      parts.unshift(__fld(1, enc.encode(newText)));
      run.field.payload = encode(parts);
      changed = true;
    });
    if (!changed) return null;
    var content = encode(parsed.contentFields);
    var out = parsed.fields.map(function (f) {
      return f.num === contentNum && f.wire === 2
        ? __fld(contentNum, content) : f;
    });
    return encode(out);
  }
  function __rewriteTarget(bytes, target, transform, depth) {
    if (depth > 12) return bytes;
    var fields = parse(bytes);
    if (!fields) return bytes;
    var changed = false;
    fields.forEach(function (f) {
      if (f.wire !== 2) return;
      if (f.num === target) {
        var out = transform(f.payload);
        if (out && out !== f.payload) { f.payload = out; changed = true; }
      } else if (f.payload.length > 8 &&
                 __has(f.payload, __tagBytes(target))) {
        var sub = __rewriteTarget(f.payload, target, transform, depth + 1);
        if (sub !== f.payload) { f.payload = sub; changed = true; }
      }
    });
    return changed ? encode(fields) : bytes;
  }
  function __translateLyrics(bytes, result) {
    __asyncPending = true;
    var lang = __args().lyricLang || 'zh-Hans';
    var guard = setTimeout(function () { __doneOnce(result); }, 45000);
    function finish(outBytes) {
      clearTimeout(guard);
      if (!outBytes || outBytes === bytes) return __doneOnce(result);
      var next = {};
      if (result) for (var k in result) next[k] = result[k];
      next.body = outBytes;
      __doneOnce(next);
    }
    // Collect first timed-lyrics renderer; fall back to description.
    var collected = null, contentNum = 4, target = 465160965;
    __rewriteTarget(bytes, target, function (payload) {
      if (!collected) collected = __lyricRuns(payload, 4);
      return null;
    }, 0);
    if (!collected) {
      target = 221496734; contentNum = 3;
      __rewriteTarget(bytes, target, function (payload) {
        if (!collected) collected = __lyricRuns(payload, 3);
        return null;
      }, 0);
    }
    if (!collected) return finish(null);
    var lines = collected.runs.map(function (r) { return r.text; });
    var todoIdx = [], todo = [];
    lines.forEach(function (line, i) {
      if (line && line.trim() && !__isChinese(line)) {
        todoIdx.push(i); todo.push(line);
      }
    });
    if (!todo.length) return finish(null);
    var expanded = __expandLines(todo);
    var batches = [], cur = [], curLen = 0;
    expanded.flat.forEach(function (line) {
      if (cur.length && curLen + line.length > 3500) {
        batches.push(cur); cur = []; curLen = 0;
      }
      cur.push(line); curLen += line.length + 1;
    });
    if (cur.length) batches.push(cur);
    var results = [], bi = 0;
    (function nextBatch() {
      if (__finished) return;
      if (bi >= batches.length) {
        var rebuiltLines = expanded.rebuild(results);
        var translated = lines.slice();
        todoIdx.forEach(function (idx, i) { translated[idx] = rebuiltLines[i]; });
        var done = false;
        var out = __rewriteTarget(bytes, target, function (payload) {
          if (done) return null;
          var parsed = __lyricRuns(payload, contentNum);
          if (!parsed) return null;
          done = true;
          return __rebuildLyrics(parsed, contentNum, translated);
        }, 0);
        return finish(out);
      }
      __translateBatch(batches[bi], '', lang, function (out) {
        if (!out || out.length !== batches[bi].length) return finish(null);
        results = results.concat(out);
        bi++;
        nextBatch();
      });
    })();
  }
  function __isLyricBrowse(bytes) {
    var lang = __args().lyricLang;
    return lang && lang !== 'off' &&
      /\/youtubei\/v1\/browse(\?|$)/.test(__ttUrl) &&
      __has(bytes, __markers.mplyt) &&
      (__has(bytes, __tagBytes(465160965)) ||
       __has(bytes, __tagBytes(221496734)));
  }
  function __labelFixResult(result) {
    try {
      var raw = result && result.body != null ? result.body
        : ($response.bodyBytes != null ? $response.bodyBytes : $response.body);
      if (typeof raw === 'string') {
        if (!/\/youtubei\/v1\/next(\?|$)/.test(__ttUrl) ||
            (raw.indexOf('翻译成英语') === -1 &&
             raw.indexOf('查看原文（由 Google 翻译）') === -1)) return result;
        var nextS = {};
        if (result) for (var k in result) nextS[k] = result[k];
        nextS.body = raw.split('翻译成英语').join('翻译成中文')
          .split('查看原文（由 Google 翻译）').join('查看原文');
        return nextS;
      }
      var bytes = __toBytes(raw);
      if (!bytes) return result;
      var out = bytes;
      var ep = __ttUrl.match(/\/youtubei\/v1\/([a-z_\/]+?)(\?|$)/);
      var name = ep ? ep[1] : '';
      if (name === 'player' || name === 'get_watch')
        out = __defaultCaptions(out);
      if (name === 'browse' || name === 'next' || name === 'player' ||
          name === 'get_watch' || name === 'search' || name === 'guide' ||
          name === 'streaming_browse' ||
          name === 'reel/reel_watch_sequence') {
        out = __contentTransform(out);
        if (__args().onTheGo && typeof __enableOnTheGo === 'function' &&
            (name === 'next' || name === 'get_watch'))
          out = __enableOnTheGo(out);
      }
      if (name === 'next') out = __fixLabels(__injectButtons(out));
      if (out === bytes) return result;
      var next = {};
      if (result) for (var k2 in result) next[k2] = result[k2];
      next.body = out;
      return next;
    } catch (e) { return result; }
  }
  if (__commentMatch) {
    globalThis.$done = function () {};
    try { __translateComment(); }
    catch (e) { console.log('yt comment translate error: ' + e); __doneOnce({}); }
  } else if (__ttMatch) {
    // Swallow upstream $done; translation finishes the response.
    globalThis.$done = function () {};
    globalThis.__ytCombinedFallback = function () {};
    try { __translateTimedtext(); }
    catch (e) { console.log('yt translate error: ' + e); __doneOnce({}); }
  } else {
  globalThis.$done = function (result) {
    if (__finished) return;
    var processed = __labelFixResult(__strip(result || {}));
    try {
      var rawB = processed && processed.body != null ? processed.body
        : ($response.bodyBytes != null ? $response.bodyBytes : $response.body);
      var bytesB = __toBytes(rawB);
      if (bytesB && __isLyricBrowse(bytesB)) {
        __translateLyrics(bytesB, processed);
        return;
      }
    } catch (e) { console.log('yt lyric error: ' + e); }
    __doneOnce(processed);
  };
  }
  globalThis.__ytCombinedFallback = function (e) {
    if (__asyncPending) return;
    console.log('yt-combined Maasea error, strip-only fallback: ' + e);
    __doneOnce(__strip({}));
  };
})();
try {
// Build: 2026/7/19 16:16:39
(()=>{var fi=Object.create;var Me=Object.defineProperty;var di=Object.getOwnPropertyDescriptor;var pi=Object.getOwnPropertyNames;var yi=Object.getPrototypeOf,hi=Object.prototype.hasOwnProperty;var mi=(l,e,t)=>e in l?Me(l,e,{enumerable:!0,configurable:!0,writable:!0,value:t}):l[e]=t;var gi=(l,e)=>()=>(e||l((e={exports:{}}).exports,e),e.exports);var bi=(l,e,t,n)=>{if(e&&typeof e=="object"||typeof e=="function")for(let i of pi(e))!hi.call(l,i)&&i!==t&&Me(l,i,{get:()=>e[i],enumerable:!(n=di(e,i))||n.enumerable});return l};var g=(l,e,t)=>(t=l!=null?fi(yi(l)):{},bi(e||!l||!l.__esModule?Me(t,"default",{value:l,enumerable:!0}):t,l));var pe=(l,e,t)=>(mi(l,typeof e!="symbol"?e+"":e,t),t);var h=gi(Nr=>{"use strict";(function(l){function e(){}function t(){}var n=String.fromCharCode,i={}.toString,r=i.call(l.SharedArrayBuffer),c=i(),o=l.Uint8Array,s=o||Array,a=o?ArrayBuffer:s,u=a.isView||function(I){return I&&"length"in I},B=i.call(a.prototype);a=t.prototype;var w=l.TextEncoder,b=new(o?Uint16Array:s)(32);e.prototype.decode=function(I){if(!u(I)){var $=i.call(I);if($!==B&&$!==r&&$!==c)throw TypeError("Failed to execute 'decode' on 'TextDecoder': The provided value is not of type '(ArrayBuffer or ArrayBufferView)'");I=o?new s(I):I||[]}for(var N=$="",k=0,C=I.length|0,de=C-32|0,U,S,A=0,J=0,V,j=0,M=-1;k<C;){for(U=k<=de?32:C-k|0;j<U;k=k+1|0,j=j+1|0){switch(S=I[k]&255,S>>4){case 15:if(V=I[k=k+1|0]&255,V>>6!==2||247<S){k=k-1|0;break}A=(S&7)<<6|V&63,J=5,S=256;case 14:V=I[k=k+1|0]&255,A<<=6,A|=(S&15)<<6|V&63,J=V>>6===2?J+4|0:24,S=S+256&768;case 13:case 12:V=I[k=k+1|0]&255,A<<=6,A|=(S&31)<<6|V&63,J=J+7|0,k<C&&V>>6===2&&A>>J&&1114112>A?(S=A,A=A-65536|0,0<=A&&(M=(A>>10)+55296|0,S=(A&1023)+56320|0,31>j?(b[j]=M,j=j+1|0,M=-1):(V=M,M=S,S=V))):(S>>=8,k=k-S-1|0,S=65533),A=J=0,U=k<=de?32:C-k|0;default:b[j]=S;continue;case 11:case 10:case 9:case 8:}b[j]=65533}if(N+=n(b[0],b[1],b[2],b[3],b[4],b[5],b[6],b[7],b[8],b[9],b[10],b[11],b[12],b[13],b[14],b[15],b[16],b[17],b[18],b[19],b[20],b[21],b[22],b[23],b[24],b[25],b[26],b[27],b[28],b[29],b[30],b[31]),32>j&&(N=N.slice(0,j-32|0)),k<C){if(b[0]=M,j=~M>>>31,M=-1,N.length<$.length)continue}else M!==-1&&(N+=n(M));$+=N,N=""}return $},a.encode=function(I){I=I===void 0?"":""+I;var $=I.length|0,N=new s(($<<1)+8|0),k,C=0,de=!o;for(k=0;k<$;k=k+1|0,C=C+1|0){var U=I.charCodeAt(k)|0;if(127>=U)N[C]=U;else{if(2047>=U)N[C]=192|U>>6;else{e:{if(55296<=U)if(56319>=U){var S=I.charCodeAt(k=k+1|0)|0;if(56320<=S&&57343>=S){if(U=(U<<10)+S-56613888|0,65535<U){N[C]=240|U>>18,N[C=C+1|0]=128|U>>12&63,N[C=C+1|0]=128|U>>6&63,N[C=C+1|0]=128|U&63;continue}break e}U=65533}else 57343>=U&&(U=65533);!de&&k<<1<C&&k<<1<(C-7|0)&&(de=!0,S=new s(3*$),S.set(N),N=S)}N[C]=224|U>>12,N[C=C+1|0]=128|U>>6&63}N[C=C+1|0]=128|U&63}}return o?N.subarray(0,C):N.slice(0,C)},w||(l.TextDecoder=e,l.TextEncoder=t)})(""+void 0==typeof global?""+void 0==typeof globalThis?Nr:globalThis:global)});var Wc=g(h(),1);var tc=g(h(),1);var jo=g(h());var Xi=g(h());function Be(l){let e=typeof l;if(e=="object"){if(Array.isArray(l))return"array";if(l===null)return"null"}return e}function Sr(l){return l!==null&&typeof l=="object"&&!Array.isArray(l)}var Yi=g(h()),v="ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/".split(""),Ie=[];for(let l=0;l<v.length;l++)Ie[v[l].charCodeAt(0)]=l;Ie["-".charCodeAt(0)]=v.indexOf("+");Ie["_".charCodeAt(0)]=v.indexOf("/");function Te(l){let e=l.length*3/4;l[l.length-2]=="="?e-=2:l[l.length-1]=="="&&(e-=1);let t=new Uint8Array(e),n=0,i=0,r,c=0;for(let o=0;o<l.length;o++){if(r=Ie[l.charCodeAt(o)],r===void 0)switch(l[o]){case"=":i=0;case`
`:case"\r":case"	":case" ":continue;default:throw Error("invalid base64 string.")}switch(i){case 0:c=r,i=1;break;case 1:t[n++]=c<<2|(r&48)>>4,c=r,i=2;break;case 2:t[n++]=(c&15)<<4|(r&60)>>2,c=r,i=3;break;case 3:t[n++]=(c&3)<<6|r,i=0;break}}if(i==1)throw Error("invalid base64 string.");return t.subarray(0,n)}function Q(l){let e="",t=0,n,i=0;for(let r=0;r<l.length;r++)switch(n=l[r],t){case 0:e+=v[n>>2],i=(n&3)<<4,t=1;break;case 1:e+=v[i|n>>4],i=(n&15)<<2,t=2;break;case 2:e+=v[i|n>>6],e+=v[n&63],t=0;break}return t&&(e+=v[i],e+="=",t==1&&(e+="=")),e}var Zi=g(h()),d;(function(l){l.symbol=Symbol.for("protobuf-ts/unknown"),l.onRead=(t,n,i,r,c)=>{(e(n)?n[l.symbol]:n[l.symbol]=[]).push({no:i,wireType:r,data:c})},l.onWrite=(t,n,i)=>{for(let{no:r,wireType:c,data:o}of l.list(n))i.tag(r,c).raw(o)},l.list=(t,n)=>{if(e(t)){let i=t[l.symbol];return n?i.filter(r=>r.no==n):i}return[]},l.last=(t,n)=>l.list(t,n).slice(-1)[0];let e=t=>t&&Array.isArray(t[l.symbol])})(d||(d={}));var f;(function(l){l[l.Varint=0]="Varint",l[l.Bit64=1]="Bit64",l[l.LengthDelimited=2]="LengthDelimited",l[l.StartGroup=3]="StartGroup",l[l.EndGroup=4]="EndGroup",l[l.Bit32=5]="Bit32"})(f||(f={}));var la=g(h());var ra=g(h());var ea=g(h());function Or(){let l=0,e=0;for(let n=0;n<28;n+=7){let i=this.buf[this.pos++];if(l|=(i&127)<<n,!(i&128))return this.assertBounds(),[l,e]}let t=this.buf[this.pos++];if(l|=(t&15)<<28,e=(t&112)>>4,!(t&128))return this.assertBounds(),[l,e];for(let n=3;n<=31;n+=7){let i=this.buf[this.pos++];if(e|=(i&127)<<n,!(i&128))return this.assertBounds(),[l,e]}throw new Error("invalid varint")}function xe(l,e,t){for(let r=0;r<28;r=r+7){let c=l>>>r,o=!(!(c>>>7)&&e==0),s=(o?c|128:c)&255;if(t.push(s),!o)return}let n=l>>>28&15|(e&7)<<4,i=!!(e>>3);if(t.push((i?n|128:n)&255),!!i){for(let r=3;r<31;r=r+7){let c=e>>>r,o=!!(c>>>7),s=(o?c|128:c)&255;if(t.push(s),!o)return}t.push(e>>>31&1)}}var Ce=(1<<16)*(1<<16);function ve(l){let e=l[0]=="-";e&&(l=l.slice(1));let t=1e6,n=0,i=0;function r(c,o){let s=Number(l.slice(c,o));i*=t,n=n*t+s,n>=Ce&&(i=i+(n/Ce|0),n=n%Ce)}return r(-24,-18),r(-18,-12),r(-12,-6),r(-6),[e,n,i]}function We(l,e){if(e>>>0<=2097151)return""+(Ce*e+(l>>>0));let t=l&16777215,n=(l>>>24|e<<8)>>>0&16777215,i=e>>16&65535,r=t+n*6777216+i*6710656,c=n+i*8147497,o=i*2,s=1e7;r>=s&&(c+=Math.floor(r/s),r%=s),c>=s&&(o+=Math.floor(c/s),c%=s);function a(u,B){let w=u?String(u):"";return B?"0000000".slice(w.length)+w:w}return a(o,0)+a(c,o)+a(r,1)}function Ge(l,e){if(l>=0){for(;l>127;)e.push(l&127|128),l=l>>>7;e.push(l)}else{for(let t=0;t<9;t++)e.push(l&127|128),l=l>>7;e.push(1)}}function Pr(){let l=this.buf[this.pos++],e=l&127;if(!(l&128))return this.assertBounds(),e;if(l=this.buf[this.pos++],e|=(l&127)<<7,!(l&128))return this.assertBounds(),e;if(l=this.buf[this.pos++],e|=(l&127)<<14,!(l&128))return this.assertBounds(),e;if(l=this.buf[this.pos++],e|=(l&127)<<21,!(l&128))return this.assertBounds(),e;l=this.buf[this.pos++],e|=(l&15)<<28;for(let t=5;l&128&&t<10;t++)l=this.buf[this.pos++];if(l&128)throw new Error("invalid varint");return this.assertBounds(),e>>>0}var x;function ki(){let l=new DataView(new ArrayBuffer(8));x=globalThis.BigInt!==void 0&&typeof l.getBigInt64=="function"&&typeof l.getBigUint64=="function"&&typeof l.setBigInt64=="function"&&typeof l.setBigUint64=="function"?{MIN:BigInt("-9223372036854775808"),MAX:BigInt("9223372036854775807"),UMIN:BigInt("0"),UMAX:BigInt("18446744073709551615"),C:BigInt,V:l}:void 0}ki();function Ur(l){if(!l)throw new Error("BigInt unavailable, see https://github.com/timostamm/protobuf-ts/blob/v1.0.8/MANUAL.md#bigint-support")}var Er=/^-?[0-9]+$/,Se=4294967296,Ne=2147483648,Oe=class{constructor(e,t){this.lo=e|0,this.hi=t|0}isZero(){return this.lo==0&&this.hi==0}toNumber(){let e=this.hi*Se+(this.lo>>>0);if(!Number.isSafeInteger(e))throw new Error("cannot convert to safe number");return e}},O=class extends Oe{static from(e){if(x)switch(typeof e){case"string":if(e=="0")return this.ZERO;if(e=="")throw new Error("string is no integer");e=x.C(e);case"number":if(e===0)return this.ZERO;e=x.C(e);case"bigint":if(!e)return this.ZERO;if(e<x.UMIN)throw new Error("signed value for ulong");if(e>x.UMAX)throw new Error("ulong too large");return x.V.setBigUint64(0,e,!0),new O(x.V.getInt32(0,!0),x.V.getInt32(4,!0))}else switch(typeof e){case"string":if(e=="0")return this.ZERO;if(e=e.trim(),!Er.test(e))throw new Error("string is no integer");let[t,n,i]=ve(e);if(t)throw new Error("signed value for ulong");return new O(n,i);case"number":if(e==0)return this.ZERO;if(!Number.isSafeInteger(e))throw new Error("number is no integer");if(e<0)throw new Error("signed value for ulong");return new O(e,e/Se)}throw new Error("unknown value "+typeof e)}toString(){return x?this.toBigInt().toString():We(this.lo,this.hi)}toBigInt(){return Ur(x),x.V.setInt32(0,this.lo,!0),x.V.setInt32(4,this.hi,!0),x.V.getBigUint64(0,!0)}};O.ZERO=new O(0,0);var T=class extends Oe{static from(e){if(x)switch(typeof e){case"string":if(e=="0")return this.ZERO;if(e=="")throw new Error("string is no integer");e=x.C(e);case"number":if(e===0)return this.ZERO;e=x.C(e);case"bigint":if(!e)return this.ZERO;if(e<x.MIN)throw new Error("signed long too small");if(e>x.MAX)throw new Error("signed long too large");return x.V.setBigInt64(0,e,!0),new T(x.V.getInt32(0,!0),x.V.getInt32(4,!0))}else switch(typeof e){case"string":if(e=="0")return this.ZERO;if(e=e.trim(),!Er.test(e))throw new Error("string is no integer");let[t,n,i]=ve(e);if(t){if(i>Ne||i==Ne&&n!=0)throw new Error("signed long too small")}else if(i>=Ne)throw new Error("signed long too large");let r=new T(n,i);return t?r.negate():r;case"number":if(e==0)return this.ZERO;if(!Number.isSafeInteger(e))throw new Error("number is no integer");return e>0?new T(e,e/Se):new T(-e,-e/Se).negate()}throw new Error("unknown value "+typeof e)}isNegative(){return(this.hi&Ne)!==0}negate(){let e=~this.hi,t=this.lo;return t?t=~t+1:e+=1,new T(t,e)}toString(){if(x)return this.toBigInt().toString();if(this.isNegative()){let e=this.negate();return"-"+We(e.lo,e.hi)}return We(this.lo,this.hi)}toBigInt(){return Ur(x),x.V.setInt32(0,this.lo,!0),x.V.setInt32(4,this.hi,!0),x.V.getBigInt64(0,!0)}};T.ZERO=new T(0,0);var Fr={readUnknownField:!0,readerFactory:l=>new Ke(l)};function Lr(l){return l?Object.assign(Object.assign({},Fr),l):Fr}var Ke=class{constructor(e,t){this.varint64=Or,this.uint32=Pr,this.buf=e,this.len=e.length,this.pos=0,this.view=new DataView(e.buffer,e.byteOffset,e.byteLength),this.textDecoder=t??new TextDecoder("utf-8",{fatal:!0,ignoreBOM:!0})}tag(){let e=this.uint32(),t=e>>>3,n=e&7;if(t<=0||n<0||n>5)throw new Error("illegal tag: field no "+t+" wire type "+n);return[t,n]}skip(e){let t=this.pos;switch(e){case f.Varint:for(;this.buf[this.pos++]&128;);break;case f.Bit64:this.pos+=4;case f.Bit32:this.pos+=4;break;case f.LengthDelimited:let n=this.uint32();this.pos+=n;break;case f.StartGroup:let i;for(;(i=this.tag()[1])!==f.EndGroup;)this.skip(i);break;default:throw new Error("cant skip wire type "+e)}return this.assertBounds(),this.buf.subarray(t,this.pos)}assertBounds(){if(this.pos>this.len)throw new RangeError("premature EOF")}int32(){return this.uint32()|0}sint32(){let e=this.uint32();return e>>>1^-(e&1)}int64(){return new T(...this.varint64())}uint64(){return new O(...this.varint64())}sint64(){let[e,t]=this.varint64(),n=-(e&1);return e=(e>>>1|(t&1)<<31)^n,t=t>>>1^n,new T(e,t)}bool(){let[e,t]=this.varint64();return e!==0||t!==0}fixed32(){return this.view.getUint32((this.pos+=4)-4,!0)}sfixed32(){return this.view.getInt32((this.pos+=4)-4,!0)}fixed64(){return new O(this.sfixed32(),this.sfixed32())}sfixed64(){return new T(this.sfixed32(),this.sfixed32())}float(){return this.view.getFloat32((this.pos+=4)-4,!0)}double(){return this.view.getFloat64((this.pos+=8)-8,!0)}bytes(){let e=this.uint32(),t=this.pos;return this.pos+=e,this.assertBounds(),this.buf.subarray(t,t+e)}string(){return this.textDecoder.decode(this.bytes())}};var ha=g(h());var ua=g(h());function R(l,e){if(!l)throw new Error(e)}var Ri=34028234663852886e22,wi=-34028234663852886e22,Bi=4294967295,Ii=2147483647,Ti=-2147483648;function H(l){if(typeof l!="number")throw new Error("invalid int 32: "+typeof l);if(!Number.isInteger(l)||l>Ii||l<Ti)throw new Error("invalid int 32: "+l)}function X(l){if(typeof l!="number")throw new Error("invalid uint 32: "+typeof l);if(!Number.isInteger(l)||l>Bi||l<0)throw new Error("invalid uint 32: "+l)}function ee(l){if(typeof l!="number")throw new Error("invalid float 32: "+typeof l);if(Number.isFinite(l)&&(l>Ri||l<wi))throw new Error("invalid float 32: "+l)}var Ar={writeUnknownFields:!0,writerFactory:()=>new He};function Dr(l){return l?Object.assign(Object.assign({},Ar),l):Ar}var He=class{constructor(e){this.stack=[],this.textEncoder=e??new TextEncoder,this.chunks=[],this.buf=[]}finish(){this.chunks.push(new Uint8Array(this.buf));let e=0;for(let i=0;i<this.chunks.length;i++)e+=this.chunks[i].length;let t=new Uint8Array(e),n=0;for(let i=0;i<this.chunks.length;i++)t.set(this.chunks[i],n),n+=this.chunks[i].length;return this.chunks=[],t}fork(){return this.stack.push({chunks:this.chunks,buf:this.buf}),this.chunks=[],this.buf=[],this}join(){let e=this.finish(),t=this.stack.pop();if(!t)throw new Error("invalid state, fork stack empty");return this.chunks=t.chunks,this.buf=t.buf,this.uint32(e.byteLength),this.raw(e)}tag(e,t){return this.uint32((e<<3|t)>>>0)}raw(e){return this.buf.length&&(this.chunks.push(new Uint8Array(this.buf)),this.buf=[]),this.chunks.push(e),this}uint32(e){for(X(e);e>127;)this.buf.push(e&127|128),e=e>>>7;return this.buf.push(e),this}int32(e){return H(e),Ge(e,this.buf),this}bool(e){return this.buf.push(e?1:0),this}bytes(e){return this.uint32(e.byteLength),this.raw(e)}string(e){let t=this.textEncoder.encode(e);return this.uint32(t.byteLength),this.raw(t)}float(e){ee(e);let t=new Uint8Array(4);return new DataView(t.buffer).setFloat32(0,e,!0),this.raw(t)}double(e){let t=new Uint8Array(8);return new DataView(t.buffer).setFloat64(0,e,!0),this.raw(t)}fixed32(e){X(e);let t=new Uint8Array(4);return new DataView(t.buffer).setUint32(0,e,!0),this.raw(t)}sfixed32(e){H(e);let t=new Uint8Array(4);return new DataView(t.buffer).setInt32(0,e,!0),this.raw(t)}sint32(e){return H(e),e=(e<<1^e>>31)>>>0,Ge(e,this.buf),this}sfixed64(e){let t=new Uint8Array(8),n=new DataView(t.buffer),i=T.from(e);return n.setInt32(0,i.lo,!0),n.setInt32(4,i.hi,!0),this.raw(t)}fixed64(e){let t=new Uint8Array(8),n=new DataView(t.buffer),i=O.from(e);return n.setInt32(0,i.lo,!0),n.setInt32(4,i.hi,!0),this.raw(t)}int64(e){let t=T.from(e);return xe(t.lo,t.hi,this.buf),this}sint64(e){let t=T.from(e),n=t.hi>>31,i=t.lo<<1^n,r=(t.hi<<1|t.lo>>>31)^n;return xe(i,r,this.buf),this}uint64(e){let t=O.from(e);return xe(t.lo,t.hi,this.buf),this}};var ga=g(h()),$r={emitDefaultValues:!1,enumAsInteger:!1,useProtoFieldName:!1,prettySpaces:0},jr={ignoreUnknownFields:!1};function Vr(l){return l?Object.assign(Object.assign({},jr),l):jr}function Mr(l){return l?Object.assign(Object.assign({},$r),l):$r}var ka=g(h()),Pe=Symbol.for("protobuf-ts/message-type");var Ao=g(h());var Ta=g(h());var wa=g(h());function _e(l){let e=!1,t=[];for(let n=0;n<l.length;n++){let i=l.charAt(n);i=="_"?e=!0:/\d/.test(i)?(t.push(i),e=!0):e?(t.push(i.toUpperCase()),e=!1):n==0?t.push(i.toLowerCase()):t.push(i)}return t.join("")}var p;(function(l){l[l.DOUBLE=1]="DOUBLE",l[l.FLOAT=2]="FLOAT",l[l.INT64=3]="INT64",l[l.UINT64=4]="UINT64",l[l.INT32=5]="INT32",l[l.FIXED64=6]="FIXED64",l[l.FIXED32=7]="FIXED32",l[l.BOOL=8]="BOOL",l[l.STRING=9]="STRING",l[l.BYTES=12]="BYTES",l[l.UINT32=13]="UINT32",l[l.SFIXED32=15]="SFIXED32",l[l.SFIXED64=16]="SFIXED64",l[l.SINT32=17]="SINT32",l[l.SINT64=18]="SINT64"})(p||(p={}));var L;(function(l){l[l.BIGINT=0]="BIGINT",l[l.STRING=1]="STRING",l[l.NUMBER=2]="NUMBER"})(L||(L={}));var ye;(function(l){l[l.NO=0]="NO",l[l.PACKED=1]="PACKED",l[l.UNPACKED=2]="UNPACKED"})(ye||(ye={}));function vr(l){var e,t,n,i;return l.localName=(e=l.localName)!==null&&e!==void 0?e:_e(l.name),l.jsonName=(t=l.jsonName)!==null&&t!==void 0?t:_e(l.name),l.repeat=(n=l.repeat)!==null&&n!==void 0?n:ye.NO,l.opt=(i=l.opt)!==null&&i!==void 0?i:l.repeat||l.oneof?!1:l.kind=="message",l}var Oa=g(h());var xa=g(h());function Gr(l){if(typeof l!="object"||l===null||!l.hasOwnProperty("oneofKind"))return!1;switch(typeof l.oneofKind){case"string":return l[l.oneofKind]===void 0?!1:Object.keys(l).length==2;case"undefined":return Object.keys(l).length==1;default:return!1}}var Ue=class{constructor(e){var t;this.fields=(t=e.fields)!==null&&t!==void 0?t:[]}prepare(){if(this.data)return;let e=[],t=[],n=[];for(let i of this.fields)if(i.oneof)n.includes(i.oneof)||(n.push(i.oneof),e.push(i.oneof),t.push(i.oneof));else switch(t.push(i.localName),i.kind){case"scalar":case"enum":(!i.opt||i.repeat)&&e.push(i.localName);break;case"message":i.repeat&&e.push(i.localName);break;case"map":e.push(i.localName);break}this.data={req:e,known:t,oneofs:Object.values(n)}}is(e,t,n=!1){if(t<0)return!0;if(e==null||typeof e!="object")return!1;this.prepare();let i=Object.keys(e),r=this.data;if(i.length<r.req.length||r.req.some(c=>!i.includes(c))||!n&&i.some(c=>!r.known.includes(c)))return!1;if(t<1)return!0;for(let c of r.oneofs){let o=e[c];if(!Gr(o))return!1;if(o.oneofKind===void 0)continue;let s=this.fields.find(a=>a.localName===o.oneofKind);if(!s||!this.field(o[o.oneofKind],s,n,t))return!1}for(let c of this.fields)if(c.oneof===void 0&&!this.field(e[c.localName],c,n,t))return!1;return!0}field(e,t,n,i){let r=t.repeat;switch(t.kind){case"scalar":return e===void 0?t.opt:r?this.scalars(e,t.T,i,t.L):this.scalar(e,t.T,t.L);case"enum":return e===void 0?t.opt:r?this.scalars(e,p.INT32,i):this.scalar(e,p.INT32);case"message":return e===void 0?!0:r?this.messages(e,t.T(),n,i):this.message(e,t.T(),n,i);case"map":if(typeof e!="object"||e===null)return!1;if(i<2)return!0;if(!this.mapKeys(e,t.K,i))return!1;switch(t.V.kind){case"scalar":return this.scalars(Object.values(e),t.V.T,i,t.V.L);case"enum":return this.scalars(Object.values(e),p.INT32,i);case"message":return this.messages(Object.values(e),t.V.T(),n,i)}break}return!0}message(e,t,n,i){return n?t.isAssignable(e,i):t.is(e,i)}messages(e,t,n,i){if(!Array.isArray(e))return!1;if(i<2)return!0;if(n){for(let r=0;r<e.length&&r<i;r++)if(!t.isAssignable(e[r],i-1))return!1}else for(let r=0;r<e.length&&r<i;r++)if(!t.is(e[r],i-1))return!1;return!0}scalar(e,t,n){let i=typeof e;switch(t){case p.UINT64:case p.FIXED64:case p.INT64:case p.SFIXED64:case p.SINT64:switch(n){case L.BIGINT:return i=="bigint";case L.NUMBER:return i=="number"&&!isNaN(e);default:return i=="string"}case p.BOOL:return i=="boolean";case p.STRING:return i=="string";case p.BYTES:return e instanceof Uint8Array;case p.DOUBLE:case p.FLOAT:return i=="number"&&!isNaN(e);default:return i=="number"&&Number.isInteger(e)}}scalars(e,t,n,i){if(!Array.isArray(e))return!1;if(n<2)return!0;if(Array.isArray(e)){for(let r=0;r<e.length&&r<n;r++)if(!this.scalar(e[r],t,i))return!1}return!0}mapKeys(e,t,n){let i=Object.keys(e);switch(t){case p.INT32:case p.FIXED32:case p.SFIXED32:case p.SINT32:case p.UINT32:return this.scalars(i.slice(0,n).map(r=>parseInt(r)),t,n);case p.BOOL:return this.scalars(i.slice(0,n).map(r=>r=="true"?!0:r=="false"?!1:r),t,n);default:return this.scalars(i,t,n,L.STRING)}}};var Ma=g(h());var Ea=g(h());function D(l,e){switch(e){case L.BIGINT:return l.toBigInt();case L.NUMBER:return l.toNumber();default:return l.toString()}}var Ee=class{constructor(e){this.info=e}prepare(){var e;if(this.fMap===void 0){this.fMap={};let t=(e=this.info.fields)!==null&&e!==void 0?e:[];for(let n of t)this.fMap[n.name]=n,this.fMap[n.jsonName]=n,this.fMap[n.localName]=n}}assert(e,t,n){if(!e){let i=Be(n);throw(i=="number"||i=="boolean")&&(i=n.toString()),new Error(`Cannot parse JSON ${i} for ${this.info.typeName}#${t}`)}}read(e,t,n){this.prepare();let i=[];for(let[r,c]of Object.entries(e)){let o=this.fMap[r];if(!o){if(!n.ignoreUnknownFields)throw new Error(`Found unknown field while reading ${this.info.typeName} from JSON format. JSON key: ${r}`);continue}let s=o.localName,a;if(o.oneof){if(c===null&&(o.kind!=="enum"||o.T()[0]!=="google.protobuf.NullValue"))continue;if(i.includes(o.oneof))throw new Error(`Multiple members of the oneof group "${o.oneof}" of ${this.info.typeName} are present in JSON.`);i.push(o.oneof),a=t[o.oneof]={oneofKind:s}}else a=t;if(o.kind=="map"){if(c===null)continue;this.assert(Sr(c),o.name,c);let u=a[s];for(let[B,w]of Object.entries(c)){this.assert(w!==null,o.name+" map value",null);let b;switch(o.V.kind){case"message":b=o.V.T().internalJsonRead(w,n);break;case"enum":if(b=this.enum(o.V.T(),w,o.name,n.ignoreUnknownFields),b===!1)continue;break;case"scalar":b=this.scalar(w,o.V.T,o.V.L,o.name);break}this.assert(b!==void 0,o.name+" map value",w);let I=B;o.K==p.BOOL&&(I=I=="true"?!0:I=="false"?!1:I),I=this.scalar(I,o.K,L.STRING,o.name).toString(),u[I]=b}}else if(o.repeat){if(c===null)continue;this.assert(Array.isArray(c),o.name,c);let u=a[s];for(let B of c){this.assert(B!==null,o.name,null);let w;switch(o.kind){case"message":w=o.T().internalJsonRead(B,n);break;case"enum":if(w=this.enum(o.T(),B,o.name,n.ignoreUnknownFields),w===!1)continue;break;case"scalar":w=this.scalar(B,o.T,o.L,o.name);break}this.assert(w!==void 0,o.name,c),u.push(w)}}else switch(o.kind){case"message":if(c===null&&o.T().typeName!="google.protobuf.Value"){this.assert(o.oneof===void 0,o.name+" (oneof member)",null);continue}a[s]=o.T().internalJsonRead(c,n,a[s]);break;case"enum":let u=this.enum(o.T(),c,o.name,n.ignoreUnknownFields);if(u===!1)continue;a[s]=u;break;case"scalar":a[s]=this.scalar(c,o.T,o.L,o.name);break}}}enum(e,t,n,i){if(e[0]=="google.protobuf.NullValue"&&R(t===null||t==="NULL_VALUE",`Unable to parse field ${this.info.typeName}#${n}, enum ${e[0]} only accepts null.`),t===null)return 0;switch(typeof t){case"number":return R(Number.isInteger(t),`Unable to parse field ${this.info.typeName}#${n}, enum can only be integral number, got ${t}.`),t;case"string":let r=t;e[2]&&t.substring(0,e[2].length)===e[2]&&(r=t.substring(e[2].length));let c=e[1][r];return typeof c>"u"&&i?!1:(R(typeof c=="number",`Unable to parse field ${this.info.typeName}#${n}, enum ${e[0]} has no value for "${t}".`),c)}R(!1,`Unable to parse field ${this.info.typeName}#${n}, cannot parse enum value from ${typeof t}".`)}scalar(e,t,n,i){let r;try{switch(t){case p.DOUBLE:case p.FLOAT:if(e===null)return 0;if(e==="NaN")return Number.NaN;if(e==="Infinity")return Number.POSITIVE_INFINITY;if(e==="-Infinity")return Number.NEGATIVE_INFINITY;if(e===""){r="empty string";break}if(typeof e=="string"&&e.trim().length!==e.length){r="extra whitespace";break}if(typeof e!="string"&&typeof e!="number")break;let c=Number(e);if(Number.isNaN(c)){r="not a number";break}if(!Number.isFinite(c)){r="too large or small";break}return t==p.FLOAT&&ee(c),c;case p.INT32:case p.FIXED32:case p.SFIXED32:case p.SINT32:case p.UINT32:if(e===null)return 0;let o;if(typeof e=="number"?o=e:e===""?r="empty string":typeof e=="string"&&(e.trim().length!==e.length?r="extra whitespace":o=Number(e)),o===void 0)break;return t==p.UINT32?X(o):H(o),o;case p.INT64:case p.SFIXED64:case p.SINT64:if(e===null)return D(T.ZERO,n);if(typeof e!="number"&&typeof e!="string")break;return D(T.from(e),n);case p.FIXED64:case p.UINT64:if(e===null)return D(O.ZERO,n);if(typeof e!="number"&&typeof e!="string")break;return D(O.from(e),n);case p.BOOL:if(e===null)return!1;if(typeof e!="boolean")break;return e;case p.STRING:if(e===null)return"";if(typeof e!="string"){r="extra whitespace";break}try{encodeURIComponent(e)}catch(s){s="invalid UTF8";break}return e;case p.BYTES:if(e===null||e==="")return new Uint8Array(0);if(typeof e!="string")break;return Te(e)}}catch(c){r=c.message}this.assert(!1,i+(r?" - "+r:""),e)}};var Ja=g(h());var Fe=class{constructor(e){var t;this.fields=(t=e.fields)!==null&&t!==void 0?t:[]}write(e,t){let n={},i=e;for(let r of this.fields){if(!r.oneof){let a=this.field(r,i[r.localName],t);a!==void 0&&(n[t.useProtoFieldName?r.name:r.jsonName]=a);continue}let c=i[r.oneof];if(c.oneofKind!==r.localName)continue;let o=r.kind=="scalar"||r.kind=="enum"?Object.assign(Object.assign({},t),{emitDefaultValues:!0}):t,s=this.field(r,c[r.localName],o);R(s!==void 0),n[t.useProtoFieldName?r.name:r.jsonName]=s}return n}field(e,t,n){let i;if(e.kind=="map"){R(typeof t=="object"&&t!==null);let r={};switch(e.V.kind){case"scalar":for(let[s,a]of Object.entries(t)){let u=this.scalar(e.V.T,a,e.name,!1,!0);R(u!==void 0),r[s.toString()]=u}break;case"message":let c=e.V.T();for(let[s,a]of Object.entries(t)){let u=this.message(c,a,e.name,n);R(u!==void 0),r[s.toString()]=u}break;case"enum":let o=e.V.T();for(let[s,a]of Object.entries(t)){R(a===void 0||typeof a=="number");let u=this.enum(o,a,e.name,!1,!0,n.enumAsInteger);R(u!==void 0),r[s.toString()]=u}break}(n.emitDefaultValues||Object.keys(r).length>0)&&(i=r)}else if(e.repeat){R(Array.isArray(t));let r=[];switch(e.kind){case"scalar":for(let s=0;s<t.length;s++){let a=this.scalar(e.T,t[s],e.name,e.opt,!0);R(a!==void 0),r.push(a)}break;case"enum":let c=e.T();for(let s=0;s<t.length;s++){R(t[s]===void 0||typeof t[s]=="number");let a=this.enum(c,t[s],e.name,e.opt,!0,n.enumAsInteger);R(a!==void 0),r.push(a)}break;case"message":let o=e.T();for(let s=0;s<t.length;s++){let a=this.message(o,t[s],e.name,n);R(a!==void 0),r.push(a)}break}(n.emitDefaultValues||r.length>0||n.emitDefaultValues)&&(i=r)}else switch(e.kind){case"scalar":i=this.scalar(e.T,t,e.name,e.opt,n.emitDefaultValues);break;case"enum":i=this.enum(e.T(),t,e.name,e.opt,n.emitDefaultValues,n.enumAsInteger);break;case"message":i=this.message(e.T(),t,e.name,n);break}return i}enum(e,t,n,i,r,c){if(e[0]=="google.protobuf.NullValue")return!r&&!i?void 0:null;if(t===void 0){R(i);return}if(!(t===0&&!r&&!i))return R(typeof t=="number"),R(Number.isInteger(t)),c||!e[1].hasOwnProperty(t)?t:e[2]?e[2]+e[1][t]:e[1][t]}message(e,t,n,i){return t===void 0?i.emitDefaultValues?null:void 0:e.internalJsonWrite(t,i)}scalar(e,t,n,i,r){if(t===void 0){R(i);return}let c=r||i;switch(e){case p.INT32:case p.SFIXED32:case p.SINT32:return t===0?c?0:void 0:(H(t),t);case p.FIXED32:case p.UINT32:return t===0?c?0:void 0:(X(t),t);case p.FLOAT:ee(t);case p.DOUBLE:return t===0?c?0:void 0:(R(typeof t=="number"),Number.isNaN(t)?"NaN":t===Number.POSITIVE_INFINITY?"Infinity":t===Number.NEGATIVE_INFINITY?"-Infinity":t);case p.STRING:return t===""?c?"":void 0:(R(typeof t=="string"),t);case p.BOOL:return t===!1?c?!1:void 0:(R(typeof t=="boolean"),t);case p.UINT64:case p.FIXED64:R(typeof t=="number"||typeof t=="string"||typeof t=="bigint");let o=O.from(t);return o.isZero()&&!c?void 0:o.toString();case p.INT64:case p.SFIXED64:case p.SINT64:R(typeof t=="number"||typeof t=="string"||typeof t=="bigint");let s=T.from(t);return s.isZero()&&!c?void 0:s.toString();case p.BYTES:return R(t instanceof Uint8Array),t.byteLength?Q(t):c?"":void 0}}};var io=g(h());var Za=g(h());function he(l,e=L.STRING){switch(l){case p.BOOL:return!1;case p.UINT64:case p.FIXED64:return D(O.ZERO,e);case p.INT64:case p.SFIXED64:case p.SINT64:return D(T.ZERO,e);case p.DOUBLE:case p.FLOAT:return 0;case p.BYTES:return new Uint8Array(0);case p.STRING:return"";default:return 0}}var Le=class{constructor(e){this.info=e}prepare(){var e;if(!this.fieldNoToField){let t=(e=this.info.fields)!==null&&e!==void 0?e:[];this.fieldNoToField=new Map(t.map(n=>[n.no,n]))}}read(e,t,n,i){this.prepare();let r=i===void 0?e.len:e.pos+i;for(;e.pos<r;){let[c,o]=e.tag(),s=this.fieldNoToField.get(c);if(!s){let w=n.readUnknownField;if(w=="throw")throw new Error(`Unknown field ${c} (wire type ${o}) for ${this.info.typeName}`);let b=e.skip(o);w!==!1&&(w===!0?d.onRead:w)(this.info.typeName,t,c,o,b);continue}let a=t,u=s.repeat,B=s.localName;switch(s.oneof&&(a=a[s.oneof],a.oneofKind!==B&&(a=t[s.oneof]={oneofKind:B})),s.kind){case"scalar":case"enum":let w=s.kind=="enum"?p.INT32:s.T,b=s.kind=="scalar"?s.L:void 0;if(u){let N=a[B];if(o==f.LengthDelimited&&w!=p.STRING&&w!=p.BYTES){let k=e.uint32()+e.pos;for(;e.pos<k;)N.push(this.scalar(e,w,b))}else N.push(this.scalar(e,w,b))}else a[B]=this.scalar(e,w,b);break;case"message":if(u){let N=a[B],k=s.T().internalBinaryRead(e,e.uint32(),n);N.push(k)}else a[B]=s.T().internalBinaryRead(e,e.uint32(),n,a[B]);break;case"map":let[I,$]=this.mapEntry(s,e,n);a[B][I]=$;break}}}mapEntry(e,t,n){let i=t.uint32(),r=t.pos+i,c,o;for(;t.pos<r;){let[s,a]=t.tag();switch(s){case 1:e.K==p.BOOL?c=t.bool().toString():c=this.scalar(t,e.K,L.STRING);break;case 2:switch(e.V.kind){case"scalar":o=this.scalar(t,e.V.T,e.V.L);break;case"enum":o=t.int32();break;case"message":o=e.V.T().internalBinaryRead(t,t.uint32(),n);break}break;default:throw new Error(`Unknown field ${s} (wire type ${a}) in map entry for ${this.info.typeName}#${e.name}`)}}if(c===void 0){let s=he(e.K);c=e.K==p.BOOL?s.toString():s}if(o===void 0)switch(e.V.kind){case"scalar":o=he(e.V.T,e.V.L);break;case"enum":o=0;break;case"message":o=e.V.T().create();break}return[c,o]}scalar(e,t,n){switch(t){case p.INT32:return e.int32();case p.STRING:return e.string();case p.BOOL:return e.bool();case p.DOUBLE:return e.double();case p.FLOAT:return e.float();case p.INT64:return D(e.int64(),n);case p.UINT64:return D(e.uint64(),n);case p.FIXED64:return D(e.fixed64(),n);case p.FIXED32:return e.fixed32();case p.BYTES:return e.bytes();case p.UINT32:return e.uint32();case p.SFIXED32:return e.sfixed32();case p.SFIXED64:return D(e.sfixed64(),n);case p.SINT32:return e.sint32();case p.SINT64:return D(e.sint64(),n)}}};var uo=g(h());var Ae=class{constructor(e){this.info=e}prepare(){if(!this.fields){let e=this.info.fields?this.info.fields.concat():[];this.fields=e.sort((t,n)=>t.no-n.no)}}write(e,t,n){this.prepare();for(let r of this.fields){let c,o,s=r.repeat,a=r.localName;if(r.oneof){let u=e[r.oneof];if(u.oneofKind!==a)continue;c=u[a],o=!0}else c=e[a],o=!1;switch(r.kind){case"scalar":case"enum":let u=r.kind=="enum"?p.INT32:r.T;if(s)if(R(Array.isArray(c)),s==ye.PACKED)this.packed(t,u,r.no,c);else for(let B of c)this.scalar(t,u,r.no,B,!0);else c===void 0?R(r.opt):this.scalar(t,u,r.no,c,o||r.opt);break;case"message":if(s){R(Array.isArray(c));for(let B of c)this.message(t,n,r.T(),r.no,B)}else this.message(t,n,r.T(),r.no,c);break;case"map":R(typeof c=="object"&&c!==null);for(let[B,w]of Object.entries(c))this.mapEntry(t,n,r,B,w);break}}let i=n.writeUnknownFields;i!==!1&&(i===!0?d.onWrite:i)(this.info.typeName,e,t)}mapEntry(e,t,n,i,r){e.tag(n.no,f.LengthDelimited),e.fork();let c=i;switch(n.K){case p.INT32:case p.FIXED32:case p.UINT32:case p.SFIXED32:case p.SINT32:c=Number.parseInt(i);break;case p.BOOL:R(i=="true"||i=="false"),c=i=="true";break}switch(this.scalar(e,n.K,1,c,!0),n.V.kind){case"scalar":this.scalar(e,n.V.T,2,r,!0);break;case"enum":this.scalar(e,p.INT32,2,r,!0);break;case"message":this.message(e,t,n.V.T(),2,r);break}e.join()}message(e,t,n,i,r){r!==void 0&&(n.internalBinaryWrite(r,e.tag(i,f.LengthDelimited).fork(),t),e.join())}scalar(e,t,n,i,r){let[c,o,s]=this.scalarInfo(t,i);(!s||r)&&(e.tag(n,c),e[o](i))}packed(e,t,n,i){if(!i.length)return;R(t!==p.BYTES&&t!==p.STRING),e.tag(n,f.LengthDelimited),e.fork();let[,r]=this.scalarInfo(t);for(let c=0;c<i.length;c++)e[r](i[c]);e.join()}scalarInfo(e,t){let n=f.Varint,i,r=t===void 0,c=t===0;switch(e){case p.INT32:i="int32";break;case p.STRING:c=r||!t.length,n=f.LengthDelimited,i="string";break;case p.BOOL:c=t===!1,i="bool";break;case p.UINT32:i="uint32";break;case p.DOUBLE:n=f.Bit64,i="double";break;case p.FLOAT:n=f.Bit32,i="float";break;case p.INT64:c=r||T.from(t).isZero(),i="int64";break;case p.UINT64:c=r||O.from(t).isZero(),i="uint64";break;case p.FIXED64:c=r||O.from(t).isZero(),n=f.Bit64,i="fixed64";break;case p.BYTES:c=r||!t.byteLength,n=f.LengthDelimited,i="bytes";break;case p.FIXED32:n=f.Bit32,i="fixed32";break;case p.SFIXED32:n=f.Bit32,i="sfixed32";break;case p.SFIXED64:c=r||T.from(t).isZero(),n=f.Bit64,i="sfixed64";break;case p.SINT32:i="sint32";break;case p.SINT64:c=r||T.from(t).isZero(),i="sint64";break}return[n,i,r||c]}};var ho=g(h());function Kr(l){let e=l.messagePrototype?Object.create(l.messagePrototype):Object.defineProperty({},Pe,{value:l});for(let t of l.fields){let n=t.localName;if(!t.opt)if(t.oneof)e[t.oneof]={oneofKind:void 0};else if(t.repeat)e[n]=[];else switch(t.kind){case"scalar":e[n]=he(t.T,t.L);break;case"enum":e[n]=0;break;case"map":e[n]={};break}}return e}var go=g(h());function y(l,e,t){let n,i=t,r;for(let c of l.fields){let o=c.localName;if(c.oneof){let s=i[c.oneof];if(s?.oneofKind==null)continue;if(n=s[o],r=e[c.oneof],r.oneofKind=s.oneofKind,n==null){delete r[o];continue}}else if(n=i[o],r=e,n==null)continue;switch(c.repeat&&(r[o].length=n.length),c.kind){case"scalar":case"enum":if(c.repeat)for(let a=0;a<n.length;a++)r[o][a]=n[a];else r[o]=n;break;case"message":let s=c.T();if(c.repeat)for(let a=0;a<n.length;a++)r[o][a]=s.create(n[a]);else r[o]===void 0?r[o]=s.create(n):s.mergePartial(r[o],n);break;case"map":switch(c.V.kind){case"scalar":case"enum":Object.assign(r[o],n);break;case"message":let a=c.V.T();for(let u of Object.keys(n))r[o][u]=a.create(n[u]);break}break}}}var Ro=g(h());function Jr(l,e,t){if(e===t)return!0;if(!e||!t)return!1;for(let n of l.fields){let i=n.localName,r=n.oneof?e[n.oneof][i]:e[i],c=n.oneof?t[n.oneof][i]:t[i];switch(n.kind){case"enum":case"scalar":let o=n.kind=="enum"?p.INT32:n.T;if(!(n.repeat?Hr(o,r,c):Xr(o,r,c)))return!1;break;case"map":if(!(n.V.kind=="message"?_r(n.V.T(),De(r),De(c)):Hr(n.V.kind=="enum"?p.INT32:n.V.T,De(r),De(c))))return!1;break;case"message":let s=n.T();if(!(n.repeat?_r(s,r,c):s.equals(r,c)))return!1;break}}return!0}var De=Object.values;function Xr(l,e,t){if(e===t)return!0;if(l!==p.BYTES)return!1;let n=e,i=t;if(n.length!==i.length)return!1;for(let r=0;r<n.length;r++)if(n[r]!=i[r])return!1;return!0}function Hr(l,e,t){if(e.length!==t.length)return!1;for(let n=0;n<e.length;n++)if(!Xr(l,e[n],t[n]))return!1;return!0}function _r(l,e,t){if(e.length!==t.length)return!1;for(let n=0;n<e.length;n++)if(!l.equals(e[n],t[n]))return!1;return!0}var Ci=Object.getOwnPropertyDescriptors(Object.getPrototypeOf({})),m=class{constructor(e,t,n){this.defaultCheckDepth=16,this.typeName=e,this.fields=t.map(vr),this.options=n??{},this.messagePrototype=Object.create(null,Object.assign(Object.assign({},Ci),{[Pe]:{value:this}})),this.refTypeCheck=new Ue(this),this.refJsonReader=new Ee(this),this.refJsonWriter=new Fe(this),this.refBinReader=new Le(this),this.refBinWriter=new Ae(this)}create(e){let t=Kr(this);return e!==void 0&&y(this,t,e),t}clone(e){let t=this.create();return y(this,t,e),t}equals(e,t){return Jr(this,e,t)}is(e,t=this.defaultCheckDepth){return this.refTypeCheck.is(e,t,!1)}isAssignable(e,t=this.defaultCheckDepth){return this.refTypeCheck.is(e,t,!0)}mergePartial(e,t){y(this,e,t)}fromBinary(e,t){let n=Lr(t);return this.internalBinaryRead(n.readerFactory(e),e.byteLength,n)}fromJson(e,t){return this.internalJsonRead(e,Vr(t))}fromJsonString(e,t){let n=JSON.parse(e);return this.fromJson(n,t)}toJson(e,t){return this.internalJsonWrite(e,Mr(t))}toJsonString(e,t){var n;let i=this.toJson(e,t);return JSON.stringify(i,null,(n=t?.prettySpaces)!==null&&n!==void 0?n:0)}toBinary(e,t){let n=Dr(t);return this.internalBinaryWrite(e,n.writerFactory(),n).finish()}internalJsonRead(e,t,n){if(e!==null&&typeof e=="object"&&!Array.isArray(e)){let i=n??this.create();return this.refJsonReader.read(e,i,t),i}throw new Error(`Unable to parse message ${this.typeName} from JSON ${Be(e)}.`)}internalJsonWrite(e,t){return this.refJsonWriter.write(e,t)}internalBinaryWrite(e,t,n){return this.refBinWriter.write(e,t,n),t}internalBinaryRead(e,t,n,i){let r=i??this.create();return this.refBinReader.read(e,r,n,t),r}};var us=g(h(),1);var qo=g(h(),1);var Je=class extends m{constructor(){super("youtube.component.Label",[{no:1,name:"runs",kind:"message",repeat:1,T:()=>q}])}create(e){let t=globalThis.Object.create(this.messagePrototype);return t.runs=[],e!==void 0&&y(this,t,e),t}internalBinaryRead(e,t,n,i){let r=i??this.create(),c=e.pos+t;for(;e.pos<c;){let[o,s]=e.tag();switch(o){case 1:r.runs.push(q.internalBinaryRead(e,e.uint32(),n));break;default:let a=n.readUnknownField;if(a==="throw")throw new globalThis.Error(`Unknown field ${o} (wire type ${s}) for ${this.typeName}`);let u=e.skip(s);a!==!1&&(a===!0?d.onRead:a)(this.typeName,r,o,s,u)}}return r}internalBinaryWrite(e,t,n){for(let r=0;r<e.runs.length;r++)q.internalBinaryWrite(e.runs[r],t.tag(1,f.LengthDelimited).fork(),n).join();let i=n.writeUnknownFields;return i!==!1&&(i==!0?d.onWrite:i)(this.typeName,e,t),t}},W=new Je,Xe=class extends m{constructor(){super("youtube.component.Run",[{no:1,name:"text",kind:"scalar",T:9}])}create(e){let t=globalThis.Object.create(this.messagePrototype);return t.text="",e!==void 0&&y(this,t,e),t}internalBinaryRead(e,t,n,i){let r=i??this.create(),c=e.pos+t;for(;e.pos<c;){let[o,s]=e.tag();switch(o){case 1:r.text=e.string();break;default:let a=n.readUnknownField;if(a==="throw")throw new globalThis.Error(`Unknown field ${o} (wire type ${s}) for ${this.typeName}`);let u=e.skip(s);a!==!1&&(a===!0?d.onRead:a)(this.typeName,r,o,s,u)}}return r}internalBinaryWrite(e,t,n){e.text!==""&&t.tag(1,f.LengthDelimited).string(e.text);let i=n.writeUnknownFields;return i!==!1&&(i==!0?d.onWrite:i)(this.typeName,e,t),t}},q=new Xe;var ts=g(h(),1);var ze=class extends m{constructor(){super("youtube.component.ResponseContext",[{no:6,name:"serviceTrackingParams",kind:"message",repeat:1,T:()=>qe}])}create(e){let t=globalThis.Object.create(this.messagePrototype);return t.serviceTrackingParams=[],e!==void 0&&y(this,t,e),t}internalBinaryRead(e,t,n,i){let r=i??this.create(),c=e.pos+t;for(;e.pos<c;){let[o,s]=e.tag();switch(o){case 6:r.serviceTrackingParams.push(qe.internalBinaryRead(e,e.uint32(),n));break;default:let a=n.readUnknownField;if(a==="throw")throw new globalThis.Error(`Unknown field ${o} (wire type ${s}) for ${this.typeName}`);let u=e.skip(s);a!==!1&&(a===!0?d.onRead:a)(this.typeName,r,o,s,u)}}return r}internalBinaryWrite(e,t,n){for(let r=0;r<e.serviceTrackingParams.length;r++)qe.internalBinaryWrite(e.serviceTrackingParams[r],t.tag(6,f.LengthDelimited).fork(),n).join();let i=n.writeUnknownFields;return i!==!1&&(i==!0?d.onWrite:i)(this.typeName,e,t),t}},$e=new ze,Ze=class extends m{constructor(){super("youtube.component.ServiceTrackingParam",[{no:1,name:"service",kind:"scalar",T:5},{no:2,name:"params",kind:"message",repeat:1,T:()=>Ye}])}create(e){let t=globalThis.Object.create(this.messagePrototype);return t.service=0,t.params=[],e!==void 0&&y(this,t,e),t}internalBinaryRead(e,t,n,i){let r=i??this.create(),c=e.pos+t;for(;e.pos<c;){let[o,s]=e.tag();switch(o){case 1:r.service=e.int32();break;case 2:r.params.push(Ye.internalBinaryRead(e,e.uint32(),n));break;default:let a=n.readUnknownField;if(a==="throw")throw new globalThis.Error(`Unknown field ${o} (wire type ${s}) for ${this.typeName}`);let u=e.skip(s);a!==!1&&(a===!0?d.onRead:a)(this.typeName,r,o,s,u)}}return r}internalBinaryWrite(e,t,n){e.service!==0&&t.tag(1,f.Varint).int32(e.service);for(let r=0;r<e.params.length;r++)Ye.internalBinaryWrite(e.params[r],t.tag(2,f.LengthDelimited).fork(),n).join();let i=n.writeUnknownFields;return i!==!1&&(i==!0?d.onWrite:i)(this.typeName,e,t),t}},qe=new Ze,Qe=class extends m{constructor(){super("youtube.component.Param",[{no:1,name:"key",kind:"scalar",T:9},{no:2,name:"value",kind:"scalar",T:9}])}create(e){let t=globalThis.Object.create(this.messagePrototype);return t.key="",t.value="",e!==void 0&&y(this,t,e),t}internalBinaryRead(e,t,n,i){let r=i??this.create(),c=e.pos+t;for(;e.pos<c;){let[o,s]=e.tag();switch(o){case 1:r.key=e.string();break;case 2:r.value=e.string();break;default:let a=n.readUnknownField;if(a==="throw")throw new globalThis.Error(`Unknown field ${o} (wire type ${s}) for ${this.typeName}`);let u=e.skip(s);a!==!1&&(a===!0?d.onRead:a)(this.typeName,r,o,s,u)}}return r}internalBinaryWrite(e,t,n){e.key!==""&&t.tag(1,f.LengthDelimited).string(e.key),e.value!==""&&t.tag(2,f.LengthDelimited).string(e.value);let i=n.writeUnknownFields;return i!==!1&&(i==!0?d.onWrite:i)(this.typeName,e,t),t}},Ye=new Qe;var mt=class extends m{constructor(){super("youtube.response.browse.Browse",[{no:1,name:"responseContext",kind:"message",T:()=>$e},{no:9,name:"content",kind:"message",T:()=>E},{no:10,name:"onResponseReceivedAction",kind:"message",T:()=>E}])}create(e){let t=globalThis.Object.create(this.messagePrototype);return e!==void 0&&y(this,t,e),t}internalBinaryRead(e,t,n,i){let r=i??this.create(),c=e.pos+t;for(;e.pos<c;){let[o,s]=e.tag();switch(o){case 1:r.responseContext=$e.internalBinaryRead(e,e.uint32(),n,r.responseContext);break;case 9:r.content=E.internalBinaryRead(e,e.uint32(),n,r.content);break;case 10:r.onResponseReceivedAction=E.internalBinaryRead(e,e.uint32(),n,r.onResponseReceivedAction);break;default:let a=n.readUnknownField;if(a==="throw")throw new globalThis.Error(`Unknown field ${o} (wire type ${s}) for ${this.typeName}`);let u=e.skip(s);a!==!1&&(a===!0?d.onRead:a)(this.typeName,r,o,s,u)}}return r}internalBinaryWrite(e,t,n){e.responseContext&&$e.internalBinaryWrite(e.responseContext,t.tag(1,f.LengthDelimited).fork(),n).join(),e.content&&E.internalBinaryWrite(e.content,t.tag(9,f.LengthDelimited).fork(),n).join(),e.onResponseReceivedAction&&E.internalBinaryWrite(e.onResponseReceivedAction,t.tag(10,f.LengthDelimited).fork(),n).join();let i=n.writeUnknownFields;return i!==!1&&(i==!0?d.onWrite:i)(this.typeName,e,t),t}},qr=new mt,gt=class extends m{constructor(){super("youtube.response.browse.Content",[{no:58173949,name:"singleColumnResultsRenderer",kind:"message",T:()=>et},{no:153515154,name:"elementRenderer",kind:"message",T:()=>ne},{no:49399797,name:"sectionListRenderer",kind:"message",T:()=>Y}])}create(e){let t=globalThis.Object.create(this.messagePrototype);return e!==void 0&&y(this,t,e),t}internalBinaryRead(e,t,n,i){let r=i??this.create(),c=e.pos+t;for(;e.pos<c;){let[o,s]=e.tag();switch(o){case 58173949:r.singleColumnResultsRenderer=et.internalBinaryRead(e,e.uint32(),n,r.singleColumnResultsRenderer);break;case 153515154:r.elementRenderer=ne.internalBinaryRead(e,e.uint32(),n,r.elementRenderer);break;case 49399797:r.sectionListRenderer=Y.internalBinaryRead(e,e.uint32(),n,r.sectionListRenderer);break;default:let a=n.readUnknownField;if(a==="throw")throw new globalThis.Error(`Unknown field ${o} (wire type ${s}) for ${this.typeName}`);let u=e.skip(s);a!==!1&&(a===!0?d.onRead:a)(this.typeName,r,o,s,u)}}return r}internalBinaryWrite(e,t,n){e.singleColumnResultsRenderer&&et.internalBinaryWrite(e.singleColumnResultsRenderer,t.tag(58173949,f.LengthDelimited).fork(),n).join(),e.elementRenderer&&ne.internalBinaryWrite(e.elementRenderer,t.tag(153515154,f.LengthDelimited).fork(),n).join(),e.sectionListRenderer&&Y.internalBinaryWrite(e.sectionListRenderer,t.tag(49399797,f.LengthDelimited).fork(),n).join();let i=n.writeUnknownFields;return i!==!1&&(i==!0?d.onWrite:i)(this.typeName,e,t),t}},E=new gt,bt=class extends m{constructor(){super("youtube.response.browse.SingleColumnResultsRenderer",[{no:1,name:"tabs",kind:"message",repeat:1,T:()=>tt}])}create(e){let t=globalThis.Object.create(this.messagePrototype);return t.tabs=[],e!==void 0&&y(this,t,e),t}internalBinaryRead(e,t,n,i){let r=i??this.create(),c=e.pos+t;for(;e.pos<c;){let[o,s]=e.tag();switch(o){case 1:r.tabs.push(tt.internalBinaryRead(e,e.uint32(),n));break;default:let a=n.readUnknownField;if(a==="throw")throw new globalThis.Error(`Unknown field ${o} (wire type ${s}) for ${this.typeName}`);let u=e.skip(s);a!==!1&&(a===!0?d.onRead:a)(this.typeName,r,o,s,u)}}return r}internalBinaryWrite(e,t,n){for(let r=0;r<e.tabs.length;r++)tt.internalBinaryWrite(e.tabs[r],t.tag(1,f.LengthDelimited).fork(),n).join();let i=n.writeUnknownFields;return i!==!1&&(i==!0?d.onWrite:i)(this.typeName,e,t),t}},et=new bt,kt=class extends m{constructor(){super("youtube.response.browse.BrowseTabSupportedRenderer",[{no:58174010,name:"tabRenderer",kind:"message",T:()=>nt}])}create(e){let t=globalThis.Object.create(this.messagePrototype);return e!==void 0&&y(this,t,e),t}internalBinaryRead(e,t,n,i){let r=i??this.create(),c=e.pos+t;for(;e.pos<c;){let[o,s]=e.tag();switch(o){case 58174010:r.tabRenderer=nt.internalBinaryRead(e,e.uint32(),n,r.tabRenderer);break;default:let a=n.readUnknownField;if(a==="throw")throw new globalThis.Error(`Unknown field ${o} (wire type ${s}) for ${this.typeName}`);let u=e.skip(s);a!==!1&&(a===!0?d.onRead:a)(this.typeName,r,o,s,u)}}return r}internalBinaryWrite(e,t,n){e.tabRenderer&&nt.internalBinaryWrite(e.tabRenderer,t.tag(58174010,f.LengthDelimited).fork(),n).join();let i=n.writeUnknownFields;return i!==!1&&(i==!0?d.onWrite:i)(this.typeName,e,t),t}},tt=new kt,Rt=class extends m{constructor(){super("youtube.response.browse.TabRenderer",[{no:4,name:"content",kind:"message",T:()=>E}])}create(e){let t=globalThis.Object.create(this.messagePrototype);return e!==void 0&&y(this,t,e),t}internalBinaryRead(e,t,n,i){let r=i??this.create(),c=e.pos+t;for(;e.pos<c;){let[o,s]=e.tag();switch(o){case 4:r.content=E.internalBinaryRead(e,e.uint32(),n,r.content);break;default:let a=n.readUnknownField;if(a==="throw")throw new globalThis.Error(`Unknown field ${o} (wire type ${s}) for ${this.typeName}`);let u=e.skip(s);a!==!1&&(a===!0?d.onRead:a)(this.typeName,r,o,s,u)}}return r}internalBinaryWrite(e,t,n){e.content&&E.internalBinaryWrite(e.content,t.tag(4,f.LengthDelimited).fork(),n).join();let i=n.writeUnknownFields;return i!==!1&&(i==!0?d.onWrite:i)(this.typeName,e,t),t}},nt=new Rt,wt=class extends m{constructor(){super("youtube.response.browse.SectionListRenderer",[{no:1,name:"sectionListSupportedRenderers",kind:"message",repeat:1,T:()=>rt}])}create(e){let t=globalThis.Object.create(this.messagePrototype);return t.sectionListSupportedRenderers=[],e!==void 0&&y(this,t,e),t}internalBinaryRead(e,t,n,i){let r=i??this.create(),c=e.pos+t;for(;e.pos<c;){let[o,s]=e.tag();switch(o){case 1:r.sectionListSupportedRenderers.push(rt.internalBinaryRead(e,e.uint32(),n));break;default:let a=n.readUnknownField;if(a==="throw")throw new globalThis.Error(`Unknown field ${o} (wire type ${s}) for ${this.typeName}`);let u=e.skip(s);a!==!1&&(a===!0?d.onRead:a)(this.typeName,r,o,s,u)}}return r}internalBinaryWrite(e,t,n){for(let r=0;r<e.sectionListSupportedRenderers.length;r++)rt.internalBinaryWrite(e.sectionListSupportedRenderers[r],t.tag(1,f.LengthDelimited).fork(),n).join();let i=n.writeUnknownFields;return i!==!1&&(i==!0?d.onWrite:i)(this.typeName,e,t),t}},Y=new wt,Bt=class extends m{constructor(){super("youtube.response.browse.SectionListSupportedRenderer",[{no:50195462,name:"itemSectionRenderer",kind:"message",T:()=>z},{no:51845067,name:"shelfRenderer",kind:"message",T:()=>dt},{no:221496734,name:"musicDescriptionShelfRenderer",kind:"message",T:()=>ht}])}create(e){let t=globalThis.Object.create(this.messagePrototype);return e!==void 0&&y(this,t,e),t}internalBinaryRead(e,t,n,i){let r=i??this.create(),c=e.pos+t;for(;e.pos<c;){let[o,s]=e.tag();switch(o){case 50195462:r.itemSectionRenderer=z.internalBinaryRead(e,e.uint32(),n,r.itemSectionRenderer);break;case 51845067:r.shelfRenderer=dt.internalBinaryRead(e,e.uint32(),n,r.shelfRenderer);break;case 221496734:r.musicDescriptionShelfRenderer=ht.internalBinaryRead(e,e.uint32(),n,r.musicDescriptionShelfRenderer);break;default:let a=n.readUnknownField;if(a==="throw")throw new globalThis.Error(`Unknown field ${o} (wire type ${s}) for ${this.typeName}`);let u=e.skip(s);a!==!1&&(a===!0?d.onRead:a)(this.typeName,r,o,s,u)}}return r}internalBinaryWrite(e,t,n){e.itemSectionRenderer&&z.internalBinaryWrite(e.itemSectionRenderer,t.tag(50195462,f.LengthDelimited).fork(),n).join(),e.shelfRenderer&&dt.internalBinaryWrite(e.shelfRenderer,t.tag(51845067,f.LengthDelimited).fork(),n).join(),e.musicDescriptionShelfRenderer&&ht.internalBinaryWrite(e.musicDescriptionShelfRenderer,t.tag(221496734,f.LengthDelimited).fork(),n).join();let i=n.writeUnknownFields;return i!==!1&&(i==!0?d.onWrite:i)(this.typeName,e,t),t}},rt=new Bt,It=class extends m{constructor(){super("youtube.response.browse.ItemSectionRenderer",[{no:1,name:"richItemContents",kind:"message",repeat:1,T:()=>te}])}create(e){let t=globalThis.Object.create(this.messagePrototype);return t.richItemContents=[],e!==void 0&&y(this,t,e),t}internalBinaryRead(e,t,n,i){let r=i??this.create(),c=e.pos+t;for(;e.pos<c;){let[o,s]=e.tag();switch(o){case 1:r.richItemContents.push(te.internalBinaryRead(e,e.uint32(),n));break;default:let a=n.readUnknownField;if(a==="throw")throw new globalThis.Error(`Unknown field ${o} (wire type ${s}) for ${this.typeName}`);let u=e.skip(s);a!==!1&&(a===!0?d.onRead:a)(this.typeName,r,o,s,u)}}return r}internalBinaryWrite(e,t,n){for(let r=0;r<e.richItemContents.length;r++)te.internalBinaryWrite(e.richItemContents[r],t.tag(1,f.LengthDelimited).fork(),n).join();let i=n.writeUnknownFields;return i!==!1&&(i==!0?d.onWrite:i)(this.typeName,e,t),t}},z=new It,Tt=class extends m{constructor(){super("youtube.response.browse.RichItemContent",[{no:153515154,name:"videoWithContextRenderer",kind:"message",T:()=>ne}])}create(e){let t=globalThis.Object.create(this.messagePrototype);return e!==void 0&&y(this,t,e),t}internalBinaryRead(e,t,n,i){let r=i??this.create(),c=e.pos+t;for(;e.pos<c;){let[o,s]=e.tag();switch(o){case 153515154:r.videoWithContextRenderer=ne.internalBinaryRead(e,e.uint32(),n,r.videoWithContextRenderer);break;default:let a=n.readUnknownField;if(a==="throw")throw new globalThis.Error(`Unknown field ${o} (wire type ${s}) for ${this.typeName}`);let u=e.skip(s);a!==!1&&(a===!0?d.onRead:a)(this.typeName,r,o,s,u)}}return r}internalBinaryWrite(e,t,n){e.videoWithContextRenderer&&ne.internalBinaryWrite(e.videoWithContextRenderer,t.tag(153515154,f.LengthDelimited).fork(),n).join();let i=n.writeUnknownFields;return i!==!1&&(i==!0?d.onWrite:i)(this.typeName,e,t),t}},te=new Tt,Ct=class extends m{constructor(){super("youtube.response.browse.ElementRenderer",[{no:172660663,name:"videoRendererContent",kind:"message",T:()=>it}])}create(e){let t=globalThis.Object.create(this.messagePrototype);return e!==void 0&&y(this,t,e),t}internalBinaryRead(e,t,n,i){let r=i??this.create(),c=e.pos+t;for(;e.pos<c;){let[o,s]=e.tag();switch(o){case 172660663:r.videoRendererContent=it.internalBinaryRead(e,e.uint32(),n,r.videoRendererContent);break;default:let a=n.readUnknownField;if(a==="throw")throw new globalThis.Error(`Unknown field ${o} (wire type ${s}) for ${this.typeName}`);let u=e.skip(s);a!==!1&&(a===!0?d.onRead:a)(this.typeName,r,o,s,u)}}return r}internalBinaryWrite(e,t,n){e.videoRendererContent&&it.internalBinaryWrite(e.videoRendererContent,t.tag(172660663,f.LengthDelimited).fork(),n).join();let i=n.writeUnknownFields;return i!==!1&&(i==!0?d.onWrite:i)(this.typeName,e,t),t}},ne=new Ct,xt=class extends m{constructor(){super("youtube.response.browse.VideoRendererContent",[{no:1,name:"videoInfo",kind:"message",T:()=>at},{no:2,name:"renderInfo",kind:"message",T:()=>ut}])}create(e){let t=globalThis.Object.create(this.messagePrototype);return e!==void 0&&y(this,t,e),t}internalBinaryRead(e,t,n,i){let r=i??this.create(),c=e.pos+t;for(;e.pos<c;){let[o,s]=e.tag();switch(o){case 1:r.videoInfo=at.internalBinaryRead(e,e.uint32(),n,r.videoInfo);break;case 2:r.renderInfo=ut.internalBinaryRead(e,e.uint32(),n,r.renderInfo);break;default:let a=n.readUnknownField;if(a==="throw")throw new globalThis.Error(`Unknown field ${o} (wire type ${s}) for ${this.typeName}`);let u=e.skip(s);a!==!1&&(a===!0?d.onRead:a)(this.typeName,r,o,s,u)}}return r}internalBinaryWrite(e,t,n){e.videoInfo&&at.internalBinaryWrite(e.videoInfo,t.tag(1,f.LengthDelimited).fork(),n).join(),e.renderInfo&&ut.internalBinaryWrite(e.renderInfo,t.tag(2,f.LengthDelimited).fork(),n).join();let i=n.writeUnknownFields;return i!==!1&&(i==!0?d.onWrite:i)(this.typeName,e,t),t}},it=new xt,Wt=class extends m{constructor(){super("youtube.response.browse.VideoInfo",[{no:168777401,name:"videoContext",kind:"message",T:()=>ot}])}create(e){let t=globalThis.Object.create(this.messagePrototype);return e!==void 0&&y(this,t,e),t}internalBinaryRead(e,t,n,i){let r=i??this.create(),c=e.pos+t;for(;e.pos<c;){let[o,s]=e.tag();switch(o){case 168777401:r.videoContext=ot.internalBinaryRead(e,e.uint32(),n,r.videoContext);break;default:let a=n.readUnknownField;if(a==="throw")throw new globalThis.Error(`Unknown field ${o} (wire type ${s}) for ${this.typeName}`);let u=e.skip(s);a!==!1&&(a===!0?d.onRead:a)(this.typeName,r,o,s,u)}}return r}internalBinaryWrite(e,t,n){e.videoContext&&ot.internalBinaryWrite(e.videoContext,t.tag(168777401,f.LengthDelimited).fork(),n).join();let i=n.writeUnknownFields;return i!==!1&&(i==!0?d.onWrite:i)(this.typeName,e,t),t}},at=new Wt,Nt=class extends m{constructor(){super("youtube.response.browse.VideoContext",[{no:5,name:"videoContent",kind:"message",T:()=>st}])}create(e){let t=globalThis.Object.create(this.messagePrototype);return e!==void 0&&y(this,t,e),t}internalBinaryRead(e,t,n,i){let r=i??this.create(),c=e.pos+t;for(;e.pos<c;){let[o,s]=e.tag();switch(o){case 5:r.videoContent=st.internalBinaryRead(e,e.uint32(),n,r.videoContent);break;default:let a=n.readUnknownField;if(a==="throw")throw new globalThis.Error(`Unknown field ${o} (wire type ${s}) for ${this.typeName}`);let u=e.skip(s);a!==!1&&(a===!0?d.onRead:a)(this.typeName,r,o,s,u)}}return r}internalBinaryWrite(e,t,n){e.videoContent&&st.internalBinaryWrite(e.videoContent,t.tag(5,f.LengthDelimited).fork(),n).join();let i=n.writeUnknownFields;return i!==!1&&(i==!0?d.onWrite:i)(this.typeName,e,t),t}},ot=new Nt,St=class extends m{constructor(){super("youtube.response.browse.VideoContent",[{no:465160965,name:"timedLyricsRender",kind:"message",T:()=>lt}])}create(e){let t=globalThis.Object.create(this.messagePrototype);return e!==void 0&&y(this,t,e),t}internalBinaryRead(e,t,n,i){let r=i??this.create(),c=e.pos+t;for(;e.pos<c;){let[o,s]=e.tag();switch(o){case 465160965:r.timedLyricsRender=lt.internalBinaryRead(e,e.uint32(),n,r.timedLyricsRender);break;default:let a=n.readUnknownField;if(a==="throw")throw new globalThis.Error(`Unknown field ${o} (wire type ${s}) for ${this.typeName}`);let u=e.skip(s);a!==!1&&(a===!0?d.onRead:a)(this.typeName,r,o,s,u)}}return r}internalBinaryWrite(e,t,n){e.timedLyricsRender&&lt.internalBinaryWrite(e.timedLyricsRender,t.tag(465160965,f.LengthDelimited).fork(),n).join();let i=n.writeUnknownFields;return i!==!1&&(i==!0?d.onWrite:i)(this.typeName,e,t),t}},st=new St,Ot=class extends m{constructor(){super("youtube.response.browse.TimedLyricsRender",[{no:4,name:"timedLyricsContent",kind:"message",T:()=>ct}])}create(e){let t=globalThis.Object.create(this.messagePrototype);return e!==void 0&&y(this,t,e),t}internalBinaryRead(e,t,n,i){let r=i??this.create(),c=e.pos+t;for(;e.pos<c;){let[o,s]=e.tag();switch(o){case 4:r.timedLyricsContent=ct.internalBinaryRead(e,e.uint32(),n,r.timedLyricsContent);break;default:let a=n.readUnknownField;if(a==="throw")throw new globalThis.Error(`Unknown field ${o} (wire type ${s}) for ${this.typeName}`);let u=e.skip(s);a!==!1&&(a===!0?d.onRead:a)(this.typeName,r,o,s,u)}}return r}internalBinaryWrite(e,t,n){e.timedLyricsContent&&ct.internalBinaryWrite(e.timedLyricsContent,t.tag(4,f.LengthDelimited).fork(),n).join();let i=n.writeUnknownFields;return i!==!1&&(i==!0?d.onWrite:i)(this.typeName,e,t),t}},lt=new Ot,Pt=class extends m{constructor(){super("youtube.response.browse.TimedLyricsContent",[{no:1,name:"runs",kind:"message",repeat:1,T:()=>q},{no:2,name:"footerLabel",kind:"scalar",T:9}])}create(e){let t=globalThis.Object.create(this.messagePrototype);return t.runs=[],t.footerLabel="",e!==void 0&&y(this,t,e),t}internalBinaryRead(e,t,n,i){let r=i??this.create(),c=e.pos+t;for(;e.pos<c;){let[o,s]=e.tag();switch(o){case 1:r.runs.push(q.internalBinaryRead(e,e.uint32(),n));break;case 2:r.footerLabel=e.string();break;default:let a=n.readUnknownField;if(a==="throw")throw new globalThis.Error(`Unknown field ${o} (wire type ${s}) for ${this.typeName}`);let u=e.skip(s);a!==!1&&(a===!0?d.onRead:a)(this.typeName,r,o,s,u)}}return r}internalBinaryWrite(e,t,n){for(let r=0;r<e.runs.length;r++)q.internalBinaryWrite(e.runs[r],t.tag(1,f.LengthDelimited).fork(),n).join();e.footerLabel!==""&&t.tag(2,f.LengthDelimited).string(e.footerLabel);let i=n.writeUnknownFields;return i!==!1&&(i==!0?d.onWrite:i)(this.typeName,e,t),t}},ct=new Pt,Ut=class extends m{constructor(){super("youtube.response.browse.RenderInfo",[{no:183314536,name:"layoutRender",kind:"message",T:()=>ft}])}create(e){let t=globalThis.Object.create(this.messagePrototype);return e!==void 0&&y(this,t,e),t}internalBinaryRead(e,t,n,i){let r=i??this.create(),c=e.pos+t;for(;e.pos<c;){let[o,s]=e.tag();switch(o){case 183314536:r.layoutRender=ft.internalBinaryRead(e,e.uint32(),n,r.layoutRender);break;default:let a=n.readUnknownField;if(a==="throw")throw new globalThis.Error(`Unknown field ${o} (wire type ${s}) for ${this.typeName}`);let u=e.skip(s);a!==!1&&(a===!0?d.onRead:a)(this.typeName,r,o,s,u)}}return r}internalBinaryWrite(e,t,n){e.layoutRender&&ft.internalBinaryWrite(e.layoutRender,t.tag(183314536,f.LengthDelimited).fork(),n).join();let i=n.writeUnknownFields;return i!==!1&&(i==!0?d.onWrite:i)(this.typeName,e,t),t}},ut=new Ut,Et=class extends m{constructor(){super("youtube.response.browse.LayoutRender",[{no:1,name:"eml",kind:"scalar",T:9}])}create(e){let t=globalThis.Object.create(this.messagePrototype);return t.eml="",e!==void 0&&y(this,t,e),t}internalBinaryRead(e,t,n,i){let r=i??this.create(),c=e.pos+t;for(;e.pos<c;){let[o,s]=e.tag();switch(o){case 1:r.eml=e.string();break;default:let a=n.readUnknownField;if(a==="throw")throw new globalThis.Error(`Unknown field ${o} (wire type ${s}) for ${this.typeName}`);let u=e.skip(s);a!==!1&&(a===!0?d.onRead:a)(this.typeName,r,o,s,u)}}return r}internalBinaryWrite(e,t,n){e.eml!==""&&t.tag(1,f.LengthDelimited).string(e.eml);let i=n.writeUnknownFields;return i!==!1&&(i==!0?d.onWrite:i)(this.typeName,e,t),t}},ft=new Et,Ft=class extends m{constructor(){super("youtube.response.browse.ShelfRenderer",[{no:5,name:"richSectionContent",kind:"message",T:()=>pt}])}create(e){let t=globalThis.Object.create(this.messagePrototype);return e!==void 0&&y(this,t,e),t}internalBinaryRead(e,t,n,i){let r=i??this.create(),c=e.pos+t;for(;e.pos<c;){let[o,s]=e.tag();switch(o){case 5:r.richSectionContent=pt.internalBinaryRead(e,e.uint32(),n,r.richSectionContent);break;default:let a=n.readUnknownField;if(a==="throw")throw new globalThis.Error(`Unknown field ${o} (wire type ${s}) for ${this.typeName}`);let u=e.skip(s);a!==!1&&(a===!0?d.onRead:a)(this.typeName,r,o,s,u)}}return r}internalBinaryWrite(e,t,n){e.richSectionContent&&pt.internalBinaryWrite(e.richSectionContent,t.tag(5,f.LengthDelimited).fork(),n).join();let i=n.writeUnknownFields;return i!==!1&&(i==!0?d.onWrite:i)(this.typeName,e,t),t}},dt=new Ft,Lt=class extends m{constructor(){super("youtube.response.browse.RichSectionContent",[{no:51431404,name:"reelShelfRenderer",kind:"message",T:()=>yt}])}create(e){let t=globalThis.Object.create(this.messagePrototype);return e!==void 0&&y(this,t,e),t}internalBinaryRead(e,t,n,i){let r=i??this.create(),c=e.pos+t;for(;e.pos<c;){let[o,s]=e.tag();switch(o){case 51431404:r.reelShelfRenderer=yt.internalBinaryRead(e,e.uint32(),n,r.reelShelfRenderer);break;default:let a=n.readUnknownField;if(a==="throw")throw new globalThis.Error(`Unknown field ${o} (wire type ${s}) for ${this.typeName}`);let u=e.skip(s);a!==!1&&(a===!0?d.onRead:a)(this.typeName,r,o,s,u)}}return r}internalBinaryWrite(e,t,n){e.reelShelfRenderer&&yt.internalBinaryWrite(e.reelShelfRenderer,t.tag(51431404,f.LengthDelimited).fork(),n).join();let i=n.writeUnknownFields;return i!==!1&&(i==!0?d.onWrite:i)(this.typeName,e,t),t}},pt=new Lt,At=class extends m{constructor(){super("youtube.response.browse.ReelShelfRenderer",[{no:1,name:"richItemContents",kind:"message",repeat:1,T:()=>te}])}create(e){let t=globalThis.Object.create(this.messagePrototype);return t.richItemContents=[],e!==void 0&&y(this,t,e),t}internalBinaryRead(e,t,n,i){let r=i??this.create(),c=e.pos+t;for(;e.pos<c;){let[o,s]=e.tag();switch(o){case 1:r.richItemContents.push(te.internalBinaryRead(e,e.uint32(),n));break;default:let a=n.readUnknownField;if(a==="throw")throw new globalThis.Error(`Unknown field ${o} (wire type ${s}) for ${this.typeName}`);let u=e.skip(s);a!==!1&&(a===!0?d.onRead:a)(this.typeName,r,o,s,u)}}return r}internalBinaryWrite(e,t,n){for(let r=0;r<e.richItemContents.length;r++)te.internalBinaryWrite(e.richItemContents[r],t.tag(1,f.LengthDelimited).fork(),n).join();let i=n.writeUnknownFields;return i!==!1&&(i==!0?d.onWrite:i)(this.typeName,e,t),t}},yt=new At,Dt=class extends m{constructor(){super("youtube.response.browse.MusicDescriptionShelfRenderer",[{no:3,name:"description",kind:"message",T:()=>W},{no:10,name:"footer",kind:"message",T:()=>W}])}create(e){let t=globalThis.Object.create(this.messagePrototype);return e!==void 0&&y(this,t,e),t}internalBinaryRead(e,t,n,i){let r=i??this.create(),c=e.pos+t;for(;e.pos<c;){let[o,s]=e.tag();switch(o){case 3:r.description=W.internalBinaryRead(e,e.uint32(),n,r.description);break;case 10:r.footer=W.internalBinaryRead(e,e.uint32(),n,r.footer);break;default:let a=n.readUnknownField;if(a==="throw")throw new globalThis.Error(`Unknown field ${o} (wire type ${s}) for ${this.typeName}`);let u=e.skip(s);a!==!1&&(a===!0?d.onRead:a)(this.typeName,r,o,s,u)}}return r}internalBinaryWrite(e,t,n){e.description&&W.internalBinaryWrite(e.description,t.tag(3,f.LengthDelimited).fork(),n).join(),e.footer&&W.internalBinaryWrite(e.footer,t.tag(10,f.LengthDelimited).fork(),n).join();let i=n.writeUnknownFields;return i!==!1&&(i==!0?d.onWrite:i)(this.typeName,e,t),t}},ht=new Dt;var gs=g(h(),1);var Vt=class extends m{constructor(){super("youtube.response.next.Next",[{no:7,name:"content",kind:"message",T:()=>$t},{no:8,name:"onResponseReceivedAction",kind:"message",T:()=>E}])}create(e){let t=globalThis.Object.create(this.messagePrototype);return e!==void 0&&y(this,t,e),t}internalBinaryRead(e,t,n,i){let r=i??this.create(),c=e.pos+t;for(;e.pos<c;){let[o,s]=e.tag();switch(o){case 7:r.content=$t.internalBinaryRead(e,e.uint32(),n,r.content);break;case 8:r.onResponseReceivedAction=E.internalBinaryRead(e,e.uint32(),n,r.onResponseReceivedAction);break;default:let a=n.readUnknownField;if(a==="throw")throw new globalThis.Error(`Unknown field ${o} (wire type ${s}) for ${this.typeName}`);let u=e.skip(s);a!==!1&&(a===!0?d.onRead:a)(this.typeName,r,o,s,u)}}return r}internalBinaryWrite(e,t,n){e.content&&$t.internalBinaryWrite(e.content,t.tag(7,f.LengthDelimited).fork(),n).join(),e.onResponseReceivedAction&&E.internalBinaryWrite(e.onResponseReceivedAction,t.tag(8,f.LengthDelimited).fork(),n).join();let i=n.writeUnknownFields;return i!==!1&&(i==!0?d.onWrite:i)(this.typeName,e,t),t}},re=new Vt,Mt=class extends m{constructor(){super("youtube.response.next.Content",[{no:51779735,name:"nextResult",kind:"message",T:()=>jt}])}create(e){let t=globalThis.Object.create(this.messagePrototype);return e!==void 0&&y(this,t,e),t}internalBinaryRead(e,t,n,i){let r=i??this.create(),c=e.pos+t;for(;e.pos<c;){let[o,s]=e.tag();switch(o){case 51779735:r.nextResult=jt.internalBinaryRead(e,e.uint32(),n,r.nextResult);break;default:let a=n.readUnknownField;if(a==="throw")throw new globalThis.Error(`Unknown field ${o} (wire type ${s}) for ${this.typeName}`);let u=e.skip(s);a!==!1&&(a===!0?d.onRead:a)(this.typeName,r,o,s,u)}}return r}internalBinaryWrite(e,t,n){e.nextResult&&jt.internalBinaryWrite(e.nextResult,t.tag(51779735,f.LengthDelimited).fork(),n).join();let i=n.writeUnknownFields;return i!==!1&&(i==!0?d.onWrite:i)(this.typeName,e,t),t}},$t=new Mt,vt=class extends m{constructor(){super("youtube.response.next.NextResult",[{no:1,name:"content",kind:"message",T:()=>E}])}create(e){let t=globalThis.Object.create(this.messagePrototype);return e!==void 0&&y(this,t,e),t}internalBinaryRead(e,t,n,i){let r=i??this.create(),c=e.pos+t;for(;e.pos<c;){let[o,s]=e.tag();switch(o){case 1:r.content=E.internalBinaryRead(e,e.uint32(),n,r.content);break;default:let a=n.readUnknownField;if(a==="throw")throw new globalThis.Error(`Unknown field ${o} (wire type ${s}) for ${this.typeName}`);let u=e.skip(s);a!==!1&&(a===!0?d.onRead:a)(this.typeName,r,o,s,u)}}return r}internalBinaryWrite(e,t,n){e.content&&E.internalBinaryWrite(e.content,t.tag(1,f.LengthDelimited).fork(),n).join();let i=n.writeUnknownFields;return i!==!1&&(i==!0?d.onWrite:i)(this.typeName,e,t),t}},jt=new vt;var xs=g(h(),1);var Kt=class extends m{constructor(){super("youtube.response.search.Search",[{no:4,name:"content",kind:"message",T:()=>E},{no:7,name:"onResponseReceivedCommand",kind:"message",T:()=>Gt}])}create(e){let t=globalThis.Object.create(this.messagePrototype);return e!==void 0&&y(this,t,e),t}internalBinaryRead(e,t,n,i){let r=i??this.create(),c=e.pos+t;for(;e.pos<c;){let[o,s]=e.tag();switch(o){case 4:r.content=E.internalBinaryRead(e,e.uint32(),n,r.content);break;case 7:r.onResponseReceivedCommand=Gt.internalBinaryRead(e,e.uint32(),n,r.onResponseReceivedCommand);break;default:let a=n.readUnknownField;if(a==="throw")throw new globalThis.Error(`Unknown field ${o} (wire type ${s}) for ${this.typeName}`);let u=e.skip(s);a!==!1&&(a===!0?d.onRead:a)(this.typeName,r,o,s,u)}}return r}internalBinaryWrite(e,t,n){e.content&&E.internalBinaryWrite(e.content,t.tag(4,f.LengthDelimited).fork(),n).join(),e.onResponseReceivedCommand&&Gt.internalBinaryWrite(e.onResponseReceivedCommand,t.tag(7,f.LengthDelimited).fork(),n).join();let i=n.writeUnknownFields;return i!==!1&&(i==!0?d.onWrite:i)(this.typeName,e,t),t}},Yr=new Kt,Ht=class extends m{constructor(){super("youtube.response.search.OnResponseReceivedCommand",[{no:50195462,name:"itemSectionRenderer",kind:"message",T:()=>z},{no:49399797,name:"appendContinuationItemsAction",kind:"message",T:()=>Y}])}create(e){let t=globalThis.Object.create(this.messagePrototype);return e!==void 0&&y(this,t,e),t}internalBinaryRead(e,t,n,i){let r=i??this.create(),c=e.pos+t;for(;e.pos<c;){let[o,s]=e.tag();switch(o){case 50195462:r.itemSectionRenderer=z.internalBinaryRead(e,e.uint32(),n,r.itemSectionRenderer);break;case 49399797:r.appendContinuationItemsAction=Y.internalBinaryRead(e,e.uint32(),n,r.appendContinuationItemsAction);break;default:let a=n.readUnknownField;if(a==="throw")throw new globalThis.Error(`Unknown field ${o} (wire type ${s}) for ${this.typeName}`);let u=e.skip(s);a!==!1&&(a===!0?d.onRead:a)(this.typeName,r,o,s,u)}}return r}internalBinaryWrite(e,t,n){e.itemSectionRenderer&&z.internalBinaryWrite(e.itemSectionRenderer,t.tag(50195462,f.LengthDelimited).fork(),n).join(),e.appendContinuationItemsAction&&Y.internalBinaryWrite(e.appendContinuationItemsAction,t.tag(49399797,f.LengthDelimited).fork(),n).join();let i=n.writeUnknownFields;return i!==!1&&(i==!0?d.onWrite:i)(this.typeName,e,t),t}},Gt=new Ht;var Us=g(h(),1);var Zt=class extends m{constructor(){super("youtube.response.shorts.Shorts",[{no:2,name:"entries",kind:"message",repeat:2,T:()=>_t}])}create(e){let t=globalThis.Object.create(this.messagePrototype);return t.entries=[],e!==void 0&&y(this,t,e),t}internalBinaryRead(e,t,n,i){let r=i??this.create(),c=e.pos+t;for(;e.pos<c;){let[o,s]=e.tag();switch(o){case 2:r.entries.push(_t.internalBinaryRead(e,e.uint32(),n));break;default:let a=n.readUnknownField;if(a==="throw")throw new globalThis.Error(`Unknown field ${o} (wire type ${s}) for ${this.typeName}`);let u=e.skip(s);a!==!1&&(a===!0?d.onRead:a)(this.typeName,r,o,s,u)}}return r}internalBinaryWrite(e,t,n){for(let r=0;r<e.entries.length;r++)_t.internalBinaryWrite(e.entries[r],t.tag(2,f.LengthDelimited).fork(),n).join();let i=n.writeUnknownFields;return i!==!1&&(i==!0?d.onWrite:i)(this.typeName,e,t),t}},zr=new Zt,Qt=class extends m{constructor(){super("youtube.response.shorts.Entry",[{no:1,name:"command",kind:"message",T:()=>Jt}])}create(e){let t=globalThis.Object.create(this.messagePrototype);return e!==void 0&&y(this,t,e),t}internalBinaryRead(e,t,n,i){let r=i??this.create(),c=e.pos+t;for(;e.pos<c;){let[o,s]=e.tag();switch(o){case 1:r.command=Jt.internalBinaryRead(e,e.uint32(),n,r.command);break;default:let a=n.readUnknownField;if(a==="throw")throw new globalThis.Error(`Unknown field ${o} (wire type ${s}) for ${this.typeName}`);let u=e.skip(s);a!==!1&&(a===!0?d.onRead:a)(this.typeName,r,o,s,u)}}return r}internalBinaryWrite(e,t,n){e.command&&Jt.internalBinaryWrite(e.command,t.tag(1,f.LengthDelimited).fork(),n).join();let i=n.writeUnknownFields;return i!==!1&&(i==!0?d.onWrite:i)(this.typeName,e,t),t}},_t=new Qt,en=class extends m{constructor(){super("youtube.response.shorts.Command",[{no:139608561,name:"reelWatchEndpoint",kind:"message",T:()=>Xt}])}create(e){let t=globalThis.Object.create(this.messagePrototype);return e!==void 0&&y(this,t,e),t}internalBinaryRead(e,t,n,i){let r=i??this.create(),c=e.pos+t;for(;e.pos<c;){let[o,s]=e.tag();switch(o){case 139608561:r.reelWatchEndpoint=Xt.internalBinaryRead(e,e.uint32(),n,r.reelWatchEndpoint);break;default:let a=n.readUnknownField;if(a==="throw")throw new globalThis.Error(`Unknown field ${o} (wire type ${s}) for ${this.typeName}`);let u=e.skip(s);a!==!1&&(a===!0?d.onRead:a)(this.typeName,r,o,s,u)}}return r}internalBinaryWrite(e,t,n){e.reelWatchEndpoint&&Xt.internalBinaryWrite(e.reelWatchEndpoint,t.tag(139608561,f.LengthDelimited).fork(),n).join();let i=n.writeUnknownFields;return i!==!1&&(i==!0?d.onWrite:i)(this.typeName,e,t),t}},Jt=new en,tn=class extends m{constructor(){super("youtube.response.shorts.ReelWatchEndpoint",[{no:8,name:"overlay",kind:"message",T:()=>Yt},{no:16,name:"adClientParams",kind:"message",T:()=>qt}])}create(e){let t=globalThis.Object.create(this.messagePrototype);return e!==void 0&&y(this,t,e),t}internalBinaryRead(e,t,n,i){let r=i??this.create(),c=e.pos+t;for(;e.pos<c;){let[o,s]=e.tag();switch(o){case 8:r.overlay=Yt.internalBinaryRead(e,e.uint32(),n,r.overlay);break;case 16:r.adClientParams=qt.internalBinaryRead(e,e.uint32(),n,r.adClientParams);break;default:let a=n.readUnknownField;if(a==="throw")throw new globalThis.Error(`Unknown field ${o} (wire type ${s}) for ${this.typeName}`);let u=e.skip(s);a!==!1&&(a===!0?d.onRead:a)(this.typeName,r,o,s,u)}}return r}internalBinaryWrite(e,t,n){e.overlay&&Yt.internalBinaryWrite(e.overlay,t.tag(8,f.LengthDelimited).fork(),n).join(),e.adClientParams&&qt.internalBinaryWrite(e.adClientParams,t.tag(16,f.LengthDelimited).fork(),n).join();let i=n.writeUnknownFields;return i!==!1&&(i==!0?d.onWrite:i)(this.typeName,e,t),t}},Xt=new tn,nn=class extends m{constructor(){super("youtube.response.shorts.AdClientParams",[{no:1,name:"isAd",kind:"scalar",T:8}])}create(e){let t=globalThis.Object.create(this.messagePrototype);return t.isAd=!1,e!==void 0&&y(this,t,e),t}internalBinaryRead(e,t,n,i){let r=i??this.create(),c=e.pos+t;for(;e.pos<c;){let[o,s]=e.tag();switch(o){case 1:r.isAd=e.bool();break;default:let a=n.readUnknownField;if(a==="throw")throw new globalThis.Error(`Unknown field ${o} (wire type ${s}) for ${this.typeName}`);let u=e.skip(s);a!==!1&&(a===!0?d.onRead:a)(this.typeName,r,o,s,u)}}return r}internalBinaryWrite(e,t,n){e.isAd!==!1&&t.tag(1,f.Varint).bool(e.isAd);let i=n.writeUnknownFields;return i!==!1&&(i==!0?d.onWrite:i)(this.typeName,e,t),t}},qt=new nn,rn=class extends m{constructor(){super("youtube.response.shorts.Overlay",[{no:139970731,name:"reelPlayerOverlayRenderer",kind:"message",T:()=>zt}])}create(e){let t=globalThis.Object.create(this.messagePrototype);return e!==void 0&&y(this,t,e),t}internalBinaryRead(e,t,n,i){let r=i??this.create(),c=e.pos+t;for(;e.pos<c;){let[o,s]=e.tag();switch(o){case 139970731:r.reelPlayerOverlayRenderer=zt.internalBinaryRead(e,e.uint32(),n,r.reelPlayerOverlayRenderer);break;default:let a=n.readUnknownField;if(a==="throw")throw new globalThis.Error(`Unknown field ${o} (wire type ${s}) for ${this.typeName}`);let u=e.skip(s);a!==!1&&(a===!0?d.onRead:a)(this.typeName,r,o,s,u)}}return r}internalBinaryWrite(e,t,n){e.reelPlayerOverlayRenderer&&zt.internalBinaryWrite(e.reelPlayerOverlayRenderer,t.tag(139970731,f.LengthDelimited).fork(),n).join();let i=n.writeUnknownFields;return i!==!1&&(i==!0?d.onWrite:i)(this.typeName,e,t),t}},Yt=new rn,an=class extends m{constructor(){super("youtube.response.shorts.ReelPlayerOverlayRenderer",[{no:12,name:"style",kind:"scalar",T:5}])}create(e){let t=globalThis.Object.create(this.messagePrototype);return t.style=0,e!==void 0&&y(this,t,e),t}internalBinaryRead(e,t,n,i){let r=i??this.create(),c=e.pos+t;for(;e.pos<c;){let[o,s]=e.tag();switch(o){case 12:r.style=e.int32();break;default:let a=n.readUnknownField;if(a==="throw")throw new globalThis.Error(`Unknown field ${o} (wire type ${s}) for ${this.typeName}`);let u=e.skip(s);a!==!1&&(a===!0?d.onRead:a)(this.typeName,r,o,s,u)}}return r}internalBinaryWrite(e,t,n){e.style!==0&&t.tag(12,f.Varint).int32(e.style);let i=n.writeUnknownFields;return i!==!1&&(i==!0?d.onWrite:i)(this.typeName,e,t),t}},zt=new an;var $s=g(h(),1);var ln=class extends m{constructor(){super("youtube.response.guide.Guide",[{no:4,name:"labelItems",kind:"message",repeat:1,T:()=>ie},{no:6,name:"iconItems",kind:"message",repeat:1,T:()=>ie}])}create(e){let t=globalThis.Object.create(this.messagePrototype);return t.labelItems=[],t.iconItems=[],e!==void 0&&y(this,t,e),t}internalBinaryRead(e,t,n,i){let r=i??this.create(),c=e.pos+t;for(;e.pos<c;){let[o,s]=e.tag();switch(o){case 4:r.labelItems.push(ie.internalBinaryRead(e,e.uint32(),n));break;case 6:r.iconItems.push(ie.internalBinaryRead(e,e.uint32(),n));break;default:let a=n.readUnknownField;if(a==="throw")throw new globalThis.Error(`Unknown field ${o} (wire type ${s}) for ${this.typeName}`);let u=e.skip(s);a!==!1&&(a===!0?d.onRead:a)(this.typeName,r,o,s,u)}}return r}internalBinaryWrite(e,t,n){for(let r=0;r<e.labelItems.length;r++)ie.internalBinaryWrite(e.labelItems[r],t.tag(4,f.LengthDelimited).fork(),n).join();for(let r=0;r<e.iconItems.length;r++)ie.internalBinaryWrite(e.iconItems[r],t.tag(6,f.LengthDelimited).fork(),n).join();let i=n.writeUnknownFields;return i!==!1&&(i==!0?d.onWrite:i)(this.typeName,e,t),t}},Zr=new ln,cn=class extends m{constructor(){super("youtube.response.guide.Item",[{no:117866661,name:"guideSectionRenderer",kind:"message",T:()=>on}])}create(e){let t=globalThis.Object.create(this.messagePrototype);return e!==void 0&&y(this,t,e),t}internalBinaryRead(e,t,n,i){let r=i??this.create(),c=e.pos+t;for(;e.pos<c;){let[o,s]=e.tag();switch(o){case 117866661:r.guideSectionRenderer=on.internalBinaryRead(e,e.uint32(),n,r.guideSectionRenderer);break;default:let a=n.readUnknownField;if(a==="throw")throw new globalThis.Error(`Unknown field ${o} (wire type ${s}) for ${this.typeName}`);let u=e.skip(s);a!==!1&&(a===!0?d.onRead:a)(this.typeName,r,o,s,u)}}return r}internalBinaryWrite(e,t,n){e.guideSectionRenderer&&on.internalBinaryWrite(e.guideSectionRenderer,t.tag(117866661,f.LengthDelimited).fork(),n).join();let i=n.writeUnknownFields;return i!==!1&&(i==!0?d.onWrite:i)(this.typeName,e,t),t}},ie=new cn,un=class extends m{constructor(){super("youtube.response.guide.GuideSectionRenderer",[{no:1,name:"rendererItems",kind:"message",repeat:1,T:()=>sn}])}create(e){let t=globalThis.Object.create(this.messagePrototype);return t.rendererItems=[],e!==void 0&&y(this,t,e),t}internalBinaryRead(e,t,n,i){let r=i??this.create(),c=e.pos+t;for(;e.pos<c;){let[o,s]=e.tag();switch(o){case 1:r.rendererItems.push(sn.internalBinaryRead(e,e.uint32(),n));break;default:let a=n.readUnknownField;if(a==="throw")throw new globalThis.Error(`Unknown field ${o} (wire type ${s}) for ${this.typeName}`);let u=e.skip(s);a!==!1&&(a===!0?d.onRead:a)(this.typeName,r,o,s,u)}}return r}internalBinaryWrite(e,t,n){for(let r=0;r<e.rendererItems.length;r++)sn.internalBinaryWrite(e.rendererItems[r],t.tag(1,f.LengthDelimited).fork(),n).join();let i=n.writeUnknownFields;return i!==!1&&(i==!0?d.onWrite:i)(this.typeName,e,t),t}},on=new un,fn=class extends m{constructor(){super("youtube.response.guide.RendererItem",[{no:318370163,name:"iconRender",kind:"message",T:()=>ae},{no:117501096,name:"labelRender",kind:"message",T:()=>ae}])}create(e){let t=globalThis.Object.create(this.messagePrototype);return e!==void 0&&y(this,t,e),t}internalBinaryRead(e,t,n,i){let r=i??this.create(),c=e.pos+t;for(;e.pos<c;){let[o,s]=e.tag();switch(o){case 318370163:r.iconRender=ae.internalBinaryRead(e,e.uint32(),n,r.iconRender);break;case 117501096:r.labelRender=ae.internalBinaryRead(e,e.uint32(),n,r.labelRender);break;default:let a=n.readUnknownField;if(a==="throw")throw new globalThis.Error(`Unknown field ${o} (wire type ${s}) for ${this.typeName}`);let u=e.skip(s);a!==!1&&(a===!0?d.onRead:a)(this.typeName,r,o,s,u)}}return r}internalBinaryWrite(e,t,n){e.iconRender&&ae.internalBinaryWrite(e.iconRender,t.tag(318370163,f.LengthDelimited).fork(),n).join(),e.labelRender&&ae.internalBinaryWrite(e.labelRender,t.tag(117501096,f.LengthDelimited).fork(),n).join();let i=n.writeUnknownFields;return i!==!1&&(i==!0?d.onWrite:i)(this.typeName,e,t),t}},sn=new fn,dn=class extends m{constructor(){super("youtube.response.guide.guideEntryRenderer",[{no:1,name:"browseId",kind:"scalar",T:9}])}create(e){let t=globalThis.Object.create(this.messagePrototype);return t.browseId="",e!==void 0&&y(this,t,e),t}internalBinaryRead(e,t,n,i){let r=i??this.create(),c=e.pos+t;for(;e.pos<c;){let[o,s]=e.tag();switch(o){case 1:r.browseId=e.string();break;default:let a=n.readUnknownField;if(a==="throw")throw new globalThis.Error(`Unknown field ${o} (wire type ${s}) for ${this.typeName}`);let u=e.skip(s);a!==!1&&(a===!0?d.onRead:a)(this.typeName,r,o,s,u)}}return r}internalBinaryWrite(e,t,n){e.browseId!==""&&t.tag(1,f.LengthDelimited).string(e.browseId);let i=n.writeUnknownFields;return i!==!1&&(i==!0?d.onWrite:i)(this.typeName,e,t),t}},ae=new dn;var Hs=g(h(),1);var Tn=class extends m{constructor(){super("youtube.response.player.Player",[{no:7,name:"adPlacements",kind:"message",repeat:1,T:()=>pn},{no:2,name:"playabilityStatus",kind:"message",T:()=>hn},{no:9,name:"playbackTracking",kind:"message",T:()=>bn},{no:10,name:"captions",kind:"message",T:()=>kn},{no:68,name:"adSlots",kind:"message",repeat:1,T:()=>Bn}])}create(e){let t=globalThis.Object.create(this.messagePrototype);return t.adPlacements=[],t.adSlots=[],e!==void 0&&y(this,t,e),t}internalBinaryRead(e,t,n,i){let r=i??this.create(),c=e.pos+t;for(;e.pos<c;){let[o,s]=e.tag();switch(o){case 7:r.adPlacements.push(pn.internalBinaryRead(e,e.uint32(),n));break;case 2:r.playabilityStatus=hn.internalBinaryRead(e,e.uint32(),n,r.playabilityStatus);break;case 9:r.playbackTracking=bn.internalBinaryRead(e,e.uint32(),n,r.playbackTracking);break;case 10:r.captions=kn.internalBinaryRead(e,e.uint32(),n,r.captions);break;case 68:r.adSlots.push(Bn.internalBinaryRead(e,e.uint32(),n));break;default:let a=n.readUnknownField;if(a==="throw")throw new globalThis.Error(`Unknown field ${o} (wire type ${s}) for ${this.typeName}`);let u=e.skip(s);a!==!1&&(a===!0?d.onRead:a)(this.typeName,r,o,s,u)}}return r}internalBinaryWrite(e,t,n){for(let r=0;r<e.adPlacements.length;r++)pn.internalBinaryWrite(e.adPlacements[r],t.tag(7,f.LengthDelimited).fork(),n).join();e.playabilityStatus&&hn.internalBinaryWrite(e.playabilityStatus,t.tag(2,f.LengthDelimited).fork(),n).join(),e.playbackTracking&&bn.internalBinaryWrite(e.playbackTracking,t.tag(9,f.LengthDelimited).fork(),n).join(),e.captions&&kn.internalBinaryWrite(e.captions,t.tag(10,f.LengthDelimited).fork(),n).join();for(let r=0;r<e.adSlots.length;r++)Bn.internalBinaryWrite(e.adSlots[r],t.tag(68,f.LengthDelimited).fork(),n).join();let i=n.writeUnknownFields;return i!==!1&&(i==!0?d.onWrite:i)(this.typeName,e,t),t}},oe=new Tn,Cn=class extends m{constructor(){super("youtube.response.player.AdPlacement",[{no:84813246,name:"adPlacementRenderer",kind:"message",T:()=>yn}])}create(e){let t=globalThis.Object.create(this.messagePrototype);return e!==void 0&&y(this,t,e),t}internalBinaryRead(e,t,n,i){let r=i??this.create(),c=e.pos+t;for(;e.pos<c;){let[o,s]=e.tag();switch(o){case 84813246:r.adPlacementRenderer=yn.internalBinaryRead(e,e.uint32(),n,r.adPlacementRenderer);break;default:let a=n.readUnknownField;if(a==="throw")throw new globalThis.Error(`Unknown field ${o} (wire type ${s}) for ${this.typeName}`);let u=e.skip(s);a!==!1&&(a===!0?d.onRead:a)(this.typeName,r,o,s,u)}}return r}internalBinaryWrite(e,t,n){e.adPlacementRenderer&&yn.internalBinaryWrite(e.adPlacementRenderer,t.tag(84813246,f.LengthDelimited).fork(),n).join();let i=n.writeUnknownFields;return i!==!1&&(i==!0?d.onWrite:i)(this.typeName,e,t),t}},pn=new Cn,xn=class extends m{constructor(){super("youtube.response.player.AdPlacementRenderer",[{no:4,name:"params",kind:"scalar",T:9}])}create(e){let t=globalThis.Object.create(this.messagePrototype);return t.params="",e!==void 0&&y(this,t,e),t}internalBinaryRead(e,t,n,i){let r=i??this.create(),c=e.pos+t;for(;e.pos<c;){let[o,s]=e.tag();switch(o){case 4:r.params=e.string();break;default:let a=n.readUnknownField;if(a==="throw")throw new globalThis.Error(`Unknown field ${o} (wire type ${s}) for ${this.typeName}`);let u=e.skip(s);a!==!1&&(a===!0?d.onRead:a)(this.typeName,r,o,s,u)}}return r}internalBinaryWrite(e,t,n){e.params!==""&&t.tag(4,f.LengthDelimited).string(e.params);let i=n.writeUnknownFields;return i!==!1&&(i==!0?d.onWrite:i)(this.typeName,e,t),t}},yn=new xn,Wn=class extends m{constructor(){super("youtube.response.player.PlayabilityStatus",[{no:21,name:"pictureInPictureRender",kind:"message",T:()=>me},{no:11,name:"backgroundPlayerRender",kind:"message",T:()=>ge}])}create(e){let t=globalThis.Object.create(this.messagePrototype);return e!==void 0&&y(this,t,e),t}internalBinaryRead(e,t,n,i){let r=i??this.create(),c=e.pos+t;for(;e.pos<c;){let[o,s]=e.tag();switch(o){case 21:r.pictureInPictureRender=me.internalBinaryRead(e,e.uint32(),n,r.pictureInPictureRender);break;case 11:r.backgroundPlayerRender=ge.internalBinaryRead(e,e.uint32(),n,r.backgroundPlayerRender);break;default:let a=n.readUnknownField;if(a==="throw")throw new globalThis.Error(`Unknown field ${o} (wire type ${s}) for ${this.typeName}`);let u=e.skip(s);a!==!1&&(a===!0?d.onRead:a)(this.typeName,r,o,s,u)}}return r}internalBinaryWrite(e,t,n){e.pictureInPictureRender&&me.internalBinaryWrite(e.pictureInPictureRender,t.tag(21,f.LengthDelimited).fork(),n).join(),e.backgroundPlayerRender&&ge.internalBinaryWrite(e.backgroundPlayerRender,t.tag(11,f.LengthDelimited).fork(),n).join();let i=n.writeUnknownFields;return i!==!1&&(i==!0?d.onWrite:i)(this.typeName,e,t),t}},hn=new Wn,Nn=class extends m{constructor(){super("youtube.response.player.PictureInPictureSupportedRenderer",[{no:151635310,name:"pictureInPictureAbility",kind:"message",T:()=>mn}])}create(e){let t=globalThis.Object.create(this.messagePrototype);return e!==void 0&&y(this,t,e),t}internalBinaryRead(e,t,n,i){let r=i??this.create(),c=e.pos+t;for(;e.pos<c;){let[o,s]=e.tag();switch(o){case 151635310:r.pictureInPictureAbility=mn.internalBinaryRead(e,e.uint32(),n,r.pictureInPictureAbility);break;default:let a=n.readUnknownField;if(a==="throw")throw new globalThis.Error(`Unknown field ${o} (wire type ${s}) for ${this.typeName}`);let u=e.skip(s);a!==!1&&(a===!0?d.onRead:a)(this.typeName,r,o,s,u)}}return r}internalBinaryWrite(e,t,n){e.pictureInPictureAbility&&mn.internalBinaryWrite(e.pictureInPictureAbility,t.tag(151635310,f.LengthDelimited).fork(),n).join();let i=n.writeUnknownFields;return i!==!1&&(i==!0?d.onWrite:i)(this.typeName,e,t),t}},me=new Nn,Sn=class extends m{constructor(){super("youtube.response.player.BackgroundSupportedRenderer",[{no:64657230,name:"backgroundAbility",kind:"message",T:()=>gn}])}create(e){let t=globalThis.Object.create(this.messagePrototype);return e!==void 0&&y(this,t,e),t}internalBinaryRead(e,t,n,i){let r=i??this.create(),c=e.pos+t;for(;e.pos<c;){let[o,s]=e.tag();switch(o){case 64657230:r.backgroundAbility=gn.internalBinaryRead(e,e.uint32(),n,r.backgroundAbility);break;default:let a=n.readUnknownField;if(a==="throw")throw new globalThis.Error(`Unknown field ${o} (wire type ${s}) for ${this.typeName}`);let u=e.skip(s);a!==!1&&(a===!0?d.onRead:a)(this.typeName,r,o,s,u)}}return r}internalBinaryWrite(e,t,n){e.backgroundAbility&&gn.internalBinaryWrite(e.backgroundAbility,t.tag(64657230,f.LengthDelimited).fork(),n).join();let i=n.writeUnknownFields;return i!==!1&&(i==!0?d.onWrite:i)(this.typeName,e,t),t}},ge=new Sn,On=class extends m{constructor(){super("youtube.response.player.PictureInPictureAbility",[{no:1,name:"active",kind:"scalar",T:8},{no:4,name:"f4",kind:"scalar",T:5},{no:6,name:"f6",kind:"scalar",T:5},{no:8,name:"f8",kind:"scalar",T:5}])}create(e){let t=globalThis.Object.create(this.messagePrototype);return t.active=!1,t.f4=0,t.f6=0,t.f8=0,e!==void 0&&y(this,t,e),t}internalBinaryRead(e,t,n,i){let r=i??this.create(),c=e.pos+t;for(;e.pos<c;){let[o,s]=e.tag();switch(o){case 1:r.active=e.bool();break;case 4:r.f4=e.int32();break;case 6:r.f6=e.int32();break;case 8:r.f8=e.int32();break;default:let a=n.readUnknownField;if(a==="throw")throw new globalThis.Error(`Unknown field ${o} (wire type ${s}) for ${this.typeName}`);let u=e.skip(s);a!==!1&&(a===!0?d.onRead:a)(this.typeName,r,o,s,u)}}return r}internalBinaryWrite(e,t,n){e.active!==!1&&t.tag(1,f.Varint).bool(e.active),e.f4!==0&&t.tag(4,f.Varint).int32(e.f4),e.f6!==0&&t.tag(6,f.Varint).int32(e.f6),e.f8!==0&&t.tag(8,f.Varint).int32(e.f8);let i=n.writeUnknownFields;return i!==!1&&(i==!0?d.onWrite:i)(this.typeName,e,t),t}},mn=new On,Pn=class extends m{constructor(){super("youtube.response.player.BackgroundAbility",[{no:1,name:"active",kind:"scalar",T:8}])}create(e){let t=globalThis.Object.create(this.messagePrototype);return t.active=!1,e!==void 0&&y(this,t,e),t}internalBinaryRead(e,t,n,i){let r=i??this.create(),c=e.pos+t;for(;e.pos<c;){let[o,s]=e.tag();switch(o){case 1:r.active=e.bool();break;default:let a=n.readUnknownField;if(a==="throw")throw new globalThis.Error(`Unknown field ${o} (wire type ${s}) for ${this.typeName}`);let u=e.skip(s);a!==!1&&(a===!0?d.onRead:a)(this.typeName,r,o,s,u)}}return r}internalBinaryWrite(e,t,n){e.active!==!1&&t.tag(1,f.Varint).bool(e.active);let i=n.writeUnknownFields;return i!==!1&&(i==!0?d.onWrite:i)(this.typeName,e,t),t}},gn=new Pn,Un=class extends m{constructor(){super("youtube.response.player.PlaybackTracking",[{no:1,name:"videostatsPlaybackUrl",kind:"message",T:()=>P},{no:2,name:"videostatsDelayplayUrl",kind:"message",T:()=>P},{no:3,name:"videostatsWatchtimeUrl",kind:"message",T:()=>P},{no:4,name:"ptrackingUrl",kind:"message",T:()=>P},{no:5,name:"qoeUrl",kind:"message",T:()=>P},{no:13,name:"atrUrl",kind:"message",T:()=>P},{no:15,name:"videostatsEngageUrl",kind:"message",T:()=>P},{no:18,name:"pageadViewthroughconversion",kind:"message",T:()=>P}])}create(e){let t=globalThis.Object.create(this.messagePrototype);return e!==void 0&&y(this,t,e),t}internalBinaryRead(e,t,n,i){let r=i??this.create(),c=e.pos+t;for(;e.pos<c;){let[o,s]=e.tag();switch(o){case 1:r.videostatsPlaybackUrl=P.internalBinaryRead(e,e.uint32(),n,r.videostatsPlaybackUrl);break;case 2:r.videostatsDelayplayUrl=P.internalBinaryRead(e,e.uint32(),n,r.videostatsDelayplayUrl);break;case 3:r.videostatsWatchtimeUrl=P.internalBinaryRead(e,e.uint32(),n,r.videostatsWatchtimeUrl);break;case 4:r.ptrackingUrl=P.internalBinaryRead(e,e.uint32(),n,r.ptrackingUrl);break;case 5:r.qoeUrl=P.internalBinaryRead(e,e.uint32(),n,r.qoeUrl);break;case 13:r.atrUrl=P.internalBinaryRead(e,e.uint32(),n,r.atrUrl);break;case 15:r.videostatsEngageUrl=P.internalBinaryRead(e,e.uint32(),n,r.videostatsEngageUrl);break;case 18:r.pageadViewthroughconversion=P.internalBinaryRead(e,e.uint32(),n,r.pageadViewthroughconversion);break;default:let a=n.readUnknownField;if(a==="throw")throw new globalThis.Error(`Unknown field ${o} (wire type ${s}) for ${this.typeName}`);let u=e.skip(s);a!==!1&&(a===!0?d.onRead:a)(this.typeName,r,o,s,u)}}return r}internalBinaryWrite(e,t,n){e.videostatsPlaybackUrl&&P.internalBinaryWrite(e.videostatsPlaybackUrl,t.tag(1,f.LengthDelimited).fork(),n).join(),e.videostatsDelayplayUrl&&P.internalBinaryWrite(e.videostatsDelayplayUrl,t.tag(2,f.LengthDelimited).fork(),n).join(),e.videostatsWatchtimeUrl&&P.internalBinaryWrite(e.videostatsWatchtimeUrl,t.tag(3,f.LengthDelimited).fork(),n).join(),e.ptrackingUrl&&P.internalBinaryWrite(e.ptrackingUrl,t.tag(4,f.LengthDelimited).fork(),n).join(),e.qoeUrl&&P.internalBinaryWrite(e.qoeUrl,t.tag(5,f.LengthDelimited).fork(),n).join(),e.atrUrl&&P.internalBinaryWrite(e.atrUrl,t.tag(13,f.LengthDelimited).fork(),n).join(),e.videostatsEngageUrl&&P.internalBinaryWrite(e.videostatsEngageUrl,t.tag(15,f.LengthDelimited).fork(),n).join(),e.pageadViewthroughconversion&&P.internalBinaryWrite(e.pageadViewthroughconversion,t.tag(18,f.LengthDelimited).fork(),n).join();let i=n.writeUnknownFields;return i!==!1&&(i==!0?d.onWrite:i)(this.typeName,e,t),t}},bn=new Un,En=class extends m{constructor(){super("youtube.response.player.Tracking",[{no:1,name:"baseUrl",kind:"scalar",T:9}])}create(e){let t=globalThis.Object.create(this.messagePrototype);return t.baseUrl="",e!==void 0&&y(this,t,e),t}internalBinaryRead(e,t,n,i){let r=i??this.create(),c=e.pos+t;for(;e.pos<c;){let[o,s]=e.tag();switch(o){case 1:r.baseUrl=e.string();break;default:let a=n.readUnknownField;if(a==="throw")throw new globalThis.Error(`Unknown field ${o} (wire type ${s}) for ${this.typeName}`);let u=e.skip(s);a!==!1&&(a===!0?d.onRead:a)(this.typeName,r,o,s,u)}}return r}internalBinaryWrite(e,t,n){e.baseUrl!==""&&t.tag(1,f.LengthDelimited).string(e.baseUrl);let i=n.writeUnknownFields;return i!==!1&&(i==!0?d.onWrite:i)(this.typeName,e,t),t}},P=new En,Fn=class extends m{constructor(){super("youtube.response.player.Captions",[{no:51621377,name:"playerCaptionsTrackListRenderer",kind:"message",jsonName:"playerCaptionsTracklistRenderer",T:()=>Rn}])}create(e){let t=globalThis.Object.create(this.messagePrototype);return e!==void 0&&y(this,t,e),t}internalBinaryRead(e,t,n,i){let r=i??this.create(),c=e.pos+t;for(;e.pos<c;){let[o,s]=e.tag();switch(o){case 51621377:r.playerCaptionsTrackListRenderer=Rn.internalBinaryRead(e,e.uint32(),n,r.playerCaptionsTrackListRenderer);break;default:let a=n.readUnknownField;if(a==="throw")throw new globalThis.Error(`Unknown field ${o} (wire type ${s}) for ${this.typeName}`);let u=e.skip(s);a!==!1&&(a===!0?d.onRead:a)(this.typeName,r,o,s,u)}}return r}internalBinaryWrite(e,t,n){e.playerCaptionsTrackListRenderer&&Rn.internalBinaryWrite(e.playerCaptionsTrackListRenderer,t.tag(51621377,f.LengthDelimited).fork(),n).join();let i=n.writeUnknownFields;return i!==!1&&(i==!0?d.onWrite:i)(this.typeName,e,t),t}},kn=new Fn,Ln=class extends m{constructor(){super("youtube.response.player.PlayerCaptionsTrackListRenderer",[{no:1,name:"captionTracks",kind:"message",repeat:1,T:()=>be},{no:2,name:"audioTracks",kind:"message",repeat:1,T:()=>wn},{no:3,name:"translationLanguages",kind:"message",repeat:1,T:()=>ke},{no:4,name:"defaultAudioTrackIndex",kind:"scalar",opt:!0,T:5},{no:6,name:"defaultCaptionTrackIndex",kind:"scalar",opt:!0,T:5}])}create(e){let t=globalThis.Object.create(this.messagePrototype);return t.captionTracks=[],t.audioTracks=[],t.translationLanguages=[],e!==void 0&&y(this,t,e),t}internalBinaryRead(e,t,n,i){let r=i??this.create(),c=e.pos+t;for(;e.pos<c;){let[o,s]=e.tag();switch(o){case 1:r.captionTracks.push(be.internalBinaryRead(e,e.uint32(),n));break;case 2:r.audioTracks.push(wn.internalBinaryRead(e,e.uint32(),n));break;case 3:r.translationLanguages.push(ke.internalBinaryRead(e,e.uint32(),n));break;case 4:r.defaultAudioTrackIndex=e.int32();break;case 6:r.defaultCaptionTrackIndex=e.int32();break;default:let a=n.readUnknownField;if(a==="throw")throw new globalThis.Error(`Unknown field ${o} (wire type ${s}) for ${this.typeName}`);let u=e.skip(s);a!==!1&&(a===!0?d.onRead:a)(this.typeName,r,o,s,u)}}return r}internalBinaryWrite(e,t,n){for(let r=0;r<e.captionTracks.length;r++)be.internalBinaryWrite(e.captionTracks[r],t.tag(1,f.LengthDelimited).fork(),n).join();for(let r=0;r<e.audioTracks.length;r++)wn.internalBinaryWrite(e.audioTracks[r],t.tag(2,f.LengthDelimited).fork(),n).join();for(let r=0;r<e.translationLanguages.length;r++)ke.internalBinaryWrite(e.translationLanguages[r],t.tag(3,f.LengthDelimited).fork(),n).join();e.defaultAudioTrackIndex!==void 0&&t.tag(4,f.Varint).int32(e.defaultAudioTrackIndex),e.defaultCaptionTrackIndex!==void 0&&t.tag(6,f.Varint).int32(e.defaultCaptionTrackIndex);let i=n.writeUnknownFields;return i!==!1&&(i==!0?d.onWrite:i)(this.typeName,e,t),t}},Rn=new Ln,An=class extends m{constructor(){super("youtube.response.player.CaptionTrack",[{no:1,name:"baseUrl",kind:"scalar",T:9},{no:2,name:"name",kind:"message",T:()=>W},{no:3,name:"vssId",kind:"scalar",T:9},{no:4,name:"languageCode",kind:"scalar",T:9},{no:5,name:"kind",kind:"scalar",opt:!0,T:9},{no:6,name:"rtl",kind:"scalar",opt:!0,T:8},{no:7,name:"isTranslatable",kind:"scalar",T:8}])}create(e){let t=globalThis.Object.create(this.messagePrototype);return t.baseUrl="",t.vssId="",t.languageCode="",t.isTranslatable=!1,e!==void 0&&y(this,t,e),t}internalBinaryRead(e,t,n,i){let r=i??this.create(),c=e.pos+t;for(;e.pos<c;){let[o,s]=e.tag();switch(o){case 1:r.baseUrl=e.string();break;case 2:r.name=W.internalBinaryRead(e,e.uint32(),n,r.name);break;case 3:r.vssId=e.string();break;case 4:r.languageCode=e.string();break;case 5:r.kind=e.string();break;case 6:r.rtl=e.bool();break;case 7:r.isTranslatable=e.bool();break;default:let a=n.readUnknownField;if(a==="throw")throw new globalThis.Error(`Unknown field ${o} (wire type ${s}) for ${this.typeName}`);let u=e.skip(s);a!==!1&&(a===!0?d.onRead:a)(this.typeName,r,o,s,u)}}return r}internalBinaryWrite(e,t,n){e.baseUrl!==""&&t.tag(1,f.LengthDelimited).string(e.baseUrl),e.name&&W.internalBinaryWrite(e.name,t.tag(2,f.LengthDelimited).fork(),n).join(),e.vssId!==""&&t.tag(3,f.LengthDelimited).string(e.vssId),e.languageCode!==""&&t.tag(4,f.LengthDelimited).string(e.languageCode),e.kind!==void 0&&t.tag(5,f.LengthDelimited).string(e.kind),e.rtl!==void 0&&t.tag(6,f.Varint).bool(e.rtl),e.isTranslatable!==!1&&t.tag(7,f.Varint).bool(e.isTranslatable);let i=n.writeUnknownFields;return i!==!1&&(i==!0?d.onWrite:i)(this.typeName,e,t),t}},be=new An,Dn=class extends m{constructor(){super("youtube.response.player.AudioTrack",[{no:2,name:"captionTrackIndices",kind:"scalar",repeat:2,T:5},{no:3,name:"defaultCaptionTrackIndex",kind:"scalar",opt:!0,T:5},{no:4,name:"forcedCaptionTrackIndex",kind:"scalar",opt:!0,T:5},{no:5,name:"visibility",kind:"scalar",opt:!0,T:5},{no:6,name:"hasDefaultTrack",kind:"scalar",opt:!0,T:8},{no:7,name:"hasForcedTrack",kind:"scalar",opt:!0,T:8},{no:8,name:"audioTrackId",kind:"scalar",opt:!0,T:9},{no:11,name:"captionsInitialState",kind:"scalar",opt:!0,T:5}])}create(e){let t=globalThis.Object.create(this.messagePrototype);return t.captionTrackIndices=[],e!==void 0&&y(this,t,e),t}internalBinaryRead(e,t,n,i){let r=i??this.create(),c=e.pos+t;for(;e.pos<c;){let[o,s]=e.tag();switch(o){case 2:if(s===f.LengthDelimited)for(let B=e.int32()+e.pos;e.pos<B;)r.captionTrackIndices.push(e.int32());else r.captionTrackIndices.push(e.int32());break;case 3:r.defaultCaptionTrackIndex=e.int32();break;case 4:r.forcedCaptionTrackIndex=e.int32();break;case 5:r.visibility=e.int32();break;case 6:r.hasDefaultTrack=e.bool();break;case 7:r.hasForcedTrack=e.bool();break;case 8:r.audioTrackId=e.string();break;case 11:r.captionsInitialState=e.int32();break;default:let a=n.readUnknownField;if(a==="throw")throw new globalThis.Error(`Unknown field ${o} (wire type ${s}) for ${this.typeName}`);let u=e.skip(s);a!==!1&&(a===!0?d.onRead:a)(this.typeName,r,o,s,u)}}return r}internalBinaryWrite(e,t,n){for(let r=0;r<e.captionTrackIndices.length;r++)t.tag(2,f.Varint).int32(e.captionTrackIndices[r]);e.defaultCaptionTrackIndex!==void 0&&t.tag(3,f.Varint).int32(e.defaultCaptionTrackIndex),e.forcedCaptionTrackIndex!==void 0&&t.tag(4,f.Varint).int32(e.forcedCaptionTrackIndex),e.visibility!==void 0&&t.tag(5,f.Varint).int32(e.visibility),e.hasDefaultTrack!==void 0&&t.tag(6,f.Varint).bool(e.hasDefaultTrack),e.hasForcedTrack!==void 0&&t.tag(7,f.Varint).bool(e.hasForcedTrack),e.audioTrackId!==void 0&&t.tag(8,f.LengthDelimited).string(e.audioTrackId),e.captionsInitialState!==void 0&&t.tag(11,f.Varint).int32(e.captionsInitialState);let i=n.writeUnknownFields;return i!==!1&&(i==!0?d.onWrite:i)(this.typeName,e,t),t}},wn=new Dn,$n=class extends m{constructor(){super("youtube.response.player.TranslationLanguage",[{no:1,name:"languageCode",kind:"scalar",T:9},{no:2,name:"languageName",kind:"message",T:()=>W}])}create(e){let t=globalThis.Object.create(this.messagePrototype);return t.languageCode="",e!==void 0&&y(this,t,e),t}internalBinaryRead(e,t,n,i){let r=i??this.create(),c=e.pos+t;for(;e.pos<c;){let[o,s]=e.tag();switch(o){case 1:r.languageCode=e.string();break;case 2:r.languageName=W.internalBinaryRead(e,e.uint32(),n,r.languageName);break;default:let a=n.readUnknownField;if(a==="throw")throw new globalThis.Error(`Unknown field ${o} (wire type ${s}) for ${this.typeName}`);let u=e.skip(s);a!==!1&&(a===!0?d.onRead:a)(this.typeName,r,o,s,u)}}return r}internalBinaryWrite(e,t,n){e.languageCode!==""&&t.tag(1,f.LengthDelimited).string(e.languageCode),e.languageName&&W.internalBinaryWrite(e.languageName,t.tag(2,f.LengthDelimited).fork(),n).join();let i=n.writeUnknownFields;return i!==!1&&(i==!0?d.onWrite:i)(this.typeName,e,t),t}},ke=new $n,jn=class extends m{constructor(){super("youtube.response.player.AdSlot",[{no:424701016,name:"render",kind:"message",T:()=>In}])}create(e){let t=globalThis.Object.create(this.messagePrototype);return e!==void 0&&y(this,t,e),t}internalBinaryRead(e,t,n,i){let r=i??this.create(),c=e.pos+t;for(;e.pos<c;){let[o,s]=e.tag();switch(o){case 424701016:r.render=In.internalBinaryRead(e,e.uint32(),n,r.render);break;default:let a=n.readUnknownField;if(a==="throw")throw new globalThis.Error(`Unknown field ${o} (wire type ${s}) for ${this.typeName}`);let u=e.skip(s);a!==!1&&(a===!0?d.onRead:a)(this.typeName,r,o,s,u)}}return r}internalBinaryWrite(e,t,n){e.render&&In.internalBinaryWrite(e.render,t.tag(424701016,f.LengthDelimited).fork(),n).join();let i=n.writeUnknownFields;return i!==!1&&(i==!0?d.onWrite:i)(this.typeName,e,t),t}},Bn=new jn,Vn=class extends m{constructor(){super("youtube.response.player.AdSlot.Render",[])}create(e){let t=globalThis.Object.create(this.messagePrototype);return e!==void 0&&y(this,t,e),t}internalBinaryRead(e,t,n,i){return i??this.create()}internalBinaryWrite(e,t,n){let i=n.writeUnknownFields;return i!==!1&&(i==!0?d.onWrite:i)(this.typeName,e,t),t}},In=new Vn;var Zs=g(h(),1);var Jn=class extends m{constructor(){super("youtube.response.setting.Setting",[{no:6,name:"settingItems",kind:"message",repeat:1,T:()=>_},{no:7,name:"CollectionItems",kind:"message",jsonName:"CollectionItems",repeat:1,T:()=>_}])}create(e){let t=globalThis.Object.create(this.messagePrototype);return t.settingItems=[],t.collectionItems=[],e!==void 0&&y(this,t,e),t}internalBinaryRead(e,t,n,i){let r=i??this.create(),c=e.pos+t;for(;e.pos<c;){let[o,s]=e.tag();switch(o){case 6:r.settingItems.push(_.internalBinaryRead(e,e.uint32(),n));break;case 7:r.collectionItems.push(_.internalBinaryRead(e,e.uint32(),n));break;default:let a=n.readUnknownField;if(a==="throw")throw new globalThis.Error(`Unknown field ${o} (wire type ${s}) for ${this.typeName}`);let u=e.skip(s);a!==!1&&(a===!0?d.onRead:a)(this.typeName,r,o,s,u)}}return r}internalBinaryWrite(e,t,n){for(let r=0;r<e.settingItems.length;r++)_.internalBinaryWrite(e.settingItems[r],t.tag(6,f.LengthDelimited).fork(),n).join();for(let r=0;r<e.collectionItems.length;r++)_.internalBinaryWrite(e.collectionItems[r],t.tag(7,f.LengthDelimited).fork(),n).join();let i=n.writeUnknownFields;return i!==!1&&(i==!0?d.onWrite:i)(this.typeName,e,t),t}},Qr=new Jn,Xn=class extends m{constructor(){super("youtube.response.setting.SettingItem",[{no:88478200,name:"backgroundPlayBackSettingRenderer",kind:"message",T:()=>Mn},{no:66930374,name:"settingCategoryCollectionRenderer",kind:"message",T:()=>vn}])}create(e){let t=globalThis.Object.create(this.messagePrototype);return e!==void 0&&y(this,t,e),t}internalBinaryRead(e,t,n,i){let r=i??this.create(),c=e.pos+t;for(;e.pos<c;){let[o,s]=e.tag();switch(o){case 88478200:r.backgroundPlayBackSettingRenderer=Mn.internalBinaryRead(e,e.uint32(),n,r.backgroundPlayBackSettingRenderer);break;case 66930374:r.settingCategoryCollectionRenderer=vn.internalBinaryRead(e,e.uint32(),n,r.settingCategoryCollectionRenderer);break;default:let a=n.readUnknownField;if(a==="throw")throw new globalThis.Error(`Unknown field ${o} (wire type ${s}) for ${this.typeName}`);let u=e.skip(s);a!==!1&&(a===!0?d.onRead:a)(this.typeName,r,o,s,u)}}return r}internalBinaryWrite(e,t,n){e.backgroundPlayBackSettingRenderer&&Mn.internalBinaryWrite(e.backgroundPlayBackSettingRenderer,t.tag(88478200,f.LengthDelimited).fork(),n).join(),e.settingCategoryCollectionRenderer&&vn.internalBinaryWrite(e.settingCategoryCollectionRenderer,t.tag(66930374,f.LengthDelimited).fork(),n).join();let i=n.writeUnknownFields;return i!==!1&&(i==!0?d.onWrite:i)(this.typeName,e,t),t}},_=new Xn,qn=class extends m{constructor(){super("youtube.response.setting.BackgroundPlayBackSettingRenderer",[{no:1,name:"name",kind:"message",T:()=>W},{no:2,name:"backgroundPlayback",kind:"scalar",T:8},{no:3,name:"download",kind:"scalar",T:8},{no:5,name:"trackingParams",kind:"scalar",T:12},{no:9,name:"downloadQualitySelection",kind:"scalar",T:8},{no:10,name:"smartDownload",kind:"scalar",T:8},{no:14,name:"icon",kind:"message",T:()=>le}])}create(e){let t=globalThis.Object.create(this.messagePrototype);return t.backgroundPlayback=!1,t.download=!1,t.trackingParams=new Uint8Array(0),t.downloadQualitySelection=!1,t.smartDownload=!1,e!==void 0&&y(this,t,e),t}internalBinaryRead(e,t,n,i){let r=i??this.create(),c=e.pos+t;for(;e.pos<c;){let[o,s]=e.tag();switch(o){case 1:r.name=W.internalBinaryRead(e,e.uint32(),n,r.name);break;case 2:r.backgroundPlayback=e.bool();break;case 3:r.download=e.bool();break;case 5:r.trackingParams=e.bytes();break;case 9:r.downloadQualitySelection=e.bool();break;case 10:r.smartDownload=e.bool();break;case 14:r.icon=le.internalBinaryRead(e,e.uint32(),n,r.icon);break;default:let a=n.readUnknownField;if(a==="throw")throw new globalThis.Error(`Unknown field ${o} (wire type ${s}) for ${this.typeName}`);let u=e.skip(s);a!==!1&&(a===!0?d.onRead:a)(this.typeName,r,o,s,u)}}return r}internalBinaryWrite(e,t,n){e.name&&W.internalBinaryWrite(e.name,t.tag(1,f.LengthDelimited).fork(),n).join(),e.backgroundPlayback!==!1&&t.tag(2,f.Varint).bool(e.backgroundPlayback),e.download!==!1&&t.tag(3,f.Varint).bool(e.download),e.trackingParams.length&&t.tag(5,f.LengthDelimited).bytes(e.trackingParams),e.downloadQualitySelection!==!1&&t.tag(9,f.Varint).bool(e.downloadQualitySelection),e.smartDownload!==!1&&t.tag(10,f.Varint).bool(e.smartDownload),e.icon&&le.internalBinaryWrite(e.icon,t.tag(14,f.LengthDelimited).fork(),n).join();let i=n.writeUnknownFields;return i!==!1&&(i==!0?d.onWrite:i)(this.typeName,e,t),t}},Mn=new qn,Yn=class extends m{constructor(){super("youtube.response.setting.SettingCategoryCollectionRenderer",[{no:2,name:"name",kind:"message",T:()=>W},{no:3,name:"subSettings",kind:"message",repeat:1,T:()=>Re},{no:4,name:"categoryId",kind:"scalar",T:5},{no:5,name:"icon",kind:"message",T:()=>le}])}create(e){let t=globalThis.Object.create(this.messagePrototype);return t.subSettings=[],t.categoryId=0,e!==void 0&&y(this,t,e),t}internalBinaryRead(e,t,n,i){let r=i??this.create(),c=e.pos+t;for(;e.pos<c;){let[o,s]=e.tag();switch(o){case 2:r.name=W.internalBinaryRead(e,e.uint32(),n,r.name);break;case 3:r.subSettings.push(Re.internalBinaryRead(e,e.uint32(),n));break;case 4:r.categoryId=e.int32();break;case 5:r.icon=le.internalBinaryRead(e,e.uint32(),n,r.icon);break;default:let a=n.readUnknownField;if(a==="throw")throw new globalThis.Error(`Unknown field ${o} (wire type ${s}) for ${this.typeName}`);let u=e.skip(s);a!==!1&&(a===!0?d.onRead:a)(this.typeName,r,o,s,u)}}return r}internalBinaryWrite(e,t,n){e.name&&W.internalBinaryWrite(e.name,t.tag(2,f.LengthDelimited).fork(),n).join();for(let r=0;r<e.subSettings.length;r++)Re.internalBinaryWrite(e.subSettings[r],t.tag(3,f.LengthDelimited).fork(),n).join();e.categoryId!==0&&t.tag(4,f.Varint).int32(e.categoryId),e.icon&&le.internalBinaryWrite(e.icon,t.tag(5,f.LengthDelimited).fork(),n).join();let i=n.writeUnknownFields;return i!==!1&&(i==!0?d.onWrite:i)(this.typeName,e,t),t}},vn=new Yn,zn=class extends m{constructor(){super("youtube.response.setting.Icon",[{no:1,name:"iconType",kind:"scalar",T:5}])}create(e){let t=globalThis.Object.create(this.messagePrototype);return t.iconType=0,e!==void 0&&y(this,t,e),t}internalBinaryRead(e,t,n,i){let r=i??this.create(),c=e.pos+t;for(;e.pos<c;){let[o,s]=e.tag();switch(o){case 1:r.iconType=e.int32();break;default:let a=n.readUnknownField;if(a==="throw")throw new globalThis.Error(`Unknown field ${o} (wire type ${s}) for ${this.typeName}`);let u=e.skip(s);a!==!1&&(a===!0?d.onRead:a)(this.typeName,r,o,s,u)}}return r}internalBinaryWrite(e,t,n){e.iconType!==0&&t.tag(1,f.Varint).int32(e.iconType);let i=n.writeUnknownFields;return i!==!1&&(i==!0?d.onWrite:i)(this.typeName,e,t),t}},le=new zn,Zn=class extends m{constructor(){super("youtube.response.setting.SubSetting",[{no:61331416,name:"settingBooleanRenderer",kind:"message",T:()=>Gn}])}create(e){let t=globalThis.Object.create(this.messagePrototype);return e!==void 0&&y(this,t,e),t}internalBinaryRead(e,t,n,i){let r=i??this.create(),c=e.pos+t;for(;e.pos<c;){let[o,s]=e.tag();switch(o){case 61331416:r.settingBooleanRenderer=Gn.internalBinaryRead(e,e.uint32(),n,r.settingBooleanRenderer);break;default:let a=n.readUnknownField;if(a==="throw")throw new globalThis.Error(`Unknown field ${o} (wire type ${s}) for ${this.typeName}`);let u=e.skip(s);a!==!1&&(a===!0?d.onRead:a)(this.typeName,r,o,s,u)}}return r}internalBinaryWrite(e,t,n){e.settingBooleanRenderer&&Gn.internalBinaryWrite(e.settingBooleanRenderer,t.tag(61331416,f.LengthDelimited).fork(),n).join();let i=n.writeUnknownFields;return i!==!1&&(i==!0?d.onWrite:i)(this.typeName,e,t),t}},Re=new Zn,Qn=class extends m{constructor(){super("youtube.response.setting.SettingBooleanRenderer",[{no:2,name:"title",kind:"message",T:()=>W},{no:3,name:"description",kind:"message",T:()=>W},{no:5,name:"enableServiceEndpoint",kind:"message",T:()=>se},{no:6,name:"disableServiceEndpoint",kind:"message",T:()=>se},{no:15,name:"itemId",kind:"scalar",T:5}])}create(e){let t=globalThis.Object.create(this.messagePrototype);return t.itemId=0,e!==void 0&&y(this,t,e),t}internalBinaryRead(e,t,n,i){let r=i??this.create(),c=e.pos+t;for(;e.pos<c;){let[o,s]=e.tag();switch(o){case 2:r.title=W.internalBinaryRead(e,e.uint32(),n,r.title);break;case 3:r.description=W.internalBinaryRead(e,e.uint32(),n,r.description);break;case 5:r.enableServiceEndpoint=se.internalBinaryRead(e,e.uint32(),n,r.enableServiceEndpoint);break;case 6:r.disableServiceEndpoint=se.internalBinaryRead(e,e.uint32(),n,r.disableServiceEndpoint);break;case 15:r.itemId=e.int32();break;default:let a=n.readUnknownField;if(a==="throw")throw new globalThis.Error(`Unknown field ${o} (wire type ${s}) for ${this.typeName}`);let u=e.skip(s);a!==!1&&(a===!0?d.onRead:a)(this.typeName,r,o,s,u)}}return r}internalBinaryWrite(e,t,n){e.title&&W.internalBinaryWrite(e.title,t.tag(2,f.LengthDelimited).fork(),n).join(),e.description&&W.internalBinaryWrite(e.description,t.tag(3,f.LengthDelimited).fork(),n).join(),e.enableServiceEndpoint&&se.internalBinaryWrite(e.enableServiceEndpoint,t.tag(5,f.LengthDelimited).fork(),n).join(),e.disableServiceEndpoint&&se.internalBinaryWrite(e.disableServiceEndpoint,t.tag(6,f.LengthDelimited).fork(),n).join(),e.itemId!==0&&t.tag(15,f.Varint).int32(e.itemId);let i=n.writeUnknownFields;return i!==!1&&(i==!0?d.onWrite:i)(this.typeName,e,t),t}},Gn=new Qn,er=class extends m{constructor(){super("youtube.response.setting.ServiceEndpoint",[{no:81212182,name:"setClientSettingEndpoint",kind:"message",T:()=>Kn}])}create(e){let t=globalThis.Object.create(this.messagePrototype);return e!==void 0&&y(this,t,e),t}internalBinaryRead(e,t,n,i){let r=i??this.create(),c=e.pos+t;for(;e.pos<c;){let[o,s]=e.tag();switch(o){case 81212182:r.setClientSettingEndpoint=Kn.internalBinaryRead(e,e.uint32(),n,r.setClientSettingEndpoint);break;default:let a=n.readUnknownField;if(a==="throw")throw new globalThis.Error(`Unknown field ${o} (wire type ${s}) for ${this.typeName}`);let u=e.skip(s);a!==!1&&(a===!0?d.onRead:a)(this.typeName,r,o,s,u)}}return r}internalBinaryWrite(e,t,n){e.setClientSettingEndpoint&&Kn.internalBinaryWrite(e.setClientSettingEndpoint,t.tag(81212182,f.LengthDelimited).fork(),n).join();let i=n.writeUnknownFields;return i!==!1&&(i==!0?d.onWrite:i)(this.typeName,e,t),t}},se=new er,tr=class extends m{constructor(){super("youtube.response.setting.SetClientSettingEndpoint",[{no:1,name:"settingData",kind:"message",T:()=>Hn}])}create(e){let t=globalThis.Object.create(this.messagePrototype);return e!==void 0&&y(this,t,e),t}internalBinaryRead(e,t,n,i){let r=i??this.create(),c=e.pos+t;for(;e.pos<c;){let[o,s]=e.tag();switch(o){case 1:r.settingData=Hn.internalBinaryRead(e,e.uint32(),n,r.settingData);break;default:let a=n.readUnknownField;if(a==="throw")throw new globalThis.Error(`Unknown field ${o} (wire type ${s}) for ${this.typeName}`);let u=e.skip(s);a!==!1&&(a===!0?d.onRead:a)(this.typeName,r,o,s,u)}}return r}internalBinaryWrite(e,t,n){e.settingData&&Hn.internalBinaryWrite(e.settingData,t.tag(1,f.LengthDelimited).fork(),n).join();let i=n.writeUnknownFields;return i!==!1&&(i==!0?d.onWrite:i)(this.typeName,e,t),t}},Kn=new tr,nr=class extends m{constructor(){super("youtube.response.setting.SettingData",[{no:1,name:"clientSettingEnum",kind:"message",T:()=>_n},{no:3,name:"boolValue",kind:"scalar",T:8}])}create(e){let t=globalThis.Object.create(this.messagePrototype);return t.boolValue=!1,e!==void 0&&y(this,t,e),t}internalBinaryRead(e,t,n,i){let r=i??this.create(),c=e.pos+t;for(;e.pos<c;){let[o,s]=e.tag();switch(o){case 1:r.clientSettingEnum=_n.internalBinaryRead(e,e.uint32(),n,r.clientSettingEnum);break;case 3:r.boolValue=e.bool();break;default:let a=n.readUnknownField;if(a==="throw")throw new globalThis.Error(`Unknown field ${o} (wire type ${s}) for ${this.typeName}`);let u=e.skip(s);a!==!1&&(a===!0?d.onRead:a)(this.typeName,r,o,s,u)}}return r}internalBinaryWrite(e,t,n){e.clientSettingEnum&&_n.internalBinaryWrite(e.clientSettingEnum,t.tag(1,f.LengthDelimited).fork(),n).join(),e.boolValue!==!1&&t.tag(3,f.Varint).bool(e.boolValue);let i=n.writeUnknownFields;return i!==!1&&(i==!0?d.onWrite:i)(this.typeName,e,t),t}},Hn=new nr,rr=class extends m{constructor(){super("youtube.response.setting.ClientSettingEnum",[{no:1,name:"item",kind:"scalar",T:5}])}create(e){let t=globalThis.Object.create(this.messagePrototype);return t.item=0,e!==void 0&&y(this,t,e),t}internalBinaryRead(e,t,n,i){let r=i??this.create(),c=e.pos+t;for(;e.pos<c;){let[o,s]=e.tag();switch(o){case 1:r.item=e.int32();break;default:let a=n.readUnknownField;if(a==="throw")throw new globalThis.Error(`Unknown field ${o} (wire type ${s}) for ${this.typeName}`);let u=e.skip(s);a!==!1&&(a===!0?d.onRead:a)(this.typeName,r,o,s,u)}}return r}internalBinaryWrite(e,t,n){e.item!==0&&t.tag(1,f.Varint).int32(e.item);let i=n.writeUnknownFields;return i!==!1&&(i==!0?d.onWrite:i)(this.typeName,e,t),t}},_n=new rr;var ol=g(h(),1);var ir=class extends m{constructor(){super("youtube.response.watch.Watch",[{no:1,name:"contents",kind:"message",repeat:1,T:()=>Z}])}create(e){let t=globalThis.Object.create(this.messagePrototype);return t.contents=[],e!==void 0&&y(this,t,e),t}internalBinaryRead(e,t,n,i){let r=i??this.create(),c=e.pos+t;for(;e.pos<c;){let[o,s]=e.tag();switch(o){case 1:r.contents.push(Z.internalBinaryRead(e,e.uint32(),n));break;default:let a=n.readUnknownField;if(a==="throw")throw new globalThis.Error(`Unknown field ${o} (wire type ${s}) for ${this.typeName}`);let u=e.skip(s);a!==!1&&(a===!0?d.onRead:a)(this.typeName,r,o,s,u)}}return r}internalBinaryWrite(e,t,n){for(let r=0;r<e.contents.length;r++)Z.internalBinaryWrite(e.contents[r],t.tag(1,f.LengthDelimited).fork(),n).join();let i=n.writeUnknownFields;return i!==!1&&(i==!0?d.onWrite:i)(this.typeName,e,t),t}},ei=new ir,ar=class extends m{constructor(){super("youtube.response.watch.Content",[{no:2,name:"player",kind:"message",T:()=>oe},{no:3,name:"next",kind:"message",T:()=>re}])}create(e){let t=globalThis.Object.create(this.messagePrototype);return e!==void 0&&y(this,t,e),t}internalBinaryRead(e,t,n,i){let r=i??this.create(),c=e.pos+t;for(;e.pos<c;){let[o,s]=e.tag();switch(o){case 2:r.player=oe.internalBinaryRead(e,e.uint32(),n,r.player);break;case 3:r.next=re.internalBinaryRead(e,e.uint32(),n,r.next);break;default:let a=n.readUnknownField;if(a==="throw")throw new globalThis.Error(`Unknown field ${o} (wire type ${s}) for ${this.typeName}`);let u=e.skip(s);a!==!1&&(a===!0?d.onRead:a)(this.typeName,r,o,s,u)}}return r}internalBinaryWrite(e,t,n){e.player&&oe.internalBinaryWrite(e.player,t.tag(2,f.LengthDelimited).fork(),n).join(),e.next&&re.internalBinaryWrite(e.next,t.tag(3,f.LengthDelimited).fork(),n).join();let i=n.writeUnknownFields;return i!==!1&&(i==!0?d.onWrite:i)(this.typeName,e,t),t}},Z=new ar;var dl=g(h(),1);var dr=class extends m{constructor(){super("youtube.response.config.Config",[{no:1,name:"response_context",kind:"message",T:()=>or}])}create(e){let t=globalThis.Object.create(this.messagePrototype);return e!==void 0&&y(this,t,e),t}internalBinaryRead(e,t,n,i){let r=i??this.create(),c=e.pos+t;for(;e.pos<c;){let[o,s]=e.tag();switch(o){case 1:r.responseContext=or.internalBinaryRead(e,e.uint32(),n,r.responseContext);break;default:let a=n.readUnknownField;if(a==="throw")throw new globalThis.Error(`Unknown field ${o} (wire type ${s}) for ${this.typeName}`);let u=e.skip(s);a!==!1&&(a===!0?d.onRead:a)(this.typeName,r,o,s,u)}}return r}internalBinaryWrite(e,t,n){e.responseContext&&or.internalBinaryWrite(e.responseContext,t.tag(1,f.LengthDelimited).fork(),n).join();let i=n.writeUnknownFields;return i!==!1&&(i==!0?d.onWrite:i)(this.typeName,e,t),t}},kr=new dr,pr=class extends m{constructor(){super("youtube.response.config.ResponseContext",[{no:16,name:"globalConfigGroup",kind:"message",T:()=>sr}])}create(e){let t=globalThis.Object.create(this.messagePrototype);return e!==void 0&&y(this,t,e),t}internalBinaryRead(e,t,n,i){let r=i??this.create(),c=e.pos+t;for(;e.pos<c;){let[o,s]=e.tag();switch(o){case 16:r.globalConfigGroup=sr.internalBinaryRead(e,e.uint32(),n,r.globalConfigGroup);break;default:let a=n.readUnknownField;if(a==="throw")throw new globalThis.Error(`Unknown field ${o} (wire type ${s}) for ${this.typeName}`);let u=e.skip(s);a!==!1&&(a===!0?d.onRead:a)(this.typeName,r,o,s,u)}}return r}internalBinaryWrite(e,t,n){e.globalConfigGroup&&sr.internalBinaryWrite(e.globalConfigGroup,t.tag(16,f.LengthDelimited).fork(),n).join();let i=n.writeUnknownFields;return i!==!1&&(i==!0?d.onWrite:i)(this.typeName,e,t),t}},or=new pr,yr=class extends m{constructor(){super("youtube.response.config.GlobalConfigGroup",[{no:6,name:"coldConfigGroup",kind:"message",T:()=>lr},{no:7,name:"hotConfigGroup",kind:"message",T:()=>cr},{no:4,name:"hot_hash_data",kind:"scalar",opt:!0,T:9},{no:5,name:"cold_hash_data",kind:"scalar",opt:!0,T:9}])}create(e){let t=globalThis.Object.create(this.messagePrototype);return e!==void 0&&y(this,t,e),t}internalBinaryRead(e,t,n,i){let r=i??this.create(),c=e.pos+t;for(;e.pos<c;){let[o,s]=e.tag();switch(o){case 6:r.coldConfigGroup=lr.internalBinaryRead(e,e.uint32(),n,r.coldConfigGroup);break;case 7:r.hotConfigGroup=cr.internalBinaryRead(e,e.uint32(),n,r.hotConfigGroup);break;case 4:r.hotHashData=e.string();break;case 5:r.coldHashData=e.string();break;default:let a=n.readUnknownField;if(a==="throw")throw new globalThis.Error(`Unknown field ${o} (wire type ${s}) for ${this.typeName}`);let u=e.skip(s);a!==!1&&(a===!0?d.onRead:a)(this.typeName,r,o,s,u)}}return r}internalBinaryWrite(e,t,n){e.coldConfigGroup&&lr.internalBinaryWrite(e.coldConfigGroup,t.tag(6,f.LengthDelimited).fork(),n).join(),e.hotConfigGroup&&cr.internalBinaryWrite(e.hotConfigGroup,t.tag(7,f.LengthDelimited).fork(),n).join(),e.hotHashData!==void 0&&t.tag(4,f.LengthDelimited).string(e.hotHashData),e.coldHashData!==void 0&&t.tag(5,f.LengthDelimited).string(e.coldHashData);let i=n.writeUnknownFields;return i!==!1&&(i==!0?d.onWrite:i)(this.typeName,e,t),t}},sr=new yr,hr=class extends m{constructor(){super("youtube.response.config.ColdConfigGroup",[])}create(e){let t=globalThis.Object.create(this.messagePrototype);return e!==void 0&&y(this,t,e),t}internalBinaryRead(e,t,n,i){return i??this.create()}internalBinaryWrite(e,t,n){let i=n.writeUnknownFields;return i!==!1&&(i==!0?d.onWrite:i)(this.typeName,e,t),t}},lr=new hr,mr=class extends m{constructor(){super("youtube.response.config.HotConfigGroup",[{no:138536474,name:"mediaHotConfig",kind:"message",T:()=>ur}])}create(e){let t=globalThis.Object.create(this.messagePrototype);return e!==void 0&&y(this,t,e),t}internalBinaryRead(e,t,n,i){let r=i??this.create(),c=e.pos+t;for(;e.pos<c;){let[o,s]=e.tag();switch(o){case 138536474:r.mediaHotConfig=ur.internalBinaryRead(e,e.uint32(),n,r.mediaHotConfig);break;default:let a=n.readUnknownField;if(a==="throw")throw new globalThis.Error(`Unknown field ${o} (wire type ${s}) for ${this.typeName}`);let u=e.skip(s);a!==!1&&(a===!0?d.onRead:a)(this.typeName,r,o,s,u)}}return r}internalBinaryWrite(e,t,n){e.mediaHotConfig&&ur.internalBinaryWrite(e.mediaHotConfig,t.tag(138536474,f.LengthDelimited).fork(),n).join();let i=n.writeUnknownFields;return i!==!1&&(i==!0?d.onWrite:i)(this.typeName,e,t),t}},cr=new mr,gr=class extends m{constructor(){super("youtube.response.config.MediaHotConfig",[{no:146311580,name:"onesieHotConfig",kind:"message",T:()=>fr}])}create(e){let t=globalThis.Object.create(this.messagePrototype);return e!==void 0&&y(this,t,e),t}internalBinaryRead(e,t,n,i){let r=i??this.create(),c=e.pos+t;for(;e.pos<c;){let[o,s]=e.tag();switch(o){case 146311580:r.onesieHotConfig=fr.internalBinaryRead(e,e.uint32(),n,r.onesieHotConfig);break;default:let a=n.readUnknownField;if(a==="throw")throw new globalThis.Error(`Unknown field ${o} (wire type ${s}) for ${this.typeName}`);let u=e.skip(s);a!==!1&&(a===!0?d.onRead:a)(this.typeName,r,o,s,u)}}return r}internalBinaryWrite(e,t,n){e.onesieHotConfig&&fr.internalBinaryWrite(e.onesieHotConfig,t.tag(146311580,f.LengthDelimited).fork(),n).join();let i=n.writeUnknownFields;return i!==!1&&(i==!0?d.onWrite:i)(this.typeName,e,t),t}},ur=new gr,br=class extends m{constructor(){super("youtube.response.config.OnesieHotConfig",[{no:1,name:"clientKey",kind:"scalar",T:12},{no:2,name:"encryptKey",kind:"scalar",T:12},{no:3,name:"keyExpiresInSeconds",kind:"scalar",T:3},{no:30,name:"useHotConfigToCreateOnesieRequest",kind:"scalar",T:8}])}create(e){let t=globalThis.Object.create(this.messagePrototype);return t.clientKey=new Uint8Array(0),t.encryptKey=new Uint8Array(0),t.keyExpiresInSeconds="0",t.useHotConfigToCreateOnesieRequest=!1,e!==void 0&&y(this,t,e),t}internalBinaryRead(e,t,n,i){let r=i??this.create(),c=e.pos+t;for(;e.pos<c;){let[o,s]=e.tag();switch(o){case 1:r.clientKey=e.bytes();break;case 2:r.encryptKey=e.bytes();break;case 3:r.keyExpiresInSeconds=e.int64().toString();break;case 30:r.useHotConfigToCreateOnesieRequest=e.bool();break;default:let a=n.readUnknownField;if(a==="throw")throw new globalThis.Error(`Unknown field ${o} (wire type ${s}) for ${this.typeName}`);let u=e.skip(s);a!==!1&&(a===!0?d.onRead:a)(this.typeName,r,o,s,u)}}return r}internalBinaryWrite(e,t,n){e.clientKey.length&&t.tag(1,f.LengthDelimited).bytes(e.clientKey),e.encryptKey.length&&t.tag(2,f.LengthDelimited).bytes(e.encryptKey),e.keyExpiresInSeconds!=="0"&&t.tag(3,f.Varint).int64(e.keyExpiresInSeconds),e.useHotConfigToCreateOnesieRequest!==!1&&t.tag(30,f.Varint).bool(e.useHotConfigToCreateOnesieRequest);let i=n.writeUnknownFields;return i!==!1&&(i==!0?d.onWrite:i)(this.typeName,e,t),t}},fr=new br;var Ml=g(h(),1);var yl=g(h(),1);var ml=g(h(),1);var Bl=g(h(),1);var ti=(n=>(n[n.NONE=0]="NONE",n[n.GZIP=1]="GZIP",n[n.BROTLI=2]="BROTLI",n))(ti||{}),Rr=class extends m{constructor(){super("youtube.ump.encrypted.EncryptedInnertubeResponsePart",[{no:1,name:"encryptedContent",kind:"scalar",T:12},{no:2,name:"hmac",kind:"scalar",T:12},{no:3,name:"iv",kind:"scalar",T:12},{no:4,name:"compressionAlgorithm",kind:"enum",T:()=>["youtube.ump.encrypted.CompressionAlgorithm",ti]}])}create(e){let t=globalThis.Object.create(this.messagePrototype);return t.encryptedContent=new Uint8Array(0),t.hmac=new Uint8Array(0),t.iv=new Uint8Array(0),t.compressionAlgorithm=0,e!==void 0&&y(this,t,e),t}internalBinaryRead(e,t,n,i){let r=i??this.create(),c=e.pos+t;for(;e.pos<c;){let[o,s]=e.tag();switch(o){case 1:r.encryptedContent=e.bytes();break;case 2:r.hmac=e.bytes();break;case 3:r.iv=e.bytes();break;case 4:r.compressionAlgorithm=e.int32();break;default:let a=n.readUnknownField;if(a==="throw")throw new globalThis.Error(`Unknown field ${o} (wire type ${s}) for ${this.typeName}`);let u=e.skip(s);a!==!1&&(a===!0?d.onRead:a)(this.typeName,r,o,s,u)}}return r}internalBinaryWrite(e,t,n){e.encryptedContent.length&&t.tag(1,f.LengthDelimited).bytes(e.encryptedContent),e.hmac.length&&t.tag(2,f.LengthDelimited).bytes(e.hmac),e.iv.length&&t.tag(3,f.LengthDelimited).bytes(e.iv),e.compressionAlgorithm!==0&&t.tag(4,f.Varint).int32(e.compressionAlgorithm);let i=n.writeUnknownFields;return i!==!1&&(i==!0?d.onWrite:i)(this.typeName,e,t),t}},xi=new Rr;var Sl=g(h(),1);var wr=class extends m{constructor(){super("youtube.ump.encrypted.OnesieInnertubeResponse",[{no:4,name:"contents",kind:"message",repeat:1,T:()=>Z}])}create(e){let t=globalThis.Object.create(this.messagePrototype);return t.contents=[],e!==void 0&&y(this,t,e),t}internalBinaryRead(e,t,n,i){let r=i??this.create(),c=e.pos+t;for(;e.pos<c;){let[o,s]=e.tag();switch(o){case 4:r.contents.push(Z.internalBinaryRead(e,e.uint32(),n));break;default:let a=n.readUnknownField;if(a==="throw")throw new globalThis.Error(`Unknown field ${o} (wire type ${s}) for ${this.typeName}`);let u=e.skip(s);a!==!1&&(a===!0?d.onRead:a)(this.typeName,r,o,s,u)}}return r}internalBinaryWrite(e,t,n){for(let r=0;r<e.contents.length;r++)Z.internalBinaryWrite(e.contents[r],t.tag(4,f.LengthDelimited).fork(),n).join();let i=n.writeUnknownFields;return i!==!1&&(i==!0?d.onWrite:i)(this.typeName,e,t),t}},Wi=new wr;function Ni(l){l.adPlacements?.length&&(l.adPlacements.length=0),l.adSlots?.length&&(l.adSlots.length=0),delete l?.playbackTracking?.pageadViewthroughconversion}function Si(l){let e=l.playabilityStatus;e.pictureInPictureRender=me.create({pictureInPictureAbility:{active:!0,f4:0,f6:0,f8:1}}),e.backgroundPlayerRender=ge.create({backgroundAbility:{active:!0}})}function ce(l,e,t){let n=l!=null&&typeof l=="object"?[l]:[];for(;n.length;){let i=n.pop();for(let r of Object.keys(i)){if(r===e&&t(i))return;i[r]!=null&&typeof i[r]=="object"&&n.push(i[r])}}}var Oi={de:"Deutsch",ru:"\u0420\u0443\u0441\u0441\u043A\u0438\u0439",fr:"Fran\xE7ais",fil:"Filipino",ko:"\uD55C\uAD6D\uC5B4",ja:"\u65E5\u672C\u8A9E",en:"English",vi:"Ti\u1EBFng Vi\u1EC7t","zh-Hant":"\u4E2D\u6587\uFF08\u7E41\u9AD4\uFF09","zh-Hans":"\u4E2D\u6587\uFF08\u7B80\u4F53\uFF09",und:"@VirgilClyne"};function Pi(l,e){e!=="off"&&ce(l,"captionTracks",t=>{let n=t.captionTracks,i=t.audioTracks;if(Array.isArray(n)){let r={[e]:2,en:1},c=-1,o=0;for(let s=0;s<n.length;s++){let a=n[s],u=r[a.languageCode];u&&u>c&&(c=u,o=s),a.isTranslatable=!0}if(c!==2){let s=be.create({baseUrl:n[o].baseUrl+`&xlang=${e}`,name:{runs:[{text:`@Enhance (${e})`}]},vssId:`.${e}`,languageCode:e});n.push(s)}if(Array.isArray(i)){let s=c===2?o:n.length-1;for(let a of i)a.captionTrackIndices?.includes(s)||a.captionTrackIndices.push(s),a.defaultCaptionTrackIndex=s,a.captionsInitialState=3}}return t.translationLanguages=Object.entries(Oi).map(([r,c])=>ke.create({languageCode:r,languageName:{runs:[{text:c}]}})),!0})}function Br(l,e){Ni(l),Si(l),Pi(l,e)}function ni(l){if(l.length<1e3)return!1;let e=[112,97,103,101,97,100],t=l.length,n=e.length,i=new Int32Array(256).fill(n+1);for(let c=0;c<n;c++)i[e[c]]=n-c;let r=0;for(;r<=t-n;){if(l[r]===e[0]&&l[r+1]===e[1]&&l[r+2]===e[2]&&l[r+3]===e[3]&&l[r+4]===e[4]&&l[r+5]===e[5])return!0;r+=i[l[r+n]]||n+1}return!1}function Ui(l){return l?d.list(l)?.some(t=>ni(t.data))??!1:!1}function Ei(l,e){let t=l.no;if(e.whiteNo.includes(t))return!1;if(e.blackNo.includes(t))return!0;let n=ni(l.data);return n?e.blackNo.push(t):e.whiteNo.push(t),e.dirty=!0,n}function Fi(l,e){let t=!1;return ce(l,"renderInfo",n=>{let i=n.renderInfo?.layoutRender?.eml?.split("|")?.[0]??"";if(e.whiteEml.includes(i))t=!1;else if(e.blackEml.includes(i)||/shorts(?!_pivot_item)/.test(i))t=!0;else{let r=n?.videoInfo?.videoContext?.videoContent;r&&(t=Ui(r),t?e.blackEml.push(i):e.whiteEml.push(i),e.dirty=!0)}return!0}),t}function Li(l,e){let t=d.list(l)[0];return t?Ei(t,e):Fi(l,e)}function Ir(l,e){let t=!1;return ce(l,"richItemContents",n=>{let i=n.richItemContents;if(!Array.isArray(i))return!1;for(let r=i.length-1;r>=0;r--)Li(i[r],e)&&(i.splice(r,1),t=!0)}),t}function Tr(l,{state:e}){return{bodyChanged:Ir(l,e.adCache),stateChanged:e.adCache.dirty}}function Ai(l,{params:e}){return Br(l,e.captionLang),{bodyChanged:!0,stateChanged:!1}}function Di(l){let e=!1,t=l.entries?.length??0;for(let n=t-1;n>=0;n--)l.entries[n].command?.reelWatchEndpoint?.adClientParams?.isAd&&(l.entries.splice(n,1),e=!0);return{bodyChanged:e,stateChanged:!1}}function $i(l,{params:e}){let t=["SPunlimited"];e.blockUpload&&t.push("FEuploads"),e.blockImmersive&&t.push("FEmusic_immersive"),e.blockShorts&&t.push("FEshorts");let n=!1;return ce(l,"rendererItems",i=>{for(let r=i.rendererItems.length-1;r>=0;r--){let c=i.rendererItems[r]?.iconRender?.browseId??i.rendererItems[r]?.labelRender?.browseId;c&&t.includes(c)&&(i.rendererItems.splice(r,1),n=!0)}}),{bodyChanged:n,stateChanged:!1}}function ji(l){return ce(l.settingItems,"categoryId",e=>{e.categoryId===10135&&e.subSettings.push(Re.create({settingBooleanRenderer:{itemId:0,enableServiceEndpoint:{setClientSettingEndpoint:{settingData:{clientSettingEnum:{item:151},boolValue:!0}}},disableServiceEndpoint:{setClientSettingEndpoint:{settingData:{clientSettingEnum:{item:151},boolValue:!1}}}}}))}),l.settingItems.push(_.create({backgroundPlayBackSettingRenderer:{backgroundPlayback:!0,download:!0,downloadQualitySelection:!0,smartDownload:!0,icon:{iconType:1093}}})),{bodyChanged:!0,stateChanged:!1}}function Vi(l,{params:e,state:t}){for(let n of l.contents)n.player&&Br(n.player,e.captionLang),n.next&&Ir(n.next,t.adCache);return{bodyChanged:l.contents.length>0,stateChanged:t.adCache.dirty}}function ri(l,{state:e,platformKey:t}){let n=l.responseContext?.globalConfigGroup?.hotConfigGroup?.mediaHotConfig?.onesieHotConfig;if(!n)return{bodyChanged:!1,stateChanged:!1};let i=n.clientKey,r=n.encryptKey;if(!i?.length||!r?.length)return console.log("\u5F02\u5E38\uFF1AhotConfig \u672A\u5305\u542B\u5B8C\u6574\u7684 onesie key"),{bodyChanged:!1,stateChanged:!1};let c=Q(i),o=Q(r),s=e.config[t];return s?.clientKey===c&&s?.encryptKey===o?{bodyChanged:!1,stateChanged:!1}:(e.config[t]={clientKey:c,encryptKey:o},{bodyChanged:!1,stateChanged:!0})}var Mi=[{path:"browse",msgType:qr,handler:Tr},{path:"next",msgType:re,handler:Tr},{path:"player",msgType:oe,handler:Ai},{path:"search",msgType:Yr,handler:Tr},{path:"reel_watch_sequence",msgType:zr,handler:Di},{path:"guide",msgType:Zr,handler:$i},{path:"get_setting",msgType:Qr,handler:ji},{path:"get_watch",msgType:ei,handler:Vi},{path:"config",msgType:kr,handler:ri},{path:"log_event",msgType:kr,handler:ri}];function ii(l){let e=Mi.find(r=>l.url.includes(r.path));if(!e)return null;if(l.bodyBytes==null)return{action:"exit",state:l.state,changed:!1};let t=e.msgType.fromBinary(l.bodyBytes),{bodyChanged:n,stateChanged:i}=e.handler(t,{params:l.params,state:l.state,platformKey:l.platformKey});return{action:n?"body":"exit",bodyBytes:n?e.msgType.toBinary(t):void 0,state:l.state,changed:i}}var uc=g(h(),1);var rc=g(h(),1);var ue=class{_times=new Map;name;isDebug;className;request;response;constructor(e,t,n){this.name=e??"",this.isDebug=n?.debug??!1,e&&this.debug(`${e} Start`),this.className=t??"",this.init()}static getInstance(e,t){let n="Surge";return typeof $loon<"u"?n="Loon":typeof $task<"u"&&(n="QuanX"),ue.instances[n]||(ue.instances[n]=ue.classNames[n](e,n,t)),ue.instances[n]}createProxy(e){return new Proxy(e,{get:this.getFn,set:this.setFn})}getFn(e,t,n){return e[t]}setFn(e,t,n,i){return e[t]=n,!0}getJSON(e,t={}){let n=this.getVal(e);return n?JSON.parse(n):t}setJSON(e,t){this.setVal(JSON.stringify(e),t)}msg(e=this.name,t="",n="",i){}debug(e){this.isDebug&&(typeof e=="object"&&(e=JSON.stringify(e)),console.log(e))}log(e){typeof e=="object"&&(e=JSON.stringify(e)),console.log(e)}timeStart(e){this._times.set(e,Date.now())}timeEnd(e){if(this._times.has(e)){let t=this._times.get(e)??0,n=Date.now()-t;this.debug(`${e}: ${n}ms`),this._times.delete(e)}else this.debug(`Timer with label ${e} does not exist.`)}exit(){$done({})}reject(){$done()}decodeParams(e){return e}},K=ue;pe(K,"instances",{}),pe(K,"classNames",{QuanX:(e,t,n)=>new je(e,t,n),Surge:(e,t,n)=>new we(e,t,n),Loon:(e,t,n)=>new Cr(e,t,n)});var Ve=class extends K{getFn(e,t,n){let i=Ve.clientAdapter[t]||t;return super.getFn(e,i,n)}setFn(e,t,n,i){let r=Ve.clientAdapter[t]||t;return super.setFn(e,r,n,i)}init(){try{this.request=this.createProxy($request),this.response=this.createProxy($response)}catch(e){this.debug(e.toString())}}getVal(e){return $persistentStore.read(e)}setVal(e,t){$persistentStore.write(e,t)}msg(e=this.name,t="",n="",i){let r={};i&&(r={action:{"open-url":i}}),$notification.post(e,t,n,r)}async fetch(e){return await new Promise((t,n)=>{let{method:i,body:r,bodyBytes:c,...o}=e,s=c??r,a=s instanceof Uint8Array;$httpClient[i.toLowerCase()]({...o,body:s,"binary-mode":a},(u,B,w)=>{u&&n(u);let b=a?"bodyBytes":"body";t({status:B.status??B.statusCode,headers:B.headers,[b]:w})})})}done(e){let t=e.response??e;t.bodyBytes&&(t.body=t.bodyBytes,delete t.bodyBytes),$done(e.response?{response:t}:t)}decodeParams(e){return typeof $argument=="string"&&!$argument.includes("{{{")&&Object.assign(e,JSON.parse($argument)),e}},we=Ve;pe(we,"clientAdapter",{bodyBytes:"body"});var G=class extends K{static transferBodyBytes(e,t){return e instanceof ArrayBuffer?t==="Uint8Array"?new Uint8Array(e):e:e instanceof Uint8Array&&t==="ArrayBuffer"?e.buffer.slice(e.byteOffset,e.byteLength+e.byteOffset):e}init(){try{this.request=this.createProxy($request),this.response=this.createProxy($response)}catch(e){this.debug(e.toString())}}getFn(e,t,n){let i=G.clientAdapter[t]||t,r=super.getFn(e,i,n);return t==="bodyBytes"&&(r=G.transferBodyBytes(r,"Uint8Array")),r}setFn(e,t,n,i){let r=G.clientAdapter[t]||t,c=n;return t==="bodyBytes"&&(c=G.transferBodyBytes(c,"Uint8Array")),super.setFn(e,r,c,i)}getVal(e){return $prefs.valueForKey(e)}setVal(e,t){$prefs.setValueForKey(e,t)}msg(e=this.name,t="",n="",i){$notify(e,t,n,{"open-url":i??""})}async fetch(e){return await new Promise(t=>{let n={url:"",method:"GET"};for(let[i,r]of Object.entries(e))i==="id"?n.sessionIndex=r:i==="bodyBytes"?n.bodyBytes=G.transferBodyBytes(r,"ArrayBuffer"):n[i]=r;e.bodyBytes&&delete n.body,$task.fetch(n).then(i=>{let r={status:200,headers:{}};for(let[c,o]of Object.entries(i))c==="sessionIndex"?r.id=o:c==="bodyBytes"?r.bodyBytes=G.transferBodyBytes(o,"Uint8Array"):c==="statusCode"?r.status=o:r[c]=o;t(r)})})}done(e){let t=e.response??e,n={};for(let[i,r]of Object.entries(t))i==="status"?n.status=`HTTP/1.1 ${r}`:i==="bodyBytes"?n.bodyBytes=G.transferBodyBytes(r,"ArrayBuffer"):n[i]=r;$done(n)}},je=G;pe(je,"clientAdapter",{id:"sessionIndex",status:"statusCode"});var Cr=class extends we{decodeParams(e){if(typeof $argument<"u")for(let t of Object.keys(e)){let n=$argument?.[t];n!==void 0&&(e[t]=n)}return e}};var oc=g(h(),1),fe={config:"YouTubeConfig",advertiseInfo:"YouTubeAdvertiseInfo"},xr={music:"youtubeMusic",video:"youtube"};var F=K.getInstance("YouTube");function vi(){return(F.request.headers["user-agent"]??F.request.headers["User-Agent"]).includes("music")}function Wr(){return vi()?xr.music:xr.video}var pc=g(h(),1);function ai(){return F.decodeParams({captionLang:"zh-Hans",blockUpload:!0,blockImmersive:!0,blockShorts:!1})}var gc=g(h(),1);var oi="1.0";function Gi(){return{whiteNo:[],blackNo:[],whiteEml:[],blackEml:["inline_injection_entrypoint_layout.eml"],dirty:!1}}function si(){let l=F.getJSON(fe.advertiseInfo);return l?.version!==oi?Gi():{whiteNo:l.whiteNo,blackNo:l.blackNo,whiteEml:l.whiteEml,blackEml:l.blackEml,dirty:!1}}function li(l){if(!l.dirty)return;let{whiteNo:e,blackNo:t,whiteEml:n,blackEml:i}=l,r={version:oi,whiteNo:e,blackNo:t,whiteEml:n,blackEml:i};F.setJSON(r,fe.advertiseInfo)}var wc=g(h(),1);function ci(){return F.getJSON(fe.config)??{}}function ui(l){F.debug(`saveKeyConfig: ${JSON.stringify(l)}`),F.setJSON(l,fe.config)}function Ki(){let l={adCache:si(),config:ci()},e=ii({url:F.request.url,bodyBytes:F.response.bodyBytes,state:l,params:ai(),platformKey:Wr()});if(e==null){F.msg("YouTube Enhance","\u811A\u672C\u9700\u8981\u66F4\u65B0","\u5916\u90E8\u8D44\u6E90 -> \u5168\u90E8\u66F4\u65B0"),F.exit();return}e.changed&&(li(e.state.adCache),ui(e.state.config)),e.action==="body"&&e.bodyBytes?F.done({bodyBytes:e.bodyBytes}):F.exit()}try{Ki()}catch(l){console.log(String(l)),F.exit()}})();
} catch (e) {
  globalThis.__ytCombinedFallback(e);
}
