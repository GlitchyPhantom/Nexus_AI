import os
import time
import asyncio
from collections import defaultdict
from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse, FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel
from groq import Groq

load_dotenv()

app = FastAPI(title="Gemini Chat API")

# CORS — allow frontend origins
app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:5173", "http://localhost:3000"],
    allow_methods=["*"],
    allow_headers=["*"],
)

# ---------- Gemini client ----------
API_KEY = os.getenv("GROQ_API_KEY")

if not API_KEY:
    raise RuntimeError("GROQ_API_KEY is not set in .env")

client = Groq(api_key=API_KEY)
MODEL = "llama-3.3-70b-versatile"
print("API:", API_KEY[:10])
print("MODEL:", MODEL)

# Keep responses short to save tokens/quota
GENERATION_CONFIG = {
    "max_output_tokens": 1000,      # ~225 words max — enough for short answers
    "temperature": 0.3,
}

SYSTEM_INSTRUCTION = (
    "You are Nexus AI, a helpful and knowledgeable assistant. "
    "Follow these guidelines:\n"
    "1. Give clear, well-structured, and complete responses.\n"
    "2. Use proper formatting — headings, bullet points, numbered lists when appropriate.\n"
    "3. For EMAILS: Write complete, professional emails with proper structure (subject, greeting, body, closing).\n"
    "4. For CODE: Include brief explanations with code blocks.\n"
    "5. For SUMMARIES: Be thorough but avoid unnecessary repetition.\n"
    "6. NEVER add filler phrases like 'Sure!', 'Of course!', 'Great question!'.\n"
    "7. NEVER repeat the user's question back to them.\n"
    "8. Go straight to the answer. Be direct but detailed."
)



# ==========================================
# RATE LIMITER — Protects your free quota
# ==========================================
class RateLimiter:
    """
    Simple in-memory rate limiter.
    Tracks requests per IP to stay within Google AI Studio free limits.

    Free tier limits for gemini-2.0-flash-lite:
      - 30 RPM  (requests per minute)
      - 1500 RPD (requests per day)
    We use conservative limits to stay safe:
      - 15 RPM per user (half of total, allows multiple users)
      - 500 RPD per user
    """

    def __init__(self, rpm_limit=15, rpd_limit=500):
        self.rpm_limit = rpm_limit
        self.rpd_limit = rpd_limit
        # { ip: [timestamp, timestamp, ...] }
        self.minute_requests = defaultdict(list)
        self.day_requests = defaultdict(list)

    def _clean_old(self, ip: str):
        now = time.time()
        # Keep only requests from the last 60 seconds
        self.minute_requests[ip] = [
            t for t in self.minute_requests[ip] if now - t < 60
        ]
        # Keep only requests from the last 24 hours
        self.day_requests[ip] = [
            t for t in self.day_requests[ip] if now - t < 86400
        ]

    def check(self, ip: str) -> dict:
        """Returns {allowed: bool, reason: str, retry_after: int}"""
        self._clean_old(ip)

        rpm_count = len(self.minute_requests[ip])
        rpd_count = len(self.day_requests[ip])

        if rpm_count >= self.rpm_limit:
            wait = 60 - (time.time() - self.minute_requests[ip][0])
            return {
                "allowed": False,
                "reason": f"Rate limit: {self.rpm_limit} requests/minute exceeded. Try again in {int(wait)}s.",
                "retry_after": int(wait),
            }

        if rpd_count >= self.rpd_limit:
            wait = 86400 - (time.time() - self.day_requests[ip][0])
            hours = int(wait // 3600)
            return {
                "allowed": False,
                "reason": f"Daily limit: {self.rpd_limit} requests/day exceeded. Resets in ~{hours}h.",
                "retry_after": int(wait),
            }

        return {"allowed": True, "reason": "", "retry_after": 0}

    def record(self, ip: str):
        now = time.time()
        self.minute_requests[ip].append(now)
        self.day_requests[ip].append(now)

    def get_usage(self, ip: str) -> dict:
        self._clean_old(ip)
        return {
            "requests_this_minute": len(self.minute_requests[ip]),
            "requests_today": len(self.day_requests[ip]),
            "rpm_limit": self.rpm_limit,
            "rpd_limit": self.rpd_limit,
        }


rate_limiter = RateLimiter(rpm_limit=15, rpd_limit=500)


# ---------- Request schema ----------
class ChatRequest(BaseModel):
    message: str


# ---------- Streaming endpoint ----------
@app.post("/api/chat")
async def chat(req: ChatRequest, request: Request):
    if not req.message.strip():
        raise HTTPException(status_code=400, detail="Message cannot be empty.")

    # Truncate very long inputs to save input tokens
    user_message = req.message.strip()[:2000]

    # Rate limit check
    ip = request.client.host if request.client else "unknown"
    check = rate_limiter.check(ip)
    if not check["allowed"]:
        raise HTTPException(
            status_code=429,
            detail=check["reason"],
            headers={"Retry-After": str(check["retry_after"])},
        )

    # Record this request
    rate_limiter.record(ip)

    def stream():
        try:
            response = client.chat.completions.create(
                model=MODEL,
                messages=[
                    {"role": "system", "content": SYSTEM_INSTRUCTION},
                    {"role": "user", "content": user_message},
                ],
                max_tokens=GENERATION_CONFIG["max_output_tokens"],
                temperature=GENERATION_CONFIG["temperature"],
                stream=True,
            )
            for chunk in response:
                content = chunk.choices[0].delta.content
                if content:
                    yield content
        except Exception as e:
            error_msg = str(e)
            print(f"[GROQ ERROR] {error_msg}")
            yield f"\n[Error: {error_msg}]"

    return StreamingResponse(stream(), media_type="text/plain")


# ---------- Usage stats endpoint ----------
@app.get("/api/usage")
async def usage(request: Request):
    """Check how much quota you've used today."""
    ip = request.client.host if request.client else "unknown"
    return rate_limiter.get_usage(ip)


# ---------- Health check ----------
@app.get("/health")
async def health():
    return {"status": "ok"}


# ---------- Serve React frontend (production) ----------
if os.path.exists("static"):
    app.mount("/assets", StaticFiles(directory="static/assets"), name="assets")

    @app.get("/{full_path:path}")
    async def serve_react(full_path: str):
        return FileResponse("static/index.html")
