"""Malformed-input hardening for the google-genai fallback in llm_shim.

Skips when the emergentintegrations backend is active (its classes are
re-exported untouched) or google-genai is unavailable and cannot be stubbed.
"""
import sys
import types

import pytest

try:
    import llm_shim
except Exception:  # google-genai missing in this env: stub it, then import
    google = types.ModuleType("google")
    genai = types.ModuleType("google.genai")
    gtypes = types.ModuleType("google.genai.types")

    class _Part:
        @staticmethod
        def from_text(text=None):
            return ("text", text)

        @staticmethod
        def from_bytes(data=None, mime_type=None):
            return ("bytes", data, mime_type)

    class _Content:
        def __init__(self, role=None, parts=None):
            self.role, self.parts = role, parts

    class _Cfg:
        def __init__(self, system_instruction=None):
            pass

    gtypes.Part, gtypes.Content, gtypes.GenerateContentConfig = _Part, _Content, _Cfg
    genai.Client, genai.types, google.genai = object, gtypes, genai
    sys.modules.update({"google": google, "google.genai": genai,
                        "google.genai.types": gtypes})
    import llm_shim

pytestmark = pytest.mark.skipif(
    getattr(llm_shim, "_USING_EMERGENT", False),
    reason="emergentintegrations backend active; fallback classes not in use",
)


def test_malformed_inputs_fail_closed_not_crash():
    assert llm_shim.ImageContent(None).image_base64 == ""
    assert llm_shim.ImageContent(123).image_base64 == ""
    assert llm_shim.ImageContent("aGk=", mime_type=123).mime_type == "image/jpeg"
    with pytest.raises(ValueError):
        llm_shim.LlmChat(api_key=123)
    chat = llm_shim.LlmChat(api_key="k", session_id=123, system_message=123)
    assert chat.session_id == "" and chat.system_message == ""
    assert chat.with_model(123, 123)._model_name == "gemini-2.5-flash"
    msg = llm_shim.UserMessage(text=123, file_contents="abc")
    assert msg.text == "" and msg.file_contents == []
    # empty image mints no part; healthy text+image unchanged
    empty = llm_shim.UserMessage(file_contents=[llm_shim.ImageContent("")])
    assert chat._build_parts(empty) == []
    healthy = llm_shim.UserMessage(
        text="hi", file_contents=[llm_shim.ImageContent("aGk=")])
    parts = chat._build_parts(healthy)
    assert len(parts) == 2
