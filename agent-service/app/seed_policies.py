"""Load the demo policies into an empty MongoDB. Run: python -m app.seed_policies"""
from .config import DEMO_DATA, RETURN_WINDOW_DAYS
from .store import list_policies, replace_policies

POLICIES = [
    {
        "title": "Return Policy",
        "body": f"Delivered items can be returned within {RETURN_WINDOW_DAYS} days of delivery. "
        "Items must be unused and in their original packaging. Orders still in transit "
        "cannot be returned until they are delivered.",
    },
    {
        "title": "Warranty Policy",
        "body": "Electronics such as earbuds and keyboards carry a 1 year warranty against "
        "manufacturing defects, including a product that stopped working. Physical damage "
        "and water damage are not covered. Footwear, clothing and home items have no warranty.",
    },
    {
        "title": "Refund Policy",
        "body": "Approved refunds go back to the original payment method within 5 to 7 business "
        "days. An order can be refunded only once.",
    },
    {
        "title": "Cancellation Policy",
        "body": "An order can be cancelled free of charge while it is processing. Once shipped "
        "it cannot be cancelled.",
    },
    {
        "title": "Shipping Policy",
        "body": "Orders are usually delivered in 3 to 7 business days. Delivery is free on "
        "orders above INR 999.",
    },
]

if __name__ == "__main__":
    if not DEMO_DATA:
        print("No demo policies. Add yours on the admin page.")
    elif list_policies():
        print("Policies already exist: left unchanged.")
    else:
        replace_policies(POLICIES)
        print(f"Loaded {len(POLICIES)} demo policies into MongoDB.")
