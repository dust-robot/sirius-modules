#!/usr/bin/env python3
"""Generate per-platform MITM modules from one template.

Edit OWNER/REPO below after creating the GitHub repo, then re-run:
    python3 tools/generate.py
"""
from pathlib import Path

OWNER = 'dust-robot'
REPO = 'sirius-modules'
SCRIPT_URL = f"https://raw.githubusercontent.com/{OWNER}/{REPO}/main/script/youtube.response.js"
PATTERN = r"^https:\/\/(youtubei\.googleapis\.com\/youtubei\/v1\/(browse|streaming_browse|next|player|search|reel\/reel_watch_sequence|guide|account\/get_setting|get_watch|comment\/perform_comment_action)|(www|s)\.youtube\.com\/api\/timedtext)(\?(.*))?$"
HOSTS = "-redirector*.googlevideo.com,*.googlevideo.com,www.youtube.com,s.youtube.com,youtubei.googleapis.com"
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
]
ARG_JSON = 'argument="{"captionLang":"{{{captionLang}}}","blockUpload":{{{blockUpload}}},"blockImmersive":{{{blockImmersive}}},"blockShorts":{{{blockShorts}}}}"'

OUT = Path(__file__).resolve().parent.parent / "modules"
OUT.mkdir(exist_ok=True)

def surge_like() -> str:
    """Surge .sgmodule / Shadowrocket .module / FlClash .module share this shape."""
    lines = [
        "#!name=Sirius YouTube Premium",
        "#!desc=Youtube Ad Full blocker with PIP player",
        "#!arguments=captionLang:off, blockUpload:true, blockImmersive:false, blockShorts:true",
        "",
        "[Rule]", *RULES, "",
        "[Url Rewrite]", *REWRITES, "",
        "[Script]",
        f"youtube.response = type=http-response,pattern={PATTERN},requires-body=1,max-size=4194304,binary-body-mode=1,timeout=60,script-path={SCRIPT_URL},{ARG_JSON}",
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
        "",
        "[Argument]",
        "captionLang = input,off,tag=字幕翻译语言",
        "blockUpload = switch,true,tag=屏蔽上传按钮",
        "blockImmersive = switch,false,tag=屏蔽沉浸模式入口",
        "blockShorts = switch,true,tag=屏蔽Shorts",
        "",
        "[Rule]", *RULES, "",
        "[Rewrite]", *REWRITES, "",
        "[Script]",
        f"http-response {PATTERN} script-path={SCRIPT_URL}, requires-body=true, binary-body-mode=true, timeout=60, tag=youtube.response, argument=[{{captionLang}},{{blockUpload}},{{blockImmersive}},{{blockShorts}}]",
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
        "",
        "[rewrite_local]",
        *[r.replace(" _ reject-200", " url reject-200") for r in REWRITES[:4]],
        ctier,
        f"{PATTERN} url script-response-body {SCRIPT_URL}",
        "",
        "[mitm]",
        f"hostname = {HOSTS}",
        "",
    ]
    return "\n".join(lines)

def stash() -> str:
    # Stash override (Clash-like rules + http url-rewrite per stash.wiki).
    # Policy name "Proxy" must exist in the user's profile; rename if not.
    # captionLang baked to zh-Hans (edit argument to change/disable).
    # Unverified on device.
    lines = [
        "name: 'Sirius YouTube Premium'",
        "desc: 'Youtube Ad Full blocker with PIP player'",
        "rules:",
        "  - 'AND,((DOMAIN-SUFFIX,googlevideo.com),(NETWORK,UDP)),REJECT'",
        "  - 'AND,((DOMAIN,youtubei.googleapis.com),(NETWORK,UDP)),REJECT'",
        "  - 'DOMAIN,api.interpreter.caiyunai.com,Proxy'",
        "  - 'DOMAIN,translate.volcengine.com,Proxy'",
        "http:",
        "  url-rewrite:",
        *[f"    - '{r.replace(' _ reject-200', ' - reject-200')}'" for r in REWRITES[:4]],
        f"    - '{REWRITES[4]}'",  # already "pattern replacement 302"
        "  mitm:",
        "    - '-redirector*.googlevideo.com'",
        "    - '*.googlevideo.com'",
        "    - 'www.youtube.com'",
        "    - 's.youtube.com'",
        "    - 'youtubei.googleapis.com'",
        "  script:",
        f"    - match: '{PATTERN}'",
        "      name: youtube.response",
        "      type: response",
        "      require-body: true",
        "      binary-mode: true",
        "      timeout: 60",
        "      argument: '{\"captionLang\":\"zh-Hans\",\"blockUpload\":true,\"blockImmersive\":false,\"blockShorts\":true}'",
        "script-providers:",
        "  youtube.response:",
        f"    url: {SCRIPT_URL}",
        "    interval: 86400",
        "",
    ]
    return "\n".join(lines)

FILES = {
    "surge.sgmodule": surge_like,
    "shadowrocket.module": surge_like,
    "flclash.module": surge_like,
    "loon.lpx": loon,
    "quantumultx.conf": quantumultx,
    "stash.stoverride": stash,
}

if __name__ == "__main__":
    for name, fn in FILES.items():
        (OUT / name).write_text(fn(), encoding="utf-8")
        print("wrote", name)
