#!/usr/bin/env python3
"""Self-test and negative control for scripts/seo-structure-crawl.py (gh-3380, rules from the CRO brief 7355155141).
Builds a throwaway site and page list in a temp dir. The clean site must PASS (exit 0). Each planted defect must be REJECTED (exit 1)
naming the right check: S-11 (no Sources section, plain-text sources, one domain, domains outside the Sources section), S-5 (disclaimer or
contents list first), S-12 (author page not linked, fragment link accepted, press releases exempt, missing author page), S-1 (orphan,
topic-hub link counts), S-4 (non-WebP img and any srcset candidate), S-7 (per-group JSON-LD types, named exclusions). A held noindex page
must be reported but never counted. Run: python3 scripts/seo-structure-crawl.test.py"""
import json, subprocess, sys, tempfile, shutil
from pathlib import Path

SCRIPT = Path(__file__).resolve().parent / "seo-structure-crawl.py"
FAILURES = []

def check(label, ok):
    print(("PASS " if ok else "FAIL ") + label)
    if not ok: FAILURES.append(label)

def ld(t):
    return '<script type="application/ld+json">%s</script>' % json.dumps({"@context": "https://schema.org", "@type": t})
ART, NEWS, ORG, PERSON = ld("Article"), ld("NewsArticle"), ld("Organization"), ld("Person")
LOC = "".join(ld(t) for t in ("Service", "Organization", "BreadcrumbList"))
ANSWER = "Drip edge is metal along the roof edge, and a bid should say where it goes and what it is made of before you compare totals."
SRC = '<h2>Sources</h2><ul><li><a href="https://a.example/x">A</a></li><li><a href="https://b.example/y">B</a></li></ul>'

def page(title, links="", sources=SRC, byline='<p class="meta">By <a href="/about.html" rel="author">A</a></p>', img="", head=ART, first=ANSWER, robots=""):
    return ('<html><head><title>%s</title>%s%s</head><body><h1>%s</h1>%s<p>%s</p>%s%s%s</body></html>'
            % (title, robots, head, title, byline, first, ('<section>%s</section>' % sources) if sources else '', links, img))

L1, L2 = '<a href="/guides/two.html">two</a>', '<a href="/guides/one.html">one</a>'

def base_pages():
    return {"guides/one.html": page("One", links=L1),
            "guides/two.html": page("Two", links=L2),
            "guides/index.html": page("Idx", head=ORG, sources="", byline=""),
            "guides/topics/hub.html": page("Hub", head=ORG, sources="", byline="", links='<a href="/news/pr.html">p</a>'),
            "blog/post.html": page("Post", links='<a href="/guides/one.html">one</a>'),
            "news/pr.html": page("PR", head=NEWS, byline="", links='<a href="/blog/post.html">p</a>'),
            "locations/index.html": page("Loc", head=ORG, sources="", byline=""),
            "locations/x/roofing/index.html": page("X", head=LOC, sources="", byline=""),
            "partners.html": page("P", head=ORG, sources="", byline=""),
            "terms.html": page("Terms", head="", sources="", byline=""),
            "about.html": page("About", head=PERSON + ORG, sources="", byline="")}

def build(root, over, drop=()):
    pages = base_pages(); pages.update(over)
    for k in drop: pages.pop(k, None)
    for k, v in pages.items():
        if k == "_unlisted": continue
        p = root / k; p.parent.mkdir(parents=True, exist_ok=True); p.write_text(v, encoding="utf-8")
    pf = root / "pages.txt"
    urls = []
    for k in pages:
        if k == "_unlisted" or k in over.get("_unlisted", ()): continue
        u = "https://otterquote.com/" + (k[:-len("index.html")] if k.endswith("index.html") else k)
        urls.append(u)
    pf.write_text("\n".join(urls) + "\n", encoding="utf-8")
    return pf

def case(label, expect_rc, needle=None, drop=(), **over):
    d = Path(tempfile.mkdtemp())
    try:
        pf = build(d, over, drop)
        p = subprocess.run([sys.executable, str(SCRIPT), "--root", str(d), "--pages", str(pf)], capture_output=True, text=True, encoding="utf-8")
        out = p.stdout + p.stderr
        check(label + " (rc=%d)" % p.returncode, p.returncode == expect_rc and (needle is None or needle in out))
        return out
    finally: shutil.rmtree(d, ignore_errors=True)

def g(**kw):
    kw.setdefault("links", L1)
    return {"guides/one.html": page("One", **kw)}

case("clean site passes", 0)
case("no Sources section rejected (S-11)", 1, "no Sources section", **g(sources=""))
case("Sources section without links rejected (S-11)", 1, "plain text, no links", **g(sources="<h2>Sources</h2><ul><li>ARMA</li><li>GAF</li></ul>"))
case("one domain in Sources rejected (S-11)", 1, "1 distinct external domain", **g(sources='<h2>Sources</h2><ul><li><a href="https://a.example/x">A</a></li><li><a href="https://a.example/y">A2</a></li></ul>'))
case("domains outside the Sources section do not count (S-11)", 1, "0 distinct external domain", **g(sources='<h2>Sources</h2><ul><li>ARMA</li></ul>', links=L1 + '<a href="https://a.example/x">a</a><a href="https://b.example/y">b</a>'))
case("Sources paragraph with two linked domains accepted (S-11)", 0, **g(sources='<p>Sources: <a href="https://a.example/x">A</a>; <a href="https://b.example/y">B</a></p>'))
case("tool page is a named exclusion for S-11, S-5 and the Article node", 0, **{"guides/roof-bid-comparison-tool.html": page("Tool", sources="", first="Short.", head=ORG), "guides/two.html": page("Two", links=L2 + '<a href="/guides/roof-bid-comparison-tool.html">t</a>')})
case("a look-alike tool page is not excluded", 1, "no Sources section", **{"guides/roof-bid-tool-2.html": page("Tool2", sources=""), "guides/two.html": page("Two", links=L2 + '<a href="/guides/roof-bid-tool-2.html">t</a>')})
case("disclaimer-only opening rejected (S-5)", 1, "S-5 answer-first", **g(first="This page is general information, not legal advice."))
case("contents list before the answer rejected (S-5)", 1, "contents list before the answer", **g(byline='<aside class="toc-block"><ol class="toc-list"><li><a href="#a">A</a></li></ol></aside>'))
case("byline without author link rejected (S-12)", 1, "S-12 author", **g(byline='<p class="meta">By A</p>'))
case("author link with a fragment accepted (S-12)", 0, **g(byline='<p class="meta">Otter Quotes &middot; <a href="/about.html#how-we-write">How we write our guides</a></p>'))
case("press release without author link is exempt (S-12)", 0)
case("missing author page rejected (S-12)", 1, "author page about.html missing", drop=("about.html",))
case("orphan article rejected (S-1)", 1, "S-1 orphan", **{"guides/three.html": page("Three")})
case("inbound link from a topic hub counts (S-1)", 0, **{"guides/three.html": page("Three"), "guides/topics/hub.html": page("Hub", head=ORG, sources="", byline="", links='<a href="/guides/three.html">3</a><a href="/news/pr.html">p</a>')})
case("inbound link from an index page does not count (S-1)", 1, "S-1 orphan", **{"guides/three.html": page("Three"), "guides/index.html": page("Idx", head=ORG, sources="", byline="", links='<a href="/guides/three.html">3</a>')})
case("non-WebP img rejected (S-4)", 1, "non-WebP /x.png", **g(img='<img src="/x.png" alt="">'))
case("non-WebP second srcset candidate rejected (S-4)", 1, "non-WebP /b.png", **g(img='<picture><source srcset="/a.webp 1x, /b.png 2x"><img src="/a.webp" alt=""></picture>'))
case("WebP img accepted (S-4)", 0, **g(img='<img src="/x.webp" alt="">'))
case("non-WebP og:image is not requested (S-4)", 0, **g(robots='<meta property="og:image" content="https://otterquote.com/img/og.jpg">'))
case("article without Article node rejected (S-7)", 1, "S-7 jsonld", **g(head=ORG))
case("press release without NewsArticle rejected (S-7)", 1, "no NewsArticle", **{"news/pr.html": page("PR", head=ART, byline="", links='<a href="/blog/post.html">p</a>')})
case("location page missing BreadcrumbList rejected (S-7)", 1, "missing BreadcrumbList", **{"locations/x/roofing/index.html": page("X", head=ld("Service") + ORG, sources="", byline="")})
case("other page without Organization rejected (S-7)", 1, "S-7 jsonld", **{"partners.html": page("P", head="", sources="", byline="")})
case("terms page is a named exclusion (S-7)", 0)
out = case("held noindex page is reported, never counted", 0, "HELD guides/held.html", **{"guides/held.html": page("Held", sources="", robots='<meta name="robots" content="noindex, follow">'), "_unlisted": ("guides/held.html",)})
print("\nFAILED: %d" % len(FAILURES) if FAILURES else "\nALL PASS")
sys.exit(1 if FAILURES else 0)
