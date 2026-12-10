// ==UserScript==
// @name            Nexus Mods 下载增强
// @namespace       e8.nexusmods.download
// @version         0.0.1
// @description     Nexus Mods 下载增强：按 mod 归档到「游戏名/Mod名」、断点续传、图片与 aria2 下载。界面用 Web Component + Shadow DOM 隔离，与任何同类脚本都不冲突。
// @description:en  Nexus Mods download enhancements: per-mod folders, resumable downloads, image and aria2 downloads. UI rendered in isolated Web Components, so it never collides with other scripts.
// @license         MIT
// @match           https://www.nexusmods.com/*
// @grant           GM_deleteValue
// @grant           GM_getValue
// @grant           GM_registerMenuCommand
// @grant           GM_setValue
// @grant           GM_xmlhttpRequest
// @run-at          document-start
// ==/UserScript==

(function() {
	"use strict";
	function tag(name) {
		return `nmd-${name}`;
	}
	function storageKey(name) {
		return `nmd.${name}`;
	}
	function eventName(name) {
		return `nmd-${name}`;
	}
	function rootAttr(name) {
		return `data-nmd-${name}`;
	}
	var TOKENS = {
		"bg-base": "#14141a",
		"bg-panel": "#1a1a22",
		"bg-row": "#1e1e27",
		"bg-raised": "#262631",
		"bg-hover": "#2b2b38",
		border: "#2e2e39",
		"border-strong": "#3d3d4b",
		text: "#e9e7e4",
		"text-muted": "#8d8d9a",
		"text-dim": "#6d6d79",
		accent: "#d98b3a",
		"accent-hover": "#e8a350",
		"accent-soft": "rgba(217, 139, 58, 0.16)",
		"on-accent": "#1a1206",
		success: "#52b788",
		warn: "#e5a54b",
		danger: "#e57373",
		"radius-sm": "6px",
		"radius-md": "10px",
		"radius-lg": "14px",
		gap: "8px",
		"gap-sm": "6px",
		"pad": "12px",
		"panel-width": "440px",
		"panel-max-height": "72vh",
		"fab-size": "48px",
		"shadow-panel": "0 18px 44px rgba(0, 0, 0, 0.58)",
		"shadow-fab": "0 6px 18px rgba(0, 0, 0, 0.45)",
		"shadow-fab-hover": "0 10px 26px rgba(0, 0, 0, 0.55)",
		"font-body": "13px/1.5 system-ui, -apple-system, \"Segoe UI\", \"Noto Sans SC\", sans-serif",
		"font-size-sm": "12px",
		"font-size-xs": "11px"
	};
	function cssVarName(name) {
		return `--nmd-${name}`;
	}
	function ref(name) {
		return `var(${cssVarName(name)}, ${TOKENS[name]})`;
	}
	function installTokens() {
		const declarations = Object.keys(TOKENS).map((name) => `${cssVarName(name)}: ${TOKENS[name]};`).join("\n  ");
		const styleElement = document.createElement("style");
		styleElement.textContent = `:root {\n  ${declarations}\n}`;
		document.head.append(styleElement);
	}
	var DOCK_TEMPLATE = document.createElement("template");
	DOCK_TEMPLATE.innerHTML = `
  <style>
    :host {
      position: fixed;
      right: 24px;
      bottom: 24px;
      z-index: 2147483000;
      font: ${ref("font-body")};
      color: ${ref("text")};
      /* 拖动时不要选中页面文字，也不要让浏览器把手势吃掉 */
      user-select: none;
      touch-action: none;
    }
    :host([hidden]) { display: none; }
    [hidden] { display: none !important; }

    #fab {
      position: relative;
      width: ${ref("fab-size")};
      height: ${ref("fab-size")};
      padding: 0;
      border-radius: 50%;
      border: 1px solid ${ref("border-strong")};
      background: linear-gradient(150deg, ${ref("bg-raised")}, ${ref("bg-panel")} 70%);
      box-shadow: ${ref("shadow-fab")};
      cursor: grab;
      display: flex;
      align-items: center;
      justify-content: center;
      transition: transform 0.18s ease, box-shadow 0.18s ease, border-color 0.18s ease;
    }
    #fab:hover {
      transform: translateY(-2px);
      box-shadow: ${ref("shadow-fab-hover")};
      border-color: ${ref("accent")};
    }
    #fab:active { cursor: grabbing; transform: translateY(0); }
    #fab:focus-visible { outline: 2px solid ${ref("accent")}; outline-offset: 3px; }

    .glyph {
      width: 20px;
      height: 20px;
      color: ${ref("accent")};
      transition: color 0.18s ease, transform 0.18s ease;
    }
    #fab:hover .glyph { color: ${ref("accent-hover")}; }
    :host([open]) #fab { border-color: ${ref("accent")}; }
    :host([open]) .glyph { color: ${ref("accent-hover")}; transform: scale(0.86); }

    /* —— 下载态：环形进度 —— */
    .ring {
      position: absolute;
      inset: 2px;
      width: calc(100% - 4px);
      height: calc(100% - 4px);
      transform: rotate(-90deg);
      pointer-events: none;
    }
    .ring-track { stroke: ${ref("bg-raised")}; }
    .ring-bar {
      stroke: ${ref("accent")};
      /* 周长 2πr，r=16 时约 100.5；用 dasharray/dashoffset 表现进度 */
      stroke-dasharray: 100.5;
      stroke-dashoffset: 100.5;
      transition: stroke-dashoffset 0.35s ease;
      stroke-linecap: round;
    }
    .pct {
      position: relative;
      font-size: ${ref("font-size-xs")};
      font-weight: 600;
      font-variant-numeric: tabular-nums;
      color: ${ref("text")};
      pointer-events: none;
    }

    /* 速度挂在小球下方：球内塞不下又不想挤掉百分比 */
    .speed {
      position: absolute;
      left: 50%;
      top: calc(100% + 4px);
      transform: translateX(-50%);
      padding: 1px 6px;
      border-radius: 999px;
      white-space: nowrap;
      font-size: ${ref("font-size-xs")};
      font-variant-numeric: tabular-nums;
      color: ${ref("accent-hover")};
      background: ${ref("bg-panel")};
      border: 1px solid ${ref("border")};
      pointer-events: none;
    }

    #panel {
      position: absolute;
      right: 0;
      bottom: calc(${ref("fab-size")} + 12px);
      width: ${ref("panel-width")};
      max-height: ${ref("panel-max-height")};
      display: flex;
      flex-direction: column;
      overflow: hidden;
      border-radius: ${ref("radius-lg")};
      border: 1px solid ${ref("border-strong")};
      background: ${ref("bg-panel")};
      box-shadow: ${ref("shadow-panel")};
      animation: panel-in 0.14s ease-out;
    }
    #panel[hidden] { display: none; }
    @keyframes panel-in {
      from { opacity: 0; transform: translateY(6px); }
      to { opacity: 1; transform: translateY(0); }
    }

    #panel::-webkit-scrollbar { width: 8px; }
    #panel::-webkit-scrollbar-thumb { background: ${ref("border-strong")}; border-radius: 4px; }
    #panel::-webkit-scrollbar-track { background: transparent; }
  </style>
  <button id="fab" part="fab" type="button" aria-expanded="false" aria-controls="panel" aria-label="打开下载面板">
    <svg class="glyph" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
      <polyline points="7 10 12 15 17 10" />
      <line x1="12" y1="15" x2="12" y2="3" />
    </svg>
    <svg class="ring" viewBox="0 0 36 36" aria-hidden="true" hidden>
      <circle class="ring-track" cx="18" cy="18" r="16" fill="none" stroke-width="2.5" />
      <circle class="ring-bar" cx="18" cy="18" r="16" fill="none" stroke-width="2.5" />
    </svg>
    <span class="pct" hidden></span>
  </button>
  <span class="speed" part="speed" hidden></span>
  <div id="panel" part="panel" role="region" aria-label="下载面板" hidden>
    <slot></slot>
  </div>
`;
	var DRAG_THRESHOLD_PX = 4;
	var RING_CIRCUMFERENCE = 100.5;
	var DockElement = class extends HTMLElement {
		static observedAttributes = [
			"open",
			"mode",
			"percent",
			"speed"
		];
		#fab = null;
		#panel = null;
		#glyph = null;
		#ring = null;
		#ringBar = null;
		#percentText = null;
		#speedText = null;
		#lastNotified = null;
		#suppressClick = false;
		#drag = {
			active: false,
			moved: false,
			pointerId: 0,
			startX: 0,
			startY: 0,
			originLeft: 0,
			originTop: 0
		};
		#handleClick = () => {
			if (this.#suppressClick) {
				this.#suppressClick = false;
				return;
			}
			this.toggle();
		};
		#handlePointerDown = (event) => {
			if (event.button !== 0) return;
			const rect = this.getBoundingClientRect();
			this.#drag = {
				active: true,
				moved: false,
				pointerId: event.pointerId,
				startX: event.clientX,
				startY: event.clientY,
				originLeft: rect.left,
				originTop: rect.top
			};
			this.#fab?.setPointerCapture?.(event.pointerId);
		};
		#handlePointerMove = (event) => {
			if (!this.#drag.active || event.pointerId !== this.#drag.pointerId) return;
			const deltaX = event.clientX - this.#drag.startX;
			const deltaY = event.clientY - this.#drag.startY;
			if (!this.#drag.moved && Math.abs(deltaX) + Math.abs(deltaY) < DRAG_THRESHOLD_PX) return;
			this.#drag.moved = true;
			this.setPosition(this.#drag.originLeft + deltaX, this.#drag.originTop + deltaY);
		};
		#handlePointerUp = (event) => {
			if (!this.#drag.active || event.pointerId !== this.#drag.pointerId) return;
			const moved = this.#drag.moved;
			this.#drag.active = false;
			this.#fab?.releasePointerCapture?.(event.pointerId);
			if (!moved) return;
			this.#suppressClick = true;
			const rect = this.getBoundingClientRect();
			this.dispatchEvent(new CustomEvent(eventName("dock-move"), {
				bubbles: true,
				composed: true,
				detail: {
					left: Math.round(rect.left),
					top: Math.round(rect.top)
				}
			}));
		};
		constructor() {
			super();
			const root = this.attachShadow({ mode: "open" });
			root.append(DOCK_TEMPLATE.content.cloneNode(true));
			this.#fab = root.querySelector("button");
			this.#panel = root.querySelector("#panel");
			this.#glyph = root.querySelector(".glyph");
			this.#ring = root.querySelector(".ring");
			this.#ringBar = root.querySelector(".ring-bar");
			this.#percentText = root.querySelector(".pct");
			this.#speedText = root.querySelector(".speed");
		}
		connectedCallback() {
			this.#fab?.addEventListener("click", this.#handleClick);
			this.#fab?.addEventListener("pointerdown", this.#handlePointerDown);
			this.#fab?.addEventListener("pointermove", this.#handlePointerMove);
			this.#fab?.addEventListener("pointerup", this.#handlePointerUp);
			this.#fab?.addEventListener("pointercancel", this.#handlePointerUp);
			this.#sync();
		}
		disconnectedCallback() {
			this.#fab?.removeEventListener("click", this.#handleClick);
			this.#fab?.removeEventListener("pointerdown", this.#handlePointerDown);
			this.#fab?.removeEventListener("pointermove", this.#handlePointerMove);
			this.#fab?.removeEventListener("pointerup", this.#handlePointerUp);
			this.#fab?.removeEventListener("pointercancel", this.#handlePointerUp);
		}
		attributeChangedCallback() {
			this.#sync();
		}
		get isOpen() {
			return this.hasAttribute("open");
		}
		set isOpen(next) {
			this.toggleAttribute("open", Boolean(next));
		}
		open() {
			this.isOpen = true;
		}
		close() {
			this.isOpen = false;
		}
		toggle() {
			this.isOpen = !this.isOpen;
		}
		setDownloadState(state) {
			this.setAttribute("mode", state.active ? "downloading" : "idle");
			this.setAttribute("percent", String(Math.max(0, Math.min(100, Math.round(state.percent ?? 0)))));
			this.setAttribute("speed", state.active ? state.speedLabel ?? "" : "");
		}
		setPosition(left, top) {
			const size = this.offsetWidth || Number.parseInt(getComputedStyle(this).width, 10) || 0;
			const maxLeft = Math.max(0, window.innerWidth - size);
			const maxTop = Math.max(0, window.innerHeight - size);
			const clampedLeft = Math.min(maxLeft, Math.max(0, Math.round(left)));
			const clampedTop = Math.min(maxTop, Math.max(0, Math.round(top)));
			this.style.left = `${clampedLeft}px`;
			this.style.top = `${clampedTop}px`;
			this.style.right = "auto";
			this.style.bottom = "auto";
		}
		resetPosition() {
			this.style.left = "";
			this.style.top = "";
			this.style.right = "";
			this.style.bottom = "";
		}
		#sync() {
			const isOpen = this.isOpen;
			const downloading = this.getAttribute("mode") === "downloading";
			const percent = Math.max(0, Math.min(100, Number.parseInt(this.getAttribute("percent") ?? "0", 10) || 0));
			const speedLabel = this.getAttribute("speed") ?? "";
			if (this.#panel) this.#panel.hidden = !isOpen;
			if (this.#fab) this.#fab.setAttribute("aria-expanded", String(isOpen));
			if (this.#glyph) this.#glyph.toggleAttribute("hidden", downloading);
			if (this.#ring) this.#ring.toggleAttribute("hidden", !downloading);
			if (this.#percentText) {
				this.#percentText.hidden = !downloading;
				this.#percentText.textContent = `${percent}%`;
			}
			if (this.#speedText) {
				this.#speedText.hidden = !downloading || !speedLabel;
				this.#speedText.textContent = speedLabel;
			}
			if (this.#ringBar) this.#ringBar.style.strokeDashoffset = String(RING_CIRCUMFERENCE * (1 - percent / 100));
			if (this.#fab) this.#fab.setAttribute("aria-label", downloading ? `下载中 ${percent}%${speedLabel ? `，速度 ${speedLabel}` : ""}，点击查看详情` : "打开下载面板");
			if (this.#lastNotified === isOpen) return;
			this.#lastNotified = isOpen;
			this.dispatchEvent(new CustomEvent(eventName("dock-toggle"), {
				bubbles: true,
				composed: true,
				detail: { open: isOpen }
			}));
		}
	};
	if (!customElements.get(tag("dock"))) customElements.define(tag("dock"), DockElement);
	var memory = new Map();
	function hasGm() {
		return typeof GM_getValue === "function" && typeof GM_setValue === "function";
	}
	var gmStore = {
		read: (key) => String(GM_getValue(key, "")),
		write: (key, value) => GM_setValue(key, value),
		remove: (key) => {
			if (typeof GM_deleteValue === "function") GM_deleteValue(key);
			else GM_setValue(key, "");
		}
	};
	var memoryStore = {
		read: (key) => memory.get(key) ?? "",
		write: (key, value) => {
			memory.set(key, value);
		},
		remove: (key) => {
			memory.delete(key);
		}
	};
	function store() {
		return hasGm() ? gmStore : memoryStore;
	}
	function readJson(name, fallback) {
		const raw = store().read(storageKey(name));
		if (!raw) return fallback;
		try {
			return JSON.parse(raw) ?? fallback;
		} catch {
			return fallback;
		}
	}
	function writeJson(name, value) {
		store().write(storageKey(name), JSON.stringify(value));
	}
	var REVEAL_KEYFRAMES = `nmd-defined-reveal`;
	var GUARD_CSS = `
  ${tag("dock")}:not(:defined) {
    visibility: hidden;
    animation: ${REVEAL_KEYFRAMES} 0.2s 2s forwards;
  }
  @keyframes ${REVEAL_KEYFRAMES} {
    to { visibility: visible; }
  }
`;
	function installGuardStyle() {
		const styleElement = document.createElement("style");
		styleElement.textContent = GUARD_CSS;
		document.head.append(styleElement);
	}
	var DOCK_POSITION_KEY = "dock-position";
	var POSITION_SAVE_DELAY_MS = 300;
	function isDockPosition(value) {
		const record = value;
		return !!record && Number.isFinite(record.left) && Number.isFinite(record.top);
	}
	function isNexusModsPage() {
		return location.hostname === "www.nexusmods.com";
	}
	function restoreDockPosition(dock) {
		const saved = readJson(DOCK_POSITION_KEY, null);
		if (isDockPosition(saved)) dock.setPosition(saved.left, saved.top);
	}
	function persistDockPosition() {
		let timer = 0;
		document.addEventListener(eventName("dock-move"), (event) => {
			const detail = event.detail;
			if (!isDockPosition(detail)) return;
			window.clearTimeout(timer);
			timer = window.setTimeout(() => writeJson(DOCK_POSITION_KEY, detail), POSITION_SAVE_DELAY_MS);
		});
	}
	function mountDock() {
		if (!isNexusModsPage()) return;
		if (document.querySelector(tag("dock"))) return;
		const dock = document.createElement(tag("dock"));
		restoreDockPosition(dock);
		document.body.append(dock);
		persistDockPosition();
		document.documentElement.setAttribute(rootAttr("booted"), "1");
	}
	function boot() {
		installTokens();
		installGuardStyle();
		mountDock();
	}
	if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot, { once: true });
	else boot();
})();
