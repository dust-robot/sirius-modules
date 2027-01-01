# Sirius YouTube Premium

YouTube 去广告 MITM 模块：视频广告、首页赞助商广告、后台播放、画中画。

## 功能

- 视频广告去除、后台播放、画中画（基于 Maasea YouTube Enhance 脚本）
- 首页赞助商广告去除（`streaming_browse` 接口，含整段广告字段）
- Shorts 屏蔽、上传按钮屏蔽（可开关）
- 字幕翻译（外部翻译接口火山→彩云→Google gtx，不依赖 YouTube tlang，不怕 429；captionLang 设为 zh-Hans 后默认显示中文字幕，可手动切换其他字幕轨；无参数平台默认 zh-Hans）
- 评论翻译：点「翻译成中文」后自动转成中文（外部翻译接口，标签已修正）；英文等无官方按钮的评论自动注入同款按钮（中文评论不注入）
- QUIC 阻断（googlevideo / youtubei 的 UDP 拒绝，逼走 TCP 才能解密）
- 广告统计/追踪请求拦截

## 参数

| 参数 | 默认 | 说明 |
| --- | --- | --- |
| captionLang | off | 字幕翻译语言代码，off 关闭 |
| blockUpload | true | 屏蔽上传按钮 |
| blockImmersive | false | 屏蔽沉浸模式入口 |
| blockShorts | true | 屏蔽 Shorts |

## 安装

各平台模块在 `modules/` 目录，链接格式：
`https://raw.githubusercontent.com/dust-robot/sirius-modules/main/modules/<文件>`

- FlClash：`modules/flclash.module`（已真机验证，2027-01-01）
- Surge：`modules/surge.sgmodule`
- Shadowrocket：`modules/shadowrocket.module`
- Loon：`modules/loon.lpx`
- Quantumult X：`modules/quantumultx.conf`（片段，粘贴或订阅 rewrite）
- Stash：`modules/stash.stoverride`

使用前需在对应 App 内安装并信任 MITM 证书，并开启 HTTPS 解密。解密范围只包含 YouTube 相关域名。

## 平台语法状态（重要）

- **FlClash**：已真机验证（Concord 核心，v0.9.8-pre.1+2）。
- **Surge / Shadowrocket**：按 Surge 官方手册 http-response 脚本格式与 Maasea 上游 sgmodule 写法生成，未在 iOS 真机验证。iOS 版 YouTube 接口与安卓可能不同，`streaming_browse` 是否存在需实测。
- **Loon**：按 Loon 官方插件文档与社区插件写法生成；`argument=[{name}]` 传参形式未真机验证。脚本对无法解析的参数回退 captionLang=zh-Hans，中文功能不依赖传参成功；开关类参数可能不生效。
- **Quantumult X**：按社区 rewrite/filter 写法生成；QX 无模块参数，脚本默认 captionLang=zh-Hans（中文开），blockUpload/blockImmersive/blockShorts 用上游默认（true/true/false）。含翻译域名 filter 规则（策略名 `proxy`，自定义策略组需改名）与 ctier 302 重写；QUIC/UDP 阻断无 QX 等价写法未包含；二进制响应体支持未验证，protobuf 改写可能不生效。
- **Stash**：按 Stash 官方 override 文档生成；含 Clash 式 rules（QUIC 阻断 + 翻译域名，策略名 `Proxy` 须在配置中存在）与 http url-rewrite（含 ctier 302）；captionLang 写死 zh-Hans（改 argument 可关）。未真机验证。

## 已知限制

- 脚本 `max-size=4194304`（4MiB）：响应超过上限时脚本不运行、广告可能回归；这是与 Concord BodyPool 内存预算的权衡（`max-size=-1` 会占满预算导致翻译请求失败，真机实证）。
- 翻译接口为免费公共接口（火山无 key 接口、彩云 demo token），可能限流或失效；三级回退（火山→彩云→Google gtx）全失败时显示原文。
- 评论注入按钮的 token 结构、字幕 renderer 字段均为 YouTube 内部结构，App 更新后可能失效；失效时 fail-open 显示原文，不影响播放。
- 韩/俄等非英文无官方按钮评论也会注入按钮，未真机验证。

## 结构

- `script/youtube.response.js`：合并脚本（Maasea 上游 + 首页赞助商去除）
- `src/head.js`：赞助商去除部分源码；合并方式见 `src/README.md`
- `tools/generate.py`：由模板生成各平台模块
- `modules/`：生成产物

## 致谢

基于以下项目合并修改：Maasea（YouTube Enhance）、DivineEngine、app2smile、VirgilClyne、ddgksf2013、deezertidal。

## 许可

MIT，见 LICENSE。上游脚本版权归原作者。
