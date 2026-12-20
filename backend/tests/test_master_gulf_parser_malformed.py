"""master_gulf_parser malformed-entry tests (fail-closed parsing).

The gulf_master file is hand-compiled, so a malformed entry (a bare
string/null in a cities list, a numeric name or country id, an
unhashable region id) must be skipped or read as absent -- never
crash the whole parse, and never emit a phantom nameless location
row (".../None") into the locations collection.
"""
import master_gulf_parser as mgp


def _parse(tmp_path, text):
    path = tmp_path / "gulf_master.txt"
    path.write_text(text, encoding="utf-8")
    return mgp.parse_gulf_file(str(path))


VALID = (
    '{"id":"SA-CENTRAL","type":"Region","name_ar":"الوسطى",'
    '"name_en":"Central","cities":[{"id":"RUH","name_ar":"الرياض",'
    '"name_en":"Riyadh","districts":[{"id":"D1","name_en":"Olaya"}]}]}'
    ' {"id":"GCC-REMAINING-COUNTRIES","countries":[{"id":"AE",'
    '"states_or_emirates":[{"id":"DXB","name_en":"Dubai","cities":'
    '[{"id":"DXB-C","name_en":"Dubai City"}]}]}]}'
)


def test_valid_file_unchanged(tmp_path):
    records, stats = _parse(tmp_path, VALID)
    assert stats["total"] == 5
    assert stats["SA_cities"] == 1 and stats["SA_districts"] == 1
    assert stats["AE_regions_emirates"] == 1 and stats["AE_cities"] == 1
    assert [r["name"] for r in records] == [
        "Central", "Riyadh", "Olaya", "Dubai", "Dubai City"]


def test_malformed_entries_skipped_not_crashing(tmp_path):
    text = (
        '{"id":"SA-CENTRAL","type":"Region","name_en":"Central",'
        '"cities":["Riyadh",null,{"id":"RUH","name_en":"Riyadh",'
        '"districts":[null,"Olaya",{"id":"D1","name_en":"Olaya"}]}]}'
        ' {"id":["SA"],"type":"Region","name_en":"Broken","cities":[]}'
        ' {"id":"GCC-REMAINING-COUNTRIES","countries":[{"id":971,'
        '"states_or_emirates":[]},{"id":"AE","states_or_emirates":'
        '["Dubai",{"id":"DXB","name_en":"Dubai","cities":[42]}]}]}'
    )
    records, stats = _parse(tmp_path, text)
    # The unhashable-id region still parses by name (no crash).
    assert [r["name"] for r in records] == [
        "Central", "Riyadh", "Olaya", "Broken", "Dubai"]
    assert stats["total"] == 5


def test_non_string_names_and_no_phantom_rows(tmp_path):
    text = (
        '{"id":"SA-CENTRAL","type":"Region","name_en":123,'
        '"name_ar":"الوسطى","cities":[{},{"name_en":456},'
        '{"id":"RUH","name_en":"Riyadh"}]}'
    )
    records, stats = _parse(tmp_path, text)
    assert stats["total"] == 2
    assert records[0]["name"] == "الوسطى"
    assert records[1]["name"] == "Riyadh"
    assert all("None" not in (r["admin2"] or "") for r in records)
    assert all(r["name"] for r in records)
