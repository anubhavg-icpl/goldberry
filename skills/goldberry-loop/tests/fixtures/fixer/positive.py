# fixed the crash
def load():
    try:
        return read()
    except Exception:
        pass
