# Sirius YouTube Premium

YouTube 去广告 MITM 模块：视频广告、首页赞助商广告、后台播放、画中画。

## 功能

- 视频广告去除、后台播放、画中画（基于 Maasea YouTube Enhance 脚本）
- 首页赞助商广告去除（`streaming_browse` 接口，含整段广告字段）
- Shorts 屏蔽、上传按钮屏蔽（可开关）
- 字幕翻译（外部翻译接口火山→彩云→Google gtx，不依赖 YouTube tlang，不怕 429；captionLang 设为 zh-Hans 后默认显示中文字幕，可手动切换其他字幕轨；无参数平台默认 zh-Hans）
- 评论翻译：点「翻译成中文」后自动转成中文（外部翻译接口，标签已修正）；英文、韩文等无官方按钮的评论自动注入同款按钮（中文评论不注入；韩文注入已真机验证，2027-01-01）。评论翻译不受 captionLang 控制，captionLang=off 时仍翻译
- 隐藏 AI 助手/游戏/商店/竖屏直播、Jump Ahead 精彩跳转解锁、通勤模式 On-the-go（安卓原生外出模式项命令改写到合成面板、去 Premium 副标题，面板渲染待真机验证，结构不符时自动跳过）
- YouTube Music 兼顾：music.youtube.com 解密、歌词翻译（火山→彩云→Google gtx 链，双语追加原文+译文）
- 自动初始画质 autoQuality（默认 1080）：在 initplayback 与分片请求设粘性画质字段顶到目标高度（非粘性偏好只是上限、ABR 仍会选 720p，真机已证）；检测到手动选择（粘性字段为其他高度）即放行并按视频记住、**手动选择后不会被覆盖**；设 off 关闭
- 更优音质 enhancedAudio（默认开）：请求脚本在 ABR 状态设 min/maxAudioQuality=HIGH(30)，向 SABR 请求 256kbps 音频。**待真机验证**：256kbps 格式（itag 141/774）为 Premium 服务端权益，非 Premium 账号服务器可能不下发，此时无效果但不影响播放；设 false 关闭
- QUIC 阻断（googlevideo / youtubei 的 UDP 拒绝，逼走 TCP 才能解密）
- 广告统计/追踪请求拦截

## 参数

| 参数 | 默认 | 说明 |
| --- | --- | --- |
| captionLang | zh-Hans | 字幕翻译语言代码，off 关闭字幕翻译与默认字幕（评论翻译不受此参数控制，off 时仍点翻中文） |
| blockUpload | true | 屏蔽上传按钮 |
| blockImmersive | false | 屏蔽沉浸模式入口 |
| blockShorts | true | 屏蔽 Shorts |
| blockAi | true | 隐藏 AI 助手入口/面板/摘要 |
| blockGames | true | 隐藏游戏卡片 |
| blockStore | true | 隐藏商店/购物卡片与附件 |
| blockVerticalLive | true | 隐藏竖屏直播 |
| jumpAhead | true | 解锁 Jump Ahead 精彩跳转 |
| onTheGo | true | 通勤模式（安卓原生项改写，面板渲染待验证） |
| lyricLang | zh-Hans | Music 歌词翻译语言，off 关闭 |
| autoQuality | 1080 | 自动初始画质高度，off 关闭；粘性顶到目标高度，手动选择可覆盖并按视频记住 |
| enhancedAudio | true | 更优音质：ABR 请求 HIGH 音频（256kbps），服务端权益可能不下发，待真机验证 |

## 安装

各平台模块在 `modules/` 目录，链接格式：
`https://raw.githubusercontent.com/dust-robot/sirius-modules/main/modules/<文件>`

- FlClash：`modules/flclash.module`（Stash 格式，Concord 原生读取；captionLang/lyricLang/autoQuality 为下拉选择，默认简体中文/1080p，无需手填）
- Surge：`modules/surge.sgmodule`
- Shadowrocket：`modules/shadowrocket.module`
- Loon：`modules/loon.lpx`
- Quantumult X：`modules/quantumultx.conf`（片段，粘贴或订阅 rewrite）
- Stash：`modules/stash.stoverride`

使用前需在对应 App 内安装并信任 MITM 证书，并开启 HTTPS 解密。解密范围只包含 YouTube 相关域名。

## 平台语法状态（重要）

- **FlClash**：功能已真机验证（Concord 核心，v0.9.8-pre.1+2，Surge 格式版）。Surge 格式 `#!arguments` 在 Concord 里只有文本/开关两种参数（源码 arguments.rs read_surge），无下拉选择；为让 captionLang 等参数可直接点选，FlClash 版改用 Stash 格式（Concord 原生支持，select 参数渲染为选择器），此格式切换待真机复验。
- **Surge / Shadowrocket**：按 Surge 官方手册 http-response 脚本格式与 Maasea 上游 sgmodule 写法生成，未在 iOS 真机验证。iOS 版 YouTube 接口与安卓可能不同，`streaming_browse` 是否存在需实测。
- **Loon**：按 Loon 官方插件文档与社区插件写法生成；`argument=[{name}]` 传参形式未真机验证。脚本对无法解析的参数回退 captionLang=zh-Hans，中文功能不依赖传参成功；开关类参数可能不生效。Loon 脚本行无 max-size 参数，大响应无体积上限保护（靠脚本零拷贝处理）。
- **Quantumult X**：按社区 rewrite/filter 写法生成；QX 无模块参数，脚本默认 captionLang=zh-Hans（中文开），blockUpload/blockImmersive/blockShorts 用上游默认（true/true/false）。含翻译域名 filter 规则（策略名 `proxy`，自定义策略组需改名）与 ctier 302 重写；QUIC/UDP 阻断无 QX 等价写法未包含；二进制响应体支持未验证，protobuf 改写可能不生效。QX 无 max-size 等价参数，大响应无体积上限保护。
- **Stash**：按 Stash 官方 override 文档生成；含 Clash 式 rules（QUIC 阻断 + 翻译域名，策略名 `Proxy` 须在配置中存在）与 http url-rewrite（含 ctier 302）；captionLang/lyricLang/autoQuality 为 select 选择器（默认简体中文/1080p），其余为 switch。脚本带 max-size 上限。未真机验证。

## 已知限制

- FlClash/Surge/Shadowrocket 脚本 `max-size=4194304`（4MiB）：响应超过上限时脚本不运行、广告可能回归；这是与 Concord BodyPool 内存预算的权衡（`max-size=-1` 会占满预算导致翻译请求失败，真机实证）。Loon/Quantumult X 无 max-size 参数，大响应无此上限保护，脚本靠零拷贝处理控制内存。
- 翻译接口为免费公共接口（火山无 key 接口、彩云 demo token），可能限流或失效；三级回退（火山→彩云→Google gtx）全失败时显示原文。
- 评论注入按钮的 token 结构、字幕 renderer 字段均为 YouTube 内部结构，App 更新后可能失效；失效时 fail-open 显示原文，不影响播放。
- 韩文无官方按钮评论注入已真机验证（2027-01-01，按钮出现且点翻出中文）；俄文等其他语言同理注入，未逐一真机验证。
- 新增屏蔽/跳转/通勤/歌词/自动画质均为 mock 测试通过、安卓真机未验证（字段结构源自 your98k iOS 验证版）；结构不符时 fail-open 不影响播放。自动画质只改初始请求，手动选择始终优先。

## 结构

- `script/youtube.response.js`：合并脚本（Sirius head + Maasea 上游 + 尾部兜底）
- `src/head.js`：Sirius 自写部分源码——首页赞助商去除、字幕外部翻译与默认字幕轨、评论点翻/标签修正/无按钮注入、上游更新通知抑制；合并方式见 `src/README.md`
- `script/youtube.request.js`：请求脚本（自动初始画质，仅 initplayback）
- `src/request.js`：请求脚本源码
- `tools/test-done-race.js`：异步翻译与上游同步报错竞态回归测试（`node tools/test-done-race.js`）
- `tools/test-features.js`：屏蔽/跳转/歌词/自动画质（含手动覆盖）mock 测试
- `tools/generate.py`：由模板生成各平台模块
- `modules/`：生成产物

## 致谢

基于以下项目合并修改：Maasea（YouTube Enhance）、your98k/Rule-Hub（YouTube 去广告增强版，隐藏 AI/游戏/商店/竖屏直播、Jump Ahead、通勤模式、歌词结构与自动画质字段借鉴，群友分享）、DivineEngine、app2smile、VirgilClyne、ddgksf2013、deezertidal。

## 许可

MIT，见 LICENSE。上游脚本版权归原作者。
