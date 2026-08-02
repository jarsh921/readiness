import requests


def get_status_with_timeout():
    # Seeded: has a timeout, should NOT be flagged.
    return requests.get("https://example.com/status", timeout=5)


def get_status_without_timeout():
    # Seeded: no timeout, SHOULD be flagged.
    return requests.get("https://example.com/status")
