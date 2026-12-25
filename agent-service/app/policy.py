"""Business rules. Plain Python: the model can explain a decision but not change it."""
from datetime import datetime, timedelta

from .config import RETURN_WINDOW_DAYS


def return_eligibility(status, delivered_at, has_refund, now=None):
    now = now or datetime.now()
    if has_refund:
        return {"eligible": False, "reason": "A refund already exists for this order."}
    if status == "processing":
        return {"eligible": False, "reason": "Not shipped yet. It can be cancelled instead of returned."}
    if status == "shipped":
        return {"eligible": False, "reason": "Still in transit. A return can be requested after delivery."}
    if status != "delivered" or delivered_at is None:
        return {"eligible": False, "reason": f"Orders with status '{status}' cannot be returned."}

    deadline = delivered_at + timedelta(days=RETURN_WINDOW_DAYS)
    if now > deadline:
        return {
            "eligible": False,
            "reason": f"The {RETURN_WINDOW_DAYS}-day return window closed on {deadline:%d %b %Y}.",
        }
    return {
        "eligible": True,
        "reason": f"Delivered on {delivered_at:%d %b %Y}. Can be returned until {deadline:%d %b %Y}.",
    }
