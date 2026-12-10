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
	var DOCK_TEMPLATE = document.createElement("template");
	DOCK_TEMPLATE.innerHTML = `
  <style>
    :host {
      position: fixed;
      right: 24px;
      bottom: 24px;
      z-index: 2147483000;
      font: 13px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif;
      /* 宿主页面主题穿透 shadow 边界，跟随站点色；拿不到就用默认值 */
      color: var(--nmd-text, #e8e6e3);
    }
    /* 组件内部给 :host 设了 display 的话，必须补这条，否则 hidden 属性会失效 */
    :host([hidden]) { display: none; }

    #fab {
      width: 48px;
      height: 48px;
      border-radius: 50%;
      border: 1px solid var(--nmd-border, #3a3a42);
      background: var(--nmd-surface, #1b1b20);
      cursor: pointer;
      display: flex;
      align-items: center;
      justify-content: center;
      box-shadow: 0 6px 20px rgba(0, 0, 0, 0.45);
      transition: transform 0.15s ease, background 0.15s ease;
    }
    #fab:hover { transform: translateY(-1px); }
    #fab:focus-visible { outline: 2px solid var(--nmd-accent, #da8e35); outline-offset: 2px; }
    #fab span {
      width: 18px;
      height: 18px;
      border-radius: 4px;
      background: var(--nmd-accent, #da8e35);
    }

    #panel {
      position: absolute;
      right: 0;
      bottom: 60px;
      width: var(--nmd-panel-width, 360px);
      max-height: var(--nmd-panel-max-height, 70vh);
      overflow: auto;
      border-radius: 12px;
      border: 1px solid var(--nmd-border, #3a3a42);
      background: var(--nmd-surface, #1b1b20);
      box-shadow: 0 12px 32px rgba(0, 0, 0, 0.5);
    }
  </style>
  <button id="fab" part="fab" type="button" aria-expanded="false" aria-controls="panel" aria-label="打开下载面板">
    <span aria-hidden="true"></span>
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
		installGuardStyle();
		mountDock();
	}
	if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot, { once: true });
	else boot();
})();
