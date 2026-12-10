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
	function rootAttr(name) {
		return `data-nmd-${name}`;
	}
	function markBooted() {
		document.documentElement.setAttribute(rootAttr("booted"), "1");
	}
	if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", markBooted, { once: true });
	else markBooted();
})();
