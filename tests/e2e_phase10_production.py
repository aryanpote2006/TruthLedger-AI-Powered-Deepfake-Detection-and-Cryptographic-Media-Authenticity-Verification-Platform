from __future__ import annotations

import base64
import concurrent.futures
import hashlib
import hmac
import io
import json
import re
import struct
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


def compute_totp(secret_b32: str, interval: int = 30) -> str:
    padded = secret_b32.strip().upper()
    padded += "=" * ((8 - len(padded) % 8) % 8)
    key = base64.b32decode(padded)
    counter = int(time.time() // interval)
    msg = struct.pack(">Q", counter)
    digest = hmac.new(key, msg, hashlib.sha1).digest()
    offset = digest[-1] & 0x0F
    code_int = (struct.unpack(">I", digest[offset : offset + 4])[0] & 0x7FFFFFFF) % 1_000_000
    return f"{code_int:06d}"


def poll_analysis(client: httpx.Client, token: str, analysis_id: str, timeout: float = 120.0) -> dict:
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
    admin_pw = env.get("SEED_ADMIN_PASSWORD", "TruthLedgerAdmin!2026")

    eval_img = next(Path(r"D:\TruthLedgerData\eval_samples\Hemg__deepfake-and-real-images").glob("indep_REAL_*.jpg"))
    eval_vid = next(Path(r"D:\TruthLedgerData\eval_samples\video").rglob("*.mp4"))
    eval_aud = next(Path(r"D:\TruthLedgerData\eval_samples\audio").rglob("*.wav"))

    nonce = int(time.time() * 1000)
    img_bytes = eval_img.read_bytes() + f"\n<!--TL_P10_{nonce}-->".encode("ascii")
    img_sha = hashlib.sha256(img_bytes).hexdigest()

    results: list[dict[str, object]] = []

    def step(name: str, detail: str) -> None:
        results.append({"step": name, "passed": True, "detail": detail})

    with httpx.Client(trust_env=False, timeout=45.0) as client:
        # 1. All 7 HTTP / RPC service endpoints reachable
        endpoints = {
            "frontend": client.get("http://127.0.0.1:5173").status_code,
            "backend_health": client.get("http://127.0.0.1:5000/api/v1/health").status_code,
            "ai_health": client.get("http://127.0.0.1:8000/health").status_code,
            "rag_health": client.get("http://127.0.0.1:8100/health").status_code,
            "mailpit": client.get("http://127.0.0.1:8025/api/v1/messages").status_code,
            "n8n": client.get("http://127.0.0.1:5678/healthz").status_code,
        }
        assert all(code == 200 for code in endpoints.values()), f"Service health failed: {endpoints}"
        h_body = client.get("http://127.0.0.1:5000/api/v1/health").json()
        assert h_body["components"] == {"database": "connected", "aiService": "connected", "redis": "connected"}, h_body
        assert h_body["diagnostics"]["queuesReady"] == 6
        assert "dbLatencyMs" in h_body["diagnostics"]
        rpc = client.post(
            "http://127.0.0.1:8545",
            json={"jsonrpc": "2.0", "method": "eth_chainId", "params": [], "id": 1},
        )
        assert rpc.status_code == 200 and int(rpc.json()["result"], 16) == 31337
        step("01_All_Services_Healthy", json.dumps(endpoints))

        # 2. Concurrent /api/v1/health benchmark (verify Stage 10.6 optimization)
        def _probe(_idx: int) -> float:
            with httpx.Client(trust_env=False, timeout=10.0) as c_probe:
                t0 = time.perf_counter()
                resp = c_probe.get("http://127.0.0.1:5000/api/v1/health")
                assert resp.status_code == 200
                return (time.perf_counter() - t0) * 1000.0

        with concurrent.futures.ThreadPoolExecutor(max_workers=10) as pool:
            latencies = sorted(pool.map(_probe, range(20)))
        p50 = round(latencies[len(latencies) // 2], 1)
        p95 = round(latencies[int(len(latencies) * 0.95)], 1)
        pmax = round(latencies[-1], 1)
        assert p95 < 1500.0, f"Concurrent health p95 exceeded threshold: {p95} ms"
        step("02_Health_Concurrency_Benchmark", f"n=20 p50={p50}ms p95={p95}ms max={pmax}ms")

        # 3. Verify AI models manifest + pinned checksums live via internal API
        unauth_models = client.get("http://127.0.0.1:8000/internal/models")
        assert unauth_models.status_code in (401, 403), unauth_models.text
        auth_models = client.get(
            "http://127.0.0.1:8000/internal/models",
            headers={"X-Internal-API-Key": internal_ai_key},
        )
        assert auth_models.status_code == 200
        mods = auth_models.json()["models"]
        assert len(mods) == 4
        assert all(m.get("weights_present") and m.get("pinned_sha256") for m in mods)
        step("03_AI_Manifest_Pinned_Live", f"4/4 models report weights_present & pinned_sha256")

        # 4. User registration -> Mailpit verification email -> verify-email -> /auth/me
        pw = "Phase10ProdE2E!2026"
        u_a = f"p10_user_{nonce}@truthledger.local"
        u_b = f"p10_other_{nonce}@truthledger.local"
        reg_a = client.post(
            "http://127.0.0.1:5000/api/v1/auth/register",
            json={"email": u_a, "fullName": "Phase 10 Investigator", "password": pw},
        )
        assert reg_a.status_code == 201, reg_a.text
        reg_b = client.post(
            "http://127.0.0.1:5000/api/v1/auth/register",
            json={"email": u_b, "fullName": "Phase 10 Bystander", "password": pw},
        )
        assert reg_b.status_code == 201, reg_b.text

        verify_token = None
        for _ in range(15):
            mp = client.get("http://127.0.0.1:8025/api/v1/messages?limit=50").json().get("messages", [])
            for msg in mp:
                if any(rcpt.get("Address") == u_a for rcpt in msg.get("To", [])):
                    detail = client.get(f"http://127.0.0.1:8025/api/v1/message/{msg['ID']}").json()
                    body_blob = f"{detail.get('Text', '')} {detail.get('HTML', '')}"
                    m = re.search(r"verifyToken=([A-Za-z0-9_-]{16,})", body_blob)
                    if m:
                        verify_token = m.group(1)
                        break
            if verify_token:
                break
            time.sleep(0.5)
        assert verify_token, f"Verification email never arrived in Mailpit for {u_a}"

        ver_res = client.post(
            "http://127.0.0.1:5000/api/v1/auth/verify-email",
            json={"token": verify_token},
        )
        assert ver_res.status_code == 200, ver_res.text

        tok_a = client.post("http://127.0.0.1:5000/api/v1/auth/login", json={"email": u_a, "password": pw}).json()["accessToken"]
        tok_b = client.post("http://127.0.0.1:5000/api/v1/auth/login", json={"email": u_b, "password": pw}).json()["accessToken"]
        me_a = client.get("http://127.0.0.1:5000/api/v1/auth/me", headers={"Authorization": f"Bearer {tok_a}"})
        assert me_a.status_code == 200 and me_a.json()["user"]["emailVerified"] is True
        step("04_Email_Verification_Via_Mailpit", f"verified email for {u_a}")

        # 5. Two-Factor Auth (setup -> TOTP verify enable -> old token revoked -> recovery code login)
        setup_2fa = client.post(
            "http://127.0.0.1:5000/api/v1/auth/2fa/setup",
            headers={"Authorization": f"Bearer {tok_a}"},
            json={"password": pw},
        )
        assert setup_2fa.status_code == 200, setup_2fa.text
        totp_code = compute_totp(setup_2fa.json()["secret"])
        enable_2fa = client.post(
            "http://127.0.0.1:5000/api/v1/auth/2fa/enable",
            headers={"Authorization": f"Bearer {tok_a}"},
            json={"totpCode": totp_code},
        )
        assert enable_2fa.status_code == 200, enable_2fa.text
        recovery_codes = enable_2fa.json()["recoveryCodes"]
        assert len(recovery_codes) == 8

        # Old token MUST be revoked immediately upon enabling 2FA
        old_check = client.get("http://127.0.0.1:5000/api/v1/auth/me", headers={"Authorization": f"Bearer {tok_a}"})
        assert old_check.status_code == 401

        # Password-only login must require 2FA without issuing accessToken
        no_2fa = client.post("http://127.0.0.1:5000/api/v1/auth/login", json={"email": u_a, "password": pw})
        assert no_2fa.status_code == 200 and no_2fa.json().get("requiresTwoFactor") is True and "accessToken" not in no_2fa.json(), no_2fa.text

        # Recovery-code login succeeds cleanly and invalidates reused code
        rec_login = client.post(
            "http://127.0.0.1:5000/api/v1/auth/login",
            json={"email": u_a, "password": pw, "recoveryCode": recovery_codes[0]},
        )
        assert rec_login.status_code == 200, rec_login.text
        tok_a = rec_login.json()["accessToken"]
        reuse_rec = client.post(
            "http://127.0.0.1:5000/api/v1/auth/login",
            json={"email": u_a, "password": pw, "recoveryCode": recovery_codes[0]},
        )
        assert reuse_rec.status_code == 401
        step("05_Two_Factor_And_SingleUse_Recovery", "2FA enabled, old JWT revoked, single-use recovery code enforced")

        # 6. Upload + AI Analysis (Image, Video, Audio) via BullMQ + GPU/Manifest
        up_img = client.post(
            "http://127.0.0.1:5000/api/v1/media/upload",
            headers={"Authorization": f"Bearer {tok_a}"},
            files={"file": ("p10_sample.jpg", img_bytes, "image/jpeg")},
        )
        assert up_img.status_code == 201, up_img.text
        img_id = up_img.json()["media"]["id"]
        assert up_img.json()["media"]["sha256Hash"] == img_sha

        ana_img = client.post(
            "http://127.0.0.1:5000/api/v1/analyze/image",
            headers={"Authorization": f"Bearer {tok_a}"},
            json={"mediaId": img_id},
        )
        assert ana_img.status_code == 202
        done_img = poll_analysis(client, tok_a, ana_img.json()["analysis"]["id"])
        assert done_img["status"] == "COMPLETED"
        assert "100% authentic" not in json.dumps(done_img).lower()

        up_vid = client.post(
            "http://127.0.0.1:5000/api/v1/media/upload",
            headers={"Authorization": f"Bearer {tok_a}"},
            files={"file": (eval_vid.name, eval_vid.read_bytes(), "video/mp4")},
        )
        assert up_vid.status_code == 201, up_vid.text
        ana_vid = client.post(
            "http://127.0.0.1:5000/api/v1/analyze/video",
            headers={"Authorization": f"Bearer {tok_a}"},
            json={"mediaId": up_vid.json()["media"]["id"]},
        )
        assert ana_vid.status_code == 202
        done_vid = poll_analysis(client, tok_a, ana_vid.json()["analysis"]["id"])
        assert done_vid["status"] == "COMPLETED"

        up_aud = client.post(
            "http://127.0.0.1:5000/api/v1/media/upload",
            headers={"Authorization": f"Bearer {tok_a}"},
            files={"file": (eval_aud.name, eval_aud.read_bytes(), "audio/wav")},
        )
        assert up_aud.status_code == 201, up_aud.text
        ana_aud = client.post(
            "http://127.0.0.1:5000/api/v1/analyze/audio",
            headers={"Authorization": f"Bearer {tok_a}"},
            json={"mediaId": up_aud.json()["media"]["id"]},
        )
        assert ana_aud.status_code == 202
        done_aud = poll_analysis(client, tok_a, ana_aud.json()["analysis"]["id"])
        assert done_aud["status"] == "COMPLETED"
        step(
            "06_Multimodal_AI_Queue_Processing",
            f"image={done_img['prediction']} video={done_vid['prediction']} audio={done_aud['prediction']}",
        )

        # 7. Digital Forensics + Hardhat Blockchain Register & Verify + Report Download
        for_res = client.post(
            "http://127.0.0.1:5000/api/v1/forensics/image",
            headers={"Authorization": f"Bearer {tok_a}"},
            json={"mediaId": img_id, "sync": True},
        )
        assert for_res.status_code == 200 and for_res.json()["forensicRecord"]["status"] == "COMPLETED"

        bc_reg = client.post(
            "http://127.0.0.1:5000/api/v1/blockchain/register",
            headers={"Authorization": f"Bearer {tok_a}"},
            json={"mediaId": img_id},
        )
        assert bc_reg.status_code in (200, 201), bc_reg.text
        tx_hash = bc_reg.json()["record"]["transactionHash"]
        assert bc_reg.json()["record"]["status"] == "CONFIRMED"

        bc_ver = client.post(
            "http://127.0.0.1:5000/api/v1/blockchain/verify",
            headers={"Authorization": f"Bearer {tok_a}"},
            json={"mediaId": img_id, "transactionHash": tx_hash},
        )
        assert bc_ver.status_code == 200 and bc_ver.json()["outcome"] == "REGISTERED_AND_VERIFIED"

        rep_res = client.post(
            "http://127.0.0.1:5000/api/v1/reports/generate",
            headers={"Authorization": f"Bearer {tok_a}"},
            json={"analysisId": done_img["id"]},
        )
        assert rep_res.status_code == 201, rep_res.text
        rep_id = rep_res.json()["report"]["id"]
        pdf_res = client.get(
            f"http://127.0.0.1:5000/api/v1/reports/{rep_id}/download",
            headers={"Authorization": f"Bearer {tok_a}"},
        )
        assert pdf_res.status_code == 200
        pdf_text = " ".join(p.extract_text() or "" for p in PdfReader(io.BytesIO(pdf_res.content)).pages)
        assert "100% authentic" not in pdf_text.lower()
        assert tx_hash in "".join(pdf_text.split())
        step("07_Forensics_Blockchain_PDF_Report", f"tx={tx_hash} reportSha={hashlib.sha256(pdf_res.content).hexdigest()[:16]}...")

        # 8. RBAC + IDOR + Admin Monitoring + Dashboards
        assert client.get("http://127.0.0.1:5000/api/v1/admin/dashboard", headers={"Authorization": f"Bearer {tok_a}"}).status_code == 403
        assert client.get(f"http://127.0.0.1:5000/api/v1/media/{img_id}", headers={"Authorization": f"Bearer {tok_b}"}).status_code == 403
        assert client.get(f"http://127.0.0.1:5000/api/v1/reports/{rep_id}/download", headers={"Authorization": f"Bearer {tok_b}"}).status_code == 403

        tok_adm = client.post(
            "http://127.0.0.1:5000/api/v1/auth/login",
            json={"email": "admin@truthledger.local", "password": admin_pw},
        ).json()["accessToken"]
        adm_dash = client.get("http://127.0.0.1:5000/api/v1/admin/dashboard", headers={"Authorization": f"Bearer {tok_adm}"})
        assert adm_dash.status_code == 200 and adm_dash.json()["stats"]["analyses"]["total"] >= 3
        adm_health = client.get("http://127.0.0.1:5000/api/v1/admin/system-health", headers={"Authorization": f"Bearer {tok_adm}"})
        assert adm_health.status_code == 200

        # User dashboard & notifications check
        u_dash = client.get("http://127.0.0.1:5000/api/v1/dashboard/overview", headers={"Authorization": f"Bearer {tok_a}"})
        assert u_dash.status_code == 200 and u_dash.json()["stats"]["mediaCount"] >= 3
        u_notifs = client.get("http://127.0.0.1:5000/api/v1/notifications?page=1&limit=20", headers={"Authorization": f"Bearer {tok_a}"})
        assert u_notifs.status_code == 200 and len(u_notifs.json().get("notifications", [])) >= 1
        step("08_RBAC_IDOR_Dashboards_Notifications", "IDOR & role elevation blocked; User & Admin dashboards + notifications HTTP 200")

        # 9. Refresh-token rotation, reuse revocation, forgot/reset password via Mailpit & audit logs
        login_b = client.post("http://127.0.0.1:5000/api/v1/auth/login", json={"email": u_b, "password": pw})
        assert login_b.status_code == 200
        rt_1 = login_b.json()["refreshToken"]
        rot = client.post("http://127.0.0.1:5000/api/v1/auth/refresh", json={"refreshToken": rt_1})
        assert rot.status_code == 200, rot.text
        rt_2 = rot.json()["refreshToken"]
        assert rt_2 != rt_1
        # Replay old rotated refresh token -> must revoke entire family (401 REFRESH_TOKEN_REUSED)
        reused = client.post("http://127.0.0.1:5000/api/v1/auth/refresh", json={"refreshToken": rt_1})
        assert reused.status_code == 401
        rt_2_after = client.post("http://127.0.0.1:5000/api/v1/auth/refresh", json={"refreshToken": rt_2})
        assert rt_2_after.status_code == 401

        forgot = client.post("http://127.0.0.1:5000/api/v1/auth/forgot-password", json={"email": u_b})
        assert forgot.status_code == 200
        reset_tok = None
        for _ in range(15):
            mp = client.get("http://127.0.0.1:8025/api/v1/messages?limit=50").json().get("messages", [])
            for msg in mp:
                if any(rcpt.get("Address") == u_b for rcpt in msg.get("To", [])):
                    detail = client.get(f"http://127.0.0.1:8025/api/v1/message/{msg['ID']}").json()
                    body_blob = f"{detail.get('Text', '')} {detail.get('HTML', '')}"
                    m = re.search(r"resetToken=([A-Za-z0-9_-]{16,})", body_blob)
                    if m:
                        reset_tok = m.group(1)
                        break
            if reset_tok:
                break
            time.sleep(0.5)
        assert reset_tok, f"Password reset email never arrived in Mailpit for {u_b}"
        new_pw = "Phase10ResetPass!2026"
        rst = client.post(
            "http://127.0.0.1:5000/api/v1/auth/reset-password",
            json={"token": reset_tok, "newPassword": new_pw},
        )
        assert rst.status_code == 200, rst.text
        assert client.post("http://127.0.0.1:5000/api/v1/auth/login", json={"email": u_b, "password": pw}).status_code == 401
        assert client.post("http://127.0.0.1:5000/api/v1/auth/login", json={"email": u_b, "password": new_pw}).status_code == 200

        # Audit logs recorded critical events
        audits = client.get("http://127.0.0.1:5000/api/v1/admin/audit-logs?page=1&limit=30", headers={"Authorization": f"Bearer {tok_adm}"})
        assert audits.status_code == 200
        actions = {a["action"] for a in audits.json().get("auditLogs", [])}
        assert "AUTH_REFRESH_REUSE_DETECTED" in actions or "AUTH_PASSWORD_RESET_COMPLETED" in actions, actions
        step("09_Refresh_Rotation_Password_Reset_AuditLogs", f"Refresh reuse revoked family; password reset verified; audit actions recorded")

    print(json.dumps({"passed": True, "totalSteps": len(results), "steps": results}, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
