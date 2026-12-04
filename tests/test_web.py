import json
import time as _time
from datetime import datetime, time, timedelta, timezone
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock
from zoneinfo import ZoneInfo

import pytest
from aiohttp.test_utils import TestClient, TestServer

from app.status import ErrorBuffer
from app.web import build_web_app
from app.webauth import sign_init_data
from tests.fakes import FakeLLM

TOKEN = "123:abc"
TZ = ZoneInfo("Europe/Istanbul")


class Store:
    def __init__(self):
        self.settings = None
        self.schedules = {}
        self.notes = [{"id": 1, "text": "Süt al", "source": "ses", "created_at": datetime(2026, 10, 9, 10, tzinfo=timezone.utc)}]
        self.reminders = {}
        self.exam_calendar = {}

    async def get_settings(self):
        return self.settings

    async def save_settings(self, value):
        self.settings = value

    async def all_schedules(self):
        return {"okul": self.schedules.get(("okul", "")), "cumartesi": self.schedules.get(("dershane", "cumartesi")),
                "pazar": self.schedules.get(("dershane", "pazar"))}

    async def save_schedule(self, kind, day, data):
        self.schedules[(kind, day)] = data

    async def delete_schedule(self, kind, day=""):
        return self.schedules.pop((kind, day), None) is not None

    async def search_notes(self, q, limit=100):
        return [n for n in self.notes if q.lower() in n["text"].lower()]

    async def delete_note(self, note_id):
        before = len(self.notes)
        self.notes = [n for n in self.notes if n["id"] != note_id]
        return len(self.notes) < before

    async def pending_reminders(self):
        return [{"id": k, **v} for k, v in self.reminders.items()]

    async def add_reminder(self, text, due_at):
        rid = len(self.reminders) + 1
        self.reminders[rid] = {"text": text, "due_at": due_at}
        return rid

    async def delete_reminder(self, rid):
        return self.reminders.pop(rid, None) is not None

    async def add_exam_entry(self, subject, day, at_time="", kind="yazılı", branch=""):
        entry_id = len(self.exam_calendar) + 1
        self.exam_calendar[entry_id] = {
            "subject": subject, "day": day, "at_time": at_time, "kind": kind, "branch": branch,
        }
        return entry_id

    async def list_exam_calendar(self):
        return [{"id": k, **v} for k, v in self.exam_calendar.items()]

    async def exam_calendar_between(self, start, end):
        return [e for e in await self.list_exam_calendar() if start <= e["day"] <= end]

    async def delete_exam_entry(self, entry_id):
        return self.exam_calendar.pop(entry_id, None) is not None

    kv: dict = {}
    love_notes: list = []

    async def get_kv(self, key):
        return self.kv.get(key)

    async def set_kv(self, key, value):
        self.kv = {**self.kv, key: value}

    async def delete_kv(self, key):
        self.kv = {k: v for k, v in self.kv.items() if k != key}

    async def add_love_note(self, text):
        self.love_notes = [*self.love_notes, {"id": len(self.love_notes) + 1, "text": text}]
        return len(self.love_notes)

    async def pending_love_notes(self):
        return self.love_notes

    async def list_special_days(self):
        return []


def _tg(llm=None):
    cfg = SimpleNamespace(owner_id=42, tz=TZ, telegram_token=TOKEN, briefing_time=time(7, 0, tzinfo=TZ))
    jq = MagicMock()
    jq.get_jobs_by_name.return_value = []
    return SimpleNamespace(
        bot_data={"cfg": cfg, "db": Store(), "llm": llm or FakeLLM(), "http": None, "errors": ErrorBuffer()},
        job_queue=jq,
        bot=SimpleNamespace(send_message=AsyncMock(), send_photo=AsyncMock()),
    )


def _auth(user_id=42):
    return {"Authorization": "tma " + sign_init_data({"id": user_id}, TOKEN, int(_time.time()))}


@pytest.fixture
async def client():
    tg = _tg()
    async with TestClient(TestServer(build_web_app(tg))) as c:
        c.tg = tg
        yield c


async def test_health_and_index_public(client):
    assert await (await client.get("/health")).text() == "ok"
    resp = await client.get("/")
    assert resp.status == 200 and "telegram-web-app.js" in await resp.text()


async def test_api_requires_auth(client):
    assert (await client.get("/api/settings")).status == 401
    assert (await client.get("/api/settings", headers={"Authorization": "tma hash=x&auth_date=1"})).status == 401
    assert (await client.get("/api/settings", headers=_auth(7))).status == 403


PARTNER = {"id": 99, "name": "İlayda", "briefing_time": "07:00", "evening_enabled": True, "news_topics": ["gundem"]}


async def test_partner_only_reaches_own_endpoints(client):
    client.tg.bot_data["partner"] = dict(PARTNER)
    me = await (await client.get("/api/me", headers=_auth(99))).json()
    assert me["role"] == "partner" and me["name"] == "İlayda" and me["topics"]
    assert me["briefing"]["sections"]["weather"] is True
    assert me["briefing"]["news_count"] == 5
    assert me["briefing"]["evening_time"] == "23:00"
    for path in ("/api/settings", "/api/notes", "/api/partner", "/api/school"):
        assert (await client.get(path, headers=_auth(99))).status == 403
    resp = await client.put("/api/partner/self", json={"briefing_time": "08:00", "evening_enabled": False, "news_topics": ["spor"]}, headers=_auth(99))
    assert resp.status == 200
    assert client.tg.bot_data["partner"]["news_topics"] == ["spor"]
    assert client.tg.bot_data["db"].kv["partner"]["briefing_time"] == "08:00"
    names = [c.kwargs["name"] for c in client.tg.job_queue.run_daily.call_args_list]
    assert names == ["partner-sabah"]


async def test_love_actions_from_panel(client):
    client.tg.bot_data["partner"] = dict(PARTNER)
    client.tg.bot.send_animation = AsyncMock()
    s = await (await client.post("/api/love/action", json={"action": "kus"}, headers=_auth(99))).json()
    assert s["kus"] is True and "kus" in client.tg.bot_data["db"].kv
    assert client.tg.bot.send_animation.await_args_list[0].args[0] == 42
    assert (await client.post("/api/love/action", json={"action": "seviyorum"}, headers=_auth(99))).status == 200
    assert client.tg.bot.send_animation.await_args.args[0] == 42
    assert (await client.post("/api/love/action", json={"action": "seviyorum"}, headers=_auth())).status == 200
    assert client.tg.bot.send_animation.await_args.args[0] == 99
    assert (await client.post("/api/love/action", json={"action": "gonul"}, headers=_auth(99))).status == 400
    assert (await client.post("/api/love/action", json={"action": "kus"}, headers=_auth())).status == 200
    s = await (await client.post("/api/love/action", json={"action": "gonul"}, headers=_auth())).json()
    assert client.tg.bot.send_animation.await_args.args[0] == 99
    s = await (await client.post("/api/love/action", json={"action": "baris"}, headers=_auth(99))).json()
    assert s["kus"] is False
    assert (await (await client.get("/api/love/state", headers=_auth(99))).json())["kus"] is False


async def test_love_nicknames_are_private_to_each_role_and_personalize_actions(client):
    client.tg.bot_data["partner"] = dict(PARTNER)

    owner = await (await client.get("/api/love/nickname", headers=_auth())).json()
    partner_nickname = await (await client.get("/api/love/nickname", headers=_auth(99))).json()
    assert owner["nickname"] == partner_nickname["nickname"] == ""

    owner_saved = await client.put("/api/love/nickname", json={"nickname": "Bebeğim"}, headers=_auth())
    partner_saved = await client.put("/api/love/nickname", json={"nickname": "Aşkım"}, headers=_auth(99))
    assert owner_saved.status == partner_saved.status == 200
    assert client.tg.bot_data["db"].kv["love_nicknames"] == {"owner": "Bebeğim", "partner": "Aşkım"}

    owner_action = await (await client.post("/api/love/action", json={"action": "kus"}, headers=_auth())).json()
    partner_state = await (await client.get("/api/love/state", headers=_auth(99))).json()
    assert owner_action["recipient_address"] == "Bebeğine"
    assert partner_state["recipient_address"] == "Aşkına"
    owner_preview = await (await client.get("/api/love/templates", headers=_auth())).json()
    partner_preview = await (await client.get("/api/love/templates", headers=_auth(99))).json()
    assert next(a for a in owner_preview["actions"] if a["key"] == "seviyorum")["preview_text"].startswith("❤️ Bebeğin")
    assert next(a for a in partner_preview["actions"] if a["key"] == "seviyorum")["preview_text"].startswith("❤️ Aşkın")

    invalid = await client.put("/api/love/nickname", json={"nickname": "x" * 41}, headers=_auth())
    assert invalid.status == 400


async def test_last_love_message_can_be_deleted_from_recipient_chat(client):
    client.tg.bot_data["partner"] = dict(PARTNER)
    client.tg.bot.delete_message = AsyncMock()
    sent_at = datetime.now(TZ).isoformat()
    await client.tg.bot_data["db"].set_kv(
        "love_undo",
        {"owner": {"chat_id": PARTNER["id"], "message_id": 321, "sent_at": sent_at}},
    )

    state = await (await client.get("/api/love/state", headers=_auth())).json()
    assert state["can_undo"] is True
    response = await client.post("/api/love/undo", headers=_auth())
    assert response.status == 200
    client.tg.bot.delete_message.assert_awaited_once_with(PARTNER["id"], 321)
    assert client.tg.bot_data["db"].kv["love_undo"] == {}

    partner_state = await (await client.get("/api/love/state", headers=_auth(99))).json()
    assert partner_state["can_undo"] is False


async def test_love_undo_expires_after_48_hours(client):
    client.tg.bot_data["partner"] = dict(PARTNER)
    client.tg.bot.delete_message = AsyncMock()
    sent_at = (datetime.now(TZ) - timedelta(hours=49)).isoformat()
    await client.tg.bot_data["db"].set_kv(
        "love_undo",
        {"owner": {"chat_id": PARTNER["id"], "message_id": 321, "sent_at": sent_at}},
    )
    state = await (await client.get("/api/love/state", headers=_auth())).json()
    assert state["can_undo"] is False
    response = await client.post("/api/love/undo", headers=_auth())
    assert response.status == 409
    client.tg.bot.delete_message.assert_not_awaited()


async def test_love_templates_are_separate_by_role(client):
    client.tg.bot_data["partner"] = dict(PARTNER)
    partner_data = await (await client.get("/api/love/templates", headers=_auth(99))).json()
    assert "seviyorum" in [a["key"] for a in partner_data["actions"]]

    partner_payload = {"seviyorum": {"text": "Seni çok seviyorum!", "gif": partner_data["actions"][3]["gifs"][0]["id"]}}
    put = await client.put("/api/love/templates", json=partner_payload, headers=_auth(99))
    assert put.status == 200
    assert client.tg.bot_data["db"].kv["partner_love_templates"]["seviyorum"]["text"] == "Seni çok seviyorum!"

    owner_data = await (await client.get("/api/love/templates", headers=_auth())).json()
    assert "seviyorum" in [a["key"] for a in owner_data["actions"]]
    assert "owner_love_templates" not in client.tg.bot_data["db"].kv


async def test_custom_gif_url_and_owner_kus(client):
    client.tg.bot_data["partner"] = dict(PARTNER)
    payload = {"kus": {"text": "Boykot başladı!", "gif": "https://example.com/ozel.gif"}}
    res = await client.put("/api/love/templates", json=payload, headers=_auth())
    assert res.status == 200

    client.tg.bot.send_animation = AsyncMock()
    result = await client.post("/api/love/action", json={"action": "kus"}, headers=_auth())
    assert result.status == 200
    assert client.tg.bot.send_animation.await_args.args[1] == "https://example.com/ozel.gif"


async def test_daily_tasks_are_separate_and_failed_task_offers_penalties(client, monkeypatch):
    from app import web as web_mod

    client.tg.bot_data["partner"] = dict(PARTNER)
    monkeypatch.setattr(web_mod, "_now", lambda tz: datetime(2026, 11, 22, 8, 0, tzinfo=tz))

    owner = await (await client.get("/api/daily-tasks", headers=_auth())).json()
    assert owner["available"] is True
    assert owner["window"] == "07:00–23:00"
    assert owner["task"]["theme"] and owner["task"]["text"]
    assert owner["partner"]["status"] == "pending"

    partner = await (await client.get("/api/daily-tasks", headers=_auth(99))).json()
    assert partner["task"]["text"]
    assert "task" not in partner["owner"] or "text" not in partner["owner"]

    failed = await client.post("/api/daily-tasks", json={"action": "fail"}, headers=_auth(99))
    assert failed.status == 200
    failed_data = await failed.json()
    assert failed_data["task"]["status"] == "failed"
    assert len(failed_data["task"]["penalty_options"]) == 3

    owner = await (await client.get("/api/daily-tasks", headers=_auth())).json()
    assert owner["partner"]["status"] == "failed"
    assert owner["partner"]["penalty_options"]

    penalized = await client.post(
        "/api/daily-tasks",
        json={"action": "penalty", "target": "partner", "index": 1},
        headers=_auth(),
    )
    assert penalized.status == 200
    penalty_notice = client.tg.bot.send_message.await_args.args
    assert penalty_notice[0] == PARTNER["id"]
    assert "Cezan bu:" in penalty_notice[1]
    partner = await (await client.get("/api/daily-tasks", headers=_auth(99))).json()
    assert partner["task"]["status"] == "penalty"


async def test_daily_task_finished_status_cannot_be_changed_again(client, monkeypatch):
    from app import web as web_mod

    client.tg.bot_data["partner"] = dict(PARTNER)
    monkeypatch.setattr(web_mod, "_now", lambda tz: datetime(2026, 11, 22, 8, 0, tzinfo=tz))

    assert (await client.post("/api/daily-tasks", json={"action": "fail"}, headers=_auth(99))).status == 200
    await client.post("/api/daily-tasks", json={"action": "penalty", "target": "partner", "index": 0}, headers=_auth())

    again = await client.post("/api/daily-tasks", json={"action": "complete"}, headers=_auth(99))
    assert again.status == 409
    partner = await (await client.get("/api/daily-tasks", headers=_auth(99))).json()
    assert partner["task"]["status"] == "penalty"


async def test_daily_task_fail_is_saved_even_if_telegram_notice_fails(client, monkeypatch):
    from telegram.error import TelegramError

    from app import web as web_mod

    client.tg.bot_data["partner"] = dict(PARTNER)
    monkeypatch.setattr(web_mod, "_now", lambda tz: datetime(2026, 11, 22, 8, 0, tzinfo=tz))
    client.tg.bot.send_message = AsyncMock(side_effect=TelegramError("blocked"))

    failed = await client.post("/api/daily-tasks", json={"action": "fail"}, headers=_auth(99))
    assert failed.status == 200
    owner = await (await client.get("/api/daily-tasks", headers=_auth())).json()
    assert owner["partner"]["status"] == "failed"

    penalized = await client.post(
        "/api/daily-tasks", json={"action": "penalty", "target": "partner", "index": 0}, headers=_auth()
    )
    assert penalized.status == 200
    partner = await (await client.get("/api/daily-tasks", headers=_auth(99))).json()
    assert partner["task"]["status"] == "penalty"


def test_daily_task_and_penalty_pools_have_at_least_one_hundred_unique_options():
    from app import daily_tasks as daily_tasks_mod

    today = datetime(2026, 11, 22, tzinfo=TZ).date()
    task_keys = {(task["theme"], task["task"]) for task in daily_tasks_mod.TASK_POOL}
    penalty_options = daily_tasks_mod.select_penalties(today, "owner")

    assert len(daily_tasks_mod.TASK_POOL) >= 100
    assert len(task_keys) == len(daily_tasks_mod.TASK_POOL)
    assert len(daily_tasks_mod.PENALTIES) >= 100
    assert len(set(daily_tasks_mod.PENALTIES)) == len(daily_tasks_mod.PENALTIES)
    assert len(penalty_options) == len(set(penalty_options)) == 3
    assert penalty_options == daily_tasks_mod.select_penalties(today, "owner")
    assert set(penalty_options) <= set(daily_tasks_mod.PENALTIES)


async def test_daily_tasks_only_open_between_seven_and_twenty_three(client, monkeypatch):
    from app import web as web_mod

    client.tg.bot_data["partner"] = dict(PARTNER)
    monkeypatch.setattr(web_mod, "_now", lambda tz: datetime(2026, 11, 22, 6, 59, tzinfo=tz))
    before = await (await client.get("/api/daily-tasks", headers=_auth())).json()
    assert before["available"] is False and before["task"] is None
    assert client.tg.bot_data["db"].kv.get("daily_tasks") is None

    monkeypatch.setattr(web_mod, "_now", lambda tz: datetime(2026, 11, 22, 23, 0, tzinfo=tz))
    closed = await client.post("/api/daily-tasks", json={"action": "complete"}, headers=_auth())
    assert closed.status == 409


async def test_partner_verifies_task_steps_and_owner_sees_progress(client, monkeypatch):
    from app import web as web_mod

    client.tg.bot_data["partner"] = dict(PARTNER)
    today = datetime(2026, 11, 22, tzinfo=TZ).date()
    monkeypatch.setattr(web_mod, "_now", lambda tz: datetime(2026, 11, 22, 8, 0, tzinfo=tz))
    state = web_mod.daily_tasks.ensure_day(None, today, "Kayra", PARTNER["name"])
    day = state["days"][today.isoformat()]
    day["ai_selected"] = True
    day["owner"].update({
        "verification_steps": ["İlk madde", "İkinci madde", "Üçüncü madde"],
        "verified_steps": [],
    })
    await client.tg.bot_data["db"].set_kv("daily_tasks", state)

    partner_view = await (await client.get("/api/daily-tasks", headers=_auth(99))).json()
    assert partner_view["owner"]["text"] == day["owner"]["text"]
    assert len(partner_view["owner"]["verification_steps"]) == 3

    invalid = await client.post(
        "/api/daily-tasks",
        json={"action": "verify", "target": "owner", "completed_steps": [3]},
        headers=_auth(99),
    )
    assert invalid.status == 400
    verified = await client.post(
        "/api/daily-tasks",
        json={"action": "verify", "target": "owner", "completed_steps": [0, 2]},
        headers=_auth(99),
    )
    assert verified.status == 200
    assert client.tg.bot.send_message.await_args.args[0] == client.tg.bot_data["cfg"].owner_id
    assert "%67" in client.tg.bot.send_message.await_args.args[1]

    owner_view = await (await client.get("/api/daily-tasks", headers=_auth())).json()
    assert owner_view["task"]["progress_percent"] == 67
    assert owner_view["task"]["status"] == "pending"
    self_complete = await client.post(
        "/api/daily-tasks",
        json={"action": "complete"},
        headers=_auth(),
    )
    assert self_complete.status == 400

    completed = await client.post(
        "/api/daily-tasks",
        json={"action": "verify", "target": "owner", "completed_steps": [0, 1, 2]},
        headers=_auth(99),
    )
    assert completed.status == 200
    owner_view = await (await client.get("/api/daily-tasks", headers=_auth())).json()
    assert owner_view["task"]["progress_percent"] == 100
    assert owner_view["task"]["status"] == "completed"


async def test_daily_task_20h_reminder_includes_verified_progress(client, monkeypatch):
    from app import bot as bot_mod
    from app import daily_tasks as daily_tasks_mod

    client.tg.bot_data["partner"] = dict(PARTNER)
    today = datetime(2026, 11, 22, tzinfo=TZ).date()
    monkeypatch.setattr(bot_mod, "_now", lambda context: datetime(2026, 11, 22, 20, 0, tzinfo=TZ))
    state = daily_tasks_mod.ensure_day(None, today, "Kayra", PARTNER["name"])
    day = state["days"][today.isoformat()]
    day["owner"].update({
        "verification_steps": ["Birinci", "İkinci", "Üçüncü", "Dördüncü"],
        "verified_steps": [0],
    })
    day["partner"]["status"] = "completed"
    await client.tg.bot_data["db"].set_kv("daily_tasks", state)
    context = SimpleNamespace(bot=client.tg.bot, bot_data=client.tg.bot_data)

    await bot_mod.remind_daily_tasks(context)

    assert len(client.tg.bot.send_message.await_args_list) == 1
    reminder = client.tg.bot.send_message.await_args.args
    assert reminder[0] == client.tg.bot_data["cfg"].owner_id
    assert "%25" in reminder[1]
    assert "23:00" in reminder[1]


def test_daily_task_schedule_includes_eight_pm_reminder(client):
    from app import bot as bot_mod

    bot_mod.schedule_daily_tasks(client.tg.job_queue, TZ)

    jobs = client.tg.job_queue.run_daily.call_args_list
    assert [call.kwargs["name"] for call in jobs] == [
        "gunluk-gorev-baslangic",
        "gunluk-gorev-hatirlatma",
        "gunluk-gorev-bitir",
    ]
    assert jobs[1].kwargs["time"].hour == 20


async def test_daily_task_start_sends_each_users_own_task(client, monkeypatch):
    from app import bot as bot_mod
    from app import daily_tasks as daily_tasks_mod

    client.tg.bot_data["partner"] = dict(PARTNER)
    monkeypatch.setattr(bot_mod, "_now", lambda context: datetime(2026, 11, 22, 7, 0, tzinfo=TZ))
    context = SimpleNamespace(bot=client.tg.bot, bot_data=client.tg.bot_data)
    await bot_mod.send_daily_tasks(context)

    state = client.tg.bot_data["db"].kv["daily_tasks"]
    day = state["days"]["2026-11-22"]
    sent = client.tg.bot.send_message.await_args_list
    assert [call.args[0] for call in sent] == [client.tg.bot_data["cfg"].owner_id, PARTNER["id"]]
    assert day["owner"]["text"] in sent[0].args[1]
    assert day["partner"]["text"] in sent[1].args[1]
    assert all(f"{daily_tasks_mod.END_HOUR:02d}:00" in call.args[1] for call in sent)


async def test_daily_task_deadline_marks_unfinished_and_notifies_other_side(client, monkeypatch):
    from app import bot as bot_mod
    from app import daily_tasks as daily_tasks_mod

    client.tg.bot_data["partner"] = dict(PARTNER)
    day = datetime(2026, 11, 22, tzinfo=TZ).date()
    monkeypatch.setattr(bot_mod, "_now", lambda context: datetime(2026, 11, 22, 23, 0, tzinfo=TZ))
    state = daily_tasks_mod.ensure_day(None, day, "Kayra", PARTNER["name"])
    await client.tg.bot_data["db"].set_kv("daily_tasks", state)
    context = SimpleNamespace(
        bot=client.tg.bot,
        bot_data=client.tg.bot_data,
    )
    await bot_mod.end_daily_tasks(context)
    stored = client.tg.bot_data["db"].kv["daily_tasks"]["days"][day.isoformat()]
    assert stored["owner"]["status"] == stored["partner"]["status"] == "failed"
    assert len(client.tg.bot.send_message.await_args_list) == 2
    assert "23:00'e kadar tamamlanmadı" in stored["owner"]["outcome"]


async def test_daily_task_penalties_remain_visible_after_deadline(client, monkeypatch):
    from app import bot as bot_mod
    from app import daily_tasks as daily_tasks_mod
    from app import web as web_mod

    client.tg.bot_data["partner"] = dict(PARTNER)
    today = datetime(2026, 11, 22, tzinfo=TZ).date()
    monkeypatch.setattr(web_mod, "_now", lambda tz: datetime(2026, 11, 22, 23, 0, tzinfo=tz))
    monkeypatch.setattr(bot_mod, "_now", lambda context: datetime(2026, 11, 22, 23, 0, tzinfo=TZ))
    state = daily_tasks_mod.ensure_day(None, today, "Kayra", PARTNER["name"])
    await client.tg.bot_data["db"].set_kv("daily_tasks", state)

    result = await (await client.get("/api/daily-tasks", headers=_auth())).json()

    assert result["available"] is False
    assert result["task"]["status"] == "failed"
    assert result["partner"]["status"] == "failed"
    assert result["partner"]["penalty_options"]


async def test_owner_partner_panel(client):
    assert (await client.get("/api/partner/self", headers=_auth())).status == 404
    client.tg.bot.username = "SahaBot"
    link = (await (await client.post("/api/partner/invite", headers=_auth())).json())["link"]
    assert link.startswith("https://t.me/SahaBot?start=")
    client.tg.bot_data["partner"] = dict(PARTNER)
    assert (await client.post("/api/love-notes", json={"text": "Seni seviyorum"}, headers=_auth())).status == 200
    data = await (await client.get("/api/partner", headers=_auth())).json()
    assert data["partner"]["name"] == "İlayda" and data["notes"][0]["text"] == "Seni seviyorum" and data["kus"] is None
    assert (await client.post("/api/love-notes", json={"text": " "}, headers=_auth())).status == 400


async def test_settings_get_put(client):
    s = await (await client.get("/api/settings", headers=_auth())).json()
    assert s["briefing_time"] == "07:00"
    s["briefing_time"] = "06:30"
    s["sections"]["news"] = False
    resp = await client.put("/api/settings", json=s, headers=_auth())
    assert resp.status == 200
    assert client.tg.bot_data["db"].settings["briefing_time"] == "06:30"
    names = [c.kwargs["name"] for c in client.tg.job_queue.run_daily.call_args_list]
    assert names == ["sabah-ozeti", "aksam-ozeti"]


async def test_settings_invalid_400_not_saved(client):
    s = await (await client.get("/api/settings", headers=_auth())).json()
    s["news_count"] = 0
    resp = await client.put("/api/settings", json=s, headers=_auth())
    assert resp.status == 400 and "Haber sayısı" in (await resp.json())["error"]
    assert client.tg.bot_data["db"].settings is None


async def test_schedule_put_validates(client):
    ok = await client.put("/api/schedules/dershane/cumartesi", json=[{"saat": "10:00", "ders": "Fizik"}], headers=_auth())
    assert ok.status == 200
    bad = await client.put("/api/schedules/dershane/pazar", json=[{"saat": "10:00", "ders": " "}], headers=_auth())
    assert bad.status == 400
    assert (await client.put("/api/schedules/dershane/sali", json=[], headers=_auth())).status == 404
    data = await (await client.get("/api/schedules", headers=_auth())).json()
    assert data["cumartesi"][0]["ders"] == "Fizik" and data["pazar"] is None
    assert (await client.delete("/api/schedules/dershane/cumartesi", headers=_auth())).status == 200


async def test_notes_search_and_delete(client):
    notes = await (await client.get("/api/notes?q=süt", headers=_auth())).json()
    assert notes[0]["text"] == "Süt al" and notes[0]["created_at"].startswith("2026-10-09")
    assert (await client.delete("/api/notes/1", headers=_auth())).status == 200
    assert (await client.delete("/api/notes/1", headers=_auth())).status == 404


async def test_reminder_create_list_delete():
    when = (datetime.now(TZ) + timedelta(days=1)).replace(hour=15, minute=0, second=0, microsecond=0)
    tg = _tg(FakeLLM(reply=f'{{"when": "{when:%Y-%m-%dT%H:%M}", "text": "fatura"}}'))
    async with TestClient(TestServer(build_web_app(tg))) as c:
        resp = await c.post("/api/reminders", json={"text": "yarın 15'te fatura"}, headers=_auth())
        assert resp.status == 200 and (await resp.json())["text"] == "fatura"
        tg.job_queue.run_once.assert_called_once()
        items = await (await c.get("/api/reminders", headers=_auth())).json()
        assert items[0]["text"] == "fatura"
        assert (await c.delete(f"/api/reminders/{items[0]['id']}", headers=_auth())).status == 200


async def test_reminder_past_400():
    tg = _tg(FakeLLM(reply='{"when": "2020-01-01T10:00", "text": "x"}'))
    async with TestClient(TestServer(build_web_app(tg))) as c:
        resp = await c.post("/api/reminders", json={"text": "geçmiş"}, headers=_auth())
        assert resp.status == 400 and "geçmişte" in (await resp.json())["error"]


async def test_status(client):
    data = await (await client.get("/api/status", headers=_auth())).json()
    assert data["settings"]["briefing_time"] == "07:00"
    assert data["errors"] == [] and data["next_briefing"] is None and data["uptime_s"] >= 0


async def test_weather_endpoint(monkeypatch):
    from app import weather as weather_mod
    from app.weather import DayWeather

    async def fake_fetch(lat, lon, tz, http, day=None):
        return DayWeather(11, 27, 12, 22, 10, 9, tuple([20.0] * 24), "clear")

    monkeypatch.setattr(weather_mod, "fetch", fake_fetch)
    tg = _tg()
    tg.bot_data["cfg"].lat, tg.bot_data["cfg"].lon = 38.39, 27.17
    async with TestClient(TestServer(build_web_app(tg))) as c:
        data = await (await c.get("/api/weather", headers=_auth())).json()
        assert data["condition"] == "clear" and data["label"] == "Açık" and data["t_max"] == 27 and len(data["hourly"]) == 24


@pytest.mark.parametrize("hour,expect_tomorrow", [(9, False), (18, True), (22, True)])
async def test_weather_shows_tomorrow_in_evening(monkeypatch, hour, expect_tomorrow):
    from app import web as web_mod
    from app import weather as weather_mod
    from app.weather import DayWeather

    asked = {}

    async def fake_fetch(lat, lon, tz, http, day=None):
        asked["day"] = day
        return DayWeather(15, 29, 16, 24, 10, 12, tuple([20.0] * 24), "partly")

    monkeypatch.setattr(weather_mod, "fetch", fake_fetch)
    monkeypatch.setattr(web_mod, "_now", lambda tz: datetime(2026, 10, 9, hour, 17, tzinfo=tz))
    tg = _tg()
    tg.bot_data["cfg"].lat, tg.bot_data["cfg"].lon = 38.39, 27.17
    async with TestClient(TestServer(build_web_app(tg))) as c:
        data = await (await c.get("/api/weather", headers=_auth())).json()
    assert data["is_tomorrow"] is expect_tomorrow
    assert asked["day"].isoformat() == ("2026-10-10" if expect_tomorrow else "2026-10-09")
    assert data["day"] == asked["day"].isoformat()


@pytest.mark.parametrize("hour,expected", [(6, "2026-10-09"), (22, "2026-10-10")])
async def test_preview_targets_next_briefing_day(monkeypatch, hour, expected):
    from app import bot as bot_mod
    from app import web as web_mod
    from app.briefing import Briefing

    asked = {}

    async def fake_build(bot_data, day, **kw):
        asked["day"] = day
        return Briefing("h", "metin", "metin", None), {"photo_card": True}

    monkeypatch.setattr(bot_mod, "build_briefing", fake_build)
    monkeypatch.setattr(web_mod, "_now", lambda tz: datetime(2026, 10, 9, hour, 0, tzinfo=tz))
    async with TestClient(TestServer(build_web_app(_tg()))) as c:
        data = await (await c.get("/api/briefing/preview", headers=_auth())).json()
    assert asked["day"].isoformat() == expected and data["text"] == "metin"


async def test_send_now_sends_next_briefing_day(monkeypatch):
    from app import bot as bot_mod
    from app import web as web_mod

    asked = {}

    async def fake_send(context, day=None):
        asked["day"] = day

    monkeypatch.setattr(bot_mod, "send_briefing", fake_send)
    monkeypatch.setattr(web_mod, "_now", lambda tz: datetime(2026, 10, 9, 22, 27, tzinfo=tz))
    async with TestClient(TestServer(build_web_app(_tg()))) as c:
        assert (await c.post("/api/briefing/send", headers=_auth())).status == 200
    assert asked["day"].isoformat() == "2026-10-10"



class TaskStore(Store):
    def __init__(self):
        super().__init__()
        self.tasks = {}

    async def list_tasks(self, include_done=False):
        return [{"id": k, **v} for k, v in sorted(self.tasks.items()) if include_done or not v["done"]]

    async def add_task(self, kind, title, due):
        tid = len(self.tasks) + 1
        self.tasks[tid] = {"kind": kind, "title": title, "due": due, "done": False}
        return tid

    async def set_task_done(self, tid, done):
        if tid not in self.tasks:
            return False
        self.tasks[tid]["done"] = done
        return True

    async def delete_task(self, tid):
        return self.tasks.pop(tid, None) is not None


async def test_tasks_api_flow():
    due = (datetime.now(TZ) + timedelta(days=3)).date()
    tg = _tg(FakeLLM(reply=f'{{"kind": "sinav", "title": "Mat sınavı", "due": "{due.isoformat()}"}}'))
    tg.bot_data["db"] = TaskStore()
    async with TestClient(TestServer(build_web_app(tg))) as c:
        created = await (await c.post("/api/tasks", json={"text": "mat sınavı perşembe"}, headers=_auth())).json()
        assert created["title"] == "Mat sınavı" and created["due"] == due.isoformat()
        items = await (await c.get("/api/tasks", headers=_auth())).json()
        assert items[0]["label"] == "3 gün sonra"
        assert (await c.patch(f"/api/tasks/{created['id']}", json={"done": True}, headers=_auth())).status == 200
        assert await (await c.get("/api/tasks", headers=_auth())).json() == []
        assert len(await (await c.get("/api/tasks?all=1", headers=_auth())).json()) == 1
        assert (await c.patch("/api/tasks/99", json={"done": True}, headers=_auth())).status == 404
        assert (await c.patch(f"/api/tasks/{created['id']}", json={"done": "evet"}, headers=_auth())).status == 400
        assert (await c.delete(f"/api/tasks/{created['id']}", headers=_auth())).status == 200


async def test_task_past_date_400():
    tg = _tg(FakeLLM(reply='{"kind": "odev", "title": "x", "due": "2020-01-01"}'))
    tg.bot_data["db"] = TaskStore()
    async with TestClient(TestServer(build_web_app(tg))) as c:
        resp = await c.post("/api/tasks", json={"text": "eski ödev"}, headers=_auth())
        assert resp.status == 400 and "geçmişte" in (await resp.json())["error"]


async def test_static_not_cached(client):
    resp = await client.get("/static/app.js")
    assert resp.status == 200 and resp.headers["Cache-Control"] == "no-cache"


async def test_llm_down_returns_503():
    from app.llm import LLMError

    tg = _tg(FakeLLM(exc=LLMError("boom")))
    tg.bot_data["db"] = TaskStore()
    async with TestClient(TestServer(build_web_app(tg))) as c:
        resp = await c.post("/api/tasks", json={"text": "fizik ödevi cuma"}, headers=_auth())
        assert resp.status == 503 and "ulaşamıyorum" in (await resp.json())["error"]


class SchoolStore(TaskStore):
    def __init__(self):
        super().__init__()
        self.grades, self.absences, self.exams = {}, {}, {}

    async def get_schedule(self, kind, day=""):
        return {"pazartesi": [{"saat": "", "ders": "Fizik"}, {"saat": "", "ders": "Fizik"}]} if kind == "okul" else None

    async def list_grades(self):
        return [{"id": k, **v} for k, v in self.grades.items()]

    async def add_grade(self, subject, label, score):
        gid = len(self.grades) + 1
        self.grades[gid] = {"subject": subject, "label": label, "score": score}
        return gid

    async def delete_grade(self, gid):
        return self.grades.pop(gid, None) is not None

    async def list_absences(self):
        return [{"id": k, **v} for k, v in self.absences.items()]

    async def add_absence(self, day, excused, half):
        aid = len(self.absences) + 1
        self.absences[aid] = {"day": day, "excused": excused, "half": half}
        return aid

    async def delete_absence(self, aid):
        return self.absences.pop(aid, None) is not None

    async def list_exams(self):
        return [{"id": k, **v} for k, v in self.exams.items()]

    async def add_exam(self, kind, total, details, taken):
        eid = len(self.exams) + 1
        self.exams[eid] = {"kind": kind, "total": total, "details": details, "taken": taken}
        return eid

    async def delete_exam(self, eid):
        return self.exams.pop(eid, None) is not None


async def test_exam_calendar_crud():
    day = (datetime.now(TZ).date() + timedelta(days=5)).isoformat()
    tg = _tg(FakeLLM(reply=json.dumps({"ders": "Matematik", "tarih": day, "saat": "09:40", "tur": "yazılı"})))
    tg.bot_data["db"] = SchoolStore()
    async with TestClient(TestServer(build_web_app(tg))) as c:
        resp = await c.post("/api/exam-calendar", json={"text": "matematik yazılısı 5 gün sonra 09:40"}, headers=_auth())
        assert resp.status == 200
        created = await resp.json()
        assert created["subject"] == "Matematik" and created["at_time"] == "09:40" and created["label"] == "5 gün sonra"

        listed = await (await c.get("/api/exam-calendar", headers=_auth())).json()
        assert [e["subject"] for e in listed] == ["Matematik"]

        school = await (await c.get("/api/school", headers=_auth())).json()
        assert school["exam_calendar"][0]["kind"] == "yazılı" and school["exam_calendar"][0]["label"] == "5 gün sonra"

        assert (await c.delete(f"/api/exam-calendar/{created['id']}", headers=_auth())).status == 200
        assert (await c.delete(f"/api/exam-calendar/{created['id']}", headers=_auth())).status == 404

        tg.bot_data["llm"] = FakeLLM(reply=json.dumps({"ders": None}))
        assert (await c.post("/api/exam-calendar", json={"text": "merhaba"}, headers=_auth())).status == 400


async def test_school_overview_and_crud():
    from datetime import date as _date

    tg = _tg(FakeLLM(reply='{"subject": "Fizik", "label": "1. yazılı", "score": 80}'))
    tg.bot_data["db"] = SchoolStore()
    async with TestClient(TestServer(build_web_app(tg))) as c:
        assert (await c.post("/api/grades", json={"text": "fizik 1. yazılı 80"}, headers=_auth())).status == 200
        tg.bot_data["llm"] = FakeLLM(reply='{"kind": "TYT", "total": 70, "details": {}}')
        assert (await c.post("/api/exams", json={"text": "tyt 70 net"}, headers=_auth())).status == 200
        resp = await c.post("/api/absences", json={"day": "2026-10-01", "excused": False, "half": True}, headers=_auth())
        assert resp.status == 200
        data = await (await c.get("/api/school", headers=_auth())).json()
        assert data["grades"]["subjects"][0]["subject"] == "Fizik" and data["grades"]["subjects"][0]["hours"] == 2
        assert data["grades"]["overall"] == 80
        assert data["absences"]["totals"]["unexcused"] == 0.5 and data["absences"]["limits"] == {"unexcused": 10, "total": 30}
        assert data["exams"][0]["total"] == 70 and data["summaries"]["TYT"].startswith("TYT")
        assert data["yks"]["date"] == "2027-06-19" and data["yks"]["estimated"] is True and data["yks"]["days_left"] > 0
        assert all(_date.fromisoformat(e["end"]) >= _date.today() for e in data["calendar"])
        assert (await c.delete("/api/grades/1", headers=_auth())).status == 200
        assert (await c.delete("/api/exams/1", headers=_auth())).status == 200
        assert (await c.delete("/api/absences/1", headers=_auth())).status == 200
        assert (await c.delete("/api/absences/1", headers=_auth())).status == 404


async def test_school_bad_inputs():
    tg = _tg(FakeLLM(reply='{"subject": null}'))
    tg.bot_data["db"] = SchoolStore()
    async with TestClient(TestServer(build_web_app(tg))) as c:
        assert (await c.post("/api/grades", json={"text": "merhaba"}, headers=_auth())).status == 400
        assert (await c.post("/api/absences", json={"day": "2099-01-01", "excused": False, "half": False}, headers=_auth())).status == 400
        assert (await c.post("/api/absences", json={"day": "dün", "excused": False, "half": False}, headers=_auth())).status == 400
