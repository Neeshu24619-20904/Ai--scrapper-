# Career Radar

**Career Radar** is a local-first desktop opportunity intelligence engine that continuously discovers hackathons and competitive programming contests, ranks them against your personal resume and target role using local vector embeddings, generates concise Career ROI advisories via local LLMs, and streams high-signal matches in real time to frameless desktop widgets.

---

## Key Features

- **Multi-Source Async Scraping:** Concurrently ingests upcoming hackathons and coding contests from **Codeforces**, **Unstop**, and **Devpost** using `httpx.AsyncClient` with per-source fault isolation and recurring 4-hour background polling via `APScheduler`.
- **Local Semantic Vector Matching:** Encodes your target role, tech stack, and scraped opportunities locally into **384-dimensional embeddings** (`all-MiniLM-L6-v2`) and computes cosine similarity inside **PostgreSQL (`pgvector`)**.
- **Local AI Career ROI Advisories:** Connects automatically to a local **Ollama** instance (supporting both native Linux and WSL 2 host bridges, with deterministic fallback) to generate 2-sentence portfolio ROI takeaways for every matched opportunity.
- **Real-Time Bi-Directional Sync (`SSE`):** Broadcasts `new_opportunity` and `match_updated` events over FastAPI **Server-Sent Events (`/stream`)** so status changes (`Saved`, `Completed`, `Dismissed`) synchronize instantaneously across all desktop windows.
- **Tauri v2 Multi-Window Desktop Shell:**
  - **Control Plane (`/`):** Full dashboard to configure your target career vector, scrub the cosine similarity threshold, trigger manual scrapes, and manage your opportunity pipeline.
  - **Desktop Feed Widget (`/widgets/feed`):** Frameless, draggable, translucent glass card pinned to the desktop with search, category filters, expandable AI ROI drawers, and one-click actions.
  - **Urgent Countdown Pill (`/widgets/countdown`):** Compact floating capsule with a live `tabular-nums` timer tracking your nearest deadline or pinned event.
  - **Native Sidecar & Browser Integration:** Automatically spawns the FastAPI server if port `8000` is unbound, provides System Tray controls, and opens external event links directly in your default OS browser.

---

## Tech Stack

| Layer | Technologies |
| :--- | :--- |
| **Backend API** | Python 3.12+, FastAPI, Uvicorn, SQLAlchemy (Async), Pydantic, `APScheduler`, `httpx` |
| **Vector & Database** | PostgreSQL 16 + `pgvector` (Docker) |
| **Local AI / ML** | `sentence-transformers` (`all-MiniLM-L6-v2`), Ollama (`llama3` / local models) |
| **Frontend** | Next.js 16 (Static Export `output: "export"`), React, TypeScript, Tailwind CSS |
| **Desktop Shell** | Tauri v2 (Rust), WebView2 / WebKitGTK, System Tray, Multi-Window IPC |

---

## Project Structure

```text
career-radar/
├── docker-compose.yml              # PostgreSQL 16 + pgvector container (port 5433)
├── backend/
│   ├── requirements.txt            # Python dependencies
│   ├── .env.example                # Environment template
│   └── app/
│       ├── main.py                 # FastAPI routes, SSE /stream, APScheduler lifespan
│       ├── database.py             # Async SQLAlchemy engine & pgvector initialization
│       ├── ai/
│       │   ├── embeddings.py       # Local MiniLM-L6-v2 384-dim vectorizer
│       │   └── advisory.py         # Ollama Career ROI generator with host auto-discovery
│       ├── models/
│       │   └── tables.py           # UserProfile, Opportunity, OpportunityMatch ORM models
│       ├── schemas/
│       │   └── opportunity.py      # Normalized scraper Pydantic schemas
│       └── scrapers/
│           ├── codeforces.py       # Codeforces public contest API scraper
│           ├── unstop.py           # Unstop public hackathon API scraper
│           └── devpost.py          # Devpost hackathon API scraper
└── frontend/
    ├── next.config.ts              # Static export configuration for Tauri bundling
    ├── src/
    │   ├── app/
    │   │   ├── page.tsx            # Control Plane Dashboard (/)
    │   │   └── widgets/
    │   │       ├── feed/page.tsx   # Desktop Feed Widget (/widgets/feed)
    │   │       └── countdown/page.tsx # Urgent Countdown Pill (/widgets/countdown)
    │   ├── hooks/
    │   │   └── useCareerRadar.ts   # SSE listener, auto-reconnect & optimistic state
    │   └── lib/
    │       ├── api.ts              # Typed FastAPI client
    │       └── tauri.ts            # Tauri v2 window controls & external URL launcher
    └── src-tauri/
        ├── tauri.conf.json         # Multi-window geometry & transparency config
        ├── capabilities/
        │   └── default.json        # Tauri v2 window drag & visibility permissions
        └── src/
            └── lib.rs              # System tray, FastAPI sidecar spawner & browser command


## Quickstart

### Prerequisites (Ubuntu / WSL 2)

1. **Docker** (for PostgreSQL + `pgvector`)
2. **Python 3.12+**
3. **Node.js 20+ & npm**
4. **Rust & Cargo (`rustup`):**
   ```bash
   curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh
   source "$HOME/.cargo/env"
   ```
5. **Tauri v2 System Dependencies (Ubuntu / Debian):**
   ```bash
   sudo apt update
   sudo apt install -y libwebkit2gtk-4.1-dev build-essential curl wget file libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev
   ```
6. *(Optional)* **Ollama** running locally on port `11434` for AI-generated Career ROI advisories

1. Clone the Repository & Start PostgreSQL

git clone [https://github.com/Neeshu24619-20904/career-radar.git](https://github.com/Neeshu24619-20904/career-radar.git)
cd career-radar
docker compose up -d

2. Start the FastAPI Backend



cd backend
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
uvicorn app.main:app --reload --port 8000
Interactive API documentation is available at http://127.0.0.1:8000/docs.

3. Launch the Tauri v2 Desktop App
In a new terminal:

cd frontend
npm install
npx tauri dev


Note: If you only want to preview the UI in a standard web browser without Tauri windows, run npm run dev inside frontend/ and visit http://localhost:3000, http://localhost:3000/widgets/feed, and http://localhost:3000/widgets/countdown.


Method,Endpoint,Description
GET,/profile,"Fetch the active target role, resume summary, and similarity threshold"
POST,/profile,"Upsert profile, re-compute 384-d embedding, and re-score stored events"
POST,/ingest/run,"Trigger immediate scraping across Codeforces, Unstop, and Devpost"
GET,/matches,List ranked opportunities (?include_dismissed=true to include dismissed items)
PATCH,/matches/{match_id},"Update match status (unread, saved, completed, dismissed) and broadcast SSE"
GET,/stream,Server-Sent Events stream pushing real-time matches and status updates

Roadmap
[ ] Native Windows 11 WebView2 build with desktop wallpaper layer pinning (HWND_BOTTOM)

[ ] Additional opportunity scrapers (Kaggle competitions, GSoC, LFX Mentorship)

[ ] Automated .ics calendar export and deadline push notifications
