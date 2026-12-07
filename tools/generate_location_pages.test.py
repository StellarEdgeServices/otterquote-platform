#!/usr/bin/env python3
"""
Self-test for tools/generate_location_pages.py (D-345, gh-2422).

closes-on mapping (issue #2422):
  (a) test_zero_contractor_county_emits_indexable_compliant_page
        allow-listed test state, county with zero contractors -> indexable page,
        >= 500 STRICT-unique words (words outside any 3-word run shared with another
        page in the run; CEO ruling on #2304), contains "send it to local
        contractors", lint-clean.
  (b) test_thin_county_emits_no_page, test_identical_county_content_fails_both,
      test_indiana_only_counties_with_county_content_emit
        a county under 500 strict-unique words emits no page and no sitemap entry.
  (c) test_state_not_on_allowlist_emits_no_page
  (d) test_committed_allowlist_states_have_committed_profiles  (+ test_empty_allowlist_emits_nothing,
        which uses an injected empty allow-list)
  (e) test_lint_rejects_*  (our contractors / vetted / connects you with
        contractors who serve / vendor name / missing required phrase)

The closes-on tests use a FIXTURE state ("ZZ", county file and profile written
to a temp dir), so they do not depend on Indiana's copy. Indiana's real profile
is exercised separately (test_indiana_*).

All output goes to a temp dir; nothing is written into the repo.
Run: python3 tools/generate_location_pages.test.py
"""

import contextlib
import html
import importlib.util
import io
import json
import pathlib
import re
import sys
import tempfile
import unittest

HERE = pathlib.Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("glp", HERE / "generate_location_pages.py")
glp = importlib.util.module_from_spec(spec)
spec.loader.exec_module(glp)

REPO_ROOT = HERE.parent
# Fixture state: county data + a minimal CRO-style profile, written to temp dirs.
FIXTURE_CLIMATE = (
    "{county} County sits in the fixture state's %s band. Winters bring freeze-thaw cycling that works on small "
    "gaps in roofing, siding, gutters, and windows, while spring storms bring hail and damaging wind across the "
    "region. Homeowners here deal with the same seasonal pattern each year: damage arrives in spring and early "
    "summer, repairs cluster in the warm months, and anything left unrepaired is tested again by the next winter. "
    "Paying attention to the calendar, documenting damage early, and comparing written bids gives homeowners in "
    "{county} County the most control over how a storm claim turns out."
)


import random as _random


def _make_vocab(size, seed):
    """Pseudo-words built from consonant-vowel syllables (no digits). Tokens are SHARED across
    pages, as ordinary vocabulary is; none contains a fixture county, state or trade word."""
    rnd = _random.Random(seed)
    bad = ("alpha", "beta", "gamma", "zedland", "roof", "siding", "gutter", "window", "shingle", "downspout")
    out, seen = [], set()
    while len(out) < size:
        w = "".join(rnd.choice("bdfgklmnprstvz") + rnd.choice("aeiou") for _ in range(rnd.choice((3, 4))))
        if w not in seen and not any(x in w for x in bad):
            seen.add(w)
            out.append(w)
    return out


VOCAB = _make_vocab(800, 7)


def fixture_content(county, trade, n=700):
    """n words of distinct per-(county, trade) text drawn at random from a shared vocabulary: every
    8-word run is unique to its page, but individual words recur across pages, as in real prose.
    PLAIN TEXT, blank-line paragraphs."""
    rnd = _random.Random(f"{county}|{trade}")
    words = [rnd.choice(VOCAB) for _ in range(n)]
    return "\n\n".join(" ".join(words[i:i + 50]) for i in range(0, n, 50))


FIXTURE_COUNTIES = {"states": [{"code": "ZZ", "name": "Zedland", "counties": ["Alpha", "Beta", "Gamma"]}]}
FIXTURE_PROFILE = {
    "code": "ZZ",
    "name": "Zedland",
    "regions": {
        "north": {"label": "northern Zedland", "counties": ["Alpha", "Beta"], "climate": [FIXTURE_CLIMATE % "northern"]},
        "south": {"label": "southern Zedland", "counties": ["Gamma"], "climate": [FIXTURE_CLIMATE % "southern"]},
    },
    "county_content": {
        c: {t: fixture_content(c, t) for t in ("roofing", "siding", "gutters", "windows")}
        for c in ("Alpha", "Beta", "Gamma")
    },
}

SITEMAP_SEED = (
    '<?xml version="1.0" encoding="UTF-8"?>\n'
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'
    "  <url>\n    <loc>https://otterquote.com/</loc>\n  </url>\n"
    "</urlset>\n"
)


def quiet(fn, *a, **kw):
    with contextlib.redirect_stdout(io.StringIO()):
        return fn(*a, **kw)


class GeneratorTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.tmp = pathlib.Path(self._tmp.name)
        self.out = self.tmp / "locations"
        self.sitemap = self.tmp / "sitemap.xml"
        self.sitemap.write_text(SITEMAP_SEED, encoding="utf-8")
        self.fx_counties = self.tmp / "us-counties.json"
        self.fx_counties.write_text(json.dumps(FIXTURE_COUNTIES), encoding="utf-8")
        self.fx_profiles = self.tmp / "profiles"
        self.fx_profiles.mkdir()
        (self.fx_profiles / "ZZ.json").write_text(json.dumps(FIXTURE_PROFILE), encoding="utf-8")

    def tearDown(self):
        self._tmp.cleanup()

    def run_gen(self, states, **kw):
        return quiet(glp.generate, states, out_dir=self.out, sitemap_path=self.sitemap, **kw)

    def run_fx(self, states=("ZZ",), **kw):
        return self.run_gen(list(states), counties_path=self.fx_counties, profiles_dir=self.fx_profiles, **kw)

    def write_profile(self, mutate, name="ZZ"):
        prof = json.loads(json.dumps(FIXTURE_PROFILE))
        mutate(prof)
        (self.fx_profiles / f"{name}.json").write_text(json.dumps(prof), encoding="utf-8")

    # (a) positive -----------------------------------------------------------
    def test_zero_contractor_county_emits_indexable_compliant_page(self):
        # No contractor data exists anywhere in this flow: every county is a
        # "zero contractors" county. Fixture state, fixture profile.
        summary = self.run_fx()
        self.assertEqual(summary["written"], 3 * 4)
        self.assertEqual(summary["skipped_thin"], [])
        for county, trade in (("Alpha", "roofing"), ("Gamma", "windows")):
            slug = glp.county_slug(county, "ZZ")
            page = (self.out / slug / trade / "index.html").read_text(encoding="utf-8")
            self.assertNotRegex(page, r'(?i)<meta[^>]+name="robots"')
            self.assertNotIn("noindex", page.lower())
            self.assertIn("send it to local contractors", page)
            self.assertIn("Alpha County notes" if county == "Alpha" else "Gamma County notes", page)
            notes = page.split("County notes</h2>")[1].split("<h2>")[0]
            self.assertRegex(notes, r"^\s*<p>")
            self.assertNotRegex(notes.replace("<p>", "").replace("</p>", ""), r"[<>]")   # bare <p> only
            glp.compliance_lint(page, f"{slug}/{trade}")  # must not raise
            self.assertIn('<link rel="canonical"', page)
            self.assertEqual(page.count('application/ld+json'), 3)  # JSON-LD kept
        self.assertGreaterEqual(summary["min_strict_unique_words"], glp.MIN_WORDS)
        sm = self.sitemap.read_text(encoding="utf-8")
        self.assertEqual(sm.count("/locations/"), 3 * 4 + 1)   # 12 pages + the /locations/ hub (gh-2893)
        self.assertIn("https://otterquote.com/locations/alpha-county-zz/roofing/", sm)

    def test_indiana_only_counties_with_county_content_emit(self):
        # Indiana's committed profile carries county_content for Marion, Lake, Allen,
        # Hamilton, Hendricks, Johnson, Boone, Hancock, Madison, Morgan, Shelby, Monroe, Delaware, Tippecanoe and St. Joseph roofing only, and city_content for Carmel, Fishers, Noblesville and Westfield roofing (gh-3601). Those nineteen pages clear the strict gate; every other
        # county/trade page is template text shared with other pages and fails it.
        summary = self.run_gen(["IN"])
        self.assertEqual(summary["written"], 25)
        self.assertEqual(len(summary["skipped_thin"]), 92 * 4 - 17)
        self.assertEqual(sorted(summary["paths"]),
                         [("allen-county-in", "roofing"), ("avon-city-in", "roofing"), ("bartholomew-county-in", "roofing"), ("boone-county-in", "roofing"),
                          ("brownsburg-city-in", "roofing"), ("carmel-city-in", "roofing"), ("delaware-county-in", "roofing"),
                          ("fishers-city-in", "roofing"), ("greenwood-city-in", "roofing"), ("hamilton-county-in", "roofing"), ("hancock-county-in", "roofing"),
                          ("hendricks-county-in", "roofing"), ("johnson-county-in", "roofing"),
                          ("lake-county-in", "roofing"), ("madison-county-in", "roofing"),
                          ("marion-county-in", "roofing"), ("monroe-county-in", "roofing"),
                          ("morgan-county-in", "roofing"), ("noblesville-city-in", "roofing"),
                          ("putnam-county-in", "roofing"), ("shelby-county-in", "roofing"),
                          ("st-joseph-county-in", "roofing"), ("tippecanoe-county-in", "roofing"),
                          ("westfield-city-in", "roofing"), ("zionsville-city-in", "roofing")])
        self.assertLess(summary["median_strict_unique_words"], glp.MIN_WORDS)
        self.assertEqual(sorted(p.name for p in self.out.iterdir()),
                         ["allen-county-in", "avon-city-in", "bartholomew-county-in", "boone-county-in", "brownsburg-city-in", "carmel-city-in", "delaware-county-in",
                          "fishers-city-in", "greenwood-city-in", "hamilton-county-in",
                          "hancock-county-in", "hendricks-county-in", "index.html", "johnson-county-in",
                          "lake-county-in", "madison-county-in", "marion-county-in", "monroe-county-in",
                          "morgan-county-in", "noblesville-city-in", "putnam-county-in", "shelby-county-in", "st-joseph-county-in",
                          "tippecanoe-county-in", "westfield-city-in", "zionsville-city-in"])   # index.html = hub (gh-2893)
        self.assertNotEqual(self.sitemap.read_text(encoding="utf-8"), SITEMAP_SEED)

    def test_every_indiana_template_page_passes_the_lint(self):
        # The gate skips Indiana pages before linting, so lint the template
        # output directly: this guards the shared copy against every ban.
        prof = glp.load_profile("IN")
        for c in glp.load_counties("IN"):
            for t in glp.ELIGIBLE_TRADES:
                glp.compliance_lint(glp.build_page(c, t, "2026-01-01", "IN", profile=prof), f"{c}/{t}")

    def test_strict_unique_counts_only_unshared_words(self):
        a = ["a%d" % i for i in range(30)] + ["shared%d" % i for i in range(20)]
        b = ["b%d" % i for i in range(40)] + ["shared%d" % i for i in range(20)]
        ca, cb = glp.strict_unique_counts([a, b])
        # the 20 shared words (all inside shared 8-word shingles) do not count;
        # the 7 words before them ride in shingles that mix unique and shared
        # words, so they stay unique.
        self.assertEqual((ca, cb), (30, 40))
        self.assertEqual(glp.strict_unique_counts([a]), [50])           # compared with nothing
        self.assertEqual(glp.strict_unique_counts([a, a]), [0, 0])      # identical pages
        self.assertEqual(glp.strict_unique_counts([["x", "y"], ["x", "y"]]), [2, 2])  # < 3 words: no shingles

    # (b) negative: under the unique-word floor ------------------------------
    def test_thin_county_emits_no_page(self):
        profile = glp.load_profile("ZZ", self.fx_profiles)

        def thin_for_ohio(county, trade, generated_on, state):
            real = glp.build_page(county, trade, generated_on, state, profile=profile)
            if county != "Alpha":
                return real
            return (
                "<!DOCTYPE html><html><head><title>t</title></head><body><main>"
                "<p>We create a scope of work and send it to local contractors.</p>"
                "</main></body></html>"
            )

        summary = self.run_fx(build_fn=thin_for_ohio)
        self.assertEqual(sorted(summary["skipped_thin"]),
                         sorted(f"alpha-county-zz/{t}" for t in glp.ELIGIBLE_TRADES))
        self.assertFalse((self.out / "alpha-county-zz").exists())
        self.assertNotIn("alpha-county-zz", self.sitemap.read_text(encoding="utf-8"))
        self.assertTrue((self.out / "beta-county-zz" / "roofing" / "index.html").exists())

    # gh-3108: a live page must not be dropped silently ----------------------
    def _thin_alpha(self):
        profile = glp.load_profile("ZZ", self.fx_profiles)

        def build(county, trade, generated_on, state):
            if county != "Alpha":
                return glp.build_page(county, trade, generated_on, state, profile=profile)
            return ("<!DOCTYPE html><html><head><title>t</title></head><body><main>"
                    "<p>We create a scope of work and send it to local contractors.</p>"
                    "</main></body></html>")
        return build

    def _snapshot(self):
        snap = {str(p): (p.stat().st_mtime_ns, p.read_bytes()) for p in self.tmp.rglob("*") if p.is_file()}
        return snap, sorted(str(p) for p in self.tmp.rglob("*"))

    def test_live_page_under_floor_fails_run_and_writes_nothing(self):
        self.run_fx()  # first run: everything live
        live = self.out / "alpha-county-zz" / "roofing" / "index.html"
        self.assertTrue(live.exists())
        before = self._snapshot()
        buf = io.StringIO()
        for dry in (False, True):
            buf = io.StringIO()
            with contextlib.redirect_stdout(buf):
                with self.assertRaises(glp.LivePageDropError):
                    glp.generate(["ZZ"], out_dir=self.out, sitemap_path=self.sitemap,
                                 counties_path=self.fx_counties, profiles_dir=self.fx_profiles,
                                 build_fn=self._thin_alpha(), dry_run=dry)
            out = buf.getvalue()
            self.assertEqual(out.count("LIVE PAGE WOULD BE DROPPED: alpha-county-zz/"), len(glp.ELIGIBLE_TRADES))
            self.assertIn("a live page cannot be dropped silently", out)
            self.assertEqual(self._snapshot(), before)  # no page, hub or sitemap written or touched

    def test_new_page_under_floor_still_skipped_when_not_on_disk(self):
        summary = self.run_fx(build_fn=self._thin_alpha())  # empty out dir: nothing live
        self.assertEqual(sorted(summary["skipped_thin"]),
                         sorted(f"alpha-county-zz/{t}" for t in glp.ELIGIBLE_TRADES))
        self.assertFalse((self.out / "alpha-county-zz").exists())
        self.assertTrue((self.out / "beta-county-zz" / "roofing" / "index.html").exists())

    def test_cli_exits_4_on_live_page_drop(self):
        def boom(*a, **k):
            raise glp.LivePageDropError("x")
        orig, glp.generate = glp.generate, boom
        orig_load, glp.load_allowlist = glp.load_allowlist, lambda *a, **k: ["ZZ"]
        try:
            with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
                with self.assertRaises(SystemExit) as cm:
                    old = sys.argv
                    sys.argv = ["x", "--dry-run"]
                    try:
                        glp.main()
                    finally:
                        sys.argv = old
        finally:
            glp.generate, glp.load_allowlist = orig, orig_load
        self.assertEqual(cm.exception.code, 4)

    def test_identical_county_content_fails_both(self):
        def same(prof):
            prof["county_content"]["Beta"] = json.loads(json.dumps(prof["county_content"]["Alpha"]))
        self.write_profile(same)
        summary = self.run_fx()
        failed = sorted(summary["skipped_thin"])
        self.assertEqual(failed, sorted(f"{c}-county-zz/{t}" for c in ("alpha", "beta") for t in glp.ELIGIBLE_TRADES))
        self.assertEqual(summary["written"], 4)  # Gamma still passes
        self.assertTrue((self.out / "gamma-county-zz" / "roofing" / "index.html").exists())
        self.assertFalse((self.out / "alpha-county-zz").exists())
        self.assertFalse((self.out / "beta-county-zz").exists())

    def test_same_text_on_every_trade_of_a_county_is_shared_and_fails(self):
        def one_string(prof):
            prof["county_content"]["Gamma"] = fixture_content("gamma", "all")  # str: used for every trade
        self.write_profile(one_string)
        summary = self.run_fx()
        self.assertEqual(sorted(summary["skipped_thin"]),
                         sorted(f"gamma-county-zz/{t}" for t in glp.ELIGIBLE_TRADES))
        self.assertEqual(summary["written"], 8)

    def test_boilerplate_and_template_text_never_count(self):
        # Large text shared by every page (nav-like or boilerplate) counts for none of them.
        pad = " ".join("pad%d" % i for i in range(2000))
        page = lambda tail: ("<html><body><main><p>%s</p><p>%s send it to local contractors</p></main></body></html>"
                             % (pad, tail))
        counts = glp.strict_unique_counts([glp.main_words(page("one")), glp.main_words(page("two"))])
        self.assertLess(max(counts), 10)

    # (c) negative: state not on the allow-list ------------------------------
    def test_state_not_on_allowlist_emits_no_page(self):
        summary = self.run_fx(states=[])  # ZZ has data + profile but is not listed
        self.assertEqual(summary["written"], 0)
        self.assertFalse(self.out.exists())
        self.assertEqual(self.sitemap.read_text(encoding="utf-8"), SITEMAP_SEED)

    def test_allowlist_file_driving_generation(self):
        f = self.tmp / "allow.json"
        f.write_text(json.dumps({"states": ["IN"]}), encoding="utf-8")
        self.assertEqual(glp.load_allowlist(f), ["IN"])
        f.write_text(json.dumps({"states": []}), encoding="utf-8")
        self.assertEqual(glp.load_allowlist(f), [])

    # sitemap safety: a non-repo out_dir never touches the repo sitemap -------
    def test_non_repo_out_dir_leaves_repo_sitemap_byte_identical(self):
        repo_sitemap = REPO_ROOT / "sitemap.xml"
        before = repo_sitemap.read_bytes()
        out = self.tmp / "elsewhere" / "locations"
        quiet(glp.generate, [], out_dir=out)
        quiet(glp.generate, ["ZZ"], out_dir=out, counties_path=self.fx_counties, profiles_dir=self.fx_profiles)
        self.assertEqual(repo_sitemap.read_bytes(), before)
        own = self.tmp / "elsewhere" / "sitemap.xml"
        self.assertTrue(own.exists())
        self.assertEqual(own.read_text(encoding="utf-8").count("/locations/"), 3 * 4 + 1)   # + hub (gh-2893)
        self.assertEqual(glp.resolve_sitemap_path(out), own)
        self.assertEqual(glp.resolve_sitemap_path(glp.LOCATIONS_DIR), glp.SITEMAP_PATH)

    def test_generated_page_labels_and_jsonld_shape(self):
        prof = glp.load_profile("IN")
        page = glp.build_page("Ohio", "windows", "2026-01-01", "IN", profile=prof)
        self.assertIn("Comparing Window Bids in Ohio County, Indiana", page)
        self.assertNotIn("Windows Bids", page)
        blocks = re.findall(r'<script type="application/ld\+json">(.*?)</script>', page, flags=re.DOTALL)
        docs = [json.loads(b) for b in blocks]
        org = [d for d in docs if d["@type"] == "Organization"][0]
        self.assertNotIn("areaServed", org)
        self.assertEqual(org["@id"], "https://otterquote.com/#organization")
        self.assertFalse([d for d in docs if d["@type"] == "LocalBusiness"])
        svc = [d for d in docs if d["@type"] == "Service"][0]
        self.assertIn("areaServed", svc)
        for d in docs:
            self.assertNotIn("their written bids", json.dumps(d))

    def test_no_outcome_promise_in_generated_copy(self):
        prof = glp.load_profile("IN")
        for trade in glp.ELIGIBLE_TRADES:
            page = glp.build_page("Ohio", trade, "2026-01-01", "IN", profile=prof)
            for bad in ("their written bids", "bids that come back", "compare the written bids",
                        "most common storm-related insurance claim"):
                self.assertNotIn(bad, page)

    def test_cross_page_uniqueness_metric(self):
        a = ["w%d" % i for i in range(30)]
        b = a[:15] + ["x%d" % i for i in range(15)]
        sa, sb = glp.shingles(a), glp.shingles(b)
        shares = glp.cross_page_uniqueness([sa, sb])
        self.assertTrue(0 < shares[0] < 1 and 0 < shares[1] < 1)
        self.assertEqual(glp.cross_page_uniqueness([sa]), [1.0])
        summary = self.run_fx()
        self.assertIsNotNone(summary["min_unshared_shingles"])
        self.assertLessEqual(summary["min_unshared_shingles"], summary["median_unshared_shingles"])

    def test_generated_pages_link_only_to_existing_locations_urls(self):
        # R1 (review of #2482): every internal /locations/ href and every JSON-LD URL under
        # /locations/ must be the page's own canonical or another generated page.
        self.run_fx()
        pages = sorted(self.out.glob("*/*/index.html"))
        self.assertGreater(len(pages), 0)
        urls = {f"{glp.SITE_BASE}/locations/{p.parent.parent.name}/{p.parent.name}/" for p in pages}
        urls.add(glp.HUB_URL)   # the hub (gh-2893) is a generated /locations/ URL too
        self.assertTrue((self.out / "index.html").is_file())
        def walk(o):
            if isinstance(o, dict):
                for v in o.values():
                    yield from walk(v)
            elif isinstance(o, list):
                for v in o:
                    yield from walk(v)
            elif isinstance(o, str):
                yield o
        for p in pages:
            own = f"{glp.SITE_BASE}/locations/{p.parent.parent.name}/{p.parent.name}/"
            html_text = p.read_text(encoding="utf-8")
            found = []
            for h in re.findall(r'href="([^"]*)"', html_text):
                if h.startswith("/locations") or h.startswith(glp.SITE_BASE + "/locations"):
                    found.append(h if h.startswith("http") else glp.SITE_BASE + h)
            for blk in re.findall(r'<script type="application/ld\+json">(.*?)</script>', html_text, re.S):
                for sv in walk(json.loads(blk)):
                    if sv.startswith(glp.SITE_BASE + "/locations"):
                        found.append(sv)
            self.assertIn(own, found)  # canonical / breadcrumb self-reference is present
            for u in found:
                with self.subTest(page=str(p.relative_to(self.out)), url=u):
                    self.assertIn(u, urls)

    def test_service_jsonld_name_equals_h1_and_nav_logo_file_exists(self):
        # Legal-read carry-forward (#2422 5965730069 item 1): Service name == visible H1.
        # Nav logo: the <img> in the page's nav script must point at a file that exists in the repo.
        self.run_fx()
        pages = sorted(self.out.glob("*/*/index.html"))
        self.assertGreater(len(pages), 0)
        import html as _html
        for p in pages:
            text = p.read_text(encoding="utf-8")
            h1 = _html.unescape(re.search(r"<h1>(.*?)</h1>", text, re.S).group(1)).strip()
            names = []
            for blk in re.findall(r'<script type="application/ld\+json">(.*?)</script>', text, re.S):
                d = json.loads(blk)
                if isinstance(d, dict) and d.get("@type") == "Service":
                    names.append(d["name"])
            with self.subTest(page=str(p.relative_to(self.out))):
                self.assertEqual(names, [h1])
                for src in re.findall(r'<img src="(/img/[^"]+)"', text):
                    self.assertTrue((REPO_ROOT / src.lstrip("/")).is_file(), src)

    # (d) committed allow-list states have committed profiles --------------------------------------
    def test_committed_allowlist_states_have_committed_profiles(self):
        # Invariant (replaces the launch-day "allow-list is empty" pin): every state on the
        # committed allow-list loads, has a committed profile, and is not a D-344 blocked state.
        data = json.loads((REPO_ROOT / "data" / "location-pages-state-allowlist.json").read_text(encoding="utf-8"))
        states = glp.load_allowlist()
        self.assertEqual(states, [s.strip().upper() for s in data["states"]])
        for st in states:
            with self.subTest(st):
                self.assertTrue((REPO_ROOT / "data" / "location-state-profiles" / f"{st}.json").is_file())
                glp.load_profile(st)  # raises StateConfigError if malformed
                self.assertNotIn(st, ("FL", "LA", "TX"))

    def test_committed_generated_pages_belong_to_allowlisted_states(self):
        # Invariant: no page is committed under locations/ for a state that is not on the allow-list.
        allowed = {s.lower() for s in glp.load_allowlist()}
        loc = REPO_ROOT / "locations"
        if loc.is_dir():
            for d in sorted(p for p in loc.iterdir() if p.is_dir()):
                with self.subTest(d.name):
                    self.assertIn(d.name.rsplit("-", 1)[-1], allowed)

    def test_empty_allowlist_emits_nothing(self):
        # Injected empty allow-list file (not the committed one).
        empty = self.tmp / "empty-allow.json"
        empty.write_text(json.dumps({"states": []}), encoding="utf-8")
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            summary = glp.generate(glp.load_allowlist(empty), out_dir=self.out, sitemap_path=self.sitemap)
        self.assertEqual(summary["written"], 0)
        self.assertIn("allow-list is empty", buf.getvalue())
        self.assertFalse(self.out.exists())

    # state support is explicit, never silent --------------------------------
    def test_allowlisted_state_without_profile_is_an_explicit_error(self):
        with self.assertRaises(glp.StateConfigError) as cm:
            # OH has county data; the injected profiles dir holds only the ZZ fixture, so OH has no profile.
            self.run_gen(["OH"], profiles_dir=self.fx_profiles)
        self.assertIn("no state profile", str(cm.exception))
        self.assertFalse(self.out.exists())

    def test_allowlisted_state_without_county_data_is_an_explicit_error(self):
        f = self.tmp / "counties.json"
        f.write_text(json.dumps({"states": [{"code": "AL", "counties": ["Autauga"]}]}), encoding="utf-8")
        with self.assertRaises(glp.StateConfigError) as cm:
            self.run_gen(["IN"], counties_path=f)
        self.assertIn("no county data", str(cm.exception))

    def test_bad_allowlist_code_is_rejected(self):
        f = self.tmp / "allow.json"
        f.write_text(json.dumps({"states": ["indiana"]}), encoding="utf-8")
        with self.assertRaises(glp.StateConfigError):
            glp.load_allowlist(f)

    def test_indiana_profile_matches_county_data(self):
        prof = glp.load_profile("IN")
        self.assertEqual(sorted(glp.load_counties("IN")), sorted(prof["county_region"]))
        self.assertEqual(len(prof["county_region"]), 92)
        self.assertEqual(prof["name"], "Indiana")
        self.assertEqual(set(prof["region_label"]), {"northern", "central", "southern"})

    def test_committed_profiles_are_well_formed_and_match_their_filename(self):
        # Invariant (replaces "only IN.json"): every committed profile loads; load_profile enforces code == filename.
        for p in sorted((REPO_ROOT / "data" / "location-state-profiles").glob("*.json")):
            with self.subTest(p.name):
                glp.load_profile(p.stem)  # raises StateConfigError if malformed or if "code" != filename

    def test_malformed_profiles_are_explicit_errors_before_any_write(self):
        cases = {
            "not json": None,
            "wrong code": lambda p: p.update(code="QQ"),
            "no name": lambda p: p.pop("name"),
            "no regions": lambda p: p.update(regions={}),
            "empty climate": lambda p: p["regions"]["north"].update(climate=[]),
            "climate lacks {county}": lambda p: p["regions"]["north"].update(climate=["no placeholder here"]),
            "bad placeholder": lambda p: p["regions"]["north"].update(climate=["{county} {nope}"]),
            "county in two regions": lambda p: p["regions"]["south"].update(counties=["Gamma", "Alpha"]),
            "county unmapped": lambda p: p["regions"]["south"].update(counties=["Gamma"]) or p["regions"]["north"].update(counties=["Alpha"]),
        }
        for label, mutate in cases.items():
            with self.subTest(label):
                if mutate is None:
                    (self.fx_profiles / "ZZ.json").write_text("{not json", encoding="utf-8")
                else:
                    self.write_profile(mutate)
                with self.assertRaises(glp.StateConfigError):
                    self.run_fx()
                self.assertFalse(self.out.exists())

    def test_malformed_county_content_is_an_explicit_error(self):
        cases = {
            "unknown county": lambda p: p["county_content"].update(Nowhere="<p>x</p>"),
            "unknown trade": lambda p: p["county_content"]["Alpha"].update(plumbing="<p>x</p>"),
            "empty string": lambda p: p["county_content"].update(Alpha="  "),
            "empty trade text": lambda p: p["county_content"]["Alpha"].update(roofing=""),
            "wrong type": lambda p: p["county_content"].update(Alpha=5),
            "not an object": lambda p: p.update(county_content=["x"]),
        }
        for label, mutate in cases.items():
            with self.subTest(label):
                self.write_profile(mutate)
                with self.assertRaises(glp.StateConfigError):
                    self.run_fx()
                self.assertFalse(self.out.exists())

    def test_first_level_repo_dir_or_repo_root_out_dir_is_refused(self):
        repo_sitemap = REPO_ROOT / "sitemap.xml"
        before = repo_sitemap.read_bytes()
        under = REPO_ROOT / "preview-locations-test"
        self.assertFalse(under.exists())
        for out in (under, REPO_ROOT):
            with self.subTest(out=str(out)):
                with self.assertRaises(glp.StateConfigError) as cm:
                    quiet(glp.generate, ["ZZ"], out_dir=out, counties_path=self.fx_counties,
                          profiles_dir=self.fx_profiles)
                self.assertIn("REFUSED", str(cm.exception))
                with self.assertRaises(glp.StateConfigError):
                    quiet(glp.generate, [], out_dir=out)
                self.assertEqual(repo_sitemap.read_bytes(), before)
        self.assertFalse(under.exists())
        # an explicit sitemap path is honoured (and the repo sitemap still untouched)
        own = self.tmp / "own-sitemap.xml"
        quiet(glp.generate, ["ZZ"], out_dir=self.tmp / "o3" / "locations", sitemap_path=own,
              counties_path=self.fx_counties, profiles_dir=self.fx_profiles)
        self.assertEqual(own.read_text(encoding="utf-8").count("/locations/"), 13)   # 12 pages + hub (gh-2893)
        self.assertEqual(repo_sitemap.read_bytes(), before)

    # round 5 --------------------------------------------------------------------
    def test_explicit_sitemap_path_equal_to_repo_sitemap_is_refused_unless_repo_locations(self):
        repo_sitemap = REPO_ROOT / "sitemap.xml"
        before = repo_sitemap.read_bytes()
        with self.assertRaises(glp.StateConfigError) as cm:
            quiet(glp.generate, ["ZZ"], out_dir=self.tmp / "o" / "locations", sitemap_path=repo_sitemap,
                  counties_path=self.fx_counties, profiles_dir=self.fx_profiles)
        self.assertNotIn(str(repo_sitemap), str(cm.exception))   # message does not point at the repo file
        self.assertNotIn("Pass an explicit", str(cm.exception))
        self.assertFalse((self.tmp / "o").exists())
        self.assertEqual(repo_sitemap.read_bytes(), before)
        # a path that merely RESOLVES to it (relative / dotted) is refused too
        sneaky = REPO_ROOT / "tools" / ".." / "sitemap.xml"
        with self.assertRaises(glp.StateConfigError):
            glp.resolve_sitemap_path(self.tmp / "o" / "locations", sneaky)
        # allowed when out_dir is the repo's locations/ (resolve only: nothing is written)
        self.assertEqual(glp.resolve_sitemap_path(glp.LOCATIONS_DIR, repo_sitemap), repo_sitemap)

    def test_explicit_sitemap_inside_repo_tree_is_refused_unless_repo_locations(self):
        out = self.tmp / "o" / "locations"
        for inside in (REPO_ROOT / "tools" / "sitemap.xml", REPO_ROOT / "locations" / "sitemap.xml",
                       REPO_ROOT / "data" / "x" / "sm.xml"):
            with self.subTest(inside=str(inside)):
                with self.assertRaises(glp.StateConfigError):
                    glp.resolve_sitemap_path(out, inside)
        self.assertEqual(glp.resolve_sitemap_path(out, self.tmp / "ok.xml"), self.tmp / "ok.xml")
        # with out_dir == the repo's locations/, an explicit path is accepted (resolve only)
        self.assertEqual(glp.resolve_sitemap_path(glp.LOCATIONS_DIR, REPO_ROOT / "tools" / "sitemap.xml"),
                         REPO_ROOT / "tools" / "sitemap.xml")

    def test_hardlink_to_the_repo_sitemap_is_refused(self):
        import os
        # A directory on the same filesystem as the repo but OUTSIDE the repo tree
        # (its parent), so only the hardlink check, not the inside-repo check, can refuse.
        try:
            link = pathlib.Path(tempfile.mkdtemp(dir=str(REPO_ROOT.parent)))
        except OSError as exc:
            self.skipTest(f"no writable directory beside the repo: {exc}")
        try:
            hl = link / "sitemap.xml"
            try:
                os.link(REPO_ROOT / "sitemap.xml", hl)
            except OSError as exc:
                self.skipTest(f"cannot hardlink on this filesystem: {exc}")
            before = (REPO_ROOT / "sitemap.xml").read_bytes()
            with self.assertRaises(glp.StateConfigError):
                glp.resolve_sitemap_path(self.tmp / "o" / "locations", hl)
            # derived hardlink: a sitemap.xml next to out_dir that is the repo file
            out = link / "locations"
            with self.assertRaises(glp.StateConfigError):
                glp.resolve_sitemap_path(out)
            self.assertEqual((REPO_ROOT / "sitemap.xml").read_bytes(), before)
        finally:
            for f in link.iterdir():
                f.unlink()
            link.rmdir()

    def test_derived_sitemap_inside_the_repo_tree_is_refused(self):
        for out in (REPO_ROOT / "tools" / "x" / "locations",      # -> tools/x/sitemap.xml
                    REPO_ROOT / "locations" / "sub",              # -> locations/sitemap.xml
                    REPO_ROOT / "tools" / "locations",            # -> tools/sitemap.xml
                    REPO_ROOT):
            with self.subTest(out=str(out)):
                with self.assertRaises(glp.StateConfigError):
                    glp.resolve_sitemap_path(out)
        # outside the repo tree is fine
        self.assertEqual(glp.resolve_sitemap_path(self.tmp / "z" / "locations"), self.tmp / "z" / "sitemap.xml")

    def test_single_county_state_without_county_content_emits_nothing(self):
        solo_counties = self.tmp / "solo-counties.json"
        solo_counties.write_text(json.dumps({"states": [{"code": "ZZ", "counties": ["Solo"]}]}), encoding="utf-8")
        def solo_profile(with_content):
            prof = json.loads(json.dumps(FIXTURE_PROFILE))
            prof["regions"] = {"north": {"label": "northern Zedland", "counties": ["Solo"],
                                         "climate": [FIXTURE_CLIMATE % "northern"]}}
            prof["county_content"] = ({"Solo": {t: fixture_content("Solo", t) for t in glp.ELIGIBLE_TRADES}}
                                      if with_content else {})
            (self.fx_profiles / "ZZ.json").write_text(json.dumps(prof), encoding="utf-8")
        solo_profile(False)
        summary = self.run_gen(["ZZ"], counties_path=solo_counties, profiles_dir=self.fx_profiles)
        self.assertEqual(summary["written"], 0)
        self.assertLess(summary["min_strict_unique_words"], 100)   # template counted as shared
        self.assertFalse(self.out.exists())
        solo_profile(True)                                         # real county content still passes
        summary = self.run_gen(["ZZ"], counties_path=solo_counties, profiles_dir=self.fx_profiles)
        self.assertEqual(summary["written"], 4)

    def test_repeated_paragraph_counts_once(self):
        para = ["w%d" % i for i in range(52)]
        page = para * 14
        self.assertLess(glp.strict_unique_counts([page, ["other"] * 9])[0], 120)
        self.assertEqual(glp.strict_unique_counts([para * 1, ["other"] * 9])[0], 52)

        def repeated(prof):
            para = " ".join(VOCAB[100:140])
            prof["county_content"]["Alpha"] = {t: "\n\n".join([para] * 14) for t in glp.ELIGIBLE_TRADES}
        self.write_profile(repeated)
        summary = self.run_fx()
        self.assertIn("alpha-county-zz/roofing", summary["skipped_thin"])

    def test_hidden_text_never_counts_and_is_rejected_in_county_content(self):
        words = " ".join("hid%d" % i for i in range(100))
        for wrapper in ('<div hidden>%s</div>', '<div aria-hidden="true">%s</div>',
                        '<p style="display:none">%s</p>', '<p style="color:red; visibility: hidden">%s</p>',
                        '<noscript>%s</noscript>', '<div hidden><div><span>%s</span></div></div>'):
            with self.subTest(wrapper=wrapper):
                page = "<main><p>visible words here</p>%s</main>" % (wrapper % words)
                self.assertEqual(glp.main_words(page), ["visible", "words", "here"])
        for bad in ('<div hidden>x</div>', '<p style="display:none">x</p>', '<p style="visibility:hidden">x</p>',
                    '<p style="font-size:0">x</p>', '<span class="sr-only">x</span>',
                    '<span class="Visually-Hidden">x</span>', '<p style="position:absolute;left:-9999px">x</p>',
                    '<p style="clip: rect(0,0,0,0)">x</p>', '<p style="COLOR:#FFF">x</p>',
                    '<p style="color: #ffffff">x</p>'):
            with self.subTest(bad=bad):
                self.write_profile(lambda p: p["county_content"]["Alpha"].update(roofing=bad))
                with self.assertRaises(glp.StateConfigError):
                    self.run_fx()
                self.assertFalse(self.out.exists())

    # round 7: county_content is plain text ---------------------------------------
    HIDDEN_STYLES = (
        "font-size:0px", "color:transparent", "text-indent:-9999px", "opacity:.01",
        "color:rgb(255,255,255)", "color:hsl(0,0%,100%)", "color:#FEFEFE",
        "position:absolute;top:-9999px", "position:absolute;left:-999em", "transform:scale(0)",
        "width:0;height:0", "max-height:0;overflow:auto", "filter:opacity(0)", "clip-path:inset(50%)",
        "font-size:1px", "dis\\play:none", "color&#58;white", "display:none", "visibility:hidden",
    )

    def test_county_content_with_hidden_styles_is_rejected_at_load_and_writes_nothing(self):
        for style in self.HIDDEN_STYLES:
            for form in ('<p style="%s">hidden words</p>', '<span class="x" style=\'%s\'>hidden words</span>',
                         "<div style=%s>hidden words</div>"):
                payload = form % style
                with self.subTest(payload=payload):
                    self.write_profile(lambda p, payload=payload: p["county_content"]["Alpha"].update(roofing=payload))
                    with self.assertRaises(glp.StateConfigError):
                        self.run_fx()
                    self.assertFalse(self.out.exists())
        # the same property text WITHOUT markup is plain words (escaped, harmless), except where it
        # carries a forbidden character; entity-encoded and backslash-escaped forms are rejected outright
        for forbidden in ("color&#58;white", "dis\\play:none", "{display:none}", "a < b", "a > b", "tom & jerry"):
            with self.subTest(forbidden=forbidden):
                self.write_profile(lambda p, f=forbidden: p["county_content"]["Alpha"].update(roofing=f))
                with self.assertRaises(glp.StateConfigError):
                    self.run_fx()

    def test_county_content_ordinary_words_are_accepted_and_escaped(self):
        text = "Hidden hail damage is common after storms. It's often missed.\n\nA second paragraph about \"permits\"."
        self.write_profile(lambda p: p["county_content"]["Alpha"].update(roofing=text))
        prof = glp.load_profile("ZZ", self.fx_profiles)
        page = glp.build_page("Alpha", "roofing", "x", "ZZ", profile=prof)
        notes = page.split("County notes</h2>")[1].split("<h2>")[0]
        self.assertEqual(notes.count("<p>"), 2)
        self.assertIn("Hidden hail damage is common after storms.", notes)
        self.assertNotRegex(notes, r"<(?!/?p>)")             # no tag but bare <p>
        self.assertEqual(glp.main_words(page).count("hidden"), 1)   # ordinary word counts as a word

    def test_county_content_rejects_markup_free_but_forbidden_characters(self):
        for bad in ("braces {x}", "back\\slash", "null\x00byte", "bell\x07"):
            with self.subTest(bad=bad):
                self.write_profile(lambda p, b=bad: p["county_content"]["Alpha"].update(roofing=b))
                with self.assertRaises(glp.StateConfigError):
                    self.run_fx()

    def test_lint_failure_on_any_page_leaves_zero_pages_and_no_sitemap_change(self):
        profile = glp.load_profile("ZZ", self.fx_profiles)

        def bad_last(county, trade, generated_on, state):
            page = glp.build_page(county, trade, generated_on, state, profile=profile)
            if (county, trade) == ("Gamma", "windows"):          # the very last page built
                page = page.replace("</main>", "<p>Our contractors will call.</p></main>")
            return page

        with self.assertRaises(glp.ComplianceError):
            self.run_fx(build_fn=bad_last)
        self.assertFalse(self.out.exists())
        self.assertEqual(self.sitemap.read_text(encoding="utf-8"), SITEMAP_SEED)

    def test_article_agrees_with_county_name(self):
        prof = glp.load_profile("IN")
        seen = set()
        for county, trade in (("Allen", "roofing"), ("Elkhart", "siding"), ("Ohio", "gutters"), ("Union", "windows"),
                              ("Marion", "roofing"), ("Lake", "siding")):
            for t in glp.ELIGIBLE_TRADES:
                page = glp.build_page(county, t, "x", "IN", profile=prof)
                self.assertNotRegex(page, r"\ba [AEIOUaeiou]\w* County project")
                self.assertNotRegex(page, r"\ban [^AEIOUaeiou\s]\w* County project")
                if f"works for an {county} County project" in page:
                    seen.add(county)
        self.assertTrue(seen & {"Allen", "Elkhart", "Ohio", "Union"})

    def test_blocked_states_are_refused_in_any_case(self):
        for st in ("tx", "Fl", "lA"):
            with self.subTest(st):
                with self.assertRaises(glp.StateConfigError) as cm:
                    self.run_fx(states=(st,))
                self.assertIn("D-344", str(cm.exception))
                self.assertNotIn("no state profile", str(cm.exception))
                f = self.tmp / "allow-lc.json"
                f.write_text(json.dumps({"states": [st]}), encoding="utf-8")
                with self.assertRaises(glp.StateConfigError) as cm:
                    glp.load_allowlist(f)
                self.assertIn("D-344", str(cm.exception))

    def test_round8_invisible_characters_rejected_in_county_content(self):
        for ch in ("\u200b", "\u200c", "\u200d", "\u200e", "\u200f", "\u202a", "\u202c", "\u202e", "\u2060",
                   "\u2062", "\u2064", "\u206f", "\ufeff", "\U000e0041", "\ufe0f", "\U000e0100", "\u034f",
                   "\u00ad", "\u2800", "\u3164", "\u0301", "\u2028", "\ue000", "\x7f", "\u180e"):
            with self.subTest(ch=hex(ord(ch))):
                self.write_profile(lambda p, c=ch: p["county_content"]["Alpha"].update(roofing=f"wor{c}d text"))
                with self.assertRaises(glp.StateConfigError):
                    self.run_fx()
                self.assertFalse(self.out.exists())
        # visible non-ASCII text is fine
        self.write_profile(lambda p: p["county_content"]["Alpha"].update(
            roofing="Caf\u00e9 \u2014 it\u2019s \u201cquoted\u201d \u2026"))
        glp.load_profile("ZZ", self.fx_profiles)

    def test_round8_profile_strings_with_markup_are_rejected(self):
        for mutate in (lambda p: p["regions"]["north"].update(label="northern <b>Zedland</b>"),
                       lambda p: p["regions"]["north"].update(climate=["{county} <i>x</i>"]),
                       lambda p: p["regions"]["north"].update(climate=["{county} a &amp; b"]),
                       lambda p: p["regions"]["north"].update(climate=["{county} wor\u200bd"]),
                       lambda p: p.update(name="Zed<script>")):
            self.write_profile(mutate)
            with self.assertRaises(glp.StateConfigError):
                self.run_fx()
            self.assertFalse(self.out.exists())

    @staticmethod
    def boilerplate_words(n=650):
        return list(VOCAB[:n])

    def zw_page(self, county, trade, generated_on, state):
        """A page whose 650-word boilerplate is identical everywhere except that a zero-width
        space is inserted inside words at page-specific positions. Bypasses the profile on purpose."""
        words = self.boilerplate_words()
        k = (sum(map(ord, county + trade)) % 5) + 1
        varied = [w[:k] + "\u200b" + w[k:] if i % 3 == 0 else w for i, w in enumerate(words)]
        body = " ".join(varied)
        return ("<!DOCTYPE html><html><head><title>t</title></head><body><main>"
                "<p>We create a scope of work and send it to local contractors.</p><p>%s</p></main></body></html>"
                % body)

    def test_round8_zero_width_varied_boilerplate_writes_zero_pages(self):
        summary = self.run_fx(build_fn=self.zw_page)
        self.assertEqual(summary["written"], 0)
        self.assertFalse(self.out.exists())
        self.assertEqual(self.sitemap.read_text(encoding="utf-8"), SITEMAP_SEED)
        # the words as the gate sees them are identical across pages
        a = glp.main_words(self.zw_page("Alpha", "roofing", "x", "ZZ"))
        b = glp.main_words(self.zw_page("Beta", "siding", "x", "ZZ"))
        self.assertEqual(a, b)
        # combining-mark and homoglyph variation fold away too
        self.assertEqual(glp.main_words("<main>r\u00e9ady \u0440aint</main>"), glp.main_words("<main>ready paint</main>"))

    def merge_profile(self, token_for):
        """Same 650-word boilerplate for every county and trade, with a mail-merge token every 6 words."""
        base = self.boilerplate_words()

        def text(county, trade):
            out = []
            for i, w in enumerate(base):
                out.append(w)
                if i % 6 == 5:
                    out.append(token_for(county, trade))
            return " ".join(out)

        def mutate(prof):
            prof["county_content"] = {c: {t: text(c, t) for t in glp.ELIGIBLE_TRADES}
                                      for c in ("Alpha", "Beta", "Gamma")}
        self.write_profile(mutate)

    def test_round8_mail_merge_tokens_do_not_make_boilerplate_unique(self):
        cases = {
            "county-trade compound": lambda c, t: f"{c}-{t}",
            "county-trade compound with trade label": lambda c, t: f"{c}-{t.capitalize()}",
            "county alone": lambda c, t: c,
            "county possessive": lambda c, t: f"{c}'s",
            "trade alone": lambda c, t: t,
            "trade singular synonym": lambda c, t: {"roofing": "roof", "siding": "sider", "gutters": "gutter",
                                                     "windows": "window"}[t],
            "county and trade separate": lambda c, t: f"{c} {t}",
            "county and trade underscore/slash": lambda c, t: f"{c}_{t}/{c}",
            "state name": lambda c, t: "Zedland",
            "all three": lambda c, t: f"Zedland-{c}-{t}",
        }
        for label, fn in cases.items():
            with self.subTest(label):
                self.merge_profile(fn)
                if self.out.exists():
                    import shutil
                    shutil.rmtree(self.out)
                summary = self.run_fx()
                self.assertEqual(summary["written"], 0, label)
                self.assertFalse(self.out.exists())
        # control: genuinely different per-county and per-trade text still passes
        self.write_profile(lambda p: None)
        summary = self.run_fx()
        self.assertEqual(summary["written"], 12)
        self.assertGreaterEqual(summary["min_strict_unique_words"], glp.MIN_WORDS)

    def test_round8_page_mask_unit(self):
        mask = glp.StateMask("ZZ", "Zedland", ["St. Joseph", "Adams"], ["northern Zedland"])
        self.assertEqual(glp.main_words("<main>St. Joseph-roofing joseph's Zedland windows ZZ northern</main>", mask),
                         ["countyname", "countyname", "tradename", "countyname", "statename", "tradename",
                          "statename", "regionname"])

    GATE_COUNTIES = ("Alpha", "Beta", "Gamma")

    def junk_profile(self, junk_fn, every=7, n=773):
        """Same n-word visible boilerplate on every county x trade page (which alone writes 0
        pages), with one junk token per `every` words. junk_fn(county, trade, k, page_index)."""
        base = list(VOCAB[:n]) if n <= len(VOCAB) else [VOCAB[i % len(VOCAB)] for i in range(n)]
        index = {(c, t): i for i, (c, t) in enumerate((c, t) for c in self.GATE_COUNTIES for t in glp.ELIGIBLE_TRADES)}

        def text(c, t):
            out, k = [], 0
            for i, w in enumerate(base):
                out.append(w)
                if i % every == every - 1:
                    out.append(junk_fn(c, t, k, index[(c, t)]))
                    k += 1
            return " ".join(out)

        def mutate(prof):
            prof["county_content"] = {c: {t: text(c, t) for t in glp.ELIGIBLE_TRADES} for c in self.GATE_COUNTIES}
        self.write_profile(mutate)

    def assert_writes_nothing(self, label):
        import shutil
        if self.out.exists():
            shutil.rmtree(self.out)
        summary = self.run_fx()
        self.assertEqual(summary["written"], 0, label)
        self.assertFalse(self.out.exists(), label)

    def test_round9_per_page_junk_tokens_write_zero_pages(self):
        rnd = _random.Random(9)
        letters = "bcdfghjklmnpqrstvwxz"
        cases = {
            "page index every 7 words": (lambda c, t, k, i: str(i), 7),
            "page index every 4 words": (lambda c, t, k, i: str(i), 4),
            "random 4-digit number": (lambda c, t, k, i: str(rnd.randrange(1000, 10000)), 7),
            "date 2026-MM-DD": (lambda c, t, k, i: "2026-%02d-%02d" % (1 + (i + k) % 12, 1 + (i * 3 + k) % 28), 7),
            "county+trade joined, no separator": (lambda c, t, k, i: f"{c}{t.capitalize()}", 7),
            "trade+county joined (reverse)": (lambda c, t, k, i: f"{t.capitalize()}{c}", 7),
            "county + 'ville' join": (lambda c, t, k, i: f"{c}ville", 7),
            "county lower+trade lower joined": (lambda c, t, k, i: f"{c.lower()}{t}", 4),
            "random letter strings": (lambda c, t, k, i: "".join(rnd.choice(letters) for _ in range(7)), 7),
            "letters+digits ids": (lambda c, t, k, i: f"id{i}x{k}", 5),
        }
        for label, (fn, every) in cases.items():
            with self.subTest(label):
                self.junk_profile(fn, every=every)
                self.assert_writes_nothing(label)

    def test_round9_old_routes_still_hold(self):
        # zero-width characters, separated tokens and repetition
        self.run_fx()   # sanity: the fixture itself writes pages
        self.junk_profile(lambda c, t, k, i: f"{c} {t}")                       # separated county and trade
        self.assert_writes_nothing("separated tokens")
        self.junk_profile(lambda c, t, k, i: f"{c}-{t}", every=6)              # hyphen compound
        self.assert_writes_nothing("hyphen compound")
        self.write_profile(lambda p: p["county_content"]["Alpha"].update(
            roofing="\n\n".join([" ".join(VOCAB[100:140])] * 14)))            # repetition
        self.assertIn("alpha-county-zz/roofing", self.run_fx()["skipped_thin"])
        page = glp.main_words(self.zw_page("Alpha", "roofing", "x", "ZZ"))
        self.assertEqual(page, glp.main_words(self.zw_page("Beta", "siding", "x", "ZZ")))

    def test_round9_homoglyphs_outside_the_fold_table_are_rejected_at_load(self):
        glyphs = {"armenian o": "\u0585", "armenian u": "\u057d", "armenian n": "\u0578", "armenian h": "\u0570",
                  "armenian c": "\u0581", "armenian z": "\u0566", "latin alpha": "\u0251", "latin iota": "\u0269",
                  "cyrillic ge": "\u0433", "cyrillic u": "\u04af", "cyrillic we": "\u051d", "greek omicron": "\u03bf",
                  "cyrillic a": "\u0430", "latin small capital": "\u1d0f", "fullwidth-ok-but-ipa": "\u0261"}
        for label, ch in glyphs.items():
            with self.subTest(label):
                self.write_profile(lambda p, c=ch: p["county_content"]["Alpha"].update(roofing=f"R{c}ofers wait"))
                with self.assertRaises(glp.StateConfigError):
                    self.run_fx()
                self.assertFalse(self.out.exists())
        # the same letters in labels, climate and the state name
        for mutate in (lambda p: p["regions"]["north"].update(label="n\u0585rthern"),
                       lambda p: p["regions"]["north"].update(climate=["{county} sits h\u0585re"]),
                       lambda p: p.update(name="Z\u0435dland")):
            self.write_profile(mutate)
            with self.assertRaises(glp.StateConfigError):
                self.run_fx()
        # accented Latin letters, digits and typographic punctuation are fine
        self.write_profile(lambda p: p["county_content"]["Alpha"].update(
            roofing="Caf\u00e9 \u00fcber na\u00efve \u00f8re \u00df \u00ff 1969 \u2019 \u201c \u201d \u2013 \u2014"))
        glp.load_profile("ZZ", self.fx_profiles)
        self.assertEqual(glp.load_profile("IN")["name"], "Indiana")      # the shipped profile still loads

    def test_round9_token_rules_unit(self):
        mask = glp.StateMask("ZZ", "Zedland", ["Adams", "Wells"], ["north"])
        self.assertEqual(glp.main_words("<main>AdamsRoofing RoofingAdams Adamsville ZedlandNorth consider "
                                        "insider Wells</main>", mask),
                         ["countyname", "countyname", "countyname", "statename", "consider", "insider", "countyname"])
        # digit tokens dropped; single letters become placeholders
        self.assertEqual(glp.main_words("<main>a1 bb 2026-03-14 c 4x7 dd</main>"), ["bb", "letterword", "dd"])

    def test_round10_tokenisation_and_generic_masks(self):
        mask = glp.StateMask("ZZ", "Zedland", ["Adams"], ["north"])
        # hyphens, slashes and underscores separate tokens
        self.assertEqual(glp.main_words("<main>eta-beta/gamma_delta</main>", mask),
                         ["eta", "beta", "gamma", "natoword"])
        self.assertEqual(glp.main_words("<main>two-hundred-thirty-seven twentieth first Charlie delta hotel b k XIV mix</main>",
                                        mask),
                         ["numberword"] * 4 + ["numberword", "numberword", "natoword", "natoword", "natoword",
                                               "letterword", "letterword", "romanword", "romanword"])
        self.assertEqual(glp.main_words("<main>Allen-flashing soffit fascia sash shingles</main>", mask),
                         ["allen", "tradename", "tradename", "tradename", "tradename", "tradename"])
        self.assertEqual(glp.main_words("<main>consider leave</main>", mask), ["consider", "leave"])

    def test_round10_alignment_measure_unit(self):
        base = list(VOCAB[:60])
        # junk every 4 words: runs of 3 still match -> only the junk counts
        pages = [[w for i, w in enumerate(base) for w in ([w] + (["junk%s%d" % (c, i)] if i % 3 == 2 else []))]
                 for c in "abc"]
        pages = [[t.replace("junk", "zq") for t in pg] for pg in pages]
        counts = glp.strict_unique_counts(pages)
        self.assertTrue(all(c <= len(pg) // 4 + 2 for c, pg in zip(counts, pages)), counts)
        # order does not matter: shuffled sentences are still shared
        sentences = [base[i:i + 12] for i in range(0, 60, 12)]
        a = [w for sent in sentences for w in sent]
        b = [w for sent in reversed(sentences) for w in sent]
        self.assertEqual(glp.strict_unique_counts([a, b]), [0, 0])
        # a baseline holding the text makes a lone page's copy of it shared
        self.assertEqual(glp.strict_unique_counts([a], baseline_lists=[b]), [0])
        self.assertEqual(glp.strict_unique_counts([a]), [60])

    def test_round9_genuine_text_still_writes_pages_at_indiana_scale(self):
        """92 counties x 4 trades of genuinely distinct per-page text drawn from a shared vocabulary:
        all 368 pages are written; min/median strict-unique words are recorded."""
        import tempfile as _tf
        counties = glp.load_counties("IN")
        vocab = _make_vocab(3000, 11)
        base = json.loads((REPO_ROOT / "data" / "location-state-profiles" / "IN.json").read_text(encoding="utf-8"))
        rnd = _random.Random(3)

        def text():
            words = [rnd.choice(vocab) for _ in range(640)]
            return "\n\n".join(" ".join(words[i:i + 50]) for i in range(0, 640, 50))
        base["county_content"] = {c: {t: text() for t in glp.ELIGIBLE_TRADES} for c in counties}
        base["cities"], base["city_content"], base["city_sources"] = {}, {}, {}   # county-scale control (gh-3601)
        d = pathlib.Path(_tf.mkdtemp(dir=str(self.tmp)))
        (d / "IN.json").write_text(json.dumps(base), encoding="utf-8")
        summary = quiet(glp.generate, ["IN"], out_dir=self.tmp / "in-out" / "locations",
                        profiles_dir=d, dry_run=True)
        self.assertEqual(summary["written"], 368)
        self.assertGreaterEqual(summary["min_strict_unique_words"], glp.MIN_WORDS)
        print("\n[round 9 control] Indiana-scale genuine text: written %d, strict-unique min %s / median %s"
              % (summary["written"], summary["min_strict_unique_words"], summary["median_strict_unique_words"]),
              file=sys.stderr)

    # round 10: insertion-tolerant measure ----------------------------------------------
    NUM = ("zero one two three four five six seven eight nine ten eleven twelve").split()

    @classmethod
    def spelled(cls, i):
        words = []
        if i >= 100:
            words += [cls.NUM[i // 100], "hundred"]
            i %= 100
        if i >= 20:
            words += [["twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"][i // 10 - 2]]
            i %= 10
            if i:
                words.append(cls.NUM[i])
        elif i or not words:
            words.append(["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven",
                          "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"][i])
        return words

    ADJ = ("flashing", "soffit", "fascia", "sash")
    NATO_WORDS = "alfa bravo charlie delta echo foxtrot golf hotel india juliet".split()

    def test_round10_identity_tokens_from_ordinary_words_write_zero_pages(self):
        cases = {
            "hyphenated spelled index every 7": (lambda c, t, k, i: "-".join(self.spelled(i * 17 + 3)), 7),
            "spelled index every 4": (lambda c, t, k, i: " ".join(self.spelled(i * 17 + 3)), 4),
            "NATO index every 5": (lambda c, t, k, i: " ".join(self.NATO_WORDS[int(d)] for d in str(i * 7 + 11)), 5),
            "spaced letter code every 5": (lambda c, t, k, i: f"{chr(97 + i % 26)} {chr(97 + (i * 5) % 26)}", 5),
            "neighbouring county+trade word every 7": (lambda c, t, k, i: f"Allen-{self.ADJ[(i + k) % 4]}", 7),
            "neighbouring county+trade pair every 6": (lambda c, t, k, i: f"Allen-{self.ADJ[(i + k) % 4]} Wayne-{self.ADJ[(i + k + 1) % 4]}", 6),
            "3-letter abbreviation pair every 6": (lambda c, t, k, i: f"{c[:3]}-{self.ADJ[k % 4]} {t[:3]}-{self.ADJ[(k + 2) % 4]}", 6),
            "county seat + trade word every 6": (lambda c, t, k, i: f"Fort Wayne {self.ADJ[(i + k) % 4]}", 6),
            "roman numeral every 5": (lambda c, t, k, i: ["i", "ii", "iii", "iv", "v", "vi", "vii", "viii", "ix", "x", "xi", "xii"][i % 12], 5),
        }
        for label, (fn, every) in cases.items():
            with self.subTest(label):
                self.junk_profile(fn, every=every)
                self.assert_writes_nothing(label)

    def test_round10_older_attacks_still_write_zero_pages(self):
        base = list(VOCAB[:780])

        def shuffled(prof_fn):
            self.write_profile(lambda p: p.update(county_content={
                c: {t: prof_fn(c, t) for t in glp.ELIGIBLE_TRADES} for c in self.GATE_COUNTIES}))
            self.assert_writes_nothing("attack")
        # sentence shuffle: 39 sentences of 20 words, order shuffled per page
        sentences = [base[i:i + 20] for i in range(0, 780, 20)]

        def shuffle_text(c, t):
            rnd = _random.Random(f"{c}{t}")
            order = list(range(len(sentences)))
            rnd.shuffle(order)
            return "\n\n".join(" ".join(sentences[i]) for i in order)
        shuffled(shuffle_text)
        # synonym rotation: every 20th word swapped among three stand-ins, rotated per page
        def rotate_text(c, t):
            r = sum(map(ord, c + t))
            return " ".join((VOCAB[790 + (i + r) % 3] if i % 20 == 0 else w) for i, w in enumerate(base))
        shuffled(rotate_text)
        # the same boilerplate on every page with a different paragraph order and per-page numbers
        shuffled(lambda c, t: "\n\n".join(" ".join(base[j:j + 60] + [str(sum(map(ord, c + t)) + j)])
                                            for j in range(0, 780, 60)))

    def test_round10_density_boundary_is_documented_honestly(self):
        """Junk drawn from a shared 2,000-word vocabulary, one junk token after every N real words.
        N=3 and N=4 are caught (runs of 3+ real words still align). N=2 (runs of two real words
        between junk tokens, one token in three is junk) is the documented residual: no run reaches
        the 3-word block, so the page counts as unique. Visible spam, for the per-state R-177 read."""
        import shutil
        vocab = _make_vocab(2000, 21)
        rnd = _random.Random(4)
        for every in (5, 4, 3):
            with self.subTest(every=every):
                self.junk_profile(lambda c, t, k, i: rnd.choice(vocab), every=every)
                self.assert_writes_nothing(f"junk after every {every} real words")
        self.junk_profile(lambda c, t, k, i: rnd.choice(vocab), every=2)
        if self.out.exists():
            shutil.rmtree(self.out)
        summary = self.run_fx()
        # DOCUMENTED RESIDUAL: nothing in the gate catches this; see strict_unique_counts().
        self.assertEqual(summary["written"], 12)

    def test_round10_honest_single_county_four_trades_writes_four(self):
        solo = self.tmp / "solo10.json"
        solo.write_text(json.dumps({"states": [{"code": "ZZ", "counties": ["Solo"]}]}), encoding="utf-8")
        prof = json.loads(json.dumps(FIXTURE_PROFILE))
        prof["regions"] = {"north": {"label": "northern Zedland", "counties": ["Solo"],
                                     "climate": [FIXTURE_CLIMATE % "northern"]}}
        prof["county_content"] = {"Solo": {t: fixture_content("Solo", t) for t in glp.ELIGIBLE_TRADES}}
        (self.fx_profiles / "ZZ.json").write_text(json.dumps(prof), encoding="utf-8")
        summary = self.run_gen(["ZZ"], counties_path=solo, profiles_dir=self.fx_profiles)
        self.assertEqual(summary["written"], 4)
        self.assertGreaterEqual(summary["min_strict_unique_words"], glp.MIN_WORDS)
        # the same boilerplate on all four trade pages writes none
        shared = fixture_content("Solo", "roofing")
        prof["county_content"] = {"Solo": {t: shared for t in glp.ELIGIBLE_TRADES}}
        (self.fx_profiles / "ZZ.json").write_text(json.dumps(prof), encoding="utf-8")
        import shutil
        shutil.rmtree(self.out)
        self.assertEqual(self.run_gen(["ZZ"], counties_path=solo, profiles_dir=self.fx_profiles)["written"], 0)

    # round 11: global document frequency; strict character allow-list --------------------
    def test_round11_text_on_many_pages_counts_as_shared_fixture_scale(self):
        """Each ~40-word paragraph appears verbatim on 7 of the 12 pages (more than the five
        'nearest' pages an earlier version compared with); every page is 20+ such paragraphs. All shared,
        so no page is written."""
        rnd = _random.Random(11)
        paras = [" ".join(rnd.choice(VOCAB) for _ in range(40)) for _ in range(34)]
        order = [(c, t) for c in self.GATE_COUNTIES for t in glp.ELIGIBLE_TRADES]

        def text(c, t):
            pidx = order.index((c, t))
            return "\n\n".join(para for j, para in enumerate(paras) if (pidx - j) % 12 < 7)
        self.write_profile(lambda prof: prof.update(county_content={
            c: {t: text(c, t) for t in glp.ELIGIBLE_TRADES} for c in self.GATE_COUNTIES}))
        self.assertGreaterEqual(len(text("Alpha", "roofing").split()), 500)
        self.assert_writes_nothing("each paragraph on 7 of 12 pages")

    def test_round11_literal_repetition_across_19_pages_at_indiana_scale(self):
        """The refuter's design: the real 92-county Indiana list, each ~40-word paragraph verbatim on 19
        pages, 20 such paragraphs per page. Written pages: 0."""
        import tempfile as _tf
        counties = glp.load_counties("IN")
        base = json.loads((REPO_ROOT / "data" / "location-state-profiles" / "IN.json").read_text(encoding="utf-8"))
        vocab = _make_vocab(3000, 13)
        rnd = _random.Random(2)
        pairs = [(c, t) for c in counties for t in glp.ELIGIBLE_TRADES]        # 368 pages
        n_par = len(pairs) * 20 // 19
        paras = [" ".join(rnd.choice(vocab) for _ in range(40)) for _ in range(n_par)]
        # paragraph j is placed on 19 pages; every page gets 20 of them
        pages = {pr: [] for pr in pairs}
        for j, para in enumerate(paras):
            for k in range(19):
                pages[pairs[(j * 19 + k) % len(pairs)]].append(para)
        self.assertTrue(all(len(v) >= 19 for v in pages.values()))
        base["county_content"] = {c: {t: "\n\n".join(pages[(c, t)]) for t in glp.ELIGIBLE_TRADES} for c in counties}
        base["cities"], base["city_content"], base["city_sources"] = {}, {}, {}   # county-scale control (gh-3601)
        d = pathlib.Path(_tf.mkdtemp(dir=str(self.tmp)))
        (d / "IN.json").write_text(json.dumps(base), encoding="utf-8")
        summary = quiet(glp.generate, ["IN"], out_dir=self.tmp / "r11" / "locations", profiles_dir=d, dry_run=True)
        self.assertEqual(summary["written"], 0)
        print("\n[round 11] 19-page literal repetition, Indiana scale: written %d, strict-unique min %s / median %s"
              % (summary["written"], summary["min_strict_unique_words"], summary["median_strict_unique_words"]),
              file=sys.stderr)

    def test_round11_latin_lookalikes_and_separators_are_refused_everywhere(self):
        bad_chars = {
            "U+01C0 latin click": "\u01c0", "U+0196 latin iota": "\u0196", "U+0237 dotless j": "\u0237",
            "U+0138 kra": "\u0138", "U+00D0 ETH": "\u00d0", "U+00F0 eth": "\u00f0", "U+0110 D stroke": "\u0110",
            "U+0189 african D": "\u0189", "U+00DE THORN": "\u00de", "U+00FE thorn": "\u00fe",
            "U+0142 l stroke": "\u0142", "U+0251": "\u0251", "U+1D159 null notehead": "\U0001d159",
            "U+00A0 nbsp": "\u00a0", "U+2000 en quad": "\u2000", "U+2003 em space": "\u2003",
            "U+200A hair space": "\u200a", "U+202F narrow nbsp": "\u202f", "U+00B7 middle dot": "\u00b7",
            "U+02D9 dot above": "\u02d9", "U+00D7 times": "\u00d7", "U+00F7 divide": "\u00f7",
            "U+00B4 acute accent (Sk)": "\u00b4", "U+00AC not (Sm)": "\u00ac", "U+0301 combining": "\u0301",
            "U+0903 spacing mark (Mc)": "\u0903", "U+20DD enclosing (Me)": "\u20dd", "U+2028 line sep": "\u2028",
            "U+0661 arabic digit": "\u0661",
        }
        for label, ch in bad_chars.items():
            with self.subTest(label):
                word = f"ro{ch}f"
                for mutate in (lambda pf, w=word: pf["county_content"]["Alpha"].update(roofing=f"a {w} b"),
                               lambda pf, w=word: pf["regions"]["north"].update(label=f"north{w}"),
                               lambda pf, w=word: pf["regions"]["north"].update(climate=["{county} " + w]),
                               lambda pf, w=word: pf.update(name=f"Zed{w}")):
                    self.write_profile(mutate)
                    with self.assertRaises(glp.StateConfigError):
                        self.run_fx()
                    self.assertFalse(self.out.exists())
        # allowed: ASCII punctuation, typographic marks and Latin-1 letters (not eth/thorn)
        self.write_profile(lambda pf: pf["county_content"]["Alpha"].update(
            roofing="Plain, ASCII: (ok) \"x\" 'y' - ! ? ; # % \u2019 \u2018 \u201c \u201d \u2013 \u2014 \u2026 "
                    "\u00c0 \u00c9 \u00d1 \u00d6 \u00dc \u00df \u00e0 \u00e9 \u00f1 \u00f6 \u00fc \u00ff"))
        glp.load_profile("ZZ", self.fx_profiles)
        self.assertEqual(glp.load_profile("IN")["name"], "Indiana")

    # D-344 blocked states ----------------------------------------------------
    def test_blocked_states_are_refused_everywhere(self):
        for st in ("FL", "LA", "TX"):
            with self.subTest(st):
                f = self.tmp / f"allow-{st}.json"
                f.write_text(json.dumps({"states": [st]}), encoding="utf-8")
                with self.assertRaises(glp.StateConfigError) as cm:
                    glp.load_allowlist(f)
                self.assertIn("D-344", str(cm.exception))
                # also refused when generate() is called directly, even next to a valid state
                with self.assertRaises(glp.StateConfigError):
                    self.run_fx(states=("ZZ", st))
                self.assertFalse(self.out.exists())
                self.assertEqual(self.sitemap.read_text(encoding="utf-8"), SITEMAP_SEED)

    def test_cli_refuses_blocked_state_before_writing(self):
        import subprocess
        f = self.tmp / "allow-TX.json"
        f.write_text(json.dumps({"states": ["TX"]}), encoding="utf-8")
        out = self.tmp / "cli-out" / "locations"
        r = subprocess.run([sys.executable, str(HERE / "generate_location_pages.py"), "--allowlist", str(f),
                            "--out-dir", str(out)], capture_output=True, text=True)
        self.assertEqual(r.returncode, 1)
        self.assertIn("REFUSED", r.stderr)
        self.assertIn("D-344", r.stderr)
        self.assertFalse(out.exists())
        self.assertFalse((self.tmp / "cli-out").exists())

    def test_missing_profile_is_an_explicit_error(self):
        (self.fx_profiles / "ZZ.json").unlink()
        with self.assertRaises(glp.StateConfigError) as cm:
            self.run_fx()
        self.assertIn("no state profile", str(cm.exception))

    def test_run_reports_min_and_median_strict_unique_words(self):
        summary = self.run_fx()
        self.assertGreaterEqual(summary["min_strict_unique_words"], glp.MIN_WORDS)
        self.assertGreaterEqual(summary["median_strict_unique_words"], summary["min_strict_unique_words"])
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            glp.generate(["ZZ"], out_dir=self.tmp / "o2", sitemap_path=self.sitemap,
                         counties_path=self.fx_counties, profiles_dir=self.fx_profiles)
        self.assertRegex(buf.getvalue(), r"Strict-unique words per page \(floor 500;[^)]*\): min \d+, median \d+")

    def test_no_contractor_or_supabase_dependency_remains(self):
        for dead in ("MIN_CONTRACTORS", "inject_noindex", "NOINDEX_TAG", "supabase_get",
                     "fetch_approved_contractors", "compute_tuples", "coverage_stats_html",
                     "profile_links_html", "load_service_key", "REQUIRED_PATTERN"):
            self.assertFalse(hasattr(glp, dead), dead)



class HubAndSiblingLinkTests(unittest.TestCase):
    """gh-2893: the /locations/ hub, the same-state sibling links, and proof that neither
    changes a county page's strict-unique score."""

    # Reuse the fixture plumbing of GeneratorTests without inheriting (and re-running) its tests.
    tearDown = GeneratorTests.tearDown
    run_gen = GeneratorTests.run_gen
    run_fx = GeneratorTests.run_fx

    def setUp(self):
        GeneratorTests.setUp(self)
        counties = [f"{n}ville" for n in ("A", "B", "C", "D", "E", "F", "G", "H")]
        self.write_state(counties)
        self.counties = counties

    def write_state(self, counties):
        self.fx_counties.write_text(json.dumps(
            {"states": [{"code": "ZZ", "name": "Zedland", "counties": counties}]}), encoding="utf-8")
        prof = json.loads(json.dumps(FIXTURE_PROFILE))
        prof["regions"] = {"north": {"label": "northern Zedland", "counties": counties,
                                     "climate": [FIXTURE_CLIMATE % "northern"]}}
        prof["county_content"] = {c: {t: fixture_content(c, t) for t in ("roofing", "siding", "gutters", "windows")}
                                  for c in counties}
        (self.fx_profiles / "ZZ.json").write_text(json.dumps(prof), encoding="utf-8")

    def page(self, county, trade="roofing"):
        return (self.out / glp.county_slug(county, "ZZ") / trade / "index.html").read_text(encoding="utf-8")

    @staticmethod
    def hrefs(block):
        return re.findall(r'<a href="([^"]+)"', block)

    def link_block(self, page):
        m = re.search(r'<nav class="loc-more".*?</nav>', page, re.S)
        self.assertIsNotNone(m)
        return m.group(0)

    def test_hub_is_written_listed_and_wired(self):
        summary = self.run_fx()
        self.assertTrue(summary["hub"])
        hub = (self.out / "index.html").read_text(encoding="utf-8")
        self.assertIn('<link rel="canonical" href="https://otterquote.com/locations/">', hub)
        self.assertNotIn("noindex", hub.lower())
        self.assertEqual(hub.count("<h2>Zedland</h2>"), 1)
        self.assertEqual(hub.count("<h1>"), 1)
        # one sentence of copy, the D-345 sentence unchanged
        self.assertIn(f">{glp.D345_SENTENCE}</p>", hub)
        self.assertIn("send it to local contractors", hub)
        glp.compliance_lint(hub, "hub")
        # every generated page, alphabetical within its state, with the specified anchor text
        main = hub.split("<main>")[1].split("</main>")[0]
        anchors = re.findall(r'<li><a href="([^"]+)">([^<]+)</a></li>', main)
        # gh-2893 fix-forward: anchor text is the target page's H1, state included
        noun = {"roofing": "Roofing", "siding": "Siding", "gutters": "Gutter", "windows": "Window"}
        expected = [(f"/locations/{glp.county_slug(c, 'ZZ')}/{t}/", f"Comparing {noun[t]} Bids in {c} County, Zedland")
                    for c in sorted(self.counties) for t in ("roofing", "siding", "gutters", "windows")]
        self.assertEqual(sorted(anchors), sorted(expected))
        self.assertEqual([a for a in anchors if " Roofing Bids in " in a[1]],
                         [e for e in expected if " Roofing Bids in " in e[1]])
        self.assertEqual(len(anchors), summary["written"])
        # BreadcrumbList: Home, Locations
        ld = [json.loads(x) for x in re.findall(r'<script type="application/ld\+json">(.*?)</script>', hub, re.S)]
        crumb = next(x for x in ld if x["@type"] == "BreadcrumbList")
        self.assertEqual([(i["position"], i["name"], i["item"]) for i in crumb["itemListElement"]],
                         [(1, "Home", "https://otterquote.com/"), (2, "Locations", "https://otterquote.com/locations/")])
        # sitemap
        sm = self.sitemap.read_text(encoding="utf-8")
        self.assertEqual(sm.count("<loc>https://otterquote.com/locations/</loc>"), 1)
        self.assertEqual(sm.count("/locations/"), summary["written"] + 1)

    def test_every_county_page_links_the_hub_and_five_same_state_siblings_wrapping(self):
        self.run_fx()
        ordered = sorted(self.counties)
        for i, c in enumerate(ordered):
            block = self.link_block(self.page(c))
            hrefs = self.hrefs(block)
            self.assertEqual(hrefs[0], "/locations/")
            self.assertIn(">All county roofing pages</a>", block)
            want = [f"/locations/{glp.county_slug(ordered[(i + k) % len(ordered)], 'ZZ')}/roofing/" for k in range(1, 6)]
            self.assertEqual(hrefs[1:], want)
            self.assertNotIn(f"/locations/{glp.county_slug(c, 'ZZ')}/roofing/", hrefs)
        # the block sits after </main>, before the footer
        page = self.page("Aville")
        self.assertLess(page.index("</main>"), page.index('class="loc-more"'))
        self.assertLess(page.index('class="loc-more"'), page.index("<footer"))

    def test_small_state_links_every_other_page_only(self):
        self.write_state(["Aville", "Bville"])
        self.run_fx()
        self.assertEqual(self.hrefs(self.link_block(self.page("Aville"))),
                         ["/locations/", "/locations/bville-county-zz/roofing/"])

    def test_link_blocks_never_change_a_strict_unique_score(self):
        # Score every page of the run with and without the blocks: identical word lists and
        # identical strict-unique counts; the block is invisible to the gate's text extraction.
        summary = self.run_fx()
        profile = glp.load_profile("ZZ", self.fx_profiles)
        counties = glp.load_counties("ZZ", self.fx_counties)
        mask = glp.StateMask("ZZ", profile["name"], counties,
                             list(profile["region_label"].values()) + list(profile["region_label"]))
        with_blocks, without_blocks = [], []
        for c in counties:
            for t in glp.ELIGIBLE_TRADES:
                plain = glp.build_page(c, t, "2026-01-01", "ZZ", profile=profile)
                linked = self.page(c, t)
                self.assertIn('class="loc-more"', linked)
                self.assertNotIn('class="loc-more"', plain)
                without_blocks.append(glp.main_words(plain, mask))
                with_blocks.append(glp.main_words(linked, mask))
        baselines = glp.template_baseline_words(["ZZ"], {"ZZ": profile}, "2026-01-01", {"ZZ": mask})
        self.assertEqual(glp.strict_unique_counts(with_blocks, baselines),
                         glp.strict_unique_counts(without_blocks, baselines))
        self.assertGreaterEqual(summary["min_strict_unique_words"], glp.MIN_WORDS)

    def test_a_block_inside_main_would_be_caught(self):
        # Guard on the guard: text inside <main> does reach the gate, text after </main> does not.
        mask = glp.StateMask("ZZ", "Zedland", ["Aville"], ["northern Zedland"])
        base = glp.main_words("<main><p>one two</p></main>", mask)
        after = '<main><p>one two</p></main><nav class="loc-more"><a href="/x">extra words</a></nav>'
        inside = '<main><p>one two</p><nav><a href="/x">extra words</a></nav></main>'
        self.assertEqual(glp.main_words(after, mask), base)
        self.assertNotEqual(glp.main_words(inside, mask), base)

    def write_two_states(self):
        """ZZ (Zedland) with 2 pages and YY (Yedland) with exactly 6, in one run."""
        zz = ["Aville", "Bville"]
        yy = [f"{n}ton" for n in ("C", "D", "E", "F", "G", "H")]
        self.fx_counties.write_text(json.dumps({"states": [
            {"code": "ZZ", "name": "Zedland", "counties": zz},
            {"code": "YY", "name": "Yedland", "counties": yy}]}), encoding="utf-8")
        for code, name, cs in (("ZZ", "Zedland", zz), ("YY", "Yedland", yy)):
            prof = json.loads(json.dumps(FIXTURE_PROFILE))
            prof["code"], prof["name"] = code, name
            prof["regions"] = {"north": {"label": f"northern {name}", "counties": cs,
                                         "climate": [FIXTURE_CLIMATE % "northern"]}}
            prof["county_content"] = {c: {t: fixture_content(c, t) for t in ("roofing", "siding", "gutters", "windows")}
                                      for c in cs}
            (self.fx_profiles / f"{code}.json").write_text(json.dumps(prof), encoding="utf-8")
        return zz, yy

    def test_small_state_is_filled_from_other_states_in_a_separate_block(self):
        zz, yy = self.write_two_states()
        self.run_fx(states=("ZZ", "YY"))
        # a 2-page state: 1 same-state link, then 4 other-state links (state name then county order)
        a = self.page_in("Aville", "ZZ")
        block = self.link_block(a)
        same, fill = block.split(glp.FILL_HEADING)
        self.assertEqual(self.hrefs(same), ["/locations/", "/locations/bville-county-zz/roofing/"])
        self.assertEqual(self.hrefs(fill), [f"/locations/{glp.county_slug(c, 'YY')}/roofing/" for c in yy[:4]])
        self.assertNotIn("zz/", "".join(self.hrefs(fill)))
        self.assertEqual(len(self.hrefs(same)) - 1 + len(self.hrefs(fill)), 5)
        self.assertEqual(block.count(glp.FILL_HEADING), 1)
        # YY pages have 5 same-state siblings: no fill block
        for c in yy:
            b = self.link_block(self.page_in(c, "YY"))
            self.assertNotIn(glp.FILL_HEADING, b)
            self.assertEqual(len(self.hrefs(b)), 6)
            self.assertTrue(all(h.endswith("-yy/roofing/") for h in self.hrefs(b)[1:]))

    def test_fill_blocks_do_not_change_strict_unique_scores(self):
        zz, yy = self.write_two_states()
        self.run_fx(states=("ZZ", "YY"))
        for st, cs in (("ZZ", zz), ("YY", yy)):
            profile = glp.load_profile(st, self.fx_profiles)
            counties = glp.load_counties(st, self.fx_counties)
            mask = glp.StateMask(st, profile["name"], counties,
                                 list(profile["region_label"].values()) + list(profile["region_label"]))
            for c in cs:
                linked = self.page_in(c, st)
                plain = glp.build_page(c, "roofing", "2026-01-01", st, profile=profile)
                self.assertEqual(glp.main_words(linked, mask), glp.main_words(plain, mask))
        self.assertIn(glp.FILL_HEADING, self.page_in("Aville", "ZZ"))

    def anchor_pairs(self, page_html):
        return [(h, html.unescape(t)) for h, t in re.findall(r'<li><a href="(/locations/[^"]+)">([^<]+)</a></li>', page_html)]

    def h1_of(self, page_html):
        h1s = re.findall(r"<h1\b[^>]*>(.*?)</h1>", page_html, re.S)
        self.assertEqual(len(h1s), 1)
        return html.unescape(re.sub(r"<[^>]+>", "", h1s[0]))

    def test_every_county_anchor_equals_its_target_h1_across_states(self):
        # gh-2893 fix-forward (LEGAL-READ FAIL 6278821361): sibling, fill-block and hub anchors are the
        # target page's H1, naming the TARGET's state, so a Zedland page can never link "Cton County" as if
        # it were a Zedland county.
        zz, yy = self.write_two_states()
        self.run_fx(states=("ZZ", "YY"))
        state_of = {"ZZ": "Zedland", "YY": "Yedland"}
        h1_by_href = {}
        for st, cs in (("ZZ", zz), ("YY", yy)):
            for c in cs:
                for t in glp.ELIGIBLE_TRADES:
                    h1_by_href[f"/locations/{glp.county_slug(c, st)}/{t}/"] = self.h1_of(self.page_in(c, st, t))
        self.assertEqual(len(h1_by_href), 8 * 4)
        checked = 0
        pages = [(self.page_in(c, st, t)) for st, cs in (("ZZ", zz), ("YY", yy)) for c in cs for t in glp.ELIGIBLE_TRADES]
        pages.append((self.out / "index.html").read_text(encoding="utf-8"))
        for page in pages:
            for href, text in self.anchor_pairs(page):
                self.assertEqual(text, h1_by_href[href], href)
                self.assertRegex(text, r", (Zedland|Yedland)$")
                checked += 1
        self.assertGreater(checked, 8 * 4)
        # the fill block on a Zedland page names Yedland for every Yedland target
        fill = self.link_block(self.page_in("Aville", "ZZ")).split(glp.FILL_HEADING)[1]
        texts = [t for _h, t in re.findall(r'<a href="([^"]+)">([^<]+)</a>', fill)]
        self.assertEqual(len(texts), 4)
        self.assertTrue(all(t.endswith(", Yedland") for t in texts), texts)

    def test_same_county_name_in_two_states_gets_two_distinct_state_anchors(self):
        names = {"IN": "Indiana", "MO": "Missouri"}
        mo = {"county": "Marion", "trade": "roofing", "state": "MO", "slug": "marion-county-mo"}
        ind = {"county": "Marion", "trade": "roofing", "state": "IN", "slug": "marion-county-in"}
        self.assertEqual(glp.page_anchor_text(ind, names), "Comparing Roofing Bids in Marion County, Indiana")
        self.assertEqual(glp.page_anchor_text(mo, names), "Comparing Roofing Bids in Marion County, Missouri")
        self.assertNotEqual(glp.page_anchor_text(ind, names), glp.page_anchor_text(mo, names))

    def test_committed_pages_and_hub_anchors_equal_their_target_h1(self):
        loc = REPO_ROOT / "locations"
        pages = sorted(loc.glob("*/*/index.html"))
        self.assertGreaterEqual(len(pages), 23)
        h1_by_href = {"/" + f.relative_to(REPO_ROOT).as_posix()[: -len("index.html")]: self.h1_of(f.read_text(encoding="utf-8"))
                      for f in pages}
        sources = pages + [loc / "index.html"]
        total = 0
        for f in sources:
            for href, text in self.anchor_pairs(f.read_text(encoding="utf-8")):
                with self.subTest(f"{f.relative_to(REPO_ROOT).as_posix()} -> {href}"):
                    self.assertIn(href, h1_by_href)
                    self.assertEqual(text, h1_by_href[href])
                total += 1
        self.assertGreater(total, 23 * 5)
        hub_hrefs = [h for h, _t in self.anchor_pairs((loc / "index.html").read_text(encoding="utf-8"))]
        self.assertEqual(sorted(hub_hrefs), sorted(h1_by_href))

    def page_in(self, county, state, trade="roofing"):
        return (self.out / glp.county_slug(county, state) / trade / "index.html").read_text(encoding="utf-8")

    def test_empty_run_writes_no_hub_and_removes_its_sitemap_entry(self):
        self.run_fx()
        self.assertTrue((self.out / "index.html").exists())
        quiet(glp.generate, [], out_dir=self.out, sitemap_path=self.sitemap)
        self.assertNotIn("/locations/", self.sitemap.read_text(encoding="utf-8"))

    def test_sitemap_is_written_with_lf_endings(self):
        self.run_fx()
        self.assertNotIn(b"\r", self.sitemap.read_bytes())

    def test_committed_pages_carry_the_hub_link_and_the_hub_lists_them(self):
        loc = REPO_ROOT / "locations"
        hub = (loc / "index.html").read_text(encoding="utf-8")
        pages = sorted(loc.glob("*/*/index.html"))
        self.assertTrue(pages)
        for f in pages:
            rel = "/" + f.relative_to(REPO_ROOT).as_posix()[: -len("index.html")]
            with self.subTest(rel):
                self.assertIn(f'href="{rel}"', hub)
                self.assertIn(">All county roofing pages</a>", f.read_text(encoding="utf-8"))
        for guide in ("guides", "blog"):
            self.assertIn('<a href="/locations/">County roofing pages</a>',
                          (REPO_ROOT / guide / "index.html").read_text(encoding="utf-8"))


class LintTests(unittest.TestCase):
    GOOD = ("<main><p>We create a scope of work and send it to local contractors. "
            "Compare the bids.</p></main>")

    def lint(self, extra=""):
        glp.compliance_lint(self.GOOD.replace("</main>", f"<p>{extra}</p></main>"), "t/t")

    def test_baseline_passes(self):
        self.lint()

    # (e) required rejections
    def test_lint_rejects_our_contractors(self):
        with self.assertRaises(glp.ComplianceError):
            self.lint("Our contractors will reach out.")

    def test_lint_rejects_vetted(self):
        with self.assertRaises(glp.ComplianceError):
            self.lint("Every bidder is Vetted.")

    def test_lint_rejects_connects_you_with_contractors_who_serve(self):
        with self.assertRaises(glp.ComplianceError):
            self.lint("Otter Quotes connects you with contractors who serve Ohio County.")

    def test_lint_rejects_connects_homeowners_with_contractors(self):
        for bad in ("Otter Quotes connects homeowners with contractors.",
                    "Otter Quotes connects you with contractors."):
            with self.subTest(bad=bad):
                with self.assertRaises(glp.ComplianceError):
                    self.lint(bad)

    def test_lint_scans_jsonld_including_escaped_text(self):
        # The banned phrase hides in a JSON-LD string, with a \u escape so a
        # raw-HTML substring match alone would miss it.
        ld = '{"description": "Our\\u0020contractors will call", "@type": "Service"}'
        page = self.GOOD.replace("<main>", '<script type="application/ld+json">%s</script><main>' % ld)
        with self.assertRaises(glp.ComplianceError):
            glp.compliance_lint(page, "t/t")

    def test_generated_jsonld_and_disclosure_use_approved_framing(self):
        prof = glp.load_profile("IN")
        page = glp.build_page("Ohio", "roofing", "2026-01-01", "IN", profile=prof)
        self.assertNotIn("Contractor Bids", page)
        ld = glp._jsonld_strings(page)
        self.assertIn("send it to local contractors", ld)
        self.assertIn("Comparing Roofing Bids in Ohio County, Indiana", ld)

    # the rest of the have-contractors list
    def test_lint_rejects_other_have_contractors_phrasing(self):
        for bad in (
            "Our network of roofers is large.",
            "Contractors serving Marion County are ready.",
            "Find contractors in Marion County today.",
            "These are local contractors we work with.",
            "Contractors near you are waiting.",
            "Approved contractors only.",
            "Contractors available this week.",
            "Contractors on the platform will bid.",
            "We have roofing contractors in your area.",
            "Platform coverage in Ohio County",
        ):
            with self.subTest(bad=bad):
                with self.assertRaises(glp.ComplianceError):
                    self.lint(bad)

    # robustness: each of these used to pass and must fail ---------------------
    def lint_frag(self, fragment):
        glp.compliance_lint(self.GOOD.replace("</main>", fragment + "</main>"), "t/t")

    def test_lint_rejects_markup_and_entity_bypasses(self):
        for bad in (
            "<p>Our <em>local</em> contractors</p>",
            "<p>Our&nbsp;contractors</p>",
            "<p>&#79;ur contractors</p>",
            "<p>Our roofers cover Marion County</p>",
            "<p>We have roofers in Marion County</p>",
            "<p>Local pros in Marion County</p>",
            "<p>A network of Marion County contractors</p>",
            "<p>Otter Quotes partners with roofers across the state</p>",
            "<p>Contractors ready to bid in Marion County</p>",
            "<p>Our\u200b contractors</p>",
            "<p>O<b>ur</b> <i>contractors</i></p>",
        ):
            with self.subTest(bad=bad):
                with self.assertRaises(glp.ComplianceError):
                    self.lint_frag(bad)

    def test_lint_rejects_banned_text_in_attributes(self):
        for bad in ('<img src="/x.png" alt="Our contractors">',
                    '<a href="/x" title="Vetted pros">link</a>',
                    '<meta name="description" content="Contractors serving Marion County">',
                    '<div aria-label="Our network of roofers"></div>'):
            with self.subTest(bad=bad):
                with self.assertRaises(glp.ComplianceError):
                    self.lint_frag(bad)

    def test_lint_parses_jsonld_tolerantly(self):
        for tag in ("<script data-x=\"1\" TYPE='application/ld+json' >",
                    '<script  type = "application/ld+json"  id="a">',
                    '<script id="a" class="b" type="application/LD+JSON">'):
            with self.subTest(tag=tag):
                page = self.GOOD.replace(
                    "<main>", tag + '{"description": "Our contractors will call"}</script><main>')
                with self.assertRaises(glp.ComplianceError):
                    glp.compliance_lint(page, "t/t")
        bad_json = self.GOOD.replace("<main>", '<script type="application/ld+json">{not json</script><main>')
        with self.assertRaises(glp.ComplianceError):
            glp.compliance_lint(bad_json, "t/t")

    def test_lint_rejects_d104_promises_and_d326_phrasing(self):
        for bad in (
            "&#118;etted pros", "Vet&shy;ted pros", "All bidders are screened.", "Licensed and insured crews.",
            "Save up to 20% on your roof.", "Get 15% off.", "It is free for homeowners.",
            "A bid in 24 hours.", "Bids within 3 days.", "Bids within a few days.", "We guarantee savings.",
            "Your insurer must pay for this.", "Insurance will pay for the roof.", "Storm damage is covered.",
            "Hail dents are claimable.", "This belongs in the claim.", "A legitimate supplement item.",
            "It is legitimately part of the scope.", "Insurance typically pays for like-kind replacement.",
        ):
            with self.subTest(bad=bad):
                with self.assertRaises(glp.ComplianceError):
                    self.lint_frag("<p>%s</p>" % bad)

    def test_lint_allows_the_disclosure_and_required_copy(self):
        self.lint_frag("<p>Otter Quotes does not independently verify, endorse, or warrant the quality of any "
                       "contractor's work, and does not guarantee the availability of any particular contractor.</p>")
        self.lint_frag("<p>Your insurer decides coverage under your policy; ask your adjuster whether it is included.</p>")
        self.lint_frag("<p>We create a scope of work and send it to local contractors.</p>")
        self.lint_frag("<p>Local contractors set their own prices.</p>")
        self.lint_frag("<p>Ask contractors about permits.</p>")

    # round-4 hardening ---------------------------------------------------------
    def assert_fails(self, fragment):
        with self.assertRaises(glp.ComplianceError, msg=fragment):
            self.lint_frag(fragment)

    def test_lint_rejects_unicode_tricks(self):
        for bad in (
            "<p>\uff2f\uff55\uff52 contractors</p>",               # fullwidth Our
            "<p>\u041eur contractors</p>",                          # Cyrillic O
            "<p>Our c\u043entractors</p>",                          # Cyrillic o
            "<p>Our \u03bfr \u0441ontractors</p>",                  # Greek/Cyrillic mix
            "<p>Our\u2060 contractors</p>",                         # word joiner (Cf)
            "<p>O\u202eur contractors</p>",                         # bidi override (Cf)
            "<p>Our\U000e0041 contractors</p>",                     # tag character (Cf)
            "<p>Our cont\u00adractors</p>",                         # soft hyphen (Cf)
            "<p>V\u0435tted pros</p>",                              # Cyrillic e in "vetted"
        ):
            with self.subTest(bad=bad):
                self.assert_fails(bad)

    def test_lint_reads_css_content_srcdoc_and_hyphen_splits(self):
        for bad in (
            '<style>.a::after{content:"Our contractors"}</style>',
            '<style>.a::after{content:"\\4f ur contractors"}</style>',        # CSS escape for O
            '<style>.a::before{content:"Our " "contractors"}</style>',
            '<iframe srcdoc="&lt;p&gt;Our contractors&lt;/p&gt;"></iframe>',
            "<p>Our con-tractors</p>",
            "<p>con\u2010tractors who serve Marion County</p>",
            "<p>Our\u2011contractors</p>",
        ):
            with self.subTest(bad=bad):
                self.assert_fails(bad)

    def test_lint_rejects_the_round4_bans(self):
        for bad in (
            # D-326
            "Your insurance covers hail damage.", "The policy covered the roof.", "Insurers cover wind losses.",
            "You are entitled to a new roof.", "Maximize your claim.", "Maximise the payout.",
            # promises
            "Lowest price in town.", "You will get three bids.", "Get three written bids.",
            "Bids by tomorrow.", "It is free for you.", "We guarantee savings.", "Guaranteed results.",
            # have-contractors
            "Trusted local team.", "Our local pros.", "Local roofers handle it.", "Trusted pros nearby.",
            "Contractors who already bid through Otter Quotes.", "Hundreds of contractors compete.",
            # round 5
            "We've got contractors lined up.", "We\u2019ve got roofers waiting.", "We have got crews ready.",
            "Otter Quotes has got contractors in your area.", "Contractors lined up for your job.",
            "Roofers line up to bid.",
        ):
            with self.subTest(bad=bad):
                self.assert_fails("<p>%s</p>" % bad)

    def test_lint_rejects_round6_have_contractors_variants(self):
        for bad in (
            "<p>Contractors are lined up.</p>",
            "<p>We've lined up contractors for you.</p>",
            "<p>Otter Quotes' contractors are lined up</p>",
            "<p>Otter Quotes\u2019 contractors are lined up</p>",
            "<p>Otter Quotes's roofers will handle it.</p>",
            "<p>The Otter Quotes contractors in Marion.</p>",
            "<p>Otter Quotes contractors bid on your job.</p>",
            "<p>Contractors from Otter Quotes bid on your job.</p>",
            "<p>Contractors are queued up.</p>",
            "<p>Plenty of contractors are lined up for your project.</p>",
            "<p>Contractors have lined up.</p>",
            "<p>Roofing contractors are waiting.</p>",
            "<p>Otter Quotes has got a crew queued up for you.</p>",
            "<p>We have got a crew.</p>",
            "<p>Local contractors will line up to bid on your job.</p>",
            "<p>Contractors have been standing by.</p>",
            '<img alt="Marion County roofing contractors">',
            "<p>Marion County local roofing contractors</p>",
        ):
            with self.subTest(bad=bad):
                self.assert_fails(bad)

    def test_lint_still_allows_the_approved_lines_and_every_indiana_page(self):
        for ok in (
            "We create a scope of work and send it to local contractors.",
            "Otter Quotes does not independently verify, endorse, or warrant the quality of any contractor's work, "
            "and does not guarantee the availability of any particular contractor.",
            "Ask any contractor for an itemized written estimate, proof of insurance, and local references.",
            "Comparing bids can help; you decide whether to hire any contractor.",
        ):
            with self.subTest(ok=ok):
                self.lint_frag("<p>%s</p>" % ok)
        prof = glp.load_profile("IN")
        for c in glp.load_counties("IN"):
            for tr in glp.ELIGIBLE_TRADES:
                glp.compliance_lint(glp.build_page(c, tr, "x", "IN", profile=prof), f"{c}/{tr}")

    # round 7: sentence-level rules --------------------------------------------------
    def test_sentence_rules_reject_readiness_affiliation_and_matching(self):
        for bad in (
            # blocker 1 / 2: punctuation, inserted words, singular nouns, other verbs
            "Queued up: local contractors.", "Contractors are already lined up.", "Contractors are now ready",
            "Contractors are all ready", "Contractors here are ready", "Contractors are just waiting.",
            "Contractors in your area are ready", "Your roofer is ready.", "Your contractor is ready",
            "A crew is ready", "A local pro is ready", "A roofer is waiting for you.",
            "Contractors stand ready.", "Contractors on standby.", "Contractors (ready to bid)",
            "Contractors: ready.", "Contractors \u2192 ready", "Contractors -> ready", "Contractors; ready",
            # blocker 3: ownership / affiliation / matching
            "the contractors we work with", "Contractors on our platform", "Otter Quotes' network",
            "Otter Quotes\u2019s network", "contractors affiliated with Otter Quotes",
            "A contractor is assigned to your job.", "We'll match you with a roofer.",
            "We match homeowners with contractors", "Get matched with local contractors",
            "Many local contractors use Otter Quotes", "Dozens of contractors", "Hundreds of roofers",
            "Thousands of crews", "Contractors who are members", "Our partners bid on every job",
            "Roofers dispatched to your address", "Installers on hand", "A builder is booked for you",
            "Tradespeople are available", "Siding pros at the ready",
        ):
            with self.subTest(bad=bad):
                self.assert_fails("<p>%s</p>" % bad)
        for bad_attr in ('<img alt="Contractors are ready">', '<a title="Contractors on our platform">x</a>',
                         '<meta name="description" content="We match you with a roofer">'):
            with self.subTest(bad_attr=bad_attr):
                self.assert_fails(bad_attr)

    def test_sentence_rules_allow_neutral_contractor_sentences_and_only_exact_approved_ones(self):
        for ok in ("Local contractors set their own prices.", "Ask contractors about permits.",
                   "Ask any contractor for an itemized written estimate, proof of insurance, and local references.",
                   "We create a scope of work and send it to local contractors.",
                   "We create a scope of work and send it to local contractors"):
            with self.subTest(ok=ok):
                self.lint_frag("<p>%s</p>" % ok)
        # not allow-listed by pattern: any change to the approved sentence is judged on its own words
        for bad in ("Otter Quotes creates a scope of work and we send it to local contractors who are ready.",
                    "Otter Quotes creates a scope of work and we send it to local contractors in Marion County.",
                    "We send it to local contractors.",
                    "Otter Quotes creates a scope of work for your roofing project and we send it to local contractors."):
            with self.subTest(bad=bad):
                self.assert_fails("<p>%s</p>" % bad)
        self.assertEqual(len(glp.APPROVED_SENTENCES), 3)

    def test_only_blocks_holding_an_approved_sentence_need_the_allow_list(self):
        prof = glp.load_profile("IN")
        saved = glp.APPROVED_SENTENCES
        try:
            glp.APPROVED_SENTENCES = frozenset()
            tripping = set()
            for county in ("Allen", "Ohio", "Marion", "St. Joseph"):
                for trade in glp.ELIGIBLE_TRADES:
                    page = glp.build_page(county, trade, "x", "IN", profile=prof)
                    for _rule, block in glp.sentence_findings(
                            glp._drop_abbreviation_dots(glp.lintable_text(page))):
                        tripping.add(block)
        finally:
            glp.APPROVED_SENTENCES = saved
        self.assertTrue(tripping)
        for block in tripping:     # every such block contains one of the three approved sentences
            self.assertTrue(any(a in block for a in saved), block)
        # and with the real allow-list nothing trips anywhere
        for county in glp.load_counties("IN")[:10]:
            for trade in glp.ELIGIBLE_TRADES:
                self.assertEqual(glp.sentence_findings(glp._drop_abbreviation_dots(
                    glp.lintable_text(glp.build_page(county, trade, "x", "IN", profile=prof)))), [])

    # D-registry / disclosure text: byte-identical to origin/main ---------------------
    MAIN_DISCLOSURE = (
        '    <p class="disclosure">\n'
        '      Otter Quotes is an independent, informational platform that connects homeowners with contractors for property damage repair and exterior improvement projects.\n'
        "      Otter Quotes does not independently verify, endorse, or warrant the quality of any contractor's work, and does not guarantee the availability of any particular contractor.\n"
        '      Insurance coverage decisions are made solely by your insurer under the terms of your policy.\n'
        '      Page generated 2026-01-01.\n'
        '    </p>'
    )

    def test_disclosure_is_byte_identical_to_origin_main(self):
        prof = glp.load_profile("IN")
        for trade in glp.ELIGIBLE_TRADES:
            page = glp.build_page("Ohio", trade, "2026-01-01", "IN", profile=prof)
            self.assertIn(self.MAIN_DISCLOSURE, page)
            start = page.index('    <p class="disclosure"')
            end = page.index("</p>", start) + 4
            self.assertEqual(page[start:end], self.MAIN_DISCLOSURE)

    def test_connects_homeowners_phrase_is_allowed_only_as_the_exact_disclosure_sentence(self):
        for bad in ("Otter Quotes connects homeowners with contractors.",
                    "Otter Quotes is an independent, informational platform that connects homeowners with "
                    "contractors for property damage repair and exterior improvement projects in Marion County.",
                    "Otter Quotes is an independent, informational platform that connects homeowners with "
                    "contractors for property damage repair and exterior improvement projects. Contractors are ready."):
            with self.subTest(bad=bad):
                self.assert_fails("<p>%s</p>" % bad)
        self.lint_frag("<p>Otter Quotes is an independent, informational platform that connects homeowners with "
                       "contractors for property damage repair and exterior improvement projects.</p>")

    REMOVED_LINK_TARGETS = (
        "/guides/how-to-negotiate-with-insurer.html",
        "/blog/does-homeowners-insurance-cover-roof-damage.html",
        "/blog/what-is-recoverable-depreciation-roofing.html",
    )

    def test_no_generated_page_links_to_a_ruled_out_guide(self):
        prof = glp.load_profile("IN")
        for target in self.REMOVED_LINK_TARGETS:
            self.assertNotIn(target, [h for h, _ in glp.CORNERSTONE_GUIDES])
            for links in glp.TRADE_EXTRA_LINKS.values():
                self.assertNotIn(target, [h for h, _ in links])
        for trade in glp.ELIGIBLE_TRADES:
            page = glp.build_page("Ohio", trade, "2026-01-01", "IN", profile=prof)
            for target in self.REMOVED_LINK_TARGETS:
                self.assertNotIn(target, page)

    def test_every_guide_anchor_equals_its_target_h1(self):
        import html as _html
        prof = glp.load_profile("IN")
        seen = set()
        for trade in glp.ELIGIBLE_TRADES:
            page = glp.build_page("Ohio", trade, "2026-01-01", "IN", profile=prof)
            anchors = re.findall(r'<a href="(/(?:guides|blog)/[^"]+)">(.*?)</a>', page)
            self.assertGreaterEqual(len(anchors), 3)
            for href, label in anchors:
                target = REPO_ROOT / href.lstrip("/")
                self.assertTrue(target.is_file(), "link target missing from repo: " + href)
                h1s = re.findall(r"<h1\b[^>]*>(.*?)</h1>", target.read_text(encoding="utf-8"), re.S)
                self.assertEqual(len(h1s), 1, href)
                h1 = _html.unescape(re.sub(r"<[^>]+>", "", h1s[0]))
                self.assertEqual(_html.unescape(label), h1, href)
                seen.add(href)
        self.assertTrue(seen)

    # round 8 ---------------------------------------------------------------------------
    def test_round8_block_rules_reject_every_refuter_string(self):
        for bad in (
            # abbreviations must not split a sentence
            "Roofers in St. Joseph County are ready to bid on your job.",
            "Contractors near Ft. Wayne are waiting for your scope.",
            "Many roofers, e.g. the ones we work with, bid on scopes here.",
            "Roofers in Mt. Vernon, Co. Marion, i.e. nearby, are ready.",
            # pronoun carry-over and fragments
            "Your scope goes out to local contractors. They are ready to bid today.",
            "Roofers. Ready. Now.", "Contractors... ready.",
            "They'll call you within the hour.",
            # nouns beyond contractor/roofer
            "Local experts are ready to bid.", "Roofing specialists in your area are standing by.",
            "Roofing companies in your area are ready to bid.", "Local firms are ready to bid on your scope.",
            "Experienced technicians are available today.", "Seasoned roofing outfits are eager to bid on your home.",
            "Experts we trust review your scope.", "Specialists from our list bid on your scope.",
            "Contractors who've joined bid on your scope.", "Our businesses are ready.", "Handymen are on call.",
            "Laborers are lined up.",
            # quality, speed, outcome
            "Top-rated contractors bid on your project.", "Certified contractors bid on your project.",
            "Trusted contractors bid on your project.", "Reputable roofers bid on your project.",
            "Qualified installers bid on your project.", "Hand-picked pros bid on your project.",
            "A local roofer will call you within the hour.", "Get same-day bids from local contractors.",
            "Contractors will reach out to you right away.", "Roofers will be in touch shortly.",
            "Contractors respond immediately.", "Several contractors will bid on your project.",
            "Multiple roofers will bid.", "Contractors compete for your job.", "Local contractors want your job.",
            "Contractors who are screened bid.", "Approved roofers bid.",
            # combining marks
            "R\u00e9ady contractors", "Contractors are re\u0301ady",
        ):
            with self.subTest(bad=bad):
                self.assert_fails("<p>%s</p>" % bad)

    def test_round8_block_rules_see_through_the_approved_sentence(self):
        a1 = "We create a scope of work and send it to local contractors."
        for bad in (a1 + " Ready today.", a1 + " Bids within the hour.", a1 + " Several will bid.",
                    "Ready today. " + a1):
            with self.subTest(bad=bad):
                self.assert_fails("<p>%s</p>" % bad)
        # the approved sentence in its own block, next to ordinary text in other blocks, is fine
        self.lint_frag("<p>%s</p><p>You compare any written bids you receive.</p>" % a1)
        # pronoun in a block after a noun block counts; after a noun-free block it does not
        self.assert_fails("<p>Local contractors set their own prices.</p><p>They are ready.</p>")
        self.lint_frag("<p>Adjusters visit after storms.</p><p>They set their own schedules.</p>")

    def test_lint_allows_negated_guarantee_and_approved_procedural_wording(self):
        for ok in (
            "Otter Quotes does not independently verify, endorse, or warrant the quality of any contractor's work, "
            "and does not guarantee the availability of any particular contractor.",
            "Otter Quotes doesn\u2019t guarantee a bid.", "Otter Quotes doesn't guarantee a bid.",
            "We cannot guarantee a result.", "We can't guarantee a result.", "We do not guarantee a result.",
            "Your insurer decides coverage under your policy; ask your adjuster whether it is included.",
            "Insurance coverage decisions are made solely by your insurer under the terms of your policy.",
            '<a href="/blog/x.html">%s</a>' % glp.TRADE_EXTRA_LINKS["roofing"][0][1],
        ):
            with self.subTest(ok=ok):
                self.lint_frag("<p>%s</p>" % ok if not ok.startswith("<a") else ok)

    def test_lint_rejects_vendor_names_and_other_bans(self):
        for bad in ("Powered by Hover.", "Sign with DocuSign.", "Pay with Stripe.", "Via Mailgun.",
                    "Texts by Twilio.", "OtterQuote helps.", "We offer a fast response.",
                    "Respond within the hour."):
            with self.subTest(bad=bad):
                with self.assertRaises(glp.ComplianceError):
                    self.lint(bad)

    def test_lint_requires_the_phrase(self):
        with self.assertRaises(glp.ComplianceError):
            glp.compliance_lint("<main><p>Otter Quotes helps homeowners.</p></main>", "t/t")

    def test_lint_does_not_false_positive_on_the_required_copy(self):
        self.lint("A contractor's estimate. Local contractors set their own prices. css a:hover { color: red }")


class SourcesListTests(unittest.TestCase):
    """gh-2423: every county page lists, with real links, the sources its prose cites."""

    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.tmp = pathlib.Path(self._tmp.name)
        self.out = self.tmp / "locations"
        self.sitemap = self.tmp / "sitemap.xml"
        self.sitemap.write_text(SITEMAP_SEED, encoding="utf-8")
        self.fx_counties = self.tmp / "us-counties.json"
        self.fx_counties.write_text(json.dumps(FIXTURE_COUNTIES), encoding="utf-8")
        self.fx_profiles = self.tmp / "profiles"
        self.fx_profiles.mkdir()

    def tearDown(self):
        self._tmp.cleanup()

    def fx_profile(self, with_sources=True, mutate=None):
        prof = json.loads(json.dumps(FIXTURE_PROFILE))
        if with_sources:
            prof["county_sources"] = {
                c: {t: [
                    {"label": "NOAA Storm Events bulk data files", "url": "https://www.ncei.noaa.gov/pub/data/swdi/stormevents/csvfiles/"},
                    {"label": f"{c} County permits", "url": f"https://example.gov/{c.lower()}/permits?a=1&b=2"},
                ] for t in ("roofing", "siding", "gutters", "windows")}
                for c in ("Alpha", "Beta", "Gamma")
            }
        if mutate:
            mutate(prof)
        (self.fx_profiles / "ZZ.json").write_text(json.dumps(prof), encoding="utf-8")

    def run_fx(self, **kw):
        return quiet(glp.generate, ["ZZ"], out_dir=self.out, sitemap_path=self.sitemap,
                     counties_path=self.fx_counties, profiles_dir=self.fx_profiles, **kw)

    @staticmethod
    def committed_pairs():
        """(state, county, trade, sources, page path) for every committed generated page."""
        pairs = []
        for page in sorted((REPO_ROOT / "locations").glob("*/*/index.html")):
            slug, trade = page.parent.parent.name, page.parent.name
            m = re.match(r"(.+)-county-([a-z]{2})$", slug)
            if not m:
                continue
            state = m.group(2).upper()
            prof = glp.load_profile(state)
            county = next(c for c in prof["county_region"] if glp.county_slug(c, state) == slug)
            pairs.append((state, county, trade, glp.page_sources(prof, county, trade), page))
        return pairs

    def test_every_committed_county_page_has_a_non_empty_sources_list(self):
        pairs = self.committed_pairs()
        self.assertEqual(len(pairs), 43)
        for state, county, trade, sources, _page in pairs:
            with self.subTest(f"{county}-{state}/{trade}"):
                self.assertGreaterEqual(len(sources), 3)   # NOAA or Census plus at least one local source

    def test_every_url_is_https_absolute_and_unique_per_page(self):
        for state, county, trade, sources, _page in self.committed_pairs():
            with self.subTest(f"{county}-{state}/{trade}"):
                urls = [s["url"] for s in sources]
                self.assertEqual(len(urls), len(set(urls)))
                for u in urls:
                    self.assertRegex(u, r"^https://[A-Za-z0-9.-]+\.[a-z]{2,}/")
                    self.assertNotRegex(u, r"\s")
                    self.assertNotRegex(u, r"(?i)google\.[a-z]+/search|bing\.com/search|duckduckgo\.com/\?q=|[?&]q=")

    def test_committed_pages_render_exactly_the_profile_sources(self):
        for state, county, trade, sources, page in self.committed_pairs():
            with self.subTest(f"{county}-{state}/{trade}"):
                text = page.read_text(encoding="utf-8")
                self.assertEqual(text.count("<h2>Sources</h2>"), 1)
                block = re.search(r"<h2>Sources</h2>\s*<ul>(.*?)</ul>", text, re.S).group(1)
                found = re.findall(r'<li><a href="([^"]+)" rel="noopener" target="_blank">([^<]+)</a></li>', block)
                self.assertEqual(len(found), len(sources))
                for (href, label), src in zip(found, sources):
                    self.assertEqual(html.unescape(href), src["url"])
                    self.assertEqual(html.unescape(label), src["label"])
                # the Sources section sits after the county notes and before the boilerplate guides
                self.assertLess(text.index("County notes</h2>"), text.index("<h2>Sources</h2>"))
                self.assertLess(text.index("<h2>Sources</h2>"), text.index("<h2>Homeowner guides</h2>"))

    def test_generator_renders_links_with_noopener_and_escapes_the_url(self):
        self.fx_profile()
        self.run_fx(require_sources=True)
        page = (self.out / glp.county_slug("Alpha", "ZZ") / "roofing" / "index.html").read_text(encoding="utf-8")
        self.assertIn("<h2>Sources</h2>", page)
        self.assertIn('<a href="https://example.gov/alpha/permits?a=1&amp;b=2" rel="noopener" target="_blank">Alpha County permits</a>', page)
        block = re.search(r"<h2>Sources</h2>.*?</ul>", page, re.S).group(0)
        self.assertEqual(len(re.findall(r'<li><a href="https://', block)), 2)
        # a trade with no sources entry renders no Sources section
        prof = glp.load_profile("ZZ", self.fx_profiles)
        del prof["county_sources"]["Alpha"]["siding"]
        self.assertNotIn("<h2>Sources</h2>", glp.build_page("Alpha", "siding", "2026-01-01", "ZZ", profile=prof))
        self.assertIn("<h2>Sources</h2>", glp.build_page("Alpha", "roofing", "2026-01-01", "ZZ", profile=prof))

    def test_region_sources_are_listed_on_every_county_page_of_the_region(self):
        # REVIEW: FAIL 6045262604 (gh-2423): a climate paragraph's documents must be linked
        self.fx_profile(mutate=lambda prof: prof["regions"][next(iter(prof["regions"]))].update(
            sources=[{"label": "NWS climatology", "url": "https://www.weather.gov/xyz/climo"},
                     {"label": "Repeat of a county row", "url": "https://www.ncei.noaa.gov/pub/data/swdi/stormevents/csvfiles/"}]))
        prof = glp.load_profile("ZZ", self.fx_profiles)
        region = prof["county_region"]["Alpha"]
        in_region = [c for c, r in prof["county_region"].items() if r == region]
        out_of_region = [c for c, r in prof["county_region"].items() if r != region]
        self.assertTrue(in_region and out_of_region)
        for c in in_region:
            urls = [s["url"] for s in glp.page_sources(prof, c, "roofing")]
            self.assertIn("https://www.weather.gov/xyz/climo", urls)
            self.assertEqual(len(urls), len(set(urls)))   # the repeated url is listed once
            page = glp.build_page(c, "roofing", "2026-01-01", "ZZ", profile=prof)
            self.assertIn('href="https://www.weather.gov/xyz/climo"', page)
        for c in out_of_region:   # negative control: another region's sources do not leak
            self.assertNotIn("https://www.weather.gov/xyz/climo",
                             [s["url"] for s in glp.page_sources(prof, c, "roofing")])

    def test_malformed_region_sources_are_refused(self):
        for bad in ([], [{"label": "x", "url": "http://insecure.example.gov/a"}], [{"label": "x"}],
                    [{"label": "a", "url": "https://example.gov/a"}, {"label": "b", "url": "https://example.gov/a"}]):
            with self.subTest(bad=bad):
                self.fx_profile(mutate=lambda prof, bad=bad: prof["regions"][next(iter(prof["regions"]))].update(sources=bad))
                with self.assertRaises(glp.StateConfigError):
                    glp.load_profile("ZZ", self.fx_profiles)

    def test_committed_oh_pages_list_the_documents_their_climate_paragraph_cites(self):
        # the three pages of REVIEW: FAIL 6045262604: each page's climate paragraph names a document
        want = {"butler": "https://statesummaries.ncics.org/chapter/oh/",
                "lorain": "https://statesummaries.ncics.org/chapter/oh/",
                "stark": "https://www.weather.gov/pbz/svrclimo"}
        for slug, url in want.items():
            text = (REPO_ROOT / "locations" / f"{slug}-county-oh" / "roofing" / "index.html").read_text(encoding="utf-8")
            self.assertIn(f'<li><a href="{url}" rel="noopener" target="_blank">', text)

    def test_committed_middle_tennessee_pages_link_their_nws_documents_and_cite_no_statute(self):
        # REVIEW: FAIL 6045269647 + Ben's ruling 6045865665: no unlinked statute, every figure's page linked
        for slug in ("davidson", "montgomery", "rutherford", "sumner", "williamson", "wilson"):
            text = (REPO_ROOT / "locations" / f"{slug}-county-tn" / "roofing" / "index.html").read_text(encoding="utf-8")
            self.assertNotIn("Tennessee Code Annotated section 4-1-203", text)
            for path in ("tornadoclimatology", "tntornadostats", "heavyprecipitationclimatology"):
                self.assertIn(f'<a href="https://www.weather.gov/ohx/{path}" rel="noopener" target="_blank">', text)

    def test_page_without_sources_is_refused_when_sources_are_required(self):
        # negative control: county notes present, no county_sources -> the CLI path refuses and writes nothing
        self.fx_profile(with_sources=False)
        with self.assertRaises(glp.ComplianceError):
            self.run_fx(require_sources=True)
        self.assertFalse(self.out.exists())
        # the same data still builds when the requirement is off (library and fixture use)
        self.assertGreater(self.run_fx()["written"], 0)

    def test_committed_pages_fail_the_requirement_once_their_sources_are_removed(self):
        _state, _county, _trade, _sources, page = self.committed_pairs()[0]
        text = page.read_text(encoding="utf-8")
        glp.require_sources_list(text, "ok")   # passes as committed
        stripped = re.sub(r"<h2>Sources</h2>\s*<ul>.*?</ul>\s*", "", text, flags=re.S)
        self.assertNotEqual(stripped, text)
        with self.assertRaises(glp.ComplianceError):
            glp.require_sources_list(stripped, "stripped")
        with self.assertRaises(glp.ComplianceError):   # a Sources heading with no external link is not enough
            glp.require_sources_list(re.sub(r"<li>.*?</li>", "", text, flags=re.S), "no-links")

    def test_malformed_county_sources_are_explicit_errors(self):
        good = {"label": "Ok", "url": "https://example.gov/a"}

        def set_first(**over):
            return lambda p: p["county_sources"]["Alpha"]["roofing"].__setitem__(0, {**good, **over})

        def dup(p):
            p["county_sources"]["Alpha"]["roofing"][:] = [dict(good), dict(good)]

        cases = {
            "http url": set_first(url="http://example.gov/a"),
            "relative url": set_first(url="/a"),
            "url with space": set_first(url="https://example.gov/a b"),
            "url with quote": set_first(url='https://example.gov/a"x'),
            "duplicate url": dup,
            "markup label": set_first(label="<b>x</b>"),
            "empty label": set_first(label=" "),
            "extra key": set_first(note="x"),
            "empty list": lambda p: p["county_sources"]["Alpha"].update(roofing=[]),
            "unknown county": lambda p: p["county_sources"].update(Nowhere={"roofing": [good]}),
            "unknown trade": lambda p: p["county_sources"]["Alpha"].update(plumbing=[good]),
            "not an object": lambda p: p.update(county_sources=["x"]),
        }
        for label, mutate in cases.items():
            with self.subTest(label):
                self.fx_profile(mutate=mutate)
                with self.assertRaises(glp.StateConfigError):
                    self.run_fx()
                self.assertFalse(self.out.exists())


class CrossStateSharedTextTests(unittest.TestCase):
    """gh-3108 (CEO ruling on #3108 amending #2304, option A): the template baseline and pages in the
    SAME state keep the strict 3-word shared-run test; ACROSS states a word is shared only inside a run of
    6 or more consecutive words found on a page of another state. Floor unchanged (500)."""

    @staticmethod
    def uniq(tag, n):
        return ["%s%d" % (tag, i) for i in range(n)]

    def pair(self, run, state_b):
        """Page A (state AA) and page B (state state_b), each 40 own words, then the same `run`, then 40 more own words."""
        a = self.uniq("a1_", 40) + run + self.uniq("a2_", 40)
        b = self.uniq("b1_", 40) + run + self.uniq("b2_", 40)
        return a, b, ["AA", state_b]

    def test_cross_state_five_word_collision_does_not_count(self):
        run = ["w%d" % i for i in range(5)]
        a, b, st = self.pair(run, "BB")
        self.assertEqual(glp.strict_unique_counts([a, b], page_states=st), [85, 85])

    def test_cross_state_six_word_copied_run_counts(self):
        run = ["w%d" % i for i in range(6)]
        a, b, st = self.pair(run, "BB")
        self.assertEqual(glp.strict_unique_counts([a, b], page_states=st), [80, 80])   # the 6 copied words count for neither

    def test_cross_state_seven_word_run_counts_all_words(self):
        run = ["w%d" % i for i in range(7)]
        a, b, st = self.pair(run, "BB")
        self.assertEqual(glp.strict_unique_counts([a, b], page_states=st), [80, 80])

    def test_same_state_three_word_run_still_counts(self):
        run = ["w%d" % i for i in range(3)]
        a, b, st = self.pair(run, "AA")
        self.assertEqual(glp.strict_unique_counts([a, b], page_states=st), [80, 80])

    def test_same_state_two_word_run_does_not_count(self):
        run = ["w%d" % i for i in range(2)]
        a, b, st = self.pair(run, "AA")
        self.assertEqual(glp.strict_unique_counts([a, b], page_states=st), [82, 82])

    def test_cross_state_three_word_run_does_not_count_but_same_state_does(self):
        # one page in BB shares a 3-word run with A (cross-state: free) and a different 3-word run with A2 (same state: counts)
        x, y = ["x1", "x2", "x3"], ["y1", "y2", "y3"]
        a = self.uniq("a_", 50) + x + y
        b = self.uniq("b_", 50) + x          # other state: x is free
        a2 = self.uniq("c_", 50) + y         # same state as a: y counts
        self.assertEqual(glp.strict_unique_counts([a, b, a2], page_states=["AA", "BB", "AA"]), [53, 53, 50])

    def test_template_baseline_stays_strict_across_states(self):
        run = ["w%d" % i for i in range(3)]
        a = self.uniq("a1_", 40) + run + self.uniq("a2_", 40)
        # a 3-word baseline hit costs the page those words whatever state it is in
        self.assertEqual(glp.strict_unique_counts([a], baseline_lists=[run], page_states=["AA"]), [80])
        self.assertEqual(glp.strict_unique_counts([a], baseline_lists=[run], page_states=["BB"]), [80])

    def test_repeat_on_the_page_itself_stays_strict(self):
        run = ["w%d" % i for i in range(3)]
        a = self.uniq("a1_", 40) + run + self.uniq("a2_", 40) + run
        self.assertEqual(glp.strict_unique_counts([a], page_states=["AA"]), [83])   # 2nd copy of the run is shared with the 1st

    def test_no_page_states_is_the_previous_global_behaviour(self):
        # NEGATIVE CONTROL for the old behaviour: with no state information every page is one state, so a
        # cross-state 3-word collision lowers the score exactly as on main before gh-3108.
        run = ["w%d" % i for i in range(3)]
        a, b, _ = self.pair(run, "BB")
        self.assertEqual(glp.strict_unique_counts([a, b]), [80, 80])
        self.assertEqual(glp.strict_unique_counts([a, b], page_states=["AA", "BB"]), [83, 83])

    def test_adding_a_page_in_another_state_does_not_lower_an_existing_page(self):
        # the #3108 failure: a live page near the floor loses score when an unrelated state adds pages
        run = ["the", "roof", "is", "one", "of", "the"]    # 6 words but built from stock phrases
        live = self.uniq("l_", 500)
        live[100:103] = run[:3]
        live[200:203] = run[3:]
        before = glp.strict_unique_counts([live], page_states=["TN"])[0]
        newpage = self.uniq("n_", 300) + run[:3] + self.uniq("m_", 10) + run[3:]
        after = glp.strict_unique_counts([live, newpage], page_states=["TN", "IN"])[0]
        self.assertEqual((before, after), (500, 500))
        self.assertLess(glp.strict_unique_counts([live, newpage])[0], 500)    # old global measure evicts it

    def test_page_states_length_mismatch_is_refused(self):
        with self.assertRaises(ValueError):
            glp.strict_unique_counts([["a", "b", "c"]], page_states=["AA", "BB"])

    def test_generate_passes_each_page_state_to_the_measure(self):
        seen = []
        real = glp.strict_unique_counts

        def spy(word_lists, baseline_lists=(), page_states=None):
            seen.append(list(page_states) if page_states is not None else None)
            return real(word_lists, baseline_lists, page_states)

        helper = GeneratorTests("test_zero_contractor_county_emits_indexable_compliant_page")
        helper.setUp()
        try:
            glp.strict_unique_counts = spy
            helper.run_fx()
        finally:
            glp.strict_unique_counts = real
            helper.tearDown()
        self.assertEqual(seen, [["ZZ"] * 12])


class CityPageTests(unittest.TestCase):
    """gh-3600: a state profile may list cities; a city page is built from the county template at
    /locations/<city>-city-<st>/<trade>/, scored by the same strict gate in the same run as the county
    pages, and adding cities never changes a county page."""

    tearDown = GeneratorTests.tearDown
    run_gen = GeneratorTests.run_gen
    run_fx = GeneratorTests.run_fx

    CITIES = {"Quillon": "Alpha", "Brevik": "Alpha", "Torvane": "Gamma"}

    def setUp(self):
        GeneratorTests.setUp(self)
        self.write_cities()

    def write_cities(self, mutate=None, cities=None):
        cities = self.CITIES if cities is None else cities
        prof = json.loads(json.dumps(FIXTURE_PROFILE))
        prof["cities"] = {c: {"county": p} for c, p in cities.items()}
        prof["city_content"] = {c: {"roofing": fixture_content(c, "roofing")} for c in cities}
        prof["city_sources"] = {c: {"roofing": [{"label": f"{c} source", "url": f"https://example.gov/{c.lower()}"}]}
                                for c in cities}
        if mutate:
            mutate(prof)
        (self.fx_profiles / "ZZ.json").write_text(json.dumps(prof), encoding="utf-8")

    def page(self, city, trade="roofing"):
        return (self.out / glp.city_slug(city, "ZZ") / trade / "index.html").read_text(encoding="utf-8")

    def load_with(self, mutate):
        self.write_cities(mutate)
        return glp.load_profile("ZZ", self.fx_profiles)

    # slug and generation ---------------------------------------------------------------------------
    def test_city_slug_is_city_dash_city_dash_state(self):
        self.assertEqual(glp.city_slug("Carmel", "IN"), "carmel-city-in")
        self.assertEqual(glp.city_slug("Fishers", "IN"), "fishers-city-in")
        self.assertEqual(glp.city_slug("Noblesville", "IN"), "noblesville-city-in")
        self.assertEqual(glp.city_slug("Westfield", "IN"), "westfield-city-in")
        self.assertEqual(glp.county_slug("Hamilton", "IN"), "hamilton-county-in")   # unchanged

    def test_cities_are_written_beside_the_counties_and_listed_by_the_dry_run(self):
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            summary = glp.generate(["ZZ"], out_dir=self.out, sitemap_path=self.sitemap, dry_run=True,
                                   counties_path=self.fx_counties, profiles_dir=self.fx_profiles)
        out = buf.getvalue()
        self.assertEqual(summary["city_tuples"], 3)
        self.assertEqual(summary["written"], 3 * 4 + 3)
        for city in self.CITIES:
            slug = glp.city_slug(city, "ZZ")
            self.assertIn(f"[DRY RUN] Would write {self.out / slug / 'roofing' / 'index.html'}", out)
            self.assertIn((slug, "roofing"), summary["paths"])
        self.assertFalse(self.out.exists())                       # dry run writes nothing

    def test_city_page_content_url_and_structured_data(self):
        self.run_fx()
        page = self.page("Quillon")
        slug = "quillon-city-zz"
        self.assertEqual(slug, glp.city_slug("Quillon", "ZZ"))
        self.assertIn(f'<link rel="canonical" href="https://otterquote.com/locations/{slug}/roofing/">', page)
        self.assertIn("<h1>Comparing Roofing Bids in Quillon, Zedland</h1>", page)
        self.assertIn("<title>Comparing Roofing Bids in Quillon, ZZ", page)
        self.assertIn("<h2>Quillon city notes</h2>", page)
        self.assertNotIn("Quillon County", page)
        self.assertIn("send it to local contractors", page)
        self.assertNotRegex(page, r"(?i)<meta[^>]+name=\"robots\"")
        notes = page.split("city notes</h2>")[1].split("<h2>")[0]
        self.assertRegex(notes, r"^\s*<p>")
        self.assertIn('<a href="https://example.gov/quillon" rel="noopener" target="_blank">Quillon source</a>', page)
        ld = [json.loads(x) for x in re.findall(r'<script type="application/ld\+json">(.*?)</script>', page, re.S)]
        service = next(x for x in ld if x["@type"] == "Service")
        self.assertEqual(service["areaServed"], {"@type": "City", "name": "Quillon, Zedland"})
        self.assertEqual(service["url"], f"https://otterquote.com/locations/{slug}/roofing/")
        crumb = next(x for x in ld if x["@type"] == "BreadcrumbList")
        self.assertEqual(crumb["itemListElement"][1]["name"], "Quillon, ZZ roofing")
        glp.compliance_lint(page, slug)
        sm = self.sitemap.read_text(encoding="utf-8")
        self.assertIn(f"https://otterquote.com/locations/{slug}/roofing/", sm)

    def test_city_template_prose_and_climate_use_the_parent_county(self):
        # Brevik is in Alpha (north region), Torvane in Gamma (south region): the climate paragraph is the parent's.
        self.run_fx()
        self.assertIn("Alpha County sits in the fixture state's northern band", self.page("Brevik"))
        self.assertIn("Gamma County sits in the fixture state's southern band", self.page("Torvane"))

    def test_only_trades_with_city_content_are_built(self):
        summary = self.run_fx()
        self.assertEqual({t for _s, t in summary["paths"] if "-city-" in _s}, {"roofing"})
        self.assertFalse((self.out / "quillon-city-zz" / "siding").exists())

    def test_adding_cities_does_not_change_any_county_page(self):
        self.run_fx()
        with_cities = {p.relative_to(self.out): p.read_bytes() for p in self.out.glob("*-county-zz/*/index.html")}
        self.assertEqual(len(with_cities), 12)
        # The same state without cities, generated the same day, into a fresh output directory.
        self.write_cities(lambda prof: [prof.pop(k) for k in ("cities", "city_content", "city_sources")])
        other = self.tmp / "no-cities"
        quiet(glp.generate, ["ZZ"], out_dir=other / "locations", sitemap_path=other / "sitemap.xml",
              counties_path=self.fx_counties, profiles_dir=self.fx_profiles)
        without = {p.relative_to(other / "locations"): p.read_bytes()
                   for p in (other / "locations").glob("*-county-zz/*/index.html")}
        self.assertEqual(with_cities, without)
        # ... and the county pages never link to a city page.
        for body in with_cities.values():
            self.assertNotIn("-city-zz", body.decode("utf-8"))

    # gate ---------------------------------------------------------------------------------------------
    def test_a_city_that_copies_a_county_fails_the_gate_with_it(self):
        # City text identical to a county page's text is shared: both pages fall under the floor.
        def copy_county(prof):
            prof["city_content"]["Quillon"] = {"roofing": prof["county_content"]["Alpha"]["roofing"]}
        self.write_cities(copy_county)
        summary = self.run_fx()
        self.assertIn("quillon-city-zz/roofing", summary["skipped_thin"])
        self.assertIn("alpha-county-zz/roofing", summary["skipped_thin"])
        self.assertFalse((self.out / "quillon-city-zz").exists())
        self.assertTrue((self.out / "beta-county-zz" / "roofing" / "index.html").exists())

    def test_two_cities_with_identical_text_fail_each_other(self):
        def same(prof):
            prof["city_content"]["Brevik"] = dict(prof["city_content"]["Quillon"])
        self.write_cities(same)
        summary = self.run_fx()
        self.assertEqual(sorted(p for p in summary["skipped_thin"] if "-city-" in p),
                         ["brevik-city-zz/roofing", "quillon-city-zz/roofing"])
        self.assertTrue((self.out / "torvane-city-zz" / "roofing" / "index.html").exists())

    def test_a_city_that_costs_a_live_county_page_its_floor_stops_the_run(self):
        # gh-3108 applies to cities: a live county page pushed under the floor by a new city page fails the
        # run before anything is written.
        self.run_fx()                                                  # county pages now "live" in self.out

        def copy_county(prof):
            prof["city_content"]["Quillon"] = {"roofing": prof["county_content"]["Alpha"]["roofing"]}
        self.write_cities(copy_county)
        with self.assertRaises(glp.LivePageDropError):
            self.run_fx()

    def test_a_thin_city_emits_no_page_and_no_sitemap_entry(self):
        def thin(prof):
            prof["city_content"]["Quillon"] = {"roofing": "Short text about the city."}
        self.write_cities(thin)
        summary = self.run_fx()
        self.assertEqual([p for p in summary["skipped_thin"] if "-city-" in p], ["quillon-city-zz/roofing"])
        self.assertFalse((self.out / "quillon-city-zz").exists())
        self.assertNotIn("quillon-city-zz", self.sitemap.read_text(encoding="utf-8"))

    def test_city_pages_without_a_sources_list_are_refused_by_the_cli(self):
        self.write_cities(lambda prof: prof.pop("city_sources"))
        with self.assertRaises(glp.ComplianceError):
            self.run_fx(require_sources=True)

    # hub and links ----------------------------------------------------------------------------------
    def test_hub_lists_cities_with_a_city_anchor(self):
        self.run_fx()
        hub = (self.out / "index.html").read_text(encoding="utf-8")
        self.assertIn('<a href="/locations/quillon-city-zz/roofing/">Comparing Roofing Bids in Quillon, Zedland</a>', hub)
        self.assertIn('<a href="/locations/alpha-county-zz/roofing/">Comparing Roofing Bids in Alpha County, Zedland</a>', hub)
        self.assertEqual(hub.count("<h2>Zedland</h2>"), 1)

    def test_city_page_links_its_parent_county_first_then_the_other_cities(self):
        self.run_fx()
        block = re.search(r'<nav class="loc-more".*?</nav>', self.page("Quillon"), re.S).group(0)
        hrefs = re.findall(r'<a href="([^"]+)"', block)
        self.assertEqual(hrefs, ["/locations/",
                                 "/locations/alpha-county-zz/roofing/",
                                 "/locations/torvane-city-zz/roofing/",
                                 "/locations/brevik-city-zz/roofing/"])
        self.assertNotIn("loc-more-fill", block)                   # never padded with other states' pages

    def test_city_link_block_leaves_the_strict_gate_text_unchanged(self):
        # generate() raises RuntimeError (INTEGRITY FAIL) if the injected block changed the gate text.
        summary = self.run_fx()
        self.assertGreaterEqual(summary["min_strict_unique_words"], glp.MIN_WORDS)

    # profile validation -----------------------------------------------------------------------------
    def test_profile_without_cities_has_empty_city_maps(self):
        prof = glp.load_profile("OH")   # IN carries the four Hamilton County cities since gh-3601
        self.assertEqual((prof["city_county"], prof["city_content"], prof["city_sources"]), ({}, {}, {}))

    def test_city_parent_must_be_a_listed_county(self):
        with self.assertRaisesRegex(glp.StateConfigError, r'"Nowhere" is not a county listed in any region'):
            self.load_with(lambda p: p["cities"].update({"Quillon": {"county": "Nowhere"}}))

    def test_city_content_and_sources_must_name_a_listed_city(self):
        with self.assertRaisesRegex(glp.StateConfigError, r'city_content: "Ghost" is not a city listed'):
            self.load_with(lambda p: p["city_content"].update({"Ghost": {"roofing": "text"}}))
        with self.assertRaisesRegex(glp.StateConfigError, r'city_sources: "Ghost" is not a city listed'):
            self.load_with(lambda p: p["city_sources"].update(
                {"Ghost": {"roofing": [{"label": "x", "url": "https://example.gov/x"}]}}))

    def test_a_city_may_not_share_a_name_with_a_county(self):
        with self.assertRaisesRegex(glp.StateConfigError, "same name as a county"):
            self.load_with(lambda p: p["cities"].update({"Alpha": {"county": "Beta"}}))

    def test_city_content_uses_the_plain_text_allow_list(self):
        with self.assertRaisesRegex(glp.StateConfigError, "must be plain text"):
            self.load_with(lambda p: p["city_content"].update({"Quillon": {"roofing": "bad <b>markup</b>"}}))
        with self.assertRaisesRegex(glp.StateConfigError, "not allowed"):
            self.load_with(lambda p: p["city_content"].update({"Quillon": {"roofing": "section § 35.30 text"}}))
        with self.assertRaisesRegex(glp.StateConfigError, "unknown trade"):
            self.load_with(lambda p: p["city_content"].update({"Quillon": {"carpets": "text"}}))

    def test_a_city_source_may_carry_an_unrendered_note_but_a_county_source_may_not(self):
        def noted(p):
            p["city_sources"]["Quillon"]["roofing"][0]["note"] = "Editor audit note, not page copy."
        prof = self.load_with(noted)
        self.assertEqual(prof["city_sources"]["Quillon"]["roofing"],
                         [{"label": "Quillon source", "url": "https://example.gov/quillon"}])
        self.run_fx()
        self.assertNotIn("Editor audit note", self.page("Quillon"))

        def county_noted(p):
            p["county_sources"] = {"Alpha": {"roofing": [{"label": "x", "url": "https://example.gov/x", "note": "n"}]}}
        with self.assertRaisesRegex(glp.StateConfigError, 'exactly "label" and "url"'):
            self.load_with(county_noted)

    def test_page_h1_text_for_a_city_and_a_county(self):
        self.assertEqual(glp.page_h1_text("Carmel", "roofing", "Indiana", "city"),
                         "Comparing Roofing Bids in Carmel, Indiana")
        self.assertEqual(glp.page_h1_text("Hamilton", "roofing", "Indiana"),
                         "Comparing Roofing Bids in Hamilton County, Indiana")


if __name__ == "__main__":
    unittest.main(verbosity=2)
