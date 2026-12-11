// Final sweep C: web domain plug-in derives from REACT_APP_SITE_URL.
describe("siteConfig plug-in", () => {
  const load = () => {
    jest.resetModules();
    return require("./siteConfig");
  };
  afterEach(() => { delete process.env.REACT_APP_SITE_URL; });

  test("fallback is the documented placeholder", () => {
    const cfg = load();
    expect(cfg.SITE_URL).toBe("https://www.alhraj.online");
    expect(cfg.SUPPORT_EMAIL).toBe("support@alhraj.online");
  });

  test("one env var moves canonical/OG/mailboxes/own hosts", () => {
    process.env.REACT_APP_SITE_URL = "https://www.souqtest.example/";
    const cfg = load();
    expect(cfg.SITE_URL).toBe("https://www.souqtest.example");
    expect(cfg.canonicalUrl("/listing/x"))
      .toBe("https://www.souqtest.example/listing/x");
    expect(cfg.OG_IMAGE_URL)
      .toBe("https://www.souqtest.example/og-image.png");
    expect(cfg.CONTACT_EMAIL).toBe("contact@souqtest.example");
    expect(cfg.OWN_HOSTS).toContain("souqtest.example");
    expect(cfg.OWN_HOSTS).toContain("alhraj.online"); // legacy window
  });
});
