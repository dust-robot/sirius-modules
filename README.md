# Sirius YouTube Premium

YouTube 去广告 MITM 模块：视频广告、首页赞助商广告、后台播放、画中画。

## 功能

- 视频广告去除、后台播放、画中画（基于 Maasea YouTube Enhance 脚本）
- 首页赞助商广告去除（`streaming_browse` 接口，含整段广告字段）
- Shorts 屏蔽、上传按钮屏蔽（可开关）
- 字幕翻译（可选，默认关；外部翻译接口，不依赖 YouTube tlang，不怕 429）
- 评论翻译：点官方「翻译成英语」后自动转成中文（外部翻译接口）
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

> 发布前先把 `tools/generate.py` 里的 `dust-robot`/`sirius-modules` 改成你的 GitHub 用户名和仓库名，重新运行生成，再推送。模块里的脚本地址目前是占位符。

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
- **Loon**：按 Loon 官方插件文档与社区插件写法生成；`argument=[{name}]` 传参形式未真机验证，脚本收到参数的格式可能需适配。
- **Quantumult X**：按社区 rewrite 写法生成；QX 无模块参数，默认值已写死；二进制响应体（binary body）支持未验证，protobuf 改写可能不生效。
- **Stash**：按 Stash 官方 override 文档生成；URL Rewrite 与 QUIC 阻断规则未包含（Stash 写法不同），只含 MITM + 脚本，未真机验证。

## 结构

- `script/youtube.response.js`：合并脚本（Maasea 上游 + 首页赞助商去除）
- `src/head.js`：赞助商去除部分源码；合并方式见 `src/README.md`
- `tools/generate.py`：由模板生成各平台模块
- `modules/`：生成产物

## 致谢

基于以下项目合并修改：Maasea（YouTube Enhance）、DivineEngine、app2smile、VirgilClyne、ddgksf2013、deezertidal。

## 许可

MIT，见 LICENSE。上游脚本版权归原作者。
