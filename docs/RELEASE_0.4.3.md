# v0.4.3 — Dedicated Automation & Tracking drawer and reliable chat backgrounds

- **Dedicated Automation & Tracking drawer:** Scene automation, Gallery image
  prompt settings, and the new trackers now live in their own collapsible
  **ImmersiveGroups — Automation & Tracking** drawer in the Extensions panel
  (still part of the same extension, with all existing automation settings
  preserved). The main **ImmersiveGroups** drawer stays focused on visuals and
  shows a single green/red **Automation: On / Off** indicator.
- **Colored collapsible automation cards:** Each automation and tracking
  category in the new drawer has its own color-accented dropdown with a live
  green/red toggle indicator on its header.
- **LLM Routing Overview:** Choose a **Default Automation Connection Profile**
  and optional per-task overrides for Scene Analysis, Group Tracking, and
  Mental State Tracking. Sidecar calls use SillyTavern's Connection Manager
  without switching your active chat model, strip `<think>` blocks and code
  fences before parsing JSON, and fail gracefully without disrupting chat.
  When Group Tracking and Mental State Tracking share a profile, they can be
  combined into a single post-turn request.
- **Group Tracking (opt-in):** Tracks each group member's `present` / `away`
  status, location, and short reason asynchronously after turns using delta-only
  JSON, optionally syncing `away` members with SillyTavern's native group mute
  and hiding them from the active stage and quick-pick bar.
- **Mental State Tracking (opt-in):** Tracks per-character mood, short notes,
  and configurable numeric stats with strict JavaScript per-turn nudge caps,
  optional soft decay toward baseline, numeric-to-prose threshold labels, a
  global default preset, and a Per-Character Configurator.
- **Swipe-safe persistence, prose prompt injection & quick overrides:** Tracker
  snapshots are stored per message and swipe so swiping, editing, or deleting
  messages rewinds cleanly. Compact natural-language state summaries are
  injected into the main prompt (never raw JSON). All tracker prompts are
  editable under **Advanced Prompt Templates**, and **Quick Manual Override**
  controls let you toggle presence, edit locations/moods, nudge stats, or
  re-run the tracker on the last turn from either the stage toolbar or drawer.
- **Reliable chat background saving and loading (especially on mobile):**
  Automation-applied and `/bg` background changes now save for the chat,
  pending saves flush on `pagehide` / tab hide, redundant `GROUP_UPDATED`
  events no longer cancel in-flight restores, mobile `.mobile-only-menu-toggle`
  taps no longer misfire as background selections, and linked background arrows
  load the background list when resizing into mobile layout.

The transfer format is unchanged; new routing and tracking settings remain
local and are not exported in portable bundles. No dependency upgrades or
automation-default changes (all automation and tracking features remain
opt-in).
