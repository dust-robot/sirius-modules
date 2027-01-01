#!/usr/bin/env python3
"""Sync Maasea upstream into script/youtube.response.js (head + upstream + tail)."""
import hashlib, pathlib, sys, urllib.request
ROOT = pathlib.Path(__file__).resolve().parent.parent
UPSTREAM = "https://raw.githubusercontent.com/Maasea/sgmodule/master/Script/Youtube/youtube.response.js"
head = (ROOT / "src/head.js").read_text()
tail = "\n} catch (e) {\n  globalThis.__ytCombinedFallback(e);\n}\n"
# head.js ends inside try { ... upstream goes here ... } catch
req = urllib.request.Request(UPSTREAM, headers={"User-Agent": "sirius-modules-sync"})
upstream = urllib.request.urlopen(req, timeout=60).read().decode()
assert "captionLang" in upstream and len(upstream) > 50000, "upstream looks wrong"
# Sirius: external-API subtitle translation. Patch Maasea's &tlang= injection
# to &xlang= marker; head.js intercepts timedtext and translates itself.
# YouTube tlang returns 429 abuse page from datacenter/airport exits.
assert upstream.count("&tlang=") == 1, "upstream tlang injection changed; review head.js"
upstream = upstream.replace("&tlang=", "&xlang=")
# Sirius: platforms without module arguments (Quantumult X) must still
# get Chinese captions; modules passing captionLang explicitly (incl.
# off) override this default via $argument.
assert upstream.count('captionLang:"off"') == 1, "upstream captionLang default changed; review"
upstream = upstream.replace('captionLang:"off"', 'captionLang:"zh-Hans"')
# Guard the contract head.js relies on: $argument params, argument names,
# and endpoint keywords in upstream dispatch.
for token in ("$argument", "blockShorts", "blockUpload", "blockImmersive",
              "browse", "player", "next", "guide", "get_watch"):
    assert token in upstream, f"upstream missing {token}; review head.js"
req_out = ROOT / "script/youtube.request.js"
req_src = (ROOT / "src/request.js").read_text()
if not req_out.exists() or req_out.read_text() != req_src:
    req_out.write_text(req_src)
    print("updated request script", len(req_src))
combined = head.rstrip() + "\n" + upstream.rstrip() + tail
out = ROOT / "script/youtube.response.js"
old = out.read_text() if out.exists() else ""
if hashlib.sha256(combined.encode()).hexdigest() == hashlib.sha256(old.encode()).hexdigest():
    print("no change"); sys.exit(0)
out.write_text(combined)
print(f"updated {len(old)} -> {len(combined)} bytes")
