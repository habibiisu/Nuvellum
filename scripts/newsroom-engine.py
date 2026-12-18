#!/usr/bin/env python3
"""Nuvellum newsroom v6.5 migration: feed -> source -> Gemini -> guarded GitHub branch.

Safe by default: without --write, never changes GitHub. No external Python packages.
The existing GitHub editorial PR + image-acquisition + publication gates remain authoritative.
"""
from __future__ import annotations

import argparse
import base64
import datetime as dt
import email.utils
import hashlib
import html
from html.parser import HTMLParser
import ipaddress
import json
import math
import os
from pathlib import Path
import re
import socket
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from concurrent.futures import ThreadPoolExecutor, as_completed

REPO = "Sh-010/Nuvellum"
FEEDS = [
    ("https://feeds.bbci.co.uk/news/world/rss.xml", "BBC", "World"),
    ("https://www.aljazeera.com/xml/rss/all.xml", "Al Jazeera", "World"),
    ("https://www.france24.com/en/rss", "France 24", "World"),
    ("https://rss.dw.com/rdf/rss-en-all", "Deutsche Welle", "World"),
    ("https://feeds.bbci.co.uk/news/business/rss.xml", "BBC", "Business"),
    ("https://www.cnbc.com/id/100003114/device/rss/rss.html", "CNBC", "Business"),
    ("https://fortune.com/feed/", "Fortune", "Business"),
    ("https://feeds.bbci.co.uk/news/technology/rss.xml", "BBC", "Technology"),
    ("https://techcrunch.com/feed/", "TechCrunch", "Technology"),
    ("https://www.theverge.com/rss/index.xml", "The Verge", "Technology"),
    ("https://feeds.arstechnica.com/arstechnica/index", "Ars Technica", "Technology"),
    ("https://feeds.bbci.co.uk/news/science_and_environment/rss.xml", "BBC", "Science"),
    ("https://www.nasa.gov/feed/", "NASA", "Science"),
    ("https://www.sciencedaily.com/rss/top/science.xml", "ScienceDaily", "Science"),
    ("https://www.fbi.gov/feeds/national-press-releases/rss.xml", "FBI", "Crime"),
    ("https://www.theguardian.com/us-news/us-crime/rss", "The Guardian", "Crime"),
    ("https://feeds.bbci.co.uk/sport/rss.xml?edition=uk", "BBC", "Sports"),
    ("https://www.skysports.com/rss/12040", "Sky Sports", "Sports"),
    ("https://feeds.bbci.co.uk/news/entertainment_and_arts/rss.xml", "BBC", "Culture"),
    ("https://www.theguardian.com/culture/rss", "The Guardian", "Culture"),
    ("https://www.theguardian.com/film/rss", "The Guardian", "Film & TV"),
    ("https://variety.com/feed/", "Variety", "Film & TV"),
    ("https://deadline.com/feed/", "Deadline", "Film & TV"),
    ("https://www.animenewsnetwork.com/all/rss.xml?ann-edition=us", "Anime News Network", "Anime"),
    ("https://feeds.feedburner.com/ign/all", "IGN", "Gaming"),
    ("https://www.polygon.com/rss/index.xml", "Polygon", "Gaming"),
    ("https://www.gamesindustry.biz/feed", "GamesIndustry.biz", "Gaming"),
]
SECTIONS = {"World", "Business", "Technology", "Science", "Crime", "Sports", "Culture", "Film & TV", "Anime", "Gaming"}
TYPES = {"News", "Analysis", "Explainer"}
REGIONS = {"north-america", "latin-america-caribbean", "europe-central-asia", "middle-east-north-africa",
           "sub-saharan-africa", "south-asia", "east-asia", "southeast-asia-oceania"}
BLOCKED_PATH = re.compile(r"/(?:video|watch|liveblog|live-updates|podcast|audio|gallery|in-pictures|pictures|photos|slideshow|newsletter|quiz)(?:/|-)", re.I)
BLOCKED_TITLE = re.compile(r"^(?:live|watch|video|listen|podcast|gallery|photos?|quiz)\b|\blive(?: blog| updates|:)\b|\bas it happened\b", re.I)
COMMENTARY = re.compile(r"\b(opinion|editorial|review|best of|buyers? guide|gift guide|ranking|listicle)\b", re.I)
# Deterministic escalation on top of the model's own risk label. Deliberately narrow:
# politics and elections, armed conflict, crime, legal allegations and serious harm.
# The previous list also escalated on "president", "minister", "attack", "court", "crime",
# "charged" and "fraud", which tripped about a quarter of live feed items and starved the
# publication gate for no editorial gain. Everything outside these five families is left
# to the review and verification passes, which judge every story against its own source.
RISK_TERMS = re.compile(
    r"\b(elections?|electoral|ballots?|referend(?:um|a)|voter fraud|impeach\w*|parliament\w*|coup|"
    r"war|warfare|airstrikes?|missiles?|drone attack|invasion|ceasefire|troops|militants?|insurgen\w*|"
    r"terror\w*|hostages?|bombing|shelling|"
    r"murder\w*|homicide|manslaughter|shooting|stabbed|assault\w*|arrest\w*|indict\w*|convicted|sentenced|"
    r"plea deal|lawsuit|sued|allegations?|misconduct|corruption|bribery|"
    r"sexual (?:abuse|assault|harassment)|rape|"
    r"died|deaths?|kill(?:ed|s|ing)?|fatal\w*|casualt\w*|data breach|ransomware|cyberattack)\b", re.I)


def risk_escalation(headline, dek=""):
    """True when a headline is about one of the five families, or two show up in the dek.

    A single word in a standfirst is not enough: "category fraud" in an awards piece or
    "war" in a game title is not sensitive reporting, and the review and verification
    passes already judge those stories on their source.
    """
    if RISK_TERMS.search(headline or ""):
        return True
    return len({m.group(0).lower() for m in RISK_TERMS.finditer(dek or "")}) >= 2


# The narrow set that always needs a person, even after a clean verification pass:
# allegations of wrongdoing against a named private individual, a death or a court
# proceeding, and anything naming a minor. Checked deterministically on the finished
# article here, and again by the publication gate (scripts/lib/editorial.mjs), so a
# missed model flag cannot publish one of these.
LEGAL_DEATH = re.compile(
    r"\b(died|dead|deaths?|death toll|killed|killing|fatal\w*|body (?:was )?found|"
    r"autops\w*|suicide|obituar\w*)\b", re.I)
LEGAL_COURT = re.compile(
    r"\b(court (?:case|hearing|ruling|filing|order|battle|proceeding)|in court|"
    r"appeared in court|trial|jury|judge|verdict|sentenc\w*|indict\w*|lawsuit|sued|"
    r"prosecutor\w*|prosecution|arraign\w*|plea (?:deal|agreement)|testif\w*|testimony|"
    r"subpoena|injunction|extradition)\b", re.I)
# A minor is judged in two steps. Explicit terms always park. A bare age parks only when
# the same sentence names a person: "a 12-year-old Bengal tiger", "a 12-year-old company"
# and "a 12-year-old stadium" are not minors, and parking them buries real stories.
LEGAL_MINOR_EXPLICIT = re.compile(
    r"\b(minors?|juvenile|under-?18|child (?:victim|abuse|pornograph\w*)|"
    r"school(?:girl|boy|pupil)s?)\b", re.I)
LEGAL_MINOR_AGE = re.compile(
    r"\b(?:1[0-7]|[1-9])[- ]year[- ]old\b|\b(?:1[0-7]|[1-9]) years? old\b", re.I)
LEGAL_PERSON_CONTEXT = re.compile(
    r"\b(child|children|boy|girl|teen|teens|teenager|student|pupil|school|son|daughter|"
    r"brother|sister|victim|suspect|witness|family|police said)\b", re.I)
LEGAL_ALLEGATION = re.compile(
    r"\b(accused|accuses|alleged|alleging|allegations?|charged with|investigated (?:for|over)|"
    r"sued (?:for|by)|raped|assaulted|molested|abused|harassed|defrauded|embezzl\w*|"
    r"stalked|threatened|blackmailed)\b", re.I)
PERSON_NAME = re.compile(r"\b([A-Z][a-z][a-z'\u2019.-]+)\s+(?:[A-Z]\.\s+)?([A-Z][a-z][a-z'\u2019.-]+)\b")
PUBLIC_ROLE = re.compile(
    r"\b(President|Prime Minister|Minister|Chancellor|Senator|Governor|Mayor|Judge|Justice|"
    r"General|Colonel|Admiral|Sheriff|Chief|Commissioner|Secretary|Spokesperson|Spokesman|"
    r"Spokeswoman|CEO|Chair|Chairman|Director|Coach|Professor|Doctor|Dr|King|Queen|Prince|"
    r"Princess|Pope|Imam|Rabbi|Bishop|Captain|Officer|Ambassador|MP|Congressman|"
    r"Congresswoman)\b")
# Place and organisation words that the name pattern would otherwise read as a person.
NOT_A_PERSON = {
    "New", "Los", "Las", "San", "Santa", "Saint", "Hong", "United", "Wall", "Silicon",
    "North", "South", "East", "West", "Middle", "Saudi", "Tel", "Cape", "Grand", "Port",
    "World", "National", "Federal", "European", "African", "Asian", "American", "British",
    "Daily", "Times", "Post", "Guardian", "Financial", "Associated", "Press", "Apple", "Meta",
    "Google", "Microsoft", "Amazon", "Tesla", "OpenAI", "Netflix", "Disney", "Paramount",
}
VERIFICATION_REVIEWER = "Nuvellum Verification Pipeline"
# Thread context: what Nuvellum itself has already published about this subject.
# The archive lookup is pure Python over the search index the run already fetches, so a
# story costs no extra service and no extra request when there is no earlier coverage.
THREAD_ARCHIVE_LIMIT = 5        # earlier stories handed to the writer
THREAD_SHORTLIST_LIMIT = 8      # archive rows the matcher chooses from
THREAD_MIN_SCORE = 4.0          # idf sum a row needs to reach the shortlist
THREAD_MIN_TOKEN_IDF = 3.0      # ignore tokens spread across the whole archive
# A catch-up sentence that only repeats the body adds words and no value.
THREAD_RESTATEMENT = 0.6
# A piece that is one person speaking has nothing to update; the additions are skipped.
INTERVIEW_MARKERS = re.compile(
    r"\b(interview|q&a|in conversation|talks? (?:to|about|us through)|speaks? to|"
    r"on why|reflects? on|discusses|opens up|sits down|says why)\b", re.I)
# Words that are never a subject on their own: they match hundreds of headlines.
THREAD_STOPWORDS = frozenset("""the a an and or of to in on at by for with from as is are was were be
been it its this that these those his her their our your my new old first second third last next top
best more most many much some any all no not now then than into over under after before amid during
says said say report reports reported update updates live breaking exclusive analysis opinion review
video photos watch week weeks year years day days month months president prime minister chancellor
senator governor mayor judge justice general chief secretary director chair chairman ceo king queen
prince princess united states british american european global world national federal international
news latest today tomorrow yesterday morning night monday tuesday wednesday thursday friday saturday
sunday january february march april may june july august september october november december how why
what who when where which while but if so up out off back down again still just even also very will
would could should can may might must world business technology science crime sports culture film tv
anime gaming desk newsroom nuvellum""".split())
# A draft may only talk about earlier coverage when a thread was actually found.
EARLIER_COVERAGE_CLAIM = re.compile(
    r"\b(?:since (?:we|nuvellum) last (?:reported|wrote|covered)|as we (?:reported|wrote)|"
    r"we (?:reported|wrote) (?:in|earlier|last)|our (?:last|earlier) (?:story|report|coverage)|"
    r"nuvellum (?:last )?(?:reported|wrote)|in our (?:earlier|previous) (?:story|report|coverage))",
    re.I)
TRACK = re.compile(r"^(utm_.*|at_.*|fbclid|gclid|dclid|msclkid|yclid|igshid|mc_cid|mc_eid|_ga|_gl|ref|ref_src|source|src|partner|share)$", re.I)
USER_AGENT = "NuvellumNewsroom/6.5 (+https://nuvellum.news)"
MAX_BYTES = 2_000_000
MAX_SOURCE_AGE_H = 72
# Hard upper bound on Gemini HTTP requests within any single run, including retries.
# Five candidates can each require duplicate review, drafting, editorial review and,
# for sensitive material, a second verification pass. Two attempts per call fit this
# bounded budget while preventing a single failed candidate from exhausting the run.
GEMINI_HTTP_REQUEST_CAP = 32
_GEMINI_HTTP_REQUESTS = 0


class GeminiBudgetExhausted(RuntimeError):
    """The bounded per-run model budget is exhausted; stop candidate processing."""


def safe_https(value: str) -> bool:
    try:
        u = urllib.parse.urlsplit(value)
        if u.scheme != "https" or not u.hostname or u.username or u.password or u.port not in (None, 443):
            return False
        host = u.hostname.lower()
        if host in ("localhost", "localhost.localdomain") or host.endswith((".local", ".internal", ".localhost")):
            return False
        try:
            return ipaddress.ip_address(host).is_global
        except ValueError:
            return bool(re.fullmatch(r"[a-z0-9.-]+", host) and "." in host)
    except (ValueError, AttributeError):
        return False


def canonical_url(raw: str) -> str:
    if not safe_https(raw):
        raise ValueError("unsafe or non-HTTPS source link")
    u = urllib.parse.urlsplit(raw.strip())
    query = urllib.parse.parse_qsl(u.query, keep_blank_values=True)
    kept = [(k, v) for k, v in query if not TRACK.match(k)]
    return urllib.parse.urlunsplit(("https", u.hostname.lower(), u.path.rstrip("/") or "/",
                                    urllib.parse.urlencode(kept), ""))


def source_key(raw: str) -> str:
    u = urllib.parse.urlsplit(canonical_url(raw))
    return "https://" + u.hostname.removeprefix("www.") + (u.path.rstrip("/") or "/")


def source_hash(raw: str) -> str:
    # JavaScript Math.imul FNV-1a, matching n8n v6.5 branch suffix.
    h = 0x811C9DC5
    for char in source_key(raw):
        h = ((h ^ ord(char)) * 0x01000193) & 0xFFFFFFFF
    return f"{h:08x}"


class HTTPSOnlyRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        if not safe_https(newurl):
            raise ValueError("unsafe redirect target")
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def request(url: str, *, method="GET", payload=None, token=None, timeout=18, max_bytes=MAX_BYTES):
    if not safe_https(url):
        raise ValueError("blocked URL")
    headers = {"User-Agent": USER_AGENT, "Accept": "application/json, application/xml, text/xml, text/html, */*"}
    if token:
        headers["Authorization"] = "Bearer " + token
        headers["X-GitHub-Api-Version"] = "2022-11-28"
    body = None
    if payload is not None:
        headers["Content-Type"] = "application/json"
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    req = urllib.request.Request(url, data=body, headers=headers, method=method)
    with urllib.request.build_opener(HTTPSOnlyRedirect).open(req, timeout=timeout) as res:
        data = res.read(max_bytes + 1)
        if len(data) > max_bytes:
            raise ValueError("oversized response")
        return data.decode("utf-8", errors="replace")


def json_request(url, **kw):
    return json.loads(request(url, **kw))


def strip_tags(text):
    return html.unescape(re.sub(r"<[^>]*>", " ", str(text or ""))).replace("\xa0", " ").strip()


def words(text):
    return len(re.findall(r"\b[\w'-]+\b", text or ""))


def child_text(elem, name):
    for child in elem:
        if child.tag.rsplit("}", 1)[-1].lower() == name.lower():
            return "".join(child.itertext()).strip()
    return ""


def parse_time(value):
    if not value:
        return None
    try:
        d = email.utils.parsedate_to_datetime(value)
    except (ValueError, TypeError):
        try:
            d = dt.datetime.fromisoformat(value.replace("Z", "+00:00"))
        except (ValueError, TypeError):
            return None
    if d.tzinfo is None:
        d = d.replace(tzinfo=dt.timezone.utc)
    return d.astimezone(dt.timezone.utc)


def parse_feed(xml_text, outlet, section, now=None):
    now = now or dt.datetime.now(dt.timezone.utc)
    root = ET.fromstring(xml_text)
    items = []
    for el in root.iter():
        if el.tag.rsplit("}", 1)[-1].lower() not in ("item", "entry"):
            continue
        title = child_text(el, "title")
        link = child_text(el, "link")
        if not link:
            for c in el:
                if c.tag.rsplit("}", 1)[-1].lower() == "link" and c.attrib.get("href"):
                    link = c.attrib["href"]
                    break
        if not title or not link or BLOCKED_TITLE.search(title) or COMMENTARY.search(title):
            continue
        if BLOCKED_PATH.search(link):
            continue
        try:
            link = canonical_url(link)
        except ValueError:
            continue
        when = next((parse_time(child_text(el, k)) for k in ("pubDate", "published", "updated", "date")
                     if parse_time(child_text(el, k))), None)
        if when is None or when > now + dt.timedelta(hours=2) or now - when > dt.timedelta(hours=MAX_SOURCE_AGE_H):
            continue
        description = child_text(el, "description") or child_text(el, "summary") or child_text(el, "content")
        items.append({"title": strip_tags(title), "link": link, "summary": strip_tags(description),
                      "outlet": outlet, "section": section, "timestamp": when.timestamp()})
    return items


class ArticleExtractor(HTMLParser):
    """Extract article/main text and JSON-LD without depending on external packages."""
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.stack = []
        self.text_parts = []
        self.ld_parts = []
        self.ld = False
        self.depth = 0
        self.blocked = 0

    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        self.stack.append(tag)
        if tag == "script" and a.get("type", "").lower() == "application/ld+json":
            self.ld = True
            self.ld_parts.append("")
            return
        if tag in ("article", "main"):
            self.depth += 1
        if tag in ("script", "style", "nav", "header", "footer", "aside", "form", "noscript"):
            self.blocked += 1
        if tag in ("p", "h1", "h2", "h3", "li"):
            self.text_parts.append(" ")

    def handle_endtag(self, tag):
        if tag == "script" and self.ld:
            self.ld = False
        if tag in ("article", "main") and self.depth > 0:
            self.depth -= 1
        if tag in ("script", "style", "nav", "header", "footer", "aside", "form", "noscript") and self.blocked > 0:
            self.blocked -= 1
        if tag in self.stack:
            self.stack = self.stack[:len(self.stack) - 1 - self.stack[::-1].index(tag)]

    def handle_data(self, data):
        if self.ld:
            self.ld_parts[-1] += data
        elif self.depth and not self.blocked:
            self.text_parts.append(data)


def source_text(page, headline, fallback=""):
    parser = ArticleExtractor()
    parser.feed(page)
    structured = []
    for block in parser.ld_parts:
        try:
            def visit(v):
                if isinstance(v, list):
                    for x in v: visit(x)
                elif isinstance(v, dict):
                    if isinstance(v.get("articleBody"), str):
                        structured.append(v["articleBody"])
                    for x in v.values():
                        if isinstance(x, (list, dict)):
                            visit(x)
            visit(json.loads(block))
        except (ValueError, RecursionError):
            pass
    choices = sorted(structured, key=words, reverse=True) + [" ".join(parser.text_parts), fallback]
    title_terms = [w.lower() for w in re.findall(r"[a-z0-9]{5,}", headline.lower())]
    for candidate in choices:
        cleaned = re.sub(r"\s+", " ", strip_tags(candidate)).strip()
        on_topic = len(title_terms) < 2 or sum(t in cleaned[:2500].lower() for t in title_terms) >= 2
        if on_topic and words(cleaned) >= 180:
            return " ".join(cleaned.split()[:2200])
    return ""


def select_candidates(items, max_candidates=5):
    items = sorted(items, key=lambda x: x["timestamp"], reverse=True)
    unique = []
    seen = set()
    for x in items:
        key = source_key(x["link"])
        if key not in seen:
            seen.add(key)
            unique.append(x)
    result, hosts, sections = [], set(), set()
    for varied in (True, False):
        for x in unique:
            host = urllib.parse.urlsplit(x["link"]).hostname.removeprefix("www.")
            if x in result or host in hosts or (varied and x["section"] in sections):
                continue
            result.append(x)
            hosts.add(host)
            sections.add(x["section"])
            if len(result) >= max_candidates:
                return result
    return result


def gemini(prompt, api_key, *, model=None):
    global _GEMINI_HTTP_REQUESTS
    model = model or os.getenv("NUVELLUM_GEMINI_MODEL", "gemini-3.5-flash-lite")
    if not re.fullmatch(r"[a-zA-Z0-9._-]+", model):
        raise ValueError("Invalid model name")
    endpoint = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
    body = {
        "contents": [{"role": "user", "parts": [{"text": prompt}]}],
        "generationConfig": {"responseMimeType": "application/json", "temperature": 0.2}
    }
    for attempt in range(2):
        if _GEMINI_HTTP_REQUESTS >= GEMINI_HTTP_REQUEST_CAP:
            raise GeminiBudgetExhausted(
                f"Gemini request cap reached; budget exhausted ({_GEMINI_HTTP_REQUESTS}/{GEMINI_HTTP_REQUEST_CAP}); "
                "remaining candidates were safely skipped"
            )
        _GEMINI_HTTP_REQUESTS += 1
        try:
            req = urllib.request.Request(endpoint, data=json.dumps(body).encode(), method="POST",
                                         headers={"Content-Type": "application/json", "x-goog-api-key": api_key,
                                                  "User-Agent": USER_AGENT})
            with urllib.request.urlopen(req, timeout=75) as res:
                response = json.load(res)
            parts = response["candidates"][0]["content"]["parts"]
            text = "".join(p.get("text", "") for p in parts)
            return json.loads(text)
        except urllib.error.HTTPError as e:
            if e.code not in (429, 500, 502, 503) or attempt == 1:
                raise RuntimeError(f"Gemini API returned HTTP {e.code}") from None
            time.sleep(2 * (attempt + 1))
        except urllib.error.URLError:
            if attempt == 1:
                raise RuntimeError("Gemini network request failed after retry") from None
            time.sleep(2)
    raise RuntimeError("Gemini unavailable")


def index_and_prs(token):
    # An unreachable index is not proof of uniqueness: fail closed.
    indexed = json_request("https://nuvellum.vercel.app/search-index.json")
    if isinstance(indexed, dict):
        indexed = indexed.get("articles", indexed.get("items", []))
    if not isinstance(indexed, list):
        raise ValueError("Search index shape unexpectedly changed")
    prs = json_request(f"https://api.github.com/repos/{REPO}/pulls?state=open&per_page=100", token=token)
    if not isinstance(prs, list):
        raise ValueError("GitHub PR list unavailable")
    sources = set()
    published_titles = []
    archive = []
    pr_titles = []
    for row in indexed:
        if isinstance(row, dict):
            published_titles.append(str(row.get("title", "")))
            if str(row.get("status") or "published") == "published":
                archive.append(row)
            for url in row.get("sourceUrls", []):
                try: sources.add(source_key(url))
                except ValueError: pass
    for pr in prs:
        pr_titles.append(re.sub(r"^Editorial:\s*", "", str(pr.get("title", "")), flags=re.I))
        for url in re.findall(r"\*\*Source:\*\*\s*(https://\S+)", pr.get("body") or ""):
            try: sources.add(source_key(url))
            except ValueError: pass
    # The live index is newest-first; -100 would compare the *oldest* headlines.
    return sources, [x for x in pr_titles[:60] + published_titles[:60] if x], archive


def duplicate_check(candidate, titles, api_key):
    prompt = (
        "You are Nuvellum's duplicate-story gate. Compare the new headline against "
        "published and in-flight titles. Same event without materially new development "
        "is duplicate; a genuinely new filing, decision or result is not. Similar subject "
        "alone is not duplicate. Return JSON exactly with keys isDuplicate (bool), reason (string).\n"
        + json.dumps({"headline": candidate["title"], "recentTitles": titles}, ensure_ascii=False)
    )
    d = gemini(prompt, api_key)
    if not isinstance(d.get("isDuplicate"), bool):
        raise ValueError("invalid duplicate-gate output")
    return d["isDuplicate"]


def thread_tokens(text):
    """Named entities in a headline: capitalised words and the bigrams they form."""
    tokens = set()
    caps = [(m.start(), m.end(), m.group(1))
            for m in re.finditer(r"\b([A-Z][A-Za-z0-9'\u2019&.-]{1,})\b", str(text or ""))]
    for _, _, word in caps:
        token = word.lower().strip(".-'\u2019&")
        if len(token) >= 3 and token not in THREAD_STOPWORDS:
            tokens.add(token)
    for (_, end, first), (start, _, second) in zip(caps, caps[1:]):
        if start - end > 2:
            continue
        a, b = first.lower().strip(".-'\u2019&"), second.lower().strip(".-'\u2019&")
        if a in THREAD_STOPWORDS and b in THREAD_STOPWORDS:
            continue
        tokens.add((a + " " + b).strip(".-'\u2019&"))
    return {token for token in tokens if len(token) >= 3}


def thread_shortlist(candidate, archive, limit=THREAD_SHORTLIST_LIMIT):
    """Earlier Nuvellum stories that share a named entity with this one, newest first.

    A plain lookup over the archive index: no service, no embeddings, no network call.
    Recall is what matters here, so the bar is low; confirm_thread() decides which of
    these rows really continue the same thread.
    """
    rows = [row for row in archive or [] if isinstance(row, dict) and row.get("title")]
    if not rows:
        return []
    row_tokens = [thread_tokens(" ".join([
        str(row.get("title") or ""), str(row.get("dek") or ""),
        " ".join(str(t) for t in row.get("tags") or []),
        " ".join(str(c) for c in row.get("countries") or [])])) for row in rows]
    frequency = {}
    for tokens in row_tokens:
        for token in tokens:
            frequency[token] = frequency.get(token, 0) + 1
    total = len(rows)

    def weight(token):
        return math.log((total + 1) / (1 + frequency.get(token, 0)))

    wanted = thread_tokens(" ".join([str(candidate.get("title") or ""), str(candidate.get("summary") or "")]))
    scored = []
    for row, tokens in zip(rows, row_tokens):
        shared = [token for token in wanted & tokens if weight(token) >= THREAD_MIN_TOKEN_IDF]
        if not shared:
            continue
        score = sum(weight(token) for token in shared)
        if score >= THREAD_MIN_SCORE:
            scored.append((score, str(row.get("publishedAt") or row.get("date") or ""), row))
    scored.sort(key=lambda item: (item[1], item[0]), reverse=True)
    return [row for _, _, row in scored[:limit]]


def confirm_thread(candidate, shortlist, api_key):
    """Keep only the shortlisted stories that really continue this subject.

    A wrong "since we last reported" is worse than no line at all, so a shared place,
    country or first name is not enough: the matcher picks from the real rows or says
    there is no thread. It cannot invent one, because it may only return row numbers.
    """
    if not shortlist:
        return []
    stories = [{"number": index + 1,
                "date": str(row.get("publishedAt") or row.get("date") or "")[:10],
                "headline": str(row.get("title") or ""),
                "dek": str(row.get("dek") or "")} for index, row in enumerate(shortlist)]
    prompt = (
        "You are Nuvellum's thread matcher. A new story is being drafted. Decide which of "
        "Nuvellum's earlier stories, if any, belong to the same running story, so that the new one "
        "is a development of what the earlier one reported: the same named subject or entity, in "
        "the same context. Return JSON exactly with the key sameThread: an array of story numbers, "
        "most relevant first, at most five, empty when none belongs to the same running story. A "
        "shared place, country, section or outlet is not a thread. A different person who shares a "
        "first name is not a thread. One common word is not a thread. A shared franchise, company "
        "or person appearing in an unrelated story is not a thread. When in doubt, leave the story "
        "out.\n"
        + json.dumps({"newStory": {"headline": str(candidate.get("title") or ""),
                                   "summary": str(candidate.get("summary") or "")},
                      "earlierStories": stories}, ensure_ascii=False))
    picked = gemini(prompt, api_key).get("sameThread")
    if not isinstance(picked, list):
        raise ValueError("invalid thread-matcher output")
    chosen, seen = [], set()
    for number in picked:
        if isinstance(number, bool) or not isinstance(number, int) or not 1 <= number <= len(shortlist):
            continue
        if number in seen:
            continue
        seen.add(number)
        chosen.append(shortlist[number - 1])
    return chosen[:THREAD_ARCHIVE_LIMIT]


def thread_for(candidate, archive, api_key):
    """The earlier Nuvellum stories this draft continues, or [] when there are none."""
    return confirm_thread(candidate, thread_shortlist(candidate, archive), api_key)


def thread_payload(thread):
    return [{"date": str(row.get("publishedAt") or row.get("date") or "")[:10],
             "headline": str(row.get("title") or ""),
             "dek": str(row.get("dek") or "")} for row in thread]


def draft_story(candidate, text, api_key, thread=()):
    prompt = (
        "You are Nuvellum's senior international news editor. Write one original English-language "
        "reported story based ONLY on the provided source. Never fabricate facts, quotes, dates or "
        "background. No long copied phrases. Attribute contested claims. Neutral, nonpartisan tone. "
        "If this is opinion, review, ranking, roundup, advertising or multiple unrelated stories, "
        "return JSON {\"skip\":true,\"reason\":\"...\"}. Otherwise return ONLY a JSON object with "
        "title, dek, section, type, tags (array), regions (array), countries (array), risk "
        "(low|sensitive), bodyMarkdown. Section: World|Business|Technology|Science|Crime|Sports|"
        "Culture|Film & TV|Anime|Gaming. Type: News|Analysis|Explainer. "
        "Use original sentence-case headline under 120 chars and factual dek under 260. "
        "Write 120-500 words, only as long as the source supports, with two or three ## subheads. "
        "No raw HTML, invented quotes, unattributed accusations, or embedded images. "
        "Use no more than 15 words of direct quotation from the source in total; paraphrase the rest. "
        "Do not insert countries or World Desk regions unless the actual reported event is geographically located there. "
        "Tags: 2-6 factual labels. regions: only north-america,latin-america-caribbean,"
        "europe-central-asia,middle-east-north-africa,sub-saharan-africa,south-asia,"
        "east-asia,southeast-asia-oceania. Countries only when explicitly relevant; "
        "spell out canonical names such as United States, United Kingdom, Türkiye, Palestine. "
        "risk=sensitive for politics, lawsuits, security issues, allegations, deaths, conflict or "
        "serious reputational harm. Human-only opinions and reviews must be skipped.\n"
        + thread_instructions(thread)
        + json.dumps(thread_source(candidate, text, thread), ensure_ascii=False)
    )
    return gemini(prompt, api_key)


def thread_review_note(thread):
    """Reviewers judge the follow-up sentences against our archive, not as invention."""
    if not thread:
        return ""
    return (
        " The article may also contain one or two sentences about what has changed since Nuvellum's "
        "own earlier coverage, and what to watch next. earlierNuvellumStories is that coverage and is "
        "verified internal context: do not fail the article for referring to it, but do fail it if "
        "those sentences contradict that list, cite an earlier story that is not on it, attribute to "
        "that earlier coverage something it did not report, describe it as being about a different "
        "subject, or claim a development the source does not report.\n")


def thread_review_payload(article, source, candidate, thread):
    payload = {"sourceTitle": candidate["title"], "source": source, "article": article}
    if thread:
        payload["earlierNuvellumStories"] = thread_payload(thread)
    return payload


def thread_verify_payload(article, candidate, source, thread):
    payload = {"headline": article["title"], "dek": article["dek"], "source": source,
               "body": article["body"], "outlet": candidate["outlet"]}
    if thread:
        payload["earlierNuvellumStories"] = thread_payload(thread)
    return payload


def thread_source(candidate, text, thread):
    payload = {"sourceOutlet": candidate["outlet"], "sectionHint": candidate["section"],
               "sourceHeadline": candidate["title"], "sourceUrl": candidate["link"],
               "sourceText": text}
    if thread:
        payload["earlierNuvellumStories"] = thread_payload(thread)
    return payload


def thread_instructions(thread):
    """The two additions are required with a thread, and refused without one."""
    if thread:
        return (
            "Nuvellum has already published about this subject: earlierNuvellumStories lists those "
            "stories, newest first. Add two fields to the JSON object, each plain news prose, never a "
            "heading or a list, and never a description of a document. whatsNew: one or two sentences, "
            "grounded only in the source, telling the reader what has changed or become known since "
            "the most recent story in that list. Open it with \"Since Nuvellum reported in <month "
            "year> that <what that story reported>,\" using the headline or dek given for that "
            "story, and then say what the source adds now. watchNext: "
            "exactly one sentence, grounded only in the source, saying what is still unknown or what "
            "to watch next. Do not restate the earlier story, do not repeat a development it already "
            "reported, and never claim a change the source does not report. Do not write \"this "
            "report\", \"the article\", \"the source\" or similar: the reader is reading the story, "
            "not a summary of it. Neither sentence may repeat a fact already stated in bodyMarkdown. "
            "Keep bodyMarkdown at most 80 words shorter than you otherwise would, "
            "so the two additions do not make the story longer. Do not write either sentence inside "
            "bodyMarkdown. Also return sourceForm: news, interview or profile. Use interview when the "
            "source is a person being interviewed and profile when it is about one person.\n")
    return (
        "Nuvellum has no earlier story on this subject. Return whatsNew and watchNext as empty "
        "strings, and never refer to earlier Nuvellum coverage, to what has changed since a "
        "previous report, or to what happens next in a future story.\n")


def legal_risk_hold(article, candidate=None):
    """Return a short reason when a story belongs to the human-only legal-risk set.

    A death, a court proceeding or a minor is judged on the headline and standfirst: the
    story has to be about it, not mention it in passing two thousand words down. The
    allegation rule is judged sentence by sentence across the whole article, because an
    accusation against a named person can appear anywhere in it.

    Deliberately over-inclusive within those bounds: a false positive parks a story for a
    person, while a false negative would publish an allegation, a death or a minor
    without one.
    """
    headline = " ".join(str(article.get(key) or "") for key in ("title", "dek"))
    if candidate and candidate.get("title"):
        headline += " " + str(candidate["title"])
    if LEGAL_MINOR_EXPLICIT.search(headline):
        return "names a minor or a person under 18"
    for sentence in re.split(r"(?<=[.!?])\s+", headline):
        if LEGAL_MINOR_AGE.search(sentence) and LEGAL_PERSON_CONTEXT.search(sentence):
            return "names a minor or a person under 18"
    if LEGAL_DEATH.search(headline):
        return "reports a death"
    if LEGAL_COURT.search(headline):
        return "reports a court or legal proceeding"
    text = " ".join(str(article.get(key) or "") for key in ("title", "dek", "body"))
    for sentence in re.split(r"(?<=[.!?])\s+", text):
        if not LEGAL_ALLEGATION.search(sentence):
            continue
        for match in PERSON_NAME.finditer(sentence):
            first, last = match.group(1), match.group(2)
            if first in NOT_A_PERSON or last in NOT_A_PERSON:
                continue
            if PUBLIC_ROLE.search(sentence[max(0, match.start() - 40):match.start()]):
                continue
            return f"allegation of wrongdoing against a named individual ({first} {last})"
    return ""


def thread_month(row):
    """The month name of the most recent earlier story, for the what-is-new sentence."""
    raw = str(row.get("publishedAt") or row.get("date") or "")[:10]
    try:
        return dt.date.fromisoformat(raw).strftime("%B")
    except ValueError:
        return ""


def thread_sentence(value, *, field, limit):
    text = re.sub(r"\s+", " ", str(value or "")).strip()
    if not text:
        return ""
    if re.search(r"<\s*/?\s*[a-z]", text, re.I) or "](" in text or "#" in text:
        raise ValueError(f"{field} contains markup or a link")
    if words(text) > limit:
        raise ValueError(f"{field} is longer than {limit} words")
    return text


def thread_body(body, whats_new, watch_next, thread, *, form="news"):
    """Append what-is-new and what-to-watch, or omit both when there is no thread.

    A thread that was not found must not produce a line about earlier coverage, so the
    two additions are dropped and a body that claims earlier coverage is refused.
    """
    if not thread:
        if EARLIER_COVERAGE_CLAIM.search(body):
            raise ValueError("draft refers to earlier Nuvellum coverage but no thread was found")
        return body
    if form in ("interview", "profile", "commentary"):
        # One person speaking, or one person's story: there is nothing to update.
        return body
    if EARLIER_COVERAGE_CLAIM.search(body):
        raise ValueError("the what-is-new line belongs in whatsNew, not in the body")
    new = thread_sentence(whats_new, field="whatsNew", limit=55)
    watch = thread_sentence(watch_next, field="watchNext", limit=35)
    if not new:
        raise ValueError("a thread was found but the draft has no what-is-new line")
    if not watch:
        raise ValueError("a thread was found but the draft has no what-to-watch line")
    month = thread_month(thread[0])
    if month and month.lower() not in new.lower():
        raise ValueError(f"whatsNew does not say when Nuvellum last reported ({month})")
    if len(re.findall(r"[.!?](?:\s|$)", watch)) > 1:
        raise ValueError("whatToWatch must be a single sentence")
    if restates(new, body):
        raise ValueError("whatsNew restates the body")
    if restates(watch, body):
        raise ValueError("whatToWatch restates the body")
    return catch_up_under_lede(body, new, watch)


def distinctive_words(text):
    return {word for word in re.findall(r"[a-z0-9]{4,}", str(text or "").lower())
            if word not in THREAD_STOPWORDS}


def restates(sentence, body):
    """True when most of a sentence's distinctive words are already in the body."""
    words_ = distinctive_words(sentence)
    if not words_:
        return False
    return len(words_ & distinctive_words(body)) / len(words_) >= THREAD_RESTATEMENT


def catch_up_under_lede(body, new, watch):
    """The catch-up sentence sits under the lede; the watch sentence closes the story."""
    blocks = body.split("\n\n")
    lede = next((index for index, block in enumerate(blocks)
                 if block.strip() and not block.lstrip().startswith("#")), -1)
    blocks.insert(lede + 1 if lede >= 0 else 1, new)
    return "\n\n".join(blocks).strip() + "\n\n" + watch


def source_form(draft, candidate):
    """news, interview or profile: an interview has nothing to update."""
    form = str(draft.get("sourceForm") or "").lower()
    if form in ("interview", "profile", "commentary"):
        return form
    for text in (draft.get("title"), draft.get("dek"), candidate.get("title")):
        if INTERVIEW_MARKERS.search(str(text or "")):
            return "interview"
    return "news"


def validate_draft(d, candidate, text, thread=()):
    if d.get("skip") is True:
        raise ValueError("commentary or other ineligible source")
    title = str(d.get("title", "")).strip()
    dek = str(d.get("dek", "")).strip()
    body = str(d.get("bodyMarkdown", "")).strip()
    if not (12 <= len(title) <= 120 and 20 <= len(dek) <= 260 and 120 <= words(body) <= 700):
        raise ValueError("title/dek/body lengths invalid")
    if re.search(r"<\s*/?\s*[a-z][^>]*>", body, re.I) or re.search(r"!\[[^\]]*\]\(", body):
        raise ValueError("unsafe markup or embedded image")
    quoted = re.findall(r'[\"“]([^\"”]+)[\"”]', body)
    if sum(words(x) for x in quoted) > 25:
        raise ValueError("excessive direct quotation from one source")
    if len(re.findall(r"^##\s+", body, flags=re.M)) < 2:
        raise ValueError("article is missing structure")
    if re.search(r"\]\((?!https://|mailto:|/|#)", body, re.I):
        raise ValueError("unsafe markdown link")
    if re.search(r"\b(needs to|should|must|ought to)\b", title, re.I) and not re.search(r"\b(says?|argues?|claims?)\b", title, re.I):
        raise ValueError("normative headline")
    if d.get("type", "News") not in TYPES:
        raise ValueError("human-led or invalid type")
    if d.get("section") not in SECTIONS:
        raise ValueError("invalid section")
    body = thread_body(body, d.get("whatsNew"), d.get("watchNext"), thread, form=source_form(d, candidate))
    tags = d.get("tags")
    regions = d.get("regions")
    countries = d.get("countries")
    if not isinstance(tags, list) or not (2 <= len(tags) <= 6) or not all(isinstance(x, str) and 1 <= len(x) <= 40 for x in tags):
        raise ValueError("invalid tags")
    if not isinstance(regions, list) or len(regions) > 4 or len(regions) != len(set(regions)) or not set(regions) <= REGIONS:
        raise ValueError("invalid regions")
    if not isinstance(countries, list) or len(countries) > 12 or not all(isinstance(x, str) for x in countries) or len(set(countries)) != len(countries):
        raise ValueError("invalid countries")
    # A model's low-risk label cannot override deterministic escalation.
    elevated = candidate.get("section") == "Crime" or risk_escalation(title + " " + candidate["title"], dek)
    risk = "sensitive" if elevated else d.get("risk")
    if risk not in ("low", "sensitive"):
        raise ValueError("invalid risk")
    return {"title": title, "dek": dek, "body": body, "section": d["section"], "type": d.get("type", "News"),
            "tags": tags, "regions": regions, "countries": countries, "risk": risk}


def review_story(article, candidate, source, api_key, thread=()):
    prompt = (
        "You are Nuvellum's publication review gate. Compare the proposed article against "
        "the complete source text. Fail if any claim, quote, number, location or allegation "
        "is unsupported, if the category is wrong, if this is commentary disguised as news, "
        "or if source text contains other stories. A model reviewing this source is not "
        "independent corroboration. Return JSON with approved (boolean), risk_score (0-100), "
        "issues (array of strings), sensitive (boolean), decision_reason (string). "
        "Approve only on zero issues, score <=20, and verified grounded reporting.\n"
        + thread_review_note(thread)
        + json.dumps(thread_review_payload(article, source, candidate, thread), ensure_ascii=False)
    )
    decision = gemini(prompt, api_key)
    score = decision.get("risk_score", 100)
    if not isinstance(score, (int, float)) or score < 0 or score > 100:
        raise ValueError("invalid review score")
    if decision.get("approved") is not True or score > 20 or decision.get("issues") != []:
        raise ValueError("editorial review rejected the article")
    if decision.get("sensitive") is True:
        article["risk"] = "sensitive"
    return decision


def verify_sensitive(article, candidate, source, api_key, thread=()):
    """Independent second-model pass for sensitive reporting.

    A pass here is the pipeline's verification verdict, and it is written into the
    article so the publication gate can act on it. A story in the narrow legal-risk set
    (allegations against a named private individual, a death or court proceeding, a
    minor) is still parked for a person: the model reports that flag and the engine also
    checks it deterministically in legal_risk_hold().
    """
    prompt = ("Nuvellum sensitive reporting second-pass verification. Reject fabricated facts, "
              "unattributed disputed claims, inferred guilt or causation, partisan language, altered "
              "quotes, unsupported headlines, omissions or opinion disguised as news. "
              "Return JSON: publishable (boolean), risk_score (number), issues (array of strings), "
              "legal_risk (boolean), legal_risk_reason (string), reason (string). "
              "Set legal_risk true when the story alleges wrongdoing by a named private individual, "
              "reports a death or a court proceeding, or names a minor. Be strict.\n" +
              thread_review_note(thread) +
              json.dumps(thread_verify_payload(article, candidate, source, thread), ensure_ascii=False))
    verdict = gemini(prompt, api_key)
    if verdict.get("publishable") is not True or verdict.get("issues") != [] or not isinstance(verdict.get("risk_score"), (int, float)) or verdict["risk_score"] > 20:
        raise ValueError("sensitive verification declined; human review required")
    return verdict


def frontmatter(article, candidate, *, published, verification="", human_review=""):
    now = dt.datetime.now(dt.timezone.utc).replace(microsecond=0)
    published_at = now.isoformat().replace("+00:00", "Z")
    slug = re.sub(r"[^a-z0-9]+", "-", article["title"].lower().encode("ascii", "ignore").decode()).strip("-")[:90].rstrip("-")
    if not re.fullmatch(r"[a-z0-9]+(?:-[a-z0-9]+)*", slug):
        raise ValueError("invalid article slug")
    outlet = candidate["outlet"]
    fields = [
        ("title", article["title"]), ("dek", article["dek"]), ("section", article["section"]),
        ("type", article["type"]), ("author", "Nuvellum Global Desk"),
        ("date", now.date().isoformat()), ("publishedAt", published_at),
        ("readingTime", f"{max(1, (words(article['body']) + 199) // 200)} min"),
        ("status", "published" if published else "review"),
        ("tags", article["tags"]), ("regions", article["regions"]), ("countries", article["countries"]),
        ("sourceUrls", [candidate["link"]]),
        ("sourceNote", f"Prepared from {outlet} reporting and reviewed by the Nuvellum editorial pipeline."),
        ("origin", "automation"), ("risk", article["risk"]), ("editorialReview", "passed"),
        ("reviewedBy", VERIFICATION_REVIEWER if verification == "cleared" else ""),
    ]
    if article["risk"] == "sensitive":
        # The verification pass's real verdict, not a placeholder: the gate refuses a
        # sensitive story unless this says "cleared".
        fields.append(("verification", verification or "uncertain"))
    if human_review:
        fields.append(("humanReview", human_review))
    def quote(v):
        if isinstance(v, list):
            return json.dumps(v, ensure_ascii=False)
        # The existing frontmatter parser strips only outer quotes.
        return json.dumps(str(v).replace('"', "”").replace("<", "").replace(">", ""), ensure_ascii=False)
    markdown = "---\n" + "\n".join(f"{key}: {quote(value)}" for key, value in fields) + "\n---\n\n" + article["body"] + "\n"
    return slug, markdown


def local_repository_gate(slug, markdown):
    """Run the authoritative repository validator without mutating content."""
    js = (
        "import {readFileSync} from 'node:fs'; "
        "import {articleErrors} from './scripts/lib/article-rules.mjs'; "
        "import {newStoryQualityProblems} from './scripts/lib/newsroom.mjs'; "
        "const text=readFileSync(0,'utf8');const file=process.argv[1]+'.md'; "
        "const errors=articleErrors(text,file); "
        "const end=text.indexOf('\\n---',3);"
        "const raw=text.slice(4,end);const fields={}; "
        "for(const line of raw.split('\\n')){const m=line.match(/^([A-Za-z]+): (.+)$/);"
        "if(m){try{fields[m[1]]=JSON.parse(m[2])}catch{fields[m[1]]=m[2]}}} "
        "errors.push(...newStoryQualityProblems(fields,text.slice(end+4),{slug:process.argv[1],hasAiArt:false}));"
        "if(errors.length){console.error(errors.join('\\n'));process.exit(1)}"
    )
    run = subprocess.run(["node", "--input-type=module", "-e", js, slug], input=markdown,
                         text=True, capture_output=True, timeout=30, check=False)
    if run.returncode:
        raise ValueError("repository gate rejected draft: " + run.stderr[:650])


def github_write(slug, markdown, candidate, token):
    if os.getenv("ALLOW_EDITORIAL_WRITES") != "on":
        raise ValueError("writes not explicitly allowed")
    deploy_key = os.getenv("NUVELLUM_USE_DEPLOY_KEY") == "on"
    if not deploy_key and not os.getenv("NUVELLUM_EDITORIAL_TOKEN"):
        raise ValueError("write requires the repository deploy key or NUVELLUM_EDITORIAL_TOKEN")
    branch = f"incoming/{slug[:60].rstrip('-')}-{source_hash(candidate['link'])}"
    path = f"src/content/articles/{slug}.md"
    if deploy_key:
        # actions/checkout provides the existing NUVELLUM_DEPLOY_KEY as SSH credentials.
        # Unlike GITHUB_TOKEN writes, deploy-key git pushes start the downstream gates.
        def run_git(*args):
            return subprocess.run(["git", *args], capture_output=True, text=True,
                                  check=True, timeout=90)
        remote = run_git("ls-remote", "--heads", "origin", branch)
        if remote.stdout.strip():
            raise ValueError("incoming branch already exists; refusing an overwrite")
        run_git("fetch", "origin", "main", "--depth=1")
        run_git("checkout", "-b", branch, "FETCH_HEAD")
        destination = Path(path)
        if destination.exists():
            raise ValueError("the article slug already exists on main")
        destination.parent.mkdir(parents=True, exist_ok=True)
        destination.write_text(markdown, encoding="utf-8")
        run_git("add", path)
        run_git("-c", "user.name=Nuvellum Newsroom",
                "-c", "user.email=actions@users.noreply.github.com",
                "commit", "-m", "editorial: add " + slug)
        run_git("push", "origin", "HEAD:refs/heads/" + branch)
        return branch
    base = f"https://api.github.com/repos/{REPO}"
    head = json_request(base + "/git/ref/heads/main", token=token)["object"]["sha"]
    # No publishing changes happen until editorial checks have passed.
    json_request(base + "/git/refs", token=token, method="POST",
                 payload={"ref": "refs/heads/" + branch, "sha": head})
    json_request(base + "/contents/" + path, token=token, method="PUT",
                 payload={"message": "editorial: add " + slug,
                          "content": base64.b64encode(markdown.encode()).decode(), "branch": branch})
    return branch


def collect_feeds():
    items, errors = [], []
    with ThreadPoolExecutor(max_workers=9) as executor:
        futures = {executor.submit(request, url): (url, name, section) for url, name, section in FEEDS}
        for future in as_completed(futures):
            url, name, section = futures[future]
            try:
                items.extend(parse_feed(future.result(), name, section))
            except Exception as e:
                errors.append({"feed": url, "error": type(e).__name__})
    return items, errors


def main(argv=None):
    global _GEMINI_HTTP_REQUESTS
    _GEMINI_HTTP_REQUESTS = 0
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--write", action="store_true", help="Submit qualified stories to incoming branches")
    parser.add_argument("--max-candidates", type=int, default=6,
                        help="Candidates examined in one run (1-10)")
    # The GitHub scheduler delivers a handful of runs a day rather than the four an hour
    # its cron asks for, so one run has to carry more than one story.
    parser.add_argument("--max-submissions", type=int, default=3,
                        help="Stories one run may submit (1-5)")
    parser.add_argument("--feeds-only", action="store_true", help="No AI calls; check feed discovery")
    args = parser.parse_args(argv)
    if not 1 <= args.max_candidates <= 10:
        parser.error("--max-candidates must be between 1 and 10")
    if not 1 <= args.max_submissions <= 5:
        parser.error("--max-submissions must be between 1 and 5")
    api_key = os.getenv("GOOGLE_GEMINI_API_KEY", "")
    token = os.getenv("NUVELLUM_EDITORIAL_TOKEN", "") or os.getenv("GITHUB_TOKEN", "")
    if args.write and (not api_key or not (os.getenv("NUVELLUM_EDITORIAL_TOKEN") or os.getenv("NUVELLUM_USE_DEPLOY_KEY") == "on")):
        parser.error("Write mode requires Gemini key and either an SSH deploy key or editorial token")
    feed_items, errors = collect_feeds()
    candidates = select_candidates(feed_items, args.max_candidates)
    print(json.dumps({"stage": "feed_discovery", "feeds": len(FEEDS), "items": len(feed_items),
                      "errors": errors, "selected": len(candidates)}, ensure_ascii=False))
    if args.feeds_only or not api_key:
        print("Feed-only mode: no generation and no GitHub writes.")
        return 0 if candidates else 1
    try:
        existing, titles, archive = index_and_prs(token)
    except Exception as e:
        print(f"Fail closed: published index or GitHub PR checks unavailable ({type(e).__name__})", file=sys.stderr)
        return 1
    submitted = 0
    approved = 0
    for candidate in candidates:
        if approved >= args.max_submissions:
            print(json.dumps({"stage": "run_quota_reached", "submissions": submitted,
                              "max_submissions": args.max_submissions}, ensure_ascii=False))
            break
        try:
            if source_key(candidate["link"]) in existing:
                print("Skip exact-source duplicate:", candidate["link"])
                continue
            if duplicate_check(candidate, titles, api_key):
                print("Skip event duplicate:", candidate["title"][:100])
                continue
            page = request(candidate["link"], timeout=25)
            source = source_text(page, candidate["title"], candidate["summary"])
            if not source:
                print("Skip short/off-topic source:", candidate["link"])
                continue
            # What Nuvellum already published about this subject, from the archive index
            # this run has already fetched. No earlier coverage means no thread and no
            # extra model call, so the two additions are omitted rather than invented.
            thread = thread_for(candidate, archive, api_key)
            generated = draft_story(candidate, source, api_key, thread)
            article = validate_draft(generated, candidate, source, thread)
            review_story(article, candidate, source, api_key, thread)
            verdict = None
            if article["risk"] == "sensitive":
                verdict = verify_sensitive(article, candidate, source, api_key, thread)
            # The narrow legal-risk set still stops for a person, whatever the models said.
            hold = legal_risk_hold(article, candidate)
            if not hold and verdict and verdict.get("legal_risk") is True:
                hold = str(verdict.get("legal_risk_reason") or "verification flagged legal risk")
            verification = ""
            if article["risk"] == "sensitive":
                verification = "uncertain" if hold else "cleared"
            publishable = not hold and (article["risk"] == "low" or verification == "cleared")
            # Test-stage writes remain review-only, even if the existing auto-publish gate is on.
            can_autopublish = publishable and os.getenv("NUVELLUM_ALLOW_AUTOPUBLISH") == "on"
            slug, markdown = frontmatter(article, candidate, published=can_autopublish,
                                        verification=verification, human_review=hold)
            local_repository_gate(slug, markdown)
            if hold:
                print(json.dumps({"stage": "legal_risk_hold", "slug": slug, "title": article["title"][:120],
                                  "reason": hold, "parked_for": "human review"}, ensure_ascii=False))
            if not args.write:
                print(json.dumps({"stage": "dry_run_approved", "slug": slug,
                                  "risk": article["risk"], "section": article["section"],
                                  "thread_stories": len(thread),
                                  "verification": verification or None,
                                  "human_review": hold or None,
                                  "eligible_for_future_autopublish": publishable,
                                  "status": "published" if can_autopublish else "review"}, ensure_ascii=False))
                approved += 1
                continue
            branch = github_write(slug, markdown, candidate, token)
            approved += 1
            submitted += 1
            print(json.dumps({"stage": "submitted", "branch": branch,
                              "risk": article["risk"], "thread_stories": len(thread),
                              "verification": verification or None,
                              "review_only": not can_autopublish, "human_review": hold or None,
                              "submitted_this_run": submitted}, ensure_ascii=False))
            continue
        except GeminiBudgetExhausted as e:
            print(json.dumps({"stage": "gemini_budget_exhausted", "title": candidate["title"][:100],
                              "requests_used": _GEMINI_HTTP_REQUESTS,
                              "request_cap": GEMINI_HTTP_REQUEST_CAP, "reason": str(e)}, ensure_ascii=False))
            break
        except Exception as e:
            print(json.dumps({"stage": "candidate_rejected", "title": candidate["title"][:100],
                              "reason": str(e)[:700]}, ensure_ascii=False))
            # On GitHub write failure stop rather than try another and risk >1 submission.
            if args.write and isinstance(e, (urllib.error.HTTPError, urllib.error.URLError)):
                return 1
    print(json.dumps({"stage": "run_summary", "gemini_requests_used": _GEMINI_HTTP_REQUESTS,
                      "gemini_request_cap": GEMINI_HTTP_REQUEST_CAP,
                      "submitted_this_run": submitted}, ensure_ascii=False))
    if not approved:
        print("No eligible candidate survived the gates; no write.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
