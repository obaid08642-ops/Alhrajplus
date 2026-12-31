import React, { act, useState } from "react";
import { createRoot } from "react-dom/client";
import TaxonomyFields from "./TaxonomyFields";
import api from "@/lib/api";

// Behavioural proof for the owner report (2027-01-01): brand/model/
// year were free text and typing one letter jumped to the next
// field. These tests drive the real component with a mocked catalog
// API: lists open, search filters, a pick fills the dependent list,
// and typing never advances.

jest.mock("@/lib/api", () => ({
    __esModule: true,
    default: { get: jest.fn() },
}));

global.IS_REACT_ACT_ENVIRONMENT = true;

const CATALOGS = {
    phones: {
        brands: ["Apple", "Samsung", "Huawei", "Xiaomi", "Honor", "Oppo", "Vivo", "Realme", "Nokia", "Sony", "Other"],
        models: {
            Samsung: ["Galaxy S24 Ultra", "Galaxy S24", "Other"],
            Apple: ["iPhone 16 Pro Max", "iPhone 16", "Other"],
            Huawei: ["Pura 70 Ultra", "Mate 60 Pro", "Other"],
        },
    },
    cars: {
        brands: ["Toyota", "Mercedes-Benz", "BMW", "Hyundai", "Kia", "Nissan", "Ford", "Honda", "Audi", "Lexus", "Other"],
        models: {
            Toyota: ["Camry", "Corolla", "Land Cruiser", "Other"],
            BMW: ["3 Series", "X5", "Other"],
        },
        trims: { "Toyota|Camry": ["LE", "SE", "Other"] },
    },
};

function mockCatalogApi() {
    api.get.mockImplementation((url, { params = {} } = {}) => {
        const name = url.split("/").pop();
        const cat = CATALOGS[name];
        if (!cat) return Promise.reject(new Error("no catalog"));
        if (params.brand && params.model) {
            if (name === "phones") {
                return Promise.resolve({ data: { name, kind: "variants",
                    storage: ["256GB"], color: ["Black", "White"] } });
            }
            const trims = cat.trims[`${params.brand}|${params.model}`]
                || ["Other"];
            return Promise.resolve({ data: { name, kind: "trims",
                entries: trims.map((t) => ({ key: t, label: t })) } });
        }
        if (params.brand) {
            const models = cat.models[params.brand] || ["Other"];
            return Promise.resolve({ data: { name, kind: "models",
                entries: models.map((m) => ({ key: m, label: m })) } });
        }
        return Promise.resolve({ data: { name, kind: "brands",
            entries: cat.brands.map((b) => ({ key: b, label: b })) } });
    });
}

const identity = { prominence: "primary", group: "identity",
    required: true };
const PHONES = { key: "phones", fields: [
    { key: "brand", label: "الماركة", field_type: "catalog",
        catalog: "phones", ...identity },
    { key: "model", label: "الموديل", field_type: "catalog",
        catalog: "phones", ...identity },
    { key: "color", label: "اللون", field_type: "text",
        prominence: "primary", group: "identity" },
    { key: "condition", label: "الحالة", field_type: "select",
        required: true, prominence: "primary", group: "condition",
        options_detail: [{ key: "new", label: "جديد" },
            { key: "used", label: "مستعمل" }] },
    { key: "notes", label: "ملاحظات", field_type: "text",
        prominence: "primary", group: "specs" },
] };
const CARS = { key: "cars", fields: [
    { key: "brand", label: "الماركة", field_type: "catalog",
        catalog: "cars", ...identity },
    { key: "model", label: "الموديل", field_type: "catalog",
        catalog: "cars", ...identity },
    { key: "trim", label: "الفئة", field_type: "catalog",
        catalog: "cars", prominence: "primary", group: "identity" },
    { key: "year", label: "سنة الصنع", field_type: "number",
        required: true, min: 1920, max: 2027,
        prominence: "primary", group: "specs" },
] };

let container;
let root;
let filled;

function Harness({ category, subcategory }) {
    const [values, setValues] = useState({});
    return (
        <TaxonomyFields category={category} subcategory={subcategory}
            value={values}
            onChange={(patch) => setValues((v) => ({ ...v, ...patch }))}
            onFieldFilled={(k, v) => filled.push([k, v])}
            tr={(v) => v} lang="ar" />
    );
}

async function render(category, subcategory) {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
        root.render(<Harness category={category}
            subcategory={subcategory} />);
    });
    // Let catalog fetches resolve.
    await act(async () => {});
}

const byTestId = (id) => container.querySelector(
    `[data-testid="${id}"]`);

async function click(el) {
    await act(async () => { el.click(); });
}

async function type(el, value) {
    const setter = Object.getOwnPropertyDescriptor(
        window.HTMLInputElement.prototype, "value").set;
    await act(async () => {
        setter.call(el, value);
        el.dispatchEvent(new window.Event("input", { bubbles: true }));
    });
}

beforeEach(() => {
    filled = [];
    mockCatalogApi();
});

afterEach(async () => {
    await act(async () => { root.unmount(); });
    container.remove();
    jest.clearAllMocks();
});

describe("phones: brand/model are searchable scroll lists", () => {
    test("brand list shows Samsung/Huawei/Apple + explicit other", async () => {
        await render(PHONES, "smartphones");
        // Not a text input, and model waits for the brand.
        expect(byTestId("field-brand").tagName).toBe("BUTTON");
        expect(byTestId("field-model").disabled).toBe(true);
        await click(byTestId("field-brand"));
        for (const brand of ["Apple", "Samsung", "Huawei"]) {
            expect(byTestId(`field-brand-option-${brand}`)).not.toBeNull();
        }
        expect(byTestId("field-brand-option-other").textContent)
            .toContain("أخرى");
        // Search filters the list; typing in search picks nothing.
        await type(byTestId("field-brand-search"), "sam");
        expect(byTestId("field-brand-option-Samsung")).not.toBeNull();
        expect(byTestId("field-brand-option-Huawei")).toBeNull();
        expect(filled).toEqual([]);
    });

    test("picking Samsung fills the model list; picking a model fills colors", async () => {
        await render(PHONES, "smartphones");
        await click(byTestId("field-brand"));
        await click(byTestId("field-brand-option-Samsung"));
        expect(filled).toEqual([["brand", "Samsung"]]);
        await act(async () => {});
        expect(byTestId("field-model").disabled).toBe(false);
        await click(byTestId("field-model"));
        expect(byTestId("field-model-option-Galaxy S24 Ultra"))
            .not.toBeNull();
        await click(byTestId("field-model-option-Galaxy S24 Ultra"));
        await act(async () => {});
        await click(byTestId("field-color"));
        expect(byTestId("field-color-option-Black")).not.toBeNull();
        expect(byTestId("field-color-option-other")).not.toBeNull();
    });

    test("other is explicit: manual input appears only after picking it, typing does not advance", async () => {
        await render(PHONES, "smartphones");
        expect(byTestId("field-brand-other")).toBeNull();
        await click(byTestId("field-brand"));
        await click(byTestId("field-brand-option-other"));
        const manual = byTestId("field-brand-other");
        expect(manual).not.toBeNull();
        expect(document.activeElement).toBe(manual);
        filled = [];
        await type(manual, "T");
        await type(manual, "Tecno");
        // Still in the same field, no journey advance from typing.
        expect(document.activeElement).toBe(byTestId("field-brand-other"));
        expect(filled).toEqual([]);
    });

    test("typing one letter in a text field never advances", async () => {
        await render(PHONES, "smartphones");
        await click(byTestId("taxonomy-more-details"));
        const notes = byTestId("field-notes");
        notes.focus();
        await type(notes, "ا");
        expect(document.activeElement).toBe(byTestId("field-notes"));
        expect(filled).toEqual([]);
    });
});

describe("cars: brand -> model -> trim, year is a list", () => {
    test("brand list, model cascade, trim cascade, year list", async () => {
        await render(CARS, "cars_used");
        await click(byTestId("field-brand"));
        for (const brand of ["Toyota", "Mercedes-Benz", "BMW"]) {
            expect(byTestId(`field-brand-option-${brand}`)).not.toBeNull();
        }
        await click(byTestId("field-brand-option-Toyota"));
        await act(async () => {});
        await click(byTestId("field-model"));
        expect(byTestId("field-model-option-Camry")).not.toBeNull();
        expect(byTestId("field-model-option-Corolla")).not.toBeNull();
        await click(byTestId("field-model-option-Camry"));
        await act(async () => {});
        await click(byTestId("field-trim"));
        expect(byTestId("field-trim-option-LE")).not.toBeNull();
        await click(byTestId("field-trim-option-LE"));

        // Year: a scroll list with search, not a number input.
        expect(byTestId("field-year").tagName).toBe("BUTTON");
        await click(byTestId("field-year"));
        expect(byTestId("field-year-option-2027")).not.toBeNull();
        expect(byTestId("field-year-option-2020")).not.toBeNull();
        await type(byTestId("field-year-search"), "2024");
        expect(byTestId("field-year-option-2024")).not.toBeNull();
        expect(byTestId("field-year-option-2020")).toBeNull();
        await click(byTestId("field-year-option-2024"));
        expect(byTestId("field-year").textContent).toContain("2024");
        expect(filled).toContainEqual(["year", "2024"]);
    });
});
