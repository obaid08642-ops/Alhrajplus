// Discover slice 3 (2027-01-01) mobile contracts: seller/store/
// earned-coins/referral/requests/jobs/entities parity with web.
// Run from repo root:
//   node mobile/tests/test_discover_seller_coins_20270101.cjs
const fs = require("fs"), path = require("path"), assert = require("assert");
const ROOT = process.env.REPO_ROOT || process.cwd();
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");

const coins = read("mobile/src/screens/CoinsScreen.js");
assert.ok(coins.includes("coins-ledger-more"), "ledger load-more");
assert.ok(coins.includes("coins-packages"), "packages rendered");
assert.ok(coins.includes("{n} عملة مكتسبة تنتهي صلاحيتها في {date}"),
    "expiring amount label");

const entities = read("mobile/src/screens/FreeGrowthScreens.js");
for (const id of ["entities-search-input", "entities-kind-",
    "entities-sort-", "entities-joined-more", "entity-listings-more",
    "entity-audit-more", "entity-attach-search", "entity-attach-more",
    "entity-retry"]) {
    assert.ok(entities.includes(id), `entities ${id}`);
}
assert.ok(entities.includes("كيانات انضممت إليها"), "joined section");
assert.ok(entities.includes("entity-remove-"), "remove member");
assert.ok(entities.includes('"SellerProfile"'), "member tappable");

const jobs = read("mobile/src/screens/JobsScreens.js");
assert.ok(jobs.includes("company-jobs-more"), "company jobs load-more");
assert.ok(jobs.includes("company-retry"), "company error retry");
assert.ok(jobs.includes("applications-status-filter"),
    "applications status filter");
assert.ok(jobs.includes("jobs_has_more"), "company pagination truth");

const seller = read("mobile/src/screens/SellerProfile.js");
assert.ok(seller.includes("seller-ratings-more"), "ratings load-more");
assert.ok(seller.includes("seller-followers-more"), "followers load-more");
assert.ok(seller.includes("seller-store-sort"), "catalog sort");
assert.ok(seller.includes("mobile-rating-listings-more"),
    "rating picker show-more");
assert.ok(!seller.includes("]).slice(0,100)"), "no 100-listing cap");

const buy = read("mobile/src/components/BuyMarketMobile.js");
assert.ok(buy.includes("buy-market-more"), "market load-more");
assert.ok(buy.includes("buy-market-categories"), "market category filter");

const workflow = read("mobile/src/screens/WorkflowScreens.js");
assert.ok(workflow.includes("buy-mine-more"), "mine load-more");

const s20 = read("mobile/src/components/SellerS20PanelsMobile.js");
for (const id of ["seller-leads-kind-filter", "seller-leads-status-filter",
    "seller-leads-more", "seller-quality-more", "seller-s20-error",
    "seller-s20-retry", "seller-team-invite"]) {
    assert.ok(s20.includes(id), `s20 ${id}`);
}

const ops = read("mobile/src/screens/SellerOpsScreens.js");
assert.ok(ops.includes("dashboard-lists-more"), "dashboard lists more");
assert.ok(ops.includes("dashboard-reconfirm-more"), "reconfirm more");
assert.ok(ops.includes("list_limit"), "dashboard list_limit param");

for (const [name, src] of [["coins", coins], ["entities", entities],
    ["jobs", jobs], ["seller", seller]]) {
    assert.ok(!/checkout|stripe|paypal/i.test(src),
        `no wallet/payment surface in ${name}`);
}
console.log("discover-seller-coins mobile contracts: OK");
