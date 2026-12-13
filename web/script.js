// A1800 WASM encoder (issue #14): built locally with
// `wasm-pack build --target web --dev` in web/a1800.
// pkg/ is a build output and is not committed (see .gitignore).
import init, { encode_pcm } from './a1800/pkg/a1800.js';

// Start the WASM load once; each upload awaits this before encoding.
const wasmReady = init().catch((err) => {
    console.error('WASM failed to load', err);
    throw err;
});

//////////////////////////////////////////
//      CONSTANTS
//////////////////////////////////////////

//taskbar stuff
const topTaskbar = document.getElementById("top-taskbar");
const compileLTSDMButton = document.getElementById("compile-ltsdm-button");
const compileSVGButton = document.getElementById("compile-svg-button");
const compilePDFButton = document.getElementById("compile-pdf-button");

//data stuff
const dataContainer = document.getElementById("data-container");
const frame = document.getElementById("frame");

//audio stuff
const uploadAudioButton = document.getElementById("audio-upload-button");
const audioInput = document.getElementById("audio-input");

//image stuff

//summary bar stuff

//////////////////////////////////////////
//      TWELVE-REGION .BIN (issues #20, #21)
//////////////////////////////////////////
// .BIN anatomy — Mike, 2026-12-06, tested by him, and verified here
// against golden files in LTSDM_hack (PokeyPuppyGS-F.bin, an official
// cartridge dump; sine-test-mvp.bin and compact-testing-base.bin,
// confirmed MVPs):
// - Segment 1 = 4 magic bytes + 26 x 4-byte little-endian pointers
//   = 108 bytes (0x6C). Pointer count is 2 + (12 * 2) = 26:
//   2 test pointers that never run, 12 audio regions, 12 test audios.
// - Region 1 starts right after Segment 1, at offset 108 (0x6C).
//   Regions follow one after another, in frame order, each region
//   starting where the previous one ended.
// - A region in the .BIN is the FULL .a18 file WITH its 6-byte header
//   (at 0x6C in the golden files the .a18 header is present, e.g.
//   Pokey `ca 23 00 00 80 3e`, sine `28 00 00 00 80 3e`), followed by
//   a generated lights-off table (see buildLightsOffTable below).
//   The .a18 size field is written with the official convention,
//   frame_bytes + 2, so the light table lands at pointer + field + 4
//   (verified on all 132 official story regions). The stored
//   frame.A1800 itself is not mutated; the +2 is applied to the
//   bytes as written into the .BIN.
// - A blank 6-byte light table (start/stop codes only, the old
//   blank-lights.bin template) CRASHES the projector: the firmware
//   reads past the end of a short table into the next region's
//   bytes (projector tests 2026-12-06 to 2026-12-12 — blank tables
//   crashed Ratadon and official Pokey audio; a ~1-tick-per-frame
//   generated table crashed at the region transition, brightness
//   content or not; 2 ticks per frame played perfectly, including
//   an 82.5-second region — the threshold is between 1 and 2).
//   Every region therefore gets a generated
//   lights-off table proportional to its audio length.
// - Pointer table: indices 0-1 (test) point to Region 1, indices
//   2-13 point to the 12 audio regions in order, indices 14-25
//   (test) point to Region 1. A frame with no encoded audio yet has
//   its audio pointer set to Region 1 too — never a dangling pointer,
//   and regions are never renumbered to fill a gap.
// - Remaining space after the regions is filled with 0xFF, not 0x00.
// - compact-testing-base.bin proves the one-region template shape:
//   all 26 pointers = 0x6C, then .a18 + light table, then 0xFF fill.
//   The 12-region builder below generalises it: with only frame 1
//   populated all 26 pointers point to Region 1 (its light table is
//   the generated long off-table, not the blank pair).
// Magic bytes: first byte is 0x1A in every official dump; the third
// byte varies across official dumps (0x0B-0x58), 0x0C is from
// sine-test-mvp.bin, and 00 00 00 00 also functions (Mike, tested).
// Capacity (issue #21): the cartridge is 1,048,576 bytes total.
// Segment 1 takes 108 bytes, so 1,048,468 bytes are left for audio +
// lights. There is no fixed per-region cap in this layout — regions
// are sequential, so only the total matters. The generated light
// table costs about 1.5 bytes per audio frame against 40 bytes of
// audio (~3.75% overhead), plus a few fixed bytes per region, so
// each frame costs about 41.5 bytes all-in. A single region could
// hold at most 25,264 frames (about 505 seconds of audio at
// 16 kbps); across 12 regions, roughly 8.4 minutes. See
// docs/validation.md.
const CARTRIDGE_SIZE = 1048576;
const POINTER_COUNT = 26;
const SEGMENT_1_MAGIC = [0x1a, 0x00, 0x0c, 0x00];
const REGION_1_OFFSET = 0x6c; // 108 = 4 magic + 26 * 4 pointer bytes
const SEGMENT_1_SIZE = REGION_1_OFFSET; // Segment 1 is 108 bytes
const LIGHT_TICKS_PER_FRAME = 2; // projector-verified 2026-12-12

//////////////////////////////////////////
//      VARIABLES
/////////////////////////////////////////
let image_lock = false;
let frame_elements = [];


///////////////////////////////////////////
//      EVENT LISTENERS
///////////////////////////////////////////
//compiling
//VERIFIED (projector, 2026-12-12): generated lights-off table for
//one region, at 2 ticks per audio frame. Entry format decoded from
//the official dumps: entries are [duration][(opcode, value) x
//duration/4]; 0xf0 = all lights off, 0xf1 = end; a trailing 0x00
//pad byte appears when the entry count is odd (144/144 official
//tables). So the table is repeated [0x04, 0xf0, 0x00] off entries,
//then one [0x04, 0xf1, 0x00] end entry, then the pad if needed.
//A blank start/stop-only table crashes the projector (the firmware
//reads past the end of a short table), and so does a ~1-tick-per-
//frame table, brightness content or not. At 2 ticks per frame it
//played perfectly in the genoff-2x Ratadon test and the
//82.5-second rfm-genoff-2x test, transitions included (8 ticks per
//frame also works; 2 is chosen for capacity). Real light shows
//(#22) replace this
//placeholder later; until then lights simply stay off.
function audioFrameCount(a1800) {
    // .a18 = 6-byte header + 40-byte frames at 16 kbps.
    return Math.floor((a1800.length - 6) / 40);
}

function lightTableSize(a1800) {
    // n_off = ceil(2 * frames / 4) off entries at 3 bytes each,
    // + 3-byte end entry, + 1 pad byte when the entry count
    // (n_off + 1) is odd.
    const offEntries = Math.ceil(LIGHT_TICKS_PER_FRAME * audioFrameCount(a1800) / 4);
    const entryCount = offEntries + 1; // + the end entry
    return 3 * entryCount + (entryCount % 2 === 1 ? 1 : 0);
}

function buildLightsOffTable(a1800) {
    const frames = audioFrameCount(a1800);
    const offEntries = Math.ceil(LIGHT_TICKS_PER_FRAME * frames / 4);
    const entryCount = offEntries + 1; // + the end entry
    const table = new Uint8Array(lightTableSize(a1800));
    let pos = 0;
    for (let i = 0; i < offEntries; i++) {
        table[pos++] = 0x04;
        table[pos++] = 0xf0; // all lights off
        table[pos++] = 0x00;
    }
    table[pos++] = 0x04;
    table[pos++] = 0xf1; // end
    table[pos++] = 0x00;
    if (entryCount % 2 === 1) {
        table[pos++] = 0x00; // pad: odd entry count (official rule)
    }
    return table;
}

//VERIFIED (issue #21): totals for a 12-region .BIN, before anything
//is written. template = Segment 1 (108 bytes); audio = the sum of
//the .a18 lengths; lights = the sum of the generated light-table
//sizes; total is their sum. The remaining 0xFF fill is not counted
//as data, and the 1,048,576-byte cartridge size is the capacity,
//not the data total.
function computeBinTotals(frames) {
    const populated = frames.slice(0, 12).filter((frame) => frame && frame.A1800);
    const audioBytes = populated.reduce((sum, frame) => sum + frame.A1800.length, 0);
    const lightsBytes = populated.reduce((sum, frame) => sum + lightTableSize(frame.A1800), 0);
    const templateBytes = SEGMENT_1_SIZE;
    return {
        populatedCount: populated.length,
        audioBytes: audioBytes,
        lightsBytes: lightsBytes,
        templateBytes: templateBytes,
        totalBytes: templateBytes + audioBytes + lightsBytes
    };
}

//VERIFIED (issue #21; projector-verified 2026-12-12): build a
//12-region .BIN from frames 1-12. Returns { bin, totals }. Throws
//an Error on capacity overflow — never a truncated file. Frames
//with no encoded audio yet keep their audio pointer on Region 1
//(see the anatomy comment above). This generalises the #20
//one-region builder: with only frame 1 populated all 26 pointers
//point to Region 1. The Ratadon 12-region output of this builder
//is byte-for-byte the genoff-long file that played perfectly on
//the projector.
function buildTwelveRegionBin(frames) {
    const totals = computeBinTotals(frames);
    if (totals.totalBytes > CARTRIDGE_SIZE) {
        // Find the first frame that pushes the running total over the
        // cartridge size, so the error can name it.
        let running = SEGMENT_1_SIZE;
        let overflowFrame = null;
        let overflowFrameBytes = 0;
        for (let i = 0; i < 12; i++) {
            const frame = frames[i];
            if (!frame || !frame.A1800) {
                continue;
            }
            running += frame.A1800.length + lightTableSize(frame.A1800);
            if (running > CARTRIDGE_SIZE && overflowFrame === null) {
                overflowFrame = i + 1;
                overflowFrameBytes = frame.A1800.length + lightTableSize(frame.A1800);
            }
        }
        const overflow = totals.totalBytes - CARTRIDGE_SIZE;
        throw new Error(
            'Capacity overflow: the 12 regions need ' + totals.totalBytes +
            ' bytes (template ' + totals.templateBytes + ' + audio ' +
            totals.audioBytes + ' + lights ' + totals.lightsBytes +
            '), which is ' + overflow + ' bytes over the ' + CARTRIDGE_SIZE +
            '-byte cartridge. Frame ' + overflowFrame + ' (' +
            overflowFrameBytes + ' bytes) is the first frame that pushes ' +
            'it over. Shorten or remove audio and compile again — ' +
            'nothing was written or downloaded.'
        );
    }
    const bin = new Uint8Array(CARTRIDGE_SIZE);
    bin.fill(0xff); // remaining space is 0xFF, not 0x00
    const view = new DataView(bin.buffer);
    // Segment 1 magic numbers (4 bytes)
    SEGMENT_1_MAGIC.forEach((byte, i) => view.setUint8(i, byte));
    // Lay the regions out in frame order, starting at Region 1.
    const regionOffsets = [];
    let offset = REGION_1_OFFSET;
    for (let i = 0; i < 12; i++) {
        const frame = frames[i];
        if (frame && frame.A1800) {
            regionOffsets.push(offset);
            // The FULL .a18 WITH its 6-byte header, then the
            // generated lights-off table. The size field is written
            // as frame_bytes + 2 (official convention, so the light
            // table lands at pointer + field + 4); frame.A1800
            // itself is not mutated.
            bin.set(frame.A1800, offset);
            view.setUint32(offset, view.getUint32(offset, true) + 2, true);
            const lightTable = buildLightsOffTable(frame.A1800);
            bin.set(lightTable, offset + frame.A1800.length);
            offset += frame.A1800.length + lightTable.length;
        } else {
            // No audio in this frame yet: point at Region 1, do not
            // renumber the regions after it.
            regionOffsets.push(REGION_1_OFFSET);
        }
    }
    // Pointer table: 26 little-endian pointers. 0-1 test -> Region 1,
    // 2-13 the 12 audio regions in order, 14-25 test -> Region 1.
    for (let i = 0; i < POINTER_COUNT; i++) {
        let target;
        if (i < 2 || i >= 14) {
            target = REGION_1_OFFSET;
        } else {
            target = regionOffsets[i - 2];
        }
        view.setUint32(4 + i * 4, target, true);
    }
    return { bin: bin, totals: totals };
}

//VERIFIED (issue #21): show the summary-panel totals for the .BIN
//that was just compiled. The Total counter shows the data total
//(template + audio + lights); the 1,048,576-byte figure is the
//cartridge capacity, not the data total.
function updateSummaryTotals(totals) {
    const setCounter = (id, bytes) => {
        const counter = document.getElementById(id);
        if (counter && counter.children[1]) {
            counter.children[1].textContent = bytes + ' Bytes';
        }
    };
    setCounter('template-data-counter', totals.templateBytes);
    setCounter('audio-data-counter', totals.audioBytes);
    setCounter('light-data-counter', totals.lightsBytes);
    setCounter('total-data-counter', totals.totalBytes);
}

//VERIFIED (issue #21): a capacity error must be visible, never a
//silent truncation and never a half-written download.
function showCompileError(message) {
    console.error('Compile Data: ' + message);
    alert('Compile Data failed.\n\n' + message);
}

function compileLTSDM() {
    const frame1 = frame_elements[0];
    if (!frame1 || !frame1.A1800) {
        console.error('Compile Data: frame 1 has no encoded audio yet — upload a WAV to frame 1 first.');
        return;
    }
    let result;
    try {
        result = buildTwelveRegionBin(frame_elements);
    } catch (err) {
        showCompileError(err.message);
        return;
    }
    updateSummaryTotals(result.totals);
    const blob = new Blob([result.bin], { type: 'application/octet-stream' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    const nameEl = frame1.querySelector('.file-name');
    const baseName = nameEl && nameEl.textContent !== '---.audio'
        ? nameEl.textContent.replace(/\.wav$/i, '')
        : 'region1';
    link.download = baseName + '.bin';
    link.click();
    URL.revokeObjectURL(url);
    console.log('Compiled 12-region .BIN:', result.bin.length, 'bytes',
        '(template ' + result.totals.templateBytes + ' + audio ' +
        result.totals.audioBytes + ' + lights ' + result.totals.lightsBytes +
        ' = ' + result.totals.totalBytes + ' data bytes, ' +
        result.totals.populatedCount + ' of 12 regions populated)');
};
function compileSVG(){};
function compilePDF(){};
function compileFull(){};
function setCompileLocation(){};

//adding and managing audio files
function uploadAudio(){};
function processAudio(){};

function resetAudio(){};

function playAudio(){};
function resumeAudio(){};
function stopAudio(){};

//managing light data
function selectLightInterval(){};
function moveLightIndicator(){};

function dragProgressBar(){};

function cutAudioSegment(){};
function jumpTime(){};
function assignLightColour(){};

//managing image data
function uploadImage(){};
function toggleImageEdits(){
    image_lock = !image_lock;
};


///////////////////////////////////////////
//      CREATION
///////////////////////////////////////////
//VERIFIED
function generateFrameElements() {
    if (frame_elements.length == 0) {
        frame_elements.push(frame);
    };
    while (frame_elements.length < 12) {
        // Clone the frame element and append it to the array
        let nextFrame = frame.cloneNode(true);
        nextFrame.id = "frame" + (frame_elements.length + 1);
        nextFrame.querySelector(".frame-number").textContent = frame_elements.length + 1;
        frame_elements.push(nextFrame);
    }
    console.log("Generated frame elements:", frame_elements);
}
//VERIFIED
function addFrameElements() {
    //check what frames are already children of the data container
    for (let i = 0; i < frame_elements.length; i++) {
        if (!dataContainer.contains(frame_elements[i])) {
            dataContainer.appendChild(frame_elements[i]);
        }
    }
};

function initializeLTSDMElements() {};

////////////////////////////////////////////
//      RUNTIME
////////////////////////////////////////////
//Populate the frame elements
generateFrameElements();
addFrameElements();

//Compile Data to .LTSDM (issues #20, #21): 12-region .BIN from frames 1-12.
compileLTSDMButton.addEventListener("click", compileLTSDM);

//Initialize the AudioContext
let audioContext = new AudioContext({ sampleRate: 16000 });

//list of frames
frame_elements.forEach((frame) => {
    let uploadButton = frame.querySelector(".audio-upload-button");
    let audioInput = frame.querySelector(".audio-input");
    let fileName = frame.querySelector(".file-name");
    let format = frame.querySelector(".format");
    let ogSize = frame.querySelector(".og-size");
    let length = frame.querySelector(".length");
    
    // trigger the upload input when the button is clicked
    uploadButton.addEventListener("click", () => {
        audioInput.click();
    });

    // display the selected file name when a file is chosen
    audioInput.addEventListener("change", async () => {
        if (audioInput.files.length > 0) {
            //populates the name, format, and size
            fileName.textContent = audioInput.files[0].name;
            format.textContent = audioInput.files[0].name.split('.').pop().toUpperCase();
            ogSize.textContent = audioInput.files[0].size;
            
            //processes the upload to std-WAV PCM
            //get the initial array buffer
            let arrayBuffer = await audioInput.files[0].arrayBuffer();
            //decode the audio data
            let audioBuffer = await audioContext.decodeAudioData(arrayBuffer);
            //mix to mono if necessary
            let monoBuffer = audioBuffer;
            if (audioBuffer.numberOfChannels > 1) {
                monoBuffer = audioContext.createBuffer(1, audioBuffer.length, audioBuffer.sampleRate);
                const monoData = monoBuffer.getChannelData(0);
                const channelData = [];
                for (let c = 0; c < audioBuffer.numberOfChannels; c++) {
                    channelData.push(audioBuffer.getChannelData(c));
                }
                for (let i = 0; i < audioBuffer.length; i++) {
                    let sum = 0;
                    for (let c = 0; c < channelData.length; c++) {
                        sum += channelData[c][i];
                    }
                    monoData[i] = sum / channelData.length;
                }
            }
            //turn monoBuffer into 16-bit signed integer PCM data
            const samples = monoBuffer.getChannelData(0);
            const sampleRate = monoBuffer.sampleRate;
            const dataSize = samples.length * 2; // 2 bytes per sample for 16-bit audio
            const buffer = new ArrayBuffer(44 + dataSize);
            const view = new DataView(buffer);
            
            function writeString(offset, string) {
                for (let i = 0; i < string.length; i++) {
                    view.setUint8(offset + i, string.charCodeAt(i));
                }
            }
            
            // Write WAV header
            writeString(0, 'RIFF');
            view.setUint32(4, 36 + dataSize, true);
            writeString(8, 'WAVE');
            writeString(12, 'fmt ');
            view.setUint32(16, 16, true);
            view.setUint16(20, 1, true);
            view.setUint16(22, 1, true);
            view.setUint32(24, sampleRate, true);
            view.setUint32(28, sampleRate * 2, true);
            view.setUint16(32, 2, true);
            view.setUint16(34, 16, true);
            writeString(36, 'data');
            view.setUint32(40, dataSize, true);                       

            for (let i = 0; i < samples.length; i++) {
                const s = Math.max(-1, Math.min(1, samples[i]));
                view.setInt16(44 + i * 2, Math.round(s * 32767), true);
            }

            //stashes the std-wav PCM for later
            //Please copy this before you manipulate it
            frame.ArrayBuffer = buffer;

            //show the std-PCM size for this frame
            const stdPcmSize = frame.querySelector(".std-pcm-size");
            if (stdPcmSize) {
                stdPcmSize.textContent = buffer.byteLength;
            }

            //chain to A1800 (issue #14): strip the 44-byte WAV header,
            //encode the 16-bit PCM samples, store the .a18 and download it.
            //A failure here must not break the upload / std-WAV path above.
            try {
                await wasmReady;
                const pcm = new Int16Array(buffer.slice(44));
                const a18 = encode_pcm(pcm);
                frame.A1800 = a18;
                const a1800Size = frame.querySelector(".a1800-size");
                if (a1800Size) {
                    a1800Size.textContent = a18.length;
                }
                const a18Blob = new Blob([a18], { type: 'application/octet-stream' });
                const a18Url = URL.createObjectURL(a18Blob);
                const a18Link = document.createElement('a');
                a18Link.href = a18Url;
                a18Link.download = audioInput.files[0].name.replace(/\.wav$/i, '.a18');
                a18Link.click();
                URL.revokeObjectURL(a18Url);
            } catch (err) {
                console.error('A1800 encode failed for frame ' + frame.id, err);
                const a1800Size = frame.querySelector(".a1800-size");
                if (a1800Size) {
                    a1800Size.textContent = 'Failed';
                }
            }

            // Needed for getting the LENGTH
            let audioElement = document.createElement("audio");
            audioElement.src = URL.createObjectURL(audioInput.files[0]);
            audioElement.addEventListener("loadedmetadata", () => {
                let duration = audioElement.duration;
                let durationMinutes = Math.floor(duration/60);
                let durationSeconds = Math.floor(duration % 60);
                let durationFormatted = durationMinutes.toString().padStart(2, '0') + ":" + durationSeconds.toString().padStart(2, '0');
                length.textContent = durationFormatted;
                audioElement.remove(); // Clean up the audio element after getting the duration
            });
        }
        /*
        console.log("ArrayBuffer for frame " + frame.id + ":", frame.ArrayBuffer);
        let copyBuffer = frame.ArrayBuffer.slice(0); // Create a copy of the ArrayBuffer
        let copyAudioBuffer = await audioContext.decodeAudioData(copyBuffer);
        let audioSource = audioContext.createBufferSource();
        audioSource.buffer = copyAudioBuffer;
        audioSource.connect(audioContext.destination);
        audioSource.start();
        */
    });
});