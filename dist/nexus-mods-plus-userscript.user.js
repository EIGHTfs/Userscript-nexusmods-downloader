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
    }
    /* 组件内部给 :host 设了 display 的话，必须补这条，否则 hidden 属性会失效 */
    :host([hidden]) { display: none; }
    /* 同上，作用于 shadow 内部元素：给了 display 的都得靠这条恢复 hidden 语义 */
    [hidden] { display: none !important; }

    #fab {
      width: ${ref("fab-size")};
      height: ${ref("fab-size")};
      padding: 0;
      border-radius: 50%;
      border: 1px solid ${ref("border-strong")};
      background: linear-gradient(150deg, ${ref("bg-raised")}, ${ref("bg-panel")} 70%);
      box-shadow: ${ref("shadow-fab")};
      cursor: pointer;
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
    #fab:active { transform: translateY(0); }
    #fab:focus-visible {
      outline: 2px solid ${ref("accent")};
      outline-offset: 3px;
    }

    /* 图标用内联 svg：跨 shadow 引用不了外部 sprite，内联还能跟 currentColor 走 */
    .glyph {
      width: 20px;
      height: 20px;
      color: ${ref("accent")};
      transition: color 0.18s ease, transform 0.18s ease;
    }
    #fab:hover .glyph { color: ${ref("accent-hover")}; }
    :host([open]) #fab { border-color: ${ref("accent")}; }
    /* 打开时图标收小一点，配合球体高亮表达「已展开」 */
    :host([open]) .glyph { color: ${ref("accent-hover")}; transform: scale(0.86); }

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
      /* 面板自己淡入一下，避免「啪」地出现；keyframes 名在 shadow 内是局部的，不会和页面撞 */
      animation: panel-in 0.14s ease-out;
    }
    #panel[hidden] { display: none; }
    @keyframes panel-in {
      from { opacity: 0; transform: translateY(6px); }
      to { opacity: 1; transform: translateY(0); }
    }

    /* shadow 内的滚动条也得自己管，否则在深色页面上是一条扎眼的白条 */
    #panel::-webkit-scrollbar { width: 8px; }
    #panel::-webkit-scrollbar-thumb {
      background: ${ref("border-strong")};
      border-radius: 4px;
    }
    #panel::-webkit-scrollbar-track { background: transparent; }

    :host([open]) #panel { display: flex; }
  </style>
  <button id="fab" part="fab" type="button" aria-expanded="false" aria-controls="panel" aria-label="打开下载面板">
    <svg class="glyph" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
      <polyline points="7 10 12 15 17 10" />
      <line x1="12" y1="15" x2="12" y2="3" />
    </svg>
  </button>
  <div id="panel" part="panel" role="region" aria-label="下载面板" hidden>
    <slot></slot>
  </div>
`;
	var DockElement = class extends HTMLElement {
		static observedAttributes = ["open"];
		#fab = null;
		#panel = null;
		#lastNotified = null;
		#handleFabClick = () => {
			this.toggle();
		};
		constructor() {
			super();
			const root = this.attachShadow({ mode: "open" });
			root.append(DOCK_TEMPLATE.content.cloneNode(true));
			this.#fab = root.querySelector("button");
			this.#panel = root.querySelector("#panel");
		}
		connectedCallback() {
			this.#fab?.addEventListener("click", this.#handleFabClick);
			this.#sync();
		}
		disconnectedCallback() {
			this.#fab?.removeEventListener("click", this.#handleFabClick);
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
		#sync() {
			const isOpen = this.isOpen;
			if (this.#panel) this.#panel.hidden = !isOpen;
			if (this.#fab) this.#fab.setAttribute("aria-expanded", String(isOpen));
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
	function isNexusModsPage() {
		return location.hostname === "www.nexusmods.com";
	}
	function mountDock() {
		if (!isNexusModsPage()) return;
		if (document.querySelector(tag("dock"))) return;
		const dock = document.createElement(tag("dock"));
		document.body.append(dock);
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
