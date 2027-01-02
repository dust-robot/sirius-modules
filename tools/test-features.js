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

function run(body, url, httpPost, httpGet) {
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
      get: httpGet || ((o, cb) => cb(new Error('no'), null, null)),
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

// --- Stage 2d: human translation NetEase first, QQ second ---
// Timed runs + share-card meta {4:artist,5:title,7:ytm-logo url},
// mirroring the 2027-01-02 device panel sample.
function timedRun(text, start, end) {
  return fld(1, [...str(1, text),
    ...fld(2, [...varFld(1, start), ...varFld(2, end)])]);
}
const humanRenderer = fld(465160965, fld(4, [
  ...timedRun('約束は果たされない未だ', 189690, 193187),
  ...timedRun('でも手放さないぜ', 193187, 195105),
  ...timedRun('今すぐに僕が貴方の手を握って明日を拓く', 195105, 200000),
]));
const humanBody = new Uint8Array([
  ...fld(9, [
    ...str(4, 'jo0ji'),
    ...str(5, 'I-BULL - iburu'),
    ...str(7, 'https://www.gstatic.com/youtube/media/ytm/images/' +
      'ytm-logo-with-text-filled@3x.png'),
  ]),
  ...fld(2, fld(138681066, fld(3, fld(153515154,
    fld(172660663, fld(1, fld(168777401, fld(5, humanRenderer)))))))),
]);
const neteaseLrc = '[03:09.690] 約束は果たされない未だ\n' +
  '[03:13.187] でも手放さないぜ\n' +
  '[03:15.105] 今すぐに僕が貴方の手を握って明日を拓く\n';
const neteaseTlyric = '[by:test]\n[03:09.690]约定至今仍未兑现\n' +
  '[03:13.187]但我绝不会放手\n' +
  '[03:15.105]此刻让我握紧你的手 一同开拓明日\n';
let humanVolcCalls = 0;
const done2d = run(humanBody,
  'https://youtubei.googleapis.com/youtubei/v1/get_panel',
  (o, cb) => { humanVolcCalls++; cb(new Error('no'), null, null); },
  (o, cb) => {
    if (o.url.includes('music.163.com/api/search')) {
      return cb(null, { status: 200 }, JSON.stringify({ result: { songs: [
        { id: 3422546141, name: 'I-BULL - iburu',
          artists: [{ name: 'jo0ji' }] }] } }));
    }
    if (o.url.includes('music.163.com/api/song/lyric')) {
      return cb(null, { status: 200 }, JSON.stringify({
        lrc: { lyric: neteaseLrc }, tlyric: { lyric: neteaseTlyric } }));
    }
    cb(new Error('unexpected ' + o.url), null, null);
  });
check('netease human exactly one $done', done2d.length === 1);
const out2d = dec.decode(done2d[0].body);
check('netease human translation used',
  out2d.includes('約束は果たされない未だ\n约定至今仍未兑现') &&
  out2d.includes('でも手放さないぜ\n但我绝不会放手') &&
  out2d.includes('此刻让我握紧你的手 一同开拓明日'));
check('netease human skips machine translation', humanVolcCalls === 0);

// NetEase has no translation -> QQ official translation fills in.
const qqTrans = '[ti:I-BULL]\n[03:09.92]往昔之约如今仍没有兑现\n' +
  '[03:13.30]但我依然不会罢休\n[03:15.26]现在我将立马\n' +
  '[03:17.36]紧握住你的手随之开辟明天\n';
const done2e = run(humanBody,
  'https://youtubei.googleapis.com/youtubei/v1/get_panel',
  (o, cb) => {
    if (o.url.includes('u.y.qq.com')) {
      return cb(null, { status: 200 }, JSON.stringify({ lyric: { data: {
        lyric: Buffer.from(neteaseLrc).toString('base64'),
        trans: Buffer.from(qqTrans).toString('base64') } } }));
    }
    cb(new Error('no'), null, null);
  },
  (o, cb) => {
    if (o.url.includes('music.163.com/api/search')) {
      return cb(null, { status: 200 }, JSON.stringify({ result: { songs: [
        { id: 1, name: 'I-BULL - iburu', artists: [{ name: 'jo0ji' }] }] } }));
    }
    if (o.url.includes('music.163.com/api/song/lyric')) {
      return cb(null, { status: 200 }, JSON.stringify({
        lrc: { lyric: neteaseLrc }, tlyric: { lyric: '' } }));
    }
    if (o.url.includes('smartbox_new')) {
      check('qq search key includes artist',
        decodeURIComponent(o.url).includes('jo0ji'));
      return cb(null, { status: 200 }, JSON.stringify({ data: { song: {
        itemlist: [{ id: '707328319', name: 'I-BULL - iburu',
          singer: 'jo0ji' }] } } }));
    }
    cb(new Error('unexpected ' + o.url), null, null);
  });
check('qq human exactly one $done', done2e.length === 1);
const out2e = dec.decode(done2e[0].body);
check('qq human translation used after netease miss',
  out2e.includes('約束は果たされない未だ\n往昔之约如今仍没有兑现') &&
  out2e.includes('でも手放さないぜ\n但我依然不会罢休'));
// QQ split last line into two LRC lines; both merge onto one run.
check('qq split lines merged',
  out2e.includes('现在我将立马 紧握住你的手随之开辟明天'));

// --- Stage 2f: official translate button removed, share kept ---
// Content field 16 = share button, 24 = translate toggle
// {479644279:{1:翻译,2:已翻译}}, 26 = 由 Google 翻译 footer
// (2027-01-02 device panel sample).
const btnRenderer = fld(465160965, fld(4, [
  ...timedRun('約束は果たされない未だ', 189690, 193187),
  ...fld(16, str(30, 'music-lyrics-share-button')),
  ...fld(24, fld(479644279, [
    ...fld(1, fld(461054335, str(3, '翻译'))),
    ...fld(2, fld(461054335, str(3, '已翻译'))),
  ])),
  ...str(26, '由 Google 翻译'),
]));
const btnBody = new Uint8Array(fld(2, fld(138681066, fld(3,
  fld(153515154, fld(172660663, fld(1, fld(168777401,
    fld(5, btnRenderer)))))))));
const done2f = run(btnBody,
  'https://youtubei.googleapis.com/youtubei/v1/get_panel',
  (o, cb) => cb(null, { status: 200 }, JSON.stringify({
    translation: '约定至今仍未兑现', base_resp: { status_code: 0 } })));
check('button strip exactly one $done', done2f.length === 1);
const out2f = dec.decode(done2f[0].body);
check('translate button removed',
  !out2f.includes('已翻译') && !out2f.includes('由 Google 翻译'));
check('share button kept', out2f.includes('music-lyrics-share-button'));
check('button strip keeps bilingual lyric',
  out2f.includes('約束は果たされない未だ\n约定至今仍未兑现'));

// --- Stage 2g: artist spelling mismatch still uses human lyrics ---
// YouTube Music "Hikaru Utada" vs NetEase "宇多田ヒカル": exact title
// alone must be tried (lyrics-overlap guard rejects wrong songs).
const utadaBody = new Uint8Array([
  ...fld(9, [
    ...str(4, 'Hikaru Utada'),
    ...str(5, 'One Last Kiss'),
    ...str(7, 'https://www.gstatic.com/youtube/media/ytm/images/' +
      'ytm-logo-with-text-filled@3x.png'),
  ]),
  ...fld(2, fld(138681066, fld(3, fld(153515154,
    fld(172660663, fld(1, fld(168777401, fld(5, fld(465160965,
      fld(4, [
        ...timedRun('初めてのルーブルは', 20542, 22559),
        ...timedRun('なんてことは無かったわ', 22559, 24765),
        ...timedRun('私だけのモナリザ', 24765, 26713),
      ])))))))))),
]);
const done2g = run(utadaBody,
  'https://youtubei.googleapis.com/youtubei/v1/get_panel',
  (o, cb) => cb(new Error('no machine'), null, null),
  (o, cb) => {
    if (o.url.includes('music.163.com/api/search')) {
      return cb(null, { status: 200 }, JSON.stringify({ result: { songs: [
        { id: 1824020871, name: 'One Last Kiss',
          artists: [{ name: '宇多田ヒカル' }] }] } }));
    }
    if (o.url.includes('music.163.com/api/song/lyric')) {
      return cb(null, { status: 200 }, JSON.stringify({
        lrc: { lyric: '[00:20.542]初めてのルーブルは\n' +
          '[00:22.559]なんてことは無かったわ\n' +
          '[00:24.765]私だけのモナリザ\n' },
        tlyric: { lyric: '[00:20.542]第一次去卢浮宫时\n' +
          '[00:22.559]并没有发生什么特别的事\n' +
          '[00:24.765]因为独属于我的蒙娜丽莎\n' } }));
    }
    cb(new Error('unexpected ' + o.url), null, null);
  });
check('artist mismatch exactly one $done', done2g.length === 1);
const out2g = dec.decode(done2g[0].body);
check('artist mismatch uses human translation',
  out2g.includes('初めてのルーブルは\n第一次去卢浮宫时'));

// --- Stage 2h: human gaps filled by machine translation ---
const gapBody = new Uint8Array([
  ...fld(9, [...str(4, 'jo0ji'), ...str(5, 'I-BULL - iburu'),
    ...str(7, 'https://www.gstatic.com/youtube/media/ytm/images/' +
      'ytm-logo-with-text-filled@3x.png')]),
  ...fld(2, fld(138681066, fld(3, fld(153515154,
    fld(172660663, fld(1, fld(168777401, fld(5, fld(465160965,
      fld(4, [
        ...timedRun('約束は果たされない未だ', 0, 5000),
        ...timedRun('でも手放さないぜ', 20000, 25000),
        ...timedRun('今すぐに僕が貴方の手を握って明日を拓く', 40000, 45000),
      ])))))))))),
]);
const gapTlyric = '[00:00.000]约定至今仍未兑现\n' +
  '[00:40.000]此刻让我握紧你的手 一同开拓明日\n';
const done2h = run(gapBody,
  'https://youtubei.googleapis.com/youtubei/v1/get_panel',
  (o, cb) => cb(null, { status: 200 }, JSON.stringify({
    translation: '但我绝不会放手', base_resp: { status_code: 0 } })),
  (o, cb) => {
    if (o.url.includes('music.163.com/api/search')) {
      return cb(null, { status: 200 }, JSON.stringify({ result: { songs: [
        { id: 3422546141, name: 'I-BULL - iburu',
          artists: [{ name: 'jo0ji' }] }] } }));
    }
    if (o.url.includes('music.163.com/api/song/lyric')) {
      return cb(null, { status: 200 }, JSON.stringify({
        lrc: { lyric: neteaseLrc }, tlyric: { lyric: gapTlyric } }));
    }
    cb(new Error('unexpected ' + o.url), null, null);
  });
check('gap fill exactly one $done', done2h.length === 1);
const out2h = dec.decode(done2h[0].body);
check('human gap filled by machine',
  out2h.includes('でも手放さないぜ\n但我绝不会放手') &&
  out2h.includes('約束は果たされない未だ\n约定至今仍未兑现'));

// --- Stage 2i: no misalignment when panel run combines LRC lines ---
// Panel run ホントは期待してんの現実ってやつ？ covers two orig LRC
// lines; previous line's translation must not leak into it.
const againBody = new Uint8Array([
  ...fld(9, [...str(4, 'YUI'), ...str(5, 'Again'),
    ...str(7, 'https://www.gstatic.com/youtube/media/ytm/images/' +
      'ytm-logo-with-text-filled@3x.png')]),
  ...fld(2, fld(138681066, fld(3, fld(153515154,
    fld(172660663, fld(1, fld(168777401, fld(5, fld(465160965,
      fld(4, [
        ...timedRun('身体ん中燃えているんだ', 128440, 130160),
        ...timedRun('ホントは 期待してんの 現実ってやつ？', 130160, 133450),
        ...timedRun('叶えるために 生きてるんだって', 133450, 137000),
      ])))))))))),
]);
const done2i = run(againBody,
  'https://youtubei.googleapis.com/youtubei/v1/get_panel',
  (o, cb) => cb(new Error('no machine'), null, null),
  (o, cb) => {
    if (o.url.includes('music.163.com/api/search')) {
      return cb(null, { status: 200 }, JSON.stringify({ result: { songs: [
        { id: 668479, name: 'again', artists: [{ name: 'YUI' }] }] } }));
    }
    if (o.url.includes('music.163.com/api/song/lyric')) {
      return cb(null, { status: 200 }, JSON.stringify({
        lrc: { lyric: '[02:08.440]身体ん中燃えているんだ\n' +
          '[02:10.160]ホントは 期待してんの\n' +
          '[02:11.810]現実ってやつ？\n' +
          '[02:13.450]叶えるために 生きてるんだって\n' },
        tlyric: { lyric: '[02:08.440]仿佛全身都在燃烧\n' +
          '[02:10.160]莫非我其实一直在期待\n' +
          '[02:11.810]…期待着那所谓的现实？\n' +
          '[02:13.450]存活于世，我即是为追逐梦想\n' } }));
    }
    cb(new Error('unexpected ' + o.url), null, null);
  });
check('misalignment exactly one $done', done2i.length === 1);
const out2i = dec.decode(done2i[0].body);
check('combined run gets only its own translation',
  out2i.includes('ホントは 期待してんの 現実ってやつ？\n' +
    '莫非我其实一直在期待 …期待着那所谓的现实？') &&
  out2i.includes('身体ん中燃えているんだ\n仿佛全身都在燃烧'));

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
