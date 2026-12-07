// 画面の操作、写真の確定、日付管理。
import { Camera } from "./camera.js";
import { localDate, openDatabase, readRecord, readSettings, writeSettings, savePhoto, discardRecord } from "./storage.js";

const el = id => document.getElementById(id);
const meters = ["water", "electric"];
const names = { water: "水量", electric: "電気" };
const defaults = { water: 1, electric: 9 };
const preferences = {};
const photoUrls = {};
let selected = "water";
let activeTab = "camera";
let record = null;
let draft = null;
let busy = false;
let storageReady = false;
let viewerScale = 1;
let discardRevision = null;
let day = localDate();
let zoomNotice = "";

const camera = new Camera(el("video"), el("stage"), el("guide"), renderCamera);
const fmt = value => Number(value.toFixed(3)).toString();
const previous = () => Boolean(record && record.date !== localDate());
const count = () => meters.filter(meter => record?.photos?.[meter]).length;
const labelDate = date => date.replaceAll("-", "/");
const timeLabel = timestamp => new Date(timestamp).toLocaleTimeString("ja-JP", { hour: "2-digit", minute: "2-digit", hour12: false });

function status(message) { el("status").textContent = message; }
function recordStatus(message) { el("recordStatus").textContent = message; }
function reportStorage(error) {
  el("storageError").hidden = false;
  el("storageError").textContent = "端末内保存のエラー：" + error.message;
}

function renderCamera() {
  const locked = !storageReady || previous();
  const range = camera.range;
  const current = camera.settings;
  const zoom = el("zoom");
  el("start").disabled = busy || locked;
  el("stop").disabled = !camera.live || busy;
  el("capture").disabled = busy || locked || !camera.live || !camera.crop;
  el("cameraSelect").disabled = busy || locked || !camera.live;
  el("settings").disabled = busy;
  zoom.disabled = busy || locked || !camera.live || !range || range.max <= range.min;
  if (range) {
    zoom.min = range.min;
    zoom.max = range.max;
    zoom.step = range.step > 0 ? range.step : "any";
    zoom.value = current.zoom ?? range.min;
  }
  el("zoomValue").textContent = typeof current.zoom === "number" ? fmt(current.zoom) + "倍" : "—";
  el("actualZoom").textContent = el("zoomValue").textContent;
  el("rangeInfo").textContent = range ? fmt(range.min) + "～" + fmt(range.max) + "倍" : "取得不可";
  el("cameraName").textContent = camera.track?.label || "—";
  el("videoSize").textContent = camera.live ? el("video").videoWidth + " × " + el("video").videoHeight : "—";
  el("cropSize").textContent = camera.crop ? camera.crop.width + " × " + camera.crop.height : "—";
  el("placeholder").hidden = camera.live;
  el("start").textContent = locked && previous() ? "前日分を確認してください" : "カメラ起動";
  meters.forEach(meter => {
    el(meter).setAttribute("aria-pressed", String(meter === selected));
    el(meter).disabled = busy || locked;
  });
}

function renderRecord() {
  const locked = previous();
  const n = count();
  el("today").textContent = labelDate(localDate());
  el("warning").hidden = !locked;
  el("warning").textContent = locked ? labelDate(record.date) + " の未処理写真が残っています。確認・破棄するまで新しい撮影はできません。" : "";
  el("recordDate").textContent = labelDate(record?.date || localDate());
  el("recordCount").textContent = n + "/2枚";
  el("tabCount").textContent = n + "/2";
  el("discard").disabled = busy || !storageReady || !n;
  meters.forEach(meter => {
    const photo = record?.photos?.[meter];
    const image = el(meter + "Photo");
    if (photoUrls[meter]) URL.revokeObjectURL(photoUrls[meter]);
    delete photoUrls[meter];
    if (photo) {
      photoUrls[meter] = URL.createObjectURL(photo.blob);
      image.src = photoUrls[meter];
    } else image.removeAttribute("src");
    image.hidden = !photo;
    el(meter + "Empty").hidden = Boolean(photo);
    el(meter + "PhotoButton").disabled = !photo;
    el(meter + "Time").textContent = photo ? timeLabel(photo.timestamp) + " 撮影済み" : "未撮影";
    el(meter + "Mark").textContent = photo ? "撮影済み" : "未撮影";
    el(meter + "Retake").textContent = photo ? "撮り直し" : "撮影する";
    el(meter + "Retake").disabled = busy || locked || !storageReady;
  });
  if (locked && camera.live) camera.stop();
  renderCamera();
}

async function refreshRecord(force = false) {
  if (!storageReady) return;
  try {
    const latest = await readRecord();
    if (!force && (busy || draft)) return;
    record = latest;
    renderRecord();
  } catch (error) {
    storageReady = false;
    camera.stop();
    reportStorage(error);
    renderRecord();
  }
}

function setBusy(value) {
  busy = value;
  renderCamera();
  el("cameraTab").disabled = value;
  el("recordTab").disabled = value;
  el("discard").disabled = value || !count() || !storageReady;
  meters.forEach(meter => { el(meter + "Retake").disabled = value || previous() || !storageReady; });
}

function listCameras() {
  const select = el("cameraSelect");
  select.replaceChildren(new Option("背面カメラ（自動選択）", ""));
  camera.devices.forEach((device, index) => {
    select.add(new Option(device.label || "カメラ " + (index + 1), device.deviceId));
  });
  select.value = camera.settings.deviceId || "";
  if (select.selectedIndex < 0) select.selectedIndex = 0;
}

async function rememberCamera() {
  if (!camera.live) return;
  const settings = camera.settings;
  const current = {
    deviceId: settings.deviceId || "",
    label: camera.track?.label || "",
    zoom: typeof settings.zoom === "number" ? settings.zoom : preferences[selected].zoom
  };
  preferences[selected] = current;
  try { await writeSettings(selected, current); }
  catch (error) { reportStorage(error); }
}

async function startCamera(override) {
  if (!storageReady || previous() || busy || activeTab !== "camera") return;
  setBusy(true);
  status("カメラ起動中…");
  zoomNotice = "";
  try {
    const preference = override || preferences[selected];
    if (!await camera.start(preference)) return;
    listCameras();
    try {
      const actual = await camera.setZoom(preference.zoom);
      if (actual === null) zoomNotice = "倍率変更不可または取得不可。";
      else if (Math.abs(actual - preference.zoom) > 0.01) zoomNotice = "希望倍率に対応していないため " + fmt(actual) + "倍で起動。";
    } catch (error) { zoomNotice = "倍率を設定できませんでした：" + error.name; }
    if (previous() || activeTab !== "camera" || document.hidden) { camera.stop(); return; }
    await rememberCamera();
    status(zoomNotice || "数字を白い枠内に合わせてください。");
  } catch (error) { status("カメラ起動エラー：" + error.message); }
  finally { setBusy(false); }
}

async function selectMeter(meter) {
  if (busy || previous() || !storageReady || selected === meter) return;
  const restart = camera.live;
  selected = meter;
  renderCamera();
  if (restart) await startCamera();
  else status(names[meter] + "メーター：カメラを起動してください。");
}

async function changeTab(tab) {
  if (busy || draft) return;
  activeTab = tab;
  if (tab === "record") camera.stop();
  el("cameraPage").hidden = tab !== "camera";
  el("recordPage").hidden = tab !== "record";
  el("cameraTab").setAttribute("aria-pressed", String(tab === "camera"));
  el("recordTab").setAttribute("aria-pressed", String(tab === "record"));
  await refreshRecord();
  if (tab === "camera") camera.updateGuide();
}

async function takePhoto() {
  if (busy || !storageReady || previous() || draft) return;
  setBusy(true);
  const timestamp = Date.now();
  const date = localDate(new Date(timestamp));
  try {
    const photo = await camera.capture();
    draft = { meter: selected, photo: { ...photo, date, timestamp }, expectedRevision: record?.revision || null, url: URL.createObjectURL(photo.blob) };
    el("draftPhoto").src = draft.url;
    el("draftInfo").textContent = names[selected] + " / " + labelDate(date) + " " + timeLabel(timestamp) + " / " + photo.width + " × " + photo.height + " px";
    el("reviewStatus").textContent = "";
    // 確認中も同じ撮影対象を維持する。記録確認タブ・バックグラウンドでは停止。
    el("review").showModal();
  } catch (error) { status("撮影エラー：" + error.message); }
  finally { setBusy(false); }
}

function clearDraft() {
  if (!draft) return;
  URL.revokeObjectURL(draft.url);
  draft = null;
  el("draftPhoto").removeAttribute("src");
  el("review").close();
}

async function acceptPhoto() {
  if (!draft || busy) return;
  setBusy(true);
  el("accept").disabled = true;
  el("retake").disabled = true;
  el("cancelDraft").disabled = true;
  try {
    record = await savePhoto(draft.meter, draft.photo, draft.expectedRevision);
    clearDraft();
    renderRecord();
    status("写真を保存しました。必要に応じて手動で切り替えてください。");
  } catch (error) {
    el("reviewStatus").textContent = error.message + " 元の写真は変更していません。";
    await refreshRecord(true);
  } finally {
    el("accept").disabled = false;
    el("retake").disabled = false;
    el("cancelDraft").disabled = false;
    setBusy(false);
  }
}

function cancelPhoto() {
  if (busy) return;
  clearDraft();
  status("撮影をキャンセルしました。保存済み写真はそのままです。");
}

function openViewer(blob) {
  if (!blob) return;
  const viewer = el("viewer");
  const url = URL.createObjectURL(blob);
  viewer.dataset.url = url;
  el("viewerPhoto").src = url;
  viewerScale = 1;
  viewer.showModal();
  renderViewer();
}

function renderViewer() {
  el("viewerPhoto").style.width = Math.round(el("viewerScroll").clientWidth * viewerScale) + "px";
  el("viewerZoom").textContent = viewerScale + "倍";
}

async function confirmDiscard() {
  if (busy) return;
  setBusy(true);
  el("confirmDiscard").disabled = true;
  el("cancelDiscard").disabled = true;
  try {
    await discardRecord(discardRevision);
    record = null;
    el("discardDialog").close();
    renderRecord();
    recordStatus("写真を破棄しました。撮影設定は保持しています。");
  } catch (error) {
    el("discardMessage").textContent = error.message;
    await refreshRecord(true);
  } finally {
    el("confirmDiscard").disabled = false;
    el("cancelDiscard").disabled = false;
    setBusy(false);
  }
}

// イベント登録。画面切替や撮影対象の変更は必ずユーザーが行う。
el("start").addEventListener("click", () => startCamera());
el("stop").addEventListener("click", () => { camera.stop(); status("カメラを停止しました。"); });
el("cameraTab").addEventListener("click", () => changeTab("camera"));
el("recordTab").addEventListener("click", () => changeTab("record"));
meters.forEach(meter => {
  el(meter).addEventListener("click", () => selectMeter(meter));
  el(meter + "Retake").addEventListener("click", async () => {
    if (busy || previous()) return;
    await selectMeter(meter);
    await changeTab("camera");
  });
  el(meter + "PhotoButton").addEventListener("click", () => openViewer(record?.photos?.[meter]?.blob));
});
el("zoom").addEventListener("change", async () => {
  if (busy || previous()) return;
  const wanted = Number(el("zoom").value);
  setBusy(true);
  try {
    const actual = await camera.setZoom(wanted);
    await rememberCamera();
    status(actual === null ? "取得倍率は確認できません。" : "取得倍率：" + fmt(actual) + "倍");
  } catch (error) { status("倍率変更エラー：" + error.message); }
  finally { setBusy(false); }
});
el("cameraSelect").addEventListener("change", () => {
  const id = el("cameraSelect").value;
  const device = camera.devices.find(item => item.deviceId === id);
  startCamera({ deviceId: id, label: device?.label || "", zoom: preferences[selected].zoom });
});
el("settings").addEventListener("click", () => el("settingsDialog").showModal());
el("closeSettings").addEventListener("click", () => el("settingsDialog").close());
el("capture").addEventListener("click", takePhoto);
el("accept").addEventListener("click", acceptPhoto);
el("retake").addEventListener("click", () => {
  if (busy) return;
  clearDraft();
  if (!camera.live) startCamera();
  else status("もう一度撮影してください。");
});
el("cancelDraft").addEventListener("click", cancelPhoto);
el("review").addEventListener("cancel", event => { event.preventDefault(); cancelPhoto(); });
el("draftExpand").addEventListener("click", () => openViewer(draft?.photo.blob));
el("larger").addEventListener("click", () => { viewerScale = Math.min(8, viewerScale * 2); renderViewer(); });
el("smaller").addEventListener("click", () => { viewerScale = Math.max(1, viewerScale / 2); renderViewer(); });
el("closeViewer").addEventListener("click", () => el("viewer").close());
el("viewer").addEventListener("close", () => {
  URL.revokeObjectURL(el("viewer").dataset.url);
  el("viewerPhoto").removeAttribute("src");
});
el("discard").addEventListener("click", () => {
  if (busy || !record) return;
  discardRevision = record.revision;
  el("discardMessage").textContent = labelDate(record.date) + " の写真 " + count() + "枚を破棄します。記録用紙への記入は完了していますか？";
  el("discardDialog").showModal();
});
el("confirmDiscard").addEventListener("click", confirmDiscard);
el("cancelDiscard").addEventListener("click", () => { if (!busy) el("discardDialog").close(); });
el("discardDialog").addEventListener("cancel", event => { if (busy) event.preventDefault(); });

function checkDate() {
  const now = localDate();
  if (now !== day) {
    day = now;
    renderRecord();
    if (previous()) { camera.stop(); status("前日分の記録を確認してください。"); }
  }
}
setInterval(checkDate, 1000);
document.addEventListener("visibilitychange", () => {
  if (document.hidden) camera.stop();
  else { checkDate(); if (!busy && !draft) refreshRecord(); }
});
window.addEventListener("pagehide", () => camera.stop());
window.addEventListener("pageshow", () => { checkDate(); if (!busy && !draft) refreshRecord(); });

async function initialize() {
  renderRecord();
  try {
    await openDatabase();
    record = await readRecord();
    for (const meter of meters) preferences[meter] = (await readSettings(meter)) || { zoom: defaults[meter], deviceId: "", label: "" };
    storageReady = true;
    renderRecord();
    if (previous()) status("前日分があります。記録確認タブで確認してください。");
  } catch (error) { reportStorage(error); }

  // オフライン対応。初回は通信可能な状態で起動する。
  if ("serviceWorker" in navigator) {
    try {
      await navigator.serviceWorker.register("./sw.js");
      await navigator.serviceWorker.ready;
      el("offlineStatus").textContent = "キャッシュ準備完了";
    } catch { el("offlineStatus").textContent = "準備できませんでした"; }
  } else el("offlineStatus").textContent = "非対応";
}
initialize();
