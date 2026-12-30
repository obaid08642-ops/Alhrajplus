// S13 mobile contract: support deep link opens THAT ticket, legacy
// rows healed, canonical statuses/categories/priorities, global
// notifications switch present. Source-level (no device proof here).
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const root = path.join(__dirname, "..");
const read = (...p) => fs.readFileSync(path.join(root, ...p), "utf8");

const notif = read("src", "notifications.js");
assert.ok(notif.includes('url.match(/^\\/support\\/([^/?#]+)/'),
  "support ticket deep link parsed");
assert.ok(notif.includes('"SupportTicketDetail", { ticketId }'),
  "opens ticket detail with id");

const more = read("src", "screens", "MoreScreens.js");
assert.ok(more.includes('data.ticket_id || n.ticket_id'),
  "legacy /support rows healed with ticket_id");
assert.ok(more.includes('"notifications_enabled"'),
  "global notifications switch row");
assert.ok(more.includes('"email_notifications"'), "email opt-in row");

const workflow = read("src", "screens", "WorkflowScreens.js");
assert.ok(workflow.includes('base.priority==="urgent")base.priority="high"'), "legacy urgent normalized to high");
assert.ok(!workflow.includes('"low","normal","high","urgent"'), "urgent is not a selectable priority");
assert.ok(workflow.includes('"safety"') && workflow.includes('"technical"'),
  "unified categories on mobile");
assert.ok(workflow.includes("waiting_support"), "canonical status labels");

const journey = read("src", "screens", "JourneyScreens.js");
assert.ok(journey.includes("waiting_user") && journey.includes("waiting_support"),
  "detail canonical statuses");
assert.ok(journey.includes("support-close-reopen"), "close/reopen action");
assert.ok(journey.includes("support-attachment-"), "attachment download rows");
console.log("s13 notifications/support contract mobile ok");

const app = read("App.js");
assert.ok(app.includes('name="BanAppeal"'), "dedicated ban-appeal screen registered");
assert.ok(app.includes('BanAppeal: "ban-appeal"'), "ban-appeal linking route");
assert.ok(notif.includes('"BanAppeal"'), "push/inbox ban-appeal opens dedicated screen");
assert.ok(journey.includes("export function BanAppealScreen"), "ban-appeal screen implemented");
