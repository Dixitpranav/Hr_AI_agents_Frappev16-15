// HR AI Agents: optional UI. Everything below is inert unless the server put
// frappe.boot.hr_ai_agents on the page (app enabled + user has AI Agent User + not opted out).
(function () {
  const esc = (s) => frappe.utils.escape_html(s == null ? "" : String(s));
  const call = (method, args) =>
    frappe.call({ method: "hr_ai_agents.hr_ai_agents.api." + method, args: args || {}, freeze: false }).then((r) => r.message);

  // ---------- ATS panel ----------
  function chips(list, cls) {
    return (list || []).map((x) => {
      const t = typeof x === "string" ? x : x.term + (x.via ? " (" + x.via + ")" : "");
      const c = typeof x !== "string" && x.type === "semantic" ? "ai-chip-sem" : cls;
      const title = typeof x !== "string" && x.evidence ? ' title="' + esc(x.evidence) + '"' : "";
      return '<span class="ai-chip ' + c + '"' + title + ">" + esc(t) + "</span>";
    }).join("") || '<span class="ai-muted">none</span>';
  }
  function atsHtml(r) {
    const m = r.matched || {}, x = r.missing || {};
    const items = (t) => String(t || "").split("\n").map((l) => l.trim()).filter(Boolean);
    const list = (t, ordered) => { const a = items(t); return a.length ? "<" + (ordered ? "ol" : "ul") + ' class="ai-list">' + a.map((l) => "<li>" + esc(l.replace(/^[-*\u2022]\s*/, "")) + "</li>").join("") + "</" + (ordered ? "ol" : "ul") + ">" : ""; };
    const card = (title, body, cls) => body ? '<div class="ai-card ' + (cls || "") + '"><div class="ai-card-title">' + title + "</div>" + body + "</div>" : "";
    const unreadable = /No readable CV text/i.test(r.risk_flags || "");
    const when = r.scored_on ? esc(String(r.scored_on).split(".")[0].replace("T", " ")) : "";
    const pct = Math.max(0, Math.min(100, Math.round(r.score || 0)));
    const count = (a, b2) => a.length + " of " + (a.length + b2.length);
    const reqBlock = (label, got, miss) => {
      const total = (got || []).length + (miss || []).length;
      if (!total) return "";
      return '<div class="ai-req"><div class="ai-req-head"><b>' + label + '</b><span class="ai-muted">' + count(got || [], miss || []) + " matched</span></div>" +
        '<div class="ai-req-row"><span class="ai-req-tag ok">Matched</span><div>' + chips(got, "ai-chip-ok") + "</div></div>" +
        '<div class="ai-req-row"><span class="ai-req-tag miss">Missing</span><div>' + chips(miss, "ai-chip-miss") + "</div></div></div>";
    };
    const bd = (r.breakdown || []).map((b2) => {
      const p = b2.ratio == null ? null : Math.round(b2.ratio * 100);
      return "<tr><td>" + esc(String(b2.name).replace(/_/g, " ")) + "</td><td class='ai-bar-cell'>" +
        (p == null ? '<span class="ai-muted">not assessable</span>' : '<div class="ai-bar"><div style="width:' + p + '%"></div></div><span>' + p + "%</span>") +
        "</td><td class='ai-num'>" + (b2.points == null ? "" : b2.points + " pts") + "</td></tr>";
    }).join("");
    const flags = items(r.risk_flags).filter((f) => !/No readable CV text/i.test(f));
    return '<div class="ai-ats2">' +
      '<div class="ai-ats-top"><div class="ai-ring ' + (unreadable ? "ai-ring-off" : "") + '" style="--p:' + pct + '"><div><b>' + esc(r.score) + '</b><span>/ 100</span></div></div>' +
      '<div class="ai-ats-meta"><div><span class="ai-band ai-band-' + esc(r.band) + '">' + esc(r.band) + '</span> <span class="ai-muted">Advisory only: a person decides.</span></div>' +
      '<div class="ai-muted">Scored by Meera' + (r.model ? " with AI summary (" + esc(r.model) + ")" : ", keyword match only") + (when ? " &middot; " + when : "") + " &middot; criteria v" + esc(r.criteria_version) + "</div></div></div>" +
      (unreadable ? '<div class="ai-warn"><b>The CV could not be read.</b> ' + esc(items(r.risk_flags).filter((f) => !/^No readable CV text/i.test(f))[0] || "No text was found in the attached resume, cover letter or notes.") +
        " This score is not meaningful until a readable CV is attached.</div>" : "") +
      '<div class="ai-grid">' +
        card("Must-have skills", reqBlock("Required", m.must_have, x.must_have)) +
        card("Nice-to-have skills", reqBlock("Preferred", m.nice_have, x.nice_have)) +
      "</div>" +
      card("Work profile", r.summary ? '<div class="ai-prose">' + esc(r.summary).split(/\n+/).map((l) => "<p>" + l + "</p>").join("") + "</div>" : "") +
      '<div class="ai-grid">' + card("Strengths", list(r.strengths), "ai-card-good") + card("Gaps", list(r.gaps), "ai-card-gap") + "</div>" +
      card("Suggested interview questions", list(r.interview_questions, true)) +
      (!unreadable && flags.length ? card("Flags to check", list(flags.join("\n")), "ai-card-flag") : "") +
      card("Score breakdown", "<table class='ai-bd'>" + bd + "</table>") +
      "</div>";
  }
  function showAts(frm, r) {
    frm.dashboard.clear_headline && frm.dashboard.clear_headline();
    if (frm.__ai_ats_section) frm.__ai_ats_section.remove();
    frm.__ai_ats_section = frm.dashboard.add_section(atsHtml(r), __("AI Resume Match"));
  }
  function runAts(frm) {
    frappe.show_progress(__("Meera is reading the CV"), 40, 100, __("Matching against the Job Opening"));
    call("ats_score", { applicant: frm.doc.name }).then((r) => {
      frappe.hide_progress();
      if (!r || r.error) return frappe.msgprint({ title: __("AI Resume Match"), message: esc((r && r.error) || "Failed"), indicator: "orange" });
      showAts(frm, r);
      frappe.show_alert({ message: __("Score {0}/100 ({1})", [r.score, r.band]), indicator: "green" });
    }).catch(() => frappe.hide_progress());
  }

  // ---------- completeness / anomalies ----------
  function findingsHtml(list) {
    if (!list || !list.length) return "<p>No issues found.</p>";
    const pill = (sev) => '<span class="indicator-pill ' + (sev === "High" ? "red" : sev === "Medium" ? "orange" : "gray") + '">' + esc(sev) + "</span>";
    return '<div class="ai-table-wrap"><table class="ai-table"><thead><tr><th style="width:90px">' + __("Severity") + "</th><th>" + __("Finding") + "</th><th>" + __("Why it matters") + "</th><th>" + __("Suggested action") + "</th></tr></thead><tbody>" +
      list.map((f) => "<tr><td>" + pill(f.severity) + "</td><td><b>" + esc(f.message) + "</b></td><td>" + (esc(f.impact) || '<span class="ai-muted">-</span>') + "</td><td>" + (esc(f.suggested_fix) || '<span class="ai-muted">-</span>') + "</td></tr>").join("") +
      "</tbody></table></div>";
  }
  function runCheck(frm) {
    frappe.show_alert({ message: __("Sentinel is reviewing this document"), indicator: "blue" });
    call("check_document", { doctype: frm.doctype, name: frm.doc.name }).then((r) => {
      if (!r || r.error) return frappe.msgprint({ title: __("Document review"), message: esc((r && r.error) || "Failed"), indicator: "orange" });
      frappe.msgprint({ title: __("Sentinel review: {0} finding(s)", [r.findings.length]), message: findingsHtml(r.findings), wide: true });
    });
  }

  // ---------- proposals (review and apply by a person) ----------
  function proposalBody(p) {
    const meta = '<div class="ai-muted">Prepared by ' + esc(p.agent) + " &middot; " + esc(p.creation || "") + (p.expires_on ? " &middot; expires " + esc(p.expires_on) : "") + "</div>";
    const why = p.rationale ? "<p><b>" + __("Why") + "</b><br>" + esc(p.rationale) + "</p>" : "";
    const body = p.operation === "Draft text"
      ? '<pre class="ai-draft-text">' + esc(p.text || "") + "</pre>"
      : "<p class='ai-muted'>" + __("Nothing has been saved yet. Applying creates or changes a Draft using your own permissions, validation rules and workflow. Nothing is submitted or approved.") + "</p>" + (p.diff_html || "");
    return meta + why + body;
  }
  function openProposal(name, onDone) {
    call("get_proposal", { name }).then((p) => {
      if (!p) return;
      const pending = p.status === "Pending";
      const d = new frappe.ui.Dialog({
        title: p.title || __("AI proposal"),
        fields: [{ fieldname: "body", fieldtype: "HTML" }],
        primary_action_label: !pending ? __("Close") : p.operation === "Draft text" ? __("Copy text") : __("Apply changes"),
        primary_action() {
          if (!pending) return d.hide();
          if (p.operation === "Draft text") {
            frappe.utils.copy_to_clipboard(p.text || "");
            return call("apply_proposal", { name }).then(() => { d.hide(); onDone && onDone(); });
          }
          d.get_primary_btn().prop("disabled", true).text(__("Applying..."));
          call("apply_proposal", { name }).then((r) => {
            d.hide();
            onDone && onDone();
            if (r && r.status === "Applied") {
              frappe.show_alert({ message: __("Applied"), indicator: "green" });
              if (r.doctype) frappe.set_route("Form", r.doctype, r.name);
              else if (p.reference_doctype && p.reference_name) frappe.set_route("Form", p.reference_doctype, p.reference_name);
            } else {
              frappe.msgprint({ title: __("Could not apply"), message: esc((r && r.error) || "Failed"), indicator: "orange" });
            }
          });
        },
        secondary_action_label: pending ? __("Reject") : null,
        secondary_action() {
          frappe.prompt([{ fieldname: "reason", fieldtype: "Small Text", label: __("Reason (optional)") }], (v) => call("reject_proposal", { name, reason: v.reason }).then(() => { d.hide(); onDone && onDone(); frappe.show_alert(__("Rejected")); }), __("Reject proposal"));
        },
      });
      d.get_field("body").$wrapper.html(proposalBody(p) + (!pending ? '<p><span class="indicator-pill gray">' + esc(p.status) + "</span> " + esc(p.error || "") + "</p>" : ""));
      d.show();
    });
  }
  function openProposalList() {
    call("my_proposals", { status: "Pending" }).then((rows) => {
      const d = new frappe.ui.Dialog({ title: __("Proposals waiting for your review"), fields: [{ fieldname: "list", fieldtype: "HTML" }] });
      const html = (rows || []).map((r) => '<div class="ai-prop-row"><a href="#" data-n="' + esc(r.name) + '"><b>' + esc(r.title) + '</b></a><div class="ai-muted">' + esc(r.agent) + " &middot; " + esc(r.operation) + " &middot; " + esc(r.creation) + "</div></div>").join("") || "<p class='ai-muted'>" + __("Nothing waiting.") + "</p>";
      d.get_field("list").$wrapper.html(html).find("a").on("click", (e) => { e.preventDefault(); d.hide(); openProposal($(e.currentTarget).data("n"), refreshBadge); });
      d.show();
    });
  }
  function refreshBadge() {
    call("my_proposals", { status: "Pending" }).then((rows) => {
      const n = (rows || []).length;
      $(".ai-prop-fab").remove();
      if (n) $('<button class="btn btn-warning ai-prop-fab">' + __("AI proposals") + " (" + n + ")</button>").appendTo("body").on("click", openProposalList);
    });
  }
  function formProposalBanner(frm) {
    if (frm.is_new()) return;
    call("proposals_for", { doctype: frm.doctype, name: frm.doc.name }).then((list) => {
      if (!list || !list.length) return;
      frm.dashboard.set_headline_alert(__("{0} AI proposal(s) waiting for review on this record", [list.length]) + ' - <a href="#" class="ai-open-p">' + __("review") + "</a>", "blue");
      setTimeout(() => $(".ai-open-p").off("click").on("click", (e) => { e.preventDefault(); openProposal(list[0].name, () => frm.reload_doc()); }), 100);
    });
  }

  // ---------- Ask an agent ----------
  function filesHtml(files) {
    if (!files || !files.length) return "";
    const icon = (f) => (f.format === "excel" ? "Excel" : "Word");
    return '<div class="ai-files">' + files.map((f) =>
      '<a class="btn btn-sm btn-default ai-download" href="' + esc(f.url) + '" download="' + esc(f.file_name) + '" target="_blank">' +
      __("Download {0}", [icon(f)]) + " (" + esc(f.file_name) + ", " + Math.max(1, Math.round((f.size || 0) / 1024)) + " KB)</a>").join(" ") + "</div>";
  }

  function openHistory(onPick) {
    let start = 0;
    const d = new frappe.ui.Dialog({ title: __("My requests to AI agents"), size: "large", fields: [{ fieldname: "list", fieldtype: "HTML" }], primary_action_label: __("Close"), primary_action() { d.hide(); } });
    const body = () => d.get_field("list").$wrapper;
    const row = (r) => '<div class="ai-hist-row"><div class="ai-hist-head"><span class="ai-band ai-band-Good">' + esc(r.agent) + '</span> <span class="ai-muted">' + esc(frappe.datetime.str_to_user(String(r.when).split(".")[0])) +
      " &middot; " + esc(r.outcome || "") + (r.tokens ? " &middot; " + r.tokens + " tokens" : "") + "</span>" +
      (r.stored ? ' <a href="#" class="ai-hist-again pull-right" data-run="' + esc(r.run) + '">' + __("Ask again") + "</a>" : "") + "</div>" +
      (r.stored ? '<div class="ai-hist-prompt">' + esc(r.prompt) + "</div>" + (r.response ? '<details><summary class="ai-muted">' + __("Answer") + '</summary><div class="ai-hist-answer">' + frappe.markdown(r.response) + "</div></details>" : "") : '<div class="ai-muted">' + __("Text is not stored (hash only setting).") + "</div>") + "</div>";
    const load = () => call("my_history", { start, limit: 20 }).then((res) => {
      const rows = (res && res.rows) || [];
      if (!start) body().html('<div class="ai-muted" style="margin-bottom:8px">' + __("Only your own requests are listed. Emails, phone numbers and IDs may appear masked.") + '</div><div class="ai-hist"></div>');
      const box = body().find(".ai-hist");
      box.find(".ai-hist-more").remove();
      if (!rows.length && !start) box.html('<div class="ai-muted">' + __("No requests yet.") + "</div>");
      rows.forEach((r) => { const el = $(row(r)); el.find(".ai-hist-again").on("click", (e) => { e.preventDefault(); d.hide(); onPick && onPick(r.prompt, r.agent); }); box.append(el); });
      start += 20;
      if (res && res.more) box.append($('<button class="btn btn-default btn-sm ai-hist-more">' + __("Load more") + "</button>").on("click", load));
    });
    d.show(); load();
  }

  function openAsk(prefill, prefillAgent) {
    const info = frappe.boot.hr_ai_agents;
    const route = frappe.get_route();
    const ctx = route[0] === "Form" ? { doctype: route[1], name: route[2] } : {};
    let skipFaq = 0;
    const d = new frappe.ui.Dialog({
      title: __("Ask an agent"),
      size: "extra-large",
      fields: [
        { fieldname: "agent", fieldtype: "Select", label: __("Agent"), options: info.agents.map((a) => a.name).join("\n"), default: prefillAgent || (info.agents[0] || {}).name, reqd: 1 },
        { fieldname: "ai_cb", fieldtype: "Column Break" },
        { fieldname: "about", fieldtype: "HTML" },
        { fieldname: "ai_sb", fieldtype: "Section Break" },
        { fieldname: "quick", fieldtype: "HTML" },
        { fieldname: "prompt", fieldtype: "Text", label: __("What do you need?"), reqd: 1, default: prefill || "" },
        { fieldname: "suggest", fieldtype: "HTML" },
        { fieldname: "answer", fieldtype: "HTML" },
      ],
      primary_action_label: __("Ask"),
      primary_action(v) { doAsk(v.agent, v.prompt, 0); },
      secondary_action_label: __("Turn AI off for me"),
      secondary_action() {
        frappe.confirm(__("Hide AI agents for your account? You can ask an administrator to turn it back on."), () => call("set_opt_out", { opted_out: 1 }).then(() => { d.hide(); $(".ai-fab").remove(); frappe.show_alert(__("AI agents are off for you")); }));
      },
    });
    const box = () => d.get_field("answer").$wrapper;
    const busy = (on) => d.get_primary_btn().prop("disabled", on).text(on ? __("Working...") : __("Ask"));

    function feedbackLinks(r) {
      box().find(".ai-up").on("click", (e) => { e.preventDefault(); call("feedback", { run: r.run, rating: "Up" }).then((x) => frappe.show_alert(x && x.candidate ? __("Thanks. Sent to HR as a candidate FAQ.") : __("Thanks"))); });
      box().find(".ai-down").on("click", (e) => { e.preventDefault(); frappe.prompt([{ fieldname: "note", fieldtype: "Small Text", label: __("What was wrong?") }], (v2) => call("feedback", { run: r.run, rating: "Down", note: v2.note }), __("Feedback")); });
    }
    function showAnswer(r) {
      const b = box();
      if (!r || r.error) { b.html('<div class="ai-answer" style="color:#a01b1b">' + esc((r && r.error) || "Failed") + "</div>"); return; }
      let foot;
      if (r.served_from === "faq") {
        foot = '<div class="ai-source ai-source-faq">' + __("From the knowledge base") + (r.faq && r.faq.verified_on ? ", " + __("verified on {0}", [esc(r.faq.verified_on)]) : "") + (r.faq && r.faq.approved_by ? " " + __("by {0}", [esc(r.faq.approved_by)]) : "") +
          ". " + __("No AI tokens used.") + ' <a href="#" class="ai-anyway">' + __("Ask the AI anyway") + '</a> &middot; <a href="#" class="ai-up">' + __("Helpful") + '</a> / <a href="#" class="ai-down">' + __("Not helpful") + "</a></div>";
      } else if (r.served_from === "quick_action") {
        foot = '<div class="ai-source ai-source-live">' + __("Live data from the system under your own access. No AI used.") + "</div>";
      } else {
        foot = '<div class="ai-muted" style="margin-top:6px">AI-generated. Check before acting. ' + r.tokens + " tokens. " + '<a href="#" class="ai-up">' + __("Helpful") + '</a> / <a href="#" class="ai-down">' + __("Not helpful") + "</a></div>";
      }
      b.html((r.title ? "<h6>" + esc(r.title) + "</h6>" : "") + '<div class="ai-answer">' + frappe.markdown(r.answer || "") + "</div>" + filesHtml(r.files) + foot);
      if (r.proposals && r.proposals.length) {
        b.append('<div class="ai-prop-made">' + r.proposals.map((n) => '<button class="btn btn-sm btn-primary ai-prop-open" data-n="' + esc(n) + '">' + __("Review proposal {0}", [esc(n)]) + "</button>").join(" ") + "</div>");
        b.find(".ai-prop-open").on("click", (e) => { d.hide(); openProposal($(e.currentTarget).data("n"), refreshBadge); });
        refreshBadge();
      }
      b.find(".ai-anyway").on("click", (e) => { e.preventDefault(); doAsk(d.get_value("agent"), d.get_value("prompt"), 1); });
      feedbackLinks(r);
    }
    function doAsk(agent, prompt, skip) {
      if (!prompt) return frappe.show_alert({ message: __("Type your question first"), indicator: "orange" });
      busy(true);
      call("ask", { agent, prompt, context: JSON.stringify(ctx), skip_faq: skip ? 1 : 0 }).then((r) => { busy(false); showAnswer(r); }).catch(() => busy(false));
    }
    function runQuick(a) {
      const go = (params) => { busy(true); call("run_quick_action", { name: a.name, params: JSON.stringify(params || {}) }).then((r) => { busy(false); showAnswer(r); }).catch(() => busy(false)); };
      if (a.parameters && a.parameters.length) frappe.prompt(a.parameters.map((p) => ({ fieldname: p.name, fieldtype: p.fieldtype || "Data", label: p.label || p.name, options: p.options, reqd: p.reqd ? 1 : 0 })), (vals) => go(vals), a.title, __("Show"));
      else go({});
    }
    function loadQuick() {
      const agent = d.get_value("agent");
      call("quick_list", { agent }).then((q) => {
        const w = d.get_field("quick").$wrapper;
        q = q || {};
        const acts = (q.actions || []).map((a) => '<button class="btn btn-xs btn-default ai-chip-btn ai-chip-live" data-n="' + esc(a.name) + '" title="' + esc(a.description || __("Live data, no AI")) + '">&#9889; ' + esc(a.title) + "</button>");
        const fq = (q.faqs || []).map((f) => '<button class="btn btn-xs btn-default ai-chip-btn ai-chip-faq" data-n="' + esc(f.name) + '" data-q="' + esc(f.question) + '">' + esc(f.question) + "</button>");
        w.html(acts.length || fq.length ? '<div class="ai-quick"><div class="ai-muted">' + __("Quick questions (answered without AI tokens)") + "</div>" + acts.join("") + fq.join("") + "</div>" : "");
        w.find(".ai-chip-live").on("click", (e) => runQuick((q.actions || []).find((a) => a.name === $(e.currentTarget).data("n"))));
        w.find(".ai-chip-faq").on("click", (e) => { const t = $(e.currentTarget).attr("data-q"); d.set_value("prompt", t); doAsk(d.get_value("agent"), t, 0); });
      });
    }
    let sugTimer = null;
    function suggest() {
      clearTimeout(sugTimer);
      sugTimer = setTimeout(() => {
        const text = (d.get_value("prompt") || "").trim();
        const w = d.get_field("suggest").$wrapper;
        if (text.length < 5) return w.html("");
        call("faq_suggest", { agent: d.get_value("agent"), text }).then((list) => {
          w.html(list && list.length ? '<div class="ai-suggest"><span class="ai-muted">' + __("Already answered:") + "</span> " + list.map((f) => '<a href="#" class="ai-sug" data-q="' + esc(f.question) + '">' + esc(f.question) + "</a>").join(" &middot; ") + "</div>" : "");
          w.find(".ai-sug").on("click", (e) => { e.preventDefault(); const t = $(e.currentTarget).attr("data-q"); d.set_value("prompt", t); doAsk(d.get_value("agent"), t, 0); });
        });
      }, 450);
    }
    const setAbout = () => { const a = info.agents.find((x) => x.name === d.get_value("agent")) || {}; d.get_field("about").$wrapper.html('<div class="ai-muted">' + esc(a.title || "") + (a.can_do ? " - " + esc(a.can_do) : "") + "</div>"); loadQuick(); };
    d.fields_dict.agent.df.onchange = setAbout;
    d.$wrapper.addClass("ai-ask-dialog");
    d.add_custom_action(__("My history"), () => { d.hide(); openHistory((prompt, agent) => openAsk(prompt, agent)); }, "btn-default");
    d.show(); setAbout();
    d.fields_dict.prompt.$input && d.fields_dict.prompt.$input.on("input", suggest);
  }

  // ---------- Draft JD from past JDs (Workforce Plan, Job Requisition, Job Opening) ----------
  const JD_TABLES = { "Job Requisition": "Job Requisition Role", "Workforce Plan": "Workforce Plan Position" };
  const RICH = ["Text Editor", "HTML Editor"];
  const JD_FIELDNAMES = ["role_description", "scope", "responsibilities", "expertise_skillset", "experience_required", "education", "qualifications", "description"];
  const jdPill = (level, pct, support, origin) => {
    if (origin === "new") return '<span class="ai-jd-pill ai-jd-new" title="' + __("Not found in any past JD of a similar role. Check it carefully.") + '">' + __("New, no precedent") + "</span>";
    return '<span class="ai-jd-pill ai-jd-' + esc(level) + '" title="' + __("Found in {0} past JD(s) of similar roles", [support]) + '">' + esc(level) + " " + pct + "%" + (support ? " &middot; " + __("in {0} past JDs", [support]) : "") + "</span>";
  };
  function jdValue(fieldtype, points) {
    if (["Int", "Float"].includes(fieldtype)) { const m = (points.join(" ").match(/(\d+(?:\.\d)?)/) || [])[1]; return m ? Number(m) : null; }
    if (RICH.includes(fieldtype)) return points.length === 1 ? "<p>" + esc(points[0]) + "</p>" : "<ul>" + points.map((p) => "<li>" + esc(p) + "</li>").join("") + "</ul>";
    if (fieldtype === "Data") return points.join("; ").slice(0, 140);
    return points.length === 1 ? points[0] : points.map((p) => "- " + p).join("\n");
  }
  function jdFull(fieldtype, secs) {
    if (RICH.includes(fieldtype)) return secs.map((s) => "<h4>" + esc(s.label) + "</h4>" + jdValue(fieldtype, s.points)).join("");
    return secs.map((s) => s.label + "\n" + s.points.map((p) => "- " + p).join("\n")).join("\n\n");
  }
  function openDraftJd(frm) {
    const childDt = JD_TABLES[frm.doctype];
    const tdf = childDt && frm.meta.fields.find((df) => df.fieldtype === "Table" && df.options === childDt);
    const rows = tdf ? frm.doc[tdf.fieldname] || [] : [];
    const useRows = !!tdf && (rows.length > 0 || frm.doctype === "Workforce Plan");
    const targetDt = useRows ? childDt : frm.doctype;
    const selected = tdf && frm.fields_dict[tdf.fieldname] && frm.fields_dict[tdf.fieldname].grid ? frm.fields_dict[tdf.fieldname].grid.get_selected_children() : [];
    const firstRow = (selected && selected[0]) || rows[0];
    const rowLabel = (r) => __("Row {0}", [r.idx]) + ": " + (r.designation || __("(no designation)"));
    const canWrite = () => frm.doc.docstatus === 0 && (frm.is_new() || !!(frm.perm && frm.perm[0] && frm.perm[0].write));
    let last = null;

    const fields = [];
    if (useRows && rows.length) fields.push({ fieldname: "row", fieldtype: "Select", label: __("Role row"), options: rows.map(rowLabel).join("\n"), default: firstRow ? rowLabel(firstRow) : "" });
    fields.push(
      { fieldname: "designation", fieldtype: "Link", options: "Designation", label: __("Designation / role"), reqd: 1, default: (useRows ? firstRow && firstRow.designation : frm.doc.designation) || "" },
      { fieldname: "jd_cb", fieldtype: "Column Break" },
      { fieldname: "department", fieldtype: "Link", options: "Department", label: __("Department"), default: frm.doc.department || "" },
      { fieldname: "use_ai", fieldtype: "Check", label: __("Word it with AI (if enabled on this site)"), default: 1 },
      { fieldname: "jd_sb", fieldtype: "Section Break" },
      { fieldname: "result", fieldtype: "HTML" },
    );
    const d = new frappe.ui.Dialog({
      title: __("Draft JD from past JDs of similar roles"), size: "extra-large", fields,
      primary_action_label: __("Draft JD"),
      primary_action(v) { run(v); },
    });
    d.$wrapper.addClass("ai-jd-dialog");
    const box = () => d.get_field("result").$wrapper;
    const curRow = () => { const v = d.get_value("row"); return v ? rows.find((r) => rowLabel(r) === v) : null; };
    if (d.fields_dict.row) d.fields_dict.row.df.onchange = () => { const r = curRow(); if (r && r.designation) d.set_value("designation", r.designation); };

    function current() {
      const src = useRows ? curRow() : frm.doc;
      const out = {};
      if (!src) return out;
      JD_FIELDNAMES.forEach((f) => { if (src[f] && typeof src[f] !== "object") out[f] = String(src[f]).replace(/<[^>]+>/g, " ").slice(0, 1500); });
      return out;
    }
    function picked(si) {
      return box().find('.ai-jd-sec[data-s="' + si + '"] .ai-jd-pt').filter((_, el) => $(el).find("input").prop("checked")).map((_, el) => $(el).find(".ai-jd-text").text().trim()).get().filter(Boolean);
    }
    function pickedAll() { return (last.sections || []).map((s, i) => ({ label: s.label, points: picked(i) })).filter((s) => s.points.length); }
    function put(fieldInfo, value) {
      const target = useRows ? curRow() : null;
      if (useRows && !target) return frappe.msgprint(__("Add a row to the table first, then choose it here."));
      const doc = target || frm.doc;
      const apply = () => {
        if (target) { frappe.model.set_value(target.doctype, target.name, fieldInfo.fieldname, value); frm.refresh_field(tdf.fieldname); }
        else frm.set_value(fieldInfo.fieldname, value);
        frappe.show_alert({ message: __("Inserted into {0}. Review it, then Save.", [__(fieldInfo.label)]), indicator: "green" });
      };
      const had = doc[fieldInfo.fieldname];
      if (had && String(had).replace(/<[^>]+>/g, "").trim()) frappe.confirm(__("{0} already has text. Replace it?", [__(fieldInfo.label)]), apply);
      else apply();
    }
    function editable(fieldInfo) {
      if (!fieldInfo || !canWrite()) return false;
      const df = frappe.meta.get_docfield(useRows ? childDt : frm.doctype, fieldInfo.fieldname, frm.doc.name);
      return !!df && !df.read_only;
    }
    function render(r) {
      last = r;
      const b = box();
      if (!r || r.error) return b.html('<div class="ai-warn">' + esc((r && r.error) || __("Failed")) + "</div>");
      const roles = (r.similar_roles || []).map((x) => esc(x.designation) + " (" + x.count + ")").join(", ");
      const how = '<details class="ai-jd-how"><summary>' + __("How is confidence worked out?") + "</summary><div class='ai-muted'>" +
        __("Each past JD is weighted by how closely its designation matches (same title = full weight), department (different = 80%) and age (older than 1 year = 85%, 2 years = 70%). A point's confidence is the share of that weight whose JDs contain the point, scaled down when there are fewer than about three well-matched JDs. Points the AI added that appear in no past JD are marked New. Confidence is calculated by the system, not by the AI.") + "</div></details>";
      const mode = r.mode === "ai" ? __("Worded by AI ({0}) from past JDs; confidence from the past JDs.", [esc(r.model || "")]) : __("Taken from past JDs. No AI used.");
      let html = '<div class="ai-jd-head"><span class="ai-jd-pill ai-jd-' + esc(r.overall_level) + ' ai-jd-big">' + __("Confidence") + ": " + esc(r.overall_level) + " " + r.overall + "%</span> " +
        '<span class="ai-muted">' + __("Based on {0} past JD(s) of similar roles", [r.sources]) + (roles ? ": " + roles : "") + ". " + mode + "</span></div>" +
        (r.note ? '<div class="ai-warn">' + esc(r.note) + "</div>" : "") + how;
      (r.sections || []).forEach((s, si) => {
        if (!s.points.length) return;
        const f = (r.fields || {})[s.key];
        html += '<div class="ai-card ai-jd-sec" data-s="' + si + '"><div class="ai-jd-sec-head"><div class="ai-card-title">' + esc(s.label) + " " + jdPill(s.level, s.pct, 0, "past") + "</div><div>" +
          '<button class="btn btn-xs btn-default ai-jd-copy" data-s="' + si + '">' + __("Copy") + "</button>" +
          (editable(f) ? ' <button class="btn btn-xs btn-primary ai-jd-ins" data-s="' + si + '">' + __("Insert into {0}", [esc(__(f.label))]) + "</button>" : "") + "</div></div>" +
          s.points.map((p) => '<label class="ai-jd-pt"><input type="checkbox" checked> <span class="ai-jd-text" contenteditable="true">' + esc(p.text) + "</span> " + jdPill(p.level, p.pct, p.support, p.origin) + "</label>").join("") + "</div>";
      });
      const any = (r.sections || []).some((s) => s.points.length);
      if (any) {
        html += '<div class="ai-jd-foot"><button class="btn btn-sm btn-default ai-jd-copyall">' + __("Copy all selected") + "</button>" +
          (editable(r.full_field) ? ' <button class="btn btn-sm btn-primary ai-jd-insfull">' + __("Insert full JD into {0}", [esc(__(r.full_field.label))]) + "</button>" : "") +
          ' <span class="ai-muted">' + __("Untick points you do not want; click a point to edit its wording. Nothing is saved until you click Save on the form.") + "</span></div>";
      }
      b.html(html);
      b.find(".ai-jd-copy").on("click", (e) => { const pts = picked($(e.currentTarget).data("s")); frappe.utils.copy_to_clipboard(pts.map((p) => "- " + p).join("\n")); });
      b.find(".ai-jd-ins").on("click", (e) => { const si = $(e.currentTarget).data("s"); const s = r.sections[si]; const f = r.fields[s.key]; const pts = picked(si); if (!pts.length) return frappe.show_alert(__("Tick at least one point")); const v = jdValue(f.fieldtype, pts); if (v == null) return frappe.show_alert({ message: __("No number of years to insert"), indicator: "orange" }); put(f, v); });
      b.find(".ai-jd-copyall").on("click", () => frappe.utils.copy_to_clipboard(jdFull("Text", pickedAll())));
      b.find(".ai-jd-insfull").on("click", () => { const secs = pickedAll(); if (secs.length) put(r.full_field, jdFull(r.full_field.fieldtype, secs)); });
    }
    function run(v) {
      d.get_primary_btn().prop("disabled", true).text(__("Reading past JDs..."));
      box().html('<div class="ai-muted">' + __("Rohan is reading past JDs of similar roles...") + "</div>");
      const r0 = useRows ? curRow() : null;
      call("draft_jd", {
        form_doctype: frm.doctype, target_doctype: targetDt, designation: v.designation, department: v.department || "",
        role_type: (r0 && r0.role_type) || "", current: JSON.stringify(current()), exclude: frm.is_new() ? "" : frm.doc.name, use_ai: v.use_ai ? 1 : 0,
      }).then((r) => { d.get_primary_btn().prop("disabled", false).text(__("Draft again")); render(r); })
        .catch(() => d.get_primary_btn().prop("disabled", false).text(__("Draft JD")));
    }
    d.show();
    if (d.get_value("designation")) run(d.get_values(true));
  }

  function init() {
    const info = frappe.boot && frappe.boot.hr_ai_agents;
    if (!info || window.__hr_ai_init) return;
    window.__hr_ai_init = 1;
    if (!$(".ai-fab").length) $('<button class="btn btn-primary ai-fab">' + __("Ask AI") + "</button>").appendTo("body").on("click", () => openAsk());

    refreshBadge();
    (info.proposal_doctypes || []).forEach((dt) => {
      frappe.ui.form.on(dt, { refresh(frm) { formProposalBanner(frm); } });
    });
    frappe.ui.form.on("AI Proposal", {
      refresh(frm) {
        if (frm.doc.status === "Pending") frm.add_custom_button(__("Review and apply"), () => openProposal(frm.doc.name, () => frm.reload_doc()));
      },
    });
    frappe.ui.form.on("AI FAQ", {
      refresh(frm) {
        if (frm.is_new() || !(frappe.user_roles || []).some((r) => ["HR Manager", "System Manager"].includes(r))) return;
        const act = (action, label, group) => frm.add_custom_button(label, () => call("faq_review", { name: frm.doc.name, action }).then(() => frm.reload_doc()), group);
        if (["Candidate", "Needs review"].includes(frm.doc.status)) {
          if (frm.doc.status === "Candidate") act("approve", __("Approve"), __("Review"));
          else act("verify", __("Verify and re-approve"), __("Review"));
          act("reject", __("Reject"), __("Review"));
        }
        if (frm.doc.status === "Approved") { act("verify", __("Mark verified today"), __("Review")); act("retire", __("Retire"), __("Review")); }
        if (frm.doc.status === "Candidate") frm.dashboard.set_headline(__("Candidate FAQ. Check the answer has no personal data, choose who can see it under 'Visible to roles', then Approve."), "orange");
      },
    });
    frappe.ui.form.on("AI Daily Report", {
      refresh(frm) {
        if (frm.is_new()) return;
        [["word", __("Word (.docx)")], ["excel", __("Excel (.xlsx)")]].forEach(([fmt, label]) =>
          frm.add_custom_button(label, () => call("export_daily_report", { report: frm.doc.name, format: fmt }).then((r) => {
            if (!r || r.error) { frappe.msgprint(esc((r && r.error) || __("Export failed"))); return; }
            window.open(r.url, "_blank");
            frm.reload_doc();
          }), __("Download")));
      },
    });
    frappe.ui.form.on("AI Data Subject Request", {
      refresh(frm) {
        if (frm.is_new() || !(info.is_auditor || info.is_manager)) return;
        frm.add_custom_button(__("Build data inventory"), () => call("build_dsr_inventory", { name: frm.doc.name }).then(() => frm.reload_doc()));
      },
    });
    if ((info.agents || []).some((a) => a.name === "Rohan")) {
      ["Workforce Plan", "Job Requisition", "Job Opening"].forEach((dt) => {
        frappe.ui.form.on(dt, { refresh(frm) { frm.add_custom_button(__("Draft JD"), () => openDraftJd(frm), __("AI")); } });
      });
    }
    frappe.ui.form.on("Job Applicant", {
      refresh(frm) {
        if (frm.is_new()) return;
        frm.add_custom_button(__("AI Resume Match"), () => runAts(frm), __("AI"));
        call("ats_latest", { applicant: frm.doc.name }).then((r) => { if (r) showAts(frm, r); });
      },
    });
    (info.check_doctypes || []).forEach((dt) => {
      frappe.ui.form.on(dt, {
        refresh(frm) {
          if (frm.is_new()) return;
          frm.add_custom_button(__("Check completeness"), () => runCheck(frm), __("AI"));
          call("open_findings", { doctype: frm.doctype, name: frm.doc.name }).then((list) => {
            if (list && list.length) frm.dashboard.set_headline_alert(__("{0} open AI finding(s) on this document", [list.length]) + ' - <a href="#" class="ai-show-f">' + __("view") + "</a>", "orange");
            if (list && list.length) setTimeout(() => $(".ai-show-f").off("click").on("click", (e) => { e.preventDefault(); frappe.msgprint({ title: __("Open findings"), message: findingsHtml(list), wide: true }); }), 100);
          });
        },
      });
    });
    frappe.ui.form.on("SLA Alert Log", {
      refresh(frm) {
        if (frm.doc.status === "Pending Review") frm.add_custom_button(__("Send now"), () => call("send_sla_alert", { alert: frm.doc.name }).then(() => frm.reload_doc()));
      },
    });
    if (info.is_auditor || info.is_manager) {
      frappe.ui.form.on("AI Agent Settings", {
        refresh(frm) {
          if (info.is_auditor) {
            frm.add_custom_button(__("Run audit scan now"), () => call("run_audit_now").then((r) => frappe.msgprint(r && r.error ? esc(r.error) : __("{0} observation(s). New findings are under AI Finding.", [r.observations]))), __("Governance"));
            frm.add_custom_button(__("Build monthly compliance pack"), () => call("build_pack_now").then((r) => r && frappe.set_route("Form", "AI Compliance Pack", r.pack)), __("Governance"));
            frm.add_custom_button(__("Run evaluation cases"), () => call("run_evals", { background: 1 }).then(() => frappe.msgprint(__("Evaluation started. Open AI Eval Run in a minute."))), __("Governance"));
          }
          if (info.is_manager) {
            frm.add_custom_button(__("Retention: preview and purge"), () => call("retention_preview").then((p) => {
              const rows = Object.keys(p.counts).map((k) => "<li>" + esc(k) + ": <b>" + p.counts[k] + "</b></li>").join("");
              frappe.confirm("<p>" + __("Records created before {0}:", [esc(p.older_than)]) + "</p><ul>" + rows + "</ul><p>" + __("Purging permanently deletes them. Audit logs are never purged. This action is logged. Continue?") + "</p>",
                () => call("retention_purge", { confirm: 1 }).then((r) => frappe.msgprint(__("Deleted: {0}", [esc(JSON.stringify(r.deleted))]))));
            }), __("Governance"));
          }
        },
      });
    }
    if (info.is_manager) {
      frappe.ui.form.on("AI Agent Settings", {
        refresh(frm) {
          frm.add_custom_button(__("Verify run-log integrity"), () => call("verify_log_chain", { doctype: "AI Agent Run Log" }).then((r) => frappe.msgprint(r.ok ? __("Chain intact: {0} rows checked.", [r.checked]) : __("Mismatch at {0}", [r.first_mismatch]))), __("Tools"));
          frm.add_custom_button(__("Check agent permissions"), () => call("diagnose_permissions").then((rows) => frappe.msgprint({ title: __("Agent permission check"), wide: true, message: '<div class="ai-table-wrap"><table class="ai-table"><thead><tr><th>' + __("Agent") + "</th><th>" + __("Roles") + "</th><th>" + __("Result") + "</th></tr></thead><tbody>" + rows.map((r) => "<tr><td><b>" + esc(r.agent) + "</b></td><td>" + esc(r.roles.join(", ")) + "</td><td>" + (r.cannot_read.length ? '<span style="color:#a01b1b">' + __("Cannot read {0}. Add a role under Additional roles on the agent profile.", [esc(r.cannot_read.join(", "))]) + "</span>" : '<span style="color:#0b6b36">OK</span>') + "</td></tr>").join("") + "</tbody></table></div>" })), __("Tools"));
          frm.add_custom_button(__("Generate status report now"), () => call("run_report_now").then((r) => r && (r.error ? frappe.msgprint(esc(r.error)) : frappe.set_route("Form", "AI Daily Report", r.report))), __("Tools"));
        },
      });
    }
  }
  $(document).on("startup", init);
  if (frappe.boot) setTimeout(init, 0);
})();
