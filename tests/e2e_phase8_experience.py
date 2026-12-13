from __future__ import annotations

import hashlib
import io
import json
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
    eval_img = next(
        Path(r"D:\TruthLedgerData\eval_samples\Hemg__deepfake-and-real-images").glob("indep_REAL_*.jpg")
    )
    unique_bytes = eval_img.read_bytes() + f"\n<!--TL_P8_{int(time.time() * 1000)}-->".encode("ascii")
    expected_media_sha = hashlib.sha256(unique_bytes).hexdigest()

    with httpx.Client(trust_env=False, timeout=45.0) as client:
        # 1. Verify all service HTTP health endpoints
        services = {
            "frontend": client.get("http://127.0.0.1:5173").status_code,
            "backend": client.get("http://127.0.0.1:5000/api/v1/health").status_code,
            "fastapi": client.get("http://127.0.0.1:8000/health").status_code,
            "rag": client.get("http://127.0.0.1:8100/health").status_code,
            "mailpit": client.get("http://127.0.0.1:8025/api/v1/messages").status_code,
            "n8n": client.get("http://127.0.0.1:5678/healthz").status_code,
        }
        assert all(v == 200 for v in services.values()), f"Service health error: {services}"

        # 2. Authenticate Admin + User A + User B + Researcher + Investigator
        ts = int(time.time())
        pw = "Phase8LiveE2E!2026"
        u_a = f"p8live_u_{ts}@truthledger.local"
        u_b = f"p8live_b_{ts}@truthledger.local"
        u_res = f"p8live_res_{ts}@truthledger.local"
        u_inv = f"p8live_inv_{ts}@truthledger.local"

        reg_ids: dict[str, str] = {}
        for em in (u_a, u_b, u_res, u_inv):
            reg = client.post(
                "http://127.0.0.1:5000/api/v1/auth/register",
                json={"email": em, "fullName": em.split("@")[0], "password": pw},
            )
            assert reg.status_code == 201, reg.text
            reg_ids[em] = reg.json()["user"]["id"]

        tok_adm = client.post(
            "http://127.0.0.1:5000/api/v1/auth/login",
            json={"email": "admin@truthledger.local", "password": env.get("SEED_ADMIN_PASSWORD", "TruthLedgerAdmin!2026")},
        ).json()["accessToken"]

        # Promote Researcher & Investigator cleanly via admin API
        assert (
            client.patch(
                f"http://127.0.0.1:5000/api/v1/admin/users/{reg_ids[u_res]}/role",
                headers={"Authorization": f"Bearer {tok_adm}"},
                json={"role": "RESEARCHER"},
            ).status_code
            == 200
        )
        assert (
            client.patch(
                f"http://127.0.0.1:5000/api/v1/admin/users/{reg_ids[u_inv]}/role",
                headers={"Authorization": f"Bearer {tok_adm}"},
                json={"role": "INVESTIGATOR"},
            ).status_code
            == 200
        )

        tok_a = client.post("http://127.0.0.1:5000/api/v1/auth/login", json={"email": u_a, "password": pw}).json()["accessToken"]
        tok_b = client.post("http://127.0.0.1:5000/api/v1/auth/login", json={"email": u_b, "password": pw}).json()["accessToken"]
        tok_res = client.post("http://127.0.0.1:5000/api/v1/auth/login", json={"email": u_res, "password": pw}).json()["accessToken"]
        tok_inv = client.post("http://127.0.0.1:5000/api/v1/auth/login", json={"email": u_inv, "password": pw}).json()["accessToken"]

        # 3. Upload media + AI analysis + Digital Forensics + Blockchain status check
        t0 = time.perf_counter()
        up = client.post(
            "http://127.0.0.1:5000/api/v1/media/upload",
            headers={"Authorization": f"Bearer {tok_a}"},
            files={"file": ("phase8_probe.jpg", unique_bytes, "image/jpeg")},
        )
        assert up.status_code == 201, up.text
        media_id = up.json()["media"]["id"]
        assert up.json()["media"]["sha256Hash"] == expected_media_sha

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
        assert for_res.status_code == 200

        bc_state = client.get(
            f"http://127.0.0.1:5000/api/v1/blockchain/records/{media_id}",
            headers={"Authorization": f"Bearer {tok_a}"},
        )
        assert bc_state.status_code == 200
        assert bc_state.json()["networkInfo"]["isLocalDevelopmentChain"] is True

        # 4. Generate & download PDF report, verify PDF SHA-256 checksum matches stored + downloaded bytes
        t_rep_start = time.perf_counter()
        rep_gen = client.post(
            "http://127.0.0.1:5000/api/v1/reports/generate",
            headers={"Authorization": f"Bearer {tok_a}"},
            json={"analysisId": ana_done["id"]},
        )
        rep_gen_ms = round((time.perf_counter() - t_rep_start) * 1000, 1)
        assert rep_gen.status_code == 201, rep_gen.text
        report_obj = rep_gen.json()["report"]
        report_id = report_obj["id"]
        expected_pdf_sha = report_obj["pdfSha256Hash"]
        assert len(expected_pdf_sha) == 64

        pdf_dl = client.get(
            f"http://127.0.0.1:5000/api/v1/reports/{report_id}/download",
            headers={"Authorization": f"Bearer {tok_a}"},
        )
        assert pdf_dl.status_code == 200
        actual_pdf_sha = hashlib.sha256(pdf_dl.content).hexdigest()
        assert actual_pdf_sha == expected_pdf_sha
        assert pdf_dl.headers.get("x-report-sha256") == expected_pdf_sha

        pdf_text = " ".join(
            (page.extract_text() or "" for page in PdfReader(io.BytesIO(pdf_dl.content)).pages)
        )
        pdf_flat = " ".join(pdf_text.split())
        assert "100% authentic" not in pdf_flat.lower()
        assert "Final Findings" in pdf_flat
        assert "Disclaimer:" in pdf_flat

        # 5. Check In-App Notifications + Mailpit Email Delivery
        # Give BullMQ email-notifications worker ~2s to finish SMTP delivery to Mailpit
        notif_resp = None
        for _ in range(12):
            nr = client.get("http://127.0.0.1:5000/api/v1/notifications?page=1&limit=20", headers={"Authorization": f"Bearer {tok_a}"})
            assert nr.status_code == 200
            notif_resp = nr.json()
            has_rep_notif = any(n["type"] == "REPORT_GENERATED" for n in notif_resp["notifications"])
            if has_rep_notif:
                break
            time.sleep(0.5)
        assert notif_resp and notif_resp["unreadCount"] >= 2

        # Verify Mailpit captured real emails addressed to u_a
        mailpit_msgs = []
        for _ in range(10):
            mp = client.get("http://127.0.0.1:8025/api/v1/messages?limit=50")
            assert mp.status_code == 200
            mailpit_msgs = [
                m
                for m in mp.json().get("messages", [])
                if any(u_a == (rcpt.get("Address") or "") for rcpt in m.get("To", []))
            ]
            if any("Analysis Complete" in m.get("Subject", "") for m in mailpit_msgs) and any(
                "Verification Report Ready" in m.get("Subject", "") for m in mailpit_msgs
            ):
                break
            time.sleep(0.5)
        assert len(mailpit_msgs) >= 3, f"Expected >=3 Mailpit emails for {u_a}, got {len(mailpit_msgs)}"
        for m in mailpit_msgs:
            assert "100% authentic" not in json.dumps(m).lower()

        # Mark notification read & test notification preferences persistence
        first_notif_id = notif_resp["notifications"][0]["id"]
        assert (
            client.patch(
                f"http://127.0.0.1:5000/api/v1/notifications/{first_notif_id}/read",
                headers={"Authorization": f"Bearer {tok_a}"},
            ).status_code
            == 200
        )
        assert (
            client.patch(
                "http://127.0.0.1:5000/api/v1/notifications/preferences",
                headers={"Authorization": f"Bearer {tok_a}"},
                json={"securityAlerts": False},
            ).status_code
            == 400
        )
        assert (
            client.patch(
                "http://127.0.0.1:5000/api/v1/notifications/preferences",
                headers={"Authorization": f"Bearer {tok_a}"},
                json={"reportReady": False},
            ).status_code
            == 200
        )
        assert (
            client.get(
                "http://127.0.0.1:5000/api/v1/notifications/preferences",
                headers={"Authorization": f"Bearer {tok_a}"},
            ).json()["preferences"]["reportReady"]
            is False
        )

        # 6. Check all 4 role dashboards + measured dashboard latency + pagination + RBAC
        t_dash = time.perf_counter()
        u_ov = client.get("http://127.0.0.1:5000/api/v1/dashboard/overview", headers={"Authorization": f"Bearer {tok_a}"})
        dash_ms = round((time.perf_counter() - t_dash) * 1000, 1)
        assert u_ov.status_code == 200 and u_ov.json()["stats"]["reportsCount"] >= 1

        res_ov = client.get("http://127.0.0.1:5000/api/v1/research/overview", headers={"Authorization": f"Bearer {tok_res}"})
        assert res_ov.status_code == 200 and res_ov.json()["anonymized"] is True

        inv_cases = client.get("http://127.0.0.1:5000/api/v1/cases", headers={"Authorization": f"Bearer {tok_inv}"})
        assert inv_cases.status_code == 200

        adm_dash = client.get("http://127.0.0.1:5000/api/v1/admin/dashboard", headers={"Authorization": f"Bearer {tok_adm}"})
        adm_health = client.get("http://127.0.0.1:5000/api/v1/admin/system-health", headers={"Authorization": f"Bearer {tok_adm}"})
        assert adm_dash.status_code == 200 and adm_health.status_code == 200
        assert adm_health.json()["rag"]["connected"] is True
        assert adm_health.json()["smtp"]["reachable"] is True

        # Cross-user checks
        assert client.get(f"http://127.0.0.1:5000/api/v1/reports/{report_id}", headers={"Authorization": f"Bearer {tok_b}"}).status_code == 403
        assert client.get("http://127.0.0.1:5000/api/v1/admin/dashboard", headers={"Authorization": f"Bearer {tok_inv}"}).status_code == 403

        # Audit logs & paginated analysis history
        aud = client.get("http://127.0.0.1:5000/api/v1/admin/audit-logs?q=REPORT_DOWNLOADED", headers={"Authorization": f"Bearer {tok_adm}"})
        assert aud.status_code == 200 and len(aud.json()["auditLogs"]) >= 1
        hist = client.get(f"http://127.0.0.1:5000/api/v1/analysis/history?q=phase8_probe&page=1&limit=5", headers={"Authorization": f"Bearer {tok_a}"})
        assert hist.status_code == 200 and len(hist.json()["analyses"]) >= 1

        total_e2e_ms = round((time.perf_counter() - t0) * 1000, 1)
        print(
            json.dumps(
                {
                    "E2E_PHASE8_ALL_PASSED": True,
                    "services": services,
                    "media_sha256": expected_media_sha,
                    "pdf_sha256": actual_pdf_sha,
                    "mailpit_messages_for_user": len(mailpit_msgs),
                    "report_generation_ms": rep_gen_ms,
                    "dashboard_overview_ms": dash_ms,
                    "total_flow_ms": total_e2e_ms,
                    "ai_prediction": ana_done["prediction"],
                },
                indent=2,
            )
        )
        return 0


if __name__ == "__main__":
    raise SystemExit(main())
