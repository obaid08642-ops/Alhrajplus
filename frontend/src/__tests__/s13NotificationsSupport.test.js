import { notificationUrl } from "../lib/notificationLinks";
import fs from "fs";
import path from "path";

// S13: support tap opens THAT ticket on web; every produced kind is
// represented in the notifications page; no payment category/priority.
describe("S13 notification deep links", () => {
  test.each([
    [{ type: "support_reply", data: { ticket_id: "t1" } }, "/support/t1"],
    [{ type: "support_reply", url: "/support", data: { ticket_id: "t2" } },
      "/support/t2"],
    [{ kind: "support_reply", deep_link: "/support/t3",
       params: { ticket_id: "t3" } }, "/support/t3"],
    [{ type: "support_ticket_new", data: { ticket_id: "t4" } },
      "/admin?tab=support&ticket=t4"],
    [{ type: "support_ticket_escalated", data: { ticket_id: "t5" } },
      "/admin?tab=support&ticket=t5"],
    [{ type: "account_ban_appeal_new", data: { appeal_id: "a1" } },
      "/admin?tab=support&appeal=a1"],
    [{ type: "account_ban_appeal_decided", data: { appeal_id: "a1" } },
      "/ban-appeal"],
    [{ type: "kyc_approved" }, "/trust"],
    [{ type: "viewing_proposed", data: { listing_id: "l1" } }, "/adjacent"],
    [{ type: "coins_earned_referral" }, "/coins"],
    [{ type: "report_status_update" }, "/my-reports"],
    [{ type: "wanted_match", data: { listing_id: "l9" } }, "/listing/l9"],
    [{ type: "comment_new", data: { listing_id: "l8" } }, "/listing/l8"],
  ])("maps %o to %s", (notification, expected) => {
    expect(notificationUrl(notification)).toBe(expected);
  });

  test("notifications page knows every S13 kind", () => {
    const src = fs.readFileSync(
      path.join(__dirname, "..", "pages", "NotificationsPage.js"), "utf8");
    for (const kind of [
      "support_reply", "support_ticket_new", "support_ticket_escalated",
      "support_user_reply", "account_ban_appeal_new",
      "account_ban_appeal_decided", "kyc_approved", "viewing_proposed",
      "coins_earned_referral", "report_status_update", "wanted_match",
      "listing_appeal_decided", "chat_appeal_approved",
    ]) {
      expect(src).toContain(`"${kind}"`);
      expect(src).toContain(`${kind}:`);
    }
  });

  test("support form has no payment category or urgent priority", () => {
    const src = fs.readFileSync(
      path.join(__dirname, "..", "pages", "WorkflowPage.js"), "utf8");
    expect(src).not.toContain('value="payment"');
    expect(src).not.toContain('value="urgent"');
    expect(src).not.toContain('"report"');
    for (const cat of ["general", "account", "listing", "chat",
      "safety", "technical", "other"]) {
      expect(src).toContain(`"${cat}"`);
    }
  });

  test("app routes support ticket + ban appeal", () => {
    const src = fs.readFileSync(
      path.join(__dirname, "..", "App.js"), "utf8");
    expect(src).toContain('path="/support/:ticketId"');
    expect(src).toContain('path="/ban-appeal"');
  });
});
