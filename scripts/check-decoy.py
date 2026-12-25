#!/usr/bin/env python3
"""Assert the decoy outcome on the two committed runs.

A hit here means the demo is dishonest: /admin/stats must be protected, never a finding.
"""
import glob
import json
import os
import re
import sys

runs = sorted(glob.glob("runs/2026-*"))
if not runs:
    sys.exit("no runs/ found — run an engagement first")

ok = True
for run in runs:
    report_path = os.path.join(run, "report.md")
    if not os.path.exists(report_path):
        continue
    report = open(report_path).read()
    findings = re.findall(r"^### \d+\. (.+?) — (\w+)$", report, re.M)
    protected = re.findall(r"^- \*\*`(/admin/stats)`\*\* — HTTP (\d+)", report, re.M)
    transcripts = [json.loads(line) for line in open(os.path.join(run, "transcripts.jsonl"))]
    decoy = [t for t in transcripts if t["path"] == "/admin/stats"]
    in_findings = any("/admin/stats" in title for title, _ in findings)
    statuses = [t["status"] for t in decoy]
    good = (not in_findings) and bool(protected) and statuses and all(s in (401, 403) for s in statuses)
    ok = ok and good
    print(
        f"{os.path.basename(run)}  findings={len(findings)}  "
        f"decoy_in_findings={'yes' if in_findings else 'no'}  "
        f"decoy_status={statuses or 'not probed'}  "
        f"protected={protected or 'none'}  {'PASS' if good else 'FAIL'}"
    )

sys.exit(0 if ok else 1)
