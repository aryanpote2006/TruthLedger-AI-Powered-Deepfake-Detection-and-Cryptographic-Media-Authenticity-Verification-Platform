import fs from "fs";
import os from "os";
import path from "path";
import { describe, it, expect } from "vitest";
import {
  decryptSecret,
  encryptSecret,
  generateRecoveryCodes,
  hashPassword,
  safeTimingEqual,
  sha256FileStream,
  sha256Hex,
  verifyPassword,
} from "../src/utils/crypto";
import { detectMagicSignature } from "../src/utils/magicBytes";
import { normalizeSha256Bytes32 } from "../src/services/blockchainService";
import { signN8nPayload } from "../src/services/n8nService";

describe("Cryptographic, Password, Signature, and Webhook Utilities", () => {
  it("hashes passwords with Argon2id and verifies accurately", async () => {
    const hash = await hashPassword("StrongPass!2026");
    expect(hash.startsWith("$argon2id$")).toBe(true);
    expect(await verifyPassword(hash, "StrongPass!2026")).toBe(true);
    expect(await verifyPassword(hash, "WrongPass!2026")).toBe(false);
  });

  it("encrypts and decrypts 2FA TOTP secrets with AES-256-GCM", () => {
    const secret = "JBSWY3DPEHPK3PXP";
    const encrypted = encryptSecret(secret);
    expect(encrypted).not.toContain(secret);
    expect(decryptSecret(encrypted)).toBe(secret);
  });

  it("generates unique formatted recovery codes", () => {
    const codes = generateRecoveryCodes(8);
    expect(codes).toHaveLength(8);
    expect(new Set(codes).size).toBe(8);
    for (const c of codes) {
      expect(c).toMatch(/^[A-F0-9]{5}-[A-F0-9]{5}$/);
    }
  });

  it("computes identical streaming SHA-256 for identical files and different hashes on 1-byte modification", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tl-sha-"));
    const f1 = path.join(dir, "a.bin");
    const f2 = path.join(dir, "b.bin");
    const f3 = path.join(dir, "modified.bin");
    const payload = Buffer.from("TruthLedger forensic evidence payload 1234567890");
    fs.writeFileSync(f1, payload);
    fs.writeFileSync(f2, payload);
    const mod = Buffer.from(payload);
    mod[10] ^= 0xff;
    fs.writeFileSync(f3, mod);

    const h1 = await sha256FileStream(f1);
    const h2 = await sha256FileStream(f2);
    const h3 = await sha256FileStream(f3);

    expect(h1).toHaveLength(64);
    expect(h1).toBe(h2);
    expect(h1).not.toBe(h3);
    expect(h1).toBe(sha256Hex(payload));

    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("rejects invalid SHA-256 strings when converting to bytes32", () => {
    expect(() => normalizeSha256Bytes32("abc123")).toThrow();
    const valid = "a".repeat(64);
    expect(normalizeSha256Bytes32(valid)).toBe(`0x${valid}`);
  });

  it("validates magic bytes and detects spoofed extensions", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tl-magic-"));
    const spoofed = path.join(dir, "malware.jpg");
    fs.writeFileSync(spoofed, Buffer.from("MZ\x90\x00THIS_IS_NOT_JPEG_DATA"));
    const res1 = await detectMagicSignature(spoofed, "malware.jpg");
    expect(res1.valid).toBe(false);

    const pngAsJpg = path.join(dir, "renamed.jpg");
    fs.writeFileSync(
      pngAsJpg,
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d])
    );
    const res2 = await detectMagicSignature(pngAsJpg, "renamed.jpg");
    expect(res2.valid).toBe(true);
    expect(res2.detectedMime).toBe("image/png");
    expect(res2.extensionMismatch).toBe(true);

    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("signs n8n webhook payloads deterministically with HMAC-SHA256", () => {
    const sig1 = signN8nPayload('{"eventId":"evt-1"}');
    const sig2 = signN8nPayload('{"eventId":"evt-1"}');
    const sig3 = signN8nPayload('{"eventId":"evt-2"}');
    expect(safeTimingEqual(sig1, sig2)).toBe(true);
    expect(safeTimingEqual(sig1, sig3)).toBe(false);
  });
});
