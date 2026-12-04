# v0.4.1 — Phone-friendly scene controls and library

- The background picker shows whether **Load a matching background when opening
  a chat** is enabled, with a toggle and a shortcut to its settings. The status
  folds into a compact summary so the background grid keeps its space on phones
  and desktops. Native chat background locks still take priority.
- Outfit cards start compact on smaller screens. Expand a card to edit its
  details, upload sprites or manage expressions.
- If a library edit cannot be saved, the draft is kept while the page remains
  open, including when the library is closed and reopened. Retry or discard it
  from the card. Reloading the page clears unsaved drafts.
- **Manage expressions** has an **Image scale** for each sprite file (1–400%,
  default 100%), with a reset. It applies to that character and exact file on
  desktop and mobile, and combines with character and outfit sizing.
- Successful transfer results are compact on small screens and can be expanded.
  Errors and partial-result warnings stay visible.
- Touch controls have more room where this does not override the scene's
  adjustable control sizes.
- Mobile group sprites no longer stall on an old emotion. A classifier result
  that arrives while a sprite loads, or that native Expressions does not show
  as an image change, now replaces the old expression. Sprite folder listings
  are shared for a minute and refreshed after rescans and uploads.
- Changing a solo character's outfit loads that folder for native Expressions
  first, so later emotions use the new outfit. Stalled requests no longer leave
  outfit cards loading indefinitely.
- User sprites: turning the feature off removes the placeholder group member
  it added, a failed or stopped generation can no longer leave the placeholder
  missing, and the server's real file name is used for variants such as `-2`.
  A fresh install without native Expressions' list no longer errors.
- Group chat history shows each message's own speaker avatar.
- Waiting for missing sprites keeps one timer per character and stops when
  nothing is streaming, instead of stacking polling timers.
- If the transfer tools fail to start, the rest of ImmersiveGroups keeps running
  and the problem is reported.

The transfer format and import conflict-review rules are unchanged. No
dependency upgrades or automation-default changes. Check the changes with your
own theme and devices, particularly mobile browsers and keyboards.
