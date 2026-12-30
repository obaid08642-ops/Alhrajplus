import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { act } from "react";
import useFocusOnMount from "./useFocusOnMount";

global.IS_REACT_ACT_ENVIRONMENT = true;

function Harness() {
    const [open, setOpen] = useState(false);
    const inputRef = useFocusOnMount(open);
    return (
        <div>
            <button type="button" data-testid="open"
                onClick={() => setOpen(true)}>open</button>
            {open && <input ref={inputRef} data-testid="field" />}
        </div>
    );
}

test("focus moves to the field only after the user reveals it", async () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    await act(async () => { root.render(<Harness />); });
    const opener = host.querySelector("[data-testid='open']");
    opener.focus();
    expect(document.activeElement).toBe(opener);
    await act(async () => { opener.click(); });
    expect(document.activeElement)
        .toBe(host.querySelector("[data-testid='field']"));
    await act(async () => { root.unmount(); });
    host.remove();
});
