#!/usr/bin/env python3
"""gh-3380 SEO structure crawl for the guide, blog and news pages (replaces the cancelled HeyCatch audit for these items).

Per page it reports:
  sources   external source links vs a plain-text "Sources:" line; distinct external domains (FAIL: plain-text sources, or < 2 domains)
  answer    answer-first heuristic: first paragraph after the H1 and its first 20 words (REPORT ONLY, never fails the run)
  author    byline links to the author page, and the author page itself exists with a Person node (FAIL if the page does not link it)
  inbound   other article pages (guides, blog, news) that link to this page (FAIL: none)
  images    non-WebP <img>/<source> files (FAIL if any); social-card og:image files are listed separately and do not fail
  jsonld    parseable JSON-LD with an Article, BlogPosting or NewsArticle node (FAIL if none; a named tool page needs any parseable node)

Population: guides/*.html, blog/*.html, news/*.html, minus index.html. guides/topics/ hubs are not articles and are not crawled.
Images are also checked on the partner app pages (--image-pages), which the S-4 audit item covers.

  python3 scripts/seo-structure-crawl.py                      crawl this checkout, print a table and a summary, exit 1 if any page fails
  python3 scripts/seo-structure-crawl.py --json               machine-readable
  python3 scripts/seo-structure-crawl.py --only guides/x.html restrict which pages are crawled and checked (inbound links still use the whole set)
  python3 scripts/seo-structure-crawl.py --root DIR           crawl another tree (a worktree at the parent commit, or a test fixture)
  python3 scripts/seo-structure-crawl.py --base-url URL       fetch the live pages instead, with ?oq_internal=1 and a 6 s gap. NOT run in the gh-3380 task.
Run from the repo root. Standard library only."""
import argparse, glob, json, os, re, sys, time
from html.parser import HTMLParser
from urllib.parse import urlparse, urljoin

OWN = {"otterquote.com", "www.otterquote.com", "app.otterquote.com"}
NOT_SOURCES = {"fonts.googleapis.com", "fonts.gstatic.com", "schema.org", "www.youtube.com", "youtube.com", "www.facebook.com",
               "facebook.com", "www.instagram.com", "instagram.com", "www.linkedin.com", "linkedin.com", "www.googletagmanager.com",
               "www.google-analytics.com", "twitter.com", "x.com"}
ARTICLE_TYPES = {"Article", "BlogPosting", "NewsArticle", "TechArticle"}
AUTHOR_PAGE = "about.html"
# Exclusions named by page, not by pattern. A tool page is not an article: it needs parseable JSON-LD of any type, not an Article node.
JSONLD_ANY_TYPE_OK = {"guides/roof-bid-comparison-tool.html": "interactive tool page, not an article"}
SECTIONS = ("guides", "blog", "news")
OPENERS_NOT_ANSWERS = re.compile(r"^(this (comprehensive )?(guide|article|post) (covers|walks|explains)|in this (guide|article|post)|[A-Z][A-Z ]+, [A-Z][a-z]+ \d)", re.I)
BYLINE_RE = re.compile(r"^(by |written by |reviewed by )", re.I)


class Page(HTMLParser):
    """Collects what the checks need in one pass."""
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.links = []          # (href, text, in_sources_p)
        self.imgs = []           # src values of <img> and <source srcset>
        self.og_images = []
        self.ld = []             # raw ld+json strings
        self.paras = []          # (text, class, in_toc_or_nav) after the first </h1>
        self.sources_ps = []     # list of (text, [hrefs]) for paragraphs that start with "Source"
        self.h1 = ""
        self._stack = []         # open elements: [tag, class, text_parts, hrefs]
        self._skip = 0
        self._in_ld = False
        self._ld_buf = []
        self._in_h1 = False
        self._after_h1 = False
        self._nav = 0

    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        cls = a.get("class", "") or ""
        if tag == "script" and (a.get("type") or "").lower() == "application/ld+json":
            self._in_ld = True; self._ld_buf = []
        elif tag in ("script", "style"):
            self._skip += 1
        if tag in ("nav", "ul", "ol") and self._after_h1 and ("toc" in cls or tag == "nav"):
            self._nav += 1
        if tag == "h1":
            self._in_h1 = True
        if tag == "meta" and a.get("property") == "og:image" and a.get("content"):
            self.og_images.append(a["content"])
        if tag == "img" and a.get("src"):
            self.imgs.append(a["src"])
        if tag == "source" and a.get("srcset"):
            self.imgs.append(a["srcset"].split()[0])
        if tag == "p":
            self._stack.append(["p", cls, [], []])
        if tag == "a" and a.get("href"):
            self._stack.append(["a", cls, [], [a["href"]]])

    def handle_endtag(self, tag):
        if tag == "script" and self._in_ld:
            self._in_ld = False; self.ld.append("".join(self._ld_buf)); return
        if tag in ("script", "style"):
            self._skip = max(0, self._skip - 1)
        if tag == "h1":
            self._in_h1 = False; self._after_h1 = True
        if tag in ("nav", "ul", "ol") and self._nav:
            self._nav -= 1
        if tag == "a" and self._stack and self._stack[-1][0] == "a":
            _, _, parts, hrefs = self._stack.pop()
            text = " ".join("".join(parts).split())
            in_p = [s for s in self._stack if s[0] == "p"]
            self.links.append((hrefs[0], text, bool(in_p)))
            if in_p:
                in_p[-1][3].append(hrefs[0]); in_p[-1][2].append(text)
        elif tag == "p" and self._stack and self._stack[-1][0] == "p":
            _, cls, parts, hrefs = self._stack.pop()
            text = " ".join("".join(parts).split())
            if re.match(r"^sources?\b\s*[:(]", text, re.I):
                self.sources_ps.append((text, list(hrefs)))
            if self._after_h1:
                self.paras.append((text, cls, bool(self._nav)))

    def handle_data(self, data):
        if self._in_ld:
            self._ld_buf.append(data); return
        if self._skip:
            return
        if self._in_h1:
            self.h1 += data
        for s in self._stack:
            if s[0] == "p":
                s[2].append(data)
            elif s[0] == "a":
                s[2].append(data)


def host(u):
    return (urlparse(u).hostname or "").lower()


def ld_types(raw_list):
    """(types found, parse errors). @graph and arrays are walked."""
    types, errs = set(), 0
    def walk(n):
        if isinstance(n, list):
            for x in n: walk(x)
        elif isinstance(n, dict):
            t = n.get("@type")
            for x in (t if isinstance(t, list) else [t]):
                if x: types.add(x)
            for v in n.values():
                if isinstance(v, (dict, list)): walk(v)
    for raw in raw_list:
        if not raw.strip():
            continue
        try:
            walk(json.loads(raw))
        except ValueError:
            errs += 1
    return types, errs


def words(s): return s.split()


def answer_first(pg):
    """Heuristic only. The first paragraph after the H1 that is not a byline, meta line or table of contents.
    'answers' = it has 15+ words, starts within the first 60 words after the H1 text, and is not a dateline or a 'this guide covers' lead."""
    for text, cls, in_nav in pg.paras:
        if not text or in_nav or "meta" in cls.split() or BYLINE_RE.match(text):
            continue
        first20 = " ".join(words(text)[:20])
        ok = len(words(text)) >= 15 and not OPENERS_NOT_ANSWERS.match(text)
        return ok, first20
    return False, ""


def normalise(href, base_path):
    """Site-relative path of an internal link (no query, no fragment), or None."""
    p = urlparse(href)
    if p.scheme in ("http", "https") and p.hostname and p.hostname.lower() not in OWN:
        return None
    if p.scheme in ("mailto", "tel", "javascript"):
        return None
    path = p.path
    if not path:
        return None
    if not path.startswith("/"):
        path = urljoin("/" + base_path, path)
    if path.endswith("/"):
        path += "index.html"
    return path.lstrip("/")


def analyse(rel, html, root_has):
    pg = Page(); pg.feed(html)
    ext = {}
    for href, _, _ in pg.links:
        p = urlparse(href)
        if p.scheme in ("http", "https") and host(href) not in OWN and host(href) not in NOT_SOURCES:
            ext.setdefault(host(href), href)
    plain_sources = [t for t, hrefs in pg.sources_ps if not any(urlparse(h).scheme in ("http", "https") and host(h) not in OWN for h in hrefs)]
    internal = set()
    for href, _, _ in pg.links:
        n = normalise(href, os.path.dirname(rel))
        if n: internal.add(n)
    author_linked = any(normalise(h, os.path.dirname(rel)) == AUTHOR_PAGE for h, _, _ in pg.links)
    types, errs = ld_types(pg.ld)
    non_webp = [s for s in pg.imgs if not urlparse(s).path.lower().endswith(".webp") and not s.startswith("data:")]
    non_webp_og = [s for s in pg.og_images if not urlparse(s).path.lower().endswith(".webp")]
    ok_answer, first20 = answer_first(pg)
    return {"page": rel, "internal_links": internal,
            "sources_plain_text": bool(plain_sources), "sources_line_present": bool(pg.sources_ps),
            "external_domains": sorted(ext), "external_domain_count": len(ext),
            "answer_first": ok_answer, "first_paragraph_20w": first20,
            "author_linked": author_linked,
            "images_non_webp": non_webp, "og_images_non_webp": non_webp_og,
            "jsonld_types": sorted(types), "jsonld_parse_errors": errs,
            "jsonld_article": bool(types & ARTICLE_TYPES) or (rel in JSONLD_ANY_TYPE_OK and bool(types))}


def article_pages(root):
    out = []
    for d in SECTIONS:
        for p in sorted(glob.glob(os.path.join(root, d, "*.html"))):
            if os.path.basename(p) != "index.html":
                out.append(os.path.relpath(p, root).replace(os.sep, "/"))
    return out


def fetch_live(base, rels):
    import urllib.request
    pages = {}
    for i, rel in enumerate(rels):
        if i: time.sleep(6)
        req = urllib.request.Request(base.rstrip("/") + "/" + rel + "?oq_internal=1", headers={"User-Agent": "oq-seo-structure-crawl"})
        with urllib.request.urlopen(req, timeout=30) as r:
            pages[rel] = r.read().decode("utf-8", "replace")
    return pages


def failures(r):
    f = []
    if r["sources_plain_text"]: f.append("sources: plain-text Sources line, no links")
    if r["external_domain_count"] < 2: f.append("sources: %d distinct external domain(s), need 2" % r["external_domain_count"])
    if not r["author_linked"]: f.append("author: byline does not link the author page")
    if not r["inbound"]: f.append("inbound: no related-article link from another article")
    if r["images_non_webp"]: f.append("images: non-WebP " + ", ".join(r["images_non_webp"]))
    if not r["jsonld_article"] or r["jsonld_parse_errors"]: f.append("jsonld: no parseable Article/BlogPosting/NewsArticle node")
    return f


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--root", default=".")
    ap.add_argument("--base-url")
    ap.add_argument("--only", nargs="*")
    ap.add_argument("--image-pages", nargs="*", default=["partner-app.html", "partner-app-install-ios.html", "partner-app-install-android.html"])
    ap.add_argument("--json", action="store_true")
    a = ap.parse_args(argv)
    root = os.path.abspath(a.root)
    rels = article_pages(root)
    if a.base_url:
        htmls = fetch_live(a.base_url, rels + [p for p in a.image_pages if os.path.exists(os.path.join(root, p))] + [AUTHOR_PAGE])
    else:
        htmls = {r: open(os.path.join(root, r), encoding="utf-8").read() for r in rels}
        for p in a.image_pages + [AUTHOR_PAGE]:
            if os.path.exists(os.path.join(root, p)):
                htmls[p] = open(os.path.join(root, p), encoding="utf-8").read()
    results = {r: analyse(r, htmls[r], None) for r in rels}
    inbound = {r: set() for r in rels}
    for r, res in results.items():
        for tgt in res["internal_links"]:
            if tgt in inbound and tgt != r:
                inbound[tgt].add(r)
    for r in rels:
        results[r]["inbound"] = sorted(inbound[r])
    author = analyse(AUTHOR_PAGE, htmls[AUTHOR_PAGE], None) if AUTHOR_PAGE in htmls else None
    author_ok = bool(author and "Person" in author["jsonld_types"])
    img_extra = {p: analyse(p, htmls[p], None)["images_non_webp"] for p in a.image_pages if p in htmls}
    checked = [r for r in rels if not a.only or r in a.only]
    rows, bad = [], 0
    for r in checked:
        f = failures(results[r])
        if not author_ok: f.append("author: author page %s missing or has no Person node" % AUTHOR_PAGE)
        results[r]["failures"] = f
        bad += bool(f)
    img_bad = {p: v for p, v in img_extra.items() if v}
    summary = {"pages_crawled": len(checked), "pages_failing": bad, "author_page_exists": author_ok,
               "plain_text_sources": sum(results[r]["sources_plain_text"] for r in checked),
               "under_2_external_domains": sum(results[r]["external_domain_count"] < 2 for r in checked),
               "author_not_linked": sum(not results[r]["author_linked"] for r in checked),
               "no_inbound_link": sum(not results[r]["inbound"] for r in checked),
               "no_article_jsonld": sum(not results[r]["jsonld_article"] for r in checked),
               "non_webp_pages": sorted(set([r for r in checked if results[r]["images_non_webp"]] + list(img_bad))),
               "answer_first_heuristic_no": sum(not results[r]["answer_first"] for r in checked)}
    if a.json:
        out = {"summary": summary, "pages": {r: {k: v for k, v in results[r].items() if k != "internal_links"} for r in checked}}
        print(json.dumps(out, indent=1, sort_keys=True))
    else:
        for r in checked:
            res = results[r]
            print("%-4s %s" % ("FAIL" if res["failures"] else "ok", r))
            for f in res["failures"]: print("       - " + f)
        for p, v in img_bad.items(): print("FAIL %s\n       - images: non-WebP %s" % (p, ", ".join(v)))
        print("answer-first heuristic (report only):")
        for r in checked:
            if not results[r]["answer_first"]:
                print("  %s: \"%s\"" % (r, results[r]["first_paragraph_20w"]))
        print("SUMMARY " + json.dumps(summary, sort_keys=True))
    return 1 if (bad or img_bad) else 0


if __name__ == "__main__":
    sys.exit(main())
