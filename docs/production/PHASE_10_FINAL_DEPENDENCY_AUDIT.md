# TruthLedger — Phase 10 Final Dependency & Vulnerability Audit

**Audit Timestamp:** 2026-12-13  
**Policy:** Genuine compatibility assessment — zero blind major upgrades or dependency downgrades that weaken functionality.

---

## 1. Python Virtual Environment (`D:\TruthLedgerData\venv`)

- **Tools Used:** `pip-audit 2.10.1`, `pip check`, `pip freeze`
- **Packages Audited:** `107` installed packages
- **Health Check:** `pip check` exited `0` (`No broken requirements found.`)
- **Pinned Artifacts:** `ai-service/requirements.lock`, `rag-service/requirements.txt`

| Package | Initial Version | Advisory / CVE Summary | Severity | Remediation Applied | Post-Fix Version | Remaining Risk |
|---|---|---|---|---|---|---|
| `filelock` | `4.2.4` | 30 CVEs (`CVE-2026-144333`..`CVE-2026-144405`, TOCTOU/symlink lock race advisories) | High / Medium | Upgraded cleanly via `D:\TruthLedgerData\pip_cache` | `4.5.3` | **None (0 CVEs)** |
| `setuptools` | `78.1.0` | `PYSEC-2025-49`, `PYSEC-2026-3447`, `GHSA-xmj3-9gf7-h52w` | High | Upgraded cleanly via `D:\TruthLedgerData\pip_cache` | `84.2.1` | **None (0 CVEs)** |
| Remaining 105 Python packages | Pinned (`torch==2.14.1+cu126`, `transformers==5.27.1`, `fastapi==0.168.0`, etc.) | `0` known advisories | None | Exported exact lockfile (`ai-service/requirements.lock`) | Pinned | **None (0 CVEs)** |

**Python Final Audit Result:** `0` known vulnerabilities across all `107` packages.

---

## 2. Node.js Workspaces (`npm audit --omit=dev` & Full Tree)

### 2.1 Audit Summary Across All Workspaces

| Workspace | Prod Critical | Prod High | Prod Moderate | Prod Low | Prod Total | Full Tree Total (Incl. Dev) |
|---|---:|---:|---:|---:|---:|---:|
| `backend` | **0** | 7 *(down from 8)* | 3 | 0 | **10** | 16 (2 dev Critical) |
| `frontend` | **0** | 2 | 1 | 0 | **3** | 9 (2 dev Critical) |
| `mcp-server` | **0** | 1 | 0 | 0 | **1** | 7 (2 dev Critical) |
| `blockchain` | **0** | **0** | **0** | **0** | **0** | 50 (dev Hardhat toolbox) |

### 2.2 Per-Package Vulnerability & Remediation Register

| Workspace | Package | Locked Version | Advisory Range / Details | Severity | Remediation Applied / Assessment | Remaining Risk & Compensating Control |
|---|---|---|---|---|---|---|
| `backend` | `nodemailer` | `6.9.16 -> 10.6.6` | 22 CVEs (`GHSA-mm7p-fcc7-pg87`, `GHSA-c7w3-x93f-qmm8`, `GHSA-vvjj-xcjg-gr5g`, `GHSA-6vj9-mwq6-2f5v`, `GHSA-4ffr-jq9g-5ffx`, etc.) | High | **RESOLVED:** Upgraded to `nodemailer@^10.6.6` and removed `@types/nodemailer`; `tsc` & SMTP preflight verified | **None (0 CVEs)** |
| `backend` | `prisma`, `@prisma/config`, `deepmerge-ts`, `effect` | `6.19.3` (transitive `@prisma/config`) | `GHSA-ggr8-5vv4-36mx`, `GHSA-7589-6fvf-x4pw`; suggested fix requires `prisma@7.10.1` (`semver=True`) | High | **Blocked by Architecture Standard:** Prisma `6.19.3` is mandated across TruthLedger (`setup-postgres.ps1` & schema compatibility; Prisma 7/8 forbidden) | CLI only; never parses untrusted HTTP payloads at runtime (**Accepted w/ Controls**) |
| `backend` | `ethers` / `ws` | `ethers@6.17.0` (`ws@8.21.0`) | `GHSA-37g9-w4hg-h9qr` (`ws 8.0.0 - 8.22.2` memory exhaustion on automatic pong); suggested audit fix downgrades `ethers` v6 -> `5.8.0` | High | **Refused Downgrade:** Downgrading breaks ethers v6 contract/signer APIs | Express/blockchain service uses HTTP JSON-RPC (`JsonRpcProvider`), never runs a public `ws` server accepting untrusted pings (**Accepted w/ Controls**) |
| `backend`, `frontend`, `mcp-server` | `zod` | `3.25.76` | `GHSA-mrhx-c7xc-m3w5` (`<4.6.6`, constrained collection memory exhaustion); fix requires `zod@4.6.7` (`semver=True`) | High | **Compatibility Constrained:** `@hookform/resolvers@^3.10.0` & `@modelcontextprotocol/sdk@^1.32.2` target Zod v3 | Strict HTTP body limits (`express.json`) & explicit bounded `.max()` sizes on array/string schemas (**Accepted w/ Controls**) |
| `backend` | `swagger-jsdoc` / `glob` / `minimatch` | `6.3.0` | `GHSA-3g3m-2fjr-6pw4`, `GHSA-c6wh-w8c3-cv3g`, `GHSA-g3hv-75wg-m249`, `GHSA-c859-jr93-m5j4` | Moderate | Transitive inside `swagger-jsdoc@6.3.0` (`npm audit fix` preserves lock) | OpenAPI spec reads strictly static internal repo annotations (`src/docs/*`), never user paths (**Accepted w/ Controls**) |
| `frontend` | `react-router` / `react-router-dom` | `6.30.6` | `GHSA-wrjc-x8rr-h8h6`, `GHSA-337j-9hxr-rhxg`, `GHSA-7m2v-44vx-v55w`, `GHSA-x8j4-g9rr-8j87`; fix requires `7.18.7` (`semver=True`) | High / Moderate | **Deferred Major Bump:** v6 -> v7 router migration breaks SPA routing hooks without test migration | Client-side Vite SPA only (no SSR `deserializeErrors()` path, static `<Routes>`, sanitized redirects) (**Accepted w/ Controls**) |
| `backend`, `frontend`, `mcp-server` | `vitest` / `tinypool` / `vite` (`esbuild`) | `vitest 2.1.x` | Dev test runner advisories (`GHSA-5gmw-xhrv-c9v3`, `GHSA-85c8-ppgw-ccpr`, `GHSA-67mh-4wv8-2f99`); fix requires `vitest@5.1.2` | Critical / Moderate (Dev Only) | Excluded from production builds (`devDependencies` only) | Never installed or executed in production (`npm ci --omit=dev`) (**Dev Only — Accepted**) |
| `blockchain` | `hardhat` toolchain | `2.22.x` (`@nomicfoundation/hardhat-toolbox@5`) | 50 dev-only advisories across Solidity compiler/Mocha/Hardhat tooling (`0` prod) | High / Mod / Low (Dev Only) | Offline local dev compiler/test suite only; `@openzeppelin/contracts@5.6.1` has `0` CVEs | Never deployed as public web server runtime (**Dev Only — Accepted**) |
