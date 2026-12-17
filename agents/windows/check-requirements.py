# Deploy Console v2.5 - are the requirements already installed in THIS python environment?
#   <venv>\Scripts\python.exe check-requirements.py requirements.txt
# Exit 0 = every requirement is installed with an allowed version (pip install can be skipped)
#      1 = something is missing / has the wrong version (printed)
#      2 = cannot tell (editable / local path / -r includes / unreadable) -> run pip install
import re
import sys
from importlib import metadata

try:
    from packaging.requirements import Requirement
except Exception:
    try:
        from pip._vendor.packaging.requirements import Requirement
    except Exception:
        print("cannot import a requirements parser")
        sys.exit(2)

if len(sys.argv) < 2:
    print("usage: check-requirements.py requirements.txt")
    sys.exit(2)

try:
    with open(sys.argv[1], encoding="utf-8-sig") as fh:
        raw = fh.read().replace("\\\r\n", " ").replace("\\\n", " ").splitlines()
except OSError as exc:
    print("cannot read requirements file: %s" % exc)
    sys.exit(2)

missing, unknown = [], []
for line in raw:
    line = re.sub(r"(^|\s)#.*$", "", line).strip()
    if not line:
        continue
    if line.startswith("-") or line.startswith(".") or line.startswith("/") or re.match(r"^[A-Za-z]:[\\/]", line):
        unknown.append(line)            # options, -r includes, editable installs, local paths
        continue
    line = re.split(r"\s--", line)[0].strip()          # drop trailing --hash=... options
    try:
        req = Requirement(line)
    except Exception:
        unknown.append(line)
        continue
    if req.marker is not None and not req.marker.evaluate():
        continue
    try:
        installed = metadata.version(req.name)
    except metadata.PackageNotFoundError:
        missing.append("%s (not installed)" % req.name)
        continue
    if req.url is None and req.specifier and not req.specifier.contains(installed, prereleases=True):
        missing.append("%s (installed %s, needs %s)" % (req.name, installed, req.specifier))

if missing:
    print("NOT satisfied: " + "; ".join(missing))
    sys.exit(1)
if unknown:
    print("cannot verify: " + "; ".join(unknown))
    sys.exit(2)
print("all requirements satisfied")
