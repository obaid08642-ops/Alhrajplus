import asyncio
import json

from chat_hub import ChatHub


class FakeWebSocket:
    def __init__(self, fail=False):
        self.fail = fail
        self.messages = []

    async def send_text(self, text):
        if self.fail:
            raise RuntimeError("socket closed")
        self.messages.append(json.loads(text))


def test_chat_hub_local_delivery_without_redis(monkeypatch):
    monkeypatch.delenv("REDIS_URL", raising=False)
    hub = ChatHub()
    ws = FakeWebSocket()
    async def run():
        await hub.connect("u1", ws)
        return await hub.send_to_user("u1", {"type": "message", "data": {"id": "m1"}})
    delivered = asyncio.run(run())
    assert delivered == 1
    assert ws.messages[-1]["data"]["id"] == "m1"
    assert hub.is_online("u1") is True


def test_chat_hub_removes_failed_socket(monkeypatch):
    monkeypatch.delenv("REDIS_URL", raising=False)
    hub = ChatHub()
    ws = FakeWebSocket(fail=True)
    async def run():
        await hub.connect("u2", ws)
        return await hub.send_to_user("u2", {"type": "ping"})
    delivered = asyncio.run(run())
    assert delivered == 0
    assert hub.is_online("u2") is False


def test_chat_hub_malformed_env_config_falls_back_to_defaults(monkeypatch):
    # hub = ChatHub() runs at import: garbage used to raise ValueError
    # and take the backend import down; 0/negative caps made
    # at_capacity() true for everyone; inf timeout stalled fan-out.
    monkeypatch.delenv("REDIS_URL", raising=False)
    for var, bad in [
        ("WS_MAX_CONNS_PER_USER", "five"),
        ("WS_MAX_CONNS_PER_USER", ""),
        ("WS_MAX_CONNS_PER_USER", "0"),
        ("WS_MAX_CONNS_PER_USER", "-3"),
        ("WS_MAX_CONNS_GLOBAL", "5.0"),
        ("WS_MAX_CONNS_GLOBAL", "-1"),
        ("WS_SEND_TIMEOUT_S", "soon"),
        ("WS_SEND_TIMEOUT_S", "inf"),
        ("WS_SEND_TIMEOUT_S", "nan"),
        ("WS_SEND_TIMEOUT_S", "-1"),
        ("WS_SEND_TIMEOUT_S", "0"),
    ]:
        monkeypatch.setenv(var, bad)
        hub = ChatHub()
        assert hub.max_conns_per_user == 5
        assert hub.max_conns_global == 5000
        assert hub.send_timeout == 5.0
        assert hub.at_capacity("u1") is False
        monkeypatch.delenv(var)


def test_chat_hub_valid_env_config_still_respected(monkeypatch):
    monkeypatch.delenv("REDIS_URL", raising=False)
    monkeypatch.setenv("WS_MAX_CONNS_PER_USER", "7")
    monkeypatch.setenv("WS_MAX_CONNS_GLOBAL", "123")
    monkeypatch.setenv("WS_SEND_TIMEOUT_S", "2.5")
    hub = ChatHub()
    assert hub.max_conns_per_user == 7
    assert hub.max_conns_global == 123
    assert hub.send_timeout == 2.5


def test_chat_hub_negative_timeout_no_longer_drops_healthy_socket(monkeypatch):
    monkeypatch.delenv("REDIS_URL", raising=False)
    monkeypatch.setenv("WS_SEND_TIMEOUT_S", "-1")
    hub = ChatHub()
    ws = FakeWebSocket()
    async def run():
        await hub.connect("u3", ws)
        return await hub.send_to_user("u3", {"type": "ping"})
    assert asyncio.run(run()) == 1
    assert hub.is_online("u3") is True
