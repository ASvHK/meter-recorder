"use strict";

// カメラ技術検証版。画像はメモリ内だけに保持する。
const el = (id) => document.getElementById(id);
const video = el("video");
const stage = el("stage");
const guide = el("guide");
const camera = el("camera");
const zoom = el("zoom");
let stream = null;
let track = null;
let range = null;
let crop = null;
let photoUrl = null;
let busy = false;
let generation = 0;
let viewerScale = 1;

function status(message) {
  el("status").textContent = message;
}

function number(value) {
  return Number(value.toFixed(3)).toString();
}

function controls() {
  const live = Boolean(track && track.readyState === "live");
  el("start").disabled = busy;
  el("stop").disabled = !live && !busy;
  camera.disabled = busy || !live;
  zoom.disabled = busy || !live || !range;
  el("water").disabled = zoom.disabled;
  el("electric").disabled = zoom.disabled;
  el("capture").disabled = busy || !live || !crop;
}

// 表示上の余白（object-fit: contain）を考慮し、
// 3:1のガイドと元映像の切り出し位置を同じ計算で求める。
function updateGuide() {
  const sw = video.videoWidth;
  const sh = video.videoHeight;
  const w = stage.clientWidth;
  const h = stage.clientHeight;

  if (!track || track.readyState !== "live" || !sw || !sh || !w || !h) {
    crop = null;
    guide.hidden = true;
    el("videoSize").textContent = "—";
    el("cropSize").textContent = "—";
    controls();
    return;
  }

  const scale = Math.min(w / sw, h / sh);
  const guideWidth = Math.min(sw * scale * 0.9, sh * scale * 0.8 * 3);
  const guideHeight = guideWidth / 3;
  guide.style.left = (w - guideWidth) / 2 + "px";
  guide.style.top = (h - guideHeight) / 2 + "px";
  guide.style.width = guideWidth + "px";
  guide.style.height = guideHeight + "px";
  guide.hidden = false;

  const cw = Math.max(1, Math.round(guideWidth / scale));
  const ch = Math.max(1, Math.round(guideHeight / scale));
  crop = {
    x: Math.round((sw - cw) / 2),
    y: Math.round((sh - ch) / 2),
    width: cw,
    height: ch
  };
  el("videoSize").textContent = sw + " × " + sh;
  el("cropSize").textContent = cw + " × " + ch;
  controls();
}

function refreshZoom() {
  const capabilities = track?.getCapabilities?.() || {};
  const settings = track?.getSettings?.() || {};
  const z = capabilities.zoom;
  range = null;

  if (z && Number.isFinite(z.min) && Number.isFinite(z.max) && z.max > z.min) {
    range = z;
    zoom.min = z.min;
    zoom.max = z.max;
    zoom.step = z.step > 0 ? z.step : "any";
    zoom.value = typeof settings.zoom === "number" ? settings.zoom : z.min;
    el("rangeInfo").textContent = number(z.min) + " ～ " + number(z.max) + " 倍";
  } else {
    el("rangeInfo").textContent = "変更可能な範囲を取得できません";
  }

  const actual = typeof settings.zoom === "number"
    ? number(settings.zoom) + " 倍"
    : "取得不可";
  el("actualZoom").textContent = actual;
  el("zoomValue").textContent = actual;
  controls();
}

// 起動後に許可されたカメラを一覧表示する。
async function loadCameras(activeTrack) {
  const devices = await navigator.mediaDevices.enumerateDevices();
  if (track !== activeTrack) return;

  camera.replaceChildren(new Option("背面カメラ（自動選択）", ""));
  for (const device of devices.filter((d) => d.kind === "videoinput")) {
    if (device.deviceId) {
      camera.add(new Option(device.label || "カメラ", device.deviceId));
    }
  }
  const id = activeTrack.getSettings().deviceId;
  camera.value = [...camera.options].some((option) => option.value === id) ? id : "";
}

function stopCamera() {
  generation++;
  stream?.getTracks().forEach((item) => item.stop());
  stream = null;
  track = null;
  video.srcObject = null;
  range = null;
  busy = false;
  el("placeholder").hidden = false;
  for (const id of ["cameraName", "rangeInfo", "requestedZoom", "actualZoom"]) {
    el(id).textContent = "—";
  }
  el("zoomValue").textContent = "未確認";
  updateGuide();
}

async function startCamera(deviceId = "") {
  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
    status("カメラ利用にはHTTPSなどの安全な接続が必要です。");
    return;
  }
  stopCamera();
  const current = generation;
  busy = true;
  controls();
  status("カメラの許可を確認しています…");

  try {
    // 高解像度は希望値。取得できる実際の解像度を表示する。
    const constraints = {
      width: { ideal: 3840 },
      height: { ideal: 2160 }
    };
    if (deviceId) {
      constraints.deviceId = { exact: deviceId };
    } else {
      constraints.facingMode = { ideal: "environment" };
    }
    const nextStream = await navigator.mediaDevices.getUserMedia({
      video: constraints,
      audio: false
    });
    if (current !== generation) {
      nextStream.getTracks().forEach((item) => item.stop());
      return;
    }
    stream = nextStream;
    track = stream.getVideoTracks()[0];
    const activeTrack = track;
    track.addEventListener("ended", () => {
      if (track === activeTrack) {
        stopCamera();
        status("カメラが停止しました。再起動してください。");
      }
    });
    video.srcObject = stream;
    await video.play();
    if (current !== generation) return;
    el("placeholder").hidden = true;
    el("cameraName").textContent = track.label || "名称取得不可";
    refreshZoom();
    updateGuide();
    status("カメラ起動完了。倍率と画質を確認してください。");
    try {
      await loadCameras(activeTrack);
    } catch (error) {
      if (current === generation) status("カメラ一覧の取得に失敗：" + error.name);
    }
  } catch (error) {
    if (current !== generation) return;
    stopCamera();
    status("カメラ起動エラー：" + error.name + " / " + error.message);
  } finally {
    if (current === generation) {
      busy = false;
      controls();
    }
  }
}

// 希望倍率と取得倍率を区別し、非対応の倍率を装わない。
async function changeZoom(value) {
  if (busy || !track || !range) return;
  const active = track;
  const requested = Number(value);
  let target = Math.min(range.max, Math.max(range.min, requested));
  if (range.step > 0) {
    target = range.min + Math.round((target - range.min) / range.step) * range.step;
    target = Math.min(range.max, Math.max(range.min, target));
    target = Number(target.toFixed(8));
  }
  el("requestedZoom").textContent = number(requested) + " 倍";
  busy = true;
  controls();
  try {
    await active.applyConstraints({ advanced: [{ zoom: target }] });
    if (track !== active) return;
    refreshZoom();
    const actual = active.getSettings().zoom;
    const note = Math.abs(requested - target) > .001
      ? "対応範囲・刻みに合わせて " + number(target) + " 倍を指定。"
      : "";
    status(note + (typeof actual === "number"
      ? "取得倍率：" + number(actual) + " 倍" + (Math.abs(actual - target) > .01 ? "（指定と不一致）" : "")
      : "倍率の適用結果は取得できません。"));
  } catch (error) {
    if (track === active) {
      refreshZoom();
      status("ズーム変更エラー：" + error.name + " / " + error.message);
    }
  } finally {
    if (track === active) {
      busy = false;
      controls();
    }
  }
}

// ガイド内を元映像のピクセルで切り出す。拡大補間は行わない。
// 新しいJPEGを生成するため、元画像のEXIFはコピーしない。
async function capturePhoto() {
  if (busy || !track) return;
  updateGuide();
  if (!crop || video.readyState < 2) {
    status("映像の準備ができていません。");
    return;
  }
  const area = { ...crop };
  const current = generation;
  busy = true;
  controls();
  try {
    const canvas = document.createElement("canvas");
    canvas.width = area.width;
    canvas.height = area.height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Canvasが利用できません。");
    context.drawImage(
      video,
      area.x, area.y, area.width, area.height,
      0, 0, area.width, area.height
    );
    const blob = await new Promise((resolve, reject) => {
      canvas.toBlob((result) => {
        if (result) resolve(result);
        else reject(new Error("画像生成に失敗しました。"));
      }, "image/jpeg", .98);
    });
    if (current !== generation) return;
    // 新しい画像の生成が成功してから元の画像を置き換える。
    const nextUrl = URL.createObjectURL(blob);
    if (photoUrl) URL.revokeObjectURL(photoUrl);
    photoUrl = nextUrl;
    el("photo").src = photoUrl;
    el("photo").hidden = false;
    el("empty").hidden = true;
    el("photoInfo").textContent = area.width + " × " + area.height + " px / " + Math.round(blob.size / 1024) + " KB";
    el("expand").disabled = false;
    el("discard").disabled = false;
    status("撮影完了。数字が読めるか確認してください。");
  } catch (error) {
    if (current === generation) status("撮影エラー：" + error.message);
  } finally {
    if (current === generation) {
      busy = false;
      controls();
    }
  }
}

function discardPhoto() {
  if (!photoUrl || !confirm("検証画像を破棄しますか？")) return;
  el("photo").removeAttribute("src");
  URL.revokeObjectURL(photoUrl);
  photoUrl = null;
  el("photo").hidden = true;
  el("empty").hidden = false;
  el("photoInfo").textContent = "";
  el("expand").disabled = true;
  el("discard").disabled = true;
  status("検証画像を破棄しました。");
}

function renderViewer() {
  el("viewerPhoto").style.width = Math.round(el("viewerScroll").clientWidth * viewerScale) + "px";
  el("viewerZoom").textContent = number(viewerScale) + " 倍";
}

el("start").addEventListener("click", () => startCamera(camera.value));
el("stop").addEventListener("click", () => {
  stopCamera();
  status("カメラを停止しました。画像はそのままです。");
});
camera.addEventListener("change", () => startCamera(camera.value));
zoom.addEventListener("change", () => changeZoom(zoom.value));
el("water").addEventListener("click", () => changeZoom(1));
el("electric").addEventListener("click", () => changeZoom(9));
el("capture").addEventListener("click", capturePhoto);
el("discard").addEventListener("click", discardPhoto);
el("expand").addEventListener("click", () => {
  if (!photoUrl) return;
  el("viewerPhoto").src = photoUrl;
  viewerScale = 1;
  el("viewer").showModal();
  renderViewer();
});
el("larger").addEventListener("click", () => {
  viewerScale = Math.min(8, viewerScale * 2);
  renderViewer();
});
el("smaller").addEventListener("click", () => {
  viewerScale = Math.max(1, viewerScale / 2);
  renderViewer();
});
el("closeViewer").addEventListener("click", () => el("viewer").close());
el("viewer").addEventListener("close", () => el("viewerPhoto").removeAttribute("src"));
video.addEventListener("loadedmetadata", updateGuide);
video.addEventListener("resize", updateGuide);
window.addEventListener("resize", updateGuide);
if ("ResizeObserver" in window) {
  new ResizeObserver(updateGuide).observe(stage);
}
window.addEventListener("pagehide", stopCamera);
el("secure").textContent = window.isSecureContext ? "安全な接続環境" : "安全な接続環境ではありません";
controls();
