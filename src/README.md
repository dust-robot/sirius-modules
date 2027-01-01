# src

`head.js` 是 Sirius 自写部分，在合并脚本中位于 Maasea 上游之前，
拦截 `$done` 并处理：首页赞助商去除、字幕外部翻译、默认字幕轨、
评论点翻/标签修正/无按钮注入、上游「脚本需要更新」通知抑制。
所有路径 fail-open；异步翻译与上游同步报错竞态由 `__asyncPending`
+ `__doneOnce` 保证每响应恰好一次 `$done`
（回归测试 `tools/test-done-race.js`）。

`script/youtube.response.js` = head.js + Maasea 上游
youtube.response 脚本 + 尾部兜底（Maasea 报错时只做赞助商去除）。
上游：Maasea/sgmodule 的 Script/Youtube。更新上游时重新合并，
保留 head 在最前。

注意：head.js 单独不是完整脚本（末尾打开 try 块包裹上游脚本），
不能单独 node --check；只校验合并后的 script/youtube.response.js。

## 首页赞助商去除

拦截 `/youtubei/v1/streaming_browse`，递归定位 sectionListRenderer
（扩展字段 49399797），删除含 pagead/aclk/赞助商 标记的字段，
解析失败原样放行。

## 字幕翻译与默认字幕

sync 脚本把上游注入的 `&tlang=` 改为 `&xlang=` 标记，并把上游
captionLang 默认 off 改为 zh-Hans（无参数平台如 QX 默认中文，
显式传参含 off 仍生效）；sync 另 assert $argument/参数名/端点
关键字防上游结构漂移。head.js 拦截带标记的 timedtext 响应，
解析 srv3/json3 字幕，批量调外部翻译接口
（火山→彩云→Google gtx）后写回；超长行先按句/空格拆
≤1000 字符段再翻译拼回；单请求超时 12s、守卫 45s
（脚本上限 60s），超时/失败 fail-open 原字幕。YouTube tlang
从机房/机场出口返回 429，故不使用。脚本超时模块里设 60s，
长视频多批次并行翻译。

默认字幕：head.js 后处理 player/get_watch 响应，补 renderer 级
defaultCaptionTrackIndex（field 6）与 audioTrack visibility=2（ON），
指向 captionLang 轨道（@Enhance 或原生）；不设 forced、不删轨道，
用户可手动切换。captionLang=off 时不改。

## 评论翻译

拦截 comment/perform_comment_action 响应，仅当元数据含
PerformTranslate 时，把 protobuf 路径 777/1/1/3/40/10/1 的英文
译文经同一翻译链转中文并重建长度；失败原样放行。评论翻译不受
captionLang 控制，captionLang=off 时仍点翻中文。

next 响应中按钮标签 777/1/1/3/40/9/2「翻译成英语」→「翻译成中文」、
43/3/5「查看原文（由 Google 翻译）」→「查看原文」，精确匹配
路径限定替换。无官方按钮评论（缺 40/7、40/9）在 next 中注入
7=1 与 9={action,「翻译成中文」}：token 为 base64url protobuf
{1:22,31:{2:commentId,3:{1:正文包装 40/2/3},4:'en',5:回复?1:0,
6:session}}，tracking/session 从同响应兄弟按钮复制并持久化供
无兄弟页面（回复页）复用；中文主导评论跳过；fail-open。
英文、韩文注入均已真机验证（2027-01-01）。

## 内存纪律

2027-01-01 get_watch OOM 教训：protobuf 处理必须零拷贝
（subarray 视图 + Uint8Array 编码），禁止把 body 转成普通 JS
数字数组（QuickJS 里约 10 倍体积，2.5MB get_watch 曾涨 127MB
堆被杀，连带去广告/后台失效）。大响应只做字节探针/定向查找：
默认字幕按扩展标签字节定位 renderer、只重建祖先链；赞助商去除
先探标记、只下钻含 section 标签的字段；标签修正字节探针不全量
解码。任何后处理失败原样返回上游结果，字幕优化不得拖垮播放。
Loon/QX/Stash 脚本无 max-size 参数，大响应无体积上限保护，
更依赖此纪律。
