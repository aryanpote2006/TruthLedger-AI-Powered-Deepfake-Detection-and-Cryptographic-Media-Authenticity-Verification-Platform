import fs from "fs";
import path from "path";
import { MediaModality } from "@prisma/client";

export interface MagicSignatureResult {
  valid: boolean;
  detectedMime: string;
  modality?: MediaModality;
  extensionMismatch: boolean;
  reason?: string;
}

export async function detectMagicSignature(
  filePath: string,
  claimedFilename?: string
): Promise<MagicSignatureResult> {
  const fh = await fs.promises.open(filePath, "r");
  try {
    const buf = Buffer.alloc(64);
    const { bytesRead } = await fh.read(buf, 0, 64, 0);
    if (bytesRead < 12) {
      return {
        valid: false,
        detectedMime: "application/octet-stream",
        extensionMismatch: false,
        reason: "File is too small to contain valid media headers",
      };
    }

    const ext = path.extname(claimedFilename || filePath).toLowerCase().replace(".", "");

    // JPEG: FF D8 FF
    if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
      return {
        valid: true,
        detectedMime: "image/jpeg",
        modality: MediaModality.IMAGE,
        extensionMismatch: !["", "jpg", "jpeg", "jfif"].includes(ext),
      };
    }

    // PNG: 89 50 4E 47 0D 0A 1A 0A
    if (
      buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
    ) {
      return {
        valid: true,
        detectedMime: "image/png",
        modality: MediaModality.IMAGE,
        extensionMismatch: !["", "png"].includes(ext),
      };
    }

    // WEBP: RIFF....WEBP
    if (buf.subarray(0, 4).toString("ascii") === "RIFF" && buf.subarray(8, 12).toString("ascii") === "WEBP") {
      return {
        valid: true,
        detectedMime: "image/webp",
        modality: MediaModality.IMAGE,
        extensionMismatch: !["", "webp"].includes(ext),
      };
    }

    // WAV: RIFF....WAVE
    if (buf.subarray(0, 4).toString("ascii") === "RIFF" && buf.subarray(8, 12).toString("ascii") === "WAVE") {
      return {
        valid: true,
        detectedMime: "audio/wav",
        modality: MediaModality.AUDIO,
        extensionMismatch: !["", "wav", "wave"].includes(ext),
      };
    }

    // FLAC: fLaC
    if (buf.subarray(0, 4).toString("ascii") === "fLaC") {
      return {
        valid: true,
        detectedMime: "audio/flac",
        modality: MediaModality.AUDIO,
        extensionMismatch: !["", "flac"].includes(ext),
      };
    }

    // MP3: ID3 or MPEG frame sync
    if (
      buf.subarray(0, 3).toString("ascii") === "ID3" ||
      (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0)
    ) {
      return {
        valid: true,
        detectedMime: "audio/mpeg",
        modality: MediaModality.AUDIO,
        extensionMismatch: !["", "mp3"].includes(ext),
      };
    }

    // MP4 / MOV: ISO BMFF 'ftyp' at offset 4
    const boxType = buf.subarray(4, 8).toString("ascii");
    if (boxType === "ftyp") {
      const brand = buf.subarray(8, 12).toString("ascii");
      const isQuickTime = brand === "qt  ";
      return {
        valid: true,
        detectedMime: isQuickTime ? "video/quicktime" : "video/mp4",
        modality: MediaModality.VIDEO,
        extensionMismatch: isQuickTime
          ? !["", "mov", "qt"].includes(ext)
          : !["", "mp4", "m4v", "mov"].includes(ext),
      };
    }
    if (["moov", "wide", "free", "mdat"].includes(boxType)) {
      return {
        valid: true,
        detectedMime: "video/quicktime",
        modality: MediaModality.VIDEO,
        extensionMismatch: !["", "mov", "mp4"].includes(ext),
      };
    }

    return {
      valid: false,
      detectedMime: "application/octet-stream",
      extensionMismatch: false,
      reason: `Unsupported media file signature (${buf.subarray(0, 8).toString("hex")})`,
    };
  } finally {
    await fh.close();
  }
}
