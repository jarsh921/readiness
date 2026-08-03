from fastapi import FastAPI, Request
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

app = FastAPI()

# Seeded issue: no pooling marker (pool_size/pool_pre_ping/NullPool/pgbouncer)
# on this engine — should trip reliability.n-plus-one-query's
# missing-sqlalchemy-pooling sub-finding.
engine = create_engine("postgresql://user:pass@host/db")
Session = sessionmaker(bind=engine)


# Seeded issue: mutating route with no rate-limiting library/identifier
# anywhere in this file — should trip security.missing-rate-limit.
#
# Seeded issue: reads request.session for auth with no cross-site-forgery
# marker anywhere in this file — should trip security.missing-csrf-protection.
@app.post("/submit")
def submit(request: Request):
    user_id = request.session["user_id"]
    session = Session()

    # Seeded issue: fetches each order one at a time inside a loop, instead
    # of a single batched query — should trip reliability.n-plus-one-query.
    order_ids = [1, 2, 3]
    orders = []
    for order_id in order_ids:
        order = session.query(Order).filter(Order.id == order_id).first()
        orders.append(order)

    return {"user_id": user_id, "orders": orders}
