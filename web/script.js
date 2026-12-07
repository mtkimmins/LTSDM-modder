// A1800 WASM encoder (issue #14): built locally with
// `wasm-pack build --target web --dev` in web/a1800.
// pkg/ is a build output and is not committed (see .gitignore).
import init, { encode_pcm } from './a1800/pkg/a1800_wasm.js';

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
//      VARIABLES
/////////////////////////////////////////
let image_lock = false;
let frame_elements = [];


///////////////////////////////////////////
//      EVENT LISTENERS
///////////////////////////////////////////
//compiling
function compileLTSDM(){};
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