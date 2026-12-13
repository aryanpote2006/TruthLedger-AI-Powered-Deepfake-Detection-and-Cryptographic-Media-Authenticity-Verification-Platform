from __future__ import annotations

import concurrent.futures
import hashlib
import io
import json
import os
import time
from pathlib import Path

import httpx
from pypdf import PdfReader

ROOT = Path(r"C:\Users\ARYAN POTE\OneDrive\Desktop\Activity 1")
ENV_PATH = ROOT / ".env"


def load_env(path: Path) -> dict[str, str]:
    vals: dict[str, str] = {}
    if path.exists():
        for line in path.read_text(encoding="utf-8").splitlines():
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            k, v = line.split("=", 1)
            vals[k.strip()] = v.strip().strip('"').strip("'")
    return vals


def poll_analysis(client: httpx.Client, token: str, analysis_id: str, timeout: float = 90.0) -> dict:
    deadline = time.time() + timeout
    while time.time() < deadline:
        r = client.get(
            f"http://127.0.0.1:5000/api/v1/analyze/{analysis_id}",
            headers={"Authorization": f"Bearer {token}"},
        )
        r.raise_for_status()
        ana = r.json()["analysis"]
        if ana["status"] in ("COMPLETED", "FAILED"):
            return ana
        time.sleep(1.0)
    raise TimeoutError(f"Analysis {analysis_id} timed out")


def main() -> int:
    env = load_env(ENV_PATH)
    signer_key = env.get("BLOCKCHAIN_SIGNER_PRIVATE_KEY", "")
    eval_img = next(
        Path(r"D:\TruthLedgerData\eval_samples\Hemg__deepfake-and-real-images").glob("indep_REAL_*.jpg")
    )
    img_bytes = eval_img.read_bytes()
    # Add timestamp nonce byte comment at EOF? No — wait: JPEG EOF or fresh temp bytes so repeated E2E runs test fresh registration!
    nonce_tag = f"\n<!--TL_P7_{int(time.time() * 1000)}-->".encode("ascii")
    unique_jpeg_bytes = img_bytes + nonce_tag
    expected_sha = hashlib.sha256(unique_jpeg_bytes).hexdigest()

    with httpx.Client(trust_env=False, timeout=45.0) as client:
        # 1. Verify all service endpoints
        health_checks = {
            "frontend": client.get("http://127.0.0.1:5173").status_code,
            "backend": client.get("http://127.0.0.1:5000/api/v1/health").status_code,
            "fastapi": client.get("http://127.0.0.1:8000/health").status_code,
            "rag": client.get("http://127.0.0.1:8100/health").status_code,
            "mailpit": client.get("http://127.0.0.1:8025/api/v1/messages").status_code,
            "n8n": client.get("http://127.0.0.1:5678/healthz").status_code,
        }
        assert all(code == 200 for code in health_checks.values()), f"Health check failure: {health_checks}"

        # Hardhat RPC check
        rpc_resp = client.post(
            "http://127.0.0.1:8545",
            json={"jsonrpc": "2.0", "method": "eth_chainId", "params": [], "id": 1},
        )
        assert rpc_resp.status_code == 200 and int(rpc_resp.json()["result"], 16) == 31337

        # 2. Authenticate live users + Admin
        ts = int(time.time())
        pw = "Phase7LiveE2E!2026"
        u_a = f"p7live_a_{ts}@truthledger.local"
        u_b = f"p7live_b_{ts}@truthledger.local"
        for em in (u_a, u_b):
            r = client.post(
                "http://127.0.0.1:5000/api/v1/auth/register",
                json={"email": em, "fullName": em.split("@")[0], "password": pw},
            )
            assert r.status_code == 201, r.text
        tok_a = client.post(
            "http://127.0.0.1:5000/api/v1/auth/login", json={"email": u_a, "password": pw}
        ).json()["accessToken"]
        tok_b = client.post(
            "http://127.0.0.1:5000/api/v1/auth/login", json={"email": u_b, "password": pw}
        ).json()["accessToken"]
        tok_adm = client.post(
            "http://127.0.0.1:5000/api/v1/auth/login",
            json={
                "email": "admin@truthledger.local",
                "password": env.get("SEED_ADMIN_PASSWORD", "TruthLedgerAdmin!2026"),
            },
        ).json()["accessToken"]

        # 3. Verify live blockchain network classification
        net_res = client.get(
            "http://127.0.0.1:5000/api/v1/blockchain/network",
            headers={"Authorization": f"Bearer {tok_a}"},
        )
        assert net_res.status_code == 200, net_res.text
        net_data = net_res.json()
        assert net_data["connected"] is True
        assert net_data["chainId"] == 31337
        assert net_data["isLocalDevelopmentChain"] is True
        assert net_data["contractAddress"]

        # 4. Upload evidence + run AI + CPU Forensics
        up = client.post(
            "http://127.0.0.1:5000/api/v1/media/upload",
            headers={"Authorization": f"Bearer {tok_a}"},
            files={"file": ("phase7_probe.jpg", unique_jpeg_bytes, "image/jpeg")},
        )
        assert up.status_code == 201, up.text
        media_id = up.json()["media"]["id"]
        assert up.json()["media"]["sha256Hash"] == expected_sha

        ana_q = client.post(
            "http://127.0.0.1:5000/api/v1/analyze/image",
            headers={"Authorization": f"Bearer {tok_a}"},
            json={"mediaId": media_id},
        )
        assert ana_q.status_code == 202
        ana_done = poll_analysis(client, tok_a, ana_q.json()["analysis"]["id"])
        assert ana_done["status"] == "COMPLETED"

        for_res = client.post(
            "http://127.0.0.1:5000/api/v1/forensics/image",
            headers={"Authorization": f"Bearer {tok_a}"},
            json={"mediaId": media_id, "sync": True},
        )
        assert for_res.status_code == 200 and for_res.json()["forensicRecord"]["status"] == "COMPLETED"

        # 5. Cross-user unauthorized access checks -> 403
        assert (
            client.post(
                "http://127.0.0.1:5000/api/v1/blockchain/register",
                headers={"Authorization": f"Bearer {tok_b}"},
                json={"mediaId": media_id},
            ).status_code
            == 403
        )
        assert (
            client.get(
                f"http://127.0.0.1:5000/api/v1/blockchain/records/{media_id}",
                headers={"Authorization": f"Bearer {tok_b}"},
            ).status_code
            == 403
        )

        # 6. Register fingerprint on real local Hardhat node & inspect receipt + event
        reg_res = client.post(
            "http://127.0.0.1:5000/api/v1/blockchain/register",
            headers={"Authorization": f"Bearer {tok_a}"},
            json={"mediaId": media_id},
        )
        assert reg_res.status_code in (200, 201), reg_res.text
        record = reg_res.json()["record"]
        assert record["status"] == "CONFIRMED"
        assert record["eventVerified"] is True
        assert record["blockNumber"] > 0
        assert record["blockHash"]
        assert record["gasUsed"]
        assert record["confirmations"] >= 1
        tx_hash = record["transactionHash"]

        # Ensure private signer key never appears anywhere in HTTP response
        if signer_key and len(signer_key) > 12:
            assert signer_key.lower() not in reg_res.text.lower()

        # Concurrent duplicate registration coalescing test
        def _dup_reg() -> int:
            with httpx.Client(trust_env=False, timeout=20.0) as c2:
                r2 = c2.post(
                    "http://127.0.0.1:5000/api/v1/blockchain/register",
                    headers={"Authorization": f"Bearer {tok_a}"},
                    json={"mediaId": media_id},
                )
                return r2.status_code

        with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
            dup_codes = list(pool.map(lambda _: _dup_reg(), range(2)))
        assert all(code in (200, 202) for code in dup_codes), f"Unexpected dup codes: {dup_codes}"

        # 7. Authoritative verification by mediaId & txHash
        ver_ok = client.post(
            "http://127.0.0.1:5000/api/v1/blockchain/verify",
            headers={"Authorization": f"Bearer {tok_a}"},
            json={"mediaId": media_id, "transactionHash": tx_hash},
        )
        assert ver_ok.status_code == 200, ver_ok.text
        assert ver_ok.json()["outcome"] == "REGISTERED_AND_VERIFIED"
        assert ver_ok.json()["mismatchDetected"] is False

        tx_res = client.get(
            f"http://127.0.0.1:5000/api/v1/blockchain/transactions/{tx_hash}",
            headers={"Authorization": f"Bearer {tok_a}"},
        )
        assert tx_res.status_code == 200
        assert tx_res.json()["outcome"] == "REGISTERED_AND_VERIFIED"
        assert tx_res.json()["onChain"]["emittedDigest"] == expected_sha

        # 8. Altered hash & unregistered hash verification
        altered_sha = ("f" if expected_sha[0] != "f" else "e") + expected_sha[1:]
        ver_mismatch = client.post(
            "http://127.0.0.1:5000/api/v1/blockchain/verify",
            headers={"Authorization": f"Bearer {tok_a}"},
            json={"mediaId": media_id, "sha256Hash": altered_sha},
        )
        assert ver_mismatch.status_code == 200
        assert ver_mismatch.json()["outcome"] == "FINGERPRINT_MISMATCH"
        assert ver_mismatch.json()["mismatchDetected"] is True

        unreg_sha = hashlib.sha256(f"unregistered-{ts}".encode()).hexdigest()
        ver_unreg = client.get(
            f"http://127.0.0.1:5000/api/v1/blockchain/verify/{unreg_sha}",
            headers={"Authorization": f"Bearer {tok_a}"},
        )
        assert ver_unreg.status_code == 200
        assert ver_unreg.json()["outcome"] == "NOT_REGISTERED"
        assert ver_unreg.json()["onChain"]["exists"] is False

        # 9. Generate PDF report and verify real blockchain telemetry + disclaimers
        rep_gen = client.post(
            "http://127.0.0.1:5000/api/v1/reports/generate",
            headers={"Authorization": f"Bearer {tok_a}"},
            json={"analysisId": ana_done["id"]},
        )
        assert rep_gen.status_code == 201
        pdf_dl = client.get(
            f"http://127.0.0.1:5000/api/v1/reports/{rep_gen.json()['report']['id']}/download",
            headers={"Authorization": f"Bearer {tok_a}"},
        )
        assert pdf_dl.status_code == 200
        pdf_text = "\n".join(page.extract_text() or "" for page in PdfReader(io.BytesIO(pdf_dl.content)).pages)
        pdf_flat = " ".join(pdf_text.split())
        pdf_nospace = pdf_flat.replace(" ", "")
        assert "100% authentic" not in pdf_flat.lower()
        assert tx_hash in pdf_nospace
        assert expected_sha in pdf_nospace
        assert "REGISTERED_AND_VERIFIED" in pdf_flat
        assert "It does not establish that the media is genuine, truthful, or free from manipulation." in pdf_flat
        if signer_key and len(signer_key) > 12:
            assert signer_key.lower() not in pdf_flat.lower()

        # 10. RBAC-protected reconciliation + live admin dashboard telemetry + RAG spot check
        assert (
            client.post(
                "http://127.0.0.1:5000/api/v1/blockchain/reconcile",
                headers={"Authorization": f"Bearer {tok_a}"},
            ).status_code
            == 403
        )
        rec_run = client.post(
            "http://127.0.0.1:5000/api/v1/blockchain/reconcile",
            headers={"Authorization": f"Bearer {tok_adm}"},
        )
        assert rec_run.status_code == 200, rec_run.text
        recon_sum = rec_run.json()["summary"]
        assert recon_sum["rpcUnavailable"] is False

        adm_dash = client.get(
            "http://127.0.0.1:5000/api/v1/admin/dashboard",
            headers={"Authorization": f"Bearer {tok_adm}"},
        )
        assert adm_dash.status_code == 200
        bc_stats = adm_dash.json()["stats"]["blockchain"]
        assert bc_stats["confirmed"] >= 1
        assert bc_stats["lastReconciliation"] is not None

        rag_res = client.post(
            "http://127.0.0.1:5000/api/v1/rag/query",
            headers={"Authorization": f"Bearer {tok_a}"},
            json={"question": "Does blockchain registration prove media is genuine?"},
        )
        assert rag_res.status_code == 200

        print(
            json.dumps(
                {
                    "E2E_PHASE7_ALL_PASSED": True,
                    "services": health_checks,
                    "network": net_data["network"],
                    "chain_id": net_data["chainId"],
                    "contract_address": record["contractAddress"],
                    "tx_hash": tx_hash,
                    "block_number": record["blockNumber"],
                    "block_hash": record["blockHash"],
                    "gas_used": record["gasUsed"],
                    "confirmations": record["confirmations"],
                    "event_verified": record["eventVerified"],
                    "ai_prediction": ana_done["prediction"],
                    "reconciled_checked": recon_sum["checkedCount"],
                },
                indent=2,
            )
        )
        return 0


if __name__ == "__main__":
    raise SystemExit(main())
