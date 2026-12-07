# .BIN validation (issue #20)

## Anatomy — Mike, 2026-12-06, tested by him

Pointer count is `2 + (12 * 2) = 26` pointers:

- 2 test pointers that never run — point both to Region 1 to save space.
- Then 12 audio files (+ light tables; blank lights are just the start/stop codes).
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
- Magic byte 0 is `0x1A` in every official dump. Magic byte 2 varies across official dumps (`0x0B`–`0x58`); `0x0C` is from `sine-test-mvp.bin`. The first 4 bytes can be `00 00 00 00` and still function (Mike, tested — `compact-testing-base.bin` does exactly this).
- A region in the `.BIN` is the **full `.a18` file WITH its 6-byte header** (at `0x6C` in the golden files the `.a18` header is present, e.g. Pokey `ca 23 00 00 80 3e`, sine `28 00 00 00 80 3e`), followed by a 6-byte blank light table `04 f0 00 04 f1 00` (`blank-lights.bin`).
- In `compact-testing-base.bin`, all 26 pointers are `0x6C`, then the `.a18` + blank lights, then `0xFF` fill to the end of the 1 MiB file.
- In `sine-test-mvp.bin`, pointers 14–25 all point to the last populated region (`0x573C`), and in Pokey pointers 14–25 are 12 more `.a18` files (test audios) — confirming the 2 + 12 + 12 = 26 structure.

## Validation of the #20 builder (`web/script.js`, `buildOneRegionBin`)

Run in Node against the builder extracted from `web/script.js`:

- Output is exactly 1,048,576 bytes.
- All 26 pointers are `0x6C`.
- The `.a18` bytes at `0x6C` match the input byte-for-byte (tested with `blank-audio.bin` and `1s-sine.bin`, 2,006 bytes).
- Blank lights `04 f0 00 04 f1 00` sit immediately after the `.a18`.
- Everything after that is `0xFF`.
- Building with `blank-audio.bin` reproduces `compact-testing-base.bin` byte-for-byte **except 2 bytes**: offsets 0 and 2, the magic bytes (`1a 00 0c 00` vs `00 00 00 00`) — which Mike tested as functionally irrelevant.
- `buildOneRegionBin` returns `null` (and Compile Data logs an error and downloads nothing) when frame 1 has no encoded audio.

## Capacity and the #21 builder (`web/script.js`, `buildTwelveRegionBin`)

Capacity limits, recorded as part of finishing #21 (the issue asked for
the real numbers):

- The cartridge is 1,048,576 bytes total. Segment 1 takes 108 bytes, so
  1,048,468 bytes are left for audio + lights.
- There is **no fixed per-region cap** in this layout — regions are
  sequential, so only the total matters. A single region could hold at
  most 1,048,462 bytes of `.a18` plus its 6-byte light table, which is
  about 524 seconds of audio at 16 kbps (1,048,462 / 40 bytes per frame
  = 26,211 frames × 20 ms).
- Summary-panel totals on a successful compile: template 108 bytes,
  audio = sum of the `.a18` lengths, lights = 6 bytes per populated
  region, total = template + audio + lights. The remaining `0xFF` fill
  is not counted as data. The Total counter shows that data total; the
  1,048,576-byte figure is the cartridge capacity, not the data total.

Ratadon test case (12 segmented files, `data/audio/ratadon/r1.a18`–`r12.a18`):

- Audio 361,712 bytes, lights 72 bytes, template 108 bytes,
  total 361,892 bytes, `0xFF` fill 686,684 bytes.
- The builder output is byte-for-byte identical to the `ratadon.ltsdm`
  emailed to Mike on 2026-12-06 (same layout, built locally from the
  same files). With only frame 1 populated it is byte-for-byte
  identical to the emailed `ratadon-region1.bin` — the #20 one-region
  template is the 12-region builder with one region populated.

Overflow behaviour (verified in Node, extracted builder):

- If template + audio + lights exceeds 1,048,576 bytes, the builder
  throws **before writing anything** — no truncated file is produced
  and nothing is downloaded. The Compile Data button shows the error
  in an alert and logs it.
- Test: frame 5 replaced with a 900,000-byte `.a18` gives a total of
  1,213,046 bytes, 164,470 bytes over capacity; the error names frame 7
  (37,692 bytes) as the first frame that pushes the running total over,
  which is correct — frame 5 alone (running total 980,298 bytes) does
  not overflow, frame 6 takes it to 1,022,470, and frame 7 to 1,060,162.
- Frames with no encoded audio yet keep their audio pointer on Region 1
  (never a dangling pointer, regions never renumbered).

## Still unverified

- The meaning of magic byte 2 (varies `0x0B`–`0x58` across official dumps) is unknown; `0x0C` from `sine-test-mvp.bin` is used as the default.
- A one-region `.BIN` built by this code has not yet been flashed / played on the projector — that is the real-world check for #20's done-when, to be done by Mike with a known WAV (Ratadon Region 1: expect the `.a18` bytes in the `.BIN` to match the pre-encoded `.a18`).
- A 12-region `.BIN` built by this code has not yet been flashed / played on the projector either — the same real-world check applies to #21, with the Ratadon 12-region file.
- The Python oracle `src/ltsdm_compiler.py` does **not** match this layout (12-entry pointer table, raw PCM at offset 48, no Segment 1) and must not be used as the reference for `.BIN` assembly; the golden files above are the reference.
