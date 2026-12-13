# TruthLedger — Blockchain Deployment Guide

**Important:** TruthLedger uses native Windows execution for Hardhat and Node.js. **Do not use Docker.** Local Hardhat (`chainId 31337`) is development infrastructure and must never be represented as a public blockchain.

---

## 1. Configured Networks ([hardhat.config.ts](file:///C:/Users/ARYAN%20POTE/OneDrive/Desktop/Activity%201/blockchain/hardhat.config.ts))

| Profile | Network Name | Chain ID | Default RPC URL | Purpose |
|---|---|---|---|---|
| Local Dev | `localhost` / `hardhat` | `31337` | `http://127.0.0.1:8545` | Native ephemeral local node (`TruthLedger` default dev) |
| Testnet | `polygonAmoy` | `80002` | `https://rpc-amoy.polygon.technology` (override via `POLYGON_AMOY_RPC_URL`) | Public EVM testnet staging (requires funded test MATIC/POL) |
| Production | `polygon` | `137` | `https://polygon-rpc.com` (override via `POLYGON_MAINNET_RPC_URL`) | Polygon PoS mainnet (requires HSM/KMS migration & explicit `ALLOW_MAINNET_TX=true`) |

Compiler settings: Solidity `0.8.24`, optimizer enabled (`runs: 200`).

---

## 2. Local Hardhat Deployment (Automated & Manual)

### Option A: Automated via Full Stack Startup
Run [start-truthledger.ps1](file:///C:/Users/ARYAN%20POTE/OneDrive/Desktop/Activity%201/scripts/start-truthledger.ps1). When port `8545` is free, it starts the native Windows Hardhat node (`npx hardhat node --port 8545`), executes `deploy:local`, writes metadata to [localhost.json](file:///C:/Users/ARYAN%20POTE/OneDrive/Desktop/Activity%201/blockchain/deployments/localhost.json), and leaves `resolveContractAddress()` configured automatically.

### Option B: Manual Compilation & Deployment
```powershell
npm --prefix blockchain run compile
npm --prefix blockchain run node        # Keep running in terminal 1
npm --prefix blockchain run deploy:local
```

**Latest Verified Local Deployment Output (2026-12-13):**
- **Network:** `localhost` (`chainId: 31337`)
- **Contract Address:** `0x5FbDB2315678afecb367f032d93F642f64180aa3`
- **Deployer / Owner:** `0xf39Fd6e51aad88F6F4ce6B8827279cffFb92266`
- **Deployment Tx Hash:** `0x7f67912935d645b0e465d515174a0c051fd0d45b5e25499f807dfd090a765c95`
- **Block Number:** `1` (`deployedAt: 2026-12-13T08:14:41.492Z`)

---

## 3. Polygon Amoy Testnet & Polygon Mainnet Checklist

No automated external testnet or mainnet deployment is executed by TruthLedger startup scripts. To deploy externally:

1. **Generate Dedicated Non-Hardhat Signer Key:** Never use Hardhat account `#0`. `LocalEnvSignerProvider` explicitly blocks Hardhat's test key outside `hardhat-local`.
2. **Configure Root `.env` (and Hardhat session env):**
   - `BLOCKCHAIN_NETWORK="polygon-amoy"` (or `"polygon"`).
   - `BLOCKCHAIN_CHAIN_ID=80002` (or `137`).
   - `POLYGON_AMOY_RPC_URL` / `BLOCKCHAIN_RPC_URL` pointing to your dedicated RPC endpoint.
   - `BLOCKCHAIN_CONFIRMATIONS=2` (recommended >= 2 for public networks).
   - Export `BLOCKCHAIN_SIGNER_PRIVATE_KEY` for [hardhat.config.ts](file:///C:/Users/ARYAN%20POTE/OneDrive/Desktop/Activity%201/blockchain/hardhat.config.ts) and deploy:
     ```powershell
     npx --prefix blockchain hardhat run scripts/deploy.ts --network polygonAmoy
     ```
3. **Pin `CONTRACT_ADDRESS` & Restrict Registrars:** Set `CONTRACT_ADDRESS` in root `.env` to the deployed address, consider calling `setOpenRegistration(false)` so only allowlisted operational registrar addresses (`setAuthorizedRegistrar`) can write, and replace `.env` raw keys with an HSM/KMS provider implementing `BlockchainSignerProvider` before production traffic.
4. **Never Commit Secrets:** Verify `git check-ignore -v .env` matches `.gitignore` before every push.
