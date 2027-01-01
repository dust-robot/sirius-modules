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
  function __labelFixResult(result) {
    try {
      if (/\/youtubei\/v1\/(player|get_watch)(\?|$)/.test(__ttUrl)) {
        var rawP = result && result.body != null ? result.body
          : ($response.bodyBytes != null ? $response.bodyBytes : $response.body);
        var bytesP = __toBytes(rawP);
        if (!bytesP) return result;
        var outP = __defaultCaptions(bytesP);
        if (outP === bytesP) return result;
        var nextP = {};
        if (result) for (var kp in result) nextP[kp] = result[kp];
        nextP.body = outP;
        return nextP;
      }
      if (!/\/youtubei\/v1\/next(\?|$)/.test(__ttUrl)) return result;
      var raw = result && result.body != null ? result.body
        : ($response.bodyBytes != null ? $response.bodyBytes : $response.body);
      if (typeof raw === 'string') {
        if (raw.indexOf('翻译成英语') === -1 &&
            raw.indexOf('查看原文（由 Google 翻译）') === -1) return result;
        var nextS = {};
        if (result) for (var k in result) nextS[k] = result[k];
        nextS.body = raw.split('翻译成英语').join('翻译成中文')
          .split('查看原文（由 Google 翻译）').join('查看原文');
        return nextS;
      }
      var bytes = __toBytes(raw);
      if (!bytes) return result;
      var out = __fixLabels(__injectButtons(bytes));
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
    __doneOnce(__labelFixResult(__strip(result || {})));
  };
  }
  globalThis.__ytCombinedFallback = function (e) {
    if (__asyncPending) return;
    console.log('yt-combined Maasea error, strip-only fallback: ' + e);
    __doneOnce(__strip({}));
  };
})();
try {
