# vOffice — Product Glossary

Canonical terminology and product rules for the live application. Technical details live in
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md); visual/interaction rules in
[docs/DESIGN.md](docs/DESIGN.md). The brand is always **vOffice** (lowercase `v`, capital
`O`); the customizable in-world sprite is always **Character**.

## World

**Space** — The shared virtual world a deployment runs. One server process owns one Space and
one active Map; multi-map switching/portals are not supported.

**Map** — The compiled 2D floor plan shared by client and server: outer frame, rooms, doors,
walls, furniture collision solids, logical Regions, seats, spawn and route starts. The source
of truth is `maps/layout-v2.json`, compiled into `maps/office.json` and fixtures; server and
client validate against the same document.

**Map Editor** — Keeper-only lazy workspace behind `/editor` that edits the single active map
as a declarative LayoutSpec (rooms/doors/walls/bars, props, floors, logical Regions, spawns)
with undo/redo, diagnostics, walktest and server-validated publish. Published map revisions
hot-reload connected clients.

**Region** — A named, bounded logical membership area. Walled rooms form Regions 1:1; small
floor-plan seating pockets are wall-less `open` Regions with plain rectangular bounds, no
walls/doors/collision. Movement across a Region boundary updates the signboard and zone cue.

**Room** — Physical architecture: walls, doors and collision. The coffee shop is one large
physical Room marked as open floor; it does not itself form a Region, while eleven wall-less
Regions mark its seating pockets and office commons.

**Open floor** — Any walkable space outside all Regions. The server groups nearby avatars
there into proximity Floor groups for voice and Nearby chat.

**Pod** — A claimable small workroom (capacity 5). A member may claim at most one Home pod
exclusively. Pods can be locked; owners admit/revoke RAM-only guests, and visitors may knock
within a short radius of a locked door.

**Home pod decoration** — Live customization of a claimed Home pod's carpet, area rug, wall
art, desk items, and furniture. Only the current pod owner may edit or reset their pod's
decor; changes save live and persist separately from the shared Map. Decoration may cover a
doorway or block access; auto-walk/run falls back to a direct warp after 10 seconds when a
target is unreachable or the route is too slow. Owners can drag cards straight from the
catalog onto the pod or click to arm placement, choose across 170 everyday, seasonal and cozy
items (Everyday, Christmas, Halloween, CNY, Cozy; up to 8 wall items), and reposition the
base desk (`baseDeskPos`) and rotate it (`baseDeskFacing`, preserving its fixture ID for
bookings and carrying tabletop items with it) or hide/replace the base chair
(`hideBaseChair`).

**Focus booth** — A small enclosed non-claimable room (capacity 2) used for focused calls;
its id never matches `pod*`.

**Coffee shop** — The uncapped café wing joined to the office by one west connecting door.
Acting as open floor, it contains seating Regions such as Espresso Bar, Coffee Nook,
Communal North/South, Reading Nook and Coffee Lounge; its furniture collides and every seat
has a reachable stand point.

**Character** — The layered 2D pixel sprite worn by an avatar (gender-aware face/hair,
eyes, top, bottom, shoes, glasses, hat, including seasonal styles and `Winter`/`Spooky`/
`Lunar` presets). Four walk directions plus baked directional seated poses; runtime
recolouring caches per look. Look data stores as a compact `c3<base36>` token (with legacy `c2`/`c1` decode) in the avatar
`style` field; presets and catalog editing belong to the Character customizer.

**Character pack** — The baked runtime bundle of Character layer artwork, frame addressing,
anchors and base palette from which a Character look is composed; selectable options, names,
preset rules and style tokens live in the separate Character catalog.

**Avatar** — A Participant's presence in the world: position, facing, Character look,
availability, seated state and cosmetic hue.

**Auto-travel warp** — Fallback relocation used when an auto-walk/run target cannot be
reached (e.g. a pod doorway is covered by solid decor) or takes more than 10 seconds. The
destination must still be walkable and passes the same bounds, lock and moderation gates as
normal moves.

**Participant** — A connected account session occupying the Space.

**Seated state** — An optional seat id attached to move/presence frames while sitting. The
server validates the seat and nearby stand point; seats are passable, non-exclusive and
ephemeral (not persisted).

**Desk booking** — A scheduled reservation on a map desk in its own bookings table. It does
not lock or block navigation and never changes Home pod claims. Members manage bookings from
the Status dock; `.ics` export and cancellation are available.

**Virtual D-pad** — An opt-in touch-device analog stick for movement, hidden on fine pointers
and suppressed while typing/modal/chat/presenter surfaces are active.

**Hybrid SFU** — Optional LiveKit server sidecar used for large voice cohorts when explicitly
configured. The Rust Space remains policy authority and mints short-lived role-scoped grants;
microphone and screen share/audio are allowed, camera never is.

## Communication

**Proximity voice** — Voice scope follows conversation membership: inside a Region you are in
voice with everyone in that Region (gated by capacity and stage rules); on open floor the
server links proximate avatars into a Floor group. Microphones start join-muted.

**Listen-only stage** — In SFU-enabled deployments, large fixed rooms with more than ten
occupants promote speakers to a bounded stage (up to three) while listeners subscribe
without publishing. Listeners raise a hand to join a FIFO speaker queue. Without an SFU
there is no media distributor, so a large-room cohort over ten is partitioned into bounded
spatial huddles of at most ten; up to three speakers are not formed in that mode.

**Speaker queue** — Bounded waiting list for the listen-only stage; raise/cancel/yield
controls belong to the self-card voice panel.

**Screen share** — Broadcast of a presenter's display (optional tab/system audio) to their
current voice scope. Exactly one presenter per scope. Presets persist per device: Data
saver, Balanced (default), Sharp. Sharing starts in one click with a unified floating
presenter bar above the bottom dock, movement pinned by default (explicit unpin warns that
leaving voice scope ends the share), a larger live self-preview with an Enlarged preview
overlay (button, double-click, `P`, Escape/backdrop restore) and a Chat companion; viewers
open in the full-viewport Theater presenter stage.

**Presenter stage** — Viewer Theater and live mini tile for a remote share. Theater fills
the viewport with near-maximum fitted video, hides map chrome, and keeps thin auto-hiding
overlay controls (presenter/audience, Chat drawer, Pop out, Full screen, Map, zoom/pan) with
a one-time keyboard/chat hint; Chat opens as an overlay drawer above the share, closing with
Escape before Theater collapses. Map/Escape collapses into a docked live mini video tile.
Includes a watchers popover, Fit/zoom/pan (plus Ctrl/Cmd+wheel zoom), fullscreen and
viewer-only Picture-in-Picture. Escape unwinds nested overlays in order.

**Share request** — Permission handshake used when someone wants to take over while a
presenter is live: pending requests are bounded, the presenter approves/declines, and an
approved single-use grant transfers the share atomically on start.

**Media controls** — Microphone and screen share unlock only inside an active voice scope;
leaving that scope force-mutes the microphone and stops any share.

## Chat

**Here** — Ephemeral RAM-only session chat for the current Region, or **Nearby** for open-
floor proximity groups. Cleared when occupancy empties, on pod lock or server restart; late
joiners receive the in-memory buffer. Server history/search and persisted attachments do not
apply; images are bounded in RAM.

**Messages** — Persisted 1:1 and group conversations with bounded retention (30 days, newest
300 per thread, configurable global cap, 2048-byte text, stable-id dedupe), member-only
thread ACLs, cursor pagination, reactions, author edit/delete, search and persisted image
attachments.

**Group DM** — Stateless group conversation of up to eight explicit non-self recipients;
messages carry a client thread id and deduplicated member handles so replies target the same
group without a server-side registry.

**Whisper** — Private message from one Participant to one other. Online delivery reaches only
the live target; an offline account receives a bounded RAM inbox copy on next join
(≤25 per account, ≤500 globally, 24 h uptime TTL,
cleared on restart). Never persisted or logged.

**Mention** — `@handle` or exact display-name reference in an allowed channel; highlighted in
the ledger and flagged for unread/alert cues (respecting Do Not Disturb).

**Chat history** — Bounded persisted Messages threads only; Here/Nearby stay ephemeral.
Reactions, edits, deletes, search and attachments operate per channel rules; attachments are
magic-byte sniffed raster images limited to 1 MiB / 4096 px edge.

**Reply** — Quoted reference to an earlier note in the same thread.

**Poke** — Lightweight presence nudge to a visible avatar or profile card; wobbles the avatar
and plays a soft sound, opens no conversation. Suppressed by Do Not Disturb cues and timeout.

**Thread** — One persisted conversation key (`dm:<users>` or `group:<id>`) with its own
history and member ACLs.

**Typing indicator** — Throttled ephemeral notice shown while another member composes.

**Offline whisper inbox** — Bounded ephemeral per-account queue for direct/group notes sent
while offline (≤25 per account, ≤500 globally, 24 h TTL) delivered once on next join; RAM-only
by default (cleared on restart), or backed by a bounded-TTL Redis/Valkey list when
`VOFFICE_REDIS_URL` is configured. Never persisted to SQL.

## Presence and awareness

**Availability status** — Per-session state (online/away/busy) plus a short note published
via presence and shown on profile cards and the roster.

**Do Not Disturb** — Preference that silences ping/poke/notification audio and toasts while
still recording mentions/unread state.

**Speaking indicator** — Derived from local/remote audio levels with a short hold to avoid
flicker; shown in the roster, self-card and mini mode.

## Governance

**Keeper** — Highest role, bound to the account's admin flag seeded from environment or CLI.
Keepers manage co-moderators, invitations, map editing, force-unlock and account recovery
tools; they cannot sanction themselves.

**Co-moderator** — Durable keeper-appointed role stored in SQL, sharing kick/ban/unban and
moderation duties with keepers subject to rank rules. Does not manage invitations and loses
the role when banned or revoked.

**Member** — Regular invited account; may claim a Home pod, join DMs, book desks, attend
stage and participate in chat.

**Guest** — Lowest-rank synthetic account session minted by a Keeper-issued guest pass
(hashed, revocable, time-limited 1–24 h, optional use limit and Region geofence). Join-muted,
ephemeral Here chat only; no messages/attachments, member directory, or pod claims.

**Filing Cabinet** — Staff modal for moderation: People (roles/sanctions/reset links),
Banned (accounts), Invites (including guest passes). Ban and role rows are never broadcast to
non-staff.

**Server mute** — Staff sanction forcing microphone/share off and rejecting media publication
while text and reading remain available; account-keyed RAM state with expiry/unmute.

**End share** — Keeper/Co-moderator account action that stops an online presenter's active
screen share without muting their microphone or disconnecting them. Sent as the audited
`end_share` moderation action; the presenter gets an `ended` share event and a typed notice,
while viewers' stages tear down from normal presence updates. Offered from the avatar profile
menu only when the target is sharing and the viewer is staff.

**Communications timeout** — Timed sanction blocking chat, whispers, reactions, edits,
pokes, share requests, stage raises and media until expiry, while movement and reading stay
free.

**Room timeout** — Timed pod moderation action that ejects an occupant from a claimed pod and
blocks re-entry until expiry.

**Ban** — Revokes access for a durable account username across sessions; persisted, checked
on every inbound frame. A banned person may create a new account by invitation — banning is
operator discretion, not a global lock.

**Kick** — Disconnects the current session; the account can rejoin.

**Invitation code** — High-entropy operator token (`VOFFICE_INVITE`) required to create an
account. Rotating it closes signup for stale codes while existing sessions continue.

**Password reset** — Two tiers: keepers can mint a short-lived single-use reset link from
the Cabinet; optional webhook/SMTP delivery lets users request a link without disclosing
whether a username exists.

**Home pod** — The single claimed pod bound to an account. One per account, one owner per
pod; persists across restarts and follows display-name changes. Released on request or ban.

**Claim** — The persisted binding between a Home pod and an account username.

**Locked pod** — A persisted lock on a claimed pod; occupants already inside remain admitted
until they leave, new visitors must knock and be admitted as RAM guests.

**Knock** — Ephemeral request from a nearby visitor to a locked pod's online owner; rate
limited and answered in the owner's knock prompts.

**Pod guest** — RAM-only admission (≤16 per locked pod) that is cleared on unlock, release,
ban or restart.

## Product surfaces

**First-load page** — Branded facade and progress meter shown while required assets load,
followed by a session check. On success it hands off to the office without ever flashing the
lobby; on 401 it reveals the focused login lobby; on unavailable/boot failure it shows the
recoverable fallback dialog.

**Lobby** — Account sign-in, invitation-gated sign-up, forgot/reset password flows and app
version footer.

**Mini mode** — Small Document Picture-in-Picture window with a compact Region/occupancy
and voice/stage context bar, availability-aware presence tiles (initial avatars, status
dots and status lines), inline member actions (Poke, Whisper hand-off to the main chat,
mute-for-you), stage queue controls, and a bottom dock for mic, screen share,
availability/DND and counts-only unread flags; collapses to a privacy-first sharing card
while presenting. Auto-closes when the session ends or PiP exits.

**Media and zoom shortcuts** — `Alt+M` / `Alt+S` on Windows and Linux, `Cmd+M` / `Cmd+S` on
macOS, toggle the microphone and screen share in the office chrome and Mini mode (starting a
share still opens its privacy confirmation where required); `Alt+Plus` / `Alt+Minus` /
`Alt+0` (`Cmd` equivalents on macOS) zoom the office in/out and fit the map to the viewport.
Chord copy appears in button/dial tooltips and `aria-keyshortcuts`. Self-card, Conversation
Dock, zoom dial and Mini mode controls expose hover/focus tooltip copy describing their
action and current state.

**Presenter PiP** — Viewer-only Picture-in-Picture window for the remote presenter stream,
opened from the stage; survives hand-over and exits when the presenter stops or peer scope
breaks.

**Filing Cabinet** — Moderation and invitation management modal described above.
