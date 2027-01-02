#!/usr/bin/env node
// Mock tests for your98k-merged features: blockAi/Games/Store/
// VerticalLive, jumpAhead, Music lyric translation (Volcengine chain),
// auto initial quality with manual override preserved.
// Run: node tools/test-features.js
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const head = fs.readFileSync(path.join(__dirname, '..', 'src', 'head.js'), 'utf8');
const tail = '\n} catch (e) {\n  globalThis.__ytCombinedFallback(e);\n}\n';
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
const str = (num, s) => fld(num, [...enc.encode(s)]);

function run(body, url, httpPost) {
  const doneCalls = [];
  const sandbox = {
    console, setTimeout, clearTimeout, TextEncoder, TextDecoder, atob, btoa,
    $done: (r) => doneCalls.push(r),
    $request: { url },
    $response: { bodyBytes: body },
    $argument: '{"captionLang":"zh-Hans","blockAi":true,"blockGames":true,' +
      '"blockStore":true,"blockVerticalLive":true,"jumpAhead":true,' +
      '"lyricLang":"zh-Hans","autoQuality":1080}',
    $persistentStore: { read: () => null, write: () => {} },
    $notification: { post: () => {} },
    $httpClient: {
      get: (o, cb) => cb(new Error('no'), null, null),
      post: httpPost || ((o, cb) => cb(new Error('no'), null, null)),
    },
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(combined, sandbox);
  return doneCalls;
}

// --- Stage 1: browse with game/store/vertical-live items, AI panel,
// store extension, smartSkipButton ---
function item(marker) {
  // realistic depth: 49399797 -> 50195462 -> 1 richItem -> 153515154
  return fld(1, fld(153515154, [...str(1, 'keep-title'), ...str(2, marker)]));
}
const smartSkip = fld(512694658, [
  ...fld(1, fld(3, varFld(9, 3))),
  ...fld(13, varFld(7, 1)),
  ...varFld(17, 5),
]);
const aiPanel = fld(25, fld(138681066, str(1, 'PAyouchat')));
const browseBody = new Uint8Array([
  ...fld(49399797, fld(50195462, [
    ...item('mini_game_card.eml'),
    ...item('shopping_item_card_list.eml'),
    ...fld(1, fld(153515154, [...str(1, 'live'),
      ...str(2, 'youtube_outline_experimental/live_24pt'),
      ...str(3, 'immersive_live')])),
    ...item('normal_video_card.eml'),
  ])),
  ...fld(400157044, str(1, 'store-ext')),
  ...smartSkip,
  ...aiPanel,
]);
const done1 = run(browseBody, 'https://youtubei.googleapis.com/youtubei/v1/browse');
check('browse exactly one $done', done1.length === 1);
const out1 = dec.decode(done1[0].body);
check('game card removed', !out1.includes('mini_game_card'));
check('store card removed', !out1.includes('shopping_item_card_list'));
check('vertical live removed', !out1.includes('immersive_live'));
check('normal item kept', out1.includes('normal_video_card'));
check('AI panel removed', !out1.includes('PAyouchat'));
// smartSkip: promotionMode 0, displayLimits 0x7fffffff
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
const section = parse(done1[0].body);
const skip = parse(get(section, 512694658)[0]);
check('jumpAhead promotionMode off',
  parse(get(skip, 13)[0]).find(x => x.num === 7).value === 0);
check('jumpAhead displayLimit unlimited',
  skip.find(x => x.num === 17).value === 0x7fffffff);
check('jumpAhead action displayLimit unlimited',
  parse(get(parse(get(skip, 1)[0]), 3)[0]).find(x => x.num === 9).value === 0x7fffffff);

// --- Stage 2: Music lyrics via Volcengine chain ---
const lyricRenderer = fld(465160965, fld(4, [
  ...fld(1, str(1, 'hello world')),
  ...fld(1, str(1, 'second line')),
  ...str(2, 'Source: test'),
]));
const lyricBody = new Uint8Array([
  ...str(1, 'MPLYt12345'),
  ...fld(9, fld(9, lyricRenderer)),
]);
let volcCalls = 0;
const done2 = run(lyricBody, 'https://youtubei.googleapis.com/youtubei/v1/browse',
  (o, cb) => {
    volcCalls++;
    check('lyric uses volcengine first', o.url.includes('volcengine'));
    cb(null, { status: 200 }, JSON.stringify({
      translation: '你好世界\n第二行', base_resp: { status_code: 0 } }));
  });
check('lyric exactly one $done', done2.length === 1);
const out2 = dec.decode(done2[0].body);
check('lyric bilingual append', out2.includes('hello world\n你好世界') &&
  out2.includes('second line\n第二行'));
check('lyric volcengine called once', volcCalls === 1);

// --- Stage 2b: Android Music lyrics via get_panel (no MPLYt) ---
// Real nesting from 2027-01-02 device capture:
// 2 > 138681066 > 3 > 153515154 > 172660663 > 1 > 168777401 > 5 > renderer
const panelRenderer = fld(465160965, fld(4, [
  ...fld(1, str(1, '約束は果たされない未だ')),
  ...fld(1, str(1, 'でも手放さないぜ')),
]));
const panelBody = new Uint8Array(fld(2, fld(138681066, fld(3,
  fld(153515154, fld(172660663, fld(1, fld(168777401,
    fld(5, panelRenderer)))))))));
let panelVolcCalls = 0;
const done2b = run(panelBody,
  'https://youtubei.googleapis.com/youtubei/v1/get_panel',
  (o, cb) => {
    panelVolcCalls++;
    // Volcengine auto garbles Japanese; script must detect kana -> ja.
    check('get_panel lyric source_language ja',
      JSON.parse(o.body).source_language === 'ja');
    cb(null, { status: 200 }, JSON.stringify({
      translation: '约定至今仍未实现\n但我不会放手',
      base_resp: { status_code: 0 } }));
  });
check('get_panel lyric exactly one $done', done2b.length === 1);
const out2b = dec.decode(done2b[0].body);
check('get_panel lyric bilingual append',
  out2b.includes('約束は果たされない未だ\n约定至今仍未实现') &&
  out2b.includes('でも手放さないぜ\n但我不会放手'));
check('get_panel lyric volcengine called once', panelVolcCalls === 1);
// Premium upsell panel (no lyrics renderer) passes through untouched.
const premiumBody = new Uint8Array([
  ...str(1, 'GetPremiumPanel_rid'), ...fld(2, str(1, 'Music Premium'))]);
const done2c = run(premiumBody,
  'https://youtubei.googleapis.com/youtubei/v1/get_panel');
check('premium panel untouched',
  done2c.length === 1 && dec.decode(done2c[0].body).includes('Music Premium'));

// --- Stage 3: auto initial quality, manual override preserved ---
const requestSrc = fs.readFileSync(
  path.join(__dirname, '..', 'src', 'request.js'), 'utf8');
function runRequest(url, body, argument) {
  const calls = [];
  const sandbox = {
    console, TextEncoder, TextDecoder,
    $done: (r) => calls.push(r),
    $request: { url, method: 'POST', body },
    $argument: argument || '{"autoQuality":1080}',
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(requestSrc, sandbox);
  return calls;
}
const abrState = [...varFld(16, 360), ...varFld(26, 0), ...varFld(30, 1),
  ...str(99, 'keep')];
const initBody = new Uint8Array([...fld(2, abrState), ...str(5, 'signed')]);
const r1 = runRequest('https://rr1.googlevideo.com/initplayback?id=x', initBody);
check('initplayback rewritten once', r1.length === 1 && !!r1[0].body);
const state1 = parse(get(parse(r1[0].body), 2)[0]);
check('initial quality 1080', state1.find(x => x.num === 16).value === 1080);
// Sticky manual-selection field set (ea8a212): a non-sticky cap
// (26=1) let ABR pick 720p on device, so init+segments now carry
// 13=0, 14=2, 21=height, 26=3, 30=0.
check('sticky preference (26=3)', state1.find(x => x.num === 26).value === 3);
check('sticky lock fields set',
  state1.find(x => x.num === 13).value === 0 &&
  state1.find(x => x.num === 14).value === 2 &&
  state1.find(x => x.num === 21).value === 1080 &&
  state1.find(x => x.num === 30).value === 0);
// Segment requests with auto ABR state are forced back to 1080.
const vpBody = new Uint8Array(fld(1, [...varFld(16, 720), ...varFld(21, 720),
  ...varFld(26, 1)]));
const r2 = runRequest('https://rr1.googlevideo.com/videoplayback?id=x', vpBody);
const state2 = parse(get(parse(r2[0].body), 1)[0]);
check('videoplayback ABR forced 1080',
  r2.length === 1 && !!r2[0].body &&
  state2.find(x => x.num === 21).value === 1080 &&
  state2.find(x => x.num === 26).value === 3);
// Manual selection (incoming sticky 26=3, other height) passes through.
const manualBody = new Uint8Array(fld(1, [...varFld(16, 720),
  ...varFld(21, 720), ...varFld(26, 3)]));
const r2b = runRequest('https://rr1.googlevideo.com/videoplayback?id=y',
  manualBody);
check('manual 720 untouched (manual override)',
  r2b.length === 1 && !r2b[0].body);
// autoQuality off
const r3 = runRequest('https://rr1.googlevideo.com/initplayback?id=x',
  initBody, '{"autoQuality":"off"}');
check('autoQuality off untouched', r3.length === 1 && !r3[0].body);

process.exit(failures ? 1 : 0);
