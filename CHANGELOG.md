# V10.20 — Fast discovery and authoritative manual counts

- Start plan discovery automatically when the popup opens. Ignore late scan results after manual edits.
- Manual counts bypass plan scanning and stage-number validation; count completed replies once and stop at the chosen total.
- Pause on visible platform warnings; do not resume automatically or bypass limits.
- Retain conversation identity, completion, draft and duplicate-send safeguards.

# V10.19.0 - manual messages no longer suspend tracking

Based directly on the delivered V10.18.1 ZIP. No GitHub source was used. A verified new user turn in the same conversation replaces an unsent continuation, preserving completed and total counts; the monitor waits for the new reply and resumes under the selected tracking mode. Consecutive manual notes, typing, and manual sends during a countdown are supported. Stable same-text/same-anchor user ID changes are rebound without double counting. Stale worker callbacks cannot pause the newly bound turn. An interrupted pre-click send can be cancelled safely; an uncertain click is still never retried. Explicit pause, browser/tab closure, actual usage limits and unfinished file handoffs remain protected. The response mode counts finished replies; smart/marker modes still require stage evidence.

# V10.18.1

- Flattened ZIP: manifest.json is at archive root.
- Updated installation instructions and version label.
- No changes to tracking behavior.

# V10.18.0 — completion detection and browser-session stop

Based on the attached V10.16 package. Stable answer detection, stale streaming flag recovery, safe continuation cues, and hard stop on tracked tab/browser closure. Browser or extension restart never resumes old trackers. Progress reports retained separately. 17 Node/mock Chrome and 12 Chromium DOM tests passed; no live ChatGPT verification. Earlier release notes below are historical.

---

# 10.16.0 — response-based continuation

Default for new trackers: continue after each stable assistant reply, until the configured response budget or explicit project completion. This counts replies, not verified stages. Strict smart and marker modes are retained. Existing trackers can opt in without losing their counter. Updated queued replies are revalidated. 70 worker/VM tests and 13 offline Chromium DOM tests passed. Live ChatGPT not verified.

---

# GPT Auto Continue 10.15.0

Response lifecycle, grouped DOM turns, safe background rekey, short save confirmations and explicit monitoring diagnostics.

# GPT Auto Continue 10.14.0

Root-level concurrency hardening and per-chat durable intent safety. See CHANGELOG_V10_14_HE.md and README_HE.md.

# Changelog — 10.12.0

- Disabled unsolicited stage-audit messages and removed the automatic audit prompt generator.
- Added a defensive message-send policy and a migration for previously scheduled audit prompts.
- Suppressed stale audit commands even from outdated content scripts.
- Preserved user's existing counters, independent chat jobs, Night Mode, full ZIP handoffs, and V10 UI.
- Conservative fallback: report uncertainty locally when stage completion evidence is missing; no blind counter jumps.
- Added exact-match safe cleanup of obsolete queued extension drafts (never user-edited drafts, never post-click).
