"""MongoDB: policy documents (with their vectors) and chat history."""
from datetime import datetime, timezone
from functools import lru_cache
from itertools import chain, zip_longest

import numpy as np
from pymongo import DESCENDING, MongoClient

from .config import MONGO_DB, MONGO_URI
from .embeddings import embed_documents, embed_query

HISTORY_LIMIT = 10

_db = MongoClient(MONGO_URI, serverSelectionTimeoutMS=5000)[MONGO_DB]


CHUNK_SIZE = 1500


def ensure_policy_index():
    # Text search fails without this index, even on an empty collection.
    _db.policies.create_index([("title", "text"), ("body", "text")])


def split_text(text: str, size: int = CHUNK_SIZE):
    """Break a long document at paragraphs, so a search returns only the relevant part."""
    chunks = [""]
    for paragraph in text.replace("\r\n", "\n").split("\n\n"):
        paragraph = paragraph.strip()
        while len(paragraph) > size:
            cut = paragraph.rfind(" ", 0, size)
            cut = cut if cut > 0 else size
            chunks.append(paragraph[:cut])
            paragraph = paragraph[cut:].strip()
        if chunks[-1] and len(chunks[-1]) + len(paragraph) + 2 > size:
            chunks.append("")
        chunks[-1] = f"{chunks[-1]}\n\n{paragraph}".strip()
    return [c for c in chunks if c]


def _named(title: str):
    return {"$or": [{"document": title}, {"title": title, "document": {"$exists": False}}]}


def save_policy(title: str, body: str):
    """Add a document, or replace the one with the same title."""
    chunks = split_text(body)
    ensure_policy_index()
    docs = [
        {"document": title, "title": title if len(chunks) == 1 else f"{title} (part {n})", "body": c}
        for n, c in enumerate(chunks, 1)
    ]
    # Embed before deleting, so a failure keeps the old version.
    for doc, vector in zip(docs, embed_documents([f"{d['title']}\n{d['body']}" for d in docs])):
        doc["vector"] = vector
    _db.policies.delete_many(_named(title))
    _db.policies.insert_many(docs)


def delete_policy(title: str) -> bool:
    return _db.policies.delete_many(_named(title)).deleted_count > 0


def list_policies():
    documents = {}
    for d in _db.policies.find().sort("_id"):
        documents.setdefault(d.get("document", d["title"]), []).append(d["body"])
    return [{"title": t, "body": "\n\n".join(parts)} for t, parts in sorted(documents.items())]


def _embed_missing():
    """Give every chunk a vector, including ones saved before search by meaning existed."""
    missing = list(_db.policies.find({"vector": {"$exists": False}}, {"title": 1, "body": 1}))
    if missing:
        vectors = embed_documents([f"{d['title']}\n{d['body']}" for d in missing])
        for d, vector in zip(missing, vectors):
            _db.policies.update_one({"_id": d["_id"]}, {"$set": {"vector": vector}})


def search_policy_docs(query: str, limit: int = 3):
    """Ranks chunks by meaning and by shared words, and takes from both."""
    ensure_policy_index()
    _embed_missing()
    chunks = list(_db.policies.find({}, {"title": 1, "body": 1, "vector": 1}))
    if not chunks:
        return []
    similarity = np.array([d["vector"] for d in chunks]) @ np.array(embed_query(query))
    by_meaning = [chunks[i]["_id"] for i in np.argsort(-similarity)]
    score = {"$meta": "textScore"}
    by_words = [
        d["_id"]
        for d in _db.policies.find({"$text": {"$search": query}}, {"score": score}).sort([("score", score)])
    ]
    # Take turns, so the best match by meaning is kept even if it shares no word with the question.
    turns = chain.from_iterable(zip_longest(by_meaning[:limit], by_words[:limit]))
    best = [key for key in dict.fromkeys(turns) if key is not None][:limit]
    documents = {d["_id"]: d for d in chunks}
    return [{"title": documents[k]["title"], "body": documents[k]["body"]} for k in best]


def load_history(user_id: int, conversation_id: str):
    """Oldest first. Filtering by user_id stops one user reading another's chat."""
    cursor = _db.messages.find(
        {"user_id": user_id, "conversation_id": conversation_id}, {"_id": 0, "role": 1, "text": 1}
    )
    return list(cursor.sort("_id", DESCENDING).limit(HISTORY_LIMIT))[::-1]


def latest_conversation(user_id: int, limit: int = 50):
    """The user's most recent chat, oldest message first, for showing it again after a reload."""
    last = _db.messages.find_one({"user_id": user_id}, sort=[("_id", DESCENDING)])
    if last is None:
        return {"conversation_id": None, "messages": []}
    cursor = _db.messages.find(
        {"user_id": user_id, "conversation_id": last["conversation_id"]}, {"_id": 0, "role": 1, "text": 1}
    )
    messages = list(cursor.sort("_id", DESCENDING).limit(limit))[::-1]
    return {"conversation_id": last["conversation_id"], "messages": messages}


@lru_cache
def _ensure_message_index():
    _db.messages.create_index([("user_id", 1), ("conversation_id", 1)])


def save_turn(user_id: int, conversation_id: str, question: str, reply: str):
    base = {
        "user_id": user_id,
        "conversation_id": conversation_id,
        "created_at": datetime.now(timezone.utc),
    }
    _ensure_message_index()
    _db.messages.insert_many(
        [{**base, "role": "user", "text": question}, {**base, "role": "assistant", "text": reply}]
    )


def replace_policies(docs):
    _db.policies.delete_many({})
    _db.policies.insert_many([dict(d) for d in docs])
    ensure_policy_index()
    _db.messages.create_index([("user_id", 1), ("conversation_id", 1)])
