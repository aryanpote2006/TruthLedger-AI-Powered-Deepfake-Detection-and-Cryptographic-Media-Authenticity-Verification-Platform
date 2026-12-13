import fs from "fs";
import path from "path";
import { MediaModality } from "@prisma/client";

export interface MagicSignatureResult {
  valid: boolean;
  detectedMime: string;
  modality?: MediaModality;
  extensionMismatch: boolean;
  decoderSupported?: boolean;
  reason?: string;
}

export async function detectMagicSignature(
  filePath: string,
  claimedFilename?: string
): Promise<MagicSignatureResult> {
  const fh = await fs.promises.open(filePath, "r");
  try {
    const buf = Buffer.alloc(128);
    const { bytesRead } = await fh.read(buf, 0, 128, 0);
    if (bytesRead < 12) {
      return {
        valid: false,
        detectedMime: "application/octet-stream",
        extensionMismatch: false,
        reason: "File is too small to contain valid media headers",
      };
    }

    const header = buf.subarray(0, bytesRead);
    const ext = path.extname(claimedFilename || filePath).toLowerCase().replace(".", "");

    // JPEG: FF D8 FF
    if (header[0] === 0xff && header[1] === 0xd8 && header[2] === 0xff) {
      return {
        valid: true,
        detectedMime: "image/jpeg",
        modality: MediaModality.IMAGE,
        extensionMismatch: !["", "jpg", "jpeg", "jfif"].includes(ext),
        decoderSupported: true,
      };
    }

    // PNG: 89 50 4E 47 0D 0A 1A 0A
    if (
      header.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
    ) {
      return {
        valid: true,
        detectedMime: "image/png",
        modality: MediaModality.IMAGE,
        extensionMismatch: !["", "png"].includes(ext),
        decoderSupported: true,
      };
    }

    // TIFF: II*\0 or MM\0*
    if (
      (header[0] === 0x49 && header[1] === 0x49 && header[2] === 0x2a && header[3] === 0x00) ||
      (header[0] === 0x4d && header[1] === 0x4d && header[2] === 0x00 && header[3] === 0x2a)
    ) {
      return {
        valid: true,
        detectedMime: "image/tiff",
        modality: MediaModality.IMAGE,
        extensionMismatch: !["", "tif", "tiff"].includes(ext),
        decoderSupported: true,
      };
    }

    // BMP: 'BM' + valid Windows/OS2 DIB header size at offset 14
    if (header[0] === 0x42 && header[1] === 0x4d && bytesRead >= 18) {
      const dibSize = header.readUInt32LE(14);
      if ([12, 40, 52, 56, 108, 124].includes(dibSize)) {
        return {
          valid: true,
          detectedMime: "image/bmp",
          modality: MediaModality.IMAGE,
          extensionMismatch: !["", "bmp"].includes(ext),
          decoderSupported: true,
        };
      }
    }

    // RIFF containers: WEBP, WAVE, AVI
    if (header.subarray(0, 4).toString("ascii") === "RIFF") {
      const riffType = header.subarray(8, 12).toString("ascii");
      if (riffType === "WEBP") {
        return {
          valid: true,
          detectedMime: "image/webp",
          modality: MediaModality.IMAGE,
          extensionMismatch: !["", "webp"].includes(ext),
          decoderSupported: true,
        };
      }
      if (riffType === "WAVE") {
        return {
          valid: true,
          detectedMime: "audio/wav",
          modality: MediaModality.AUDIO,
          extensionMismatch: !["", "wav", "wave"].includes(ext),
          decoderSupported: true,
        };
      }
      if (riffType === "AVI ") {
        return {
          valid: true,
          detectedMime: "video/x-msvideo",
          modality: MediaModality.VIDEO,
          extensionMismatch: !["", "avi"].includes(ext),
          decoderSupported: true,
        };
      }
    }

    // FLAC: fLaC
    if (header.subarray(0, 4).toString("ascii") === "fLaC") {
      return {
        valid: true,
        detectedMime: "audio/flac",
        modality: MediaModality.AUDIO,
        extensionMismatch: !["", "flac"].includes(ext),
        decoderSupported: true,
      };
    }

    // OGG / OPUS: OggS
    if (header.subarray(0, 4).toString("ascii") === "OggS") {
      if (header.includes(Buffer.from("OpusHead"))) {
        return {
          valid: true,
          detectedMime: "audio/opus",
          modality: MediaModality.AUDIO,
          extensionMismatch: !["", "opus", "ogg"].includes(ext),
          decoderSupported: true,
        };
      }
      return {
        valid: true,
        detectedMime: "audio/ogg",
        modality: MediaModality.AUDIO,
        extensionMismatch: !["", "ogg", "oga", "ogx"].includes(ext),
        decoderSupported: true,
      };
    }

    // MP3 (ID3 or MPEG layer != 00) vs AAC ADTS (layer == 00)
    if (header.subarray(0, 3).toString("ascii") === "ID3") {
      return {
        valid: true,
        detectedMime: "audio/mpeg",
        modality: MediaModality.AUDIO,
        extensionMismatch: !["", "mp3"].includes(ext),
        decoderSupported: true,
      };
    }
    if (header[0] === 0xff && (header[1] & 0xe0) === 0xe0) {
      if ((header[1] & 0xf6) === 0xf0) {
        return {
          valid: true,
          detectedMime: "audio/aac",
          modality: MediaModality.AUDIO,
          extensionMismatch: !["", "aac", "adts"].includes(ext),
          decoderSupported: true,
        };
      }
      if ((header[1] & 0x06) !== 0) {
        return {
          valid: true,
          detectedMime: "audio/mpeg",
          modality: MediaModality.AUDIO,
          extensionMismatch: !["", "mp3"].includes(ext),
          decoderSupported: true,
        };
      }
    }

    // EBML: Matroska / WebM
    if (header[0] === 0x1a && header[1] === 0x45 && header[2] === 0xdf && header[3] === 0xa3) {
      const isWebm = header.toString("latin1").toLowerCase().includes("webm") || ext === "webm";
      return {
        valid: true,
        detectedMime: isWebm ? "video/webm" : "video/x-matroska",
        modality: MediaModality.VIDEO,
        extensionMismatch: isWebm ? !["", "webm"].includes(ext) : !["", "mkv", "mka"].includes(ext),
        decoderSupported: true,
      };
    }

    // ISO BMFF ('ftyp' at offset 4)
    const boxType = header.subarray(4, 8).toString("ascii");
    if (boxType === "ftyp") {
      const brand = header.subarray(8, 12).toString("ascii");
      if (["heic", "heix", "hevc", "hevx", "mif1", "msf1"].includes(brand)) {
        return {
          valid: true,
          detectedMime: "image/heic",
          modality: MediaModality.IMAGE,
          extensionMismatch: !["", "heic", "heif"].includes(ext),
          decoderSupported: false,
          reason: "HEIC/HEIF requires pillow-heif decoder which is not installed in this environment",
        };
      }
      if (
        ["M4A ", "M4B ", "M4P ", "F4A "].includes(brand) ||
        (["isom", "mp42"].includes(brand) && ["m4a", "mp4a"].includes(ext))
      ) {
        return {
          valid: true,
          detectedMime: "audio/mp4",
          modality: MediaModality.AUDIO,
          extensionMismatch: !["", "m4a", "mp4"].includes(ext),
          decoderSupported: true,
        };
      }
      const isQuickTime = brand === "qt  ";
      return {
        valid: true,
        detectedMime: isQuickTime ? "video/quicktime" : "video/mp4",
        modality: MediaModality.VIDEO,
        extensionMismatch: isQuickTime
          ? !["", "mov", "qt"].includes(ext)
          : !["", "mp4", "m4v", "mov"].includes(ext),
        decoderSupported: true,
      };
    }

    if (["moov", "wide", "free", "mdat"].includes(boxType)) {
      return {
        valid: true,
        detectedMime: "video/quicktime",
        modality: MediaModality.VIDEO,
        extensionMismatch: !["", "mov", "mp4"].includes(ext),
        decoderSupported: true,
      };
    }

    return {
      valid: false,
      detectedMime: "application/octet-stream",
      extensionMismatch: false,
      decoderSupported: false,
      reason: `Unsupported media file signature (${header.subarray(0, 8).toString("hex")})`,
    };
  } finally {
    await fh.close();
  }
}
