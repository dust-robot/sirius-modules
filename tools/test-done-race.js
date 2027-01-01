#!/usr/bin/env node
// Regression test: async translation vs upstream sync throw must end the
// response with exactly one $done. Simulates combined script layout
// (head.js + upstream stub that throws + sync tail fallback) in a vm.
// Run: node tools/test-done-race.js
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const head = fs.readFileSync(path.join(__dirname, '..', 'src', 'head.js'), 'utf8');
const tail = '\n} catch (e) {\n  globalThis.__ytCombinedFallback(e);\n}\n';
const upstreamThrow = "throw new Error('upstream boom');\n";
const combined = head.replace(/\s+$/, '') + '\n' + upstreamThrow + tail;

let failures = 0;
function check(name, cond) {
  console.log((cond ? 'PASS' : 'FAIL') + ' ' + name);
  if (!cond) failures++;
}

// Minimal protobuf encoder for the comment sample.
function varint(n) {
  const out = [];
  do { let b = n % 128; n = Math.floor(n / 128); if (n) b |= 0x80; out.push(b); } while (n);
  return out;
}
function field(num, payload) { // wire type 2
  return [...varint(num * 8 + 2), ...varint(payload.length), ...payload];
}
function nest(nums, leafBytes) {
  let cur = leafBytes;
  for (let i = nums.length - 1; i >= 0; i--) cur = field(nums[i], cur);
  return cur;
}
const enc = new TextEncoder();
function commentBody() {
  const marker = field(1, [...enc.encode('PerformTranslate_rid')]);
  const run = nest([777, 1, 1, 3, 40, 10, 1], [...enc.encode('Hello world')]);
  return new Uint8Array([...marker, ...run]);
}

function runScenario(opts) {
  const doneCalls = [];
  const httpCallbacks = [];
  const sandbox = {
    console,
    setTimeout, clearTimeout,
    TextEncoder, TextDecoder,
    $done: (r) => doneCalls.push(r),
    $request: { url: opts.url },
    $response: opts.response,
    $argument: { captionLang: 'zh-Hans' },
    $notification: { post() {} },
    $persistentStore: { read: () => null, write() {} },
    $httpClient: {
      post(req, cb) { httpCallbacks.push({ req, cb }); },
      get(req, cb) { httpCallbacks.push({ req, cb }); },
    },
  };
  vm.createContext(sandbox);
  vm.runInContext(combined, sandbox, { filename: 'combined.js' });
  return { doneCalls, httpCallbacks };
}
function volcSuccess(cb, text) {
  cb(null, { status: 200 },
     JSON.stringify({ translation: text, base_resp: { status_code: 0 } }));
}

// A: timedtext translation pending while upstream throws sync.
// Fallback must stand down; translation ends response exactly once.
{
  const { doneCalls, httpCallbacks } = runScenario({
    url: 'https://www.youtube.com/api/timedtext?lang=en&xlang=zh-Hans',
    response: { body: '<timedtext format="3"><body><p t="0" d="1000">Hello world</p></body></timedtext>' },
  });
  check('A timedtext: no $done while translation pending', doneCalls.length === 0);
  check('A timedtext: translation request issued', httpCallbacks.length === 1);
  volcSuccess(httpCallbacks[0].cb, '你好世界');
  check('A timedtext: exactly one $done', doneCalls.length === 1);
  check('A timedtext: body translated',
        doneCalls.length === 1 && String(doneCalls[0].body).includes('你好世界'));
}

// B: timedtext early return (unparseable body) + upstream throw -> one $done.
{
  const { doneCalls } = runScenario({
    url: 'https://www.youtube.com/api/timedtext?lang=en&xlang=zh-Hans',
    response: { body: 'not captions' },
  });
  check('B timedtext early-return: exactly one $done', doneCalls.length === 1);
}

// C: comment early return (no PerformTranslate marker) + upstream throw.
{
  const { doneCalls } = runScenario({
    url: 'https://youtubei.googleapis.com/youtubei/v1/comment/perform_comment_action',
    response: { bodyBytes: new Uint8Array(field(1, [...enc.encode('Like_rid')])) },
  });
  check('C comment early-return: exactly one $done', doneCalls.length === 1);
}

// D: comment translation pending while upstream throws sync.
{
  const { doneCalls, httpCallbacks } = runScenario({
    url: 'https://youtubei.googleapis.com/youtubei/v1/comment/perform_comment_action',
    response: { bodyBytes: commentBody() },
  });
  check('D comment: no $done while translation pending', doneCalls.length === 0);
  check('D comment: translation request issued', httpCallbacks.length === 1);
  volcSuccess(httpCallbacks[0].cb, '你好世界');
  check('D comment: exactly one $done', doneCalls.length === 1);
  const bodyText = doneCalls.length === 1 && doneCalls[0].body
    ? new TextDecoder().decode(doneCalls[0].body) : '';
  check('D comment: body translated', bodyText.includes('你好世界'));
}

console.log(failures ? failures + ' failure(s)' : 'all pass');
process.exit(failures ? 1 : 0);
