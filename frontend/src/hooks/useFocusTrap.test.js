import { focusableWithin } from "./useFocusTrap";

describe("focusableWithin", () => {
    test("returns enabled focusables in DOM order, skips disabled/hidden", () => {
        document.body.innerHTML = `
            <div id="dlg">
                <button type="button" id="a">a</button>
                <button type="button" id="b" disabled>b</button>
                <a id="c" href="/x">c</a>
                <span id="d" tabindex="0" aria-hidden="true">d</span>
                <input id="e" />
                <span id="f" tabindex="-1">f</span>
            </div>`;
        const ids = focusableWithin(document.getElementById("dlg"))
            .map((el) => el.id);
        expect(ids).toEqual(["a", "c", "e"]);
    });

    test("malformed root yields empty list instead of throwing", () => {
        expect(focusableWithin(null)).toEqual([]);
        expect(focusableWithin({})).toEqual([]);
        expect(focusableWithin(undefined)).toEqual([]);
    });
});
