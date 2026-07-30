# Nexus AI — Full-Stack AI Chat Application

A ChatGPT-like application built with **React + Vite** (frontend) and **Python FastAPI** (backend), powered by the **Google Gemini API**. Features real-time streaming responses, multi-chat management, and graceful 503 retry handling.

## Project Structure

```
├── frontend/          # React + Vite
│   ├── src/
│   │   ├── App.jsx      # Main chat component (streaming + retry logic)
│   │   ├── App.css      # Component styles
│   │   ├── Particles.jsx # Animated background
│   │   ├── index.css    # Global design tokens
│   │   └── main.jsx     # Entry point
│   ├── Dockerfile
│   ├── package.json
│   └── vite.config.js
├── backend/           # Python FastAPI
│   ├── main.py        # API server
│   ├── requirements.txt
│   ├── .env.example
│   └── Dockerfile
├── docker-compose.yml
├── .gitignore
└── README.md
```

---

## Local Development

### Prerequisites

- **Node.js** ≥ 18
- **Python** ≥ 3.10
- A **Google AI Studio** API key → [Get one here](https://aistudio.google.com/apikey)

### 1. Backend

```bash
cd backend

# Create virtual environment
python -m venv venv
venv\Scripts\activate        # Windows
# source venv/bin/activate   # macOS / Linux

# Install dependencies
pip install -r requirements.txt

# Create .env file
copy .env.example .env       # Windows
# cp .env.example .env       # macOS / Linux

# Add your API key to .env
# GOOGLE_API_KEY=your_key_here

# Start the server
uvicorn main:app --reload --port 8000
```

### 2. Frontend

```bash
cd frontend
npm install
npm run dev
```

Open **http://localhost:5173** — the frontend proxies `/api` calls to the backend.

---

## Docker

### Build & Run

```bash
# Set your API key
export GOOGLE_API_KEY=your_key_here        # Linux / macOS
# $env:GOOGLE_API_KEY="your_key_here"      # PowerShell

# Start both services
docker compose up --build
```

- **Frontend**: http://localhost:3000
- **Backend**: http://localhost:8000

> **Note:** When running with Docker, update the API URL in `App.jsx` from `/api/chat` to `http://localhost:8000/api/chat` (or use a reverse proxy / nginx).

---

## AWS App Runner Deployment

### Option A: From Source (GitHub)

1. Push this repo to GitHub.
2. Go to **AWS App Runner** → **Create service**.
3. Select **Source code repository** → connect your GitHub repo.
4. Create **two services** (one per folder):

   **Backend service:**
   - Source directory: `backend/`
   - Runtime: Python 3
   - Build command: `pip install -r requirements.txt`
   - Start command: `uvicorn main:app --host 0.0.0.0 --port 8000`
   - Port: `8000`
   - Environment variable: `GOOGLE_API_KEY` = your key

   **Frontend service:**
   - Source directory: `frontend/`
   - Runtime: Node.js
   - Build command: `npm install && npm run build`
   - Start command: `npx serve -s dist -l 3000`
   - Port: `3000`

5. Update the frontend `API_URL` to point to the backend service URL.

### Option B: From Docker Image (ECR)

1. Build & push images to **Amazon ECR**:

   ```bash
   # Authenticate
   aws ecr get-login-password --region us-east-1 | docker login --username AWS --password-stdin <account>.dkr.ecr.us-east-1.amazonaws.com

   # Backend
   docker build -t ai-chat-backend ./backend
   docker tag ai-chat-backend:latest <account>.dkr.ecr.us-east-1.amazonaws.com/ai-chat-backend:latest
   docker push <account>.dkr.ecr.us-east-1.amazonaws.com/ai-chat-backend:latest

   # Frontend
   docker build -t ai-chat-frontend ./frontend
   docker tag ai-chat-frontend:latest <account>.dkr.ecr.us-east-1.amazonaws.com/ai-chat-frontend:latest
   docker push <account>.dkr.ecr.us-east-1.amazonaws.com/ai-chat-frontend:latest
   ```

2. Create App Runner services from the ECR images.
3. Set `GOOGLE_API_KEY` as an environment variable on the backend service.

---

## Gemini Configuration

The backend uses **real-time streaming** via `generate_content_stream()` for token-by-token delivery:

| Setting              | Value                 |
| -------------------- | --------------------- |
| Model                | `gemini-3.5-flash`    |
| Max output tokens    | 600                   |
| Temperature          | 0.3                   |
| Streaming            | Yes (chunked SSE)     |
| History sent         | Current message only  |

> **503 Retry:** If Gemini returns HTTP 503 / UNAVAILABLE, the frontend shows a friendly "busy" message with a **Try Again** button instead of a raw error.

---

## License

MIT
