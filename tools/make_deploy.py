"""Build the folder to upload to a web host (Netlify): meebit-selfie/deploy/.

    python3 meebit-selfie/tools/make_deploy.py

Copies web/ (without test photos) and adds the headers file Netlify reads. deploy/ is rebuilt from scratch each time.
"""
import os, shutil

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
WEB, OUT = os.path.join(HERE, "web"), os.path.join(HERE, "deploy")
HEADERS = """/*
  Referrer-Policy: no-referrer
  X-Content-Type-Options: nosniff
  X-Frame-Options: DENY
/models/*
  Cache-Control: public, max-age=86400
/vendor/*
  Cache-Control: public, max-age=86400
"""

if os.path.isdir(OUT):
    shutil.rmtree(OUT)
shutil.copytree(WEB, OUT, ignore=shutil.ignore_patterns("_test", ".*"))
with open(os.path.join(OUT, "_headers"), "w") as f:
    f.write(HEADERS)
size = sum(os.path.getsize(os.path.join(d, n)) for d, _, names in os.walk(OUT) for n in names)
print(f"{OUT}  ({size / 1e6:.0f} MB)")
