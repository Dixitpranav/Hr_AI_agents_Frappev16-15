"""Pure-python JD drafting helpers (no frappe import, unit-testable).

Past job descriptions of similar roles are split into points, grouped by section, clustered so the
same point written differently counts once per source, and scored. Confidence is computed here, by
code, from the evidence; a model may reword points but never sets confidence.

How confidence is worked out
- Each past JD (a "source") gets a weight = title match x department factor x recency factor.
  Title match is 1.0 for the same designation, otherwise word overlap of the designations
  (seniority words such as Senior/Lead are compared separately and cost 10%).
  Department: 1.0 same or unknown, 0.8 different. Recency: 1.0 under a year, 0.85 under two, 0.7 older.
- Agreement of a point = total weight of sources containing it / total weight of sources that have
  that section at all.
- Evidence of a section = min(1, total weight / FULL_EVIDENCE): three well-matched JDs is full evidence.
- Point confidence = agreement x evidence. A point with no precedent in any past JD scores 0 ("New").
- Section confidence = mean of its points; overall = mean of the sections that have points.
"""
import re
import statistics

SECTIONS = [
    # key, label, form fields it maps to (first that exists on the target wins), max points
    ("summary", "Role summary", ["role_description"], 3),
    ("responsibilities", "Key responsibilities", ["scope", "responsibilities"], 8),
    ("skills", "Skills and expertise", ["expertise_skillset"], 10),
    ("experience", "Experience", ["experience_required"], 4),
    ("education", "Education and qualifications", ["education", "qualifications"], 5),
]
SECTION_KEYS = [s[0] for s in SECTIONS]
FIELD_TO_SECTION = {f: s[0] for s in SECTIONS for f in s[2]}
JD_FIELDS = [f for s in SECTIONS for f in s[2]]

FULL_EVIDENCE = 3.0  # summed source weight that counts as full evidence
CLUSTER_AT = 0.5  # word-overlap (Dice) at which two points are "the same point"
AI_MATCH_AT = 0.4  # overlap at which a model-written point is backed by a past point
TITLE_MATCH_AT = 0.5  # designation similarity needed to use a past JD at all
HIGH, MEDIUM = 70, 40

STOP = set(
    "a an the and or of to in on for with as at by from be is are will this that these those our your their "
    "who what which other etc e g i e including include includes ensure ensuring such all any each per".split()
)
SENIORITY = {"senior", "sr", "junior", "jr", "lead", "principal", "associate", "assistant", "trainee", "intern", "i", "ii", "iii", "iv"}
WORD = re.compile(r"[a-z0-9+#]+")
TAG = re.compile(r"<[^>]+>")
BULLET = re.compile(r"^\s*(?:[-*•▪●–>]+|\d{1,2}[.)]|[a-z][.)])\s+", re.IGNORECASE)
YEARS = re.compile(r"(\d{1,2}(?:\.\d)?)\s*\+?\s*(?:-|to|–)?\s*(?:\d{1,2}\s*)?\+?\s*(?:years?|yrs?)", re.IGNORECASE)
CONTACT = re.compile(r"[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}|https?://\S+|\+?\d[\d\s().\-]{7,}\d")
PROTECTED = re.compile(
    r"\b(?:age[ds]?\b|years? old|date of birth|gender|male|female|nationality|national(?:s)? only|religio\w*|marital|married|"
    r"single status|caste|pregnan\w*|ethnic\w*|race|native speaker)\b",
    re.IGNORECASE,
)
HEADINGS = [
    ("summary", r"(?:role|job|position)?\s*(?:summary|purpose|overview|about the role|objective|description)"),
    ("responsibilities", r"(?:key\s+)?(?:responsibilities|duties|accountabilities|scope|what you will do|role scope|key result areas)"),
    ("skills", r"(?:skills?|competenc(?:y|ies)|expertise|technical skills|skill ?set|requirements|what you bring|knowledge)"),
    ("experience", r"(?:experience|work experience|experience required)"),
    ("education", r"(?:education|qualifications?|certifications?|academic)"),
]
HEADING_RE = [(k, re.compile(r"^\s*(?:" + p + r")\s*[:\-]?\s*$", re.IGNORECASE)) for k, p in HEADINGS]
DEGREE = re.compile(r"\b(?:bachelor|master|degree|diploma|mba|b\.?\s?tech|m\.?\s?tech|b\.?\s?e\b|b\.?\s?sc|m\.?\s?sc|b\.?\s?com|phd|certif\w*|ccna|ccnp|pmp|itil|cpa|acca|cipd)", re.IGNORECASE)


# ---------------------------------------------------------------- text
def strip_html(text):
    t = re.sub(r"<\s*(?:br|/p|/li|/div|/h\d|/tr)\s*/?>", "\n", text or "", flags=re.IGNORECASE)
    t = TAG.sub(" ", t)
    for a, b in (("&nbsp;", " "), ("&amp;", "&"), ("&lt;", "<"), ("&gt;", ">"), ("&quot;", '"'), ("&#39;", "'")):
        t = t.replace(a, b)
    return t


def _stem(w):
    for end in ("ing", "ies", "es", "ed", "s"):
        if len(w) > len(end) + 3 and w.endswith(end):
            w = w[: -len(end)] + ("y" if end == "ies" else "")
            break
    return w[:-1] if len(w) > 4 and w.endswith("e") else w  # manage / managing / managed -> manag


def toks(text):
    return {_stem(w) for w in WORD.findall((text or "").lower()) if w not in STOP and len(w) > 1}


def dice(a, b):
    a, b = (a if isinstance(a, set) else toks(a)), (b if isinstance(b, set) else toks(b))
    if not a or not b:
        return 0.0
    return 2.0 * len(a & b) / (len(a) + len(b))


def clean_point(p):
    p = BULLET.sub("", (p or "").strip()).strip(" \t;,.•-")
    p = re.sub(r"\s+", " ", p)
    return p[:1].upper() + p[1:] if p else p


def acceptable(p):
    """Points that are safe and useful to show: no contact details, no protected attributes, not trivial."""
    return bool(p) and 3 <= len(p) <= 400 and len(toks(p)) >= 1 and not CONTACT.search(p) and not PROTECTED.search(p)


def split_points(text):
    """Bullets / lines / semicolons; long prose lines are split into sentences."""
    out = []
    for line in strip_html(text).splitlines():
        line = line.strip()
        if not line:
            continue
        parts = re.split(r"\s*;\s*|\s+•\s+", line)
        for part in parts:
            if len(part) > 220:
                out.extend(re.split(r"(?<=[a-z0-9)])\.\s+(?=[A-Z])", part))
            else:
                out.append(part)
    seen, res = set(), []
    for p in (clean_point(x) for x in out):
        k = p.lower()
        if acceptable(p) and k not in seen:
            seen.add(k)
            res.append(p)
    return res


def guess_section(point):
    if YEARS.search(point) and re.search(r"experience|exp\b|years", point, re.IGNORECASE):
        return "experience"
    if DEGREE.search(point):
        return "education"
    if len(toks(point)) <= 4 and not re.search(r"\b(?:manage|lead|ensure|develop|support|coordinate|prepare|deliver|own|drive|maintain|monitor)\w*", point, re.IGNORECASE):
        return "skills"
    return "responsibilities"


def sections_from_description(text):
    """A free-text JD (e.g. Job Opening description): use its headings when present, else guess per point."""
    out = {k: [] for k in SECTION_KEYS}
    current = None
    for raw in strip_html(text).splitlines():
        line = raw.strip()
        if not line:
            continue
        cand = re.sub(r"[*_#]+", "", line).strip()
        head = next((k for k, rx in HEADING_RE if rx.match(cand.rstrip(":").strip())), None)
        if head:
            current = head
            continue
        if ":" in cand[:45]:  # inline heading: "Responsibilities: manage X; deliver Y"
            lead, rest = cand.split(":", 1)
            inline = next((k for k, rx in HEADING_RE if rx.match(lead.strip())), None)
            if inline and rest.strip():
                current, line = inline, rest.strip()
        for p in split_points(line):
            sec = current or guess_section(p)
            if current == "skills" and guess_section(p) in ("experience", "education"):
                sec = guess_section(p)  # "Requirements" lists often mix years and degrees with skills
            out[sec].append(p)
    if not any(out[k] for k in SECTION_KEYS if k != "responsibilities") and len(out["responsibilities"]) > 1:
        # plain prose: the first sentence reads as a summary
        first = out["responsibilities"][0]
        if len(first) > 60:
            out["summary"].append(out["responsibilities"].pop(0))
    return out


def sections_from_fields(values):
    """{fieldname: text} from a requisition role row -> {section: [points]}."""
    out = {k: [] for k in SECTION_KEYS}
    for f, v in (values or {}).items():
        if v in (None, ""):
            continue
        sec = FIELD_TO_SECTION.get(f)
        if f == "description":
            for k, pts in sections_from_description(str(v)).items():
                out[k].extend(pts)
            continue
        if not sec:
            continue
        if isinstance(v, (int, float)):
            if v > 0 and sec == "experience":
                out[sec].append(f"{v:g}+ years of relevant experience")
            continue
        pts = split_points(str(v))
        if sec == "summary":
            pts = [" ".join(pts)] if pts and sum(len(p) for p in pts) <= 600 else pts
        out[sec].extend(pts)
    return out


# ---------------------------------------------------------------- titles and weights
def title_parts(title):
    words = [w for w in WORD.findall((title or "").lower()) if w not in STOP]
    return {w for w in words if w not in SENIORITY}, {w for w in words if w in SENIORITY}


def title_match(target, other):
    if not target or not other:
        return 0.0
    if target.strip().lower() == other.strip().lower():
        return 1.0
    (tc, ts), (oc, os_) = title_parts(target), title_parts(other)
    if not tc or not oc:
        return 0.0
    tc, oc = {_stem(w) for w in tc}, {_stem(w) for w in oc}
    score = 2.0 * len(tc & oc) / (len(tc) + len(oc))
    if ts != os_:
        score *= 0.9
    return round(score, 3)


def recency_factor(age_days):
    if age_days is None:
        return 0.85
    return 1.0 if age_days <= 365 else 0.85 if age_days <= 730 else 0.7


def source_weight(target_title, target_dept, src):
    m = title_match(target_title, src.get("designation"))
    if m < TITLE_MATCH_AT:
        return 0.0
    dept = 1.0 if (not target_dept or not src.get("department") or src.get("department") == target_dept) else 0.8
    return round(m * dept * recency_factor(src.get("age_days")), 4)


def merge_sources(sources):
    """Same JD stored twice (opening copied from its requisition role) counts once: merge by key, union points."""
    out, by_key = [], {}
    for s in sources:
        k = s.get("key")
        if k and k in by_key:
            tgt = by_key[k]
            for sec, pts in (s.get("sections") or {}).items():
                have = tgt["sections"].setdefault(sec, [])
                for p in pts:
                    if all(dice(p, h) < 0.85 for h in have):
                        have.append(p)
            tgt["age_days"] = min(x for x in (tgt.get("age_days"), s.get("age_days"), 10 ** 6) if x is not None)
            continue
        s = dict(s, sections={k2: list(v) for k2, v in (s.get("sections") or {}).items()})
        out.append(s)
        if k:
            by_key[k] = s
    return out


# ---------------------------------------------------------------- clustering and confidence
def level(pct):
    return "High" if pct >= HIGH else "Medium" if pct >= MEDIUM else "Low"


def cluster_section(sources, sec):
    """[{text, tokens, support: {source idx: weight}, variants}] for one section."""
    clusters = []
    for i, s in enumerate(sources):
        for p in (s.get("sections") or {}).get(sec) or []:
            t = toks(p)
            best, score = None, 0.0
            for c in clusters:
                d = dice(t, c["tokens"])
                if d > score:
                    best, score = c, d
            if best is not None and score >= CLUSTER_AT:
                best["support"][i] = max(best["support"].get(i, 0), s["weight"])
                best["variants"].append((s["weight"], p))
            else:
                clusters.append({"tokens": t, "support": {i: s["weight"]}, "variants": [(s["weight"], p)]})
    for c in clusters:
        # representative wording: from the best-matched source, shorter wins a tie
        c["text"] = sorted(c["variants"], key=lambda v: (-v[0], len(v[1])))[0][1]
    return clusters


def _section_stats(sources, sec):
    have = [s["weight"] for s in sources if (s.get("sections") or {}).get(sec)]
    total = sum(have)
    return total, min(1.0, total / FULL_EVIDENCE), len(have)


def point_pct(cluster, total, evidence):
    if not total:
        return 0
    agreement = sum(cluster["support"].values()) / total
    return int(round(100 * min(1.0, agreement) * evidence))


def typical_years(points):
    vals = []
    for p in points:
        m = YEARS.search(p)
        if m:
            vals.append(float(m.group(1)))
    return vals


def experience_point(sources):
    """Deterministic 'typical years' line from the past JDs (numbers from code, not the model)."""
    per_src = []
    for s in sources:
        ys = typical_years((s.get("sections") or {}).get("experience") or [])
        if ys:
            per_src.append((s["weight"], min(ys)))
    if not per_src:
        return None
    med = statistics.median([y for _, y in per_src])
    lo, hi = min(y for _, y in per_src), max(y for _, y in per_src)
    total = sum(w for w, _ in per_src)
    agree = sum(w for w, y in per_src if abs(y - med) <= 2) / total if total else 0
    pct = int(round(100 * agree * min(1.0, total / FULL_EVIDENCE)))
    rng = f" (past JDs: {lo:g} to {hi:g} years)" if hi != lo else ""
    return {"text": f"{med:g}+ years of relevant experience{rng}", "pct": pct, "support": len(per_src), "origin": "past", "years": med}


def draft_from_history(sources, max_points=None):
    """Extract-only draft: the best-supported points per section, with confidence. No model involved."""
    out = {}
    for key, _label, _fields, cap in SECTIONS:
        cap = (max_points or {}).get(key, cap)
        total, evidence, _n = _section_stats(sources, key)
        clusters = cluster_section(sources, key)
        clusters.sort(key=lambda c: (-sum(c["support"].values()), len(c["text"])))
        pts = []
        if key == "experience":
            e = experience_point(sources)
            if e:
                pts.append(e)
            clusters = [c for c in clusters if not YEARS.search(c["text"])]
        for c in clusters:
            if len(pts) >= cap:
                break
            pct = point_pct(c, total, evidence)
            if pts and len(c["support"]) < 2 and pct < 25 and len(pts) >= 3:
                continue  # one-off wording from a single JD: skip once the section already has substance
            pts.append({"text": c["text"], "pct": pct, "support": len(c["support"]), "origin": "past"})
        out[key] = pts
    return out


def score_ai_points(sources, ai_sections):
    """Model-written points get the confidence of the past point they restate; unmatched ones are 'New' (0%)."""
    out = {}
    exp = experience_point(sources)
    for key, _label, _fields, cap in SECTIONS:
        total, evidence, _n = _section_stats(sources, key)
        clusters = cluster_section(sources, key)
        # a point may also restate something filed under another section in a past JD
        others = [(k2, cluster_section(sources, k2)) for k2 in SECTION_KEYS if k2 != key]
        pts, seen = [], set()
        for raw in (ai_sections or {}).get(key) or []:
            p = clean_point(str(raw))
            if not acceptable(p) or p.lower() in seen:
                continue
            seen.add(p.lower())
            t = toks(p)
            best, score = None, 0.0
            for c in clusters:
                d = dice(t, c["tokens"])
                if d > score:
                    best, score = c, d
            pct, support, origin = 0, 0, "new"
            if best is not None and score >= AI_MATCH_AT:
                pct, support, origin = point_pct(best, total, evidence), len(best["support"]), "past"
            else:
                for k2, cl2 in others:
                    t2, ev2, _ = _section_stats(sources, k2)
                    for c in cl2:
                        if dice(t, c["tokens"]) >= AI_MATCH_AT and point_pct(c, t2, ev2) > pct:
                            pct, support, origin = point_pct(c, t2, ev2), len(c["support"]), "past"
            if key == "experience" and exp and YEARS.search(p):
                ys = typical_years([p])
                if ys and abs(ys[0] - exp["years"]) <= 2:
                    pct, support, origin = exp["pct"], exp["support"], "past"
            pts.append({"text": p, "pct": pct, "support": support, "origin": origin})
            if len(pts) >= cap:
                break
        out[key] = pts
    return out


def summarise(sections):
    """Section and overall confidence (mean of point confidences)."""
    res, pcts = [], []
    for key, label, fields, _cap in SECTIONS:
        pts = sections.get(key) or []
        for p in pts:
            p["level"] = "New" if p.get("origin") == "new" else level(p["pct"])
        pct = int(round(sum(p["pct"] for p in pts) / len(pts))) if pts else 0
        if pts:
            pcts.append(pct)
        res.append({"key": key, "label": label, "fields": fields, "points": pts, "pct": pct, "level": level(pct) if pts else "None"})
    overall = int(round(sum(pcts) / len(pcts))) if pcts else 0
    return res, overall


def evidence_for_model(sources, per_section=12):
    """Compact, de-duplicated evidence: each past point with the number of past JDs that contain it."""
    out = {}
    for key, *_ in SECTIONS:
        cl = cluster_section(sources, key)
        cl.sort(key=lambda c: -sum(c["support"].values()))
        out[key] = [{"point": c["text"][:300], "in_past_jds": len(c["support"])} for c in cl[:per_section]]
    return out
