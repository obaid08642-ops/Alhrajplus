// In-app confirm/prompt dialogs replacing window.confirm/window.prompt
// (audit 2026-12-22): native dialogs block the thread, ignore app
// theme/RTL/i18n, and are untestable. Imperative promise API so call
// sites stay one-line: `if (!(await confirmDialog(msg))) return;`
// Labels default to Arabic canonical copy; callers may pass translated
// confirmLabel/cancelLabel. Fails closed (false/null) without a DOM.

let openDialog = null;

function buildDialog({ message, defaultValue, isPrompt, confirmLabel, cancelLabel }) {
    return new Promise((resolve) => {
        if (typeof document === "undefined" || !document.body) {
            resolve(isPrompt ? null : false);
            return;
        }
        // One dialog at a time: a second request cancels the first
        // (fail closed) instead of stacking overlays.
        if (openDialog) openDialog(isPrompt ? null : false);

        const previouslyFocused = document.activeElement;
        const overlay = document.createElement("div");
        overlay.setAttribute("data-testid", "app-dialog-overlay");
        overlay.style.cssText = "position:fixed;inset:0;z-index:9999;display:flex;align-items:center;justify-content:center;padding:16px;background:rgba(0,0,0,.55)";
        const box = document.createElement("div");
        box.setAttribute("role", "alertdialog");
        box.setAttribute("aria-modal", "true");
        box.setAttribute("aria-label", String(message ?? ""));
        box.style.cssText = "background:var(--surface,#fff);color:var(--text,#111);border:1px solid var(--border,#ddd);border-radius:16px;padding:20px;max-width:420px;width:100%;box-shadow:0 20px 50px rgba(0,0,0,.3)";
        const text = document.createElement("p");
        text.textContent = String(message ?? "");
        text.style.cssText = "margin:0 0 16px;font-size:15px;line-height:1.6;white-space:pre-wrap;word-break:break-word";
        box.appendChild(text);

        let input = null;
        if (isPrompt) {
            input = document.createElement("input");
            input.type = "text";
            input.value = defaultValue == null ? "" : String(defaultValue);
            input.setAttribute("data-testid", "app-dialog-input");
            input.setAttribute("aria-label", String(message ?? ""));
            input.style.cssText = "width:100%;box-sizing:border-box;margin:0 0 16px;padding:10px 12px;border-radius:10px;border:1px solid var(--border,#ccc);background:var(--surface-elevated,#f6f6f6);color:var(--text,#111);font-size:15px";
            box.appendChild(input);
        }

        const row = document.createElement("div");
        row.style.cssText = "display:flex;gap:10px;justify-content:flex-end";
        const cancelBtn = document.createElement("button");
        cancelBtn.type = "button";
        cancelBtn.textContent = cancelLabel || "إلغاء"; // i18n-data: canonical copy, caller may override translated
        cancelBtn.setAttribute("data-testid", "app-dialog-cancel");
        cancelBtn.style.cssText = "padding:10px 18px;border-radius:10px;border:1px solid var(--border,#ccc);background:transparent;color:var(--text,#111);font-weight:700;cursor:pointer;min-height:44px";
        const confirmBtn = document.createElement("button");
        confirmBtn.type = "button";
        confirmBtn.textContent = confirmLabel || "تأكيد"; // i18n-data: canonical copy, caller may override translated
        confirmBtn.setAttribute("data-testid", "app-dialog-confirm");
        confirmBtn.style.cssText = "padding:10px 18px;border-radius:10px;border:0;background:var(--primary,#0a7);color:var(--primary-fg,#fff);font-weight:700;cursor:pointer;min-height:44px";
        row.append(cancelBtn, confirmBtn);
        box.appendChild(row);
        overlay.appendChild(box);

        let settled = false;
        const finish = (value) => {
            if (settled) return;
            settled = true;
            if (openDialog === finish) openDialog = null;
            document.removeEventListener("keydown", onKey, true);
            overlay.remove();
            if (previouslyFocused?.focus) { try { previouslyFocused.focus(); } catch (_) {} }
            resolve(value);
        };
        openDialog = finish;
        const confirmValue = () => (isPrompt ? input.value : true);
        const cancelValue = () => (isPrompt ? null : false);
        confirmBtn.addEventListener("click", () => finish(confirmValue()));
        cancelBtn.addEventListener("click", () => finish(cancelValue()));
        overlay.addEventListener("mousedown", (e) => { if (e.target === overlay) finish(cancelValue()); });
        const onKey = (e) => {
            if (e.key === "Escape") { e.preventDefault(); finish(cancelValue()); }
            else if (e.key === "Enter" && isPrompt && document.activeElement === input) {
                e.preventDefault(); finish(confirmValue());
            } else if (e.key === "Tab") {
                // Keep focus inside the modal.
                const focusables = [input, cancelBtn, confirmBtn].filter(Boolean);
                const idx = focusables.indexOf(document.activeElement);
                e.preventDefault();
                const next = e.shiftKey
                    ? focusables[(idx <= 0 ? focusables.length : idx) - 1]
                    : focusables[(idx + 1) % focusables.length];
                next.focus();
            }
        };
        document.addEventListener("keydown", onKey, true);
        document.body.appendChild(overlay);
        (input || cancelBtn).focus();
        if (input) input.select();
    });
}

export function confirmDialog(message, opts = {}) {
    return buildDialog({ message, isPrompt: false, ...opts });
}

export function promptDialog(message, defaultValue = "", opts = {}) {
    return buildDialog({ message, defaultValue, isPrompt: true, ...opts });
}
