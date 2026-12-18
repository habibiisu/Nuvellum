import datetime as dt
import importlib.util
import io
import os
from pathlib import Path
import unittest
from unittest import mock

SPEC = importlib.util.spec_from_file_location("newsroom_engine", Path(__file__).parents[1] / "scripts" / "newsroom-engine.py")
engine = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(engine)


class NewsroomMigrationTests(unittest.TestCase):
    def test_feeds_match_v65(self):
        self.assertEqual(len(engine.FEEDS), 27)
        self.assertTrue(all(engine.safe_https(row[0]) for row in engine.FEEDS))

    def test_unsafe_urls_rejected(self):
        for url in ("http://example.com/", "https://localhost/x", "https://127.0.0.1/x",
                    "file:///etc/passwd", "https://user:password@www.bbc.com/"):
            with self.subTest(url=url):
                self.assertFalse(engine.safe_https(url))

    def test_source_keys_strip_www_query_and_tracking(self):
        url = "https://www.bbc.co.uk/news/a-story/?utm_source=xx&ref=r"
        self.assertEqual(engine.source_key(url), "https://bbc.co.uk/news/a-story")
        self.assertEqual(engine.canonical_url(url), "https://www.bbc.co.uk/news/a-story")

    def test_bbc_rss_tracking_parameters_are_removed_before_validation(self):
        url = "https://www.bbc.co.uk/news/articles/cwgkl47djn35o?at_medium=RSS&at_campaign=rss&topic=world"
        self.assertEqual(engine.canonical_url(url),
                         "https://www.bbc.co.uk/news/articles/cwgkl47djn35o?topic=world")
        self.assertEqual(engine.source_key(url),
                         "https://bbc.co.uk/news/articles/cwgkl47djn35o")

    def test_gemini_request_budget_fails_closed_without_network_access(self):
        previous = engine._GEMINI_HTTP_REQUESTS
        try:
            engine._GEMINI_HTTP_REQUESTS = engine.GEMINI_HTTP_REQUEST_CAP
            with self.assertRaises(engine.GeminiBudgetExhausted):
                engine.gemini("test prompt", "not-a-real-key")
        finally:
            engine._GEMINI_HTTP_REQUESTS = previous

    def test_same_story_query_variants_are_deduplicated(self):
        now = 1_777_000_000
        x = {"title": "Research announcement", "link": "https://www.nasa.gov/news/abc?utm_source=rss",
             "outlet": "NASA", "section": "Science", "timestamp": now}
        y = {**x, "link": "https://nasa.gov/news/abc?ref=home", "timestamp": now - 100}
        self.assertEqual(len(engine.select_candidates([x, y])), 1)
        self.assertEqual(engine.source_hash(x["link"]), engine.source_hash(y["link"]))

    def test_rss_parse_and_stale_rejection(self):
        now = dt.datetime(2026, 10, 20, 12, 0, tzinfo=dt.timezone.utc)
        xml = "<rss><channel><item><title>Space research expands</title>" + \
              "<link>https://www.nasa.gov/space-research</link><description>Details</description>" + \
              "<pubDate>Tue, 20 Oct 2026 10:00:00 GMT</pubDate></item>" + \
              "<item><title>Old story</title><link>https://nasa.gov/old</link>" + \
              "<pubDate>Tue, 06 Oct 2026 10:00:00 GMT</pubDate></item></channel></rss>"
        results = engine.parse_feed(xml, "NASA", "Science", now=now)
        self.assertEqual(len(results), 1)
        self.assertEqual(results[0]["title"], "Space research expands")

    def test_atom_entry_href(self):
        now = dt.datetime(2026, 10, 20, 12, 0, tzinfo=dt.timezone.utc)
        xml = '<feed xmlns="http://www.w3.org/2005/Atom"><entry><title>Major launch</title>' + \
              '<link href="https://techcrunch.com/major-launch" />' + \
              '<updated>2026-10-20T11:00:00Z</updated></entry></feed>'
        self.assertEqual(len(engine.parse_feed(xml, "TechCrunch", "Technology", now=now)), 1)

    def test_article_body_extraction(self):
        body = "<p>This detailed scientific finding is now published with extensive source material. </p>" * 25
        page = "<html><body><nav>Unrelated links</nav><main><article>" + body + \
               "</article></main></body></html>"
        text = engine.source_text(page, "scientific finding published")
        self.assertGreater(engine.words(text), 180)
        self.assertNotIn("Unrelated", text)

    def test_draft_rejects_unattributed_opinion(self):
        d = self.valid_draft()
        d["title"] = "NASA must change its research policies"
        with self.assertRaisesRegex(ValueError, "normative"):
            engine.validate_draft(d, {"title": "NASA research changes"}, "")

    def test_sensitive_risk_cannot_be_downgraded(self):
        d = self.valid_draft()
        candidate = {"title": "Police arrest suspect after fatal attack"}
        result = engine.validate_draft(d, candidate, "")
        self.assertEqual(result["risk"], "sensitive")
        self.assertIn('status: "review"', engine.frontmatter(result,
                      {"link": "https://bbc.com/x", "outlet": "BBC"}, published=False)[1])

    def test_frontmatter_matches_repo_structure(self):
        d = engine.validate_draft(self.valid_draft(), {"title": "NASA research changes"}, "")
        slug, md = engine.frontmatter(d, {"link": "https://nasa.gov/news/a", "outlet": "NASA"},
                                      published=True)
        self.assertIn('origin: "automation"', md)
        self.assertIn('editorialReview: "passed"', md)
        self.assertIn('sourceUrls: ["https://nasa.gov/news/a"]', md)
        self.assertRegex(slug, r"^[a-z0-9-]+$")
        self.assertNotIn("image:", md)

    def test_generated_article_passes_repository_integrity_gate(self):
        draft = self.valid_draft()
        article = engine.validate_draft(draft, {"title": "NASA research changes"}, "")
        slug, markdown = engine.frontmatter(article,
                    {"link": "https://nasa.gov/news/quality-check", "outlet": "NASA"},
                    published=False)
        engine.local_repository_gate(slug, markdown)

    def test_api_request_budget_blocks_network_calls(self):
        previous = engine._GEMINI_HTTP_REQUESTS
        try:
            engine._GEMINI_HTTP_REQUESTS = engine.GEMINI_HTTP_REQUEST_CAP
            with self.assertRaisesRegex(RuntimeError, "request cap"):
                engine.gemini("test", "not-a-real-key")
        finally:
            engine._GEMINI_HTTP_REQUESTS = previous

    def test_excessive_quote_fails_closed(self):
        d = self.valid_draft()
        long_quote = " ".join(["verbatim"] * 30)
        d["bodyMarkdown"] += '\n\n' + '"' + long_quote + '"'
        with self.assertRaisesRegex(ValueError, "direct quotation"):
            engine.validate_draft(d, {"title": "NASA research changes"}, "")

    @staticmethod
    def valid_draft():
        return valid_draft()


SENTENCE = "NASA published research findings based on observations and described the methods used in the study. "


def valid_draft():
    return {"title": "NASA reports findings from scientific research",
            "dek": "NASA has reported scientific findings from new observations.",
            "section": "Science", "type": "News", "risk": "low",
            "tags": ["NASA", "research"], "countries": [], "regions": [],
            "bodyMarkdown": "## Context\n" + SENTENCE * 7 + "\n\n## Findings\n" + SENTENCE * 8}


class SensitiveVerdictTests(unittest.TestCase):
    """The verifier's real verdict is written through, and the narrow legal-risk set still stops."""

    def test_cleared_sensitive_story_is_written_as_cleared(self):
        article = engine.validate_draft(valid_draft(), {"title": "Police arrest suspect after fatal attack"}, "")
        self.assertEqual(article["risk"], "sensitive")
        slug, md = engine.frontmatter(article, {"link": "https://bbc.com/x", "outlet": "BBC"},
                                      published=True, verification="cleared")
        self.assertIn('verification: "cleared"', md)
        self.assertIn('reviewedBy: "Nuvellum Verification Pipeline"', md)
        self.assertIn('status: "published"', md)
        self.assertNotIn("humanReview", md)

    def test_parked_story_keeps_its_reason(self):
        article = engine.validate_draft(valid_draft(), {"title": "Police arrest suspect after fatal attack"}, "")
        _, md = engine.frontmatter(article, {"link": "https://bbc.com/x", "outlet": "BBC"},
                                   published=False, verification="uncertain", human_review="reports a death")
        self.assertIn('verification: "uncertain"', md)
        self.assertIn('status: "review"', md)
        self.assertIn('reviewedBy: ""', md)
        self.assertIn('humanReview: "reports a death"', md)

    def test_low_risk_story_writes_no_verification_fields(self):
        article = engine.validate_draft(valid_draft(), {"title": "NASA research changes"}, "")
        _, md = engine.frontmatter(article, {"link": "https://nasa.gov/a", "outlet": "NASA"}, published=True)
        self.assertNotIn("verification:", md)
        self.assertIn('status: "published"', md)


class LegalRiskHoldTests(unittest.TestCase):
    def test_legal_risk_set_is_detected(self):
        cases = {
            "The driver died at the scene.": "death",
            "The case returns to a federal court hearing next week.": "court",
            "The school said the 15-year-old was treated for injuries.": "minor",
        }
        for headline, expected in cases.items():
            with self.subTest(headline=headline):
                reason = engine.legal_risk_hold({"title": headline, "dek": "Summary", "body": ""})
                self.assertIn(expected, reason)
        # An accusation against a named private individual can sit anywhere in the article.
        self.assertIn("allegation", engine.legal_risk_hold(
            {"title": "Report", "dek": "Summary", "body": "The filing alleges that Marcus Webb defrauded investors."}))

    def test_an_animal_company_or_stadium_age_is_not_a_minor(self):
        cases = (
            ("Escaped Bengal tiger recaptured alive in India",
             "A 12-year-old Bengal tiger escaped from a rescue centre."),
            ("Rival buys the business", "The 12-year-old company was sold on Monday."),
            ("Ground reopens", "A 9-year-old stadium reopens after repairs."),
        )
        for title, dek in cases:
            with self.subTest(dek=dek):
                self.assertEqual(engine.legal_risk_hold({"title": title, "dek": dek, "body": ""}), "")

    def test_a_bare_age_in_a_person_sentence_still_parks(self):
        for dek in ("A 12-year-old boy was reported missing.",
                    "Police said the 16-year-old student was unhurt."):
            with self.subTest(dek=dek):
                self.assertIn("minor", engine.legal_risk_hold({"title": "Report", "dek": dek, "body": ""}))

    def test_explicit_terms_always_park(self):
        for dek in ("The report named no minors.", "The report named no juvenile offenders."):
            with self.subTest(dek=dek):
                self.assertIn("minor", engine.legal_risk_hold({"title": "Report", "dek": dek, "body": ""}))

    def test_a_death_mentioned_in_passing_does_not_park_a_story(self):
        self.assertEqual(engine.legal_risk_hold(
            {"title": "Fallout 4 players share eight self-imposed rules",
             "dek": "A breakdown of creative playthrough concepts.",
             "body": "Players describe how a death in the game changes the run."}), "")

    def test_ordinary_stories_are_not_parked(self):
        for headline in (
            "She returned to the court after the injury and scored 24 points.",
            "President Marisol Duarte denied that her government hid the report.",
            "The company reported revenue growth of 12 percent.",
        ):
            with self.subTest(headline=headline):
                self.assertEqual(engine.legal_risk_hold({"title": headline, "dek": "Summary", "body": ""}), "")


class RiskTermTests(unittest.TestCase):
    """The deterministic net covers five families and leaves the rest to the model."""

    def test_narrowed_terms_do_not_escalate_ordinary_headlines(self):
        for headline in (
            "Company president steps down after a decade",
            "Minister calls for calm as ferry strike ends",
            "Ten films to watch on streaming this weekend",
            "Apple charged me twice for the same app",
        ):
            with self.subTest(headline=headline):
                self.assertFalse(engine.risk_escalation(headline))

    def test_a_single_risk_word_in_the_dek_is_not_enough(self):
        self.assertFalse(engine.risk_escalation("Awards season turns nasty", "Talk of category fraud grows."))
        self.assertTrue(engine.risk_escalation("Awards season turns nasty", "A lawsuit and a fraud allegation follow."))

    def test_narrowed_terms_still_escalate_the_real_families(self):
        for headline in (
            "Election officials certify the result",
            "Airstrikes hit the northern border",
            "Man charged with fraud after indictment",
            "Floods kill at least twelve people",
        ):
            with self.subTest(headline=headline):
                self.assertTrue(engine.risk_escalation(headline))


class RunQuotaTests(unittest.TestCase):
    """One run works more than one candidate, and the Gemini budget still stops it."""

    def run_engine(self, candidates, *, max_submissions=3, draft=None, verdict=None, write=True, thread=None):
        written = []
        drafted = []

        def fake_write(slug, markdown, candidate, token):
            written.append((slug, markdown))
            return "incoming/" + slug

        patches = [
            mock.patch.object(engine, "collect_feeds", return_value=([], [])),
            mock.patch.object(engine, "select_candidates", side_effect=lambda items, n: candidates[:n]),
            mock.patch.object(engine, "index_and_prs", return_value=(set(), [], [])),
            mock.patch.object(engine, "thread_for", side_effect=lambda c, a, k: list(thread or [])),
            mock.patch.object(engine, "duplicate_check", return_value=False),
            mock.patch.object(engine, "request", return_value="<html></html>"),
            mock.patch.object(engine, "source_text", return_value="word " * 300),
            mock.patch.object(engine, "draft_story",
                              side_effect=lambda c, s, k, t=(): drafted.append((c["link"], list(t))) or dict(draft or valid_draft())),
            mock.patch.object(engine, "review_story", return_value={}),
            mock.patch.object(engine, "verify_sensitive", return_value=verdict or {"publishable": True, "issues": [], "risk_score": 5}),
            mock.patch.object(engine, "local_repository_gate", return_value=None),
            mock.patch.object(engine, "github_write", side_effect=fake_write),
        ]
        env = {"GOOGLE_GEMINI_API_KEY": "test", "NUVELLUM_USE_DEPLOY_KEY": "on",
               "NUVELLUM_ALLOW_AUTOPUBLISH": "on"}
        out = io.StringIO()
        for p in patches:
            p.start()
        try:
            with mock.patch.dict(os.environ, env, clear=False), mock.patch("sys.stdout", out):
                code = engine.main(["--write", "--max-candidates", "6", "--max-submissions", str(max_submissions)])
        finally:
            for p in patches:
                p.stop()
        self.drafted = drafted
        return code, out.getvalue(), written

    @staticmethod
    def candidates(n=4):
        return [{"title": f"NASA research update number {i}", "link": f"https://nasa.gov/news/{i}",
                 "summary": "Summary", "outlet": "NASA", "section": "Science", "timestamp": 1_777_000_000 - i}
                for i in range(n)]

    def test_one_run_submits_several_stories(self):
        code, out, written = self.run_engine(self.candidates(4), max_submissions=3)
        self.assertEqual(code, 0)
        self.assertEqual(len(written), 3, out)
        self.assertIn('"stage": "submitted"', out)

    def test_max_submissions_one_restores_the_single_story_run(self):
        _, _, written = self.run_engine(self.candidates(4), max_submissions=1)
        self.assertEqual(len(written), 1)

    def test_quota_stops_at_the_configured_number(self):
        _, out, written = self.run_engine(self.candidates(5), max_submissions=2)
        self.assertEqual(len(written), 2)
        self.assertIn("run_quota_reached", out)

    def test_a_legal_risk_story_is_still_submitted_but_parked(self):
        draft = valid_draft()
        draft["title"] = "Driver died at the scene, police say"
        _, out, written = self.run_engine(
            [{"title": "Police arrest suspect after fatal attack", "link": "https://bbc.com/x",
              "summary": "Summary", "outlet": "BBC", "section": "Crime", "timestamp": 1_777_000_000}],
            max_submissions=1, draft=draft)
        self.assertEqual(len(written), 1)
        slug, markdown = written[0]
        self.assertIn('status: "review"', markdown)
        self.assertIn('verification: "uncertain"', markdown)
        self.assertIn("humanReview:", markdown)
        self.assertIn("legal_risk_hold", out)

    def test_a_verified_sensitive_story_reaches_the_publish_path(self):
        _, out, written = self.run_engine(
            [{"title": "Police arrest suspect in election fraud inquiry", "link": "https://bbc.com/x",
              "summary": "Summary", "outlet": "BBC", "section": "Crime", "timestamp": 1_777_000_000}],
            max_submissions=1)
        self.assertEqual(len(written), 1)
        _, markdown = written[0]
        self.assertIn('status: "published"', markdown)
        self.assertIn('verification: "cleared"', markdown)
        self.assertIn('reviewedBy: "Nuvellum Verification Pipeline"', markdown)
        self.assertNotIn("legal_risk_hold", out)


def filler_archive(count=300):
    """An archive the size of the live one, so rarity means what it means in production."""
    return [{"title": f"Regional council {n} approves its annual budget",
             "dek": f"Council {n} set spending priorities for the coming year.",
             "publishedAt": f"2026-09-{(n % 27) + 1:02d}T08:00:00Z", "slug": f"filler-{n}",
             "section": "World", "tags": [f"Council {n}"], "countries": []} for n in range(count)]


ARCHIVE = [
    {"title": "Grand Theft Auto VI launch threatens Hollywood blockbusters and gaming rivals",
     "dek": "Rockstar Games' open-world sequel arrives in November with a marketing budget to match.",
     "publishedAt": "2026-11-14T10:00:00Z", "slug": "gta-vi-launch", "section": "Gaming",
     "tags": ["Grand Theft Auto VI", "Rockstar Games"], "countries": ["United States"]},
    {"title": "Before GTA 6, Grand Theft Auto 5 suffered a historic pre-launch leak",
     "dek": "A decade ago a build of the previous game escaped before release.",
     "publishedAt": "2026-10-18T09:00:00Z", "slug": "gta-5-leak", "section": "Gaming",
     "tags": ["Grand Theft Auto", "Rockstar Games"], "countries": []},
    {"title": "Landman season 3 begins production in Texas",
     "dek": "The Paramount+ drama returns to the Permian Basin.",
     "publishedAt": "2026-10-01T09:00:00Z", "slug": "landman", "section": "Film & TV",
     "tags": ["Landman"], "countries": ["United States"]},
] + filler_archive()


def gta_candidate(**kw):
    base = {"title": "Rockstar confirms Grand Theft Auto VI release date",
            "link": "https://www.bbc.com/news/gta-vi-date",
            "summary": "Rockstar Games said Grand Theft Auto VI will arrive in November.",
            "outlet": "BBC", "section": "Gaming", "timestamp": 1_777_000_000}
    base.update(kw)
    return base


class ThreadRetrievalTests(unittest.TestCase):
    """The thread is a lookup over Nuvellum's own archive, and it is never invented."""

    def test_shortlist_finds_earlier_stories_about_the_same_entity(self):
        rows = engine.thread_shortlist(gta_candidate(), ARCHIVE)
        self.assertEqual([row["slug"] for row in rows], ["gta-vi-launch", "gta-5-leak"])

    def test_shortlist_keeps_newest_first(self):
        rows = engine.thread_shortlist(gta_candidate(), ARCHIVE)
        self.assertGreater(rows[0]["publishedAt"], rows[1]["publishedAt"])

    def test_shortlist_is_empty_without_a_shared_entity(self):
        rows = engine.thread_shortlist(
            {"title": "Wales bans plastic wet wipes ahead of the rest of the United Kingdom",
             "summary": "The Welsh government will outlaw plastic wet wipes."}, ARCHIVE)
        self.assertEqual(rows, [])

    def test_no_shortlist_means_no_model_call(self):
        with mock.patch.object(engine, "gemini", side_effect=AssertionError("no model call expected")):
            self.assertEqual(engine.thread_for(
                {"title": "Wales bans plastic wet wipes", "summary": "The Welsh government acts."},
                ARCHIVE, "key"), [])

    def test_empty_archive_is_not_an_error(self):
        self.assertEqual(engine.thread_shortlist(gta_candidate(), []), [])
        self.assertEqual(engine.thread_for(gta_candidate(), [], "key"), [])

    def test_matcher_keeps_only_the_stories_that_continue_the_thread(self):
        shortlist = engine.thread_shortlist(gta_candidate(), ARCHIVE)
        with mock.patch.object(engine, "gemini", return_value={"sameThread": [1]}):
            thread = engine.confirm_thread(gta_candidate(), shortlist, "key")
        self.assertEqual([row["slug"] for row in thread], ["gta-vi-launch"])

    def test_a_shared_place_is_not_a_thread(self):
        candidate = {"title": "Tesla Cybercab crashes in Texas", "summary": "A robotaxi was involved."}
        shortlist = engine.thread_shortlist(candidate, ARCHIVE)
        # The place alone reaches the shortlist; the matcher is what refuses it.
        self.assertIn("landman", [row["slug"] for row in shortlist])
        with mock.patch.object(engine, "gemini", return_value={"sameThread": []}):
            self.assertEqual(engine.confirm_thread(candidate, shortlist, "key"), [])

    def test_the_matcher_cannot_return_a_story_that_was_not_offered(self):
        shortlist = engine.thread_shortlist(gta_candidate(), ARCHIVE)
        with mock.patch.object(engine, "gemini", return_value={"sameThread": [1, 99, "2", True, 1]}):
            thread = engine.confirm_thread(gta_candidate(), shortlist, "key")
        self.assertEqual([row["slug"] for row in thread], ["gta-vi-launch"])

    def test_invalid_matcher_output_fails_closed(self):
        shortlist = engine.thread_shortlist(gta_candidate(), ARCHIVE)
        with mock.patch.object(engine, "gemini", return_value={"sameThread": "1"}):
            with self.assertRaisesRegex(ValueError, "thread-matcher"):
                engine.confirm_thread(gta_candidate(), shortlist, "key")

    def test_at_most_five_earlier_stories_are_passed_on(self):
        archive = [{"title": f"Grand Theft Auto VI update number {n}",
                    "dek": "Rockstar Games said more.", "publishedAt": f"2026-11-{n:02d}T00:00:00Z",
                    "slug": f"gta-{n}", "section": "Gaming", "tags": [], "countries": []}
                   for n in range(1, 11)] + filler_archive()
        shortlist = engine.thread_shortlist(gta_candidate(), archive)
        with mock.patch.object(engine, "gemini", return_value={"sameThread": list(range(1, 11))}):
            thread = engine.confirm_thread(gta_candidate(), shortlist, "key")
        self.assertEqual(len(thread), 5)


class ThreadBodyTests(unittest.TestCase):
    """Both additions with a thread; neither without one."""

    def draft(self, **kw):
        d = valid_draft()
        d.update(kw)
        return d

    def test_a_thread_adds_the_what_is_new_and_what_to_watch_sentences(self):
        article = engine.validate_draft(
            self.draft(whatsNew="Since Nuvellum reported in November that the game would slip, "
                                "Rockstar has named a date.",
                       watchNext="It is not yet clear whether the launch will hold."),
            gta_candidate(), "", ARCHIVE[:1])
        self.assertIn("Since Nuvellum reported in November", article["body"])
        self.assertTrue(article["body"].rstrip().endswith("whether the launch will hold."))
        self.assertIn("## Findings", article["body"])

    def test_no_thread_omits_both_additions(self):
        article = engine.validate_draft(
            self.draft(whatsNew="Since we last reported on this, much has changed.",
                       watchNext="Watch this space."),
            {"title": "NASA research changes"}, "")
        self.assertNotIn("much has changed", article["body"])
        self.assertNotIn("Watch this space", article["body"])
        self.assertEqual(article["body"], valid_draft()["bodyMarkdown"].strip())

    def test_a_thread_without_the_what_is_new_line_is_refused(self):
        with self.assertRaisesRegex(ValueError, "what-is-new"):
            engine.validate_draft(self.draft(watchNext="Watch this space."), gta_candidate(), "", ARCHIVE[:1])

    def test_a_thread_without_the_what_to_watch_line_is_refused(self):
        with self.assertRaisesRegex(ValueError, "what-to-watch"):
            engine.validate_draft(self.draft(whatsNew="Since Nuvellum reported in November, much has changed."),
                                  gta_candidate(), "", ARCHIVE[:1])

    def test_a_body_that_claims_earlier_coverage_without_a_thread_is_refused(self):
        d = self.draft()
        d["bodyMarkdown"] += "\n\nSince we last reported on this subject, the picture has changed."
        with self.assertRaisesRegex(ValueError, "no thread"):
            engine.validate_draft(d, {"title": "NASA research changes"}, "")

    def test_the_catch_up_sentence_sits_under_the_lede(self):
        article = engine.validate_draft(
            self.draft(whatsNew="Since Nuvellum reported in November that the game would slip, "
                                "Rockstar has named a date.",
                       watchNext="It is not yet clear whether the launch will hold."),
            gta_candidate(), "", ARCHIVE[:1])
        blocks = article["body"].split("\n\n")
        self.assertTrue(blocks[0].startswith("## Context"))
        self.assertTrue(blocks[1].startswith("Since Nuvellum reported in November"))
        self.assertTrue(article["body"].rstrip().endswith("whether the launch will hold."))

    def test_a_catch_up_sentence_that_repeats_the_body_is_refused(self):
        repeated = "The NASA published research findings based on observations and described the methods used in the study."
        with self.assertRaisesRegex(ValueError, "restates"):
            engine.validate_draft(self.draft(whatsNew="Since Nuvellum reported in November that " + repeated,
                                             watchNext="It is unclear."),
                                  gta_candidate(), "", ARCHIVE[:1])

    def test_an_interview_gets_no_additions(self):
        article = engine.validate_draft(
            self.draft(whatsNew="Since Nuvellum reported in November that the game would slip, "
                                "Rockstar has named a date.",
                       watchNext="It is not yet clear whether the launch will hold.",
                       sourceForm="interview"),
            gta_candidate(), "", ARCHIVE[:1])
        self.assertNotIn("Since Nuvellum reported", article["body"])
        self.assertNotIn("whether the launch will hold", article["body"])

    def test_an_interview_headline_also_suppresses_the_additions(self):
        candidate = gta_candidate(title="Rockstar boss on why Grand Theft Auto VI slipped")
        article = engine.validate_draft(
            self.draft(whatsNew="Since Nuvellum reported in November that the game would slip, "
                                "Rockstar has named a date.",
                       watchNext="It is not yet clear whether the launch will hold."),
            candidate, "", ARCHIVE[:1])
        self.assertNotIn("whether the launch will hold", article["body"])

    def test_the_what_is_new_line_must_say_when_we_last_reported(self):
        with self.assertRaisesRegex(ValueError, "when Nuvellum last reported"):
            engine.validate_draft(self.draft(whatsNew="Since our last story, the game has slipped again.",
                                             watchNext="It is unclear."),
                                  gta_candidate(), "", ARCHIVE[:1])

    def test_the_additions_may_not_carry_markup(self):
        with self.assertRaisesRegex(ValueError, "markup"):
            engine.validate_draft(self.draft(whatsNew="Since <b>we</b> last reported, things changed.",
                                             watchNext="It is unclear."),
                                  gta_candidate(), "", ARCHIVE[:1])

    def test_the_what_to_watch_line_is_one_sentence(self):
        with self.assertRaisesRegex(ValueError, "single sentence"):
            engine.validate_draft(self.draft(whatsNew="Since Nuvellum reported in November, a date was named.",
                                             watchNext="It is unclear. More may follow."),
                                  gta_candidate(), "", ARCHIVE[:1])

    def test_an_overlong_addition_is_refused(self):
        with self.assertRaisesRegex(ValueError, "longer than"):
            engine.validate_draft(self.draft(whatsNew="Since Nuvellum reported in November, " + "word " * 60,
                                             watchNext="It is unclear."),
                                  gta_candidate(), "", ARCHIVE[:1])

    def test_the_reviewer_is_given_the_earlier_coverage(self):
        payload = engine.thread_review_payload({"body": "x"}, "source", gta_candidate(), ARCHIVE[:1])
        self.assertEqual(payload["earlierNuvellumStories"][0]["headline"], ARCHIVE[0]["title"])
        self.assertEqual(engine.thread_review_note([]), "")
        self.assertIn("earlierNuvellumStories", engine.thread_review_note(ARCHIVE[:1]))

    def test_the_draft_prompt_carries_the_thread_and_asks_for_both_fields(self):
        with mock.patch.object(engine, "gemini", return_value={}) as fake:
            engine.draft_story(gta_candidate(), "source text", "key", ARCHIVE[:2])
        prompt = fake.call_args[0][0]
        self.assertIn("earlierNuvellumStories", prompt)
        self.assertIn("whatsNew", prompt)
        self.assertIn("watchNext", prompt)

    def test_the_draft_prompt_forbids_earlier_coverage_without_a_thread(self):
        with mock.patch.object(engine, "gemini", return_value={}) as fake:
            engine.draft_story(gta_candidate(), "source text", "key", [])
        prompt = fake.call_args[0][0]
        self.assertNotIn("earlierNuvellumStories", prompt)
        self.assertIn("no earlier story on this subject", prompt)


class ThreadRunTests(RunQuotaTests):
    """A real run retrieves the thread once per candidate and writes both sentences."""

    def test_the_run_drafts_from_the_thread_it_found(self):
        draft = valid_draft()
        draft["whatsNew"] = "Since Nuvellum reported in November, Rockstar has named a date."
        draft["watchNext"] = "It is not yet clear whether the date will hold."
        code, out, written = self.run_engine(self.candidates(1), max_submissions=1, draft=draft,
                                             thread=ARCHIVE[:1])
        self.assertEqual(code, 0, out)
        self.assertEqual(self.drafted[0][1], ARCHIVE[:1])
        _, markdown = written[0]
        self.assertIn("Since Nuvellum reported in November", markdown)
        self.assertIn("It is not yet clear whether the date will hold.", markdown)
        self.assertIn('"thread_stories": 1', out)

    def test_a_run_without_earlier_coverage_writes_no_thread_lines(self):
        draft = valid_draft()
        draft["whatsNew"] = "Since we last reported, much has changed."
        draft["watchNext"] = "Watch this space."
        _, out, written = self.run_engine(self.candidates(1), max_submissions=1, draft=draft, thread=[])
        _, markdown = written[0]
        self.assertNotIn("much has changed", markdown)
        self.assertNotIn("Watch this space", markdown)
        self.assertIn('"thread_stories": 0', out)


if __name__ == "__main__":
    unittest.main()
