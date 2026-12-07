// カメラとガイド枠の計算。アプリの保存処理とは独立させる。
export function calculateCrop(sw, sh, w, h) {
  if (![sw, sh, w, h].every(n => Number.isFinite(n) && n > 0)) return null;

  // CSSのobject-fit: coverと同じ拡大率。映像は中央揃え。
  const scale = Math.max(w / sw, h / sh);
  const offsetX = (w - sw * scale) / 2;
  const offsetY = (h - sh * scale) / 2;

  // 白枠は表示領域の94%幅、横長3:1。
  const guideWidth = Math.min(w * 0.94, h * 0.85 * 3);
  const guideHeight = guideWidth / 3;
  const left = (w - guideWidth) / 2;
  const top = (h - guideHeight) / 2;

  // 画面上の座標を元映像のピクセル座標に戻す。
  const x = Math.max(0, Math.round((left - offsetX) / scale));
  const y = Math.max(0, Math.round((top - offsetY) / scale));
  const right = Math.min(sw, Math.round((left + guideWidth - offsetX) / scale));
  const bottom = Math.min(sh, Math.round((top + guideHeight - offsetY) / scale));
  return {
    left, top, guideWidth, guideHeight,
    x, y, width: right - x, height: bottom - y
  };
}

export class Camera {
  constructor(video, stage, guide, onChange) {
    this.video = video;
    this.stage = stage;
    this.guide = guide;
    this.onChange = onChange;
    this.stream = null;
    this.track = null;
    this.crop = null;
    this.generation = 0;
    this.devices = [];
    this.updateGuide = this.updateGuide.bind(this);
    video.addEventListener("loadedmetadata", this.updateGuide);
    video.addEventListener("resize", this.updateGuide);
    window.addEventListener("resize", this.updateGuide);
    if ("ResizeObserver" in window) {
      this.observer = new ResizeObserver(this.updateGuide);
      this.observer.observe(stage);
    }
  }

  get live() {
    return this.track?.readyState === "live";
  }

  get settings() {
    return this.track?.getSettings?.() || {};
  }

  get range() {
    const range = this.track?.getCapabilities?.()?.zoom;
    return range && Number.isFinite(range.min) && Number.isFinite(range.max)
      ? range : null;
  }

  updateGuide() {
    this.crop = this.live ? calculateCrop(
      this.video.videoWidth, this.video.videoHeight,
      this.stage.clientWidth, this.stage.clientHeight
    ) : null;
    this.guide.hidden = !this.crop;
    if (this.crop) {
      const { left, top, guideWidth, guideHeight } = this.crop;
      this.guide.style.left = left + "px";
      this.guide.style.top = top + "px";
      this.guide.style.width = guideWidth + "px";
      this.guide.style.height = guideHeight + "px";
    }
    this.onChange();
  }

  stop() {
    this.generation++;
    this.stream?.getTracks().forEach(track => track.stop());
    this.stream = null;
    this.track = null;
    this.video.srcObject = null;
    this.crop = null;
    this.guide.hidden = true;
    this.onChange();
  }

  async start(preference) {
    this.stop();
    const generation = this.generation;
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
      throw new Error("カメラにはHTTPSでの接続が必要です。");
    }

    const open = async deviceId => {
      const constraints = {
        width: { ideal: 3840 },
        height: { ideal: 2160 }
      };
      if (deviceId) constraints.deviceId = { exact: deviceId };
      else constraints.facingMode = { ideal: "environment" };
      const stream = await navigator.mediaDevices.getUserMedia({ video: constraints, audio: false });
      if (generation !== this.generation) {
        stream.getTracks().forEach(track => track.stop());
        return false;
      }
      this.stream = stream;
      this.track = stream.getVideoTracks()[0];
      const activeTrack = this.track;
      activeTrack.addEventListener("ended", () => {
        if (this.track === activeTrack) this.stop();
      });
      this.video.srcObject = stream;
      await this.video.play();
      return generation === this.generation;
    };

    try {
      // 保存したIDが使えなくなっていたら、背面自動選択へ戻す。
      try {
        if (!await open(preference.deviceId || "")) return false;
      } catch (error) {
        if (!preference.deviceId || generation !== this.generation || error.name === "NotAllowedError") throw error;
        this.stream?.getTracks().forEach(track => track.stop());
        if (!await open("")) return false;
      }

      try {
        const devices = await navigator.mediaDevices.enumerateDevices();
        if (generation !== this.generation) return false;
        this.devices = devices.filter(device => device.kind === "videoinput" && device.deviceId);
      } catch {
        this.devices = [];
      }

      // 初期設定はトリプル。IDが変わった場合も、名前で復元を試みる。
      const preferred = this.devices.find(device => preference.label && device.label === preference.label);
      const triple = this.devices.find(device => /背面.*トリプル|back.*triple|rear.*triple/i.test(device.label));
      const wanted = preferred || (!preference.deviceId && !preference.label ? triple : null);
      if (wanted && wanted.deviceId !== this.settings.deviceId) {
        this.stream?.getTracks().forEach(track => track.stop());
        try {
          if (!await open(wanted.deviceId)) return false;
        } catch (error) {
          if (generation !== this.generation || error.name === "NotAllowedError") throw error;
          if (!await open("")) return false;
        }
      }
      if (generation !== this.generation) return false;
      this.updateGuide();
      return true;
    } catch (error) {
      if (generation !== this.generation) return false;
      this.stop();
      throw error;
    }
  }

  async setZoom(requested) {
    const track = this.track;
    const range = this.range;
    if (!track || !range || range.max <= range.min) return null;
    let target = Math.min(range.max, Math.max(range.min, requested));
    if (range.step > 0) {
      target = range.min + Math.round((target - range.min) / range.step) * range.step;
      target = Math.min(range.max, Math.max(range.min, target));
      target = Number(target.toFixed(8));
    }
    await track.applyConstraints({ advanced: [{ zoom: target }] });
    if (this.track !== track) return null;
    this.updateGuide();
    return this.settings.zoom ?? null;
  }

  async capture() {
    this.updateGuide();
    if (!this.live || !this.crop || this.video.readyState < 2) {
      throw new Error("映像の準備ができていません。");
    }
    const { x, y, width, height } = this.crop;
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("画像を生成できません。");
    // 元の映像から直接切り出す。画面の表示サイズには依存しない。
    context.drawImage(this.video, x, y, width, height, 0, 0, width, height);
    const blob = await new Promise((resolve, reject) => {
      canvas.toBlob(result => result ? resolve(result) : reject(new Error("画像生成に失敗しました。")), "image/jpeg", 0.98);
    });
    return { blob, width, height };
  }
}
