import fs from "fs";
import path from "path";
import { AppError } from "../middleware/errorHandler";

export function parsePagination(
  query: Record<string, unknown>,
  defaults: { defaultLimit?: number; maxLimit?: number; defaultPage?: number } = {}
): { page: number; limit: number; skip: number } {
  const defaultLimit = defaults.defaultLimit ?? 25;
  const maxLimit = defaults.maxLimit ?? 100;
  const defaultPage = defaults.defaultPage ?? 1;

  const rawPage = query.page;
  const rawLimit = query.limit;

  let page = defaultPage;
  if (rawPage !== undefined && String(rawPage).trim() !== "") {
    const str = String(rawPage).trim();
    if (!/^\d+$/.test(str)) {
      throw new AppError(400, "INVALID_PAGINATION", "Pagination parameter 'page' must be a positive integer");
    }
    const parsed = Number(str);
    if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > 100000) {
      throw new AppError(400, "INVALID_PAGINATION", "Pagination parameter 'page' is out of allowed bounds (1..100000)");
    }
    page = parsed;
  }

  let limit = defaultLimit;
  if (rawLimit !== undefined && String(rawLimit).trim() !== "") {
    const str = String(rawLimit).trim();
    if (!/^\d+$/.test(str)) {
      throw new AppError(400, "INVALID_PAGINATION", "Pagination parameter 'limit' must be a positive integer");
    }
    const parsed = Number(str);
    if (!Number.isSafeInteger(parsed) || parsed < 1) {
      throw new AppError(400, "INVALID_PAGINATION", "Pagination parameter 'limit' must be at least 1");
    }
    limit = Math.min(maxLimit, parsed);
  }

  return { page, limit, skip: (page - 1) * limit };
}

export function maskRpcUrl(rawUrl: string): string {
  if (!rawUrl) return "";
  try {
    const u = new URL(rawUrl);
    const hasPathSecret = u.pathname && u.pathname !== "/";
    const maskedPath = hasPathSecret ? "/[REDACTED]" : "";
    const portPart = u.port ? `:${u.port}` : "";
    return `${u.protocol}//${u.hostname}${portPart}${maskedPath}`;
  } catch {
    return "[CONFIGURED_RPC]";
  }
}

export function stripHeaderCrlf(value: string): string {
  return String(value || "").replace(/[\r\n\u0000]/g, " ").trim();
}

export function sanitizeFilename(rawName: string, fallback = "evidence.bin"): string {
  const cleaned = String(rawName || "")
    .replace(/\u0000/g, "")
    .replace(/[\r\n]/g, "")
    .trim();
  const base = path.basename(cleaned).replace(/[<>:"/\\|?*]/g, "_").slice(0, 180);
  return base || fallback;
}

export function hasControlOrNullByte(raw: string): boolean {
  return /[\u0000-\u001f\u007f]/.test(String(raw || ""));
}

export function assertContainedFile(
  candidatePath: string,
  allowedRootDir: string
): { resolved: string } {
  const lexicalRoot = path.resolve(allowedRootDir);
  const resolvedLex = path.resolve(candidatePath);

  if (
    resolvedLex.toLowerCase() !== lexicalRoot.toLowerCase() &&
    !resolvedLex.toLowerCase().startsWith(lexicalRoot.toLowerCase() + path.sep.toLowerCase())
  ) {
    throw new AppError(403, "FORBIDDEN", "Access denied outside approved storage directory");
  }

  if (!fs.existsSync(resolvedLex)) {
    throw new AppError(404, "FILE_MISSING", "Requested file no longer exists in private storage");
  }

  const lst = fs.lstatSync(resolvedLex);
  if (lst.isSymbolicLink() || !lst.isFile()) {
    throw new AppError(403, "SYMLINK_REJECTED", "Symbolic links and non-regular files are prohibited in evidence storage");
  }

  const rootReal = fs.existsSync(lexicalRoot) ? fs.realpathSync(lexicalRoot) : lexicalRoot;
  const realTarget = fs.realpathSync(resolvedLex);
  if (
    realTarget.toLowerCase() !== rootReal.toLowerCase() &&
    !realTarget.toLowerCase().startsWith(rootReal.toLowerCase() + path.sep.toLowerCase())
  ) {
    throw new AppError(403, "FORBIDDEN", "Canonical file path escapes private storage boundary");
  }

  return { resolved: realTarget };
}
