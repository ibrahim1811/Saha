(() => {
  const tg = window.Telegram && window.Telegram.WebApp;
  const initData = tg ? tg.initData : "";
  const TZ = "Europe/Istanbul";
  const DAY_KEYS = ["pazar", "pazartesi", "salı", "çarşamba", "perşembe", "cuma", "cumartesi"];
  const WEEKDAYS = ["pazartesi", "salı", "çarşamba", "perşembe", "cuma"];
  const $ = (id) => document.getElementById(id);
  const TRASH = '<svg viewBox="0 0 24 24"><path d="M5 7h14M10 11v6M14 11v6M7 7l1 13h8l1-13M9.5 7V4.5h5V7"/></svg>';

  const state = {
    view: "today", settings: null, settingsDraft: null, schedules: null, kind: "okul", day: "pazartesi", lessonsDraft: null, saveFn: null, showDone: false,
    role: "owner", topics: [], briefing: null, love: null, loveState: null, pSaved: null, pDraft: null, meSaved: null, meDraft: null,
    loveTemplates: null, loveTemplatesDraft: null, nicknameSaved: "", nicknameDraft: "",
  };
  const KIND_ICON = { odev: "📝", sinav: "🧪" };

  function haptic(type) {
    if (tg && tg.HapticFeedback) tg.HapticFeedback.notificationOccurred(type);
  }

  let toastTimer;
  function toast(text) {
    const el = $("toast");
    el.textContent = text;
    el.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove("show"), 2600);
  }

  function confirmAsk(text) {
    return new Promise((resolve) => {
      if (tg && tg.showConfirm) tg.showConfirm(text, resolve);
      else resolve(window.confirm(text));
    });
  }

  async function api(method, path, body) {
    const opts = { method, headers: { Authorization: "tma " + initData } };
    if (body !== undefined) {
      opts.headers["Content-Type"] = "application/json";
      opts.body = JSON.stringify(body);
    }
    const res = await fetch(path, opts);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "Sunucuya ulaşılamadı");
    return data;
  }

  function fail(err) {
    haptic("error");
    toast(err.message);
  }

  function esc(text) {
    const map = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
    return String(text).replace(/[&<>"']/g, (c) => map[c]);
  }

  const fmtTime = (iso) => new Date(iso).toLocaleTimeString("tr-TR", { hour: "2-digit", minute: "2-digit", timeZone: TZ });
  const fmtDate = (iso) => new Date(iso).toLocaleDateString("tr-TR", { day: "numeric", month: "long", weekday: "long", timeZone: TZ });
  const fmtShort = (iso) => new Date(iso).toLocaleString("tr-TR", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: TZ });

  function todayKey() {
    const now = new Date(new Date().toLocaleString("en-US", { timeZone: TZ }));
    return DAY_KEYS[now.getDay()];
  }

  function setMainButton(text, fn) {
    state.saveFn = fn;
    if (!tg) return;
    if (fn) {
      tg.MainButton.setText(text);
      tg.MainButton.show();
    } else {
      tg.MainButton.hide();
    }
  }

  async function runSave() {
    if (!state.saveFn) return;
    if (tg) tg.MainButton.showProgress();
    try {
      await state.saveFn();
      haptic("success");
    } catch (err) {
      fail(err);
    } finally {
      if (tg) tg.MainButton.hideProgress();
    }
  }

  function showView(name) {
    if (state.role === "partner") {
      name = ["messages", "daily"].includes(name) ? name : "me";
    }
    state.view = name;
    document.querySelectorAll(".view").forEach((v) => (v.hidden = v.id !== "view-" + name));
    document.querySelectorAll(".tabs button").forEach((b) => {
      if (b.dataset.view === name) b.setAttribute("aria-current", "page");
      else b.removeAttribute("aria-current");
    });
    setMainButton(null, null);
    window.scrollTo(0, 0);
    if (name === "settings") loadSettings().catch(fail);
    if (name === "program") loadProgram().catch(fail);
    if (name === "notes") loadNotes().catch(fail);
    if (name === "today") loadToday().catch(fail);
    if (name === "school") loadSchool().catch(fail);
    if (name === "love") loadLove().catch(fail);
    if (name === "me") loadMe().catch(fail);
    if (name === "messages") loadLoveTemplates().catch(fail);
    if (name === "daily") loadDailyTasks().catch(fail);
  }

  function skyLine(hourly) {
    const known = [];
    for (let h = 6; h < 24; h++) if (hourly[h] !== null && hourly[h] !== undefined) known.push([h, hourly[h]]);
    if (known.length < 2) {
      $("sky-line").innerHTML = "";
      return;
    }
    const temps = known.map(([, t]) => t);
    const lo = Math.min(...temps);
    const hi = Math.max(...temps);
    const span = Math.max(hi - lo, 4);
    const base = (lo + hi) / 2 - span / 2;
    const xy = known.map(([h, t]) => [((h - 6) / 17) * 360, 56 - ((t - base) / span) * 46]);
    const line = xy.map(([x, y], i) => (i ? "L" : "M") + x.toFixed(1) + " " + y.toFixed(1)).join(" ");
    const x0 = xy[0][0].toFixed(1);
    const x1 = xy[xy.length - 1][0].toFixed(1);
    $("sky-line").innerHTML = `<path class="area" d="${line} L${x1} 64 L${x0} 64 Z"/><path class="stroke" d="${line}"/>`;
  }

  function lessonItems(list, emptyText) {
    if (list === null || list === undefined) return `<p class="empty">${emptyText}</p>`;
    if (!list.length) return '<p class="empty">Bugün ders yok.</p>';
    return list
      .map((l) => `<div class="item"><span class="item-time">${esc(l.saat || "")}</span><div class="item-main"><p class="item-title">${esc(l.ders)}</p></div></div>`)
      .join("");
  }

  async function loadToday() {
    $("sky-date").textContent = fmtDate(new Date().toISOString());
    api("GET", "/api/tasks")
      .then((taskList) => {
        $("today-tasks").innerHTML = taskList.length
          ? taskItems(taskList.slice(0, 3), false)
          : '<p class="empty">Yaklaşan ödev ya da sınav yok. Bota "fizik ödevi cuma teslim" yazarak ekleyebilirsin.</p>';
      })
      .catch(() => {
        $("today-tasks").innerHTML = '<p class="empty">Ödev listesi yüklenemedi.</p>';
      });
    const [status, schedules] = await Promise.all([api("GET", "/api/status"), api("GET", "/api/schedules")]);
    state.settings = status.settings;
    state.schedules = schedules;

    if (status.next_briefing) {
      $("next-time").textContent = fmtTime(status.next_briefing);
      const mins = Math.max(0, Math.round((new Date(status.next_briefing) - new Date()) / 60000));
      $("next-left").textContent = mins >= 60 ? `${Math.floor(mins / 60)} sa ${mins % 60} dk sonra` : `${mins} dk sonra`;
    } else {
      $("next-time").textContent = status.settings.briefing_time;
      $("next-left").textContent = "her gün";
    }

    const key = todayKey();
    const list = WEEKDAYS.includes(key) ? (schedules.okul ? schedules.okul[key] || [] : null) : schedules[key];
    $("today-lessons").innerHTML = lessonItems(list, "Bugün için kayıtlı program yok. Program sekmesinden ekleyebilirsin.");

    $("errors").innerHTML = status.errors.length
      ? status.errors
          .slice(0, 5)
          .map((e) => `<div class="item"><div class="item-main"><p class="item-title">${esc(e.message)}</p><p class="item-sub">${fmtShort(e.time)}${e.error ? " — " + esc(e.error) : ""}</p></div></div>`)
          .join("")
      : '<p class="empty">Sorun yok, her şey çalışıyor.</p>';

    const h = Math.floor(status.uptime_s / 3600);
    $("uptime").textContent = `Bot ${h ? h + " saattir" : Math.max(1, Math.round(status.uptime_s / 60)) + " dakikadır"} çalışıyor, ${status.reminder_count} bekleyen hatırlatıcı`;

    api("GET", "/api/weather")
      .then((w) => {
        const dayText = fmtDate(w.day + "T12:00:00+03:00");
        $("sky-date").textContent = w.is_tomorrow ? `Yarın, ${dayText}` : dayText;
        $("sky").dataset.cond = w.condition;
        $("sky-temp").textContent = Math.round(w.t_max) + "°";
        $("sky-cond").textContent = w.label || (w.is_tomorrow ? "Yarın" : "Bugün");
        const deg = (v) => (v === null || v === undefined ? "–" : Math.round(v) + "°");
        $("sky-range").textContent = w.t_morning === null
          ? `En düşük ${deg(w.t_min)}, yağış %${w.rain_prob}`
          : `Sabah ${deg(w.t_morning)}, akşam ${deg(w.t_evening)}, yağış %${w.rain_prob}`;
        skyLine(w.hourly);
      })
      .catch(() => {
        $("sky-cond").textContent = "Hava alınamadı";
      });
  }

  async function preview() {
    const btn = $("btn-preview");
    btn.disabled = true;
    btn.textContent = "Hazırlanıyor";
    try {
      const data = await api("GET", "/api/briefing/preview");
      const img = $("preview-card");
      img.hidden = !data.card;
      if (data.card) img.src = "data:image/png;base64," + data.card;
      $("preview-text").textContent = (data.caption ? data.caption + "\n\n" : "") + data.text;
      $("preview").hidden = false;
    } catch (err) {
      fail(err);
    } finally {
      btn.disabled = false;
      btn.textContent = "Önizle";
    }
  }

  async function sendNow() {
    const btn = $("btn-send");
    btn.disabled = true;
    try {
      await api("POST", "/api/briefing/send");
      haptic("success");
      toast("Özet Telegram'a gönderildi");
    } catch (err) {
      fail(err);
    } finally {
      btn.disabled = false;
    }
  }

  function renderSettings() {
    const s = state.settingsDraft;
    $("set-time").value = s.briefing_time;
    $("set-photo").checked = s.photo_card;
    $("set-yks").value = s.yks_date;
    $("set-yks-est").checked = s.yks_estimated;
    $("set-target-tyt").value = s.target_tyt ?? "";
    $("set-target-ayt").value = s.target_ayt ?? "";
    $("set-alerts").checked = s.weather_alerts;
    $("set-evening").checked = s.evening_enabled;
    $("set-evening-time").value = s.evening_time;
    $("set-evening-time").disabled = !s.evening_enabled;
    document.querySelectorAll("[data-section]").forEach((el) => (el.checked = s.sections[el.dataset.section]));
    $("news-count").textContent = s.news_count;
    renderChips($("set-topics"), s.news_topics);
    const dirty = JSON.stringify(s) !== JSON.stringify(state.settings);
    setMainButton("Kaydet", dirty ? saveSettings : null);
  }

  function renderChips(el, selected) {
    el.innerHTML = state.topics
      .map((t) => `<button type="button" data-topic="${esc(t.key)}" aria-pressed="${selected.includes(t.key)}">${esc(t.label)}</button>`)
      .join("");
  }

  function bindChips(el, getDraft, render) {
    el.addEventListener("click", (e) => {
      const b = e.target.closest("[data-topic]");
      if (!b) return;
      const draft = getDraft();
      const key = b.dataset.topic;
      if (draft.news_topics.includes(key)) {
        if (draft.news_topics.length === 1) return toast("En az bir konu seçili kalmalı");
        draft.news_topics = draft.news_topics.filter((k) => k !== key);
      } else {
        draft.news_topics = [...draft.news_topics, key];
      }
      render();
    });
  }

  const pick = (o) => ({ name: o.name, briefing_time: o.briefing_time, evening_enabled: o.evening_enabled, news_topics: [...o.news_topics] });

  function renderLove() {
    const data = state.love;
    $("love-invite").hidden = !!data.partner;
    $("love-main").hidden = !data.partner;
    if (!data.partner) {
      setMainButton(null, null);
      return;
    }
    const d = state.pDraft;
    $("tab-love").textContent = data.partner.name;
    $("love-name").textContent = "💕 " + data.partner.name;
    $("love-head").dataset.kus = !!data.kus;
    $("love-status").textContent = data.kus ? `😤 Boykot sürüyor, ${data.kus_for} oldu` : "Barışıksınız 🕊";
    document.querySelector("#view-love [data-love-undo]").hidden = !state.loveState?.can_undo;
    $("love-main").querySelector('[data-act="gonul"]').hidden = !data.kus;
    $("love-main").querySelector('[data-act="kus"]').hidden = !!data.kus;
    $("love-main").querySelector('[data-act="baris"]').hidden = !data.kus;
    $("love-lines-block").hidden = !data.lines.length;
    $("love-lines").textContent = data.lines.join("\n");
    const st = data.stats;
    $("love-stats").innerHTML = st.total
      ? `<div><strong>${st.this_month}</strong><span>bu ay</span></div><div><strong>${st.total}</strong><span>toplam</span></div><div><strong>${esc(st.avg.split(" ").slice(0, 2).join(" "))}</strong><span>ortalama</span></div><p class="wide">En uzunu ${esc(st.longest)} · sonuncusu ${esc(st.last)}</p>`
      : '<p class="empty wide">Henüz hiç boykot olmadı 🕊</p>';
    $("lnotes").innerHTML = data.notes.length
      ? data.notes.map((n, i) => `<div class="item"><span class="item-time">${i === 0 ? "Sıradaki" : ""}</span><div class="item-main"><p class="item-title">${esc(n.text)}</p></div><button class="icon-btn" data-lnote="${n.id}" aria-label="Notu sil">${TRASH}</button></div>`).join("")
      : '<p class="empty">Bekleyen not yok.</p>';
    $("days").innerHTML = data.days.length
      ? data.days.map((r) => `<div class="item"><div class="item-main"><p class="item-title">${esc(r.name)}</p><p class="item-sub">${new Date(r.day + "T12:00:00").toLocaleDateString("tr-TR", { day: "numeric", month: "long", year: "numeric" })}${r.yearly ? " · her yıl" : ""}${r.counter ? " · gün sayılıyor" : ""}</p></div><button class="icon-btn" data-day="${r.id}" aria-label="Günü sil">${TRASH}</button></div>`).join("")
      : '<p class="empty">Henüz özel gün yok.</p>';
    if (document.activeElement !== $("p-name")) $("p-name").value = d.name;
    $("p-time").value = d.briefing_time;
    $("p-evening").checked = d.evening_enabled;
    if (document.activeElement !== $("p-nickname")) $("p-nickname").value = state.nicknameDraft;
    renderChips($("p-topics"), d.news_topics);
    const dirty = JSON.stringify(d) !== JSON.stringify(state.pSaved) || state.nicknameDraft !== state.nicknameSaved;
    setMainButton("Kaydet", dirty ? savePartner : null);
  }

  async function loadLove() {
    const [love, nickname, loveState] = await Promise.all([
      api("GET", "/api/partner"),
      api("GET", "/api/love/nickname"),
      api("GET", "/api/love/state"),
    ]);
    state.love = love;
    state.loveState = loveState;
    state.nicknameSaved = nickname.nickname;
    state.nicknameDraft = nickname.nickname;
    if (state.love.partner) {
      state.pSaved = pick(state.love.partner);
      state.pDraft = pick(state.love.partner);
    }
    renderLove();
  }

  async function savePartner() {
    const [updated, nickname] = await Promise.all([
      api("PUT", "/api/partner", state.pDraft),
      api("PUT", "/api/love/nickname", { nickname: state.nicknameDraft }),
    ]);
    state.love.partner = updated;
    state.nicknameSaved = nickname.nickname;
    state.nicknameDraft = nickname.nickname;
    state.pSaved = pick(state.love.partner);
    state.pDraft = pick(state.love.partner);
    renderLove();
    toast("Kaydedildi");
  }

  async function createInvite() {
    const r = await api("POST", "/api/partner/invite");
    $("invite-link").hidden = false;
    $("invite-link").textContent = r.link;
    const share = `https://t.me/share/url?url=${encodeURIComponent(r.link)}&text=${encodeURIComponent("Saha'ya katıl 💕")}`;
    if (tg && tg.openTelegramLink) tg.openTelegramLink(share);
    else if (navigator.clipboard) navigator.clipboard.writeText(r.link).then(() => toast("Link kopyalandı"), () => {});
  }

  function renderMe() {
    const d = state.meDraft;
    $("me-time").value = d.briefing_time;
    $("me-evening").checked = d.evening_enabled;
    if (document.activeElement !== $("me-nickname")) $("me-nickname").value = state.nicknameDraft;
    if (state.briefing) {
      document.querySelectorAll("[data-me-section]").forEach((el) => {
        el.checked = !!state.briefing.sections[el.dataset.meSection];
      });
      $("me-photo").checked = !!state.briefing.photo_card;
      $("me-news-count").textContent = state.briefing.news_count;
    }
    renderChips($("me-topics"), d.news_topics);
    const dirty = JSON.stringify(d) !== JSON.stringify(state.meSaved) || state.nicknameDraft !== state.nicknameSaved;
    setMainButton("Kaydet", dirty ? saveMe : null);
  }

  function renderMeState(s) {
    const box = $("view-me");
    box.querySelector('[data-act="kus"]').hidden = s.kus;
    box.querySelector('[data-act="baris"]').hidden = !s.kus;
    box.querySelector(".love-head").dataset.kus = s.kus;
    $("me-status").textContent = s.kus ? `😤 Boykot sürüyor, ${s.kus_for} oldu` : "Saha sabahları ve gece 23:00'te sana özet getirir 🌸";
    box.querySelector("[data-love-undo]").hidden = !s.can_undo;
    state.loveState = s;
  }

  const ACTION_TOAST = {
    kus: "😤 Boykot başladı.",
    baris: "🕊 Barıştınız!",
    ozledim: "🥺 İletildi",
    seviyorum: "❤️ Seni seviyorum iletildi",
    moral: "💕 Haber verildi",
    gonul: "🌹 Özür gitti, şimdi sıra onda 🤞",
  };

  async function loveAction(btn) {
    const act = btn.dataset.act;
    const buttons = btn.parentElement.querySelectorAll("button");
    buttons.forEach((b) => (b.disabled = true));
    try {
      const s = await api("POST", "/api/love/action", { action: act });
      haptic("success");
      state.loveState = s;
      const recipient = s.recipient_address || "sevgiline";
      const personalizedToasts = {
        kus: `😤 Boykot başladı; ${recipient} haber verildi.`,
        baris: `🕊 Barıştınız; ${recipient} haberdar edildi.`,
        ozledim: `🥺 Özlemin ${recipient} iletildi.`,
        seviyorum: `❤️ Sevgin ${recipient} iletildi.`,
        moral: `💕 Moral mesajı ${recipient} gönderildi.`,
        gonul: `🌹 Özrün ${recipient} gönderildi.`,
      };
      toast(personalizedToasts[act] || ACTION_TOAST[act]);
      if (state.role === "partner") renderMeState(s);
      else await loadLove();
    } catch (err) {
      fail(err);
    } finally {
      buttons.forEach((b) => (b.disabled = false));
    }
  }

  async function undoLoveAction(button) {
    button.disabled = true;
    try {
      const s = await api("POST", "/api/love/undo");
      state.loveState = s;
      if (state.role === "partner") renderMeState(s);
      else await loadLove();
      toast("Mesaj karşı tarafın sohbetinden silindi");
    } catch (err) {
      fail(err);
    } finally {
      button.disabled = false;
    }
  }

  async function loadMe() {
    const [loveState, me, nickname] = await Promise.all([
      api("GET", "/api/love/state"),
      api("GET", "/api/partner/self"),
      api("GET", "/api/love/nickname"),
    ]);
    state.loveState = loveState;
    renderMeState(loveState);
    state.meSaved = me;
    state.nicknameSaved = nickname.nickname;
    state.nicknameDraft = nickname.nickname;
    state.meDraft = structuredClone(state.meSaved);
    renderMe();
  }

  async function loadLoveTemplates() {
    const data = await api("GET", "/api/love/templates");
    state.loveTemplates = structuredClone(data);
    state.loveTemplatesDraft = structuredClone(data.templates);
    renderLoveTemplates();
  }

  function renderLoveTemplates() {
    const data = state.loveTemplates;
    const draft = state.loveTemplatesDraft;
    $("messages-title").textContent = state.role === "partner" ? "💕 Kayra’ya mesajların" : "💕 Partnerime mesajlarım";
    $("messages-status").textContent = state.role === "partner" ? "Partner’e değil, Kayra’ya gönderilecek yazı ve GIF’leri özelleştir" : "Partnerime gönderilecek yazı ve GIF’leri özelleştir";
    $("love-templates").innerHTML = data.actions.map((action) => {
      const selected = draft[action.key] || { text: "", gif: "" };
      const gifs = action.gifs.map((gif) =>
        `<button type="button" class="love-gif ${selected.gif === gif.id ? "selected" : ""}" data-template-action="${esc(action.key)}" data-template-gif="${esc(gif.id)}" aria-label="${esc(action.label)} GIF seç">
          <img src="${esc(gif.url)}" alt="">
        </button>`
      ).join("");
      return `<h2 class="group">${esc(action.label)}</h2>
        <div class="block compose">
          <input type="text" class="txt" maxlength="500" data-template-text="${esc(action.key)}" value="${esc(selected.text)}" placeholder="Özel yazı (boş bırakılırsa varsayılan)">
        </div>
        <div class="block compose">
          <input type="text" class="txt" maxlength="500" data-template-gif-url="${esc(action.key)}" value="${esc(selected.gif && selected.gif.startsWith("http") ? selected.gif : "")}" placeholder="İstediğin GIF URL'si (https://...)">
        </div>
        <div class="love-gifs">${gifs}</div>
        <button type="button" class="btn btn-wide" data-template-preview="${esc(action.key)}">Önizle</button>`;
    }).join("");
    const dirty = JSON.stringify(draft) !== JSON.stringify(state.loveTemplates.templates);
    setMainButton("Kaydet", dirty ? saveLoveTemplates : null);
  }

  async function saveLoveTemplates() {
    const result = await api("PUT", "/api/love/templates", state.loveTemplatesDraft);
    state.loveTemplates = result;
    state.loveTemplatesDraft = structuredClone(result.templates);
    renderLoveTemplates();
    toast("Mesaj ve GIF seçenekleri kaydedildi");
  }

  function previewLoveTemplate(key) {
    const action = state.loveTemplates.actions.find((row) => row.key === key);
    const item = state.loveTemplatesDraft[key] || { text: "", gif: "" };
    const selectedGif = item.gif || "";
    const gif = selectedGif.startsWith("http")
      ? selectedGif
      : (action.gifs.find((row) => row.id === selectedGif) || action.gifs[0] || {}).url;
    $("template-preview-title").textContent = `${action.label} · Önizleme`;
    $("template-preview-nickname").textContent = state.nicknameDraft
      ? `Hitap: ${state.nicknameDraft}`
      : "Kişisel hitap ayarlanmamış.";
    $("template-preview-text").textContent = (item.text || "").trim() || action.preview_text;
    $("template-preview-gif").hidden = !gif;
    $("template-preview-gif").src = gif || "";
    $("template-preview-note").textContent = selectedGif
      ? "Seçtiğin yazı ve GIF karşı tarafa gönderilir."
      : "Özel GIF seçilmedi; gönderimde GIF havuzundan rastgele biri seçilir. Görsel örnek amaçlıdır.";
    $("template-preview").hidden = false;
    $("template-preview").scrollIntoView({ behavior: "smooth", block: "nearest" });
  }

  async function loadDailyTasks() {
    const data = await api("GET", "/api/daily-tasks");
    renderDailyTasks(data);
  }

  const DAILY_STATUS = {
    pending: { label: "Devam ediyor", tone: "open" },
    completed: { label: "Tamamlandı", tone: "done" },
    failed: { label: "Yapılamadı", tone: "miss" },
    penalty: { label: "Ceza seçildi", tone: "miss" },
  };

  function ring(percent, size = 64) {
    const r = 15.5;
    const c = 2 * Math.PI * r;
    const p = Math.max(0, Math.min(100, Number(percent) || 0));
    return `<svg class="ring" viewBox="0 0 36 36" width="${size}" height="${size}" role="img" aria-label="İlerleme yüzde ${p}">
      <circle class="ring-track" cx="18" cy="18" r="${r}"/>
      <circle class="ring-fill" cx="18" cy="18" r="${r}" stroke-dasharray="${(c * p) / 100} ${c}"/>
      <text x="18" y="18">%${p}</text>
    </svg>`;
  }

  function dailyTimeLeft() {
    const now = new Date(new Date().toLocaleString("en-US", { timeZone: TZ }));
    const minutes = (23 - now.getHours()) * 60 - now.getMinutes();
    if (minutes <= 0) return "";
    const h = Math.floor(minutes / 60);
    const m = minutes % 60;
    return h ? `23:00'e ${h} sa ${m} dk` : `23:00'e ${m} dk`;
  }

  function renderDailyTasks(data) {
    const task = data.task;
    const counterTitle = $("daily-counter-title");
    if (!task) {
      $("daily-status").textContent = "Görevler 07:00–23:00 arasında";
      $("daily-task").innerHTML = '<p class="task-text">Bugünün görevi saat 07:00’de burada olacak.</p><p class="task-note">Görevi bitirmek için 23:00’e kadar vaktin olur.</p>';
      $("daily-counter").innerHTML = "";
      $("daily-counter").hidden = true;
      counterTitle.hidden = true;
      return;
    }
    const steps = Array.isArray(task.verification_steps) ? task.verification_steps : [];
    const status = DAILY_STATUS[task.status] || DAILY_STATUS.pending;
    const left = task.status === "pending" && data.available ? dailyTimeLeft() : "";
    $("daily-status").textContent = fmtDate(data.today + "T12:00:00+03:00");

    let own = `<div class="pills"><span class="pill pill-theme">${esc(task.theme)}</span>${left ? `<span class="pill">${left}</span>` : ""}</div>`;
    own += `<p class="task-text">${esc(task.text)}</p>`;
    own += `<div class="task-state">${steps.length ? ring(task.progress_percent) : ""}<div><span class="pill pill-${status.tone}">${status.label}</span>`;
    if (steps.length && task.status === "pending") own += `<p class="task-note">İlerlemeni karşı taraf işaretliyor.</p>`;
    if (task.status === "failed") own += `<p class="task-note">Karşı taraf sana bir ceza seçecek.</p>`;
    own += "</div></div>";
    if (task.status === "penalty" && task.penalty) own += `<div class="penalty-box"><span>Cezan</span><p>${esc(task.penalty)}</p></div>`;
    if (task.status === "pending" && !steps.length && data.available) {
      own += `<div class="daily-actions">
        <button type="button" class="btn btn-pill btn-primary" data-daily-action="complete">Yaptım</button>
        <button type="button" class="btn btn-pill btn-quiet" data-daily-action="fail">Yapamadım</button>
      </div>`;
    }
    $("daily-task").innerHTML = own;

    const counter = data.partner || data.owner;
    $("daily-counter").hidden = !counter;
    counterTitle.hidden = !counter;
    if (!counter) return;
    const target = state.role === "owner" ? "partner" : "owner";
    const cStatus = DAILY_STATUS[counter.status] || DAILY_STATUS.pending;
    const cSteps = Array.isArray(counter.verification_steps) ? counter.verification_steps : [];
    let html = `<div class="counter-head">
      <span class="avatar" aria-hidden="true">${esc((counter.name || "?").charAt(0))}</span>
      <div class="counter-who"><p class="item-title">${esc(counter.name)}</p><span class="pill pill-${cStatus.tone}">${cStatus.label}</span></div>
      ${cSteps.length ? ring(counter.progress_percent, 48) : ""}
    </div>`;
    if (cSteps.length) {
      const canVerify = data.available && ["pending", "completed"].includes(counter.status);
      const checked = new Set(counter.verified_steps || []);
      html += `<p class="task-note">${esc(counter.text)}</p>`;
      html += `<div class="daily-verification" data-daily-verify-form>`;
      cSteps.forEach((step, index) => {
        html += `<label class="check-pill"><input type="checkbox" data-daily-step="${index}" ${checked.has(index) ? "checked" : ""} ${canVerify ? "" : "disabled"}><span>${esc(step)}</span></label>`;
      });
      if (canVerify) html += `<button type="button" class="btn btn-pill btn-primary" data-daily-verify="${target}">İlerlemeyi kaydet</button>`;
      html += "</div>";
    } else if (counter.status === "pending") {
      html += `<p class="task-note">Görevi sana gizli. Bitirince burada görünecek.</p>`;
    }
    if (counter.status === "failed" && counter.penalty_options) {
      html += '<p class="task-note">Bir ceza seç, ona hemen bildirilecek:</p><div class="daily-penalties">';
      counter.penalty_options.forEach((text, index) => {
        html += `<button type="button" class="penalty-option" data-daily-penalty="${index}" data-daily-target="${target}">${esc(text)}</button>`;
      });
      html += "</div>";
    } else if (counter.penalty) {
      html += `<div class="penalty-box"><span>Seçtiğin ceza</span><p>${esc(counter.penalty)}</p></div>`;
    }
    $("daily-counter").innerHTML = html;
  }

  async function submitDailyVerification(target, container) {
    const completed_steps = Array.from(container.querySelectorAll("[data-daily-step]:checked"))
      .map((input) => Number(input.dataset.dailyStep));
    try {
      await api("POST", "/api/daily-tasks", { action: "verify", target, completed_steps });
      await loadDailyTasks();
      toast("İlerleme görev sahibine gönderildi");
    } catch (err) {
      fail(err);
    }
  }

  async function dailyTaskAction(action, target = null, index = null) {
    const body = { action };
    if (target !== null) body.target = target;
    if (index !== null) body.index = index;
    try {
      const data = await api("POST", "/api/daily-tasks", body);
      await loadDailyTasks();
      toast(action === "complete" ? "Görev tamamlandı" : action === "fail" ? "Karşı tarafa bildirdim" : "Ceza seçildi");
    } catch (err) {
      fail(err);
    }
  }

  async function saveMe() {
    const [me, nickname] = await Promise.all([
      api("PUT", "/api/partner/self", state.meDraft),
      api("PUT", "/api/love/nickname", { nickname: state.nicknameDraft }),
    ]);
    state.meSaved = me;
    state.nicknameSaved = nickname.nickname;
    state.nicknameDraft = nickname.nickname;
    state.meDraft = structuredClone(state.meSaved);
    renderMe();
    toast(`Kaydedildi. Özetin her gün ${state.meSaved.briefing_time}'da gelecek`);
  }

  async function loadSettings() {
    state.settings = await api("GET", "/api/settings");
    state.settingsDraft = structuredClone(state.settings);
    renderSettings();
  }

  async function saveSettings() {
    state.settings = await api("PUT", "/api/settings", state.settingsDraft);
    state.settingsDraft = structuredClone(state.settings);
    renderSettings();
    toast(`Kaydedildi. Özet her gün ${state.settings.briefing_time}'da gelecek`);
  }

  function currentLessons() {
    const s = state.schedules || {};
    if (state.kind === "okul") return s.okul ? s.okul[state.day] || [] : [];
    return s[state.kind] || [];
  }

  function renderProgram() {
    document.querySelectorAll("#prog-kind button").forEach((b) => b.setAttribute("aria-selected", b.dataset.kind === state.kind));
    $("prog-days").hidden = state.kind !== "okul";
    document.querySelectorAll("#prog-days button").forEach((b) => b.setAttribute("aria-pressed", b.dataset.day === state.day));
    const rows = state.lessonsDraft;
    $("lessons").innerHTML = rows.length
      ? rows
          .map(
            (l, i) => `<div class="lesson" data-i="${i}">
              <input class="time" value="${esc(l.saat)}" placeholder="08:30" inputmode="numeric" aria-label="Saat" data-field="saat">
              <input value="${esc(l.ders)}" placeholder="Ders adı" aria-label="Ders" data-field="ders">
              <button class="icon-btn" data-remove="${i}" aria-label="Dersi kaldır">${TRASH}</button>
            </div>`
          )
          .join("")
      : '<p class="empty">Bu gün için ders yok. Aşağıdan ekleyebilirsin.</p>';
    const dirty = JSON.stringify(rows) !== JSON.stringify(currentLessons());
    setMainButton("Programı kaydet", dirty ? saveProgram : null);
  }

  function resetDraft() {
    state.lessonsDraft = structuredClone(currentLessons());
    renderProgram();
  }

  async function loadProgram() {
    state.schedules = await api("GET", "/api/schedules");
    const key = todayKey();
    if (WEEKDAYS.includes(key) && state.kind === "okul") state.day = key;
    resetDraft();
  }

  async function saveProgram() {
    const lessons = state.lessonsDraft.filter((l) => l.ders.trim() || l.saat.trim());
    if (state.kind === "okul") {
      const okul = structuredClone(state.schedules.okul || Object.fromEntries(WEEKDAYS.map((d) => [d, []])));
      okul[state.day] = lessons;
      state.schedules.okul = await api("PUT", "/api/schedules/okul", okul);
    } else {
      state.schedules[state.kind] = await api("PUT", `/api/schedules/dershane/${state.kind}`, lessons);
    }
    resetDraft();
    toast("Program kaydedildi");
  }

  async function clearProgram() {
    const name = state.kind === "okul" ? "okul programını" : `${state.kind} dershane programını`;
    if (!(await confirmAsk(`Tüm ${name} silmek istiyor musun?`))) return;
    const path = state.kind === "okul" ? "/api/schedules/okul" : `/api/schedules/dershane/${state.kind}`;
    await api("DELETE", path);
    state.schedules[state.kind === "okul" ? "okul" : state.kind] = null;
    resetDraft();
    toast("Program silindi");
  }

  function reminderItems(list) {
    if (!list.length) return '<p class="empty">Bekleyen hatırlatıcı yok.</p>';
    return list
      .map((r) => `<div class="item"><div class="item-main"><p class="item-title">${esc(r.text)}</p><p class="item-sub">${fmtShort(r.due_at)}</p></div><button class="icon-btn" data-rem="${r.id}" aria-label="Hatırlatıcıyı sil">${TRASH}</button></div>`)
      .join("");
  }

  function noteItems(list, q) {
    if (!list.length) return `<p class="empty">${q ? "Bu aramayla eşleşen not yok." : "Henüz not yok. Bota sesli mesaj atınca burada görünür."}</p>`;
    return list
      .map((n) => `<div class="item"><div class="item-main"><p class="item-title">${esc(n.text)}</p><p class="item-sub">${fmtShort(n.created_at)}</p></div><button class="icon-btn" data-note="${n.id}" aria-label="Notu sil">${TRASH}</button></div>`)
      .join("");
  }

  function taskItems(list, editable) {
    return list
      .map((t) => {
        const soon = !t.done && (t.label === "bugün" || t.label === "yarın" || t.label.endsWith("geçti"));
        const due = new Date(t.due + "T12:00:00+03:00").toLocaleDateString("tr-TR", { day: "numeric", month: "long", weekday: "long", timeZone: TZ });
        const check = editable ? `<input type="checkbox" class="check" data-task-done="${t.id}" ${t.done ? "checked" : ""} aria-label="Tamamlandı">` : `<span aria-hidden="true">${KIND_ICON[t.kind] || "📝"}</span>`;
        const del = editable ? `<button class="icon-btn" data-task-del="${t.id}" aria-label="Sil">${TRASH}</button>` : "";
        return `<div class="item${t.done ? " done" : ""}">${check}<div class="item-main"><p class="item-title">${esc(t.title)}</p><p class="item-sub">${esc(due)}</p></div><span class="badge${soon ? " soon" : ""}">${esc(t.label)}</span>${del}</div>`;
      })
      .join("");
  }

  function examcalItems(list) {
    if (!list.length) return '<p class="empty">Sınav takviminde kayıt yok. Bota takvimin fotoğrafını atabilir ya da aşağıya yazabilirsin.</p>';
    return list
      .map((e) => {
        const soon = e.label === "bugün" || e.label === "yarın" || (e.label.endsWith("gün sonra") && parseInt(e.label, 10) <= 3);
        const icon = e.kind === "deneme" ? "🎯" : "🧪";
        const when = `${new Date(e.day + "T12:00:00+03:00").toLocaleDateString("tr-TR", { day: "numeric", month: "long", weekday: "long", timeZone: TZ })}${e.at_time ? " · " + e.at_time : ""}`;
        const title = `${e.subject} ${e.kind}${e.branch ? " · " + e.branch : ""}`;
        return `<div class="item"><span aria-hidden="true">${icon}</span><div class="item-main"><p class="item-title">${esc(title)}</p><p class="item-sub">${esc(when)}</p></div><span class="badge${soon ? " soon" : ""}">${esc(e.label)}</span><button class="icon-btn" data-examcal-del="${e.id}" aria-label="Sil">${TRASH}</button></div>`;
      })
      .join("");
  }

  async function loadTasks() {
    const list = await api("GET", "/api/tasks" + (state.showDone ? "?all=1" : ""));
    $("tasks").innerHTML = list.length ? taskItems(list, true) : '<p class="empty">Ödev ya da sınav yok. Yukarıya "matematik sınavı 20 ekim" gibi yazabilirsin.</p>';
    $("tasks-toggle-done").textContent = state.showDone ? "Tamamlananları gizle" : "Tamamlananları göster";
  }

  const fmtNum = (v) => (v === null || v === undefined ? "–" : String(Math.round(v * 100) / 100).replace(".", ","));

  function examChart(exams, targets) {
    const svg = $("exam-chart");
    if (!exams.length) {
      svg.innerHTML = '<text x="160" y="74" text-anchor="middle">Henüz deneme yok</text>';
      return;
    }
    const W = 320, H = 140, L = 28, R = 8, T = 10, B = 22;
    const max = { TYT: 120, AYT: 120 };
    const scaleY = (v, kind) => T + (H - T - B) * (1 - v / max[kind]);
    const sorted = [...exams].sort((a, b) => (a.taken < b.taken ? -1 : 1));
    const xs = (i, n) => (n === 1 ? (L + W - R) / 2 : L + ((W - L - R) * i) / (n - 1));
    let out = "";
    for (const v of [0, 0.5, 1]) {
      const y = T + (H - T - B) * (1 - v);
      out += `<line class="grid" x1="${L}" x2="${W - R}" y1="${y}" y2="${y}"/><text x="2" y="${y + 3}">${Math.round(120 * v)}</text>`;
    }
    for (const kind of ["TYT", "AYT"]) {
      const items = sorted.filter((e) => e.kind === kind);
      if (targets[kind]) {
        const y = scaleY(targets[kind], kind).toFixed(1);
        out += `<line class="target" x1="${L}" x2="${W - R}" y1="${y}" y2="${y}"/>`;
      }
      if (!items.length) continue;
      const pts = items.map((e, i) => `${xs(i, items.length).toFixed(1)},${scaleY(e.total, kind).toFixed(1)}`);
      out += `<polyline class="${kind.toLowerCase()}" points="${pts.join(" ")}"/>`;
      pts.forEach((p) => {
        const [x, y] = p.split(",");
        out += `<circle cx="${x}" cy="${y}" r="3" class="${kind.toLowerCase()}"/>`;
      });
      const last = items[items.length - 1];
      out += `<text x="${W - R}" y="${(scaleY(last.total, kind) - 6).toFixed(1)}" text-anchor="end">${kind} ${fmtNum(last.total)}</text>`;
    }
    svg.innerHTML = out;
  }

  async function loadSchool() {
    const d = await api("GET", "/api/school");
    $("yks-days").textContent = d.yks.days_left >= 0 ? `${d.yks.days_left} gün` : "Bitti";
    const yksDate = new Date(d.yks.date + "T12:00:00+03:00").toLocaleDateString("tr-TR", { day: "numeric", month: "long", year: "numeric", timeZone: TZ });
    $("yks-label").textContent = `YKS'ye kaldı (${d.yks.estimated ? "tahmini " : ""}${yksDate})`;

    examChart(d.exams, d.targets);
    $("exam-summary").textContent = [d.summaries.TYT, d.summaries.AYT].filter(Boolean).join("\n") || "Deneme ekledikçe burada gelişimini göreceksin.";
    $("exam-list").innerHTML = d.exams.length
      ? [...d.exams].reverse().slice(0, 6).map((e) => `<div class="item"><span class="badge">${esc(e.kind)}</span><div class="item-main"><p class="item-title">${fmtNum(e.total)} net</p><p class="item-sub">${esc(new Date(e.taken + "T12:00:00+03:00").toLocaleDateString("tr-TR", { day: "numeric", month: "long", timeZone: TZ }))}</p></div><button class="icon-btn" data-exam-del="${e.id}" aria-label="Sil">${TRASH}</button></div>`).join("")
      : '<p class="empty">Henüz deneme yok.</p>';

    $("examcal-list").innerHTML = examcalItems(d.exam_calendar || []);

    $("grade-overall").textContent = fmtNum(d.grades.overall);
    $("grade-list").innerHTML = d.grades.subjects.length
      ? d.grades.subjects.map((s) => `<div class="item"><div class="item-main"><p class="item-title">${esc(s.subject)}</p><p class="item-sub">${s.items.map((i) => `${esc(i.label)}: ${fmtNum(i.score)} <button class="link-del" data-grade-del="${i.id}" aria-label="Notu sil">×</button>`).join(" · ")}</p></div><span class="badge">${fmtNum(s.average)}</span></div>`).join("")
      : '<p class="empty">Henüz not yok. Aşağıya "fizik 1. yazılı 85" gibi yazabilirsin.</p>';

    const t = d.absences.totals;
    const lim = d.absences.limits;
    $("abs-unexcused").textContent = `${fmtNum(t.unexcused)}/${lim.unexcused} gün`;
    $("abs-total").textContent = `${fmtNum(t.total)}/${lim.total} gün`;
    const bar = (id, v, max) => {
      const el = $(id);
      el.style.width = Math.min(100, (v / max) * 100) + "%";
      el.classList.toggle("warn", v / max >= 0.8);
    };
    bar("abs-unexcused-bar", t.unexcused, lim.unexcused);
    bar("abs-total-bar", t.total, lim.total);
    $("abs-list").innerHTML = d.absences.rows.slice(0, 8).map((r) => `<div class="item"><div class="item-main"><p class="item-title">${esc(new Date(r.day + "T12:00:00+03:00").toLocaleDateString("tr-TR", { day: "numeric", month: "long", weekday: "long", timeZone: TZ }))}</p><p class="item-sub">${r.excused ? "Özürlü" : "Özürsüz"}${r.half ? ", yarım gün" : ""}</p></div><button class="icon-btn" data-abs-del="${r.id}" aria-label="Sil">${TRASH}</button></div>`).join("");
    if (!$("abs-day").value) $("abs-day").value = new Date().toLocaleDateString("sv-SE", { timeZone: TZ });

    $("calendar-list").innerHTML = (d.holiday ? `<div class="item"><div class="item-main"><p class="item-title">🏖 Bugün ${esc(d.holiday)}</p></div></div>` : "") +
      d.calendar.map((e) => {
        const range = e.start === e.end ? fmtDate(e.start + "T12:00:00+03:00") : `${fmtDate(e.start + "T12:00:00+03:00")} – ${fmtDate(e.end + "T12:00:00+03:00")}`;
        const label = e.days > 0 ? `${e.days} gün sonra` : "şu an";
        return `<div class="item"><div class="item-main"><p class="item-title">${esc(e.name)}</p><p class="item-sub">${esc(range)}</p></div><span class="badge${e.days <= 7 ? " soon" : ""}">${label}</span></div>`;
      }).join("");
  }

  async function postText(path, inputId, okText) {
    const input = $(inputId);
    const text = input.value.trim();
    if (!text) return;
    input.disabled = true;
    try {
      await api("POST", path, { text });
      input.value = "";
      haptic("success");
      toast(okText);
      await loadSchool();
    } catch (err) {
      fail(err);
    } finally {
      input.disabled = false;
    }
  }

  async function loadReminders() {
    $("reminders").innerHTML = reminderItems(await api("GET", "/api/reminders"));
  }

  async function loadNoteList() {
    const q = $("note-search").value.trim();
    $("notes").innerHTML = noteItems(await api("GET", "/api/notes?q=" + encodeURIComponent(q)), q);
  }

  async function loadNotes() {
    await Promise.all([loadTasks(), loadReminders(), loadNoteList()]);
  }

  function bind() {
    document.querySelectorAll(".tabs button").forEach((b) => b.addEventListener("click", () => showView(b.dataset.view)));
    $("view-daily").addEventListener("click", (e) => {
      const action = e.target.closest("[data-daily-action]");
      const penalty = e.target.closest("[data-daily-penalty]");
      const verify = e.target.closest("[data-daily-verify]");
      if (action) dailyTaskAction(action.dataset.dailyAction);
      if (penalty) dailyTaskAction("penalty", penalty.dataset.dailyTarget, Number(penalty.dataset.dailyPenalty));
      if (verify) submitDailyVerification(verify.dataset.dailyVerify, verify.closest("[data-daily-verify-form]"));
    });
    $("btn-preview").addEventListener("click", preview);
    $("template-preview-close").addEventListener("click", () => {
      $("template-preview").hidden = true;
      $("template-preview-gif").removeAttribute("src");
    });
    $("btn-send").addEventListener("click", sendNow);
    $("love-templates").addEventListener("input", (e) => {
      const key = e.target.dataset.templateText;
      const gifKey = e.target.dataset.templateGifUrl;
      if (!state.loveTemplatesDraft) return;
      if (key) state.loveTemplatesDraft[key] = { ...(state.loveTemplatesDraft[key] || {}), text: e.target.value };
      if (gifKey) state.loveTemplatesDraft[gifKey] = { ...(state.loveTemplatesDraft[gifKey] || {}), gif: e.target.value.trim() };
      setMainButton("Kaydet", saveLoveTemplates);
    });
    $("love-templates").addEventListener("click", (e) => {
      const previewButton = e.target.closest("[data-template-preview]");
      if (previewButton) {
        previewLoveTemplate(previewButton.dataset.templatePreview);
        return;
      }
      const button = e.target.closest("[data-template-gif]");
      if (!button || !state.loveTemplatesDraft) return;
      const key = button.dataset.templateAction;
      const gif = button.dataset.templateGif;
      state.loveTemplatesDraft[key] = { ...(state.loveTemplatesDraft[key] || {}), gif: state.loveTemplatesDraft[key]?.gif === gif ? "" : gif };
      renderLoveTemplates();
    });
    document.querySelectorAll("[data-love-undo]").forEach((button) => {
      button.addEventListener("click", () => undoLoveAction(button));
    });

    $("set-time").addEventListener("change", (e) => {
      if (e.target.value) state.settingsDraft.briefing_time = e.target.value;
      renderSettings();
    });
    $("set-yks").addEventListener("change", (e) => {
      if (e.target.value) state.settingsDraft.yks_date = e.target.value;
      renderSettings();
    });
    $("set-yks-est").addEventListener("change", (e) => {
      state.settingsDraft.yks_estimated = e.target.checked;
      renderSettings();
    });
    for (const [id, key] of [["set-target-tyt", "target_tyt"], ["set-target-ayt", "target_ayt"]]) {
      $(id).addEventListener("change", (e) => {
        const v = e.target.value === "" ? null : Number(e.target.value);
        state.settingsDraft[key] = Number.isFinite(v) && v > 0 ? v : null;
        renderSettings();
      });
    }
    $("set-alerts").addEventListener("change", (e) => {
      state.settingsDraft.weather_alerts = e.target.checked;
      renderSettings();
    });
    $("exam-form").addEventListener("submit", (e) => {
      e.preventDefault();
      postText("/api/exams", "exam-input", "Deneme kaydedildi");
    });
    $("examcal-form").addEventListener("submit", (e) => {
      e.preventDefault();
      postText("/api/exam-calendar", "examcal-input", "Sınav takvime eklendi");
    });
    $("grade-form").addEventListener("submit", (e) => {
      e.preventDefault();
      postText("/api/grades", "grade-input", "Not kaydedildi");
    });
    $("abs-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      try {
        await api("POST", "/api/absences", { day: $("abs-day").value, excused: $("abs-excused").checked, half: $("abs-half").checked });
        haptic("success");
        toast("Devamsızlık kaydedildi");
        await loadSchool();
      } catch (err) {
        fail(err);
      }
    });
    $("view-school").addEventListener("click", async (e) => {
      const b = e.target.closest("[data-exam-del], [data-grade-del], [data-abs-del], [data-examcal-del]");
      if (!b || !(await confirmAsk("Bu kayıt silinsin mi?"))) return;
      const path = b.dataset.examDel
        ? "/api/exams/" + b.dataset.examDel
        : b.dataset.gradeDel
          ? "/api/grades/" + b.dataset.gradeDel
          : b.dataset.examcalDel
            ? "/api/exam-calendar/" + b.dataset.examcalDel
            : "/api/absences/" + b.dataset.absDel;
      try {
        await api("DELETE", path);
        toast("Silindi");
        await loadSchool();
      } catch (err) {
        fail(err);
      }
    });
    $("set-evening").addEventListener("change", (e) => {
      state.settingsDraft.evening_enabled = e.target.checked;
      renderSettings();
    });
    $("set-evening-time").addEventListener("change", (e) => {
      if (e.target.value) state.settingsDraft.evening_time = e.target.value;
      renderSettings();
    });
    $("task-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const input = $("task-input");
      const text = input.value.trim();
      if (!text) return;
      input.disabled = true;
      try {
        const t = await api("POST", "/api/tasks", { text });
        input.value = "";
        haptic("success");
        toast(`Eklendi: ${t.title}`);
        await loadTasks();
      } catch (err) {
        fail(err);
      } finally {
        input.disabled = false;
      }
    });
    $("tasks").addEventListener("change", async (e) => {
      const box = e.target.closest("[data-task-done]");
      if (!box) return;
      try {
        await api("PATCH", "/api/tasks/" + box.dataset.taskDone, { done: box.checked });
        haptic("success");
        await loadTasks();
      } catch (err) {
        box.checked = !box.checked;
        fail(err);
      }
    });
    $("tasks").addEventListener("click", async (e) => {
      const b = e.target.closest("[data-task-del]");
      if (!b || !(await confirmAsk("Bu kayıt silinsin mi?"))) return;
      try {
        await api("DELETE", "/api/tasks/" + b.dataset.taskDel);
        toast("Silindi");
        await loadTasks();
      } catch (err) {
        fail(err);
      }
    });
    $("tasks-toggle-done").addEventListener("click", () => {
      state.showDone = !state.showDone;
      loadTasks().catch(fail);
    });
    $("set-photo").addEventListener("change", (e) => {
      state.settingsDraft.photo_card = e.target.checked;
      renderSettings();
    });
    document.querySelectorAll("[data-section]").forEach((el) =>
      el.addEventListener("change", () => {
        state.settingsDraft.sections[el.dataset.section] = el.checked;
        renderSettings();
      })
    );
    $("news-minus").addEventListener("click", () => {
      state.settingsDraft.news_count = Math.max(1, state.settingsDraft.news_count - 1);
      renderSettings();
    });
    $("news-plus").addEventListener("click", () => {
      state.settingsDraft.news_count = Math.min(10, state.settingsDraft.news_count + 1);
      renderSettings();
    });
    bindChips($("set-topics"), () => state.settingsDraft, renderSettings);
    bindChips($("p-topics"), () => state.pDraft, renderLove);
    bindChips($("me-topics"), () => state.meDraft, renderMe);

    $("p-name").addEventListener("input", (e) => {
      state.pDraft.name = e.target.value.trim();
      renderLove();
    });
    $("p-nickname").addEventListener("input", (e) => {
      state.nicknameDraft = e.target.value;
      renderLove();
    });
    $("p-time").addEventListener("change", (e) => {
      if (e.target.value) state.pDraft.briefing_time = e.target.value;
      renderLove();
    });
    $("p-evening").addEventListener("change", (e) => {
      state.pDraft.evening_enabled = e.target.checked;
      renderLove();
    });
    $("me-time").addEventListener("change", (e) => {
      if (e.target.value) state.meDraft.briefing_time = e.target.value;
      renderMe();
    });
    $("me-evening").addEventListener("change", (e) => {
      state.meDraft.evening_enabled = e.target.checked;
      renderMe();
    });
    $("me-nickname").addEventListener("input", (e) => {
      state.nicknameDraft = e.target.value;
      renderMe();
    });
    $("btn-invite").addEventListener("click", () => createInvite().catch(fail));
    document.querySelectorAll("[data-actions]").forEach((box) =>
      box.addEventListener("click", (e) => {
        const b = e.target.closest("[data-act]");
        if (b) loveAction(b);
      })
    );
    $("lnote-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const input = $("lnote-input");
      const text = input.value.trim();
      if (!text) return;
      input.disabled = true;
      try {
        await api("POST", "/api/love-notes", { text });
        input.value = "";
        haptic("success");
        toast("Not bırakıldı 💌");
        await loadLove();
      } catch (err) {
        fail(err);
      } finally {
        input.disabled = false;
      }
    });
    $("day-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const body = { name: $("day-name").value.trim(), day: $("day-date").value, yearly: $("day-yearly").checked, counter: $("day-counter").checked };
      try {
        await api("POST", "/api/special-days", body);
        $("day-name").value = "";
        haptic("success");
        toast("Özel gün eklendi");
        await loadLove();
      } catch (err) {
        fail(err);
      }
    });
    $("view-love").addEventListener("click", async (e) => {
      const note = e.target.closest("[data-lnote]");
      const day = e.target.closest("[data-day]");
      if (!note && !day) return;
      if (!(await confirmAsk(note ? "Bu not silinsin mi?" : "Bu özel gün silinsin mi?"))) return;
      try {
        await api("DELETE", note ? "/api/love-notes/" + note.dataset.lnote : "/api/special-days/" + day.dataset.day);
        await loadLove();
      } catch (err) {
        fail(err);
      }
    });
    $("btn-unpair").addEventListener("click", async () => {
      if (!(await confirmAsk("Bağlantı kaldırılsın mı? Özetleri ve butonları duracak."))) return;
      try {
        await api("DELETE", "/api/partner");
        $("tab-love").textContent = "Sevgilim";
        await loadLove();
      } catch (err) {
        fail(err);
      }
    });

    $("prog-kind").addEventListener("click", (e) => {
      const b = e.target.closest("button");
      if (!b) return;
      state.kind = b.dataset.kind;
      resetDraft();
    });
    $("prog-days").addEventListener("click", (e) => {
      const b = e.target.closest("button");
      if (!b) return;
      state.day = b.dataset.day;
      resetDraft();
    });
    $("lessons").addEventListener("input", (e) => {
      const row = e.target.closest(".lesson");
      if (!row) return;
      state.lessonsDraft[+row.dataset.i][e.target.dataset.field] = e.target.value;
      const dirty = JSON.stringify(state.lessonsDraft) !== JSON.stringify(currentLessons());
      setMainButton("Programı kaydet", dirty ? saveProgram : null);
    });
    $("lessons").addEventListener("click", (e) => {
      const b = e.target.closest("[data-remove]");
      if (!b) return;
      state.lessonsDraft.splice(+b.dataset.remove, 1);
      renderProgram();
    });
    $("add-lesson").addEventListener("click", () => {
      state.lessonsDraft.push({ saat: "", ders: "" });
      renderProgram();
      const inputs = $("lessons").querySelectorAll('input[data-field="ders"]');
      inputs[inputs.length - 1].focus();
    });
    $("clear-program").addEventListener("click", () => clearProgram().catch(fail));

    $("rem-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const input = $("rem-input");
      const text = input.value.trim();
      if (!text) return;
      input.disabled = true;
      try {
        const r = await api("POST", "/api/reminders", { text });
        input.value = "";
        haptic("success");
        toast(`Hatırlatıcı kuruldu: ${fmtShort(r.due_at)}`);
        await loadReminders();
      } catch (err) {
        fail(err);
      } finally {
        input.disabled = false;
      }
    });
    $("reminders").addEventListener("click", async (e) => {
      const b = e.target.closest("[data-rem]");
      if (!b || !(await confirmAsk("Bu hatırlatıcı silinsin mi?"))) return;
      try {
        await api("DELETE", "/api/reminders/" + b.dataset.rem);
        toast("Hatırlatıcı silindi");
        await loadReminders();
      } catch (err) {
        fail(err);
      }
    });
    $("notes").addEventListener("click", async (e) => {
      const b = e.target.closest("[data-note]");
      if (!b || !(await confirmAsk("Bu not silinsin mi?"))) return;
      try {
        await api("DELETE", "/api/notes/" + b.dataset.note);
        toast("Not silindi");
        await loadNoteList();
      } catch (err) {
        fail(err);
      }
    });
    let searchTimer;
    $("note-search").addEventListener("input", () => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => loadNoteList().catch(fail), 250);
    });

    if (tg) tg.MainButton.onClick(runSave);
  }

  function start() {
    if (tg) {
      tg.ready();
      tg.expand();
    }
    if (!initData) {
      document.querySelectorAll(".view").forEach((v) => (v.hidden = true));
      $("tabs").hidden = true;
      $("gate").hidden = false;
      return;
    }
    bind();
    api("GET", "/api/me")
      .then((me) => {
        state.role = me.role;
        state.topics = me.topics;
        if (me.role === "partner") {
          state.briefing = me.briefing;
          document.body.classList.add("partner-mode");
          $("tabs").hidden = false;
          $("tabs").classList.add("partner");
          $("me-name").textContent = `Merhaba ${me.name} 🌸`;
          showView("me");
          return;
        }
        const initial = new URLSearchParams(location.search).get("view");
        showView(["today", "program", "notes", "school", "love", "settings"].includes(initial) ? initial : "today");
      })
      .catch((err) => {
        document.querySelectorAll(".view").forEach((v) => (v.hidden = true));
        $("tabs").hidden = true;
        $("gate").hidden = false;
        $("gate-text").textContent = err.message;
      });
  }

  start();
})();
