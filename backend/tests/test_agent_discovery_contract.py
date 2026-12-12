import hashlib
import json
from pathlib import Path

import server
from fastapi.testclient import TestClient


ROOT = Path(__file__).resolve().parents[2]


def test_public_agent_discovery_documents_are_well_formed_and_read_only(monkeypatch):
    monkeypatch.setenv("FRONTEND_URL", "https://alhraj.online")

    catalog = server._api_catalog_document()
    assert list(catalog) == ["linkset"]
    entry = catalog["linkset"][0]
    assert entry["anchor"].endswith("/.well-known/api-catalog")
    assert entry["service-desc"][0]["href"].endswith("/openapi.json")
    public_openapi = server._public_openapi_document()
    assert set(public_openapi["paths"]) == {"/health", "/listings", "/listings/{listing_id}", "/agent/search", "/meta/categories", "/meta/countries"}
    assert public_openapi["x-service-info"]["categories"] == ["search", "data"]
    assert all("chat" not in path and "wallet" not in path and "admin" not in path for path in public_openapi["paths"])
    assert entry["service-doc"][0]["href"].endswith("/docs/api")
    assert all("/chat" not in item["href"] and "/wallet" not in item["href"] for item in entry["item"])

    ard = server._ard_manifest()
    assert ard["specVersion"] == "1.0"
    assert ard["host"] == {"displayName": "Haraj Plus", "identifier": "did:web:www.alhraj.online"}
    assert len(ard["entries"]) == 3
    assert all(entry["identifier"].startswith("urn:air:www.alhraj.online:") for entry in ard["entries"])
    assert all(entry["id"] == entry["identifier"] for entry in ard["entries"])
    assert all(("url" in entry) ^ ("data" in entry) for entry in ard["entries"])
    assert all(2 <= len(entry["representativeQueries"]) <= 5 for entry in ard["entries"])
    assert ard["entries"][1]["type"] == "application/mcp-server-card+json"

    server_card = server._mcp_server_card()
    assert server_card["transport"]["url"] == "https://www.alhraj.online/api/mcp"
    assert "read-only" in server_card["description"].lower()

    oauth = server._oauth_discovery_metadata()
    assert oauth["grant_types_supported"] == []
    assert oauth["agent_auth"]["registration_status"] == "not_available"
    resource = server._oauth_protected_resource_metadata()
    assert resource["authorization_servers"] == []
    assert resource["scopes_supported"] == []


def test_agent_discovery_http_endpoints_return_machine_readable_contracts():
    client = TestClient(server.app)

    catalog = client.get("/.well-known/api-catalog")
    assert catalog.status_code == 200
    assert catalog.headers["content-type"].startswith("application/linkset+json")
    assert catalog.headers["access-control-allow-origin"] == "*"
    assert "linkset" in catalog.json()

    for path in ("/openapi.json", "/.well-known/public-openapi.json", "/.well-known/ai-catalog.json", "/.well-known/mcp/server-card.json", "/.well-known/agent-skills/index.json", "/.well-known/oauth-authorization-server", "/.well-known/oauth-protected-resource"):
        response = client.get(path)
        assert response.status_code == 200
        assert response.headers["content-type"].startswith("application/json")
        assert isinstance(response.json(), dict)

    root_openapi = client.get("/openapi.json")
    assert root_openapi.json() == server._public_openapi_document()
    assert all(not any(private in path for private in ("wallet", "chat", "admin", "promotion", "bid")) for path in root_openapi.json()["paths"])
    assert client.get("/docs").status_code == 404

    skill = client.get("/.well-known/agent-skills/public-listing-search/SKILL.md")
    assert skill.status_code == 200
    assert skill.headers["content-type"].startswith("text/markdown")
    assert skill.text.startswith("---")

    home_markdown = client.get("/agent/home.md")
    assert home_markdown.status_code == 200
    assert home_markdown.headers["content-type"].startswith("text/markdown")
    assert home_markdown.headers["vary"] == "Accept"
    assert int(home_markdown.headers["x-markdown-tokens"]) > 10

    auth_md = client.get("/auth.md")
    assert auth_md.status_code == 200
    assert auth_md.headers["content-type"].startswith("text/markdown")
    assert auth_md.text.startswith("# Auth.md")

    listed_tools = client.post("/api/mcp", json={"jsonrpc": "2.0", "id": 1, "method": "tools/list", "params": {}})
    assert listed_tools.status_code == 200
    assert {tool["name"] for tool in listed_tools.json()["result"]["tools"]} == {"search_public_listings", "get_public_listing"}


def test_agent_markdown_renderer_excludes_nonpublic_fields(monkeypatch):
    monkeypatch.setenv("FRONTEND_URL", "https://alhraj.online")
    listing = {
        "id": "public_123", "slug": "public-listing", "title": "سيارة عامة", "description": "وصف معلن", "price": 25000,
        "currency": "SAR", "city": "Riyadh", "category": "cars", "condition": "used", "password_hash": "never-render",
        "seller_phone": "never-render", "internal_notes": "never-render",
    }
    rendered = server._listing_agent_markdown(listing)
    assert rendered.startswith("---")
    assert "سيارة عامة" in rendered
    assert "never-render" not in rendered
    assert "https://www.alhraj.online/listing/public-listing" in rendered


def test_agent_skill_digest_matches_published_markdown():
    index = server._agent_skill_index()
    skill = index["skills"][0]
    expected = "sha256:" + hashlib.sha256(server._agent_skill_public_listing_search().encode("utf-8")).hexdigest()
    assert skill["digest"] == expected
    assert skill["type"] == "skill-md"
    assert "private" in server._agent_skill_public_listing_search().lower()


def test_agent_headers_and_robots_preserve_public_only_policy(monkeypatch):
    monkeypatch.setenv("FRONTEND_URL", "https://alhraj.online")
    headers = server._agent_public_headers(markdown=True, vary="User-Agent")
    assert 'rel="api-catalog"' in headers["Link"]
    assert 'rel="ai-catalog"' in headers["Link"]
    assert headers["Content-Signal"] == "ai-train=no, search=yes, ai-input=yes"
    assert headers["Vary"] == "User-Agent, Accept"

    # SEO S1: robots policy lives in seo_surfaces; assert the generated
    # document, not source literals.
    import seo_surfaces
    robots = seo_surfaces.default_robots_txt("https://www.alhraj.online")
    assert "Content-Signal: ai-train=no, search=yes, ai-input=yes" in robots
    for path in ("/chat", "/profile", "/wallet", "/admin"):
        assert f"Disallow: {path}" in robots
    assert "Agentmap:" in robots


def test_web_and_deployment_register_only_safe_agent_entrypoints():
    vercel = json.loads((ROOT / "vercel.json").read_text(encoding="utf-8"))
    rewrite_sources = {item["source"] for item in vercel["rewrites"]}
    assert "/.well-known/api-catalog" in rewrite_sources
    assert "/.well-known/public-openapi.json" in rewrite_sources
    assert "/openapi.json" in rewrite_sources
    assert "/.well-known/mcp/:path*" in rewrite_sources
    assert "/auth.md" in rewrite_sources
    assert "/docs/api" in rewrite_sources
    assert vercel["proxy"] == {"entrypoint": "frontend/agent-markdown-proxy.ts"}
    assert not any(item["source"] == "/" and item.get("has") for item in vercel["rewrites"])
    markdown_proxy = (ROOT / "frontend" / "agent-markdown-proxy.ts").read_text(encoding="utf-8")
    assert 'matcher: "/"' in markdown_proxy
    assert "text/markdown" in markdown_proxy
    assert "@vercel/functions" in markdown_proxy
    # Env-pluggable origin with the current origin as fallback.
    assert "process.env.BACKEND_ORIGIN" in markdown_proxy
    assert '"https://alhrajplus.onrender.com"' in markdown_proxy
    assert "${BACKEND_ORIGIN}/agent/home.md" in markdown_proxy
    root_headers = next(item for item in vercel["headers"] if item["source"] == "/")["headers"]
    assert {header["key"].lower(): header["value"] for header in root_headers}["vary"] == "Accept"

    html = (ROOT / "frontend" / "public" / "index.html").read_text(encoding="utf-8")
    assert 'rel="ai-catalog"' in html
    assert '/.well-known/ai-catalog.json' in html

    webmcp = (ROOT / "frontend" / "src" / "lib" / "webMcp.js").read_text(encoding="utf-8")
    app = (ROOT / "frontend" / "src" / "App.js").read_text(encoding="utf-8")
    assert "navigator?.modelContext" in webmcp
    assert "search_public_listings" in webmcp
    assert "get_public_listing" in webmcp
    for forbidden in ("send_message", "promote", "wallet", "bid", "payment"):
        assert f'name: "{forbidden}"' not in webmcp
    assert "<PublicWebMcpBridge />" in app
