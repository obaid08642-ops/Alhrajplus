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

    test("object/array/boolean/blank ids are dropped, not rendered", () => {
        expect(rowsOfMine([
            { id: { x: 1 }, title: "a" },
            { id: [1], title: "b" },
            { id: true, title: "c" },
            { id: "  ", title: "d" },
            { id: 0, title: "e" },
            { id: -3, title: "f" },
            { id: 1.5, title: "g" },
            { id: "ok-1", title: "h" },
        ])).toEqual([{ id: "ok-1", title: "h" }]);
    });

    test("non-string title/status are omitted instead of crashing React", () => {
        expect(rowsOfMine([
            { id: 1, title: { x: 1 }, status: { y: 2 } },
            { id: 2, title: ["t"], status: 42 },
            { id: 3, title: "Real", status: "active" },
        ])).toEqual([
            { id: 1 },
            { id: 2 },
            { id: 3, title: "Real", status: "active" },
        ]);
    });

    test("duplicate ids (1 vs \"1\") keep only the first option", () => {
        expect(rowsOfMine([
            { id: 1, title: "first" },
            { id: "1", title: "dup" },
            { listing: { id: 1, title: "dup2" } },
        ])).toEqual([{ id: 1, title: "first" }]);
    });

    test("malformed listing wrappers and extra fields do not leak", () => {
        expect(rowsOfMine([
            { id: 9, listing: "x" },
            { id: 9, listing: [{ id: 9 }] },
            { id: 4, title: "Kept", price: { amount: 1 }, seller: { id: 7 } },
        ])).toEqual([{ id: 4, title: "Kept" }]);
    });
});
