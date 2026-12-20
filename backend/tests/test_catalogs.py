"""Structure validation for backend/catalogs.py (Phase 1 slice 1B).

Guards the cascading-catalog data contract both clients consume:
brand -> model -> trims (cars), brand -> model -> {storage, color} (phones),
with the "Other" sentinel present and last at every level so posting is
never blocked by a missing catalog entry.
"""
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from catalogs import (  # noqa: E402
    CAR_CATALOG,
    PHONE_CATALOG,
    car_brands,
    car_models,
    car_trims,
    phone_brands,
    phone_models,
    phone_variants,
    years_window,
)

# Brands whose absence was the Phase 1 slice 1B defect.
REQUIRED_CAR_BRANDS = [
    "BYD", "Changan", "Haval", "Jetour", "Chery", "Mitsubishi", "Mazda",
    "Suzuki", "Isuzu", "Volkswagen", "GAC", "Hongqi", "Tank", "Exeed",
    "Omoda", "Jaecoo", "Leapmotor", "Lucid", "Ram", "Cadillac", "Lincoln",
    "Infiniti", "Genesis", "Mini", "Fiat", "Opel", "Peugeot", "Renault",
    "Citroen", "Skoda", "Seat", "Cupra", "Subaru", "Volvo", "Jaguar",
    "Bentley",
]
REQUIRED_PHONE_BRANDS = [
    "Realme", "Vivo", "Infinix", "Tecno", "Motorola", "Sony", "Nokia",
    "Nubia", "iQOO", "Asus",
]


def test_car_catalog_counts():
    real_brands = [b for b in CAR_CATALOG if b != "Other"]
    model_entries = sum(len(models) for models in CAR_CATALOG.values())
    print(f"cars: {len(real_brands)} brands, {model_entries} model entries")
    # Before slice 1B: 19 brands / 164 model entries.
    assert len(real_brands) >= 70
    assert model_entries >= 600


def test_phone_catalog_counts():
    real_brands = [b for b in PHONE_CATALOG if b != "Other"]
    model_entries = sum(len(models) for models in PHONE_CATALOG.values())
    print(f"phones: {len(real_brands)} brands, {model_entries} model entries")
    # Before slice 1B: 9 brands / 94 model entries.
    assert len(real_brands) >= 19
    assert model_entries >= 200


def test_required_brands_present():
    for brand in REQUIRED_CAR_BRANDS:
        assert brand in CAR_CATALOG, f"missing car brand {brand}"
    for brand in REQUIRED_PHONE_BRANDS:
        assert brand in PHONE_CATALOG, f"missing phone brand {brand}"


def test_car_structure():
    assert list(CAR_CATALOG)[-1] == "Other"
    assert CAR_CATALOG["Other"] == {"Other": ["Other"]}
    for brand, models in CAR_CATALOG.items():
        assert isinstance(brand, str) and brand.strip()
        assert isinstance(models, dict) and models, brand
        assert list(models)[-1] == "Other", f"{brand}: Other model must be last"
        names = list(models)
        assert len(names) == len(set(names)), f"{brand}: duplicate models"
        assert len([n for n in names if n != "Other"]) >= 1 or brand == "Other"
        for model, trims in models.items():
            assert isinstance(model, str) and model.strip(), brand
            assert isinstance(trims, list) and trims, f"{brand}/{model}"
            assert all(isinstance(t, str) and t.strip() for t in trims)
            assert len(trims) == len(set(trims)), f"{brand}/{model}: duplicate trims"
            assert trims[-1] == "Other", f"{brand}/{model}: Other trim must be last"


def test_phone_structure():
    assert list(PHONE_CATALOG)[-1] == "Other"
    assert PHONE_CATALOG["Other"] == {"Other": {"storage": ["Other"], "color": ["Other"]}}
    for brand, models in PHONE_CATALOG.items():
        assert isinstance(brand, str) and brand.strip()
        assert isinstance(models, dict) and models, brand
        assert list(models)[-1] == "Other", f"{brand}: Other model must be last"
        names = list(models)
        assert len(names) == len(set(names)), f"{brand}: duplicate models"
        for model, variants in models.items():
            assert isinstance(model, str) and model.strip(), brand
            assert set(variants) == {"storage", "color"}, f"{brand}/{model}"
            for key in ("storage", "color"):
                values = variants[key]
                assert isinstance(values, list) and values, f"{brand}/{model}/{key}"
                assert all(isinstance(v, str) and v.strip() for v in values)
                assert len(values) == len(set(values)), f"{brand}/{model}/{key}: duplicates"


def test_no_case_insensitive_brand_or_model_duplicates():
    for catalog in (CAR_CATALOG, PHONE_CATALOG):
        brands = [b.lower() for b in catalog]
        assert len(brands) == len(set(brands))
        for brand, models in catalog.items():
            names = [m.lower() for m in models]
            assert len(names) == len(set(names)), f"{brand}: case-duplicate models"


def test_helpers():
    assert car_brands()[-1] == "Other"
    assert phone_brands()[-1] == "Other"
    assert car_models("BYD")[-1] == "Other"
    assert car_trims("Toyota", "Camry")[0] == "LE"  # pre-existing entry intact
    assert car_models("NoSuchBrand") == ["Other"]
    assert car_trims("Toyota", "NoSuchModel") == ["Other"]
    assert phone_models("Realme")[-1] == "Other"
    assert set(phone_variants("Apple", "iPhone 16")) == {"storage", "color"}
    assert phone_variants("Apple", "NoSuchModel") == {
        "storage": ["Other"], "color": ["Other"]}
    years = years_window()
    assert len(years) == 31 and years == sorted(years, reverse=True)


def test_helpers_return_copies_not_live_catalog():
    trims = car_trims("Toyota", "Camry")
    trims.append("HACKED")
    assert "HACKED" not in car_trims("Toyota", "Camry")
    variants = phone_variants("Apple", "iPhone 16")
    variants["storage"].append("HACKED")
    variants["new"] = ["x"]
    fresh = phone_variants("Apple", "iPhone 16")
    assert "HACKED" not in fresh["storage"] and "new" not in fresh


def test_helpers_malformed_inputs_do_not_crash():
    assert car_models([]) == ["Other"]
    assert car_models(None) == ["Other"]
    assert car_trims("Toyota", []) == ["Other"]
    assert car_trims({}, "Camry") == ["Other"]
    assert phone_models({}) == ["Other"]
    assert phone_variants({}, "iPhone 16") == {"storage": ["Other"], "color": ["Other"]}
    assert phone_variants("Apple", []) == {"storage": ["Other"], "color": ["Other"]}
    assert len(years_window("30")) == 31
    assert len(years_window(None)) == 31
    assert len(years_window(float("nan"))) == 31
    assert len(years_window(10 ** 9)) == 101
    assert len(years_window(-5)) == 1
    assert len(years_window(2.9)) == 3
    assert len(years_window(10 ** 400)) == 31
    assert len(years_window(-(10 ** 400))) == 31
