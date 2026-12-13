# TruthLedger Phase 10.5 — Blockchain Production Readiness Report

**Date:** 2026-12-13  
**Phase:** 10.5 — Smart Contract Verification, Signer Policy & Network Deployment Readiness  
**Status:** COMPLETE WITH EXTERNAL BLOCKER (Local Hardhat verified; live Polygon Amoy/Mainnet deployment awaits funded signer & RPC credentials)

---

## 1. Smart Contract Audit & Test Verification

- **Contract:** `blockchain/contracts/TruthLedgerRegistry.sol` (`TruthLedgerRegistry`)
- **Compiler & Security Libraries:** Solidity `^0.8.24` (Hardhat optimizer `runs: 200`), OpenZeppelin `Ownable`, `Pausable`, `ReentrancyGuard`.
- **On-Chain Privacy Boundary:** Stores only `bytes32 sha256Hash`, `address registrar`, `uint64 timestamp`, `string modality`, `string mediaRefId`, and existence boolean. Raw media, EXIF tags, GPS coordinates, and PII never touch the blockchain.
- **Compilation (`npm --prefix blockchain run compile`):** Clean compile / typings up to date.
- **Unit Suite (`npx hardhat test`):** **7/7 tests passed** (`2s`):
  - Initial deployment owner, authorized registrar, open registration, zero records
  - Zero-address constructor & registrar validation (`ZeroAddressNotAllowed`)
  - `registerFingerprint`, `FingerprintRegistered` event emission, and `verifyFingerprint`
  - Allowlisted registrar access control when `openRegistration` is disabled
  - Duplicate fingerprint, zero hash, invalid modality, and invalid `mediaRefId` rejection
  - Owner-only `pause()` / `unpause()` emergency controls
  - Fingerprint comparison and mismatch detection via `compareFingerprint()`

---

## 2. Network Configuration & Active Deployment State

| Network Name | Chain ID | Configured In | Status | Reference / Policy |
|---|---:|---|---|---|
| `hardhat` / `localhost` | `31337` | `hardhat.config.ts` | Verified Local Dev Only | `blockchain/deployments/localhost.json` (`0x5FbDB2315678afecb367f032d93F642f64180aa3`, deployer `0xf39Fd6e51aad88F6F4ce6B8827279cffFb92266`, block `1`) |
| `polygonAmoy` | `80002` | `hardhat.config.ts`, `env.ts` | Ready / Awaiting Credentials | Uses `POLYGON_AMOY_RPC_URL` + non-Hardhat `BLOCKCHAIN_SIGNER_PRIVATE_KEY` |
| `polygon` | `137` | `hardhat.config.ts`, `env.ts` | Ready / Protected | Uses `POLYGON_MAINNET_RPC_URL`; requires `NODE_ENV=production` or `ALLOW_MAINNET_TX=true` |

Note: Local Hardhat (`chainId: 31337`) is development infrastructure and is **never** presented as a public blockchain deployment.

---

## 3. Signer & Transaction Reliability Hardening

- Verified `backend/src/services/blockchainSigner.ts`:
  - `LocalEnvSignerProvider` rejects malformed private keys, blocks Hardhat dev account #0 outside local `hardhat-local`, blocks Hardhat account #0 against non-loopback RPC hosts, and blocks Polygon Mainnet transactions without explicit production authorization.
  - `sanitizeSecretText()` strips signer hex material from any exception/log text.
- Hardened `backend/src/config/env.ts` (`validateProductionEnv`) to fail fast in `NODE_ENV=production` if `BLOCKCHAIN_NETWORK=hardhat-local` (unless `ALLOW_LOCAL_BLOCKCHAIN=true`) or if `BLOCKCHAIN_SIGNER_PRIVATE_KEY` is set to Hardhat account #0.
- Verified `backend/src/services/blockchainService.ts`:
  - Process-wide mutex (`signerMutexChain`) serializes nonces; `inFlightRegistrations` coalesces concurrent duplicate hash submissions; `maskRpcUrl()` strips embedded API tokens before surfacing RPC URLs.
  - Pre-transaction bytecode (`eth_getCode`), chain ID match, transaction receipt confirmation wait, and `FingerprintRegistered` event decoding ensure failed or mismatched chains never falsely mark records verified.

---

## 4. Production Promotion Checklist & Honest External Blockers

### External Blockers (Awaiting Operator Infrastructure)
1. **No funded Polygon Amoy or Polygon Mainnet wallet / RPC key provided** — therefore no public testnet/mainnet deployment or on-chain transaction was run or simulated.
2. **HSM / KMS Signer Vault Integration** — `BlockchainSignerProvider` defines the abstraction boundary; connecting AWS KMS / Azure Key Vault / Cloud HSM requires organization cloud credentials.

### Operator Commands When Ready to Deploy to Polygon Amoy
```powershell
$env:POLYGON_AMOY_RPC_URL = "https://polygon-amoy.g.alchemy.com/v2/<YOUR_KEY>"
$env:BLOCKCHAIN_SIGNER_PRIVATE_KEY = "<DEDICATED_FUNDED_DEPLOYER_KEY>"
npm --prefix blockchain exec hardhat -- run scripts/deploy.ts --network polygonAmoy
```
Record the resulting `contractAddress` in `.env`, set `BLOCKCHAIN_NETWORK=polygon-amoy`, `BLOCKCHAIN_CHAIN_ID=80002`, `BLOCKCHAIN_CONFIRMATIONS=2`, and run live verification against the deployed address.
