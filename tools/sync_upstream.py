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
combined = head.rstrip() + "\n" + upstream.rstrip() + tail
out = ROOT / "script/youtube.response.js"
old = out.read_text() if out.exists() else ""
if hashlib.sha256(combined.encode()).hexdigest() == hashlib.sha256(old.encode()).hexdigest():
    print("no change"); sys.exit(0)
out.write_text(combined)
print(f"updated {len(old)} -> {len(combined)} bytes")
