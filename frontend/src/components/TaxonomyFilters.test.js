import React, { act, useState } from "react";
import { createRoot } from "react-dom/client";
import TaxonomyFilters, { cfParams } from "./TaxonomyFilters";
import api from "@/lib/api";

// Search/post spec link proof: picking a category (phones) with no
// subcategory shows brand/model filters from the same catalog the
// posting form uses; picking a model emits the exact stored key as
// cf[model]; year is a searchable list; "other" is last + explicit.

jest.mock("@/lib/api", () => ({
    __esModule: true,
    default: { get: jest.fn() },
}));

global.IS_REACT_ACT_ENVIRONMENT = true;

const PHONES = { key: "phones", fields: [
    { key: "brand", label: "الماركة", field_type: "catalog", catalog: "phones",
        required: true, filterable: true,
        subcategories: ["smartphones", "tablets", "smart_watches"] },
    { key: "model", label: "الموديل", field_type: "catalog", catalog: "phones",
        required: true, filterable: true,
        subcategories: ["smartphones", "tablets"] },
    { key: "storage", label: "التخزين", field_type: "select", filterable: true,
        subcategories: ["smartphones", "tablets"],
        options_detail: [{ key: "256gb", label: "256GB" }] },
    { key: "negotiable", label: "قابل للتفاوض", field_type: "boolean",
        filterable: true },
] };
const CARS = { key: "cars", fields: [
    { key: "brand", label: "الماركة", field_type: "catalog", catalog: "cars",
        required: true, filterable: true, subcategories: ["cars_used"] },
    { key: "model", label: "الموديل", field_type: "catalog", catalog: "cars",
        required: true, filterable: true, subcategories: ["cars_used"] },
    { key: "year", label: "سنة الصنع", field_type: "number", required: true,
        filterable: true, min: 2000, max: 2027, subcategories: ["cars_used"] },
] };

let container;
let root;
let lastValue;

function Harness({ category, subcategory = "" }) {
    const [values, setValues] = useState({});
    lastValue = values;
    return (
        <TaxonomyFilters category={category} subcategory={subcategory}
            value={values} onChange={setValues} tr={(v) => v} lang="ar" />
    );
}

async function render(category, subcategory) {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
        root.render(<Harness category={category} subcategory={subcategory} />);
    });
    await act(async () => {});
}

const byTestId = (id) => container.querySelector(`[data-testid="${id}"]`);
async function click(el) { await act(async () => { el.click(); }); }

beforeEach(() => {
    jest.clearAllMocks();
    api.get.mockImplementation((url, { params = {} } = {}) => {
        const name = url.split("/").pop();
        if (params.brand) {
            const models = name === "phones"
                ? ["Galaxy S24 Ultra", "Galaxy S24"]
                : ["Camry", "Corolla"];
            return Promise.resolve({ data: { name, kind: "models",
                entries: models.map((m) => ({ key: m, label: m })) } });
        }
        const brands = name === "phones"
            ? ["Apple", "Samsung"] : ["Toyota", "BMW"];
        return Promise.resolve({ data: { name, kind: "brands",
            entries: brands.map((b) => ({ key: b, label: b })) } });
    });
});

afterEach(async () => {
    await act(async () => { root.unmount(); });
    container.remove();
});

test("phones category alone shows brand+model pickers; model pick emits cf[model] stored key", async () => {
    await render(PHONES, "");
    expect(byTestId("filter-brand")).toBeTruthy();
    expect(byTestId("filter-model")).toBeTruthy();
    // Model is disabled with a reason until a brand is picked.
    expect(byTestId("filter-model").disabled).toBe(true);
    expect(byTestId("filter-model-hint").textContent).toContain("الماركة");

    await click(byTestId("filter-brand"));
    const options = [...container.querySelectorAll(
        '[data-testid^="filter-brand-option-"]')];
    // "الكل" first, explicit "أخرى" last.
    expect(options[0].dataset.testid).toBe("filter-brand-option-");
    expect(options[options.length - 1].dataset.testid)
        .toBe("filter-brand-option-other");

    await click(byTestId("filter-brand-option-Samsung"));
    await act(async () => {});
    expect(lastValue).toEqual({ brand: "Samsung" });
    expect(byTestId("filter-model").disabled).toBe(false);

    await click(byTestId("filter-model"));
    await click(byTestId("filter-model-option-Galaxy S24 Ultra"));
    expect(lastValue).toEqual(
        { brand: "Samsung", model: "Galaxy S24 Ultra" });
    expect(cfParams(lastValue)).toEqual({
        "cf[brand]": "Samsung", "cf[model]": "Galaxy S24 Ultra",
    });
    // Active chips name the stored values; clearing brand resets model.
    expect(byTestId("filter-chip-model")).toBeTruthy();
    await click(byTestId("filter-chip-brand"));
    expect(lastValue).toEqual({});
});

test("cars year filter is a searchable list range, not free text", async () => {
    await render(CARS, "");
    expect(byTestId("filter-year-min")).toBeTruthy();
    expect(byTestId("filter-year-min").tagName).toBe("BUTTON");
    await click(byTestId("filter-year-min"));
    expect(byTestId("filter-year-min-option-2020")).toBeTruthy();
    await click(byTestId("filter-year-min-option-2020"));
    expect(cfParams(lastValue)).toEqual({ "cf[year][min]": "2020" });
});

test("cfParams keeps boolean false and ranges (stored-shape parity)", () => {
    expect(cfParams({
        negotiable: "false", year: { min: "2020", max: "2024" },
        features: ["abs", "camera"], brand: "other", brand_other: "XYZ",
    })).toEqual({
        "cf[negotiable]": "false",
        "cf[year][min]": "2020", "cf[year][max]": "2024",
        "cf[features]": "abs,camera",
        "cf[brand]": "other", "cf[brand_other]": "XYZ",
    });
});
