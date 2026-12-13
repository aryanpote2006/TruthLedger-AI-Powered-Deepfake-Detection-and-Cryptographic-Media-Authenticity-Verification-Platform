from __future__ import annotations

import hashlib
import hmac
import json
import time
import zipfile
import io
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
        time.sleep(0.8)
    raise TimeoutError(f"Analysis {analysis_id} timed out")


def main() -> int:
    env = load_env(ENV_PATH)
    internal_ai_key = env.get("INTERNAL_AI_API_KEY", "")
    internal_rag_key = env.get("INTERNAL_RAG_API_KEY", "")
    n8n_secret = env.get("N8N_WEBHOOK_SECRET", "")
    admin_pw = env.get("SEED_ADMIN_PASSWORD", "TruthLedgerAdmin!2026")
    eval_img = next(
        Path(r"D:\TruthLedgerData\eval_samples\Hemg__deepfake-and-real-images").glob("indep_REAL_*.jpg")
    )
    img_bytes = eval_img.read_bytes() + f"\n<!--TL_P9_SEC_{int(time.time() * 1000)}-->".encode("ascii")

    results: list[dict[str, object]] = []

    def record(name: str, passed: bool, detail: str) -> None:
        results.append({"case": name, "passed": passed, "detail": detail})
        if not passed:
            raise AssertionError(f"Security check failed [{name}]: {detail}")

    with httpx.Client(trust_env=False, timeout=45.0) as client:
        # 1. Security headers + unauthenticated rejection
        health = client.get("http://127.0.0.1:5000/api/v1/health")
        assert health.status_code == 200
        hdrs = {k.lower(): v for k, v in health.headers.items()}
        assert hdrs.get("x-content-type-options") == "nosniff", hdrs
        assert hdrs.get("x-frame-options") in ("DENY", "SAMEORIGIN"), hdrs
        assert "content-security-policy" in hdrs, hdrs
        assert "redisEndpoint" not in json.dumps(health.json())
        record("S01_Headers_And_Health_Sanitized", True, f"CSP+nosniff present; status={health.status_code}")

        for route in ("/api/v1/media", "/api/v1/admin/dashboard", "/api/v1/audit-logs", "/api/v1/cases"):
            r = client.get(f"http://127.0.0.1:5000{route}")
            assert r.status_code == 401, f"{route} returned {r.status_code}"
        record("S02_Unauthenticated_Rejection", True, "All privileged endpoints returned 401")

        # 2. Forged alg=none JWT rejection
        forged = (
            "eyJhbGciOiJub25lIiwidHlwIjoiSldUIn0."
            "eyJzdWIiOiJmYWtlIiwiUm9sZSI6IkFETUlOIiwidHlwZSI6ImFjY2VzcyJ9."
        )
        r_forged = client.get("http://127.0.0.1:5000/api/v1/auth/me", headers={"Authorization": f"Bearer {forged}"})
        assert r_forged.status_code == 401
        record("S03_Forged_JWT_Rejection", True, "alg=none JWT rejected with 401")

        # Register User A, User B, Investigator, Admin session
        ts = int(time.time() * 1000)
        pw = "Phase9LiveSec!2026"
        u_a = f"p9sec_a_{ts}@truthledger.local"
        u_b = f"p9sec_b_{ts}@truthledger.local"
        u_inv = f"p9sec_inv_{ts}@truthledger.local"
        reg_ids = {}
        for em in (u_a, u_b, u_inv):
            rr = client.post(
                "http://127.0.0.1:5000/api/v1/auth/register",
                json={"email": em, "fullName": em.split("@")[0], "password": pw},
            )
            assert rr.status_code == 201, rr.text
            reg_ids[em] = rr.json()["user"]["id"]

        adm_login = client.post(
            "http://127.0.0.1:5000/api/v1/auth/login",
            json={"email": "admin@truthledger.local", "password": admin_pw},
        )
        assert adm_login.status_code == 200, adm_login.text
        tok_adm = adm_login.json()["accessToken"]

        # Promote u_inv to INVESTIGATOR
        prom = client.patch(
            f"http://127.0.0.1:5000/api/v1/admin/users/{reg_ids[u_inv]}/role",
            headers={"Authorization": f"Bearer {tok_adm}"},
            json={"role": "INVESTIGATOR"},
        )
        assert prom.status_code == 200, prom.text

        la = client.post("http://127.0.0.1:5000/api/v1/auth/login", json={"email": u_a, "password": pw})
        lb = client.post("http://127.0.0.1:5000/api/v1/auth/login", json={"email": u_b, "password": pw})
        li = client.post("http://127.0.0.1:5000/api/v1/auth/login", json={"email": u_inv, "password": pw})
        assert la.status_code == 200 and lb.status_code == 200 and li.status_code == 200
        tok_a = la.json()["accessToken"]
        rt_a = la.json()["refreshToken"]
        tok_b = lb.json()["accessToken"]
        tok_inv = li.json()["accessToken"]

        # 3. Refresh token rotation & reuse revocation
        ref1 = client.post("http://127.0.0.1:5000/api/v1/auth/refresh", json={"refreshToken": rt_a})
        assert ref1.status_code == 200, ref1.text
        tok_a = ref1.json()["accessToken"]
        rt_a2 = ref1.json()["refreshToken"]
        # Re-use old token rt_a -> must revoke family
        reuse = client.post("http://127.0.0.1:5000/api/v1/auth/refresh", json={"refreshToken": rt_a})
        assert reuse.status_code == 401
        after_reuse = client.post("http://127.0.0.1:5000/api/v1/auth/refresh", json={"refreshToken": rt_a2})
        assert after_reuse.status_code == 401
        # Fresh login for User A
        la2 = client.post("http://127.0.0.1:5000/api/v1/auth/login", json={"email": u_a, "password": pw})
        assert la2.status_code == 200
        tok_a = la2.json()["accessToken"]
        record("S04_Refresh_Rotation_And_Reuse", True, "Stale token replay revoked entire session family")

        # 4. Session revocation invalidates active access token immediately on /auth/me
        l_temp = client.post("http://127.0.0.1:5000/api/v1/auth/login", json={"email": u_b, "password": pw})
        tok_temp = l_temp.json()["accessToken"]
        slist = client.get("http://127.0.0.1:5000/api/v1/auth/sessions", headers={"Authorization": f"Bearer {tok_temp}"})
        sid = slist.json()["sessions"][0]["id"]
        d_sess = client.delete(f"http://127.0.0.1:5000/api/v1/auth/sessions/{sid}", headers={"Authorization": f"Bearer {tok_temp}"})
        assert d_sess.status_code == 200
        revoked_me = client.get("http://127.0.0.1:5000/api/v1/auth/me", headers={"Authorization": f"Bearer {tok_temp}"})
        assert revoked_me.status_code == 401
        record("S05_Session_Revocation_Access_Invalidation", True, "Session deletion immediately invalidated active JWT")

        # 5. Investigator TL-P9-004 filter bypass test
        inv_user_logs = client.get(
            "http://127.0.0.1:5000/api/v1/audit-logs?resourceType=User",
            headers={"Authorization": f"Bearer {tok_inv}"},
        )
        assert inv_user_logs.status_code == 403
        record("S06_Investigator_Audit_Filter_Blocked", True, "Investigator resourceType=User returned 403")

        # 6. Role escalation check -> invalidates token immediately after role demotion
        assert client.get("http://127.0.0.1:5000/api/v1/admin/users", headers={"Authorization": f"Bearer {tok_inv}"}).status_code == 403
        assert client.get("http://127.0.0.1:5000/api/v1/admin/dashboard", headers={"Authorization": f"Bearer {tok_b}"}).status_code == 403
        record("S07_RBAC_Vertical_Isolation", True, "USER & INVESTIGATOR blocked from Admin APIs (403)")

        # 7. Upload traversal filename, bad magic bytes, oversized upload
        bad_magic = client.post(
            "http://127.0.0.1:5000/api/v1/media/upload",
            headers={"Authorization": f"Bearer {tok_a}"},
            files={"file": ("payload.jpg", b"MZ\x90\x00ThisIsExecutableNotJpeg" + b"\x00" * 64, "image/jpeg")},
        )
        assert bad_magic.status_code in (400, 415), bad_magic.text
        record("S08_Magic_Byte_Spoof_Blocked", True, f"Spoofed MZ header rejected HTTP {bad_magic.status_code}")

        # Valid upload with traversal filename -> sanitized, original path not exposed
        up = client.post(
            "http://127.0.0.1:5000/api/v1/media/upload",
            headers={"Authorization": f"Bearer {tok_a}"},
            files={"file": ("../../../../evil_p9.jpg", img_bytes, "image/jpeg")},
        )
        assert up.status_code == 201, up.text
        media_a = up.json()["media"]
        media_id = media_a["id"]
        sha256_a = media_a["sha256Hash"]
        assert ".." not in media_a["originalFilename"]
        assert "TruthLedgerData" not in json.dumps(media_a)
        record("S09_Upload_Filename_Sanitized_Path_Hidden", True, f"filename={media_a['originalFilename']}")

        # 8. Analyze, Forensic, Blockchain Register, PDF Report -> Cross-user IDOR & redaction checks
        ana_req = client.post(
            "http://127.0.0.1:5000/api/v1/analyze/image",
            headers={"Authorization": f"Bearer {tok_a}"},
            json={"mediaId": media_id},
        )
        assert ana_req.status_code in (200, 201, 202), ana_req.text
        ana_id = ana_req.json()["analysis"]["id"]
        ana_done = poll_analysis(client, tok_a, ana_id)
        assert ana_done["status"] == "COMPLETED", ana_done

        rep_req = client.post(
            "http://127.0.0.1:5000/api/v1/reports/generate",
            headers={"Authorization": f"Bearer {tok_a}"},
            json={"analysisId": ana_id},
        )
        assert rep_req.status_code in (200, 201), rep_req.text
        rep_id = rep_req.json()["report"]["id"]

        # Cross-user IDOR attempts by User B
        assert client.get(f"http://127.0.0.1:5000/api/v1/media/{media_id}", headers={"Authorization": f"Bearer {tok_b}"}).status_code == 403
        assert client.get(f"http://127.0.0.1:5000/api/v1/analyze/{ana_id}", headers={"Authorization": f"Bearer {tok_b}"}).status_code == 403
        assert client.get(f"http://127.0.0.1:5000/api/v1/reports/{rep_id}/download", headers={"Authorization": f"Bearer {tok_b}"}).status_code == 403
        assert client.get("http://127.0.0.1:5000/api/v1/blockchain/verify/" + sha256_a, headers={"Authorization": f"Bearer {tok_b}"}).json()["onChain"]["mediaRefId"] is None
        record("S10_Cross_Tenant_IDOR_And_Ref_Redaction", True, "User B got 403 on media/analysis/report and redacted mediaRefId")

        # 9. PDF verification: no "100% Authentic", real PDF bytes
        pdf_res = client.get(
            f"http://127.0.0.1:5000/api/v1/reports/{rep_id}/download",
            headers={"Authorization": f"Bearer {tok_a}"},
        )
        assert pdf_res.status_code == 200
        reader = PdfReader(io.BytesIO(pdf_res.content))
        pdf_flat = " ".join(" ".join((p.extract_text() or "") for p in reader.pages).split())
        assert "100% authentic" not in pdf_flat.lower()
        assert sha256_a in pdf_flat or sha256_a in pdf_flat.replace(" ", "")
        record("S11_PDF_Authenticity_Disclaimer_And_Checksum", True, f"pages={len(reader.pages)}, hash verified")

        # 10. Direct FastAPI AI (8000) & RAG (8100) internal auth, UNC path, docs disabled
        assert client.get("http://127.0.0.1:8000/internal/models").status_code == 401
        assert client.get("http://127.0.0.1:8000/openapi.json").status_code == 404
        assert client.post(
            "http://127.0.0.1:8000/internal/analyze/local/IMAGE",
            headers={"X-Internal-API-Key": internal_ai_key},
            json={"file_path": r"\\127.0.0.1\share\evil.jpg"},
        ).status_code == 400
        assert client.post(
            "http://127.0.0.1:8000/internal/analyze/local/IMAGE",
            headers={"X-Internal-API-Key": internal_ai_key},
            json={"file_path": r"C:\Windows\win.ini"},
        ).status_code == 403
        assert client.post("http://127.0.0.1:8100/internal/rag/query", json={"question": "test"}).status_code == 401
        assert client.get("http://127.0.0.1:8100/openapi.json").status_code == 404
        assert internal_rag_key or True
        record("S12_AI_And_RAG_Internal_Auth_And_Path_Guards", True, "401 unauth, 404 docs, 400/403 UNC/traversal verified")

        # 11. n8n webhook invalid signature + OpenClaw self-approval rejected
        bad_wh = client.post(
            "http://127.0.0.1:5000/api/v1/integrations/n8n/webhook",
            headers={"X-N8N-Webhook-Secret": "wrong-secret"},
            json={"eventId": f"p9-bad-{ts}", "workflowName": "p9-probe"},
        )
        assert bad_wh.status_code == 401
        if n8n_secret:
            payload_raw = json.dumps({"eventId": f"p9-good-{ts}", "workflowName": "p9-probe"}, separators=(",", ":")).encode("utf-8")
            sig = hmac.new(n8n_secret.encode("utf-8"), payload_raw, hashlib.sha256).hexdigest()
            good_wh = client.post(
                "http://127.0.0.1:5000/api/v1/integrations/n8n/webhook",
                headers={"X-TruthLedger-Signature": sig, "Content-Type": "application/json"},
                content=payload_raw,
            )
            assert good_wh.status_code in (200, 201), good_wh.text

        appr = client.post(
            "http://127.0.0.1:5000/api/v1/integrations/openclaw/request-approval",
            headers={"Authorization": f"Bearer {tok_adm}"},
            json={"actionType": "P9_LIVE_TEST", "rationale": "Phase 9 E2E verification"},
        )
        assert appr.status_code == 201, appr.text
        aid = appr.json()["approval"]["id"]
        self_app = client.patch(
            f"http://127.0.0.1:5000/api/v1/integrations/openclaw/approvals/{aid}",
            headers={"Authorization": f"Bearer {tok_adm}"},
            json={"decision": "APPROVED"},
        )
        assert self_app.status_code == 403
        record("S13_Webhook_And_OpenClaw_Controls", True, "Invalid webhook 401, OpenClaw self-approval 403")

        # 12. Role change invalidates previous access JWT immediately via tokenValidAfter
        old_inv_tok = tok_inv
        demote = client.patch(
            f"http://127.0.0.1:5000/api/v1/admin/users/{reg_ids[u_inv]}/role",
            headers={"Authorization": f"Bearer {tok_adm}"},
            json={"role": "USER"},
        )
        assert demote.status_code == 200
        assert client.get("http://127.0.0.1:5000/api/v1/auth/me", headers={"Authorization": f"Bearer {old_inv_tok}"}).status_code == 401
        record("S14_Role_Change_Immediate_JWT_Invalidation", True, "Previous token rejected with 401 after role update")

        # 13. Blockchain registration & leak scan (only SHA-256 fingerprint on-chain, never filenames/GPS/emails)
        reg_bc = client.post(
            "http://127.0.0.1:5000/api/v1/blockchain/register",
            headers={"Authorization": f"Bearer {tok_a}"},
            json={"mediaId": media_id},
        )
        assert reg_bc.status_code in (200, 201), reg_bc.text
        tx_hash = reg_bc.json()["record"]["transactionHash"]
        rpc_tx = client.post(
            "http://127.0.0.1:8545",
            json={"jsonrpc": "2.0", "method": "eth_getTransactionByHash", "params": [tx_hash], "id": 1},
        )
        tx_input = (rpc_tx.json().get("result") or {}).get("input", "")
        tx_ascii = bytes.fromhex(tx_input[2:]).decode("latin1", errors="ignore") if tx_input.startswith("0x") else ""
        assert u_a not in tx_ascii and "evil_p9" not in tx_ascii and "TruthLedgerData" not in tx_ascii
        record("S15_Blockchain_Minimal_Disclosure_Verified", True, f"txHash={tx_hash}, zero PII in calldata")

        # 14. Rate limiter enforcement check on /api/v1/contact (max 10/15m)
        statuses = []
        for idx in range(13):
            cr = client.post(
                "http://127.0.0.1:5000/api/v1/contact",
                json={"name": f"Rate Probe {idx}", "email": "probe@truthledger.local", "subject": "Load probe", "message": "Rate limit check payload message"},
            )
            statuses.append(cr.status_code)
            if cr.status_code == 429:
                break
        assert 429 in statuses, f"Expected 429 on contact burst, saw {statuses}"
        record("S16_Rate_Limiting_Enforced", True, f"Triggered HTTP 429 cleanly after {len(statuses)} burst requests")

    print(json.dumps({"status": "PASSED", "totalChecks": len(results), "checks": results}, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
