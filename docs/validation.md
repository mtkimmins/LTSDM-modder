# .BIN validation (issues #20, #21)

## Anatomy — Mike, 2026-12-06, tested by him

Pointer count is `2 + (12 * 2) = 26` pointers:

- 2 test pointers that never run — point both to Region 1 to save space.
- Then 12 audio files, each followed by its light table.
- Then 12 more test audios, also linkable all to Region 1.
- Region 1 sits right after Segment 1.
- Fill the remaining space after the 12 good regions with `0xFF`.

## Verified against golden files (LTSDM_hack)

- `data/official-cartridge-dumps/PokeyPuppyGS-F.bin` (official dump, 1,048,576 bytes)
- `data/confirmed-mvps/sine-test-mvp.bin` (confirmed MVP)
- `data/confirmed-mvps/compact-testing-base.bin` (confirmed MVP, one-region template)
- `data/custom-binary-templates/blank-audio.bin` (46 bytes), `blank-lights.bin` (6 bytes)

Findings, all checked byte-by-byte in Python against those files:

- Segment 1 is 108 bytes (`0x6C`): 4 magic bytes + 26 × 4-byte little-endian pointers.
- Magic byte 0 is `0x1A` in every official dump. Magic byte 2 is a cartridge/series ID (varies `0x0B`–`0x58` across official dumps, grouped by series); `0x0C` is from `sine-test-mvp.bin`. The first 4 bytes can be `00 00 00 00` and still function (Mike, tested — `compact-testing-base.bin` does exactly this).
- A region in the `.BIN` is the **full `.a18` file WITH its 6-byte header** (at `0x6C` in the golden files the `.a18` header is present, e.g. Pokey `ca 23 00 00 80 3e`, sine `28 00 00 00 80 3e`), followed by its light table.
- **Length-field convention:** in every official region the `.a18` size field is `frame_bytes + 2` (not `frame_bytes` exactly, as in standalone John-K `.a18` files), and the light table sits at `pointer + field + 4`, with zero gap before the next pointer (verified on all 132 official story regions across 11 dumps). The builder writes the field with the +2; the stored `frame.A1800` is not mutated.
- In `compact-testing-base.bin`, all 26 pointers are `0x6C`, then the `.a18` + light table, then `0xFF` fill to the end of the 1 MiB file.
- In `sine-test-mvp.bin`, pointers 14–25 all point to the last populated region (`0x573C`), and in Pokey pointers 14–25 are 12 more `.a18` files (test audios) — confirming the 2 + 12 + 12 = 26 structure. Pointers 0/1 in officials point to Segment 2 (two audio-only regions, no light tables, byte-identical across dumps); our builds point them at Region 1, which plays fine.

## Light tables — blank tables crash; generated long off-tables work

Light-table entry format, decoded from the official dumps (144 tables):
entries are `[duration][(opcode, value) × duration/4]`, durations seen
only {4, 8, 12, 16}; opcodes {0x80, 0x81, 0x82} are three brightness
channels (0–255), 0xf0 = all off, 0xf1 = end. Every official table
starts with `(4, [(0xf0, 0)])`, and a trailing `00` pad byte appears
exactly when the entry count is odd (144/144). Lights are anchored to
the end of the audio — their start time is retroactively calculated
from the audio end (John-K's finding, consistent with our tests).

Projector tests, 2026-12-06 to 2026-12-12 (Mike flashing test files):

- 12-region Ratadon with **blank 6-byte light tables** (`04 f0 00 04 f1 00`,
  start/stop only) **crashed halfway through Region 1**. The one-region
  version played perfectly — the `0xFF` runoff after Region 1 saves it.
- The +2 length-field convention alone did **not** fix the crash (same spot).
- Official Pokey audio with all 12 light tables blanked **crashed when the
  lights were due to start** — blank tables crash official audio too. The
  firmware reads past the end of a short table into the next region's bytes.
- Ratadon with real light tables copied from the Cricket cartridge played
  **perfectly, lights working** — audio, pointers, and layout were never
  the problem.
- A generated lights-off table at ~1 tick per audio frame played the full
  first slide, then flickered and **crashed at the transition** — table
  exhaustion at the region boundary.
- A generated lights-off table at **8 ticks per audio frame**
  (`ratadon-12region-genoff-long.bin`) played **perfectly** — no lights,
  no crashes, perfect audio and transitions. The same design with an
  82.5-second region (`rfm-long-genoff.bin`, RFM 4,124 frames as Region 1,
  Ratadon r1–r11 after it) also played **perfectly**.
- Discriminating tests (2026-12-12) pinned the rule down further. A
  **brightness-entry** table at ~1 tick per frame (`ratadon-genbright-1x.bin`,
  same entry count/ticks/sizes as the ~1× off-table, only the content
  different) played the full first slide — red light on about a second
  after the audio started, so channel `0x80` is red and one tick is
  roughly 15 ms (eyeball timing) — then flickered and **crashed at the
  transition**: content does not matter, table length does. Generated
  off-tables at **4 ticks per frame** (`ratadon-genoff-4x.bin`) and at
  **2 ticks per frame** (`ratadon-genoff-2x.bin`) both played **fine**,
  and 2 ticks per frame with the 82.5-second RFM region
  (`rfm-genoff-2x.bin`) also played **completely fine**. The exhaustion
  threshold for generated tables is therefore between 1 and 2 ticks per
  frame; 8× remains proven-safe, and 2× is chosen for capacity. The
  proportional rule is proven from 214 to 4,124 frames.

The builder therefore generates, per populated region, a lights-off
table at 2 ticks per audio frame:

- `n_off = ceil(2 × frames / 4)` entries of `04 f0 00` (off), then one
  `04 f1 00` end entry, then a `00` pad byte if the total entry count
  (`n_off + 1`) is odd. Table size = `3 × (n_off + 1) + (pad ? 1 : 0)`
  bytes — about 1.5 table bytes per 40 audio bytes, ~3.75% overhead.
  A really long slide needs its table scaled with it; that is what the
  proportional rule does.
- Real light shows are issue #22; until then the lights simply stay off.

## Validation of the #20 builder (`web/script.js`, `buildOneRegionBin`)

Historical — superseded by the #21 12-region builder below, which
generalises it (one region populated = all 26 pointers to Region 1).

Run in Node against the builder extracted from `web/script.js`:

- Output is exactly 1,048,576 bytes.
- All 26 pointers are `0x6C`.
- The `.a18` bytes at `0x6C` match the input byte-for-byte (tested with `blank-audio.bin` and `1s-sine.bin`, 2,006 bytes).
- Blank lights `04 f0 00 04 f1 00` sit immediately after the `.a18`.
- Everything after that is `0xFF`.
- Building with `blank-audio.bin` reproduces `compact-testing-base.bin` byte-for-byte **except 2 bytes**: offsets 0 and 2, the magic bytes (`1a 00 0c 00` vs `00 00 00 00`) — which Mike tested as functionally irrelevant.
- `buildOneRegionBin` returns `null` (and Compile Data logs an error and downloads nothing) when frame 1 has no encoded audio.
- Projector: the one-region Ratadon file built this way played perfectly (2026-12-06).

## Capacity and the #21 builder (`web/script.js`, `buildTwelveRegionBin`)

Capacity limits, recorded as part of finishing #21 (the issue asked for
the real numbers), recomputed with the generated light tables:

- The cartridge is 1,048,576 bytes total. Segment 1 takes 108 bytes, so
  1,048,468 bytes are left for audio + lights.
- There is **no fixed per-region cap** in this layout — regions are
  sequential, so only the total matters. Each audio frame costs about
  41.5 bytes all-in (40 audio + ~1.5 light table), plus a few fixed
  bytes per populated region (6-byte `.a18` header + end entry/pad).
  A single region could hold at most 25,264 frames, about 505 seconds
  of audio at 16 kbps. Across 12 regions the cartridge holds roughly
  8.4 minutes of audio with lights-off tables.
- Summary-panel totals on a successful compile: template 108 bytes,
  audio = sum of the `.a18` lengths, lights = sum of the generated
  light-table sizes, total = template + audio + lights. The remaining
  `0xFF` fill is not counted as data. The Total counter shows that data
  total; the 1,048,576-byte figure is the cartridge capacity, not the
  data total.

Ratadon test case (12 segmented files, `data/audio/ratadon/r1.a18`–`r12.a18`,
9,041 frames total):

- Audio 361,712 bytes, lights 13,608 bytes, template 108 bytes,
  total 375,428 bytes, `0xFF` fill 673,148 bytes.
- The builder output is **byte-for-byte identical** to
  `ratadon-genoff-2x.bin`, the file that played fine on the projector
  on 2026-12-12 (verified in Node, builder extracted from
  `web/script.js`). With only frame 1 populated, all 26 pointers are
  `0x6C` and the totals are template 108 + audio 8,566 + lights 324
  = 8,998 bytes.

Overflow behaviour (verified in Node, extracted builder):

- If template + audio + lights exceeds 1,048,576 bytes, the builder
  throws **before writing anything** — no truncated file is produced
  and nothing is downloaded. The Compile Data button shows the error
  in an alert and logs it.
- Test: frame 5 replaced with a 900,000-byte `.a18` gives a total of
  1,258,500 bytes, 209,924 bytes over capacity; the error names frame 6
  (43,750 bytes including its light table) as the first frame that
  pushes the running total over.
- Frames with no encoded audio yet keep their audio pointer on Region 1
  (never a dangling pointer, regions never renumbered).
- Empty build (no frames populated): totals 108 bytes, still a valid
  1,048,576-byte file.

## Still unverified

- The exact light-table exhaustion threshold for generated tables
  (between 1 and 2 ticks per frame; official tables survive at lower
  ratios, e.g. Pokey Region 1 at 0.9 ticks/frame, so entry structure
  likely matters too). 2 ticks per frame is proven across 214–4,124
  frames and is the rule; bisecting further is optional.
- Real light shows (#22): generating brightness entries correlated with
  playback, instead of the lights-off placeholder.
- The Python oracle `src/ltsdm_compiler.py` does **not** match this layout (12-entry pointer table, raw PCM at offset 48, no Segment 1) and must not be used as the reference for `.BIN` assembly; the golden files above are the reference.
