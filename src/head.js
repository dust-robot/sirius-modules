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
