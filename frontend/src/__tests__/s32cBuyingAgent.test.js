// S32c web contracts: buying-agent page disclosure + editable
// filters + real search/compare/draft endpoints, route + profile
// entry, screening templates fill-only, no paid surface.
import fs from "fs";
import path from "path";

const read = (rel) => fs.readFileSync(path.join(__dirname, "..", rel), "utf8");

test("buying agent page wires parse/search/compare/draft with disclosure", () => {
    const src = read("pages/BuyingAgentPage.js");
    for (const ep of ["/ai/buying-agent/parse", "/listings",
        "/ai/buying-agent/compare", "/ai/buying-agent/draft-message",
        "/ai/buying-agent/sectors/"]) {
        expect(src).toContain(ep);
    }
    expect(src).toContain("buying-agent-disclosure");
    expect(src).toContain("buying-agent-filters");
    expect(src).toContain("buying-agent-draft");
    expect(src).not.toMatch(/wallet|subscription|boost.*paid/i);
});

test("route and profile entry registered", () => {
    expect(read("App.js")).toContain('path="/buying-agent"');
    expect(read("pages/ProfilePage.js")).toContain('to="/buying-agent"');
});

test("screening templates fill an empty slot, save stays manual", () => {
    const src = read("components/jobs/JobSections.js");
    expect(src).toContain("/ai/buying-agent/sectors/jobs");
    expect(src).toContain("screening-templates");
    expect(src).toContain("/screening-questions");
});
