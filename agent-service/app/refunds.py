"""Refund approval workflow: record -> wait for an admin -> apply.

The paused graph is saved in MongoDB, so it survives a server restart.
"""
from functools import lru_cache
from typing import TypedDict

from langgraph.checkpoint.mongodb import MongoDBSaver
from langgraph.graph import END, START, StateGraph
from langgraph.types import Command, interrupt
from pymongo import MongoClient

from .config import MONGO_DB, MONGO_URI
from .db import create_pending_refund, fetch_order, get_refund, resolve_refund
from .policy import return_eligibility


class RefundState(TypedDict, total=False):
    order_id: int
    user_id: int
    reason: str
    refund_id: int
    approve: bool
    admin_id: int
    applied: bool


def record(state: RefundState):
    # Separate node: on resume, the paused node runs again, so it must not insert rows.
    return {"refund_id": create_pending_refund(state["order_id"], state["user_id"], state["reason"])}


def approval(state: RefundState):
    decision = interrupt({"refund_id": state["refund_id"]})
    return {"approve": decision["approve"], "admin_id": decision["admin_id"]}


def apply(state: RefundState):
    return {"applied": resolve_refund(state["refund_id"], state["admin_id"], state["approve"])}


@lru_cache
def get_workflow():
    graph = StateGraph(RefundState)
    graph.add_node("record", record)
    graph.add_node("approval", approval)
    graph.add_node("apply", apply)
    graph.add_edge(START, "record")
    graph.add_edge("record", "approval")
    graph.add_edge("approval", "apply")
    graph.add_edge("apply", END)
    saver = MongoDBSaver(MongoClient(MONGO_URI, serverSelectionTimeoutMS=5000), db_name=MONGO_DB)
    return graph.compile(checkpointer=saver)


def _thread(order_id: int):
    return {"configurable": {"thread_id": f"refund-{order_id}"}}


def submit_refund(order_id: int, user_id: int, reason: str) -> dict:
    order = fetch_order(order_id, user_id)
    if order is None:
        return {"submitted": False, "message": "No such order on this account."}
    check = return_eligibility(order["status"], order["delivered_at"], bool(order["refund_status"]))
    if not check["eligible"]:
        return {"submitted": False, "message": check["reason"]}
    get_workflow().invoke(
        {"order_id": order_id, "user_id": user_id, "reason": reason[:500]}, _thread(order_id)
    )
    return {
        "submitted": True,
        "message": f"Refund request for order {order_id} (INR {order['total']}) was submitted "
        "and is waiting for admin approval. No money has been refunded yet.",
    }


def decide_refund(refund_id: int, admin_id: int, approve: bool):
    """Resume the paused graph. Returns (new status or None, error code or None)."""
    refund = get_refund(refund_id)
    if refund is None:
        return None, 404
    if refund["status"] != "pending":
        return None, 409

    workflow, config = get_workflow(), _thread(refund["order_id"])
    saved = workflow.get_state(config)
    if not saved.next or saved.values.get("refund_id") != refund_id:
        # The row exists but its paused graph was lost: start it again.
        workflow.invoke(
            {k: refund[k] for k in ("order_id", "user_id", "reason")}, config
        )
    result = workflow.invoke(Command(resume={"approve": approve, "admin_id": admin_id}), config)
    if not result.get("applied"):
        return None, 409
    return ("approved" if approve else "rejected"), None
