"""FastAPI service. Run: uvicorn app.main:app --port 8000"""
import base64
import binascii
import logging
import os
import uuid
from functools import lru_cache

import jwt
from fastapi import Depends, FastAPI, HTTPException
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from groq import RateLimitError
from pydantic import BaseModel, ConfigDict, Field
from pymongo.errors import PyMongoError

from .agent import answer, build_graph
from .config import JWT_SECRET
from .documents import UnreadableFile, extract_text
from .refunds import decide_refund
from .store import delete_policy, latest_conversation, list_policies, load_history, save_policy, save_turn

app = FastAPI(title="DeskPilot agent service")
bearer = HTTPBearer(auto_error=False)
log = logging.getLogger("deskpilot")


class ChatRequest(BaseModel):
    message: str = Field(min_length=1, max_length=1000)
    conversation_id: uuid.UUID | None = None


def token_claims(creds: HTTPAuthorizationCredentials | None = Depends(bearer)) -> dict:
    """Verify the token again here, so this service never trusts a user ID sent by a caller."""
    if creds is None:
        raise HTTPException(401, "Login required")
    try:
        payload = jwt.decode(
            creds.credentials, JWT_SECRET, algorithms=["HS256"], options={"require": ["exp", "sub"]}
        )
        return {"user_id": int(payload["sub"]), "role": payload.get("role")}
    except (jwt.InvalidTokenError, ValueError):
        raise HTTPException(401, "Invalid or expired token")


def current_user_id(claims: dict = Depends(token_claims)) -> int:
    return claims["user_id"]


def current_admin_id(claims: dict = Depends(token_claims)) -> int:
    if claims["role"] != "admin":
        raise HTTPException(403, "Admins only")
    return claims["user_id"]


@lru_cache
def get_graph():
    if not os.getenv("GROQ_API_KEY"):
        raise HTTPException(503, "The assistant is not configured: add GROQ_API_KEY to .env")
    return build_graph()


@app.get("/health")
def health():
    return {"status": "ok"}


@app.get("/chat/history")
def history(user_id: int = Depends(current_user_id)):
    return latest_conversation(user_id)


@app.post("/chat")
def chat(body: ChatRequest, user_id: int = Depends(current_user_id), graph=Depends(get_graph)):
    conversation_id = str(body.conversation_id or uuid.uuid4())
    try:
        history = load_history(user_id, conversation_id)
        result = answer(graph, body.message, user_id, history)
    except RateLimitError:
        log.warning("Groq rate limit reached")
        raise HTTPException(429, "The AI has reached its usage limit. Please try again later.")
    except Exception:
        log.exception("Agent run failed")
        raise HTTPException(502, "The assistant is unavailable right now")
    try:
        save_turn(user_id, conversation_id, body.message, result["reply"])
    except PyMongoError:
        log.exception("Could not save chat history")  # the answer is still worth returning
    return {**result, "conversation_id": conversation_id}


class Decision(BaseModel):
    approve: bool


@app.post("/admin/refunds/{refund_id}/decision")
def decide(refund_id: int, body: Decision, admin_id: int = Depends(current_admin_id)):
    status, error = decide_refund(refund_id, admin_id, body.approve)
    if error:
        raise HTTPException(error, "Refund not found" if error == 404 else "Refund already decided")
    return {"refund_id": refund_id, "status": status}


class PolicyTitle(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)
    title: str = Field(min_length=1, max_length=100)


class Upload(BaseModel):
    name: str = Field(min_length=1, max_length=255)
    data: str = Field(min_length=1, max_length=14_000_000)  # base64, about 10 MB of file


@app.post("/admin/policies/extract")
def extract(upload: Upload, admin_id: int = Depends(current_admin_id)):
    try:
        return {"text": extract_text(upload.name, base64.b64decode(upload.data, validate=True))}
    except binascii.Error:
        raise HTTPException(400, "The file did not arrive correctly")
    except UnreadableFile as error:
        raise HTTPException(400, str(error))


class Policy(PolicyTitle):
    body: str = Field(min_length=1, max_length=500000)


@app.get("/admin/policies")
def policies(admin_id: int = Depends(current_admin_id)):
    return list_policies()


@app.post("/admin/policies")
def put_policy(policy: Policy, admin_id: int = Depends(current_admin_id)):
    save_policy(policy.title, policy.body)
    return {"title": policy.title}


@app.post("/admin/policies/delete")
def remove_policy(policy: PolicyTitle, admin_id: int = Depends(current_admin_id)):
    if not delete_policy(policy.title):
        raise HTTPException(404, "Policy not found")
    return {"title": policy.title}
