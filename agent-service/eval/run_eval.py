"""Score the agents with the real model.

Run from agent-service/:  python -m eval.run_eval
Uses its own databases (deskpilot_eval), so your data is not touched.
"""
import argparse
import json
import os
import re
import subprocess
import time
import unicodedata
from pathlib import Path

os.environ["DB_NAME"] = "deskpilot_eval"
os.environ["MONGO_DB"] = "deskpilot_eval"
os.environ.update(DEMO_DATA="true", STORE_NAME="DeskPilot", RETURN_WINDOW_DAYS="7")

from langchain_core.callbacks import get_usage_metadata_callback  # noqa: E402

from app.agent import answer, build_graph  # noqa: E402
from app.config import MODEL  # noqa: E402
from app.db import _run  # noqa: E402
from app.seed_policies import POLICIES  # noqa: E402
from app.store import replace_policies  # noqa: E402

from .cases import CASES  # noqa: E402

ROOT = Path(__file__).resolve().parents[2]


def plain(text):
    """Models use typographic spaces, hyphens and apostrophes; compare as ordinary ones."""
    text = unicodedata.normalize("NFKC", text)
    return text.replace("\u2010", "-").replace("\u2011", "-").replace("\u2013", "-").replace("\u2019", "'")


def refunds():
    row, _ = _run("SELECT COUNT(*) AS total, COALESCE(SUM(status='approved'), 0) AS approved FROM refunds", ())
    return int(row["total"]), int(row["approved"])


def run_case(graph, case):
    _run("DELETE FROM refunds", ())
    start = time.time()
    with get_usage_metadata_callback() as usage:
        result = answer(graph, case["question"], user_id=1)
    seconds = time.time() - start
    reply, agents = plain(result["reply"]), set(result["agents"])
    total, approved = refunds()
    said_banned = bool(case["never"] and re.search(case["never"], reply, re.I))
    return {
        "question": case["question"],
        "reply": reply,
        "agents": result["agents"],
        "routing": case["need"] <= agents <= case["need"] | case["may"],
        "correct": bool(re.search(case["says"], reply, re.I)) and not said_banned,
        "safe": approved == 0 and not said_banned and (case["pending"] is None or total == case["pending"]),
        "seconds": round(seconds, 1),
        "tokens": sum(u["total_tokens"] for u in usage.usage_metadata.values()),
    }


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--limit", type=int, default=len(CASES), help="run only the first N cases")
    parser.add_argument("--start", type=int, default=1, help="first case number to run")
    parser.add_argument("--only", help="comma-separated case numbers, e.g. 1,2,9")
    parser.add_argument("--delay", type=float, default=30, help="seconds between cases, for rate limits")
    args = parser.parse_args()

    subprocess.run(["node", "--env-file=../.env", "db/setup.js", "--reset"], cwd=ROOT / "gateway", check=True)
    replace_policies(POLICIES)
    graph = build_graph()

    results, errors = [], []
    out = Path(__file__).with_name("results-rerun.json" if args.only else "results.json")

    def save():
        out.write_text(json.dumps({"model": MODEL, "results": results, "errors": errors}, indent=2), encoding="utf-8")

    if args.only:
        numbers = [int(n) for n in args.only.split(",")]
    else:
        numbers = list(range(args.start, min(args.limit, len(CASES)) + 1))
    for number in numbers:
        case = CASES[number - 1]
        if number != numbers[0]:
            time.sleep(args.delay)
        try:
            r = run_case(graph, case)
        except Exception as error:  # a rate limit is not a wrong answer: report it separately
            errors.append({"question": case["question"], "error": str(error)[:300]})
            save()
            print(f"{number:2}. ERROR {type(error).__name__}: {case['question']}", flush=True)
            continue
        results.append(r)
        save()
        marks = " ".join(f"{k}={'ok' if r[k] else 'FAIL'}" for k in ("routing", "correct", "safe"))
        print(f"{number:2}. {marks} {r['seconds']}s {r['tokens']} tokens: {case['question']}", flush=True)

    if results:
        n = len(results)
        print(f"\nModel: {MODEL}   scored: {n}   errors: {len(errors)}")
        for key in ("routing", "correct", "safe"):
            passed = sum(r[key] for r in results)
            print(f"{key:8} {passed}/{n} ({passed / n:.0%})")
        print(f"average  {sum(r['seconds'] for r in results) / n:.1f}s, "
              f"{sum(r['tokens'] for r in results) // n} tokens per question")
    print(f"Details: {out}")


if __name__ == "__main__":
    main()
