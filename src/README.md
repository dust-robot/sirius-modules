# src

`head.js` 是首页赞助商去除部分：拦截 `$done`，只处理
`/youtubei/v1/streaming_browse`，递归定位 sectionListRenderer
（扩展字段 49399797），删除含 pagead/aclk/赞助商 标记的字段，
解析失败原样放行。next 响应中按钮标签 777/1/1/3/40/9/2「翻译成英语」→「翻译成中文」、43/3/5「查看原文（由 Google 翻译）」→「查看原文（由火山翻译）」，精确匹配路径限定替换。无官方按钮评论（缺 40/7、40/9）在 next 中注入 7=1 与 9={action,「翻译成中文」}：token 为 base64url protobuf {1:22,31:{2:commentId,3:{1:正文包装 40/2/3},4:'en',5:回复?1:0,6:session}}，tracking/session 从同响应兄弟按钮复制并持久化供无兄弟页面（回复页）复用；中文主导评论跳过；fail-open。

`script/youtube.response.js` = head.js + Maasea 上游
youtube.response 脚本 + 尾部兜底（Maasea 报错时只做赞助商去除）。
上游：Maasea/sgmodule 的 Script/Youtube。更新上游时重新合并，
保留 head 在最前。

注意：head.js 单独不是完整脚本（末尾打开 try 块包裹上游脚本），
不能单独 node --check；只校验合并后的 script/youtube.response.js。

字幕翻译：sync 脚本把上游注入的 `&tlang=` 改为 `&xlang=` 标记，
head.js 拦截带标记的 timedtext 响应，解析 srv3/json3 字幕，
批量调外部翻译接口（火山→彩云→Google gtx）后写回；
失败原样放行原字幕。YouTube tlang 从机房/机场出口返回 429，
故不使用。脚本超时模块里设 60s，长视频多批次并行翻译。

评论翻译：拦截 comment/perform_comment_action 响应，仅当元数据含 PerformTranslate 时，把 protobuf 路径 777/1/1/3/40/10/1 的英文译文经同一翻译链转中文并重建长度；失败原样放行。next 响应中按钮标签 777/1/1/3/40/9/2「翻译成英语」→「翻译成中文」、43/3/5「查看原文（由 Google 翻译）」→「查看原文（由火山翻译）」，精确匹配路径限定替换。无官方按钮评论（缺 40/7、40/9）在 next 中注入 7=1 与 9={action,「翻译成中文」}：token 为 base64url protobuf {1:22,31:{2:commentId,3:{1:正文包装 40/2/3},4:'en',5:回复?1:0,6:session}}，tracking/session 从同响应兄弟按钮复制并持久化供无兄弟页面（回复页）复用；中文主导评论跳过；fail-open。
