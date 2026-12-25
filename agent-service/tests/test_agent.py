"""Runs without an API key. Database tests need a seeded MySQL and a running MongoDB."""
import base64
import io
from datetime import datetime, timedelta

import uuid

import httpx
import jwt
import pytest
from docx import Document
from fastapi.testclient import TestClient
from groq import BadRequestError
from langchain_core.messages import AIMessage

from app.agent import UNVERIFIED, Route, Verdict, answer, build_graph
from app.config import JWT_SECRET
from app.main import app, get_graph
from app.policy import return_eligibility
from app.seed_policies import POLICIES
from app.store import (delete_policy, load_history, replace_policies, save_policy, save_turn,
                       search_policy_docs)

NOW = datetime(2026, 1, 20)


@pytest.mark.parametrize(
    "status, delivered_days_ago, has_refund, eligible",
    [
        ("delivered", 2, False, True),
        ("delivered", 7, False, True),
        ("delivered", 8, False, False),
        ("delivered", 2, True, False),
        ("shipped", None, False, False),
        ("processing", None, False, False),
        ("cancelled", None, False, False),
    ],
)
def test_return_policy(status, delivered_days_ago, has_refund, eligible):
    delivered = None if delivered_days_ago is None else NOW - timedelta(days=delivered_days_ago)
    assert return_eligibility(status, delivered, has_refund, now=NOW)["eligible"] is eligible


class ScriptedModel:
    """Stands in for the real model: every call takes the next prepared reply."""

    def __init__(self, *replies):
        self.replies = list(replies)
        self.calls = []

    def bind_tools(self, tools):
        return self

    def with_structured_output(self, schema, **kwargs):
        model = self

        class Structured:
            def invoke(self, messages):
                return {"raw": AIMessage(""), "parsed": model.invoke(messages)}

        return Structured()

    def invoke(self, messages):
        self.calls.append(messages)
        return self.replies.pop(0)

    def saw(self, text):
        return any(text in str(m.content) for call in self.calls for m in call)


def tool_call(name, **args):
    return AIMessage("", tool_calls=[{"name": name, "args": args, "id": "call_1"}])


ORDER, POLICY, DONE = Route(next="order_agent"), Route(next="policy_agent"), Route(next="answer")
OK, NO = Verdict(approved=True, feedback=""), Verdict(approved=False, feedback="Unsupported claim.")


@pytest.fixture(scope="session", autouse=True)
def policies():
    replace_policies(POLICIES)


def test_supervisor_uses_both_specialists_then_reviews():
    model = ScriptedModel(
        ORDER, tool_call("check_return_eligibility", order_id=1), AIMessage("eligible"),
        POLICY, tool_call("search_policies", query="earbuds stopped working"), AIMessage("warranty"),
        DONE, AIMessage("Final reply"), OK,
    )
    result = answer(build_graph(model), "My earbuds broke", user_id=1)
    assert result["reply"] == "Final reply"
    assert result["agents"] == ["order_agent", "policy_agent"]
    assert result["tools_used"] == ["check_return_eligibility", "search_policies"]
    assert model.saw("Warranty Policy")


@pytest.mark.parametrize("name", ["get_order", "check_return_eligibility"])
def test_tools_cannot_reach_another_customers_order(name):
    model = ScriptedModel(
        ORDER, tool_call(name, order_id=5), AIMessage("none"), DONE, AIMessage("Not found."), OK
    )  # order 5 is Rohan's
    answer(build_graph(model), "Show order 5", user_id=1)
    assert model.saw("No order with that ID")


def test_a_specialist_is_never_run_twice():
    model = ScriptedModel(ORDER, AIMessage("notes"), ORDER, AIMessage("Reply"), OK)
    assert answer(build_graph(model), "hi", user_id=1)["agents"] == ["order_agent"]


def test_rejected_draft_is_rewritten_with_feedback():
    model = ScriptedModel(DONE, AIMessage("bad"), NO, AIMessage("good"), OK)
    assert answer(build_graph(model), "hi", user_id=1)["reply"] == "good"
    assert model.saw("Unsupported claim.")


def test_twice_rejected_draft_is_never_sent():
    model = ScriptedModel(DONE, AIMessage("bad"), NO, AIMessage("still bad"), None)
    assert answer(build_graph(model), "hi", user_id=1)["reply"] == UNVERIFIED


def test_cut_off_reply_runs_no_tools():
    refused = tool_call("get_order", order_id=1)
    refused.response_metadata = {"finish_reason": "length"}
    model = ScriptedModel(ORDER, refused, DONE, AIMessage("Sorry."), OK)
    assert answer(build_graph(model), "hi", user_id=1)["tools_used"] == []


def test_endless_tool_loop_is_stopped():
    loop = [tool_call("get_order", order_id=1) for _ in range(4)]
    model = ScriptedModel(ORDER, *loop, DONE, AIMessage("Reply"), OK)
    assert answer(build_graph(model), "loop", user_id=1)["reply"] == "Reply"
    assert model.saw("could not finish")


def test_history_is_private_to_its_user():
    chat = str(uuid.uuid4())
    save_turn(1, chat, "question", "reply")
    assert [m["text"] for m in load_history(1, chat)] == ["question", "reply"]
    assert load_history(2, chat) == []


def test_policy_search_finds_the_warranty():
    assert search_policy_docs("earbuds stopped working")[0]["title"] == "Warranty Policy"


def test_chat_requires_a_valid_token():
    client = TestClient(app)
    forged = jwt.encode({"sub": "1", "exp": 9999999999}, "wrong-secret-" * 3, algorithm="HS256")
    assert client.post("/chat", json={"message": "hi"}).status_code == 401
    res = client.post("/chat", json={"message": "hi"}, headers={"Authorization": f"Bearer {forged}"})
    assert res.status_code == 401
    assert JWT_SECRET


def test_chat_remembers_the_conversation():
    model = ScriptedModel(DONE, AIMessage("first reply"), OK, DONE, AIMessage("second reply"), OK)
    app.dependency_overrides[get_graph] = lambda: build_graph(model)
    try:
        client = TestClient(app)
        token = jwt.encode({"sub": "1", "exp": 9999999999}, JWT_SECRET, algorithm="HS256")
        headers = {"Authorization": f"Bearer {token}"}
        first = client.post("/chat", json={"message": "first question"}, headers=headers).json()
        second = client.post(
            "/chat",
            json={"message": "and then?", "conversation_id": first["conversation_id"]},
            headers=headers,
        ).json()
    finally:
        app.dependency_overrides.clear()
    assert second["reply"] == "second reply"
    assert any(m.content == "first question" for m in model.calls[-3])


def test_invalid_json_from_groq_is_retried():
    response = httpx.Response(400, request=httpx.Request("POST", "http://test"))
    broken = BadRequestError("json_validate_failed", response=response, body=None)

    class Flaky(ScriptedModel):
        def invoke(self, messages):
            reply = super().invoke(messages)
            if isinstance(reply, Exception):
                raise reply
            return reply

    model = Flaky(broken, DONE, AIMessage("Reply"), OK)
    assert answer(build_graph(model), "hi", user_id=1)["reply"] == "Reply"


def bearer(role):
    token = jwt.encode({"sub": "3", "role": role, "exp": 9999999999}, JWT_SECRET, algorithm="HS256")
    return {"Authorization": f"Bearer {token}"}


def test_admin_manages_policies():
    client = TestClient(app)
    admin = bearer("admin")
    long_text = "\n\n".join(["Filler paragraph. " * 40] * 3 + ["Zebra gift cards never expire."])
    document = {"title": "Gift Cards", "body": long_text}

    assert client.post("/admin/policies", json=document, headers=bearer("customer")).status_code == 403
    assert client.get("/admin/policies").status_code == 401
    assert client.post("/admin/policies", json=document, headers=admin).status_code == 200
    try:
        found = search_policy_docs("zebra")[0]
        assert found["title"].startswith("Gift Cards (part")
        assert len(found["body"]) <= 1500

        client.post("/admin/policies", json={**document, "body": "Short now."}, headers=admin)
        saved = client.get("/admin/policies", headers=admin).json()
        assert [p["body"] for p in saved if p["title"] == "Gift Cards"] == ["Short now."]
        assert all("Zebra" not in d["body"] for d in search_policy_docs("zebra"))

        big = "\n\n".join(["Filler paragraph. " * 40] * 300 + ["Quokka repairs are free."])
        assert len(big) > 200000
        assert client.post("/admin/policies", json={**document, "body": big}, headers=admin).status_code == 200
        assert "Quokka" in search_policy_docs("quokka")[0]["body"]
    finally:
        removed = client.post("/admin/policies/delete", json={"title": "Gift Cards"}, headers=admin)
    assert removed.status_code == 200
    assert all(p["title"] != "Gift Cards" for p in client.get("/admin/policies", headers=admin).json())


def test_search_understands_different_wording():
    # "guarantee" and "headphones" appear nowhere in the warranty policy.
    assert search_policy_docs("Is there a guarantee on headphones?", limit=1)[0]["title"] == "Warranty Policy"


def word_file(*paragraphs):
    document = Document()
    for text in paragraphs:
        document.add_paragraph(text)
    buffer = io.BytesIO()
    document.save(buffer)
    return buffer.getvalue()


def pdf_file(text):
    stream = f"BT /F1 12 Tf 72 720 Td ({text}) Tj ET".encode()
    objects = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R "
        b"/Resources << /Font << /F1 5 0 R >> >> >>",
        b"<< /Length %d >>\nstream\n%s\nendstream" % (len(stream), stream),
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ]
    out, offsets = b"%PDF-1.4\n", []
    for number, body in enumerate(objects, 1):
        offsets.append(len(out))
        out += b"%d 0 obj\n%s\nendobj\n" % (number, body)
    table = b"".join(b"%010d 00000 n \n" % offset for offset in offsets)
    return out + b"xref\n0 6\n0000000000 65535 f \n%strailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF" % (table, len(out))


@pytest.mark.parametrize("name, data", [
    ("rules.docx", word_file("Gift wrap costs 50 rupees.")),
    ("rules.pdf", pdf_file("Gift wrap costs 50 rupees.")),
])
def test_text_is_read_from_uploaded_files(name, data):
    client = TestClient(app)
    upload = {"name": name, "data": base64.b64encode(data).decode()}
    assert client.post("/admin/policies/extract", json=upload, headers=bearer("customer")).status_code == 403
    res = client.post("/admin/policies/extract", json=upload, headers=bearer("admin"))
    assert "Gift wrap costs 50 rupees." in res.json()["text"]


@pytest.mark.parametrize("name", ["broken.pdf", "old.doc"])
def test_unreadable_files_are_explained(name):
    upload = {"name": name, "data": base64.b64encode(b"not a real file").decode()}
    res = TestClient(app).post("/admin/policies/extract", json=upload, headers=bearer("admin"))
    assert res.status_code == 400


def test_a_word_match_does_not_hide_the_best_match_by_meaning():
    save_policy("Gift Wrap", "Gift wrapping costs 50 rupees per parcel.")
    try:
        # "pack" also matches "packaging" in other policies.
        found = search_policy_docs("can you pack my present nicely?")
        assert "Gift Wrap" in [d["title"] for d in found]
    finally:
        delete_policy("Gift Wrap")


def test_latest_chat_is_returned_only_to_its_owner():
    client = TestClient(app)
    chat = str(uuid.uuid4())
    save_turn(3, chat, "where is it?", "on the way")
    res = client.get("/chat/history", headers=bearer("customer")).json()  # bearer() is user 3
    assert res["conversation_id"] == chat
    assert [m["text"] for m in res["messages"]] == ["where is it?", "on the way"]
    assert client.get("/chat/history").status_code == 401
    other = jwt.encode({"sub": "99999", "exp": 9999999999}, JWT_SECRET, algorithm="HS256")
    assert client.get("/chat/history", headers={"Authorization": f"Bearer {other}"}).json()["messages"] == []
