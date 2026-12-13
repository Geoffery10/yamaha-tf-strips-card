/* Yamaha TF Strips Card
 *
 * Vertical faders with an ON button at the top, styled after a Yamaha TF
 * console: dark chassis, silver fader lane, scribble strip, dB scale with a
 * highlighted unity mark.
 *
 * No build step. One file, one custom element.
 */

const SCALE = [10, 0, -10, -20, -30, -40, -50, -60, -80];
const DB_MIN = -80;
const DB_MAX = 10;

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
    this._config = config || {};
    this._built = false;
    this._strips.clear();
    if (this._hass) this._render();
  }

  getCardSize() {
    return 8;
  }

  set hass(hass) {
    this._hass = hass;
    if (!this.isConnected) return;
    if (!this._built) {
      this._render();
    } else {
      this._sync();
    }
  }

  disconnectedCallback() {
    for (const strip of this._strips.values()) {
      if (strip.raf) cancelAnimationFrame(strip.raf);
    }
  }

  /* ---------- setup ---------- */

  _resolveEntities() {
    if (Array.isArray(this._config.entities) && this._config.entities.length) {
      return this._config.entities.filter((e) => typeof e === "string");
    }
    const states = this._hass.states;
    return Object.keys(states)
      .filter((id) => /^number\.(ch|st)_\d+.*_level$/.test(id))
      .sort((a, b) => this._num(a) - this._num(b) || a.localeCompare(b));
  }

  _num(id) {
    const m = id.match(/_(?:ch|st)_(\d+)_/);
    return m ? parseInt(m[1], 10) : 0;
  }

  _meta(levelId) {
    const state = this._hass.states[levelId];
    const switchId = levelId.replace(/^number\./, "switch.").replace(/_level$/, "");
    const isStereo = /^number\.st_/.test(levelId);
    let label = (state && state.attributes.friendly_name) || levelId;
    label = label.replace(/\s*level$/i, "");
    label = label.replace(/^(Ch|ST)\s*\d+\s*/i, "").trim();
    if (!label) label = isStereo ? "StIn" : "Ch";
    return {
      levelId,
      switchId,
      number: this._num(levelId),
      label,
      prefix: isStereo ? "ST" : "CH",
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

    for (const levelId of ids) {
      row.appendChild(this._buildStrip(this._meta(levelId)));
    }
    chassis.appendChild(row);
    root.appendChild(chassis);

    this._built = true;
    this._sync();
  }

  _buildStrip(meta) {
    const el = document.createElement("div");
    el.className = "strip";
    el.innerHTML = `
      <div class="num">${meta.number}</div>
      <button class="on" tabindex="0" aria-label="Channel on"><span>ON</span></button>
      <div class="scribble"><span>${meta.label}</span></div>
      <div class="faderwrap">
        <div class="scale">
          ${SCALE.map((v) => `<i data-db="${v}" class="${v === 0 ? "unity" : ""}">${v === 0 ? "0" : v === -80 ? "&#8722;&#8734;" : v}</i>`).join("")}
        </div>
        <div class="track" role="slider" tabindex="0" aria-valuemin="${DB_MIN}" aria-valuemax="${DB_MAX}">
          <div class="fill"></div>
          <div class="cap"><span class="groove"></span></div>
        </div>
      </div>
      <div class="readout">&nbsp;</div>
      <div class="type">${meta.prefix}</div>
    `;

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
      dragging: false,
      localDb: null,
      lastSent: 0,
      raf: 0,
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
        /* pointer already released */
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
    const pos = dbToPos(db);
    strip.cap.style.bottom = `calc(${(pos * 100).toFixed(2)}% - 11px)`;
    strip.fill.style.height = `${(pos * 100).toFixed(2)}%`;
    strip.readout.textContent = db <= DB_MIN + 0.01 ? "\u2212\u221e" : `${db > 0 ? "+" : ""}${db.toFixed(1)}`;
    strip.track.setAttribute("aria-valuenow", db.toFixed(1));
    strip.track.setAttribute("aria-valuetext", db <= DB_MIN + 0.01 ? "minus infinity" : `${db.toFixed(1)} decibels`);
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
    const value = Math.round(strip.localDb * 10) / 10;
    this._hass.callService("number", "set_value", {
      entity_id: strip.meta.levelId,
      value,
    });
  }

  static styles() {
    return `
      :host { display: block; }
      .chassis {
        background: linear-gradient(#15181c, #0b0d10);
        border-radius: 14px;
        padding: 10px 10px 14px;
        box-shadow: inset 0 1px 0 #2a2f36, 0 6px 18px rgba(0,0,0,.35);
      }
      .head {
        color: #9aa4b1; font: 600 11px/1 system-ui, sans-serif;
        letter-spacing: .16em; text-transform: uppercase;
        padding: 2px 4px 10px;
      }
      .row {
        display: flex; gap: 6px; overflow-x: auto; padding-bottom: 4px;
        scrollbar-width: thin;
      }
      .strip {
        flex: 0 0 62px; display: flex; flex-direction: column; align-items: center;
        gap: 5px; padding: 6px 4px 8px; border-radius: 8px;
        background: linear-gradient(#1b1f24, #121519);
        border: 1px solid #23282f;
      }
      .strip.unavailable { opacity: .45; }
      .num {
        width: 100%; text-align: center; font: 700 11px/1.6 system-ui, sans-serif;
        color: #12161a; background: #b9c0c8; border-radius: 3px;
        letter-spacing: .04em;
      }
      .on {
        width: 100%; padding: 5px 0; border-radius: 5px; cursor: pointer;
        border: 1px solid #2c323a; background: #1d2228;
        color: #6f7a86; font: 700 10px/1 system-ui, sans-serif; letter-spacing: .1em;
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
        min-height: 30px; display: flex; align-items: center; justify-content: center;
        box-shadow: inset 0 -1px 0 #aab1ba;
      }
      .scribble span {
        font: 600 9px/1.15 system-ui, sans-serif; color: #10141a;
        text-align: center; overflow: hidden; display: -webkit-box;
        -webkit-line-clamp: 2; -webkit-box-orient: vertical; word-break: break-word;
      }
      .faderwrap { display: flex; gap: 2px; align-items: stretch; height: 190px; width: 100%; }
      .scale {
        display: flex; flex-direction: column; justify-content: space-between;
        align-items: flex-end; width: 16px; padding: 0 1px;
      }
      .scale i {
        font: 500 7px/1 system-ui, sans-serif; font-style: normal; color: #5d6771;
      }
      .scale i.unity { color: #c9d3de; font-weight: 700; }
      .track {
        position: relative; flex: 1; background: #cdd2d8; border-radius: 4px;
        cursor: ns-resize; touch-action: none; outline: none;
        box-shadow: inset 0 0 0 1px #9aa1a9, inset 0 6px 10px rgba(0,0,0,.18);
      }
      .track:focus-visible { box-shadow: inset 0 0 0 2px #46a1ff; }
      .fill {
        position: absolute; left: 0; right: 0; bottom: 0;
        background: linear-gradient(#3a3f46, #22262b); opacity: .55;
        border-radius: 4px;
      }
      .cap {
        position: absolute; left: -3px; right: -3px; height: 22px; bottom: 0;
        background: linear-gradient(#4a5058, #1b1f23);
        border: 1px solid #0a0c0e; border-radius: 4px;
        box-shadow: 0 2px 4px rgba(0,0,0,.5), inset 0 1px 0 #6c737c;
        display: flex; align-items: center; justify-content: center;
        pointer-events: none;
      }
      .groove {
        display: block; width: 70%; height: 4px; border-radius: 2px;
        background: #0b0d0f; box-shadow: inset 0 1px 2px rgba(0,0,0,.9), 0 1px 0 #5a616a;
      }
      .track.active .cap { box-shadow: 0 0 10px rgba(70,161,255,.6), inset 0 1px 0 #7d858f; }
      .readout {
        font: 700 10px/1 ui-monospace, SFMono-Regular, Menlo, monospace;
        color: #cfe3f5; min-height: 12px; letter-spacing: .02em;
      }
      .type {
        font: 600 7px/1 system-ui, sans-serif; color: #59636d; letter-spacing: .14em;
      }
      @media (max-width: 420px) {
        .strip { flex-basis: 54px; }
        .faderwrap { height: 160px; }
      }
    `;
  }
}

customElements.define("yamaha-tf-strips", YamahaTFStrips);

window.customCards = window.customCards || [];
window.customCards.push({
  type: "yamaha-tf-strips",
  name: "Yamaha TF Strips",
  description: "Vertical faders with ON buttons, styled after a Yamaha TF console.",
});
