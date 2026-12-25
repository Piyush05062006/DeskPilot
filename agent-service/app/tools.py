"""Tools the model may call. The model picks order_id; it never picks the user."""
import json
from dataclasses import dataclass

from langchain_core.tools import tool
from langgraph.prebuilt import ToolRuntime

from .db import fetch_order
from .policy import return_eligibility
from .refunds import submit_refund
from .store import search_policy_docs


@dataclass
class Context:
    user_id: int


NOT_FOUND = "No order with that ID exists on this customer's account."


@tool
def get_order(order_id: int, runtime: ToolRuntime[Context]) -> str:
    """Look up one of the customer's orders: status, total, dates and items. Amounts are in INR."""
    order = fetch_order(order_id, runtime.context.user_id)
    if order is None:
        return NOT_FOUND
    return json.dumps(order, default=str)


@tool
def check_return_eligibility(order_id: int, runtime: ToolRuntime[Context]) -> str:
    """Check whether one of the customer's orders can still be returned, and why."""
    order = fetch_order(order_id, runtime.context.user_id)
    if order is None:
        return NOT_FOUND
    return json.dumps(
        return_eligibility(order["status"], order["delivered_at"], bool(order["refund_status"]))
    )


@tool
def search_policies(query: str) -> str:
    """Search store policies (returns, warranty, refunds, cancellation, shipping)."""
    docs = search_policy_docs(query)
    return json.dumps(docs) if docs else "No matching policy found."


@tool
def request_refund(order_id: int, reason: str, runtime: ToolRuntime[Context]) -> str:
    """Submit a refund request for admin approval. Use only when the customer asks for a refund."""
    return json.dumps(submit_refund(order_id, runtime.context.user_id, reason))


ACTION_TOOLS = [check_return_eligibility, request_refund]
ORDER_TOOLS = [get_order, check_return_eligibility]
POLICY_TOOLS = [search_policies]
