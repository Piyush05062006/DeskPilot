import jwt
import pytest
from fastapi.testclient import TestClient
from langchain_core.messages import AIMessage

from app.agent import Route, answer, build_graph
from app.config import JWT_SECRET
from app.db import _run
from app.main import app
from app.refunds import decide_refund, get_workflow, submit_refund
from tests.test_agent import DONE, NO, OK, ScriptedModel, tool_call


@pytest.fixture(autouse=True)
def no_refunds():
    _run("DELETE FROM refunds", ())


def rows():
    row, _ = _run("SELECT COUNT(*) AS n, MAX(id) AS id, MAX(status) AS status, "
                  "MAX(approved_by) AS admin, MAX(amount) AS amount FROM refunds", ())
    return row


def test_request_waits_for_an_admin():
    assert submit_refund(1, 1, "broken")["submitted"]
    assert (rows()["status"], rows()["admin"], rows()["amount"]) == ("pending", None, 2499)
    assert get_workflow().get_state({"configurable": {"thread_id": "refund-1"}}).next == ("approval",)


@pytest.mark.parametrize("approve, status", [(True, "approved"), (False, "rejected")])
def test_admin_decision_resumes_after_a_restart(approve, status):
    submit_refund(1, 1, "broken")
    get_workflow.cache_clear()  # like restarting the server
    assert decide_refund(rows()["id"], 3, approve) == (status, None)
    assert (rows()["status"], rows()["admin"]) == (status, 3)


def test_a_refund_is_decided_only_once():
    submit_refund(1, 1, "broken")
    decide_refund(rows()["id"], 3, False)
    assert decide_refund(rows()["id"], 3, True) == (None, 409)
    assert rows()["status"] == "rejected"


def test_no_duplicate_ineligible_or_foreign_requests():
    assert not submit_refund(2, 1, "late")["submitted"]  # window closed
    assert not submit_refund(5, 1, "not mine")["submitted"]  # Rohan's order
    assert submit_refund(1, 1, "broken")["submitted"]
    assert not submit_refund(1, 1, "again")["submitted"]
    assert rows()["n"] == 1


def test_only_admins_can_decide():
    submit_refund(1, 1, "broken")
    client = TestClient(app)
    url = f"/admin/refunds/{rows()['id']}/decision"

    def post(user, role):
        token = jwt.encode({"sub": user, "role": role, "exp": 9999999999}, JWT_SECRET, "HS256")
        return client.post(url, json={"approve": True}, headers={"Authorization": f"Bearer {token}"})

    assert post("1", "customer").status_code == 403
    assert rows()["status"] == "pending"
    assert post("3", "admin").json()["status"] == "approved"


def test_customer_is_told_about_a_request_even_if_the_draft_fails_review():
    model = ScriptedModel(
        Route(next="action_agent"), tool_call("request_refund", order_id=1, reason="broken"),
        # no second routing call: the graph goes straight to the writer
        AIMessage("submitted"), AIMessage("Refunded!"), NO, AIMessage("Refunded!"), NO,
    )
    result = answer(build_graph(model), "Refund order 1, it broke", user_id=1)
    assert "waiting for admin approval" in result["reply"]
    assert result["tools_used"] == ["request_refund"]
    assert rows()["status"] == "pending"
