// Mock tests for src/request.js auto quality + manual override.
const fs = require('fs'), vm = require('vm'), path = require('path');
const src = fs.readFileSync(path.join(__dirname, '../src/request.js'), 'utf8');
function varint(v){const o=[];do{let b=v%128;v=Math.floor(v/128);if(v>0)b|=0x80;o.push(b);}while(v>0);return o;}
function vf(n,v){return varint(n*8).concat(varint(v));}
function bf(n,p){return varint(n*8+2).concat(varint(p.length),[...p]);}
function parse(b){const f=[];let p=0;const rv=()=>{let r=0,s=0;while(p<b.length){const x=b[p++];r+=(x&0x7f)*2**s;if(!(x&0x80))return r;s+=7;}};while(p<b.length){const t=rv(),n=Math.floor(t/8),w=t%8;if(w===0)f.push([n,rv()]);else if(w===2){const l=rv();f.push([n,b.subarray(p,p+l)]);p+=l;}else throw new Error('wire');}return f;}
function stateOf(body,num){const st=parse(body).filter(f=>f[0]===num);return Object.fromEntries(parse(st[0][1]));}
let store={}, pass=0, fail=0;
function run(url, body, arg='{"autoQuality":1080}'){
  let done=null;
  const ctx={ $request:{url,method:'POST',bodyBytes:new Uint8Array(body)},
    $argument:arg, $done:r=>{done=r;},
    $persistentStore:{read:k=>store[k]||null,write:(v,k)=>{store[k]=v;return true;}},
    console };
  vm.runInNewContext(src, ctx);
  return done;
}
function check(name, cond){ if(cond){pass++;console.log('PASS',name);}else{fail++;console.log('FAIL',name);} }
// initplayback: auto state 26=1,16=720 -> sticky 1080 set
let body=[...bf(2,[...vf(16,720),...vf(26,1)]),...bf(5,[1,2,3])];
let d=run('https://rr1.googlevideo.com/initplayback?id=vid1', body);
let st=stateOf(d.body,2);
check('init sticky 1080', st[13]===0&&st[14]===2&&st[16]===1080&&st[21]===1080&&st[26]===3&&st[30]===0);
// videoplayback auto ABR 720 (26=1) -> forced back
body=[...bf(1,[...vf(16,720),...vf(21,720),...vf(26,1)])];
d=run('https://rr1.googlevideo.com/videoplayback?id=vid1', body);
st=stateOf(d.body,1);
check('segment ABR forced 1080', st[21]===1080&&st[26]===3);
// manual 720 sticky -> untouched + remembered
body=[...bf(1,[...vf(16,720),...vf(21,720),...vf(26,3)])];
d=run('https://rr1.googlevideo.com/videoplayback?id=vid1', body);
check('manual 720 video untouched, audio high set', !!d.body && stateOf(d.body,1)[21]===720 && stateOf(d.body,1)[24]===30 && stateOf(d.body,1)[25]===30);
body=[...bf(1,[...vf(26,1)])];
d=run('https://rr1.googlevideo.com/videoplayback?id=vid1', body);
check('manual remembered same video (audio only)', !!d.body && stateOf(d.body,1)[21]===undefined && stateOf(d.body,1)[25]===30);
d=run('https://rr1.googlevideo.com/videoplayback?id=vid2', body);
check('new video forced again', !!d.body && stateOf(d.body,1)[21]===1080);
// manual 1080 echo -> no change needed or same height
body=[...bf(1,[...vf(13,0),...vf(14,2),...vf(16,1080),...vf(21,1080),...vf(26,3),...vf(30,0)])];
d=run('https://rr1.googlevideo.com/videoplayback?id=vid3', body);
check('already sticky 1080 + audio high', !!d.body && stateOf(d.body,1)[24]===30);
d=run('https://rr1.googlevideo.com/videoplayback?id=vid3', body, '{"autoQuality":1080,"enhancedAudio":false}');
check('enhancedAudio off no-op', !d.body);
// off
d=run('https://rr1.googlevideo.com/initplayback?id=vid4',
  [...bf(2,[...vf(26,1)])], '{"autoQuality":0,"enhancedAudio":false}');
check('both off untouched', !d.body);
d=run('https://rr1.googlevideo.com/initplayback?id=vid4',
  [...bf(2,[...vf(26,1)])], '{"autoQuality":0}');
check('autoQuality off, enhanced audio still set', !!d.body && stateOf(d.body,2)[24]===30 && stateOf(d.body,2)[25]===30 && stateOf(d.body,2)[21]===undefined);
// garbage fail-open
d=run('https://rr1.googlevideo.com/videoplayback?id=vid5', [0xff,0xff]);
check('garbage fail-open', d && !d.body);
console.log(pass+' PASS '+fail+' FAIL');
process.exit(fail?1:0);
