import { rowsOfMine } from "./myListingPicker";

describe("rowsOfMine malformed inputs", () => {
    test("healthy rows unwrap listing wrappers and keep ids", () => {
        expect(rowsOfMine([{ id: 1 }, { listing: { id: 2 } }])).toEqual([{ id: 1 }, { id: 2 }]);
        expect(rowsOfMine({ items: [{ id: 3 }] })).toEqual([{ id: 3 }]);
    });

    test("null or undefined rows are dropped instead of throwing", () => {
        expect(rowsOfMine([null])).toEqual([]);
        expect(rowsOfMine([undefined])).toEqual([]);
        expect(rowsOfMine([{ id: 1 }, null, { listing: { id: 2 } }])).toEqual([{ id: 1 }, { id: 2 }]);
        expect(rowsOfMine({ items: [null, { id: 4 }] })).toEqual([{ id: 4 }]);
    });

    test("non-record rows and malformed payloads yield no rows", () => {
        expect(rowsOfMine(["x", 42, true, { listing: null }, { listing: "x" }, {}])).toEqual([]);
        expect(rowsOfMine(null)).toEqual([]);
        expect(rowsOfMine("x")).toEqual([]);
        expect(rowsOfMine({ items: "x" })).toEqual([]);
    });
});
