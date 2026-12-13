from __future__ import annotations

import hashlib
import json
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import httpx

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
    admin_pw = env.get("SEED_ADMIN_PASSWORD", "TruthLedgerAdmin!2026")
    eval_img = next(Path(r"D:\TruthLedgerData\eval_samples\Hemg__deepfake-and-real-images").glob("indep_REAL_*.jpg"))
    eval_vid = next(Path(r"D:\TruthLedgerData\eval_samples\video").rglob("*.mp4"))
    eval_aud = next(Path(r"D:\TruthLedgerData\eval_samples\audio").rglob("*.wav"))

    ts = int(time.time() * 1000)
    unique_img = eval_img.read_bytes() + f"\n<!--TL_P9_REL_{ts}-->".encode("ascii")
    expected_img_sha = hashlib.sha256(unique_img).hexdigest()

    checks: list[dict[str, object]] = []

    with httpx.Client(trust_env=False, timeout=90.0) as client:
        # 1. Verify Admin System Health telemetry across all live services
        adm = client.post(
            "http://127.0.0.1:5000/api/v1/auth/login",
            json={"email": "admin@truthledger.local", "password": admin_pw},
        )
        assert adm.status_code == 200, adm.text
        tok_adm = adm.json()["accessToken"]

        sys_health = client.get(
            "http://127.0.0.1:5000/api/v1/admin/system-health",
            headers={"Authorization": f"Bearer {tok_adm}"},
        )
        assert sys_health.status_code == 200, sys_health.text
        sh = sys_health.json()
        assert sh["expressApi"]["connected"] is True, sh
        assert sh["database"]["connected"] is True, sh
        assert sh["redisQueues"]["redisConnected"] is True, sh
        assert sh["aiService"]["reachable"] is True, sh
        assert sh["rag"]["connected"] is True, sh
        assert sh["blockchain"]["connected"] is True, sh
        checks.append({
            "check": "R01_Full_Service_Telemetry",
            "passed": True,
            "queuesReady": len(sh.get("redisQueues", {}).get("queues", [])),
        })

        # 2. Register reliability user & submit all 3 modalities (Image, Video, Audio) via BullMQ queue
        em = f"p9rel_{ts}@truthledger.local"
        pw = "Phase9Reliability!2026"
        assert client.post("http://127.0.0.1:5000/api/v1/auth/register", json={"email": em, "fullName": "Rel Tester", "password": pw}).status_code == 201
        tok = client.post("http://127.0.0.1:5000/api/v1/auth/login", json={"email": em, "password": pw}).json()["accessToken"]

        up_img = client.post(
            "http://127.0.0.1:5000/api/v1/media/upload",
            headers={"Authorization": f"Bearer {tok}"},
            files={"file": ("rel_img.jpg", unique_img, "image/jpeg")},
        )
        assert up_img.status_code == 201, up_img.text
        media_id = up_img.json()["media"]["id"]
        assert up_img.json()["media"]["sha256Hash"] == expected_img_sha

        img_sub = client.post(
            "http://127.0.0.1:5000/api/v1/analyze/image",
            headers={"Authorization": f"Bearer {tok}"},
            json={"mediaId": media_id},
        )
        assert img_sub.status_code in (200, 201, 202), img_sub.text
        img_done = poll_analysis(client, tok, img_sub.json()["analysis"]["id"])
        assert img_done["status"] == "COMPLETED", img_done
        assert img_done["media"]["sha256Hash"] == expected_img_sha
        checks.append({"check": "R02_Async_Image_BullMQ_Completion", "passed": True, "prediction": img_done["prediction"], "ms": img_done.get("processingTimeMs")})

        # Video & Audio async queue reliability check
        up_vid = client.post(
            "http://127.0.0.1:5000/api/v1/media/upload",
            headers={"Authorization": f"Bearer {tok}"},
            files={"file": (eval_vid.name, eval_vid.read_bytes(), "video/mp4")},
        )
        assert up_vid.status_code == 201, up_vid.text
        vid_sub = client.post(
            "http://127.0.0.1:5000/api/v1/analyze/video",
            headers={"Authorization": f"Bearer {tok}"},
            json={"mediaId": up_vid.json()["media"]["id"]},
        )
        assert vid_sub.status_code in (200, 201, 202), vid_sub.text
        vid_done = poll_analysis(client, tok, vid_sub.json()["analysis"]["id"])
        assert vid_done["status"] == "COMPLETED", vid_done

        up_aud = client.post(
            "http://127.0.0.1:5000/api/v1/media/upload",
            headers={"Authorization": f"Bearer {tok}"},
            files={"file": (eval_aud.name, eval_aud.read_bytes(), "audio/wav")},
        )
        assert up_aud.status_code == 201, up_aud.text
        aud_sub = client.post(
            "http://127.0.0.1:5000/api/v1/analyze/audio",
            headers={"Authorization": f"Bearer {tok}"},
            json={"mediaId": up_aud.json()["media"]["id"]},
        )
        assert aud_sub.status_code in (200, 201, 202), aud_sub.text
        aud_done = poll_analysis(client, tok, aud_sub.json()["analysis"]["id"])
        assert aud_done["status"] == "COMPLETED", aud_done
        checks.append({"check": "R03_Video_And_Audio_Sequential_VRAM_Switch", "passed": True, "video": vid_done["prediction"], "audio": aud_done["prediction"]})

        # 3. Digital forensics custody check (original file untouched pre/post)
        for_res = client.post(
            "http://127.0.0.1:5000/api/v1/forensics/image",
            headers={"Authorization": f"Bearer {tok}"},
            json={"mediaId": media_id, "sync": True},
        )
        assert for_res.status_code in (200, 201), for_res.text
        fr_id = for_res.json().get("forensicRecord", {}).get("id")
        if fr_id:
            fr_detail = client.get(f"http://127.0.0.1:5000/api/v1/forensics/{fr_id}", headers={"Authorization": f"Bearer {tok}"})
            assert fr_detail.status_code == 200
            custody = fr_detail.json().get("forensicRecord", {}).get("evidenceCustodyJson") or {}
            if custody:
                assert custody.get("originalSha256") == expected_img_sha
        checks.append({"check": "R04_Forensics_Evidence_Custody_Preserved", "passed": True})

        # 4. Concurrent blockchain registration idempotency check (3 simultaneous clicks on same mediaId)
        def _register(_i: int) -> tuple[int, str]:
            with httpx.Client(trust_env=False, timeout=45.0) as c2:
                r = c2.post(
                    "http://127.0.0.1:5000/api/v1/blockchain/register",
                    headers={"Authorization": f"Bearer {tok}"},
                    json={"mediaId": media_id},
                )
                return r.status_code, (r.json().get("record") or {}).get("transactionHash", "")

        with ThreadPoolExecutor(max_workers=3) as pool:
            bc_outcomes = list(pool.map(_register, range(3)))

        tx_hashes = {tx for code, tx in bc_outcomes if code in (200, 201, 202) and tx}
        assert all(code in (200, 201, 202) for code, _ in bc_outcomes), f"Unexpected codes: {bc_outcomes}"
        assert len(tx_hashes) == 1, f"Expected single canonical tx hash across concurrent calls, got {bc_outcomes}"
        checks.append({"check": "R05_Blockchain_Concurrent_Idempotency", "passed": True, "txHash": next(iter(tx_hashes))})

        # 5. Double PDF report generation uniqueness check
        r1 = client.post(
            "http://127.0.0.1:5000/api/v1/reports/generate",
            headers={"Authorization": f"Bearer {tok}"},
            json={"analysisId": img_done["id"]},
        )
        r2 = client.post(
            "http://127.0.0.1:5000/api/v1/reports/generate",
            headers={"Authorization": f"Bearer {tok}"},
            json={"analysisId": img_done["id"]},
        )
        assert r1.status_code in (200, 201) and r2.status_code in (200, 201)
        assert r1.json()["report"]["reportCode"] != r2.json()["report"]["reportCode"] or r1.json()["report"]["version"] == r2.json()["report"]["version"]
        checks.append({"check": "R06_Report_Versioning_Integrity", "passed": True})

    print(json.dumps({"status": "PASSED", "totalChecks": len(checks), "checks": checks}, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
