import { choiceDialog, confirmDialog, promptDialog } from "./appDialog";

const tick = () => new Promise((r) => setTimeout(r, 0));

describe("appDialog (window.confirm/prompt replacement)", () => {
  afterEach(() => { document.body.innerHTML = ""; });

  test("confirm resolves true on confirm, false on cancel/Escape", async () => {
    let p = confirmDialog("Delete?");
    await tick();
    document.querySelector('[data-testid="app-dialog-confirm"]').click();
    await expect(p).resolves.toBe(true);
    expect(document.querySelector('[data-testid="app-dialog-overlay"]')).toBeNull();

    p = confirmDialog("Delete?");
    await tick();
    document.querySelector('[data-testid="app-dialog-cancel"]').click();
    await expect(p).resolves.toBe(false);

    p = confirmDialog("Delete?");
    await tick();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await expect(p).resolves.toBe(false);
  });

  test("prompt resolves entered value, null on cancel; default prefilled", async () => {
    let p = promptDialog("Price", "100");
    await tick();
    const input = document.querySelector('[data-testid="app-dialog-input"]');
    expect(input.value).toBe("100");
    input.value = "250";
    document.querySelector('[data-testid="app-dialog-confirm"]').click();
    await expect(p).resolves.toBe("250");

    p = promptDialog("Price");
    await tick();
    document.querySelector('[data-testid="app-dialog-cancel"]').click();
    await expect(p).resolves.toBeNull();
  });

  test("message is text, never HTML (no injection)", async () => {
    const p = confirmDialog("<img src=x onerror=alert(1)>");
    await tick();
    expect(document.querySelector("img")).toBeNull();
    expect(document.querySelector('[role="alertdialog"]').textContent)
      .toContain("<img src=x onerror=alert(1)>");
    document.querySelector('[data-testid="app-dialog-cancel"]').click();
    await expect(p).resolves.toBe(false);
  });

  test("S17 choiceDialog: named choices only; cancel/Escape/outside = null", async () => {
    const choices = [
      { value: "sold", label: "Sold", primary: true },
      { value: "delete", label: "Delete", danger: true },
      { value: "cancel", label: "Cancel" },
    ];
    let p = choiceDialog("What do you want to do?", choices);
    await tick();
    document.querySelector('[data-testid="app-dialog-choice-sold"]').click();
    await expect(p).resolves.toBe("sold");

    p = choiceDialog("What do you want to do?", choices);
    await tick();
    document.querySelector('[data-testid="app-dialog-choice-delete"]').click();
    await expect(p).resolves.toBe("delete");

    // The explicit cancel choice resolves its own value; callers
    // treat it (and null) as "send nothing".
    p = choiceDialog("What do you want to do?", choices);
    await tick();
    document.querySelector('[data-testid="app-dialog-choice-cancel"]').click();
    await expect(p).resolves.toBe("cancel");

    p = choiceDialog("What do you want to do?", choices);
    await tick();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await expect(p).resolves.toBeNull();

    p = choiceDialog("What do you want to do?", choices);
    await tick();
    const overlay = document.querySelector('[data-testid="app-dialog-overlay"]');
    overlay.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    await expect(p).resolves.toBeNull();
  });
});
