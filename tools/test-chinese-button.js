#!/usr/bin/env node
// Regression test: Chinese comments must show no translate button.
// Official button appears on Chinese comments too (target en) and the
// label fix renamed it to "翻译成中文" (live capture 2027-01-01);
// head.js must strip fields 7/9 there, keep official button on
// Japanese, and still inject for English/Korean lacking one.
// Run: node tools/test-chinese-button.js
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const head = fs.readFileSync(path.join(__dirname, '..', 'src', 'head.js'), 'utf8');
const tail = '\n} catch (e) {\n  globalThis.__ytCombinedFallback(e);\n}\n';
// Upstream stub: pass response through via $done like Maasea does.
const upstream = '$done({ body: $response.bodyBytes });\n';
const combined = head.replace(/\s+$/, '') + '\n' + upstream + tail;

let failures = 0;
function check(name, cond) {
  console.log((cond ? 'PASS' : 'FAIL') + ' ' + name);
  if (!cond) failures++;
}

function varint(n) {
  const out = [];
  do { let b = n % 128; n = Math.floor(n / 128); if (n) b |= 0x80; out.push(b); } while (n);
  return out;
}
function fld(num, payload) { return [...varint(num * 8 + 2), ...varint(payload.length), ...payload]; }
function varFld(num, v) { return [...varint(num * 8), ...varint(v)]; }
const enc = new TextEncoder();
const dec = new TextDecoder();

function b64url(bytes) {
  return Buffer.from(bytes).toString('base64')
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '%3D');
}
// Official-style button with token carrying session, so injection can
// copy tracking+session from this sibling.
function officialButton(id, text) {
  const wrapper = fld(3, fld(1, [...enc.encode(text)]));
  const session = [...fld(1, [...enc.encode('videoId')]),
    ...fld(4, [...enc.encode('channelId')]), ...varFld(5, 12)];
  const f31 = [...fld(2, [...enc.encode(id)]),
    ...fld(3, fld(1, wrapper)), ...fld(4, [...enc.encode('en')]),
    ...varFld(5, 0), ...fld(6, session)];
  const token = b64url([...varFld(1, 22), ...fld(31, f31)]);
  const action = fld(169495254, [
    ...fld(2, [...enc.encode('tracking')]),
    ...fld(65929205, fld(1, [...enc.encode(token)]))]);
  return fld(9, [...fld(1, action), ...fld(2, [...enc.encode('翻译成英语')])]);
}
function comment(id, text, withButton) {
  const props = fld(2, [...fld(1, [...enc.encode(id)]),
    ...fld(3, fld(1, [...enc.encode(text)]))]);
  const c40 = [...props,
    ...(withButton ? [...varFld(7, 1), ...officialButton(id, text)] : [])];
  return fld(3, fld(40, c40));
}
function nextBody(comments) {
  return new Uint8Array(fld(777, fld(1, fld(1, comments.flat()))));
}

function parse(b) {
  const fields = []; let p = 0;
  const rd = () => { let r = 0, s = 0; while (true) { const x = b[p++]; r += (x & 127) * 2 ** s; if (!(x & 128)) return r; s += 7; } };
  while (p < b.length) {
    const tag = rd(), num = Math.floor(tag / 8), wire = tag % 8;
    if (wire === 0) fields.push({ num, wire, value: rd() });
    else if (wire === 2) { const ln = rd(); fields.push({ num, wire, payload: b.subarray(p, p + ln) }); p += ln; }
    else throw new Error('wire ' + wire);
  }
  return fields;
}
const get = (f, n) => f.filter(x => x.num === n && x.wire === 2).map(x => x.payload);
function commentsOf(body) {
  const out = [];
  for (const f777 of get(parse(body), 777))
    for (const f1 of get(parse(f777), 1))
      for (const f1b of get(parse(f1), 1))
        for (const item of get(parse(f1b), 3)) {
          const c40 = get(parse(item), 40)[0];
          if (!c40) continue;
          const cf = parse(c40);
          const props = parse(get(cf, 2)[0]);
          const text = dec.decode(get(parse(get(props, 3)[0]), 1)[0]);
          const btn = get(cf, 9)[0];
          const label = btn ? dec.decode(get(parse(btn), 2)[0]) : null;
          out.push({ text, has7: cf.some(x => x.num === 7), label });
        }
  return out;
}

const body = nextBody([
  comment('zh1', '没想到油管最高分辨率不需要会员，感谢我自己买了一块4k HDR屏', true),
  comment('zh2', '而且比破站的HDR激发亮度高', true),
  comment('zh3', '纯中文没有官方按钮', false),
  comment('ja1', 'この曲を聴いて嫉妬してふて寝したエピソード好き', true),
  comment('en1', 'nice work, great video', false),
  comment('ko1', '저런걸 음색이라 표현하나요? 진짜 어이없어서', false),
]);

const doneCalls = [];
const sandbox = {
  console, setTimeout, clearTimeout, TextEncoder, TextDecoder, atob, btoa,
  $done: (r) => doneCalls.push(r),
  $request: { url: 'https://youtubei.googleapis.com/youtubei/v1/next' },
  $response: { bodyBytes: body },
  $argument: '{"captionLang":"zh-Hans"}',
  $persistentStore: { read: () => null, write: () => {} },
  $notification: { post: () => {} },
  $httpClient: { get: () => {}, post: () => {} },
};
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
vm.runInContext(combined, sandbox);

check('exactly one $done', doneCalls.length === 1);
const out = commentsOf(doneCalls[0].body);
check('6 comments preserved', out.length === 6);
const byText = (s) => out.find(c => c.text.startsWith(s));
check('zh official button stripped', byText('没想到').label === null && !byText('没想到').has7);
check('zh2 official button stripped', byText('而且').label === null && !byText('而且').has7);
check('zh no-button stays buttonless', byText('纯中文').label === null);
check('ja official button kept+relabeled', byText('この曲').label === '翻译成中文' && byText('この曲').has7);
check('en button injected', byText('nice').label === '翻译成中文' && byText('nice').has7);
check('ko button injected', byText('저런걸').label === '翻译成中文' && byText('저런걸').has7);
check('bodies unchanged', out.every((c, i) =>
  c.text === commentsOf(body)[i].text));

process.exit(failures ? 1 : 0);
