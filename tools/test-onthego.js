#!/usr/bin/env node
// Mock test: onTheGo (通勤模式) raw-protobuf port in src/head.js.
// Builds a synthetic Next response (overflow menu with
// playback_speed + additional_settings items, engagement panels,
// metadata, frameworkUpdates whose resource report lists the public
// components the bundled layouts depend on) and checks menu/panel/
// resource injection, plus fail-open byte-identity on incomplete or
// mismatched structures. Android rendering is NOT verified here.
// Run: node tools/test-onthego.js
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
const enc = new TextEncoder();
const dec = new TextDecoder();
function bytes(x) { return typeof x === 'string' ? [...enc.encode(x)] : x; }
function fld(num, payload) {
  payload = bytes(payload);
  return [...varint(num * 8 + 2), ...varint(payload.length), ...payload];
}
function varFld(num, v) { return [...varint(num * 8), ...varint(v)]; }
function cat(...parts) { return parts.flatMap(p => bytes(p)); }
function wrap(pathNums, value) {
  let cur = bytes(value);
  for (let i = pathNums.length - 1; i >= 0; i--) cur = fld(pathNums[i], cur);
  return cur;
}

function parse(b) {
  const fields = []; let p = 0;
  const rd = () => { let r = 0, s = 0; while (true) { const x = b[p++]; r += (x & 127) * 2 ** s; if (!(x & 128)) return r; s += 7; } };
  while (p < b.length) {
    const tag = rd(), num = Math.floor(tag / 8), wire = tag % 8;
    if (wire === 0) fields.push({ num, wire, value: rd() });
    else if (wire === 2) { const ln = rd(); fields.push({ num, wire, payload: b.subarray(p, p + ln) }); p += ln; }
    else if (wire === 1) { p += 8; fields.push({ num, wire }); }
    else if (wire === 5) { p += 4; fields.push({ num, wire }); }
    else throw new Error('wire ' + wire);
  }
  if (p !== b.length) throw new Error('trailing bytes');
  return fields;
}
const get = (f, n) => f.filter(x => x.num === n && x.wire === 2).map(x => x.payload);
function pathGet(buf, pathNums) {
  let cur = buf;
  for (const n of pathNums) {
    const hits = get(parse(cur), n);
    if (hits.length !== 1) return null;
    cur = hits[0];
  }
  return cur;
}
const contains = (buf, s) => Buffer.from(buf).includes(Buffer.from(s));

// Public components the bundled on_the_go_controls layout depends on
// (its other dep, engagement_panel_large_player_controls, is bundled).
const DEPS = [
  'download_button.eml-fe|135261ad70258439',
  'video_action_button.eml-fe|a96eccb6786ea33',
  'badge.eml-fe|5291cfeabce38b2f',
  '39091e5118fed3ca',
  '89dfc8ece7248658',
  'dce5b3aafb644d16',
];

const VIDEO_ID = 'dQw4w9WgXcQ';
const MENU_PREFIX = '/youtube/app/player_overflow_menu/';
const speedCommand = fld(169495254, fld(443434441, varFld(1, 1)));

function menuItem(name, withSpeed) {
  const model = cat(
    varFld(1, 7),
    fld(2, 'icon-' + name),
    withSpeed ? fld(4, fld(4, fld(170382688, fld(1, speedCommand)))) : [],
    fld(10, MENU_PREFIX + 'menu_item_' + name),
    varFld(12, 1),
    varFld(13, 3),
  );
  const context = cat(
    fld(5, fld(407694004, model)),
    fld(6, cat(
      fld(386334485, fld(1, fld(1, fld(1, 'theme-bytes')))),
      fld(386334486, fld(1, fld(1, 'capability-bytes'))),
      fld(188490103, fld(1, fld(1, MENU_PREFIX + 'menu_item_' + name))),
    )),
  );
  return fld(153515154, cat(
    fld(172660663, fld(1, fld(168777401, context))),
    fld(3, fld(396644439, fld(1, 'menu_item_' + name))),
  ));
}

function panel(id) {
  return fld(25, fld(138681066, cat(fld(1, id), varFld(6, 1))));
}

function nativeOtgItem() {
  // Android native 外出模式 item: model field25 'Premium' subtitle,
  // command opens PApremium_upsell paywall panel.
  const model = cat(
    fld(1, []),
    fld(2, 'icon-on_the_go'),
    fld(4, cat(
      fld(3, '外出模式'),
      fld(4, fld(169495254, fld(174116574, cat(
        fld(1, fld(204158123, fld(241780379, varFld(1, 1)))),
        fld(1, fld(330811011, fld(2, fld(443434441,
          fld(1, fld(2, cat(fld(2, 'PApremium_upsell'),
            fld(3, 'igkCCA8%3D')))))))),
      )))),
    )),
    fld(10, MENU_PREFIX + 'menu_item_on_the_go'),
    varFld(12, 1),
    fld(25, 'Premium'),
  );
  const context = cat(
    fld(5, fld(407694004, model)),
    fld(6, cat(
      fld(386334485, fld(1, fld(1, fld(1, 'theme-bytes')))),
      fld(386334486, fld(1, fld(1, 'capability-bytes'))),
      fld(188490103, fld(1, fld(1, MENU_PREFIX + 'menu_item_on_the_go'))),
    )),
  );
  return fld(153515154, cat(
    fld(172660663, fld(1, fld(168777401, context))),
    fld(3, fld(396644439, fld(1, 'menu_item_on_the_go'))),
  ));
}

function nextBody(opts = {}) {
  const menu = cat(
    fld(1, menuItem('playback_speed', true)),
    ...(opts.nativeOtg ? [fld(1, nativeOtgItem())] : []),
    fld(1, menuItem('additional_settings', false)),
  );
  const overflow = fld(66439850, menu);
  const overlays = fld(14, fld(78882851, fld(2, overflow)));
  const metadata = cat(
    fld(1, fld(1, fld(1, 'Test Title'))),
    fld(2, fld(1, cat(fld(1, 'https://i.ytimg.com/vi/x/hq.jpg'),
      varFld(2, 480), varFld(3, 360)))),
    fld(10, fld(1, fld(1, 'Test Author'))),
    ...(opts.noMetadataVideo ? []
      : [fld(17, opts.metadataVideo || VIDEO_ID)]),
  );
  const content = fld(7, fld(51779735, fld(4, fld(61479009, metadata))));
  const endpoint = fld(9, fld(48687757, fld(1, VIDEO_ID)));
  const deps = opts.deps || DEPS;
  const report = cat(...deps.map(name =>
    fld(1, cat(fld(1, name), varFld(2, 1)))));
  const framework = fld(777, fld(2, fld(1, fld(328964737, report))));
  const panels = opts.panels || [
    panel('engagement-panel-macro-markers-auto-chapters'),
    panel('engagement-panel-comments-section'),
  ];
  return new Uint8Array(cat(
    content,
    endpoint,
    overlays,
    ...panels,
    ...(opts.noFramework ? [] : [framework]),
    ...(opts.duplicateFramework ? [framework] : []),
  ));
}

function run(body, url, argument) {
  const doneCalls = [];
  const sandbox = {
    console, setTimeout, clearTimeout, TextEncoder, TextDecoder, atob, btoa,
    $done: (r) => doneCalls.push(r),
    $request: { url },
    $response: { bodyBytes: body },
    $argument: JSON.stringify(argument || { captionLang: 'zh-Hans', onTheGo: true }),
    $persistentStore: { read: () => null, write: () => {} },
    $notification: { post: () => {} },
    $httpClient: { get: () => {}, post: () => {} },
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(combined, sandbox);
  return doneCalls;
}
const NEXT_URL = 'https://youtubei.googleapis.com/youtubei/v1/next';
const WATCH_URL = 'https://youtubei.googleapis.com/youtubei/v1/get_watch';
const same = (a, b) => Buffer.from(a).equals(Buffer.from(b));

// --- Complete synthetic Next: injection happens ---
{
  const body = nextBody();
  const done = run(body, NEXT_URL);
  check('complete: exactly one $done', done.length === 1);
  const out = done[0].body;
  check('complete: body changed and re-parses', !same(out, body) && !!parse(out));
  const top = parse(out);
  const panels = get(top, 25);
  check('complete: panel appended (2 -> 3)', panels.length === 3);
  const newPanel = panels[panels.length - 1];
  const target = pathGet(newPanel, [138681066, 18, 3]);
  check('complete: new panel id is on-the-go',
    target && dec.decode(target) === 'on-the-go');
  check('complete: panel carries title/author/template/buttons',
    contains(newPanel, 'Test Title') && contains(newPanel, 'Test Author') &&
    contains(newPanel, 'on_the_go_controls.eml-fe|f87c8ecdb154dadd') &&
    contains(newPanel, 'Playback speed') && contains(newPanel, 'Chapters') &&
    contains(newPanel, 'Switch to audio mode'));
  check('complete: speed command copied into panel',
    Buffer.from(newPanel).includes(Buffer.from(speedCommand)));
  const menu = pathGet(out, [14, 78882851, 2, 66439850]);
  const items = get(parse(menu), 1);
  check('complete: menu has 3 items', items.length === 3);
  const ids = items.map(item => {
    const model = pathGet(item,
      [153515154, 172660663, 1, 168777401, 5, 407694004]);
    return dec.decode(get(parse(model), 10)[0]);
  });
  check('complete: on-the-go inserted before additional_settings',
    ids[0].endsWith('/menu_item_playback_speed') &&
    ids[1] === MENU_PREFIX + 'menu_item_on_the_go' &&
    ids[2].endsWith('/menu_item_additional_settings'));
  check('complete: entry label/icon/action present',
    contains(items[1], 'On-the-go') &&
    contains(items[1], 'youtube_outline_experimental/headset_24pt') &&
    contains(items[1], '/youtube/app/on_the_go_menu_trigger_state') &&
    contains(items[1], 'menu_item_on_the_go'));
  const updates = pathGet(out, [777, 2]);
  check('complete: both bundled layouts attached to frameworkUpdates',
    contains(updates, 'engagement_panel_large_player_controls.eml-fe|eaa6e05c92e6ee78') &&
    contains(updates, 'on_the_go_controls.eml-fe|f87c8ecdb154dadd'));
  check('complete: original report preserved',
    contains(updates, DEPS[0]));
}

// --- Rebind: public component reported under a different version ---
{
  const deps = DEPS.map(d => d.startsWith('download_button')
    ? 'download_button.eml-fe|aaaaaaaaaaaaaaaa' : d);
  const body = nextBody({ deps });
  const done = run(body, NEXT_URL);
  const out = done[0].body;
  check('rebind: injection still happens', !same(out, body));
  check('rebind: old dep id gone, reported id bound',
    !contains(out, 'download_button.eml-fe|135261ad70258439') &&
    contains(out, 'download_button.eml-fe|aaaaaaaaaaaaaaaa'));
  const panels = get(parse(out), 25);
  const newPanel = panels[panels.length - 1];
  check('rebind: panel template is rebound layout id',
    contains(newPanel, 'on_the_go_controls.eml-fe|') &&
    !contains(newPanel, 'on_the_go_controls.eml-fe|f87c8ecdb154dadd'));
}

// --- get_watch wrapper: Watch {1:{2:player,3:next}} ---
{
  const body = new Uint8Array(fld(1, cat(
    fld(2, fld(1, 'player-dummy')),
    fld(3, [...nextBody()]),
  )));
  const done = run(body, WATCH_URL);
  const out = done[0].body;
  check('get_watch: exactly one $done, body changed',
    done.length === 1 && !same(out, body));
  const next = pathGet(out, [1, 3]);
  check('get_watch: next gained on-the-go panel + menu entry',
    next && contains(next, 'menu_item_on_the_go') &&
    get(parse(next), 25).length === 3);
  check('get_watch: player sibling untouched',
    contains(pathGet(out, [1, 2]), 'player-dummy'));
}

// --- Android native item: paywall command rewritten in place ---
{
  const body = nextBody({ nativeOtg: true, noMetadataVideo: true, deps: [] });
  const done = run(body, NEXT_URL);
  const out = done[0].body;
  check('android native: exactly one $done, body changed',
    done.length === 1 && !same(out, body) && !!parse(out));
  const menu = pathGet(out, [14, 78882851, 2, 66439850]);
  const items = get(parse(menu), 1);
  check('android native: no duplicate menu item', items.length === 3);
  const otg = items[1];
  check('android native: paywall panel id replaced with on-the-go',
    !contains(otg, 'PApremium_upsell') && contains(otg, 'on-the-go'));
  check('android native: get_panel command swapped to local open',
    !contains(otg, 'igkCCA8') &&
    contains(otg, '/youtube/app/on_the_go_menu_trigger_state'));
  const model = pathGet(otg,
    [153515154, 172660663, 1, 168777401, 5, 407694004]);
  check('android native: Premium subtitle removed',
    get(parse(model), 25).length === 0);
  check('android native: panel appended despite missing deps/metadata id',
    get(parse(out), 25).length === 3 &&
    contains(out, 'on_the_go_controls.eml-fe|'));
}

// --- Fail-open: incomplete/mismatched structures are byte-identical ---
const failCases = [
  ['no frameworkUpdates', nextBody({ noFramework: true })],
  ['duplicate frameworkUpdates (777 unknown upstream)',
    nextBody({ duplicateFramework: true })],
  ['metadata video mismatch', nextBody({ metadataVideo: 'aaaaaaaaaaa' })],
  ['already has on-the-go panel',
    nextBody({ panels: [panel('on-the-go')] })],
  ['marker only, no structure',
    new Uint8Array(fld(99, 'menu_item_playback_speed'))],
  ['truncated bytes', nextBody().subarray(0, 40)],
  ['empty body', new Uint8Array(0)],
];
for (const [name, body] of failCases) {
  const done = run(body, NEXT_URL);
  check('fail-open: ' + name,
    done.length === 1 && same(done[0].body, body));
}
{
  const body = nextBody();
  const done = run(body, NEXT_URL, { captionLang: 'zh-Hans', onTheGo: false });
  check('fail-open: onTheGo disabled in $argument',
    done.length === 1 && same(done[0].body, body));
}

console.log(failures ? failures + ' FAILURES' : 'ALL PASS');
process.exit(failures ? 1 : 0);
