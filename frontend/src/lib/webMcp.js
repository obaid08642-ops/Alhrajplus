const JSON_RPC_VERSION = "2.0";

const MAX_CONTENT_ITEMS = 50;
const MAX_TOOL_TEXT_CHARS = 262144;
const TOOL_TIMEOUT_MS = 10000;

// Server/agent-supplied text is never trusted at face value: bound it
// and strip control / bidi-override characters before it can reach an
// Error message or a log line.
function cleanMessage(value) {
    if (typeof value !== "string") return "";
    return value
        .replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, " ")
        .trim()
        .slice(0, 200);
}

function safeLogMessage(error) {
    try {
        return cleanMessage(error?.message) || "unknown error";
    } catch {
        return "unknown error";
    }
}

// The inputSchema declares bounds, but nothing enforced them before the
// POST: a host agent could send a huge query/limit, extra properties,
// circular or throwing-getter arguments straight to /api/mcp. Validate
// and rebuild a clean arguments object, failing closed pre-fetch.
function sanitizeToolArguments(name, args) {
    try {
        if (!args || typeof args !== "object" || Array.isArray(args)) {
            throw new Error("invalid");
        }
        const allowed = name === "search_public_listings"
            ? ["query", "country_code", "limit"]
            : name === "get_public_listing"
                ? ["listing_ref", "country_code"]
                : null;
        if (!allowed) throw new Error("invalid");
        for (const key of Object.keys(args)) {
            if (!allowed.includes(key)) throw new Error("invalid");
        }
        const clean = {};
        if (name === "search_public_listings") {
            const query = typeof args.query === "string" ? args.query.trim() : "";
            if (!query || query.length > 80
                || /[\u0000-\u001f\u007f]/.test(query)) throw new Error("invalid");
            clean.query = query;
            if (args.limit !== undefined) {
                if (!Number.isInteger(args.limit)
                    || args.limit < 1 || args.limit > 10) throw new Error("invalid");
                clean.limit = args.limit;
            }
        } else {
            const ref = typeof args.listing_ref === "string"
                ? args.listing_ref.trim() : "";
            if (!ref || ref.length > 160
                || /[\s\u0000-\u001f\u007f]/.test(ref)) throw new Error("invalid");
            clean.listing_ref = ref;
        }
        if (args.country_code !== undefined) {
            if (typeof args.country_code !== "string"
                || !/^[A-Za-z]{2}$/.test(args.country_code)) throw new Error("invalid");
            clean.country_code = args.country_code.toUpperCase();
        }
        return clean;
    } catch {
        throw new Error("Invalid public tool arguments");
    }
}

async function invokePublicMcpTool(name, argumentsValue) {
    const cleanArguments = sanitizeToolArguments(name, argumentsValue);
    if (typeof fetch !== "function") {
        throw new Error("Public marketplace tool request failed");
    }
    // A hung /api/mcp must not hang the host agent forever.
    const controller = typeof AbortController === "function"
        ? new AbortController() : null;
    const timer = controller
        ? setTimeout(() => { try { controller.abort(); } catch { /* noop */ } },
            TOOL_TIMEOUT_MS)
        : null;
    let response;
    try {
        response = await fetch("/api/mcp", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                jsonrpc: JSON_RPC_VERSION,
                id: `webmcp-${Date.now()}`,
                method: "tools/call",
                params: { name, arguments: cleanArguments },
            }),
            ...(controller ? { signal: controller.signal } : {}),
        });
    } catch (error) {
        throw new Error(safeLogMessage(error) === "unknown error"
            ? "Public marketplace tool request failed"
            : safeLogMessage(error));
    } finally {
        if (timer) clearTimeout(timer);
    }
    let ok = false;
    let payload = {};
    try {
        ok = response?.ok === true;
        const rawPayload = typeof response?.json === "function"
            ? await response.json().catch(() => ({}))
            : {};
        payload = rawPayload && typeof rawPayload === "object"
            && !Array.isArray(rawPayload) ? rawPayload : {};
    } catch {
        throw new Error("Public marketplace tool request failed");
    }
    let hasError = false;
    let errorMessage = "";
    try {
        hasError = Boolean(payload.error);
        errorMessage = cleanMessage(payload.error?.message);
    } catch {
        hasError = true;
    }
    if (!ok || hasError) {
        throw new Error(errorMessage || "Public marketplace tool request failed");
    }
    let content;
    try {
        content = Array.isArray(payload.result?.content)
            ? payload.result.content : [];
    } catch {
        throw new Error("Public marketplace tool request failed");
    }
    // Bounded scan/parse: an oversized payload fails closed instead of
    // an unbounded walk or a multi-hundred-KB JSON.parse on the client.
    if (content.length > MAX_CONTENT_ITEMS) {
        throw new Error("Public marketplace tool request failed");
    }
    let found;
    try {
        found = content.find((item) => item?.type === "text")?.text;
    } catch {
        throw new Error("Public marketplace tool request failed");
    }
    const text = typeof found === "string" && found ? found : "";
    if (text.length > MAX_TOOL_TEXT_CHARS) {
        throw new Error("Public marketplace tool request failed");
    }
    if (!text) {
        let result = null;
        try { result = payload.result; } catch { result = null; }
        return result && typeof result === "object" && !Array.isArray(result)
            ? result : {};
    }
    try {
        return JSON.parse(text);
    } catch {
        return { text };
    }
}

const PUBLIC_TOOLS = [
    {
        name: "search_public_listings",
        description: "Search public, approved Haraj Plus marketplace listings. This tool is read-only and never accesses private accounts, messages, wallets, promotions, bids, or payments.",
        inputSchema: {
            type: "object",
            properties: {
                query: { type: "string", minLength: 1, maxLength: 80, description: "Short listing search query" },
                country_code: { type: "string", pattern: "^[A-Za-z]{2}$", description: "Marketplace country code; default SA" },
                limit: { type: "integer", minimum: 1, maximum: 10, default: 5 },
            },
            required: ["query"],
            additionalProperties: false,
        },
        execute: (args) => invokePublicMcpTool("search_public_listings", args),
    },
    {
        name: "get_public_listing",
        description: "Get one public, approved Haraj Plus listing by listing ID or slug. This tool is read-only.",
        inputSchema: {
            type: "object",
            properties: {
                listing_ref: { type: "string", minLength: 1, maxLength: 160 },
                country_code: { type: "string", pattern: "^[A-Za-z]{2}$", description: "Marketplace country code; default SA" },
            },
            required: ["listing_ref"],
            additionalProperties: false,
        },
        execute: (args) => invokePublicMcpTool("get_public_listing", args),
    },
];

// The host page/agent receives these objects: freeze them so a tool
// name, schema or execute function cannot be swapped after registration.
for (const tool of PUBLIC_TOOLS) {
    for (const prop of Object.values(tool.inputSchema.properties)) {
        Object.freeze(prop);
    }
    Object.freeze(tool.inputSchema.properties);
    Object.freeze(tool.inputSchema);
    Object.freeze(tool);
}
Object.freeze(PUBLIC_TOOLS);

/**
 * Registers only safe, public discovery tools with Chrome's experimental WebMCP API.
 * Unsupported browsers receive no polyfill and retain the normal application flow.
 */
export function registerPublicWebMcp() {
    if (typeof window === "undefined") return undefined;
    try {
        const modelContext = window.navigator?.modelContext;
        if (!modelContext || typeof modelContext.provideContext !== "function") return undefined;
        const registered = modelContext.provideContext({
            name: "haraj-plus-public-marketplace",
            description: "Read-only discovery of public, approved Haraj Plus marketplace listings.",
            tools: PUBLIC_TOOLS,
        });
        // Some implementations register asynchronously: a rejected
        // promise must be handled exactly like a synchronous throw.
        if (registered && typeof registered.then === "function") {
            return registered.catch((error) => {
                console.info("[webmcp] public tools were not registered", safeLogMessage(error));
                return undefined;
            });
        }
        return registered;
    } catch (error) {
        // WebMCP is an early-preview capability. A rejected registration must never
        // affect normal browsing or expose the exception to ordinary users.
        console.info("[webmcp] public tools were not registered", safeLogMessage(error));
        return undefined;
    }
}
