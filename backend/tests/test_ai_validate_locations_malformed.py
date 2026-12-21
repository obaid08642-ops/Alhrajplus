"""Malformed records / max_gov / LLM moves must never crash the optional
AI location pass, and bool ids must never move a real district."""
import asyncio
import os
import sys
import types

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

import ai_validate_locations as avl  # noqa: E402


def _rec(_id, level, parent=None, pop=100, names=None):
    return {"_id": _id, "country": "EG", "level": level, "parent_id": parent,
            "population": pop, "names": names or {"ar": "أ", "en": "A"}}


def _healthy():
    return [_rec(10, "adm1"), _rec(20, "adm2", 10), _rec(21, "adm2", 10),
            _rec(30, "adm3", 20), _rec(31, "adm3", 20)]


def _install_fake_llm(reply):
    fake = types.ModuleType("emergentintegrations")
    llm = types.ModuleType("emergentintegrations.llm")
    chatmod = types.ModuleType("emergentintegrations.llm.chat")

    class UserMessage:
        def __init__(self, text):
            self.text = text

    class LlmChat:
        def __init__(self, **kw):
            pass

        def with_model(self, *a):
            return self

        async def send_message(self, msg):
            return reply

    chatmod.LlmChat = LlmChat
    chatmod.UserMessage = UserMessage
    sys.modules.update({"emergentintegrations": fake,
                        "emergentintegrations.llm": llm,
                        "emergentintegrations.llm.chat": chatmod})


def _run(records, max_gov=None, key="k", reply='{"moves": []}'):
    os.environ["EMERGENT_LLM_KEY"] = key
    _install_fake_llm(reply)
    return asyncio.run(avl.ai_validate_egypt(records, max_gov=max_gov))


def test_non_list_records_skip_without_crashing():
    for bad in (None, 5, "abc", {"_id": 1}):
        assert _run(bad, key="") == {"governorates_audited": 0,
                                      "moves_applied": 0, "skipped": 0}
    assert _run(_healthy(), key="")["skipped"] == 5


def test_malformed_rows_are_skipped_not_raised():
    rows = _healthy() + [
        "junk", None, {"country": "EG", "level": "adm1"},          # no _id
        _rec([1], "adm1"), _rec(True, "adm1"),                     # unhashable/bool id
        {"_id": 99, "country": "EG"},                              # no level
        _rec(98, "adm1", names="Cairo"),                           # names not a dict
        _rec(97, "adm1", names={"en": "A"}),                       # names missing ar
        _rec(22, "adm2", [10]),                                    # unhashable parent
        _rec(23, "adm2", 10, pop="many"),                          # population str
        _rec(24, "adm2", 10, pop=10 ** 5000),                      # population huge int
        _rec(25, "adm2", 10, pop=True),                            # population bool
    ]
    stats = _run(rows)
    assert stats["governorates_audited"] >= 1
    assert stats["moves_applied"] == 0
    assert stats["skipped"] == len(rows)


def test_max_gov_malformed_fails_closed():
    for bad in (True, "1", 1.0, -1, 0):
        assert _run(_healthy(), max_gov=bad)["governorates_audited"] == 0
    assert _run(_healthy(), max_gov=1)["governorates_audited"] == 1
    assert _run(_healthy(), max_gov=10 ** 5000)["governorates_audited"] == 1
    assert _run(_healthy())["governorates_audited"] == 1


def test_llm_bool_and_non_adm3_moves_never_apply():
    rows = [_rec(10, "adm1"), _rec(20, "adm2", 10), _rec(21, "adm2", 10),
            _rec(1, "adm3", 20), _rec(5, "adm3", 20)]
    reply = ('{"moves": [{"district_id": true, "new_parent_id": 21},'
              ' {"district_id": 20, "new_parent_id": 21},'
              ' {"district_id": "99999999999999999999999", "new_parent_id": 21},'
              ' "junk", {"district_id": 5, "new_parent_id": true}]}')
    stats = _run(rows, reply=reply)
    assert stats["moves_applied"] == 0
    assert rows[3]["parent_id"] == 20 and rows[1]["parent_id"] == 10


def test_healthy_move_still_applies():
    rows = _healthy()
    stats = _run(rows, reply='{"moves": [{"district_id": 30, "new_parent_id": 21}]}')
    assert stats == {"governorates_audited": 1, "moves_applied": 1, "skipped": 4}
    assert rows[3]["parent_id"] == 21
