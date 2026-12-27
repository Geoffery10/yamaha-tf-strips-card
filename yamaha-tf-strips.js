/* Yamaha TF Strips Card
 *
 * A vertical channel strip laid out like the desk itself, top to bottom:
 *   ON  ->  label  ->  channel number  ->  colour bar  ->
 *   fader with the printed scale  ->  channel number
 *
 * Meter data comes from the TF subscription, independent of fader position.
 *
 * Fader scale reads 10, 5, 0, -5, -10, -20, -30, -40, -50, -60, -inf, spaced by the
 * taper rather than evenly, because that is where the desk's own marks sit.
 *
 * No build step. One file, one custom element.
 */

const SCALE = [10, 5, 0, -5, -10, -20, -30, -40, -50, -60, "inf"];

/** The desk's own label colours, keyed by the names it reports. */
const CHANNEL_COLORS = {
  Blue: "#2f7fd0",
  SkyBlue: "#46bcd8",
  Yellow: "#e6c53c",
  Orange: "#e0802c",
  Red: "#d0403f",
  Purple: "#8a63d2",
  Green: "#3fa85e",
  Pink: "#d96aa8",
  Off: "#2a3037",
};
const DB_MIN = -80;
const DB_MAX = 10;
const CAP_H = 22;

/** Fader taper: more travel around unity than a straight dB line gives. */
function posToDb(pos) {
  const f = Math.min(1, Math.max(0, pos));
  if (f <= 0.0001) return DB_MIN;
  return DB_MIN + (DB_MAX - DB_MIN) * Math.pow(f, 0.6);
}

function dbToPos(db) {
  const clamped = Math.min(DB_MAX, Math.max(DB_MIN, db));
  if (clamped <= DB_MIN) return 0;
  return Math.pow((clamped - DB_MIN) / (DB_MAX - DB_MIN), 1 / 0.6);
}

function clamp(v, lo, hi) {
  return Math.min(hi, Math.max(lo, v));
}

class YamahaTFStrips extends HTMLElement {
  constructor() {
    super();
    this._config = {};
    this._hass = null;
    this._strips = new Map();
    this._built = false;
    this.attachShadow({ mode: "open" });
  }

  static getStubConfig(hass) {
    const levels = Object.keys(hass.states)
      .filter((id) => /^number\.(ch|st)_\d+.*_level$/.test(id))
      .sort();
    return { entities: levels.slice(0, 16) };
  }

  setConfig(config) {
    this._stopMeters();
    this._config = config || {};
    this._built = false;
    this._strips.clear();
    if (this._hass) this._render();
  }

  getCardSize() {
    return 9;
  }

  set hass(hass) {
    this._hass = hass;
    if (!this.isConnected) return;
    if (!this._built) this._render();
    else this._sync();
    this._startMeters();
  }

  /* ---------- setup ---------- */

  _resolveEntities() {
    if (Array.isArray(this._config.entities) && this._config.entities.length) {
      return this._config.entities.filter((e) => typeof e === "string");
    }
    return Object.keys(this._hass.states)
      .filter((id) => /^number\.(ch|st)_\d+.*_level$/.test(id))
      .sort((a, b) => (this._num(a) ?? 999) - (this._num(b) ?? 999) || a.localeCompare(b));
  }

  /** Channel number, or null for entities that are not channels (the master). */
  _num(id) {
    const m = id.match(/(?:ch|st)_(\d+)_/);
    return m ? parseInt(m[1], 10) : null;
  }

  _meta(levelId) {
    const state = this._hass.states[levelId];
    const switchId = levelId.replace(/^number\./, "switch.").replace(/_level$/, "");
    const isStereo = /[._]st_\d+_/.test(levelId);
    let label = (state && state.attributes.friendly_name) || levelId;
    label = label.replace(/^Yamaha TF \([^)]+\)\s*/i, "").replace(/\s*level$/i, "").replace(/^(Ch|ST)\s*\d+\s*/i, "").trim();
    const channel = state?.attributes.channel ?? this._num(levelId);
    return {
      levelId,
      switchId,
      // Master and FX strips have no channel number, so they carry a short badge.
      number: state?.attributes.fx_return ? "FX" : channel !== null ? channel : /fx[_-]?\d+/i.test(levelId) ? "FX" : "M",
      label: label || (isStereo ? "StIn" : "Ch"),
      stereo: isStereo,
    };
  }

  _render() {
    const ids = this._resolveEntities();
    const root = this.shadowRoot;
    root.innerHTML = "";

    const style = document.createElement("style");
    style.textContent = YamahaTFStrips.styles();
    root.appendChild(style);

    const chassis = document.createElement("div");
    chassis.className = "chassis";
    if (this._config.title) {
      const head = document.createElement("div");
      head.className = "head";
      head.textContent = this._config.title;
      chassis.appendChild(head);
    }

    const row = document.createElement("div");
    row.className = "row";
    for (const levelId of ids) row.appendChild(this._buildStrip(this._meta(levelId)));
    chassis.appendChild(row);
    root.appendChild(chassis);

    this._built = true;
    this._sync();
    this._startMeters();
  }

  connectedCallback() {
    if (this._hass) this.hass = this._hass;
  }

  disconnectedCallback() {
    this._stopMeters();
  }

  _stopMeters() {
    const old = this._feed;
    this._feed = null;
    if (old) {
      clearInterval(old.timer);
      old.subscription.then((stop) => stop?.()).catch(() => {});
    }
    for (const node of this.shadowRoot.querySelectorAll(".meter-bank")) node.remove();
  }

  _startMeters() {
    const conn = this._hass?.connection;
    if (this._feed?.conn === conn || !this.isConnected) return;
    this._stopMeters();
    if (!conn?.subscribeMessage || !this._strips.size || this._config.meters === false) return;
    const feed = this._feed = { conn, banks: new Map() };
    feed.subscription = conn.subscribeMessage((event) => {
      if (this._feed !== feed) return;
      for (const [key, values] of Object.entries(event)) {
        const aux = key.endsWith(":aux");
        const id = aux ? key.slice(0, -4) : key;
        const strip = this._strips.get(id);
        if (!strip || (aux && this._config.aux_meters === false)) continue;
        let bank = feed.banks.get(key);
        if (!bank) {
          bank = this._makeBank(strip, values.length, aux);
          feed.banks.set(key, bank);
        }
        bank.last = performance.now();
        bank.el.hidden = false;
        values.forEach((value, i) => {
          const lane = bank.lanes[i];
          lane.style.setProperty("--empty", `${100 * (1 - Math.min(1, value / 127))}%`);
          if (value >= bank.peak) lane.peakUntil = performance.now() + 900;
          lane.classList.toggle("peaking", performance.now() < lane.peakUntil);
          lane.title = `${lane.dataset.name}: ${value} (raw)`;
        });
      }
    }, { type: "yamaha_tf/meters", entities: [...this._strips.keys()] });
    feed.subscription.catch(() => {
      // Older integration or unavailable permission: controls keep working.
      if (this._feed === feed) clearInterval(feed.timer);
    });
    feed.timer = setInterval(() => {
      for (const bank of feed.banks.values()) {
        if (performance.now() - bank.last > 1500) {
          bank.el.hidden = true;
        }
      }
    }, 250);
  }

  _makeBank(strip, count, aux) {
    const el = document.createElement("div");
    const horizontal = strip.horizontal || aux;
    el.className = `meter-bank ${aux ? "aux" : horizontal ? "pair" : "input"}`;
    const lanes = [];
    // Relative warning bands based on Yamaha RCP level encoding. No dB readout.
    const limits = this._config.meter_thresholds;
    const valid = Array.isArray(limits) && limits.length === 2 && limits.every((v,i) =>
      Number.isInteger(v) && v > 0 && v <= 127 && (!i || v > limits[i-1]));
    const [warning, peak] = valid ? limits : [106, 123];
    el.style.setProperty("--warn", `${100 * (warning - 1) / 127}%`);
    el.style.setProperty("--peak", `${100 * (peak - 1) / 127}%`);
    for (let i=0; i<count; i++) {
      const lane = document.createElement("div");
      lane.className = "meter-lane";
      const label = aux ? `${i+1}` : count === 2 ? (i ? "R" : "L") : "";
      lane.dataset.name = aux ? `AUX ${label} post ON` : count === 2 ? `${label} post ON` : "Input before processing";
      if (horizontal) lane.dataset.label = label;
      lane.appendChild(document.createElement("b"));
      el.appendChild(lane);
      lanes.push(lane);
    }
    if (aux) strip.el.closest(".chassis").appendChild(el);
    else if (horizontal) strip.el.querySelector(".hfader").prepend(el);
    else strip.el.querySelector(".faderwrap").appendChild(el);
    return {el, lanes, peak};
  }

  _scaleHtml() {
    const marks = SCALE.map((v) => {
      const db = v === "inf" ? DB_MIN : v;
      const bottom = dbToPos(db) * 100;
      const unity = v === 0;
      const text = v === "inf" ? "\u2212\u221e" : v > 0 ? `+${v}` : `${v}`;
      return `<i class="${unity ? "unity" : ""}" style="bottom:${bottom.toFixed(2)}%">${text}</i>`;
    }).join("");
    return marks;
  }

  _buildStrip(meta) {
    if (this._config.orientation === "horizontal") {
      return this._buildHorizontalStrip(meta);
    }
    const el = document.createElement("div");
    el.className = "strip";
    el.innerHTML = `
      <button class="on" tabindex="0" aria-label="Channel on"><span>ON</span></button>
      <div class="scribble"><span></span></div>
      <div class="chnum">${meta.number}</div>
      <div class="colorbar"></div>
      <div class="faderwrap">
        <div class="scale">${this._scaleHtml()}</div>
        <div class="track" role="slider" tabindex="0" aria-valuemin="${DB_MIN}" aria-valuemax="${DB_MAX}">
          <div class="fill"></div>
          <div class="cap"><span class="groove"></span></div>
        </div>
      </div>
      <div class="readout">&nbsp;</div>
      <div class="chnum foot">${meta.number}</div>
    `;

    el.querySelector(".scribble span").textContent = meta.label;
    const track = el.querySelector(".track");
    const onBtn = el.querySelector(".on");
    const strip = {
      meta,
      el,
      track,
      onBtn,
      cap: el.querySelector(".cap"),
      fill: el.querySelector(".fill"),
      readout: el.querySelector(".readout"),
      colorbar: el.querySelector(".colorbar"),
      dragging: false,
      localDb: null,
      lastSent: 0,
    };
    this._strips.set(meta.levelId, strip);

    onBtn.addEventListener("click", () => this._toggle(strip));
    onBtn.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter" || ev.key === " ") {
        ev.preventDefault();
        this._toggle(strip);
      }
    });

    const move = (ev) => {
      if (!strip.dragging) return;
      const rect = track.getBoundingClientRect();
      const pos = 1 - clamp((ev.clientY - rect.top) / rect.height, 0, 1);
      this._setLocal(strip, posToDb(pos));
      this._sendLevel(strip, false);
    };

    track.addEventListener("pointerdown", (ev) => {
      if (this._unavailable(strip)) return;
      strip.dragging = true;
      track.setPointerCapture(ev.pointerId);
      track.classList.add("active");
      move(ev);
      ev.preventDefault();
    });
    track.addEventListener("pointermove", move);
    const end = (ev) => {
      if (!strip.dragging) return;
      strip.dragging = false;
      track.classList.remove("active");
      try {
        track.releasePointerCapture(ev.pointerId);
      } catch (_) {
        /* already released */
      }
      this._sendLevel(strip, true);
    };
    track.addEventListener("pointerup", end);
    track.addEventListener("pointercancel", end);

    track.addEventListener("keydown", (ev) => {
      if (this._unavailable(strip)) return;
      const current = strip.localDb != null ? strip.localDb : this._db(strip);
      const step = ev.shiftKey ? 5 : 0.5;
      let next = null;
      if (ev.key === "ArrowUp" || ev.key === "ArrowRight") next = current + step;
      if (ev.key === "ArrowDown" || ev.key === "ArrowLeft") next = current - step;
      if (ev.key === "PageUp") next = current + 5;
      if (ev.key === "PageDown") next = current - 5;
      if (ev.key === "Home") next = DB_MAX;
      if (ev.key === "End") next = DB_MIN;
      if (next === null) return;
      ev.preventDefault();
      this._setLocal(strip, clamp(next, DB_MIN, DB_MAX));
      this._sendLevel(strip, true);
    });

    return el;
  }

  /* ---------- state ---------- */

  _stateOf(strip, id) {
    const s = this._hass && this._hass.states[id];
    return s ? s.state : "unavailable";
  }

  _unavailable(strip) {
    return this._stateOf(strip, strip.meta.levelId) === "unavailable";
  }

  _db(strip) {
    const raw = parseFloat(this._stateOf(strip, strip.meta.levelId));
    return Number.isFinite(raw) ? raw : DB_MIN;
  }

  _setLocal(strip, db) {
    strip.localDb = clamp(db, DB_MIN, DB_MAX);
    this._paint(strip);
  }

  _paint(strip) {
    const db = strip.localDb != null ? strip.localDb : this._db(strip);
    const pos = (dbToPos(db) * 100).toFixed(2);
    if (strip.horizontal) {
      strip.cap.style.left = `calc(${pos}% - ${CAP_H / 2}px)`;
      strip.fill.style.width = `${pos}%`;
    } else {
      strip.cap.style.bottom = `calc(${pos}% - ${CAP_H / 2}px)`;
      strip.fill.style.height = `${pos}%`;
    }
    strip.readout.textContent =
      db <= DB_MIN + 0.01 ? "\u2212\u221e" : `${db > 0 ? "+" : ""}${db.toFixed(1)}`;
    strip.track.setAttribute("aria-valuenow", db.toFixed(1));
    strip.track.setAttribute(
      "aria-valuetext",
      db <= DB_MIN + 0.01 ? "minus infinity" : `${db.toFixed(1)} decibels`
    );
  }

  _sync() {
    if (!this._hass) return;
    for (const strip of this._strips.values()) {
      const level = this._stateOf(strip, strip.meta.levelId);
      const on = this._stateOf(strip, strip.meta.switchId);
      const unavailable = level === "unavailable";
      strip.el.classList.toggle("unavailable", unavailable);
      strip.onBtn.classList.toggle("lit", on === "on");
      strip.onBtn.classList.toggle("unknown", on !== "on" && on !== "off");
      strip.onBtn.disabled = unavailable;
      const colour = this._hass.states[strip.meta.levelId]?.attributes?.channel_color;
      strip.colorbar.style.background =
        CHANNEL_COLORS[colour] || CHANNEL_COLORS.Off;
      if (!strip.dragging) {
        strip.localDb = null;
        this._paint(strip);
      }
    }
  }

  /* ---------- actions ---------- */

  _toggle(strip) {
    if (!this._hass || this._unavailable(strip)) return;
    const on = this._stateOf(strip, strip.meta.switchId) === "on";
    this._hass.callService("switch", on ? "turn_off" : "turn_on", {
      entity_id: strip.meta.switchId,
    });
  }


  _sendLevel(strip, force) {
    if (!this._hass || strip.localDb == null) return;
    const now = Date.now();
    if (!force && now - strip.lastSent < 120) return;
    strip.lastSent = now;
    this._hass.callService("number", "set_value", {
      entity_id: strip.meta.levelId,
      value: Math.round(strip.localDb * 10) / 10,
    });
  }

  /** A strip lying on its side: number, label, ON, fader, readout in one row. */
  _buildHorizontalStrip(meta) {
    const ticks = [10, 0, -20, -40, -60, "inf"]
      .map((v) => {
        const db = v === "inf" ? DB_MIN : v;
        const left = (dbToPos(db) * 100).toFixed(2);
        const cls = v === 0 ? "unity" : "";
        const text = v === "inf" ? "\u2212\u221e" : v > 0 ? `+${v}` : `${v}`;
        return `<i class="${cls}" style="left:${left}%">${text}</i>`;
      })
      .join("");

    const el = document.createElement("div");
    el.className = "strip hstrip";
    el.innerHTML = `
      <div class="hnumb">${meta.number}</div>
      <div class="hmeta">
        <div class="scribble hlabel"><span></span></div>
        <div class="colorbar"></div>
      </div>
      <button class="on" tabindex="0" aria-label="Channel on"><span>ON</span></button>
      <div class="hfader">
        <div class="track" role="slider" tabindex="0" aria-valuemin="${DB_MIN}" aria-valuemax="${DB_MAX}">
          <div class="fill"></div>
          <div class="cap"><span class="groove"></span></div>
        </div>
        <div class="hscale">${ticks}</div>
      </div>
      <div class="readout">&nbsp;</div>
    `;

    el.querySelector(".scribble span").textContent = meta.label;
    const track = el.querySelector(".track");
    const onBtn = el.querySelector(".on");
    const strip = {
      meta,
      el,
      track,
      onBtn,
      horizontal: true,
      cap: el.querySelector(".cap"),
      fill: el.querySelector(".fill"),
      readout: el.querySelector(".readout"),
      colorbar: el.querySelector(".colorbar"),
      dragging: false,
      localDb: null,
      lastSent: 0,
    };
    this._strips.set(meta.levelId, strip);

    onBtn.addEventListener("click", () => this._toggle(strip));
    onBtn.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter" || ev.key === " ") {
        ev.preventDefault();
        this._toggle(strip);
      }
    });

    const move = (ev) => {
      if (!strip.dragging) return;
      const rect = track.getBoundingClientRect();
      const pos = clamp((ev.clientX - rect.left) / rect.width, 0, 1);
      this._setLocal(strip, posToDb(pos));
      this._sendLevel(strip, false);
    };

    track.addEventListener("pointerdown", (ev) => {
      if (this._unavailable(strip)) return;
      strip.dragging = true;
      track.setPointerCapture(ev.pointerId);
      track.classList.add("active");
      move(ev);
      ev.preventDefault();
    });
    track.addEventListener("pointermove", move);
    const end = (ev) => {
      if (!strip.dragging) return;
      strip.dragging = false;
      track.classList.remove("active");
      try {
        track.releasePointerCapture(ev.pointerId);
      } catch (_) {
        /* already released */
      }
      this._sendLevel(strip, true);
    };
    track.addEventListener("pointerup", end);
    track.addEventListener("pointercancel", end);

    track.addEventListener("keydown", (ev) => {
      if (this._unavailable(strip)) return;
      const current = strip.localDb != null ? strip.localDb : this._db(strip);
      const step = ev.shiftKey ? 5 : 0.5;
      let next = null;
      if (ev.key === "ArrowUp" || ev.key === "ArrowRight") next = current + step;
      if (ev.key === "ArrowDown" || ev.key === "ArrowLeft") next = current - step;
      if (ev.key === "PageUp") next = current + 5;
      if (ev.key === "PageDown") next = current - 5;
      if (ev.key === "Home") next = DB_MAX;
      if (ev.key === "End") next = DB_MIN;
      if (next === null) return;
      ev.preventDefault();
      this._setLocal(strip, clamp(next, DB_MIN, DB_MAX));
      this._sendLevel(strip, true);
    });

    return el;
  }

  static styles() {
    return `
      :host { display: block; }
      .chassis { container-type:inline-size; }
      @container (max-width: 395px) {
        .faderwrap:has(.meter-bank) .scale { display:none; }
        .row .strip:not(.hstrip) { padding-inline:3px; }
      }
      .meter-bank { pointer-events: auto; }
      .meter-bank[hidden] { display: none !important; }
      .meter-bank.input { position:relative; flex:0 0 4px; margin:0 -3px 0 2px; display:flex; gap:1px; }
      .faderwrap:has(.input) .scale { flex-basis:16px; }
      .meter-lane { position:relative; flex:1; background:#060c0f; border-radius:1px; }
      .meter-lane b { position:absolute; inset:0; transition:clip-path 75ms linear;
        background:linear-gradient(var(--axis,to top),#74fd31 0 var(--warn),#f9e33d var(--warn) var(--peak),#ff3732 var(--peak) 100%);
        clip-path:inset(var(--empty,100%) 0 0); }
      .meter-lane.peaking::after { content:""; position:absolute; inset:0 0 auto; height:5px;
        background:#ff343e; box-shadow:0 0 5px #ff303a; }
      .meter-lane.peaking[data-label]::after { inset:0 0 0 auto; width:5px; height:auto; }
      .meter-bank.pair, .meter-bank.aux { display:grid; gap:3px; margin:0 0 5px 10px; }
      .meter-bank.aux { grid-template-columns:repeat(5,minmax(0,1fr)); gap:8px 22px; margin:9px 4px 1px 18px; }
      .meter-bank.aux::before { content:'AUX  /  POST ON'; grid-column:1/-1; color:#a0adba;
        font:600 10px system-ui; letter-spacing:.12em; margin-left:-14px; }
      .pair .meter-lane, .aux .meter-lane { height:6px; }
      .meter-lane[data-label]::before { content:attr(data-label); position:absolute; right:calc(100% + 4px);
        color:#b8c7d6; font:9px/6px monospace; }
      .meter-lane[data-label] b { --axis:to right; clip-path:inset(0 var(--empty,100%) 0 0); }
      .chassis {
        background: linear-gradient(#15181c, #0b0d10);
        border-radius: 14px;
        padding: 10px 10px 14px;
        box-shadow: inset 0 1px 0 #2a2f36, 0 6px 18px rgba(0,0,0,.35);
      }
      .head {
        color: #9aa4b1; font: 600 11px/1 system-ui, sans-serif;
        letter-spacing: .16em; text-transform: uppercase; padding: 2px 4px 10px;
      }
      .row {
        display: flex; gap: 5px; padding-bottom: 4px;
        justify-content: center; overflow: visible;
      }
      .strip {
        flex: 1 1 0; min-width: 0; max-width: 150px;
        display: flex; flex-direction: column; align-items: center;
        gap: 4px; padding: 6px 4px 8px; border-radius: 8px;
        background: linear-gradient(#1b1f24, #121519);
        border: 1px solid #23282f; transition: border-color .12s, box-shadow .12s;
      }
      .strip.unavailable { opacity: .45; }
      .on {
        width: 100%; padding: 5px 0; border-radius: 5px; cursor: pointer;
        border: 1px solid #2c323a; background: #1d2228; color: #6f7a86;
        font: 700 10px/1 system-ui, sans-serif; letter-spacing: .1em;
        transition: background .12s, color .12s, box-shadow .12s;
      }
      .on.lit {
        background: linear-gradient(#ffb545, #e08b0d);
        border-color: #c97c08; color: #2a1600;
        box-shadow: 0 0 10px rgba(255,170,40,.45);
      }
      .on.unknown { border-style: dashed; }
      .on:disabled { cursor: default; }
      .scribble {
        width: 100%; background: #d6dae0; border-radius: 3px; padding: 3px 2px;
        min-height: 28px; display: flex; align-items: center; justify-content: center;
        box-shadow: inset 0 -1px 0 #aab1ba;
      }
      .scribble span {
        font: 600 9px/1.15 system-ui, sans-serif; color: #10141a; text-align: center;
        overflow: hidden; display: -webkit-box; -webkit-line-clamp: 2;
        -webkit-box-orient: vertical; word-break: break-word;
      }
      .chnum {
        width: 100%; text-align: center; font: 700 10px/1.5 system-ui, sans-serif;
        color: #12161a; background: #b9c0c8; border-radius: 3px; letter-spacing: .04em;
      }
      .chnum.foot { width: 24px; margin-top: 1px; font-size: 9px; opacity: .85; }
      .colorbar {
        width: 100%; height: 5px; border-radius: 2px; background: #2a3037;
        box-shadow: inset 0 0 0 1px rgba(0,0,0,.5);
        transition: background .15s;
      }
      .faderwrap { display: flex; gap: 2px; align-items: stretch; height: 200px; width: 100%; }
      .scale { position: relative; width: 21px; flex: 0 0 21px; }
      .scale i {
        position: absolute; right: 2px; transform: translateY(50%);
        font: 600 7px/1 system-ui, sans-serif; font-style: normal; color: #aab4bf;
        white-space: nowrap; text-shadow: 0 0 3px rgba(0,0,0,.9);
      }
      .scale i.unity { color: #ffffff; font-weight: 700; font-size: 8px; }
      .track {
        position: relative; flex: 1; background: #cdd2d8; border-radius: 4px;
        cursor: ns-resize; touch-action: none; outline: none;
        box-shadow: inset 0 0 0 1px #9aa1a9, inset 0 6px 10px rgba(0,0,0,.18);
      }
      .track:focus-visible { box-shadow: inset 0 0 0 2px #46a1ff; }
      .fill {
        position: absolute; left: 0; right: 0; bottom: 0;
        background: linear-gradient(#3a3f46, #22262b); opacity: .55; border-radius: 4px;
      }
      .cap {
        position: absolute; left: -3px; right: -3px; height: ${CAP_H}px; bottom: 0;
        background: linear-gradient(#4a5058, #1b1f23);
        border: 1px solid #0a0c0e; border-radius: 4px;
        box-shadow: 0 2px 4px rgba(0,0,0,.5), inset 0 1px 0 #6c737c;
        display: flex; align-items: center; justify-content: center; pointer-events: none;
      }
      .groove {
        display: block; width: 70%; height: 4px; border-radius: 2px; background: #0b0d0f;
        box-shadow: inset 0 1px 2px rgba(0,0,0,.9), 0 1px 0 #5a616a;
      }
      .track.active .cap { box-shadow: 0 0 10px rgba(70,161,255,.6), inset 0 1px 0 #7d858f; }
      .readout {
        font: 700 10px/1 ui-monospace, SFMono-Regular, Menlo, monospace;
        color: #cfe3f5; min-height: 11px; letter-spacing: .02em;
      }
      .hstrip {
        flex: 1 1 auto; max-width: none; flex-direction: row; align-items: center;
        gap: 8px; padding: 8px 10px; min-height: 0;
      }
      .hnumb {
        flex: 0 0 auto; min-width: 22px; text-align: center; border-radius: 3px;
        background: #b9c0c8; color: #12161a;
        font: 700 10px/1.7 system-ui, sans-serif; padding: 0 4px;
      }
      .hmeta { flex: 0 0 74px; display: flex; flex-direction: column; gap: 3px; }
      .hstrip .hlabel { min-height: 22px; padding: 2px; }
      .hstrip .hlabel span { font-size: 9px; -webkit-line-clamp: 1; }
      .hstrip .colorbar { height: 4px; }
      .hstrip .on { flex: 0 0 40px; padding: 7px 0; }
      .hfader { flex: 1 1 auto; display: flex; flex-direction: column; gap: 2px; min-width: 0; }
      .hstrip .track { flex: 1 1 auto; height: 24px; width: 100%; cursor: ew-resize; }
      .hstrip .fill { top: 0; bottom: 0; left: 0; width: 0; height: auto; }
      .hstrip .cap {
        top: -3px; bottom: -3px; left: 0; right: auto; width: ${CAP_H}px; height: auto;
      }
      .hstrip .groove { width: 4px; height: 70%; }
      .hscale { position: relative; height: 10px; width: 100%; }
      .hscale i {
        position: absolute; transform: translateX(-50%);
        font: 600 7px/1 system-ui, sans-serif; font-style: normal; color: #aab4bf;
        text-shadow: 0 0 3px rgba(0,0,0,.9);
      }
      .hscale i.unity { color: #ffffff; font-size: 8px; }
      .hstrip .readout {
        flex: 0 0 42px; text-align: right; font-size: 11px;
      }
      @media (max-width: 560px) {
        .faderwrap { height: 175px; }
        .scale, .faderwrap:has(.input) .scale { width: 13px; flex-basis: 13px; }
        .scale i { font-size: 6px; }
        .readout { font-size: 9px; }
      }
    `;
  }
}

customElements.define("yamaha-tf-strips", YamahaTFStrips);

window.customCards = window.customCards || [];
window.customCards.push({
  type: "yamaha-tf-strips",
  name: "Yamaha TF Strips",
  description: "Vertical channel strips laid out like a Yamaha TF console.",
});

/* ------------------------------------------------------------------ *
 * Snapshot modal
 *
 * A host element with no visible size of its own. It draws the snapshot
 * dialog when the integration's dialog flag is raised, which is what the
 * dashboard's Snapshot chip does: a mushroom chip cannot open a modal by
 * itself, so the chip calls a service and this card watches for it.
 * ------------------------------------------------------------------ */

const SLOT_DEFAULTS = {
  speaker: "Speaker",
  worship: "Worship",
  custom_1: "Custom 1",
  custom_2: "Custom 2",
  custom_3: "Custom 3",
};

function fmtAge(seconds) {
  if (seconds == null) return "";
  const s = Math.max(0, Math.floor(seconds));
  if (s < 90) return "just now";
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return h === 1 ? "1 hour ago" : `${h} hours ago`;
  const d = Math.floor(h / 24);
  if (d < 14) return d === 1 ? "1 day ago" : `${d} days ago`;
  const w = Math.floor(d / 7);
  return w === 1 ? "1 week ago" : `${w} weeks ago`;
}

class YamahaTFSnapshots extends HTMLElement {
  constructor() {
    super();
    this._hass = null;
    this._config = {};
    this._editing = null;
    this._busy = null;
    this._lastSig = null;
    this.attachShadow({ mode: "open" });
  }

  setConfig(config) {
    this._config = config || {};
  }

  getCardSize() {
    return 0;
  }

  set hass(hass) {
    this._hass = hass;
    this._update();
  }

  _entityId() {
    if (this._config.entity) return this._config.entity;
    if (!this._hass) return null;
    return (
      Object.keys(this._hass.states).find((id) => {
        const attrs = this._hass.states[id].attributes;
        return attrs && Array.isArray(attrs.slots) && attrs.slot_count;
      }) || null
    );
  }

  _summary() {
    const id = this._entityId();
    return id ? this._hass.states[id].attributes : null;
  }

  _update() {
    if (!this._hass) return;
    const summary = this._summary();
    const sig = JSON.stringify([summary, this._editing, this._busy]);
    if (sig === this._lastSig) return;
    this._lastSig = sig;
    this._render(summary);
  }

  async _call(service, data, label) {
    this._busy = label || service;
    this._update();
    try {
      await this._hass.callService("yamaha_tf", service, data);
    } catch (err) {
      const message = (err && (err.message || err.error || err)) || "failed";
      alert(`${label || service}: ${message}`);
    } finally {
      this._busy = null;
      this._lastSig = null;
      this._update();
    }
  }

  _close() {
    this._hass.callService("yamaha_tf", "snapshot_dialog", { action: "close" });
  }

  _render(summary) {
    const root = this.shadowRoot;
    root.innerHTML = "";

    if (!summary || !summary.dialog) {
      this.style.display = "none";
      return;
    }
    this.style.display = "block";

    const style = document.createElement("style");
    style.textContent = `
      :host { display: block; }
      .overlay {
        position: fixed; inset: 0; z-index: 9999;
        background: rgba(0,0,0,.55); backdrop-filter: blur(2px);
        display: flex; align-items: flex-start; justify-content: center;
        padding: 6vh 16px; overflow-y: auto;
      }
      .dialog {
        width: min(560px, 100%); border-radius: 14px;
        background: linear-gradient(#15181c, #0b0d10);
        border: 1px solid #2a2f36; color: #dfe6ee;
        box-shadow: 0 18px 50px rgba(0,0,0,.6);
        font: 14px/1.4 system-ui, sans-serif;
      }
      header {
        display: flex; align-items: center; justify-content: space-between;
        padding: 14px 16px 8px;
      }
      h2 { margin: 0; font-size: 15px; letter-spacing: .12em; text-transform: uppercase; color: #9aa4b1; }
      .x {
        background: none; border: 0; color: #7d8894; font-size: 22px; cursor: pointer;
        line-height: 1; padding: 0 4px;
      }
      .rows { padding: 4px 10px 8px; display: flex; flex-direction: column; gap: 4px; }
      .row {
        display: grid; grid-template-columns: 1fr auto auto auto; gap: 6px; align-items: center;
        padding: 8px 8px; border-radius: 8px; background: #1b1f24; border: 1px solid #23282f;
      }
      .name { font-weight: 600; color: #e8eef5; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .age { grid-column: 1; font-size: 11px; color: #7d8894; }
      .meta { display: flex; flex-direction: column; min-width: 0; }
      .age.empty { color: #5d6771; font-style: italic; }
      .nameinput {
        width: 100%; box-sizing: border-box; padding: 4px 6px; border-radius: 5px;
        border: 1px solid #3a424c; background: #0f1216; color: #e8eef5; font: 600 13px system-ui;
      }
      button.act {
        border: 1px solid #2f3741; background: #22282f; color: #cfd8e2;
        border-radius: 6px; padding: 6px 10px; font: 600 11px system-ui; cursor: pointer;
        letter-spacing: .04em; white-space: nowrap;
      }
      button.act:hover:not(:disabled) { background: #2b333c; }
      button.act:disabled { opacity: .4; cursor: default; }
      button.act.load { border-color: #2d6ea8; color: #bcd8ff; }
      button.act.save { border-color: #3f6b46; color: #b6e0c0; }
      button.act.edit { padding: 6px 8px; color: #8d97a2; }
      .hint { margin: 2px 18px 4px; font-size: 11px; color: #7d8894; }
      .undo {
        margin: 6px 12px 10px; padding: 8px 10px; border-radius: 8px;
        background: #1b2430; border: 1px solid #2b3a4d; color: #bcd0e4;
        display: flex; align-items: center; justify-content: space-between; gap: 10px;
        font-size: 12px;
      }
      footer { display: flex; justify-content: flex-end; padding: 4px 14px 14px; }
      .busy { margin: 0 18px 10px; font-size: 12px; color: #ffcf7a; }
    `;
    root.appendChild(style);

    const overlay = document.createElement("div");
    overlay.className = "overlay";
    overlay.addEventListener("click", (ev) => {
      if (ev.target === overlay) this._close();
    });

    const dialog = document.createElement("div");
    dialog.className = "dialog";

    const header = document.createElement("header");
    const title = document.createElement("h2");
    title.textContent = "Snapshots";
    const closeX = document.createElement("button");
    closeX.className = "x";
    closeX.textContent = "\u00d7";
    closeX.setAttribute("aria-label", "Close");
    closeX.addEventListener("click", () => this._close());
    header.append(title, closeX);
    dialog.appendChild(header);

    const rows = document.createElement("div");
    rows.className = "rows";

    for (const slot of summary.slots || []) {
      const row = document.createElement("div");
      row.className = "row";

      const meta = document.createElement("div");
      meta.className = "meta";

      if (this._editing === slot.id) {
        const input = document.createElement("input");
        input.className = "nameinput";
        input.value = slot.label;
        input.maxLength = 24;
        input.placeholder = SLOT_DEFAULTS[slot.id] || slot.label;
        input.addEventListener("keydown", (ev) => {
          if (ev.key === "Enter") {
            this._editing = null;
            this._call("snapshot_rename", { slot: slot.id, label: input.value }, "Rename");
          } else if (ev.key === "Escape") {
            this._editing = null;
            this._lastSig = null;
            this._update();
          }
        });
        input.addEventListener("blur", () => {
          if (this._editing === slot.id) {
            this._editing = null;
            this._call("snapshot_rename", { slot: slot.id, label: input.value }, "Rename");
          }
        });
        meta.appendChild(input);
      } else {
        const name = document.createElement("span");
        name.className = "name";
        name.textContent = slot.label;
        meta.appendChild(name);
      }

      const age = document.createElement("span");
      age.className = slot.filled ? "age" : "age empty";
      age.textContent = slot.filled ? `saved ${fmtAge(slot.age_seconds)}` : "empty";
      meta.appendChild(age);

      const edit = document.createElement("button");
      edit.className = "act edit";
      edit.textContent = "\u270e";
      edit.title = "Rename";
      edit.addEventListener("click", () => {
        this._editing = slot.id;
        this._lastSig = null;
        this._update();
      });

      const save = document.createElement("button");
      save.className = "act save";
      save.textContent = "Save";
      save.addEventListener("click", () => {
        if (slot.filled) {
          const ok = confirm(
            `Overwrite "${slot.label}"?\n\nSaved ${fmtAge(slot.age_seconds)}. The previous contents are kept as a backup.`
          );
          if (!ok) return;
        }
        this._call("snapshot_save", { slot: slot.id }, "Save");
      });

      const load = document.createElement("button");
      load.className = "act load";
      load.textContent = "Load";
      load.disabled = !slot.filled;
      load.addEventListener("click", () => {
        this._call("snapshot_load", { slot: slot.id }, `Load "${slot.label}"`);
      });

      row.append(meta, edit, save, load);
      rows.appendChild(row);
    }

    dialog.appendChild(rows);

    const hint = document.createElement("p");
    hint.className = "hint";
    hint.textContent =
      "Save current mix first? Saving here captures the desk before a load replaces it.";
    dialog.appendChild(hint);

    if (this._busy) {
      const busy = document.createElement("p");
      busy.className = "busy";
      busy.textContent = `${this._busy}\u2026`;
      dialog.appendChild(busy);
    }

    if (summary.undo) {
      const undo = document.createElement("div");
      undo.className = "undo";
      const text = document.createElement("span");
      text.textContent = `Undo: ${summary.undo.kind === "undo" ? "undo" : `loaded ${summary.undo.label || "a slot"}`}, ${fmtAge(
        summary.undo.age_seconds
      )}`;
      const btn = document.createElement("button");
      btn.className = "act";
      btn.textContent = "Undo";
      btn.addEventListener("click", () => this._call("undo_apply", {}, "Undo"));
      undo.append(text, btn);
      dialog.appendChild(undo);
    }

    const footer = document.createElement("footer");
    const close = document.createElement("button");
    close.className = "act";
    close.textContent = "Close";
    close.addEventListener("click", () => this._close());
    footer.appendChild(close);
    dialog.appendChild(footer);

    overlay.appendChild(dialog);
    root.appendChild(overlay);
  }
}

customElements.define("yamaha-tf-snapshots", YamahaTFSnapshots);

window.customCards = window.customCards || [];
window.customCards.push({
  type: "yamaha-tf-snapshots",
  name: "Yamaha TF Snapshots",
  description: "Snapshot save and load dialog for the Yamaha TF console.",
});

/* ------------------------------------------------------------------ *
 * AUX map
 *
 * A floor plan where each dot is a mix bus. Tapping a dot selects that bus
 * on select.mix_target, and the dot for the current bus is highlighted.
 * The artwork is fetched from the HACS folder so the drawing can be replaced
 * without touching this file, provided the dots keep their ids.
 * ------------------------------------------------------------------ */

const AUX_MAP_SVG = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 1080 1080">
  <defs>
    <style>
      .cls-1{fill:#ffffff;stroke:#000000;stroke-width:6;stroke-miterlimit:10}
      .cls-2{fill:#ffffff;stroke:#000000;stroke-width:5;stroke-miterlimit:10}
    </style>
  </defs>
  <style>.cls-1{fill:rgba(255,255,255,.05);stroke:#8a949f;vector-effect:non-scaling-stroke}path.cls-2{fill:none;stroke:#8a949f;vector-effect:non-scaling-stroke}circle{fill:#1b1f24;stroke:#8a949f;stroke-width:2.5;cursor:pointer;transition:fill .15s,stroke .15s;vector-effect:non-scaling-stroke}circle:hover{stroke:#cfd8e2}circle.active{fill:#2f7fd0;stroke:#bcd8ff;filter:drop-shadow(0 0 8px rgba(70,161,255,.85))}</style>
  <title>Artboard 1</title>
  <g id="Layer_1" data-name="Layer 1">
    <polygon points="325.003,120.198 882.786,120.198 882.786,856.521 146.463,856.521 146.463,304.355" class="cls-1"/>
    <path d="M146.463 444.628 C146.463 444.628 325.409 441.35 400.789 351.55 C476.169 261.749 480.764 121.509 480.764 121.509" class="cls-2"/>
    <circle id="SR_Back" data-name="SR Back" cx="146.463" cy="304.355" r="24.253" class="cls-2"/>
    <circle id="SL_Back" data-name="SL Back" cx="313.614" cy="120.198" r="24.253" class="cls-2"/>
    <circle id="SL_Front" data-name="SL Front" cx="470.519" cy="206.034" r="24.253" class="cls-2"/>
    <circle id="SR_Front" data-name="SR Front" cx="246.755" cy="433.485" r="24.253" class="cls-2"/>
    <circle id="Main" cx="564.253" cy="547.538" r="24.253" class="cls-2"/>
    <circle id="Live" cx="67.4" cy="55.305" r="24.253" class="cls-2"/>
    <circle id="Lobby" cx="981.137" cy="733.694" r="24.253" class="cls-2"/>
  </g>
</svg>
`;

class YamahaTFAuxMap extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this._hass = null;
    this._config = {};
    this._loaded = false;
    this._loading = false;
  }

  setConfig(config) {
    this._config = config || {};
    this._loaded = false;
    this.shadowRoot.innerHTML = "";
    if (this._hass) this._load();
  }

  getCardSize() {
    return 6;
  }

  set hass(hass) {
    this._hass = hass;
    if (!this._loaded) this._load();
    else this._highlight();
  }

  _entityId() {
    return this._config.entity || "select.mix_target";
  }

  _points() {
    return (
      this._config.points || {
        Live: "Aux 8",
        SL_Front: "Aux 1",
        SR_Front: "Aux 2",
        SL_Back: "Aux 3",
        SR_Back: "Aux 4",
        Main: "Main",
        Lobby: "Aux 9",
      }
    );
  }

  async _load() {
    if (this._loading) return;
    this._loading = true;
    // The drawing is embedded so the card works even though HACS only ships the
    // single JS file. A config `svg` URL still wins, for using real artwork later.
    let markup = AUX_MAP_SVG;
    try {
      if (this._config.svg) {
        const res = await fetch(this._config.svg, { cache: "no-cache" });
        if (res.ok) markup = await res.text();
      }
      this.shadowRoot.innerHTML =
        `<style>:host{display:block} svg{display:block;margin:0 auto;height:auto;` +
        `width:${this._config.max_width || "300px"};max-width:100%} ` +
        `.err{color:#d0403f;font:12px system-ui,sans-serif;padding:8px}</style>` +
        markup;
      this._loaded = true;
      this._bind();
      this._highlight();
    } catch (err) {
      this.shadowRoot.innerHTML = `<div class="err">Map could not load: ${err.message}</div>`;
    } finally {
      this._loading = false;
    }
  }

  _bind() {
    for (const [id, bus] of Object.entries(this._points())) {
      const el = this.shadowRoot.getElementById(id);
      if (!el) continue;
      el.setAttribute("role", "button");
      el.setAttribute("aria-label", bus);
      el.style.cursor = "pointer";
      el.addEventListener("click", () => {
        this._hass.callService("select", "select_option", {
          entity_id: this._entityId(),
          option: bus,
        });
      });
    }
  }

  _highlight() {
    if (!this._loaded || !this._hass) return;
    const state = this._hass.states[this._entityId()];
    const current = state ? state.state : null;
    for (const [id, bus] of Object.entries(this._points())) {
      const el = this.shadowRoot.getElementById(id);
      if (el) el.classList.toggle("active", bus === current);
    }
  }
}

customElements.define("yamaha-tf-auxmap", YamahaTFAuxMap);

window.customCards = window.customCards || [];
window.customCards.push({
  type: "yamaha-tf-auxmap",
  name: "Yamaha TF AUX Map",
  description: "Clickable floor plan for choosing a mix bus.",
});