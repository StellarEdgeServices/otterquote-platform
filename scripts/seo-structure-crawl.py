#!/usr/bin/env python3
"""gh-3380 SEO structure crawl (replaces the cancelled HeyCatch audit). Page set and pass rules follow the CRO brief,
issue #3380 comment 7355155141 (Sloane, CRO RUN 103).

Page set: the 162 customer-facing indexable URLs in scripts/seo-structure-crawl-pages.txt (from the live sitemap, 2026-12-02).
  A75 = guide articles + blog posts + press releases in that list (55 + 17 + 3).  A72 = A75 without the press releases.
  A held page (guides/blog/news file with a noindex robots meta, not in the list, e.g. guides/how-to-negotiate-with-insurer.html)
  is crawled and shown for information, and never counts for or against the exit code.

Per-item pass rules (item -> page set):
  S-11 sources    A75. A Sources section (an h2/h3 "Sources" or a paragraph starting "Sources:") with at least 2 distinct external
                  domains linked inside it. Named exclusion: guides/roof-bid-comparison-tool.html (tool page, no factual claim to source).
  S-5  answer     A72 less the named exclusions (press releases, roof-bid-comparison-tool). The first paragraph after the title that is not a
                  byline, meta line or contents list must be a real answer (15+ words, not a "this guide covers" or dateline lead).
  S-12 author     A72 (press releases are named exclusions). The page links https://otterquote.com/about.html (the author page, which must
                  exist and carry a Person node). A fragment such as about.html#how-we-write counts.
  S-1  orphans    A75. At least one in-body link to the page from another guide, post, press release or topic hub in the list.
                  Pages in the list with no inbound link at all (e.g. partner pages) are printed for information.
  S-4  non-WebP   All 162. In-page <img> and <source> files only (every srcset candidate). og:image, twitter:image, icons and manifest
                  files are not requested and are listed separately for information.
  S-7  JSON-LD    All 162. At least one parseable JSON-LD block and the expected type: Article/BlogPosting/TechArticle on guides and
                  posts, NewsArticle on press releases, Service + Organization + BreadcrumbList on location pages, Organization (anywhere in
                  the graph) on every other page. Named exclusions: guides/roof-bid-comparison-tool.html (tool page: any parseable block),
                  terms.html and privacy.html (legal text; any edit needs the legal read).

  python3 scripts/seo-structure-crawl.py                      crawl this checkout, print a table and a summary, exit 1 if any counted page fails
  python3 scripts/seo-structure-crawl.py --json               machine-readable
  python3 scripts/seo-structure-crawl.py --only guides/x.html restrict which pages are checked (inbound links still use the whole set)
  python3 scripts/seo-structure-crawl.py --root DIR           crawl another tree (a worktree at the parent commit, or a test fixture)
  python3 scripts/seo-structure-crawl.py --pages FILE         use another page list (one URL per line)
  python3 scripts/seo-structure-crawl.py --base-url URL       fetch the live pages instead, with ?oq_internal=1 and a 6 s gap. NOT run in the gh-3380 task.
Run from the repo root. Standard library only."""
import argparse, glob, json, os, re, sys, time
from html.parser import HTMLParser
from urllib.parse import urlparse, urljoin

OWN = {"otterquote.com", "www.otterquote.com", "app.otterquote.com"}
NOT_SOURCES = {"fonts.googleapis.com", "fonts.gstatic.com", "schema.org", "www.youtube.com", "youtube.com", "www.facebook.com",
               "facebook.com", "www.instagram.com", "instagram.com", "www.linkedin.com", "linkedin.com", "www.googletagmanager.com",
               "www.google-analytics.com", "twitter.com", "x.com"}
ARTICLE_TYPES = {"Article", "BlogPosting", "TechArticle"}
AUTHOR_PAGE = "about.html"
HERE = os.path.dirname(os.path.abspath(__file__))
DEFAULT_PAGES = os.path.join(HERE, "seo-structure-crawl-pages.txt")
SITE = "https://otterquote.com/"
TOOL_PAGE = "guides/roof-bid-comparison-tool.html"
# Exclusions are named by page, never by pattern. Each carries its reason.
EXCLUDE_SOURCES = {TOOL_PAGE: "tool page, no factual claim to source (read 2026-12-02)"}
EXCLUDE_ANSWER = {TOOL_PAGE: "tool page"}
EXCLUDE_JSONLD_ANY = {TOOL_PAGE: "tool page: any parseable block"}
EXCLUDE_JSONLD_SKIP = {"terms.html": "legal text, any edit needs the legal read", "privacy.html": "legal text, any edit needs the legal read"}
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
        if tag in ("nav", "ul", "ol", "aside", "div") and self._after_h1 and ("toc" in cls or tag in ("nav", "aside")) and not self._nav and tag != "div":
            self.paras.append(("", "toc-marker", True))     # a contents list opens here: it must not come before the answer paragraph
        if tag in ("nav", "ul", "ol") and self._after_h1 and ("toc" in cls or tag == "nav"):
            self._nav += 1
        if tag == "h1":
            self._in_h1 = True
        if tag == "meta" and a.get("property") == "og:image" and a.get("content"):
            self.og_images.append(a["content"])
        if tag == "img" and a.get("src"):
            self.imgs.append(a["src"])
        if tag in ("source", "img") and a.get("srcset"):
            self.imgs += [c.split()[0] for c in a["srcset"].split(",") if c.split()]   # every srcset candidate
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
    """Heuristic. Walk the paragraphs after the H1, skipping bylines, meta lines and subtitles. The first one must be an answer: 15+ words
    and not a dateline or a 'this guide covers' lead (a bare disclaimer line fails). A contents list that opens before the answer fails
    (the brief's 'contents list before the first section'). Returns (ok, first 20 words of what the page opens with)."""
    for text, cls, in_nav in pg.paras:
        if cls == "toc-marker":
            return False, "(contents list before the answer paragraph)"
        c = cls.split()
        if not text or in_nav or "meta" in c or any("subtitle" in x for x in c) or BYLINE_RE.match(text):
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


def domain(u):
    h = host(u)
    return h[4:] if h.startswith("www.") else h


def is_external_source(href):
    p = urlparse(href)
    return p.scheme in ("http", "https") and host(href) not in OWN and host(href) not in NOT_SOURCES


HEADING_RE = re.compile(r"<h([1-6])\b[^>]*>(.*?)</h\1>", re.I | re.S)
HREF_RE = re.compile(r"""<a\b[^>]*?\bhref\s*=\s*["']([^"']+)["']""", re.I)


def sources_hrefs(html):
    """(section found, hrefs inside Sources sections). A section is an h2/h3 titled Sources up to the next heading of the same or a
    higher level, or a paragraph that starts 'Sources:' / 'Sources ('."""
    found, hrefs = False, []
    heads = list(HEADING_RE.finditer(html))
    for i, m in enumerate(heads):
        title = re.sub(r"<[^>]+>", "", m.group(2)).strip().lower()
        if m.group(1) in ("2", "3") and title in ("sources", "source"):
            found = True
            end = len(html)
            for n in heads[i + 1:]:
                if int(n.group(1)) <= int(m.group(1)):
                    end = n.start(); break
            sec = html[m.end():end]
            sec = sec.split("</section>")[0]
            hrefs += HREF_RE.findall(sec)
    for m in re.finditer(r"<p\b[^>]*>\s*sources?\s*[:(].*?</p>", html, re.I | re.S):
        found = True
        hrefs += HREF_RE.findall(m.group(0))
    return found, hrefs


def robots_noindex(html):
    for m in re.finditer(r"<meta\b[^>]*>", html, re.I):
        tag = m.group(0)
        if re.search(r"name\s*=\s*[\"']robots[\"']", tag, re.I) and re.search(r"noindex", tag, re.I):
            return True
    return False


def group_of(rel):
    if rel.startswith("guides/topics/"): return "hub"
    if rel in ("guides/index.html", "blog/index.html", "locations/index.html"): return "index"
    if rel.startswith("guides/"): return "guide"
    if rel.startswith("blog/"): return "post"
    if rel.startswith("news/"): return "press"
    if rel.startswith("locations/"): return "location"
    return "other"


def analyse(rel, html):
    pg = Page(); pg.feed(html)
    sec_found, sec_hrefs = sources_hrefs(html)
    sec_domains = sorted({domain(h) for h in sec_hrefs if is_external_source(h)})
    internal = set()
    for href, _, _ in pg.links:
        n = normalise(href, os.path.dirname(rel))
        if n: internal.add(n)
    author_linked = any(normalise(h, os.path.dirname(rel)) == AUTHOR_PAGE for h, _, _ in pg.links)
    types, errs = ld_types(pg.ld)
    imgs = [s for s in pg.imgs if not s.startswith("data:")]
    non_webp = [s for s in imgs if not urlparse(s).path.lower().endswith(".webp")]
    non_webp_og = [s for s in pg.og_images if not urlparse(s).path.lower().endswith(".webp")]
    ok_answer, first20 = answer_first(pg)
    return {"page": rel, "group": group_of(rel), "internal_links": internal, "noindex": robots_noindex(html),
            "sources_section": sec_found, "sources_domains": sec_domains,
            "sources_plain_text": sec_found and not sec_domains,
            "answer_first": ok_answer, "first_paragraph_20w": first20,
            "author_linked": author_linked,
            "images_non_webp": non_webp, "og_images_non_webp": non_webp_og,
            "jsonld_types": sorted(types), "jsonld_parse_errors": errs, "jsonld_blocks": len([r for r in pg.ld if r.strip()])}


def url_to_rel(u):
    p = u.strip()
    assert p.startswith(SITE), "crawl list entry is not on " + SITE + ": " + p
    p = p[len(SITE):]
    if p == "" or p.endswith("/"): p += "index.html"
    return p


def load_pages(pages_file):
    with open(pages_file, encoding="utf-8") as f:
        return [url_to_rel(l) for l in f.read().split("\n") if l.strip() and not l.startswith("#")]


def held_pages(root, listed):
    """guides/blog/news article files not in the crawl list that carry noindex: crawled for information only."""
    out = []
    for d in ("guides", "blog", "news"):
        for p in sorted(glob.glob(os.path.join(root, d, "*.html"))):
            rel = os.path.relpath(p, root).replace(os.sep, "/")
            if rel not in listed and os.path.basename(p) != "index.html":
                out.append(rel)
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
    g, rel = r["group"], r["page"]
    f = []
    if g in ("guide", "post", "press"):                                      # A75
        if rel not in EXCLUDE_SOURCES:
            if not r["sources_section"]: f.append("S-11 sources: no Sources section")
            elif len(r["sources_domains"]) < 2:
                f.append("S-11 sources: %d distinct external domain(s) in the Sources section, need 2%s" % (len(r["sources_domains"]), " (plain text, no links)" if r["sources_plain_text"] else ""))
        if not r["inbound"]: f.append("S-1 orphan: no in-body link from another guide, post, press release or topic hub")
    if g in ("guide", "post"):                                               # A72
        if rel not in EXCLUDE_ANSWER and not r["answer_first"]: f.append("S-5 answer-first: opens with \"%s\"" % r["first_paragraph_20w"])
        if not r["author_linked"]: f.append("S-12 author: page does not link " + AUTHOR_PAGE)
    if r["images_non_webp"]: f.append("S-4 images: non-WebP " + ", ".join(r["images_non_webp"]))
    if rel not in EXCLUDE_JSONLD_SKIP:
        t = set(r["jsonld_types"])
        if r["jsonld_parse_errors"] or not r["jsonld_blocks"]: f.append("S-7 jsonld: no parseable JSON-LD block" if not r["jsonld_blocks"] else "S-7 jsonld: unparseable block")
        elif rel in EXCLUDE_JSONLD_ANY: pass
        elif g in ("guide", "post"):
            if not t & ARTICLE_TYPES: f.append("S-7 jsonld: no Article/BlogPosting/TechArticle node")
        elif g == "press":
            if "NewsArticle" not in t: f.append("S-7 jsonld: no NewsArticle node")
        elif g == "location":
            miss = [x for x in ("Service", "Organization", "BreadcrumbList") if x not in t]
            if miss: f.append("S-7 jsonld: location page missing " + ", ".join(miss))
        elif "Organization" not in t: f.append("S-7 jsonld: no Organization node")
    return f


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--root", default=".")
    ap.add_argument("--pages", default=DEFAULT_PAGES)
    ap.add_argument("--base-url")
    ap.add_argument("--only", nargs="*")
    ap.add_argument("--json", action="store_true")
    a = ap.parse_args(argv)
    root = os.path.abspath(a.root)
    rels = load_pages(a.pages)
    held = held_pages(root, set(rels)) if not a.base_url else []
    want = rels + held + ([AUTHOR_PAGE] if AUTHOR_PAGE not in rels else [])
    if a.base_url:
        htmls = fetch_live(a.base_url, want)
    else:
        htmls = {}
        for r in want:
            fp = os.path.join(root, r)
            if os.path.exists(fp):
                with open(fp, encoding="utf-8") as fh: htmls[r] = fh.read()
    missing = [r for r in rels if r not in htmls]
    rels = [r for r in rels if r in htmls]
    held = [r for r in held if r in htmls and robots_noindex(htmls[r])]
    results = {r: analyse(r, htmls[r]) for r in rels + held}
    hub_or_article = {r for r in rels if results[r]["group"] in ("guide", "post", "press", "hub")}
    inbound = {r: set() for r in rels + held}
    allin = {r: set() for r in rels + held}
    for r, res in results.items():
        for tgt in res["internal_links"]:
            if tgt in inbound and tgt != r:
                allin[tgt].add(r)
                if r in hub_or_article: inbound[tgt].add(r)
    for r in results:
        results[r]["inbound"] = sorted(inbound[r])
    author = analyse(AUTHOR_PAGE, htmls[AUTHOR_PAGE]) if AUTHOR_PAGE in htmls else None
    author_ok = bool(author and "Person" in author["jsonld_types"])
    checked = [r for r in rels if not a.only or r in a.only]
    bad = 0
    for r in checked:
        f = failures(results[r])
        if not author_ok and results[r]["group"] in ("guide", "post"): f.append("S-12 author: author page %s missing or has no Person node" % AUTHOR_PAGE)
        results[r]["failures"] = f
        bad += bool(f)
    for r in missing: bad += 1
    held_info = {r: failures(results[r]) for r in held}
    for r in held: results[r]["failures"] = held_info[r]
    cnt = lambda pred: sum(1 for r in checked if pred(results[r]))
    in_a75 = lambda x: x["group"] in ("guide", "post", "press")
    in_a72 = lambda x: x["group"] in ("guide", "post")
    summary = {"pages_crawled": len(checked), "pages_failing": bad, "pages_in_list_not_found": len(missing), "author_page_exists": author_ok,
               "A75_pages": cnt(in_a75), "A72_pages": cnt(in_a72),
               "S11_sources_fail": cnt(lambda x: in_a75(x) and x["page"] not in EXCLUDE_SOURCES and (not x["sources_section"] or len(x["sources_domains"]) < 2)),
               "S5_answer_first_fail": cnt(lambda x: in_a72(x) and x["page"] not in EXCLUDE_ANSWER and not x["answer_first"]),
               "S12_author_not_linked": cnt(lambda x: in_a72(x) and not x["author_linked"]),
               "S1_no_inbound_link": cnt(lambda x: in_a75(x) and not x["inbound"]),
               "S4_non_webp_pages": sorted(r for r in checked if results[r]["images_non_webp"]),
               "S7_jsonld_fail": cnt(lambda x: any(f.startswith("S-7") for f in x["failures"])),
               "held_noindex_pages_informational": held}
    zero_in = sorted(r for r in rels if not allin[r] and r != "index.html")
    if a.json:
        out = {"summary": summary, "missing": missing, "zero_inbound_info": zero_in, "held_info": held_info,
               "pages": {r: {k: v for k, v in results[r].items() if k != "internal_links"} for r in checked}}
        print(json.dumps(out, indent=1, sort_keys=True))
    else:
        for r in missing: print("FAIL %s\n       - page in the crawl list was not found" % r)
        for r in checked:
            res = results[r]
            print("%-4s %s" % ("FAIL" if res["failures"] else "ok", r))
            for f in res["failures"]: print("       - " + f)
        for r in held:
            print("HELD %s (noindex, information only, not counted)" % r)
            for f in held_info[r]: print("       - " + f)
        print("no inbound link from any listed page (information, not a failure):")
        for r in zero_in: print("  " + r)
        print("SUMMARY " + json.dumps(summary, sort_keys=True))
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
