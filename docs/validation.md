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

## Still unverified

- The meaning of magic byte 2 (varies `0x0B`–`0x58` across official dumps) is unknown; `0x0C` from `sine-test-mvp.bin` is used as the default.
- A one-region `.BIN` built by this code has not yet been flashed / played on the projector — that is the real-world check for #20's done-when, to be done by Mike with a known WAV (Ratadon Region 1: expect the `.a18` bytes in the `.BIN` to match the pre-encoded `.a18`).
- The Python oracle `src/ltsdm_compiler.py` does **not** match this layout (12-entry pointer table, raw PCM at offset 48, no Segment 1) and must not be used as the reference for `.BIN` assembly; the golden files above are the reference.
