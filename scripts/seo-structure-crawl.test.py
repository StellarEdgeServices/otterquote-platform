#!/usr/bin/env python3
"""Self-test and negative control for scripts/seo-structure-crawl.py (gh-3380). Builds a throwaway site in a temp dir.
The clean site must PASS (exit 0). Each planted defect must be REJECTED (exit 1) naming the right check:
plain-text sources, fewer than 2 external domains, byline without the author page link, no inbound article link,
non-WebP <img>, no JSON-LD article node, missing author page. The answer-first heuristic must be reported but never fail the run.
Run: python3 scripts/seo-structure-crawl.py is exercised via subprocess.   python3 scripts/seo-structure-crawl.test.py"""
import json, subprocess, sys, tempfile, shutil
from pathlib import Path

SCRIPT = Path(__file__).resolve().parent / "seo-structure-crawl.py"
FAILURES = []

def check(label, ok):
    print(("PASS " if ok else "FAIL ") + label)
    if not ok: FAILURES.append(label)

LD = json.dumps({"@context": "https://schema.org", "@type": "Article", "headline": "T"})
PERSON = json.dumps({"@context": "https://schema.org", "@type": "Person", "name": "A"})

def page(title, links="", sources='<p>Sources: <a href="https://a.example/x">A</a>; <a href="https://b.example/y">B</a></p>',
         byline='<p class="meta">By <a href="/about.html">A</a></p>', img="", ld=LD, first="Drip edge is metal along the roof edge, and a bid should say where it goes and what it is made of before you compare totals."):
    return ('<html><head><title>%s</title><script type="application/ld+json">%s</script></head><body><h1>%s</h1>%s<p>%s</p>%s%s%s%s</body></html>'
            % (title, ld, title, byline, first, sources, links, img, ""))

def site(root, **over):
    (root / "guides").mkdir(parents=True); (root / "blog").mkdir(); (root / "news").mkdir()
    (root / "about.html").write_text('<html><head><script type="application/ld+json">%s</script></head><body><h1>About</h1></body></html>' % PERSON, encoding="utf-8")
    pages = {"guides/one.html": page("One", links='<a href="/guides/two.html">two</a>'),
             "guides/two.html": page("Two", links='<a href="/guides/one.html">one</a>'),
             "guides/index.html": "<html><body><h1>idx</h1></body></html>"}
    pages.update({k: v for k, v in over.items() if k.startswith(("guides/", "blog/", "news/"))})
    for k, v in pages.items(): (root / k).write_text(v, encoding="utf-8")
    if "no_author" in over: (root / "about.html").unlink()

def run(root, *extra):
    p = subprocess.run([sys.executable, str(SCRIPT), "--root", str(root), "--image-pages"] + list(extra), capture_output=True, text=True, encoding="utf-8")
    return p.returncode, p.stdout + p.stderr

def case(label, expect_rc, needle=None, **over):
    d = Path(tempfile.mkdtemp())
    try:
        site(d, **over)
        rc, out = run(d)
        check(label + " (rc=%d)" % rc, rc == expect_rc and (needle is None or needle in out))
        return out
    finally: shutil.rmtree(d, ignore_errors=True)

case("clean site passes", 0)
case("plain-text Sources line rejected", 1, "plain-text Sources line", **{"guides/one.html": page("One", links='<a href="/guides/two.html">two</a>', sources="<p>Sources: ARMA; GAF; NRCA</p>")})
case("one external domain rejected", 1, "1 distinct external domain", **{"guides/one.html": page("One", links='<a href="/guides/two.html">two</a>', sources='<p>Sources: <a href="https://a.example/x">A</a></p>')})
case("byline without author link rejected", 1, "does not link the author page", **{"guides/one.html": page("One", links='<a href="/guides/two.html">two</a>', byline='<p class="meta">By A</p>')})
case("orphan article rejected", 1, "no related-article link", **{"guides/three.html": page("Three")})
case("non-WebP img rejected", 1, "non-WebP /x.png", **{"guides/one.html": page("One", links='<a href="/guides/two.html">two</a>', img='<img src="/x.png" alt="">')})
case("WebP img accepted", 0, **{"guides/one.html": page("One", links='<a href="/guides/two.html">two</a>', img='<img src="/x.webp" alt="">')})
case("no JSON-LD article rejected", 1, "jsonld:", **{"guides/one.html": page("One", links='<a href="/guides/two.html">two</a>', ld="{}")})
case("missing author page rejected", 1, "author page about.html missing", no_author=True)
out = case("answer-first heuristic is reported, never fails", 0, "answer-first heuristic", **{"guides/one.html": page("One", links='<a href="/guides/two.html">two</a>', first="This guide covers a thing.")})
check("heuristic names the page and quotes the first words", "guides/one.html" in out and "This guide covers a thing." in out)
print("\nFAILED: %d" % len(FAILURES) if FAILURES else "\nALL PASS")
sys.exit(1 if FAILURES else 0)
