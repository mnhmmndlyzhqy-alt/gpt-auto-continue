# GPT Auto Continue

An unpacked Chrome extension for continuing a numbered project in ChatGPT. Start a run in the extension popup once your plan is in a saved conversation. Set the total and the number of parts already completed. Long runs request an outcome for each part and save a checkpoint every 15 parts by default.

## Install or update

Download and extract the ZIP, open `chrome://extensions`, enable Developer mode, and choose **Load unpacked**. Select the directory that contains `manifest.json`. To update an existing unpacked installation, extract the new files into its existing directory and reload the extension. Hebrew instructions are in `INSTALL_PC_HE.txt`.

## Version 10.23

- A delayed send reuses the answer's existing stability window. Cosmetic file card changes do not reset it.
- Long runs advance one verified report at a time, preserve the current part through checkpoints, and can switch chats after repeated, explicit contradictions in numbered progress. The extension does not verify general factual accuracy.
- Temporary service errors get a short wait and one safe page reload. Usage limits and uncertain sends can stop the run. Closing a tracked browser window ends its live runs.
- For oversized deliveries, the extension asks ChatGPT for separate usable files and an output layout. It saves accessible links into nested directories under `Downloads/GPT Auto Continue`. It keeps the bytes as received and uses Chrome's native download controls.
- A file-based handoff requires a usable recovery file; text-only runs can carry a checkpoint summary. A set of separate downloads is not uploaded as a single recovery file.

The simulated worker run completed 300 parts with 19 chat transfers. The test suite is available through `node tests/test_worker.cjs`. Behaviour on a signed-in ChatGPT session depends on the site, file links and browser settings.

## V10.20 update

Open the popup for automatic discovery, or enter counts manually. Manual edits lock the count and bypass history parsing; one completed new reply counts as one cycle, not verified work. Warnings and usage limits pause the tracker. Resolve them before manually resuming. Discovery is limited to loaded conversation turns.

# V10.19.0 - manual messages no longer suspend tracking

Based directly on the delivered V10.18.1 ZIP. No GitHub source was used. A verified new user turn in the same conversation replaces an unsent continuation, preserving completed and total counts; the monitor waits for the new reply and resumes under the selected tracking mode. Consecutive manual notes, typing, and manual sends during a countdown are supported. Stable same-text/same-anchor user ID changes are rebound without double counting. Stale worker callbacks cannot pause the newly bound turn. An interrupted pre-click send can be cancelled safely; an uncertain click is still never retried. Explicit pause, browser/tab closure, actual usage limits and unfinished file handoffs remain protected. The response mode counts finished replies; smart/marker modes still require stage evidence.

# V10.18.1 installation repair
Extract the ZIP and select the folder directly containing `manifest.json`. See `INSTALL_PC_HE.txt`.

# V10.18.0 — completion detection and browser-session stop

Based on the attached V10.16 package. Stable answer detection, stale streaming flag recovery, safe continuation cues, and hard stop on tracked tab/browser closure. Browser or extension restart never resumes old trackers. Progress reports retained separately. 17 Node/mock Chrome and 12 Chromium DOM tests passed; no live ChatGPT verification. Earlier release notes below are historical.

---

# 10.16.0 — response-based continuation

Default for new trackers: continue after each stable assistant reply, until the configured response budget or explicit project completion. This counts replies, not verified stages. Strict smart and marker modes are retained. Existing trackers can opt in without losing their counter. Updated queued replies are revalidated. 70 worker/VM tests and 13 offline Chromium DOM tests passed. Live ChatGPT not verified.

---

V10.15.0 adds response lifecycle and safe identification of the next completed answer. 65 VM and 11 offline Chromium DOM checks passed. No live verification.

# GPT Auto Continue 10.15.0 — multi-chat safety release

This release is an in-place update of the original 10.12/10.13 extension. Every 10.13 source file is retained. Main changes: per-tab watchdog, successful DOM-scan telemetry, stable 60-second readiness preflight, durable single-send intent, verified current-tab and conversation ownership, same-profile duplicate-view prevention, conservative uncertainty handling after crashes/closed tabs, tab-memory-protection, and index repair.

## Scope and limitations

Different ChatGPT conversations can be tracked in separate tabs/windows within a browser profile. Chrome, Edge and separate browser profiles **do not share extension state or delivery locks**. Independent conversations may run in different browsers if the extension is installed in each, but never monitor the same conversation across browsers without an external coordinator (not included). No extension can run through device sleep, forced tab freeze, internet loss, or ChatGPT quota/UI changes. A green readiness check reflects current health, not guaranteed unattended availability.

Tests: 56/56 deterministic fake-Chrome integration and real content-script VM tests passed. No connected ChatGPT end-to-end overnight run was performed. See TEST_REPORT_HE.md and INSTALL_PC_HE.txt.

Install: update the same unpacked-extension folder in place, then reload the existing extension at chrome://extensions. Back up the folder and stage counts first; do not remove and re-install if you want to preserve existing extension storage.
