#!/usr/bin/env python3
"""Generate per-platform MITM modules from one template.

Edit OWNER/REPO below after creating the GitHub repo, then re-run:
    python3 tools/generate.py
"""
from pathlib import Path

OWNER = 'dust-robot'
REPO = 'sirius-modules'
SCRIPT_URL = f"https://raw.githubusercontent.com/{OWNER}/{REPO}/main/script/youtube.response.js"
REQUEST_URL = f"https://raw.githubusercontent.com/{OWNER}/{REPO}/main/script/youtube.request.js"
ICON_URL = f"https://raw.githubusercontent.com/{OWNER}/{REPO}/main/assets/icon.svg"
VERSION = '1.0.1'
REQUEST_PATTERN = r"^https:\/\/[\w-]+\.googlevideo\.com\/(initplayback|videoplayback)(\?(.*))?$"
PATTERN = r"^https:\/\/(youtubei\.googleapis\.com\/youtubei\/v1\/(browse|streaming_browse|next|player|search|reel\/reel_watch_sequence|guide|account\/get_setting|get_watch|get_panel|comment\/perform_comment_action)|(www|s|music)\.youtube\.com\/api\/timedtext)(\?(.*))?$"
HOSTS = "-redirector*.googlevideo.com,*.googlevideo.com,www.youtube.com,s.youtube.com,music.youtube.com,youtubei.googleapis.com"
REWRITES = [
    r"^https?:\/\/[\w-]+\.googlevideo\.com\/(?!(dclk_video_ads|videoplayback\?)).+&oad _ reject-200",
    r"^https?:\/\/(www|s)\.youtube\.com\/api\/stats\/ads _ reject-200",
    r"^https?:\/\/(www|s)\.youtube\.com\/(pagead|ptracking) _ reject-200",
    r"^https?:\/\/s\.youtube\.com\/api\/stats\/qoe\?adcontext _ reject-200",
    r"(^https?:\/\/[\w-]+\.googlevideo\.com\/(?!dclk_video_ads).+?)&ctier=L(&.+?),ctier,(.+) $1$2$3 302",
]
RULES = [
    "AND,((DOMAIN-SUFFIX,googlevideo.com), (PROTOCOL,UDP)),REJECT",
    "AND,((DOMAIN,youtubei.googleapis.com), (PROTOCOL,UDP)),REJECT",
    "DOMAIN,api.interpreter.caiyunai.com,Proxy",
    "DOMAIN,translate.volcengine.com,Proxy",
    # Human lyric sources are domestic services: direct avoids
    # geo/anti-bot trouble on foreign proxy exits.
    "DOMAIN,music.163.com,DIRECT",
    "DOMAIN,c.y.qq.com,DIRECT",
    "DOMAIN,u.y.qq.com,DIRECT",
]
ARG_JSON = 'argument="{"captionLang":"{{{captionLang}}}","blockUpload":{{{blockUpload}}},"blockImmersive":{{{blockImmersive}}},"blockShorts":{{{blockShorts}}},"blockAi":{{{blockAi}}},"blockGames":{{{blockGames}}},"blockStore":{{{blockStore}}},"blockVerticalLive":{{{blockVerticalLive}}},"jumpAhead":{{{jumpAhead}}},"lyricLang":"{{{lyricLang}}}","autoQuality":{{{autoQuality}}}"'
REQ_ARG_JSON = 'argument="{"autoQuality":{{{autoQuality}}}"'

OUT = Path(__file__).resolve().parent.parent / "modules"
OUT.mkdir(exist_ok=True)

def surge_like() -> str:
    """Surge .sgmodule / Shadowrocket .module / FlClash .module share this shape."""
    lines = [
        "#!name=Sirius YouTube Premium",
        "#!desc=Youtube Ad Full blocker with PIP player",
        f"#!icon={ICON_URL}",
        "#!arguments=captionLang:zh-Hans, blockUpload:true, blockImmersive:true, blockShorts:true, blockAi:true, blockGames:true, blockStore:true, blockVerticalLive:true, jumpAhead:true, lyricLang:zh-Hans, autoQuality:1080",
        "",
        "[Rule]", *RULES, "",
        "[Url Rewrite]", *REWRITES, "",
        "[Script]",
        f"youtube.response = type=http-response,pattern={PATTERN},requires-body=1,max-size=8388608,binary-body-mode=1,timeout=60,script-path={SCRIPT_URL},{ARG_JSON}",
        f"youtube.request = type=http-request,pattern={REQUEST_PATTERN},requires-body=1,max-size=1048576,binary-body-mode=1,timeout=10,script-path={REQUEST_URL},{REQ_ARG_JSON}",
        "",
        "[MITM]",
        f"hostname = %APPEND% {HOSTS}",
        "",
    ]
    return "\n".join(lines)

def loon() -> str:
    # Loon .lpx: [Argument] switches, script line starts with type, argument=[{name}]
    # NOTE: argument passing form unverified on device; see README.
    lines = [
        "#!name=Sirius YouTube Premium",
        "#!desc=Youtube Ad Full blocker with PIP player",
        f"#!icon={ICON_URL}",
        "",
        "[Argument]",
        "captionLang = select,zh-Hans,zh-Hant,en,ja,ko,off,tag=字幕翻译语言",
        "blockUpload = switch,true,tag=屏蔽上传按钮",
        "blockImmersive = switch,true,tag=屏蔽沉浸模式入口",
        "blockShorts = switch,true,tag=屏蔽Shorts",
        "blockAi = switch,true,tag=隐藏AI助手",
        "blockGames = switch,true,tag=隐藏游戏",
        "blockStore = switch,true,tag=隐藏商店",
        "blockVerticalLive = switch,true,tag=隐藏竖屏直播",
        "jumpAhead = switch,true,tag=精彩跳转",
        "lyricLang = select,zh-Hans,zh-Hant,en,ja,ko,off,tag=歌词翻译语言",
        "autoQuality = select,1080,720,480,1440,2160,0,type=number,tag=自动初始画质(0关闭)",
        "",
        "[Rule]", *RULES, "",
        "[Rewrite]", *REWRITES, "",
        "[Script]",
        f"http-response {PATTERN} script-path={SCRIPT_URL}, requires-body=true, binary-body-mode=true, timeout=60, tag=youtube.response, argument=[{{captionLang}},{{blockUpload}},{{blockImmersive}},{{blockShorts}},{{blockAi}},{{blockGames}},{{blockStore}},{{blockVerticalLive}},{{jumpAhead}},{{lyricLang}},{{autoQuality}}]",
        "",
        f"http-request {REQUEST_PATTERN} script-path={REQUEST_URL}, requires-body=true, binary-body-mode=true, timeout=10, tag=youtube.request, argument=[{{autoQuality}}]",
        "",
        "[Mitm]",
        f"hostname = {HOSTS}",
        "",
    ]
    return "\n".join(lines)

def quantumultx() -> str:
    # QX has no module arguments: script defaults apply, and the sync
    # script patches upstream captionLang default to zh-Hans, so Chinese
    # captions/comments work with no argument. blockUpload=true,
    # blockImmersive=true, blockShorts=false are upstream defaults.
    # Binary body support unverified on device.
    # filter_local policy name "proxy" is QX's built-in proxy policy;
    # rename if your config uses a custom policy group. QUIC/UDP reject
    # has no QX filter equivalent here (host rules are TCP-oriented).
    _pat, _, _repl = REWRITES[4].rpartition(" ")
    ctier = f"{_pat.rsplit(' ', 1)[0]} url 302 {_pat.rsplit(' ', 1)[1]}"
    lines = [
        "# Sirius YouTube Premium (Quantumult X snippet)",
        "# Paste sections into your QX config, or subscribe as rewrite.",
        "# No arguments: captionLang defaults to zh-Hans in the script.",
        "[filter_local]",
        "host, api.interpreter.caiyunai.com, proxy",
        "host, translate.volcengine.com, proxy",
        "host, music.163.com, direct",
        "host, c.y.qq.com, direct",
        "host, u.y.qq.com, direct",
        "",
        "[rewrite_local]",
        *[r.replace(" _ reject-200", " url reject-200") for r in REWRITES[:4]],
        ctier,
        f"{PATTERN} url script-response-body {SCRIPT_URL}",
        f"{REQUEST_PATTERN} url script-request-body {REQUEST_URL}",
        "",
        "[mitm]",
        f"hostname = {HOSTS}",
        "",
    ]
    return "\n".join(lines)

def _stash_arguments() -> list:
    # Stash/FlClash(Concord) select+switch argument definitions.
    # Surge-format #!arguments has no select kind in Concord
    # (arguments.rs read_surge: text/switch only), so the FlClash
    # variant uses this Stash shape, which Concord reads natively
    # (stash/mod.rs read_arguments) and FlClash renders as pickers.
    lang = [("zh-Hans", "简体中文"), ("zh-Hant", "繁體中文"),
            ("en", "英语"), ("ja", "日语"), ("ko", "韩语"),
            ("off", "关闭")]
    lines = ["arguments-version: 1", "arguments:"]
    for name, title in [("captionLang", "字幕翻译语言"),
                        ("lyricLang", "歌词翻译语言")]:
        lines += [f"  {name}:", "    type: select",
                  f"    title: {title}", "    default: zh-Hans",
                  "    options:"]
        lines += [f"      - {{value: {v}, label: {l}}}" for v, l in lang]
    for name, title, default in [
            ("blockUpload", "屏蔽上传按钮", "true"),
            ("blockImmersive", "屏蔽沉浸模式入口", "true"),
            ("blockShorts", "屏蔽Shorts", "true"),
            ("blockAi", "隐藏AI助手", "true"),
            ("blockGames", "隐藏游戏", "true"),
            ("blockStore", "隐藏商店", "true"),
            ("blockVerticalLive", "隐藏竖屏直播", "true"),
            ("jumpAhead", "精彩跳转", "true")]:
        lines += [f"  {name}:", "    type: switch",
                  f"    title: {title}", f"    default: {default}"]
    lines += ["  autoQuality:", "    type: select",
              "    title: 自动初始画质", "    default: 1080",
              "    options:"]
    lines += [f"      - {{value: {v}, label: '{l}'}}" for v, l in
              [(1080, "1080p"), (720, "720p"), (480, "480p"),
               (1440, "1440p"), (2160, "2160p"), (0, "关闭")]]
    return lines

def stash() -> str:
    # Stash override; also the FlClash variant (Concord reads Stash
    # modules natively, and only Loon/Stash argument kinds include
    # select, so FlClash gets pickers instead of free text).
    # Policy name "Proxy" must exist in the user's profile.
    arg = ('{\"captionLang\":${args.captionLang|json},'
           '\"blockUpload\":${args.blockUpload|json},'
           '\"blockImmersive\":${args.blockImmersive|json},'
           '\"blockShorts\":${args.blockShorts|json},'
           '\"blockAi\":${args.blockAi|json},'
           '\"blockGames\":${args.blockGames|json},'
           '\"blockStore\":${args.blockStore|json},'
           '\"blockVerticalLive\":${args.blockVerticalLive|json},'
           '\"jumpAhead\":${args.jumpAhead|json},'
           '\"lyricLang\":${args.lyricLang|json},'
           '\"autoQuality\":${args.autoQuality|json}}')
    lines = [
        "name: 'Sirius YouTube Premium'",
        "desc: 'Youtube Ad Full blocker with PIP player'",
        f"icon: '{ICON_URL}'",
        f"version: '{VERSION}'",
        "author: 'dust-robot'",
        *_stash_arguments(),
        "rules:",
        "  - 'AND,((DOMAIN-SUFFIX,googlevideo.com),(NETWORK,UDP)),REJECT'",
        "  - 'AND,((DOMAIN,youtubei.googleapis.com),(NETWORK,UDP)),REJECT'",
        "  - 'DOMAIN,api.interpreter.caiyunai.com,Proxy'",
        "  - 'DOMAIN,translate.volcengine.com,Proxy'",
        "  - 'DOMAIN,music.163.com,DIRECT'",
        "  - 'DOMAIN,c.y.qq.com,DIRECT'",
        "  - 'DOMAIN,u.y.qq.com,DIRECT'",
        "http:",
        "  url-rewrite:",
        *[f"    - '{r.replace(' _ reject-200', ' - reject-200')}'" for r in REWRITES[:4]],
        f"    - '{REWRITES[4]}'",
        "  mitm:",
        "    - '-redirector*.googlevideo.com'",
        "    - '*.googlevideo.com'",
        "    - 'www.youtube.com'",
        "    - 's.youtube.com'",
        "    - 'music.youtube.com'",
        "    - 'youtubei.googleapis.com'",
        "  script:",
        f"    - match: '{PATTERN}'",
        "      name: youtube.response",
        "      type: response",
        "      require-body: true",
        "      binary-mode: true",
        "      max-size: 8388608",
        "      timeout: 60",
        f"      argument: '{arg}'",
        f"    - match: '{REQUEST_PATTERN}'",
        "      name: youtube.request",
        "      type: request",
        "      require-body: true",
        "      binary-mode: true",
        "      max-size: 1048576",
        "      timeout: 10",
        "      argument: '{\"autoQuality\":${args.autoQuality|json}}'",
        "script-providers:",
        "  youtube.response:",
        f"    url: {SCRIPT_URL}",
        "    interval: 86400",
        "  youtube.request:",
        f"    url: {REQUEST_URL}",
        "    interval: 86400",
        "",
    ]
    return "\n".join(lines)

FILES = {
    "surge.sgmodule": surge_like,
    "shadowrocket.module": surge_like,
    "flclash.module": stash,
    "loon.lpx": loon,
    "quantumultx.conf": quantumultx,
    "stash.stoverride": stash,
}

if __name__ == "__main__":
    for name, fn in FILES.items():
        (OUT / name).write_text(fn(), encoding="utf-8")
        print("wrote", name)
