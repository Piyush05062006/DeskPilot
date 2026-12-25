"""MySQL queries. Customer queries are always filtered by user_id."""
import pymysql
from pymysql.cursors import DictCursor

from .config import DB


def fetch_order(order_id: int, user_id: int):
    """Return the order with its items, or None if this user has no such order."""
    conn = pymysql.connect(**DB, cursorclass=DictCursor)
    try:
        with conn.cursor() as cur:
            cur.execute(
                """SELECT o.id, o.status, o.total, o.created_at, o.delivered_at,
                          (SELECT r.status FROM refunds r WHERE r.order_id = o.id) AS refund_status
                   FROM orders o WHERE o.id = %s AND o.user_id = %s""",
                (order_id, user_id),
            )
            order = cur.fetchone()
            if order is None:
                return None
            cur.execute(
                """SELECT p.name, i.quantity, i.unit_price FROM order_items i
                   JOIN products p ON p.id = i.product_id WHERE i.order_id = %s""",
                (order_id,),
            )
            order["items"] = cur.fetchall()
            return order
    finally:
        conn.close()


def _run(sql, params):
    conn = pymysql.connect(**DB, cursorclass=DictCursor, autocommit=True)
    try:
        with conn.cursor() as cur:
            affected = cur.execute(sql, params)
            return cur.fetchone(), affected
    finally:
        conn.close()


def create_pending_refund(order_id: int, user_id: int, reason: str) -> int:
    """The amount comes from the order, never from the model. One refund per order."""
    try:
        _run(
            """INSERT INTO refunds (order_id, amount, reason)
               SELECT id, total, %s FROM orders WHERE id = %s AND user_id = %s""",
            (reason, order_id, user_id),
        )
    except pymysql.err.IntegrityError:
        pass
    row, _ = _run(
        """SELECT r.id FROM refunds r JOIN orders o ON o.id = r.order_id
           WHERE r.order_id = %s AND o.user_id = %s""",
        (order_id, user_id),
    )
    return row["id"]


def get_refund(refund_id: int):
    row, _ = _run(
        """SELECT r.id, r.order_id, r.reason, r.status, o.user_id
           FROM refunds r JOIN orders o ON o.id = r.order_id WHERE r.id = %s""",
        (refund_id,),
    )
    return row


def resolve_refund(refund_id: int, admin_id: int, approve: bool) -> bool:
    """Only a pending refund can change, so two decisions cannot both succeed."""
    _, affected = _run(
        "UPDATE refunds SET status = %s, approved_by = %s WHERE id = %s AND status = 'pending'",
        ("approved" if approve else "rejected", admin_id, refund_id),
    )
    return affected == 1
