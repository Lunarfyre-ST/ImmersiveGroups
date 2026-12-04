# v0.4.2 — Folder galleries and mobile display fixes

- Character, persona, General and group galleries share one layout. Selecting
  an image opens a **details panel** for its command name and scene description,
  replacing the old text prompts. On phones the panel opens as a bottom sheet.
- Gallery tiles work with the keyboard. Search, **named/unnamed** filters and a
  remembered sort order help in larger folders. Group galleries show member
  images read-only underneath.
- **Select** mode names images from their filenames, removes names or deletes
  files for several images at once. Deleting files asks for confirmation.
  Removing a name can be undone.
- Renaming an image keeps its availability and bindings, and keeps the old name
  as an alias so existing commands still work.
- In the unified library, less frequent tools are in a **Manage** menu. Every
  card shows its scene description; other fields sit under **Edit details**,
  open on desktop and collapsed on small screens. Long lists load in pages with
  **Show more**.
- In the quick image menu, double-click or Enter sends an image, the view toggle
  uses icons, and a **Recent** row lists recently shown images.
- Scene animations and idle background movement no longer restart when the
  browser toolbar hides or the on-screen keyboard opens. Only width or
  orientation changes count as layout changes; background movement keeps its
  position while it adapts to the new height.
- Mobile sprites scaled above 100% no longer extend past the top of the screen.
  When the tallest would not fit, all mobile sprites shrink by the same factor,
  keeping relative heights. Solo and group chats use the same rule. Vertical
  offsets stay in pixels, so existing tuning is unchanged.
- Mobile sprites and gallery windows size to the visible screen area rather
  than the area behind browser toolbars.
- Gallery windows, the image viewer and the floating image button keep clear of
  notches and the home bar. Screens without them are unaffected.
- Library type tabs and gallery captions are at least 11px on phones, and stage
  lock buttons are wider on touch screens.

The transfer format is unchanged. No dependency upgrades or automation-default
changes. Notch and home-bar spacing was checked only in desktop browsers
emulating phones, not on a physical iPhone.
