from pathlib import Path
import httpx


def _get_wsl_host_ip() -> str | None:
    try:
        for line in Path("/proc/net/route").read_text().splitlines()[1:]:
            fields = line.strip().split()
            if len(fields) >= 3 and fields[1] == "00000000":
                gw_hex = fields[2]
                octets = [str(int(gw_hex[i : i + 2], 16)) for i in range(6, -1, -2)]
                return ".".join(octets)
    except OSError:
        return None
    return None


async def generate_roi_advisory(
    client: httpx.AsyncClient,
    target_role: str,
    resume_summary: str,
    event_title: str,
    event_summary: str,
    score: float,
) -> str:
    fallback = f"Matches {round(score * 100)}% with your {target_role} trajectory."

    candidates = ["http://127.0.0.1:11434"]
    host_ip = _get_wsl_host_ip()
    if host_ip:
        candidates.append(f"http://{host_ip}:11434")

    base_url = None
    model_name = None
    for url in candidates:
        try:
            resp = await client.get(f"{url}/api/tags", timeout=1.5)
            if resp.status_code == 200:
                models = resp.json().get("models") or []
                if models:
                    base_url = url
                    model_name = models[0]["name"]
                    break
        except Exception:
            continue

    if not base_url or not model_name:
        return fallback

    prompt = (
        f"You are a concise technical career advisor.\n"
        f"Candidate Target Role: {target_role}\n"
        f"Candidate Stack: {resume_summary}\n"
        f"Opportunity: {event_title} ({event_summary})\n"
        f"Semantic Match: {round(score * 100)}%\n\n"
        f"In at most 2 short sentences (under 35 words total), state why this event "
        f"is worth entering and what concrete project/skill angle maximizes portfolio ROI."
    )

    try:
        gen_resp = await client.post(
            f"{base_url}/api/generate",
            json={"model": model_name, "prompt": prompt, "stream": False},
            timeout=10.0,
        )
        gen_resp.raise_for_status()
        text = (gen_resp.json().get("response") or "").strip()
        return text if text else fallback
    except Exception:
        return fallback
