import re
from datetime import date, timedelta

import pytest

from app import daily_tasks


@pytest.mark.parametrize(
    "template, name, expected",
    [
        ("{name}'e yaz", "İlayda", "İlayda'ya yaz"),
        ("{name}'e yaz", "Kayra", "Kayra'ya yaz"),
        ("{name}'e yaz", "Elif", "Elif'e yaz"),
        ("{name}'e yaz", "Ufuk", "Ufuk'a yaz"),
        ("{name}'in işi", "İlayda", "İlayda'nın işi"),
        ("{name}'in işi", "Elif", "Elif'in işi"),
        ("{name}'in işi", "Onur", "Onur'un işi"),
        ("{name}'in işi", "Gözde", "Gözde'nin işi"),
        ("{name}'le yürü", "Kayra", "Kayra'yla yürü"),
        ("{name}'le yürü", "Elif", "Elif'le yürü"),
        ("{name}'le yürü", "Onur", "Onur'la yürü"),
        ("{name}'i dinle", "İlayda", "İlayda'yı dinle"),
        ("{name}'i dinle", "Elif", "Elif'i dinle"),
        ("{name}'i dinle", "Türkü", "Türkü'yü dinle"),
        ("Bugün {name} için", "Kayra", "Bugün Kayra için"),
    ],
)
def test_fill_name_suffixes(template, name, expected):
    assert daily_tasks.fill_name(template, name) == expected


def test_ensure_day_prunes_old_days():
    today = date(2026, 12, 5)
    state = {"days": {"2026-10-01": {}, "2026-11-20": {}}}
    state = daily_tasks.ensure_day(state, today, "Kayra", "İlayda")
    assert set(state["days"]) == {"2026-11-20", "2026-12-05"}


@pytest.mark.parametrize("name", ["İlayda", "Kayra"])
def test_selected_tasks_have_valid_suffixes(name):
    bad = re.compile(re.escape(name) + r"'(e|in|le|i)\b")
    start = date(2026, 1, 1)
    for i in range(400):
        task = daily_tasks.select_task(start + timedelta(days=i), "owner", name)
        assert not bad.search(task["text"]), task["text"]
        for step in task.get("verification_steps", []):
            assert not bad.search(step), step
