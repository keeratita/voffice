# Design

vOffice is a warm, lit interior rather than a generic dashboard. A hard-pixel office map and
Espresso Café wing sit at the centre of the screen; Liquid Glass HUD chrome hugs the corners
and stays out of the way of the world. The interface prioritises clarity, calm, and legible
state over decorative noise.

## Visual direction

- **World** — Warm Architect Studio + Espresso Café. Oak office floors, travertine café
  terrazzo, limewash walls with 3/4 perspective faces, stepped contact shadows, plants,
  warm lights and late-evening windows. Furniture is voxel-inspired pixel art drawn to scale
  beside 56 px-tall Characters.
- **Pixel rules** — nearest-neighbour integer scaling, hard edges, zero partial alpha on baked
  runtime art, audited palette of at most 256 opaque colours per image. HD masters under
  `art/masters/` are build-time sources and never loaded in the browser.
- **Chrome** — Liquid Glass HUD and dialogs: translucent glass surfaces, restrained borders
  and spatial depth, over the fixed pixel world. HUD and dialog copy uses the system UI stack;
  self-hosted **Doto** carries the wordmark and display accents, **Bitcount Prop Single** powers
  the lobby and editorial surfaces, and **Chakra Petch** supplies Thai glyphs.
- **Colour** — warm parchment/brass/sage map-art anchors paired with sage/celadon and
  slate-blue office ramps, terracotta and ochre café ramps. The runtime HUD uses the unified
  Liquid Glass surface/accent tokens (`--g-*` in `client/src/liquid-glass.css`), shared by the
  Filing Cabinet, pod decorator and drafting editor; the lobby keeps the paper-and-brass
  editorial palette. Palette tokens live in `client/src/map/stack/palette.ts`.

## Screens

- **First-load page** — pixel façade with window lights and a progress meter tracking the
  required map/fixtures, world tile and Character loading stages, followed by a session
  check. No login form is rendered while the page is showing.
- **Lobby** — centred wordmark, dusk map backdrop, drifting motes, focused login/sign-up
  forms with inline validation and the app version. Invitation code is required to create an
  account; password reset flows live in the same card.
- **Office** — the interactive map at 1× detail zoom by default; zoom ladder runs from an
  overview fit through 2×–4×. A top-centre Region sign shows the current area and occupancy,
  map controls include zoom and recentre-to-Character, and a floating viewer-only panel sits
  at the bottom for the Character customizer and chat ledger.
- **Filing Cabinet** — staff modal with People, Banned and Invites tabs, role-sanction chips
  and guarded moderation actions.
- **Home pod decorator** — lazy-loaded right-hand folio rail (bottom sheet on compact
  viewports) for claimed pods: Room, Floor, Wall and Desk tabs, theme filter chips (All,
  Everyday, Christmas, Halloween, CNY, Cozy), drag-to-pod or click-to-arm placement, and an
  anchored object popover with style, color, rotation and Reset position controls.
- **Map Editor** — Keeper-only lazy workspace for the active map: palette-locked editing,
  validate/publish, diagnostics and walktest.
- **Mini mode** — compact Document Picture-in-Picture presence and voice panel: slim brand
  header with Region/occupancy and a voice/stage state chip, two-line availability presence
  tiles (initial avatar, status dot, name and status), inline tile member actions (Poke,
  Whisper hand-off, mute-for-you), stage queue controls and a single-row bottom dock for
  mic, screen share, availability/DND and counts-only unread flags. Collapses to a private
  sharing card showing `Sharing · N watching`, a privacy note and Stop while presenting.
- **Media and zoom shortcuts, tooltips** — `Alt+M`/`Alt+S` on Windows and Linux,
  `Cmd+M`/`Cmd+S` on macOS, toggle the microphone and screen share from the office chrome
  and Mini mode (sharing opens the privacy confirmation where required); `Alt+Plus`/
  `Alt+Minus`/`Alt+0` (`Cmd` equivalents on macOS) zoom the office in/out and fit the map
  to the viewport. Chord copy appears in tooltips and `aria-keyshortcuts` (the zoom dial
  shows it in its own tooltips). Self-card, Conversation Dock, zoom dial and Mini mode
  controls expose hover/focus tooltip copy describing their action and state.

## Domain vocabulary

Product terms are defined in [CONTEXT.md](../CONTEXT.md). Key distinctions:

- a **Room** is physical geometry; a **Region** is logical membership (walled rooms plus
  wall-less open seating areas);
- the **Character** is the in-world visual sprite, worn by a **Participant/Avatar**;
- **Here** chat is ephemeral (Region + open-floor Nearby); **Messages** contains direct and
  group conversations with bounded persisted history.

## UX flows

1. **First load → session → office** — loading stages complete, `/me` resolves, then accepted
   sessions enter the office directly; 401 opens the focused login lobby; unavailable checks
   or boot failures show the recoverable fallback. Sign-out returns to the lobby without
   replaying the loading page.
2. **Navigate** — WASD/arrow keys or click-to-walk follow routed paths; Shift runs. Crossing a
   Region updates the sign and announces the change once. Sliding doors open visually near a
   Character; seats are clickable/auto-sit and sync seated state to peers.
3. **Presence, voice, stage** — the self-card shows availability, status, voice roster and
   controls. Microphones are join-muted; push-to-talk and audio preferences are device-local.
   SFU-enabled large fixed rooms use a listen-only stage with a raise-hand speaker queue;
   mesh-only deployments keep large-room cohorts in bounded spatial huddles instead.
4. **Chat** — a contextual ledger switches between **Here** (current Region or Nearby on
   open floor) and **Messages** (direct and group conversations), plus **Whispers** via a
   colleague directory. Reactions, edits, deletes, reply quotes, mentions, search and image
   attachments are supported with per-channel retention rules.
5. **Screen sharing** — 1-click sharing with presets (Data saver, Balanced, Sharp), one
   presenter per scope, request/hand-over flow, and a unified floating presenter bar above
   the dock. Movement is pinned by default while sharing with an explicit unpin warning; the
   presenter keeps a larger live self-preview with an Enlarged preview overlay (button,
   double-click, `P`, Escape/backdrop restore), a Chat companion, and switch/stop controls.
   Viewers enter a full-viewport Theater stage whose 16:9 content fits near maximum with
   map chrome hidden and thin auto-hiding overlay controls; Chat opens as an overlay drawer
   above the share, and Map/Escape collapses to the docked live mini video tile (plus
   zoom/pan, fullscreen and Picture-in-Picture).
6. **Pods and moderation** — claim one Home pod, lock/knock/admit/revoke guests, decorate it
   live (drag catalog cards straight onto floor, wall or desk surfaces, filter seasonal/cozy
   packs, and move the base desk or hide/replace the base chair; if decor blocks access or
   an auto-walk route exceeds 10 seconds, the Character warps to the destination), and use
   room moderation from the owner drawer; staff use the Filing
   Cabinet for roles, invites, bans, mutes, communication timeouts and room timeouts.
7. **Failure and recovery** — reconnect state, offline chat pause, explicit retry of failed
   sends, non-blocking placeholders for lazy assets, and typed refusal toasts. Control focus
   stays recoverable and inputs are never trapped by the canvas.

## Motion and accessibility

- Motion tokens live in `client/src/app.css` and `client/src/interaction.ts`; interaction is
  CSS transform/opacity based, non-blocking and collapses to instant/static under
  `prefers-reduced-motion`. Ambient animation (fountains, doors, pets, decorations) freezes
  under reduced motion.
- All controls are real DOM elements with visible focus, keyboard parity, focus trapping for
  modals and roving tab focus in tablists. Interactive targets meet at least 24×24 CSS px
  in dense desktop chrome and 44×44 CSS px on coarse-pointer share/Theater and chat controls.
- The Theater overlay crops no shared content (`object-fit: contain`), hides map chrome from
  layout and assistive technology while maximized, and its thin chrome auto-fades after idle
  without trapping focus; Chat opens as an overlay drawer above the Theater and unwinds first
  on Escape. The presenter's larger preview/Enlarged overlay keeps the same muted video node and
  stream across all size states.
- State is never conveyed by colour alone; live regions announce Region changes, connection
  state, loading progress, chat alerts and presenter events. Phone portrait and landscape
  layouts keep primary actions reachable with touch-safe spacing.
- The canvas does not intercept typing in focused inputs and suppresses the browser context
  menu app-wide; text selection is restricted to chat text and editable fields.
