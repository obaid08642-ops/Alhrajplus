import { rowsOfMine } from "../lib/myListingPicker";

test("picker rows accept array and items payloads, unwrap listing", () => {
    expect(rowsOfMine([{ id: "a" }, { listing: { id: "b" } }, {}]))
        .toEqual([{ id: "a" }, { id: "b" }]);
    expect(rowsOfMine({ items: [{ id: "c" }] })).toEqual([{ id: "c" }]);
    expect(rowsOfMine(null)).toEqual([]);
});
