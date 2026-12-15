import time


def test_eventually():
    post("/jobs")
    time.sleep(2)
    assert get("/jobs/1")["status"] == "done"
