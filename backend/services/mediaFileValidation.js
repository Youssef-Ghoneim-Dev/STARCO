const path = require("path");

const mediaByExtension = {
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".png": "image/png",
    ".gif": "image/gif",
    ".webp": "image/webp",
    ".heic": "image/heic",
    ".heif": "image/heif",
    ".mp3": "audio/mpeg",
    ".m4a": "audio/mp4",
    ".wav": "audio/wav",
    ".ogg": "audio/ogg",
    ".mp4": "video/mp4",
    ".webm": "video/webm",
    ".mov": "video/quicktime",
};

const startsWith = (buffer, values) => values.every((value, index) => buffer[index] === value);
const isIsoMedia = (buffer) => buffer.length >= 12 && buffer.subarray(4, 8).toString("ascii") === "ftyp";

const extensionFor = (fileName) => path.extname(String(fileName || "")).toLowerCase();
const expectedMediaMime = (fileName) => mediaByExtension[extensionFor(fileName)] || null;

const isDeclaredMediaAllowed = ({ fileName, mimeType }) => {
    const expected = expectedMediaMime(fileName);
    const actual = String(mimeType || "").toLowerCase();
    if (!expected) return false;
    // Browsers use a few equivalent MIME labels for the same container.
    if (expected === "audio/mp4") return actual === "audio/mp4" || actual === "audio/x-m4a";
    return actual === expected;
};

const hasMatchingMediaSignature = ({ fileName, header }) => {
    const extension = extensionFor(fileName);
    const bytes = Buffer.from(header || []);
    if (extension === ".jpg" || extension === ".jpeg") return startsWith(bytes, [0xff, 0xd8, 0xff]);
    if (extension === ".png") return startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    if (extension === ".gif") return bytes.subarray(0, 6).toString("ascii") === "GIF87a" || bytes.subarray(0, 6).toString("ascii") === "GIF89a";
    if (extension === ".webp") return bytes.subarray(0, 4).toString("ascii") === "RIFF" && bytes.subarray(8, 12).toString("ascii") === "WEBP";
    if (extension === ".heic" || extension === ".heif") return isIsoMedia(bytes);
    if (extension === ".mp3") return bytes.subarray(0, 3).toString("ascii") === "ID3" || (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0);
    if (extension === ".wav") return bytes.subarray(0, 4).toString("ascii") === "RIFF" && bytes.subarray(8, 12).toString("ascii") === "WAVE";
    if (extension === ".ogg") return bytes.subarray(0, 4).toString("ascii") === "OggS";
    if (extension === ".m4a" || extension === ".mp4" || extension === ".mov") return isIsoMedia(bytes);
    if (extension === ".webm") return startsWith(bytes, [0x1a, 0x45, 0xdf, 0xa3]);
    return false;
};

module.exports = { expectedMediaMime, isDeclaredMediaAllowed, hasMatchingMediaSignature };
