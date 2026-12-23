// ==UserScript==
// @name            Nexus Mods Downloader
// @namespace       https://github.com/EIGHTfs/Userscript-nexusmods-downloader
// @version         0.3.0
// @description     按 mod 建文件夹归档文件与图片，支持 aria2 远程下载、断点续传与已下载标记。
// @description:en  Per-mod folders for files and images, aria2 remote downloads, resumable transfers and downloaded markers for Nexus Mods.
// @license         MIT
// @icon            data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCA2NCA2NCIgd2lkdGg9IjY0IiBoZWlnaHQ9IjY0Ij4KICA8IS0tIOW6leiJsu+8muS4jumdouadv+S4gOiHtOeahOa3seiJsuWchuinkuWdlyAtLT4KICA8cmVjdCB3aWR0aD0iNjQiIGhlaWdodD0iNjQiIHJ4PSIxNSIgZmlsbD0iIzFjMWMyMiIgLz4KICA8cmVjdCB4PSIxIiB5PSIxIiB3aWR0aD0iNjIiIGhlaWdodD0iNjIiIHJ4PSIxNCIgZmlsbD0ibm9uZSIgc3Ryb2tlPSIjZThhMzNkIiBzdHJva2Utb3BhY2l0eT0iMC40NSIgc3Ryb2tlLXdpZHRoPSIyIiAvPgoKICA8IS0tIOS4i+i9veeureWktO+8muiEmuacrOeahOS4u+WKqOS9nCAtLT4KICA8cGF0aCBkPSJNMzIgMTV2MjAiIHN0cm9rZT0iI2U4YTMzZCIgc3Ryb2tlLXdpZHRoPSI1IiBzdHJva2UtbGluZWNhcD0icm91bmQiIC8+CiAgPHBhdGggZD0iTTIxIDI2bDExIDExIDExLTExIiBzdHJva2U9IiNlOGEzM2QiIHN0cm9rZS13aWR0aD0iNSIgc3Ryb2tlLWxpbmVjYXA9InJvdW5kIiBzdHJva2UtbGluZWpvaW49InJvdW5kIiBmaWxsPSJub25lIiAvPgoKICA8IS0tIOW6lemDqOaJmOebmO+8muihqOi+vuOAjOW9kuaho+WIsOebruW9leOAje+8jOiAjOS4jeaYr+WPquS4i+i9veWIsOm7mOiupOS9jee9riAtLT4KICA8cmVjdCB4PSIxNyIgeT0iNDUiIHdpZHRoPSIzMCIgaGVpZ2h0PSI3IiByeD0iMy41IiBmaWxsPSIjZThhMzNkIiBmaWxsLW9wYWNpdHk9IjAuNTUiIC8+Cjwvc3ZnPgo=
// @match           https://www.nexusmods.com/*
// @grant           GM_deleteValue
// @grant           GM_download
// @grant           GM_getValue
// @grant           GM_info
// @grant           GM_registerMenuCommand
// @grant           GM_setValue
// @grant           GM_xmlhttpRequest
// @grant           unsafeWindow
// @run-at          document-start
// ==/UserScript==

(function() {
	"use strict";
	var PREFIX = "nexus-dl";
	function tag(name) {
		return `${PREFIX}-${name}`;
	}
	function storageKey(name) {
		return `${PREFIX}.${name}`;
	}
	function eventName(name) {
		return `${PREFIX}-${name}`;
	}
	function scopedId(name) {
		return `${PREFIX}-${name}`;
	}
	function rootAttr(name) {
		return `data-${PREFIX}-${name}`;
	}
	var BYTE_UNITS = [
		"B",
		"KB",
		"MB",
		"GB",
		"TB"
	];
	function formatBytes(bytes) {
		const value = Number.isFinite(bytes) && bytes > 0 ? bytes : 0;
		if (value < 1024) return `${Math.round(value)}B`;
		let size = value;
		let unitIndex = 0;
		while (size >= 1024 && unitIndex < BYTE_UNITS.length - 1) {
			size /= 1024;
			unitIndex += 1;
		}
		const digits = size >= 100 ? 0 : 1;
		return `${size.toFixed(digits)}${BYTE_UNITS[unitIndex]}`;
	}
	function formatSpeed(bytesPerSecond) {
		if (!Number.isFinite(bytesPerSecond) || bytesPerSecond <= 0) return "0B/s";
		return `${formatBytes(bytesPerSecond)}/s`;
	}
	function percentOf(done, total) {
		if (!Number.isFinite(total) || total <= 0) return 0;
		const ratio = done / total * 100;
		return Math.min(100, Math.max(0, Math.floor(ratio)));
	}
	function progressHue(percent) {
		const value = Math.min(100, Math.max(0, Number(percent) || 0));
		return Math.round(value / 100 * 120);
	}
	function progressGradient(percent) {
		const hue = progressHue(percent);
		return `linear-gradient(90deg, hsl(${hue}, 72%, 46%), hsl(${hue + 18}, 80%, 58%))`;
	}
	function progressColor(percent) {
		return `hsl(${progressHue(percent)}, 72%, 46%)`;
	}
	var DRAG_THRESHOLD = 4;
	var DEFAULT_NO_DRAG = "button, select, input, textarea, option, a";
	function clampToViewport(pos, box) {
		const maxLeft = Math.max(0, window.innerWidth - box.width);
		const maxTop = Math.max(0, window.innerHeight - box.height);
		return {
			left: Math.min(Math.max(0, pos.left), maxLeft),
			top: Math.min(Math.max(0, pos.top), maxTop)
		};
	}
	function createScheduler(write) {
		let pending = null;
		let frame = 0;
		const flush = () => {
			frame = 0;
			if (!pending) return;
			const next = pending;
			pending = null;
			write(next);
		};
		return {
			queue(pos) {
				pending = pos;
				if (!frame) frame = requestAnimationFrame(flush);
			},
			flushNow() {
				if (frame) {
					cancelAnimationFrame(frame);
					flush();
				}
			}
		};
	}
	function createDragSession(ctx) {
		let basePos = null;
		let dragging = false;
		let dragFrom = null;
		function down(event) {
			if (event.pointerType === "mouse" && event.button !== 0) return;
			const current = event.currentTarget;
			const target = event.composedPath?.()[0] ?? event.target;
			if (!(current?.dataset?.dragHandle === "self") && target?.closest?.(ctx.noDragSelector)) return;
			basePos = ctx.basePosOf();
			dragFrom = {
				x: event.clientX,
				y: event.clientY,
				id: event.pointerId,
				active: false,
				axis: ctx.axisOf(current),
				abandoned: false
			};
			try {
				current?.setPointerCapture(event.pointerId);
			} catch {}
		}
		function move(event) {
			if (!dragFrom || event.pointerId !== dragFrom.id || !basePos) return;
			if (dragFrom.abandoned) return;
			const totalDx = event.clientX - dragFrom.x;
			const totalDy = event.clientY - dragFrom.y;
			if (!dragFrom.active) {
				const horizontal = Math.abs(totalDx);
				const vertical = Math.abs(totalDy);
				if (Math.max(horizontal, vertical) < DRAG_THRESHOLD) return;
				if (dragFrom.axis === "horizontal" && horizontal <= vertical) {
					dragFrom.abandoned = true;
					return;
				}
				dragFrom.active = true;
				dragging = true;
				ctx.root.classList.add("is-dragging");
				ctx.onStart?.();
				if (event.cancelable) event.preventDefault();
			}
			ctx.queue({
				left: basePos.left + totalDx,
				top: basePos.top + totalDy
			});
		}
		function end() {
			if (!dragFrom) return;
			const wasActive = dragFrom.active;
			dragFrom = null;
			ctx.root.classList.remove("is-dragging");
			if (!wasActive) {
				dragging = false;
				return;
			}
			ctx.flush();
			dragging = false;
			const left = Number(ctx.root.dataset.dragLeft);
			const top = Number(ctx.root.dataset.dragTop);
			const next = ctx.writeStyle(Number.isFinite(left) && Number.isFinite(top) ? {
				left,
				top
			} : ctx.basePosOf());
			ctx.onEnd?.(next);
		}
		function renderDrag(pos) {
			if (!dragging || !basePos) return null;
			return ctx.writeTransform(pos, basePos);
		}
		return {
			down,
			move,
			end,
			isDragging: () => dragging,
			isTracking: () => dragFrom !== null,
			renderDrag
		};
	}
	function computeOpenDirection(anchor, fabSize) {
		const centerX = anchor.left + fabSize.width / 2;
		const centerY = anchor.top + fabSize.height / 2;
		const openLeft = centerX >= window.innerWidth / 2;
		return `${centerY >= window.innerHeight / 2 ? "up" : "down"}-${openLeft ? "left" : "right"}`;
	}
	function createDraggablePanel(options) {
		const { root } = options;
		const noDragSelector = options.noDragSelector ?? DEFAULT_NO_DRAG;
		const specs = options.handles.filter((item) => Boolean(item)).map((item) => "element" in item ? item : { element: item });
		function clamp(pos, form) {
			if (options.clamp) return options.clamp(pos, form);
			return clampToViewport(pos, options.sizeOf(form));
		}
		function writeStyle(pos, form = options.form()) {
			const next = clamp(pos, form);
			root.style.transform = "";
			root.style.left = `${Math.round(next.left)}px`;
			root.style.top = `${Math.round(next.top)}px`;
			root.style.right = "auto";
			root.style.bottom = "auto";
			rememberPos(next);
			return next;
		}
		function rememberPos(pos) {
			root.dataset.dragLeft = String(Math.round(pos.left));
			root.dataset.dragTop = String(Math.round(pos.top));
		}
		function currentPos() {
			const rect = root.getBoundingClientRect();
			return {
				left: rect.left,
				top: rect.top
			};
		}
		function writeTransform(pos, basePos) {
			const next = clamp(pos, options.form());
			const dx = next.left - basePos.left;
			const dy = next.top - basePos.top;
			root.style.transform = `translate3d(${Math.round(dx)}px, ${Math.round(dy)}px, 0)`;
			rememberPos(next);
			return next;
		}
		const session = createDragSession({
			root,
			noDragSelector,
			clamp,
			basePosOf: currentPos,
			writeStyle,
			writeTransform,
			queue: (pos) => scheduler.queue(pos),
			flush: () => scheduler.flushNow(),
			axisOf: (current) => current?.dataset?.dragAxis === "horizontal" ? "horizontal" : "free",
			onStart: options.onDragStart,
			onEnd: (pos) => {
				options.writePosition(pos);
				options.onDragEnd?.(pos);
			}
		});
		const scheduler = createScheduler((pos) => {
			const next = session.renderDrag(pos);
			if (next) {
				options.onDragMove?.(next);
				return;
			}
			writeStyle(pos);
		});
		for (const spec of specs) {
			if (spec.axis) spec.element.dataset.dragAxis = spec.axis;
			spec.element.addEventListener("pointerdown", session.down);
			spec.element.addEventListener("pointermove", session.move);
			spec.element.addEventListener("pointerup", session.end);
			spec.element.addEventListener("pointercancel", session.end);
		}
		function clampIntoView() {
			if (root.hidden || session.isTracking()) return null;
			return writeStyle(currentPos());
		}
		const onResize = () => {
			clampIntoView();
		};
		window.addEventListener("resize", onResize);
		window.addEventListener("orientationchange", onResize);
		return {
			restore: () => placeForForm(options.form()),
			placeForForm,
			clampIntoView,
			openDirection: () => String(root.dataset.openDir || "up-left"),
			dispose() {
				for (const spec of specs) {
					spec.element.removeEventListener("pointerdown", session.down);
					spec.element.removeEventListener("pointermove", session.move);
					spec.element.removeEventListener("pointerup", session.end);
					spec.element.removeEventListener("pointercancel", session.end);
				}
				window.removeEventListener("resize", onResize);
				window.removeEventListener("orientationchange", onResize);
				scheduler.flushNow();
			}
		};
		function placeForForm(form) {
			const anchor = options.readPosition() ?? currentPos();
			root.dataset.openDir = computeOpenDirection(anchor, options.sizeOf("collapsed"));
			return writeStyle(anchor, form);
		}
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
		"panel-max-height": "calc(100vh - 24px)",
		"fab-size": "64px",
		"role-member-fg": "#d8d8dd",
		"role-member-border": "rgba(255, 255, 255, 0.28)",
		"role-member-bg": "rgba(255, 255, 255, 0.06)",
		"role-supporter-fg": "#4db6ac",
		"role-supporter-border": "rgba(77, 182, 172, 0.5)",
		"role-supporter-bg": "rgba(77, 182, 172, 0.12)",
		"role-premium-fg": "#a78bfa",
		"role-premium-border": "rgba(167, 139, 250, 0.5)",
		"role-premium-bg": "rgba(167, 139, 250, 0.14)",
		"role-author-fg": "#60a5fa",
		"role-author-border": "rgba(96, 165, 250, 0.5)",
		"role-author-bg": "rgba(96, 165, 250, 0.12)",
		"row-height": `89px`,
		"list-min-height": `178px`,
		"list-max-height": `445px`,
		"list-max-height-landscape": `267px`,
		"shadow-panel": "0 18px 44px rgba(0, 0, 0, 0.58)",
		"shadow-fab": "0 6px 18px rgba(0, 0, 0, 0.45)",
		"shadow-fab-hover": "0 10px 26px rgba(0, 0, 0, 0.55)",
		"font-body": "13px/1.5 system-ui, -apple-system, \"Segoe UI\", \"Noto Sans SC\", sans-serif",
		"font-size-sm": "12px",
		"font-size-xs": "11px"
	};
	function cssVarName(name) {
		return `--${PREFIX}-${name}`;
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
    :host(.is-dragging) { cursor: grabbing; }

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
      stroke-dasharray: 100.5;
      stroke-dashoffset: 100.5;
      transition: stroke-dashoffset 0.35s ease;
      stroke-linecap: round;
    }
    /*
     * 下载中只在球中央显示速度。
     *
     * 百分比不再用文字表达：环形弧长本身就能看出大概进度，
     * 两行字挤在 64px 的球里反而都看不清。百分比仍写进 aria-label，读屏能听到。
     */
    .speed {
      position: absolute;
      inset: 0;
      display: flex;
      align-items: center;
      justify-content: center;
      white-space: nowrap;
      font-size: ${ref("font-size-sm")};
      font-weight: 600;
      font-variant-numeric: tabular-nums;
      color: ${ref("accent-hover")};
      pointer-events: none;
    }
    .speed[hidden] { display: none; }

    /* —— 面板 —— */
    #panel {
      /*
       * 相对 dock 定位（不是 fixed）。
       *
       * 用 fixed 会踩一个坑：dock 拖动时带 transform，它立刻成为 fixed 元素的 containing block，
       * 面板的 left/top 会从「视口坐标」被当成「相对 dock 坐标」→ 拖起来的瞬间位置突变。
       * 改成 absolute 后，面板天然跟着 dock 走，拖动过程不需要任何额外换算。
       */
      position: absolute;
      /* 宽度取「设计宽度」与「视口减边距」的较小值：
         固定 440px 在窄屏（如 420px）上会直接溢出左边界 */
      width: min(${ref("panel-width")}, calc(100vw - 24px));
      /* 让 max-height 把边框算进去，否则实际高度会比上限多出 2px 顶出屏幕 */
      box-sizing: border-box;
      /* 上限 = 可见高度 −（球高 + 球与面板间距 + 底部边距）。
         面板贴着球向上长，这三段都要扣掉，否则顶部会顶出屏幕；
         同时这个上限要大于「固定区 + 保底两行」，列表才不会被压没。 */
      max-height: calc(100vh - ${ref("fab-size")} - 36px);
      max-height: calc(100dvh - ${ref("fab-size")} - 36px);
      display: flex;
      flex-direction: column;
      overflow: hidden;
      border-radius: ${ref("radius-lg")};
      border: 1px solid ${ref("border-strong")};
      background: ${ref("bg-panel")};
      box-shadow: ${ref("shadow-panel")};
      /* 弹出用 transform + opacity：只走合成层，不触发整页重排 */
      opacity: 0;
      transform: translate3d(0, 6px, 0) scale(0.985);
      transform-origin: bottom right;
      transition: opacity 160ms ease, transform 160ms ease;
    }
    :host([open]) #panel {
      opacity: 1;
      transform: translate3d(0, 0, 0) scale(1);
    }
    /* 拖动中必须关掉过渡：面板每帧都要跟着球走，
       若还走 160ms 过渡就会一直落后于手，看起来像「鬼畜乱飘」 */
    :host(.is-dragging) #panel {
      transition: none;
    }
    #panel[hidden] { display: none; }

    /* 展开方向：由 draggable-panel 按「球相对视口中心」写入 data-open-dir，
       面板永远朝中心长，从任何位置展开都放得下 */

    #panel::-webkit-scrollbar { width: 8px; }
    #panel::-webkit-scrollbar-thumb { background: ${ref("border-strong")}; border-radius: 4px; }
    #panel::-webkit-scrollbar-track { background: transparent; }
  </style>
  <button id="fab" part="fab" type="button" data-drag-handle="self" aria-expanded="false" aria-controls="panel" aria-label="打开下载面板">
    <svg class="glyph" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
      <polyline points="7 10 12 15 17 10" />
      <line x1="12" y1="15" x2="12" y2="3" />
    </svg>
    <svg class="ring" viewBox="0 0 36 36" aria-hidden="true" hidden>
      <circle class="ring-track" cx="18" cy="18" r="16" fill="none" stroke-width="2.5" />
      <circle class="ring-bar" cx="18" cy="18" r="16" fill="none" stroke-width="2.5" />
    </svg>
    <span class="speed" part="speed" hidden></span>
  </button>
  <div id="panel" part="panel" role="region" aria-label="下载面板" hidden>
    <slot></slot>
  </div>
`;
	var RING_CIRCUMFERENCE = 100.5;
	var FALLBACK_PANEL_WIDTH = 440;
	var FALLBACK_PANEL_HEIGHT = 320;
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
		#speedText = null;
		#lastNotified = null;
		#dragger = null;
		#currentPos = null;
		#placePanel() {
			const shell = this.#panel;
			const fab = this.#fab;
			if (!shell || !fab || shell.hidden) return;
			const dockRect = this.getBoundingClientRect();
			const fabRect = fab.getBoundingClientRect();
			const width = shell.offsetWidth;
			const height = shell.offsetHeight;
			const margin = 12;
			const gap = 12;
			const idealLeft = fabRect.right - width;
			const viewLeft = Math.min(Math.max(margin, idealLeft), Math.max(margin, window.innerWidth - width - margin));
			const openDown = fabRect.top < window.innerHeight / 2;
			const idealTop = openDown ? fabRect.bottom + gap : fabRect.top - gap - height;
			const viewTop = Math.min(Math.max(margin, idealTop), Math.max(margin, window.innerHeight - height - margin));
			shell.style.left = `${Math.round(viewLeft - dockRect.left)}px`;
			shell.style.top = `${Math.round(viewTop - dockRect.top)}px`;
			shell.dataset.openDir = openDown ? "down" : "up";
		}
		#handleResize = () => {
			this.#placePanel();
		};
		#lastDragEndAt = 0;
		#handleDragEnd = () => {
			this.#lastDragEndAt = Date.now();
			if (this.#panel) this.#panel.style.transform = "";
			this.#placePanel();
		};
		#handleOutsidePointerDown = (event) => {
			if (!this.isOpen) return;
			if ((typeof event.composedPath === "function" ? event.composedPath() : []).includes(this)) return;
			this.close();
		};
		#handleClick = () => {
			if (Date.now() - this.#lastDragEndAt < 300) return;
			this.toggle();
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
			this.#speedText = root.querySelector(".speed");
		}
		connectedCallback() {
			this.#fab?.addEventListener("click", this.#handleClick);
			this.#dragger = createDraggablePanel({
				root: this,
				handles: [this.#fab ? {
					element: this.#fab,
					axis: "free"
				} : null, this.#panel ? {
					element: this.#panel,
					axis: "horizontal"
				} : null],
				sizeOf: (form) => this.#boxOf(form),
				form: () => this.isOpen ? "expanded" : "collapsed",
				readPosition: () => this.#currentPos,
				writePosition: (pos) => {
					this.#currentPos = pos;
					this.dispatchEvent(new CustomEvent(eventName("dock-move"), {
						bubbles: true,
						composed: true,
						detail: pos
					}));
				},
				clamp: (pos) => this.#clamp(pos),
				onDragEnd: () => this.#handleDragEnd()
			});
			this.#dragger.restore();
			document.addEventListener("pointerdown", this.#handleOutsidePointerDown, true);
			window.addEventListener("resize", this.#handleResize);
			this.#sync();
		}
		disconnectedCallback() {
			this.#fab?.removeEventListener("click", this.#handleClick);
			document.removeEventListener("pointerdown", this.#handleOutsidePointerDown, true);
			window.removeEventListener("resize", this.#handleResize);
			this.#dragger?.dispose();
			this.#dragger = null;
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
			this.#currentPos = {
				left,
				top
			};
			this.#dragger?.restore();
		}
		resetPosition() {
			this.#currentPos = null;
			this.style.left = "";
			this.style.top = "";
			this.style.right = "";
			this.style.bottom = "";
			this.#dragger?.restore();
		}
		#boxOf(form) {
			const fabSize = this.#fab?.offsetWidth || 64;
			if (form === "collapsed") return {
				width: fabSize,
				height: fabSize
			};
			return {
				width: this.#panel?.offsetWidth || FALLBACK_PANEL_WIDTH,
				height: this.#panel?.offsetHeight || FALLBACK_PANEL_HEIGHT
			};
		}
		#clamp(pos) {
			return clampToViewport(pos, this.#boxOf("collapsed"));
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
			if (this.#speedText) {
				this.#speedText.hidden = !downloading || !speedLabel;
				this.#speedText.textContent = speedLabel;
			}
			if (this.#ringBar) {
				this.#ringBar.style.strokeDashoffset = String(RING_CIRCUMFERENCE * (1 - percent / 100));
				this.#ringBar.style.stroke = progressColor(percent);
			}
			if (this.#fab) this.#fab.setAttribute("aria-label", downloading ? `下载中 ${percent}%${speedLabel ? `，速度 ${speedLabel}` : ""}，点击查看详情` : "打开下载面板");
			if (this.#lastNotified === isOpen) return;
			this.#lastNotified = isOpen;
			this.#dragger?.placeForForm(isOpen ? "expanded" : "collapsed");
			this.#placePanel();
			this.dispatchEvent(new CustomEvent(eventName("dock-toggle"), {
				bubbles: true,
				composed: true,
				detail: { open: isOpen }
			}));
		}
	};
	if (!customElements.get(tag("dock"))) customElements.define(tag("dock"), DockElement);
	var TOKEN_PREFIX = "token:";
	var nextRequestId = 1;
	var RPC_TIMEOUT_MS = 15e3;
	function buildRequestBody(method, params, token) {
		const finalParams = token ? [`${TOKEN_PREFIX}${token}`, ...params] : params;
		const requestId = String(nextRequestId);
		nextRequestId += 1;
		return JSON.stringify({
			jsonrpc: "2.0",
			id: requestId,
			method,
			params: finalParams
		});
	}
	function parseRpcResponse(raw) {
		const text = String(raw ?? "").trim();
		if (!text) throw new Error("aria2 返回了空响应");
		let envelope;
		try {
			envelope = JSON.parse(text);
		} catch {
			throw new Error("aria2 返回的不是 JSON（地址填错？端口上是别的服务？）");
		}
		if (envelope.error) {
			const code = envelope.error.code ?? 0;
			const message = envelope.error.message ?? "未知错误";
			throw new Error(`aria2 拒绝请求（${code}）：${message}`);
		}
		return envelope.result;
	}
	async function callRpc(post, config, method, params = []) {
		if (!config.url) throw new Error("未配置 aria2 地址");
		const body = buildRequestBody(method, params, config.token);
		return parseRpcResponse(await post(config.url, body));
	}
	function createGmPost() {
		return (url, body) => new Promise((resolve, reject) => {
			GM_xmlhttpRequest({
				method: "POST",
				url,
				data: body,
				headers: { "Content-Type": "application/json" },
				timeout: RPC_TIMEOUT_MS,
				onload: (response) => {
					if (response.status >= 200 && response.status < 300) resolve(response.responseText);
					else reject(new Error(`aria2 连接失败：HTTP ${response.status}`));
				},
				onerror: () => reject(new Error("连不上 aria2（地址或端口不对？）")),
				ontimeout: () => reject(new Error("aria2 请求超时"))
			});
		});
	}
	function fileNameFromUrl(url) {
		try {
			const segments = new URL(url).pathname.split("/").filter(Boolean);
			const last = segments[segments.length - 1] ?? "";
			return decodeURIComponent(last);
		} catch {
			return "";
		}
	}
	function parseNexusCdnUrl(url) {
		const raw = String(url ?? "");
		const matched = /nexus-cdn\.com\/(\d+)\/(\d+)\//i.exec(raw);
		if (!matched) return null;
		return {
			gameId: matched[1],
			modId: matched[2],
			fileName: fileNameFromUrl(raw)
		};
	}
	function parseNexusFileNameVersion(fileName, modId) {
		const withoutExt = String(fileName ?? "").replace(/\.[a-z0-9]{1,8}$/i, "");
		const digitsModId = String(modId ?? "").replace(/\D/g, "");
		const anchor = digitsModId ? `-(${digitsModId})-` : "-(\\d+)-";
		const matched = new RegExp(`^(.*?)${anchor}(\\d+(?:-\\d+)*)-(\\d{9,})$`).exec(withoutExt);
		if (!matched) return null;
		return {
			name: matched[1],
			version: matched[3].split("-").join(".")
		};
	}
	function parseCdnNameWithModId(fileName, modId) {
		const withoutExt = String(fileName ?? "").replace(/\.[a-z0-9]{1,8}$/i, "");
		const id = String(modId ?? "").replace(/\D/g, "");
		if (!id) return null;
		const matched = new RegExp(`^(.*?)-${id}-(\\d+)-([\\d.-]+)-(\\d{9,})$`).exec(withoutExt);
		if (!matched) return null;
		return {
			name: matched[1],
			fileId: matched[2],
			version: matched[3].split("-").join(".")
		};
	}
	function normalizeFileName(raw) {
		return String(raw ?? "").replace(/\s+/g, " ").trim().toLowerCase();
	}
	function extensionOf(value) {
		const leaf = String(value ?? "").split(/[?#]/)[0].split("/").pop() ?? "";
		const matched = /\.([A-Za-z0-9]{1,8})$/.exec(leaf);
		return matched ? `.${matched[1].toLowerCase()}` : "";
	}
	var TASK_KEYS = [
		"gid",
		"status",
		"files",
		"completedLength",
		"totalLength",
		"downloadSpeed",
		"errorCode",
		"errorMessage"
	];
	var STATUS_KEYS = [
		"gid",
		"status",
		"completedLength",
		"totalLength",
		"downloadSpeed",
		"errorCode",
		"errorMessage"
	];
	var STOPPED_KEYS = [
		"gid",
		"status",
		"files"
	];
	function toNumber$1(value) {
		const parsed = typeof value === "number" ? value : Number.parseInt(String(value ?? ""), 10);
		return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
	}
	function parseTask(raw) {
		const record = raw;
		if (!record || typeof record.gid !== "string") return null;
		const files = (Array.isArray(record.files) ? record.files : []).map((entry) => {
			const file = entry ?? {};
			const firstUri = (Array.isArray(file.uris) ? file.uris : [])[0] ?? {};
			return {
				path: String(file.path ?? ""),
				uri: String(firstUri.uri ?? ""),
				length: file.length === void 0 ? void 0 : String(file.length)
			};
		});
		return {
			gid: record.gid,
			status: String(record.status ?? ""),
			completedLength: toNumber$1(record.completedLength),
			totalLength: toNumber$1(record.totalLength),
			downloadSpeed: toNumber$1(record.downloadSpeed),
			files,
			errorCode: record.errorCode === void 0 ? void 0 : String(record.errorCode),
			errorMessage: record.errorMessage === void 0 ? void 0 : String(record.errorMessage)
		};
	}
	function normalizeOut(out) {
		const name = String(out ?? "").trim();
		if (!name) return void 0;
		return /\.[A-Za-z0-9]{1,8}$/.test(name) ? name : void 0;
	}
	function isAbsolutePath(input) {
		const path = String(input ?? "").trim();
		if (!path) return false;
		return path.startsWith("/") || /^[A-Za-z]:[\\/]/.test(path);
	}
	function buildSendOptions(options) {
		const aria2Options = {};
		const dir = String(options.dir ?? "").trim();
		if (dir && isAbsolutePath(dir)) aria2Options.dir = dir.replace(/\/+$/, "");
		const out = normalizeOut(options.out);
		if (out) aria2Options.out = out;
		const connections = Number(options.connections);
		if (Number.isFinite(connections) && connections >= 1) {
			const value = String(Math.trunc(connections));
			aria2Options.split = value;
			aria2Options["max-connection-per-server"] = value;
		}
		return aria2Options;
	}
	async function addUri(post, config, options) {
		if (!options.url) throw new Error("没有可下载的地址");
		const result = await callRpc(post, config, "aria2.addUri", [[options.url], buildSendOptions(options)]);
		const gid = typeof result === "string" ? result : "";
		if (!gid) throw new Error("aria2 没有返回任务 id");
		return gid;
	}
	function isGidMissing(error) {
		const message = error?.message ?? "";
		return /not\s*found/i.test(message);
	}
	async function tellStatus(post, config, gid, keys = STATUS_KEYS) {
		try {
			const parsed = parseTask(await callRpc(post, config, "aria2.tellStatus", [gid, keys]));
			if (!parsed) throw new Error(`aria2 返回的任务数据无法解析（请求字段：${keys.join(",")}）`);
			return parsed;
		} catch (error) {
			if (isGidMissing(error)) return null;
			throw error;
		}
	}
	async function listActive(post, config) {
		const result = await callRpc(post, config, "aria2.tellActive", [TASK_KEYS]);
		return (Array.isArray(result) ? result : []).map(parseTask).filter((task) => task !== null);
	}
	async function listWaiting(post, config, limit = 100) {
		const result = await callRpc(post, config, "aria2.tellWaiting", [
			0,
			limit,
			TASK_KEYS
		]);
		return (Array.isArray(result) ? result : []).map(parseTask).filter((task) => task !== null);
	}
	async function removeTask(post, config, gid) {
		await callRpc(post, config, "aria2.remove", [gid]);
	}
	async function pauseTask(post, config, gid) {
		await callRpc(post, config, "aria2.pause", [gid]);
	}
	async function unpauseTask(post, config, gid) {
		await callRpc(post, config, "aria2.unpause", [gid]);
	}
	async function ping(post, config) {
		const result = await callRpc(post, config, "aria2.getVersion");
		return String(result?.version ?? "unknown");
	}
	async function getGlobalStat(post, config) {
		const raw = await callRpc(post, config, "aria2.getGlobalStat", []) ?? {};
		const toNumber = (value) => {
			const parsed = Number.parseInt(String(value ?? "0"), 10);
			return Number.isFinite(parsed) ? parsed : 0;
		};
		return {
			numStopped: toNumber(raw.numStopped),
			numActive: toNumber(raw.numActive),
			numWaiting: toNumber(raw.numWaiting)
		};
	}
	async function listStoppedRange(post, config, start, limit) {
		const result = await callRpc(post, config, "aria2.tellStopped", [
			Math.max(0, Math.trunc(start) || 0),
			Math.max(1, Math.trunc(limit) || 1),
			STOPPED_KEYS
		]);
		return (Array.isArray(result) ? result : []).map(parseTask).filter((task) => task !== null);
	}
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
	var DEFAULT_SETTINGS = {
		archiveRoot: "",
		autoArchive: true,
		aria2Url: "",
		aria2Token: "",
		aria2Connections: 8,
		imageBatchLimit: 20,
		imageCollectLimit: 0,
		imageFolder: true,
		collectionGapSeconds: 5
	};
	var SETTINGS_KEY = "settings";
	function loadSettings() {
		const stored = readJson(SETTINGS_KEY, {});
		return {
			...DEFAULT_SETTINGS,
			...stored
		};
	}
	function saveSettings(patch) {
		const next = {
			...loadSettings(),
			...patch
		};
		writeJson(SETTINGS_KEY, next);
		return next;
	}
	function normalizeInteger(value, fallback, min, max) {
		const parsed = typeof value === "number" ? value : Number.parseInt(String(value ?? ""), 10);
		if (!Number.isFinite(parsed)) return fallback;
		return Math.min(max, Math.max(min, Math.trunc(parsed)));
	}
	function aria2Connections() {
		return normalizeInteger(loadSettings().aria2Connections, DEFAULT_SETTINGS.aria2Connections, 1, 16);
	}
	function imageBatchLimit() {
		return normalizeInteger(loadSettings().imageBatchLimit, DEFAULT_SETTINGS.imageBatchLimit, 1, 50);
	}
	function imageCollectLimit() {
		return normalizeInteger(loadSettings().imageCollectLimit, DEFAULT_SETTINGS.imageCollectLimit, 0, 50);
	}
	function collectionGapMs() {
		return normalizeInteger(loadSettings().collectionGapSeconds, DEFAULT_SETTINGS.collectionGapSeconds, 1, 60) * 1e3;
	}
	var SETTINGS_TEMPLATE = document.createElement("template");
	SETTINGS_TEMPLATE.innerHTML = `
  <style>
    :host {
      display: flex;
      flex-direction: column;
      min-height: 0;
      font: ${ref("font-body")};
      color: ${ref("text")};
      background: ${ref("bg-panel")};
    }
    :host([hidden]) { display: none; }
    [hidden] { display: none !important; }

    .head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: ${ref("gap")};
      padding: 12px ${ref("pad")};
      border-bottom: 1px solid ${ref("border")};
      background: linear-gradient(180deg, ${ref("bg-raised")}, ${ref("bg-panel")});
    }
    .title {
      font-size: ${ref("font-size-sm")};
      font-weight: 600;
      letter-spacing: 0.02em;
    }
    .close {
      padding: 3px 10px;
      border-radius: ${ref("radius-sm")};
      border: 1px solid ${ref("border-strong")};
      background: transparent;
      color: ${ref("text-muted")};
      font: inherit;
      font-size: ${ref("font-size-xs")};
      cursor: pointer;
    }
    .close:hover { color: ${ref("text")}; border-color: ${ref("accent")}; }

    form {
      flex: 1;
      min-height: 0;
      overflow: auto;
      padding: ${ref("pad")};
      display: flex;
      flex-direction: column;
      gap: 16px;
    }
    form::-webkit-scrollbar { width: 8px; }
    form::-webkit-scrollbar-thumb { background: ${ref("border-strong")}; border-radius: 999px; }

    /* 分组：贴一条左边线比加边框更轻，也不会和输入框边框打架 */
    fieldset {
      margin: 0;
      padding: 0 0 0 12px;
      border: none;
      border-left: 2px solid ${ref("border")};
      display: flex;
      flex-direction: column;
      gap: 12px;
    }
    legend {
      padding: 0 0 0 2px;
      margin-left: -14px;
      font-size: ${ref("font-size-xs")};
      font-weight: 600;
      letter-spacing: 0.06em;
      text-transform: uppercase;
      color: ${ref("accent")};
    }

    label {
      display: flex;
      flex-direction: column;
      gap: 5px;
      font-size: ${ref("font-size-xs")};
      color: ${ref("text-muted")};
    }
    input {
      width: 100%;
      box-sizing: border-box;
      height: 34px;
      padding: 0 10px;
      border-radius: ${ref("radius-md")};
      border: 1px solid ${ref("border-strong")};
      background: ${ref("bg-base")};
      color: ${ref("text")};
      font: inherit;
      font-size: ${ref("font-size-sm")};
      transition: border-color 0.14s ease, box-shadow 0.14s ease;
    }
    input:hover { border-color: ${ref("text-dim")}; }
    input:focus {
      outline: none;
      border-color: ${ref("accent")};
      box-shadow: 0 0 0 2px ${ref("accent-soft")};
    }
    input::placeholder { color: ${ref("text-dim")}; }

    /* 复选框行：label 默认竖排，这里要横排对齐 */
    label.check {
      flex-direction: row;
      align-items: center;
      gap: 6px;
      cursor: pointer;
    }
    label.check input { width: 14px; height: 14px; accent-color: ${ref("accent")}; }

    .hint {
      margin: 0;
      font-size: ${ref("font-size-xs")};
      color: ${ref("text-dim")};
      line-height: 1.5;
    }

    .row {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: ${ref("pad")};
    }

    .token-line {
      display: flex;
      align-items: flex-end;
      gap: ${ref("gap")};
    }
    .token-line label { flex: 1; min-width: 0; }
    .test {
      flex: none;
      height: 34px;
      padding: 0 12px;
      border-radius: ${ref("radius-md")};
      border: 1px solid ${ref("border-strong")};
      background: ${ref("bg-raised")};
      color: ${ref("text")};
      font: inherit;
      font-size: ${ref("font-size-xs")};
      white-space: nowrap;
      cursor: pointer;
    }
    .test:hover:not(:disabled) { border-color: ${ref("accent")}; }
    .test:disabled { opacity: 0.5; cursor: progress; }

    .test-result {
      margin: 0;
      font-size: ${ref("font-size-xs")};
      color: ${ref("text-muted")};
      min-height: 16px;
    }
    .test-result[data-tone="ok"] { color: ${ref("success")}; }
    .test-result[data-tone="error"] { color: ${ref("danger")}; }

    /* 回填按钮：一次性动作，样式与表单控件区分开 */
    .backfill {
      align-self: flex-start;
      height: 30px;
      padding: 0 12px;
      border-radius: ${ref("radius-md")};
      border: 1px solid ${ref("border-strong")};
      background: ${ref("bg-raised")};
      color: ${ref("text")};
      font: inherit;
      font-size: ${ref("font-size-xs")};
      cursor: pointer;
    }
    .backfill:hover { border-color: ${ref("accent")}; color: ${ref("accent-hover")}; }

    .actions {
      display: flex;
      justify-content: flex-end;
      gap: ${ref("gap-sm")};
      padding: 12px ${ref("pad")};
      border-top: 1px solid ${ref("border")};
      background: ${ref("bg-raised")};
    }
    .actions button {
      height: 32px;
      padding: 0 16px;
      border-radius: ${ref("radius-md")};
      border: 1px solid ${ref("border-strong")};
      background: ${ref("bg-panel")};
      color: ${ref("text")};
      font: inherit;
      font-size: ${ref("font-size-sm")};
      cursor: pointer;
      transition: background 0.14s ease, border-color 0.14s ease, color 0.14s ease;
    }
    .actions button:hover { border-color: ${ref("accent")}; }
    .actions .save {
      background: ${ref("accent")};
      border-color: ${ref("accent")};
      color: ${ref("on-accent")};
      font-weight: 600;
    }
    .actions .save:hover { background: ${ref("accent-hover")}; border-color: ${ref("accent-hover")}; }
  </style>

  <div class="head">
    <span class="title">设置</span>
    <button class="close" type="button">关闭</button>
  </div>

  <form part="form">
    <fieldset>
      <legend>aria2</legend>

      <label>
        RPC 地址
        <input class="aria2-url" type="url" placeholder="http://你的地址:6800/jsonrpc" autocomplete="off" />
      </label>
      <p class="hint">留空则不显示「→ aria2」按钮。地址要写全（含端口），一般是 6800。</p>

      <div class="token-line">
        <label>
          Token
          <input class="aria2-token" type="password" placeholder="没设 rpc-secret 就留空" autocomplete="off" />
        </label>
        <button class="test" type="button">测试连接</button>
      </div>
      <p class="test-result"></p>

      <label>
        归档根目录
        <input class="archive-root" type="text" placeholder="aria2 那台机器上的绝对路径" autocomplete="off" />
      </label>
      <p class="hint">aria2 收到的是它自己机器上的路径，所以必须写绝对路径；留空则用它自己的默认下载目录。</p>

      <div class="row">
        <label>
          单任务连接数
          <input class="connections" type="number" min="1" max="16" step="1" inputmode="numeric" />
        </label>
        <label>
          图片批量上限
          <input class="image-limit" type="number" min="1" max="50" step="1" inputmode="numeric" />
        </label>
      </div>

      <div class="row">
        <label>
          图片收集上限（0 = 不限）
          <input class="image-collect-limit" type="number" min="0" max="50" step="1" inputmode="numeric" />
        </label>
        <label>
          合集批量间隔（秒）
          <input class="collection-gap" type="number" min="1" max="60" step="1" inputmode="numeric" />
        </label>
      </div>
      <p class="hint">
        「收集上限」决定一个 mod 最多收多少张图，「批量上限」决定一次往 aria2 投多少张，两者互不影响。
        合集每个文件都要单独换一次下载直链，间隔太小容易被站点限流。
      </p>

      <label class="check">
        <input class="image-folder" type="checkbox" />
        图片单独放进 images 子目录
      </label>

      <button class="backfill" type="button">从 aria2 回填已下载</button>
      <p class="hint">把 aria2 历史里已完成、但本机没记录的文件补记为已下载。会扫最近 1000 条记录。</p>
    </fieldset>
  </form>

  <div class="actions">
    <button class="reset" type="button">恢复默认</button>
    <button class="save" type="button">保存</button>
  </div>
`;
	var SettingsElement = class extends HTMLElement {
		static observedAttributes = [];
		#url = null;
		#token = null;
		#archiveRoot = null;
		#connections = null;
		#imageLimit = null;
		#imageCollectLimit = null;
		#collectionGap = null;
		#imageFolder = null;
		#testButton = null;
		#testResult = null;
		#handleSave = () => {
			this.dispatchEvent(new CustomEvent(eventName("settings-save"), {
				bubbles: true,
				composed: true,
				detail: this.readDraft()
			}));
		};
		#handleClose = () => {
			this.dispatchEvent(new CustomEvent(eventName("settings-close"), {
				bubbles: true,
				composed: true
			}));
		};
		#handleReset = () => {
			this.fill({
				aria2Url: "",
				aria2Token: "",
				archiveRoot: "",
				aria2Connections: DEFAULT_SETTINGS.aria2Connections,
				imageBatchLimit: DEFAULT_SETTINGS.imageBatchLimit,
				imageCollectLimit: DEFAULT_SETTINGS.imageCollectLimit,
				collectionGapSeconds: DEFAULT_SETTINGS.collectionGapSeconds,
				imageFolder: DEFAULT_SETTINGS.imageFolder
			});
			this.setTestResult("");
		};
		#handleBackfill = () => {
			this.dispatchEvent(new CustomEvent(eventName("settings-backfill"), {
				bubbles: true,
				composed: true
			}));
		};
		#handleTest = () => {
			this.dispatchEvent(new CustomEvent(eventName("settings-test"), {
				bubbles: true,
				composed: true,
				detail: this.readDraft()
			}));
		};
		constructor() {
			super();
			const root = this.attachShadow({ mode: "open" });
			root.append(SETTINGS_TEMPLATE.content.cloneNode(true));
			this.#url = root.querySelector(".aria2-url");
			this.#token = root.querySelector(".aria2-token");
			this.#archiveRoot = root.querySelector(".archive-root");
			this.#connections = root.querySelector(".connections");
			this.#imageLimit = root.querySelector(".image-limit");
			this.#imageCollectLimit = root.querySelector(".image-collect-limit");
			this.#collectionGap = root.querySelector(".collection-gap");
			this.#imageFolder = root.querySelector(".image-folder");
			this.#testButton = root.querySelector(".test");
			this.#testResult = root.querySelector(".test-result");
		}
		connectedCallback() {
			this.shadowRoot?.querySelector(".save")?.addEventListener("click", this.#handleSave);
			this.shadowRoot?.querySelector(".close")?.addEventListener("click", this.#handleClose);
			this.shadowRoot?.querySelector(".reset")?.addEventListener("click", this.#handleReset);
			this.#testButton?.addEventListener("click", this.#handleTest);
			this.shadowRoot?.querySelector(".backfill")?.addEventListener("click", this.#handleBackfill);
		}
		disconnectedCallback() {
			this.shadowRoot?.querySelector(".save")?.removeEventListener("click", this.#handleSave);
			this.shadowRoot?.querySelector(".close")?.removeEventListener("click", this.#handleClose);
			this.shadowRoot?.querySelector(".reset")?.removeEventListener("click", this.#handleReset);
			this.#testButton?.removeEventListener("click", this.#handleTest);
			this.shadowRoot?.querySelector(".backfill")?.removeEventListener("click", this.#handleBackfill);
		}
		fill(values) {
			if (this.#url) this.#url.value = values.aria2Url ?? "";
			if (this.#token) this.#token.value = values.aria2Token ?? "";
			if (this.#archiveRoot) this.#archiveRoot.value = values.archiveRoot ?? "";
			if (this.#connections) this.#connections.value = String(values.aria2Connections ?? "");
			if (this.#imageLimit) this.#imageLimit.value = String(values.imageBatchLimit ?? "");
			if (this.#imageCollectLimit) this.#imageCollectLimit.value = String(values.imageCollectLimit ?? "");
			if (this.#collectionGap) this.#collectionGap.value = String(values.collectionGapSeconds ?? "");
			if (this.#imageFolder) this.#imageFolder.checked = values.imageFolder !== false;
		}
		readDraft() {
			return {
				aria2Url: (this.#url?.value ?? "").trim(),
				aria2Token: (this.#token?.value ?? "").trim(),
				archiveRoot: (this.#archiveRoot?.value ?? "").trim(),
				aria2Connections: Number(this.#connections?.value || 0),
				imageBatchLimit: Number(this.#imageLimit?.value || 0),
				imageCollectLimit: Number(this.#imageCollectLimit?.value || 0),
				collectionGapSeconds: Number(this.#collectionGap?.value || 0),
				imageFolder: Boolean(this.#imageFolder?.checked)
			};
		}
		setTestResult(text, tone = "info") {
			if (!this.#testResult) return;
			this.#testResult.textContent = text;
			if (tone === "info") this.#testResult.removeAttribute("data-tone");
			else this.#testResult.setAttribute("data-tone", tone);
		}
		setTesting(testing) {
			if (!this.#testButton) return;
			this.#testButton.disabled = testing;
			this.#testButton.textContent = testing ? "测试中…" : "测试连接";
		}
	};
	if (!customElements.get(tag("settings"))) customElements.define(tag("settings"), SettingsElement);
	var NAME_CHAR_MAP = [...[
		["#Uff1a", "："],
		[": ", "："],
		["<", " "],
		[">", " "],
		[":", " "],
		["\"", " "],
		["/", " "],
		["\\", " "],
		["|", " "],
		["?", " "],
		["*", " "]
	]].sort((left, right) => right[0].length - left[0].length);
	function applyCharMap(input, map = NAME_CHAR_MAP) {
		let text = String(input ?? "");
		for (const [from, to] of map) {
			if (!from) continue;
			text = text.split(from).join(to);
		}
		return text;
	}
	var RESIDUAL_FORBIDDEN$1 = /[\x00-\x1F\\/:*?"<>|]/g;
	var FOLDER_MAX_LENGTH = 80;
	function sanitizeFolderName(raw, fallback = "") {
		let name = applyCharMap(String(raw ?? "")).replace(RESIDUAL_FORBIDDEN$1, "_").replace(/\s+/g, " ").replace(/^[.\s]+|[.\s]+$/g, "");
		if (name.length > FOLDER_MAX_LENGTH) name = name.slice(0, FOLDER_MAX_LENGTH).replace(/[.\s]+$/g, "");
		return name || fallback || "unknown-mod";
	}
	function archiveFolderPath(gameName, modFolder) {
		const mod = sanitizeFolderName(modFolder, "unknown-mod");
		const game = String(gameName ?? "").trim() ? sanitizeFolderName(gameName, "") : "";
		return game ? `${game}/${mod}` : mod;
	}
	function collectionRootPath(gameName, collectionName, revisionNumber) {
		const collection = String(collectionName ?? "").trim() ? sanitizeFolderName(`${collectionName} r${revisionNumber || 1}`, "") : "";
		return [String(gameName ?? "").trim() ? sanitizeFolderName(gameName, "") : "", collection].filter(Boolean).join("/");
	}
	function collectionFolderPath(gameName, collectionName, revisionNumber, modFolder) {
		const mod = sanitizeFolderName(modFolder, "unknown-mod");
		const collection = String(collectionName ?? "").trim() ? sanitizeFolderName(`${collectionName} r${revisionNumber || 1}`, "") : "";
		return [
			String(gameName ?? "").trim() ? sanitizeFolderName(gameName, "") : "",
			collection,
			mod
		].filter(Boolean).join("/");
	}
	var DEFAULT_SEGMENT_BYTES = 4194304;
	var MIN_SEGMENT_BYTES = 1048576;
	var STALL_CHECK_MS = 3e3;
	var SEGMENT_TIME_MS = 18e4;
	function shouldFlushSegment(sinceCloseBytes, lastCloseAt, now, segmentBytes = DEFAULT_SEGMENT_BYTES) {
		const since = Math.max(0, sinceCloseBytes);
		if (since >= Math.max(1048576, segmentBytes)) return true;
		if (since < 1048576) return false;
		return now - lastCloseAt >= SEGMENT_TIME_MS;
	}
	function nextRange(doneBytes, totalBytes, segmentBytes) {
		if (!Number.isFinite(totalBytes) || totalBytes <= 0) return null;
		const done = Math.max(0, Math.trunc(Number.isFinite(doneBytes) ? doneBytes : 0));
		if (done >= totalBytes) return null;
		const size = Math.max(MIN_SEGMENT_BYTES, Math.trunc(segmentBytes));
		const start = done;
		return {
			start,
			end: Math.min(totalBytes - 1, start + size - 1)
		};
	}
	function rangeHeader(range) {
		if (!range) return "";
		return `bytes=${range.start}-${range.end}`;
	}
	function effectiveSegmentBytes(totalBytes, preferred = DEFAULT_SEGMENT_BYTES) {
		const preferredSize = Math.max(MIN_SEGMENT_BYTES, Math.trunc(preferred));
		if (!Number.isFinite(totalBytes) || totalBytes <= 0) return preferredSize;
		if (totalBytes <= preferredSize * 2) return Math.max(MIN_SEGMENT_BYTES, Math.trunc(totalBytes));
		return preferredSize;
	}
	function isDocumentHidden() {
		if (typeof document === "undefined") return false;
		return document.visibilityState === "hidden";
	}
	async function waitWhileHidden(signal, hidden = isDocumentHidden, enabled = false) {
		if (!enabled) return;
		while (hidden()) {
			signal?.throwIfAborted();
			await new Promise((resolve) => {
				const finish = () => {
					document.removeEventListener("visibilitychange", finish);
					signal?.removeEventListener("abort", finish);
					resolve();
				};
				document.addEventListener("visibilitychange", finish);
				signal?.addEventListener("abort", finish, { once: true });
			});
		}
	}
	var STALL_MESSAGE = "下载中断：长时间没有数据（已落盘的部分会保留）";
	var PROGRESS_THROTTLE_MS = 500;
	async function ensureDirectory(root, directoryPath) {
		let current = root;
		const segments = directoryPath.split("/").map((segment) => segment.trim()).filter(Boolean);
		for (const segment of segments) current = await current.getDirectoryHandle(segment, { create: true });
		return current;
	}
	async function fetchSegment(url, range, signal) {
		const header = rangeHeader(range);
		return await fetch(url, {
			method: "GET",
			credentials: "omit",
			headers: header ? { Range: header } : {},
			signal
		});
	}
	async function openWritable(fileHandle, offset) {
		const writable = await fileHandle.createWritable({ keepExistingData: offset > 0 });
		if (offset > 0) await writable.seek(offset);
		return writable;
	}
	async function writeSegment(fileHandle, startOffset, body, hooks, alreadyWritten, totalBytes, onStall) {
		if (!body) return 0;
		const targetSegmentBytes = effectiveSegmentBytes(totalBytes || 0);
		let writable = await openWritable(fileHandle, startOffset);
		const reader = body.getReader();
		let segmentBytes = 0;
		let sinceClose = 0;
		let lastCloseAt = Date.now();
		let lastAdvanceAt = Date.now();
		const stallMs = hooks.stallMs ?? 3e4;
		let stalled = false;
		const watchdog = setInterval(() => {
			if (stalled || Date.now() - lastAdvanceAt < stallMs) return;
			fileHandle.getFile().then((file) => {
				if ((Number(file.size) || 0) > alreadyWritten + segmentBytes) {
					lastAdvanceAt = Date.now();
					return;
				}
				stalled = true;
				onStall();
			}).catch(() => {
				stalled = true;
				onStall();
			});
		}, STALL_CHECK_MS);
		try {
			for (;;) {
				hooks.signal?.throwIfAborted();
				const { done, value } = await reader.read();
				if (done) break;
				if (!value) continue;
				if (!writable) {
					writable = await openWritable(fileHandle, startOffset + segmentBytes);
					sinceClose = 0;
					lastCloseAt = Date.now();
				}
				await writable.write(value);
				segmentBytes += value.byteLength;
				sinceClose += value.byteLength;
				lastAdvanceAt = Date.now();
				if (shouldFlushSegment(sinceClose, lastCloseAt, Date.now(), targetSegmentBytes)) {
					await writable.close();
					writable = null;
					hooks.onSegmentDone?.(alreadyWritten + segmentBytes);
				}
				hooks.onProgress?.(alreadyWritten + segmentBytes, totalBytes);
			}
		} catch (error) {
			if (stalled && error?.name === "AbortError") throw new Error(STALL_MESSAGE);
			throw error;
		} finally {
			clearInterval(watchdog);
			if (writable) try {
				await writable.close();
			} catch {}
			reader.releaseLock();
		}
		if (stalled) throw new Error(STALL_MESSAGE);
		return segmentBytes;
	}
	async function downloadToFolder(root, plan, hooks = {}) {
		const directory = await ensureDirectory(root, plan.directoryPath);
		let fileName = plan.fileName;
		let fileHandle = await directory.getFileHandle(fileName).catch(() => null);
		const ensureHandle = async () => {
			if (!fileHandle) fileHandle = await directory.getFileHandle(fileName, { create: true });
			return fileHandle;
		};
		const uniquifyName = async (base) => {
			const dot = base.lastIndexOf(".");
			const stem = dot > 0 ? base.slice(0, dot) : base;
			const extension = dot > 0 ? base.slice(dot) : "";
			for (let index = 1; index <= 99; index += 1) {
				const candidate = `${stem} (${index})${extension}`;
				if (!await directory.getFileHandle(candidate).then(() => true).catch(() => false)) return candidate;
			}
			return `${stem} (${Date.now()})${extension}`;
		};
		const totalFromResponse = (response) => {
			const contentRange = response.headers.get("content-range") ?? "";
			const rangeTotal = /bytes\s+\d+-\d+\/(\d+)/i.exec(contentRange);
			if (rangeTotal) return Number.parseInt(rangeTotal[1], 10) || 0;
			if (response.status === 200) {
				const length = Number.parseInt(response.headers.get("content-length") ?? "", 10);
				return Number.isFinite(length) ? length : 0;
			}
			return 0;
		};
		let lastProgressAt = 0;
		const reportHooks = {
			...hooks,
			onProgress: (done, total) => {
				const now = Date.now();
				if (!(total > 0 && done >= total) && now - lastProgressAt < PROGRESS_THROTTLE_MS) return;
				lastProgressAt = now;
				hooks.onProgress?.(done, total);
			}
		};
		const finalize = async (writtenBytes, total, segmentCount) => {
			if (writtenBytes <= 0) {
				await directory.removeEntry(fileName).catch(() => void 0);
				throw new Error("下载内容为空（0 字节），已删除空文件");
			}
			const complete = total > 0 ? writtenBytes >= total : true;
			if (!complete) throw new Error(`下载不完整（${writtenBytes} / ${total} 字节），可重试续传`);
			return {
				fileName,
				bytesWritten: writtenBytes,
				segments: segmentCount,
				complete
			};
		};
		const planTotal = plan.totalBytes && plan.totalBytes > 0 ? plan.totalBytes : 0;
		if (!planTotal) {
			const controller = new AbortController();
			const signal = hooks.signal ? AbortSignal.any([hooks.signal, controller.signal]) : controller.signal;
			const response = await fetchSegment(plan.url, null, signal);
			if (!response.ok) throw new Error(`下载失败：HTTP ${response.status}`);
			const total = totalFromResponse(response);
			return finalize(await writeSegment(await ensureHandle(), 0, response.body, reportHooks, 0, total, () => controller.abort()), total, 1);
		}
		const segmentBytes = effectiveSegmentBytes(planTotal);
		const existingSize = (fileHandle ? await fileHandle.getFile().catch(() => null) : null)?.size ?? 0;
		if (existingSize > 0 && existingSize >= planTotal) {
			fileName = await uniquifyName(plan.fileName);
			fileHandle = null;
		}
		let written = Math.min(fileHandle ? existingSize : 0, planTotal);
		let totalBytes = planTotal;
		hooks.onProgress?.(written, totalBytes);
		let segments = 0;
		let expectedEtag = "";
		let restarts = 0;
		for (;;) {
			hooks.signal?.throwIfAborted();
			await waitWhileHidden(hooks.signal);
			const range = nextRange(written, totalBytes, segmentBytes);
			if (!range) break;
			const controller = new AbortController();
			const signal = hooks.signal ? AbortSignal.any([hooks.signal, controller.signal]) : controller.signal;
			const response = await fetchSegment(plan.url, range, signal);
			if (response.status !== 206) {
				if (response.status === 200) {
					const total = totalFromResponse(response);
					return finalize(await writeSegment(await ensureHandle(), 0, response.body, reportHooks, 0, total, () => controller.abort()), total, 1);
				}
				throw new Error(`下载失败：HTTP ${response.status}`);
			}
			const contentRange = response.headers.get("content-range") ?? "";
			const serverStart = /bytes\s+(\d+)-\d+\//i.exec(contentRange);
			const etag = response.headers.get("etag") ?? "";
			if (Boolean(serverStart) && Number(serverStart?.[1]) !== range.start || expectedEtag !== "" && etag !== "" && etag !== expectedEtag) {
				if (restarts >= 1) throw new Error("远端文件在下载过程中持续变化，请稍后重试");
				restarts += 1;
				await response.body?.cancel().catch(() => void 0);
				await directory.removeEntry(fileName).catch(() => void 0);
				fileHandle = null;
				written = 0;
				expectedEtag = etag || "";
				hooks.onProgress?.(0, totalBytes);
				continue;
			}
			if (etag && !expectedEtag) expectedEtag = etag;
			const serverTotal = totalFromResponse(response);
			if (serverTotal > 0 && serverTotal !== totalBytes) totalBytes = serverTotal;
			const got = await writeSegment(await ensureHandle(), range.start, response.body, reportHooks, written, totalBytes, () => controller.abort());
			if (got === 0) break;
			written += got;
			segments += 1;
			hooks.onProgress?.(written, totalBytes);
		}
		return finalize(written, totalBytes, segments);
	}
	function isRetryableDownloadError(error) {
		if ((error?.name ?? "") === "AbortError") return false;
		const message = String(error?.message ?? error ?? "");
		if (!message) return true;
		if (/HTTP (400|401|403|404|410|416)/.test(message)) return false;
		if (/已取消|取消授权|用户取消/.test(message)) return false;
		if (/ETag 变化/.test(message)) return false;
		if (/起点/.test(message)) return true;
		return true;
	}
	async function downloadWithRetry(root, plan, hooks = {}, options = {}) {
		const maxAttempts = Math.max(1, options.maxAttempts ?? 3);
		const backoffMs = Math.max(0, options.backoffMs ?? 1e3);
		let attempt = 0;
		for (;;) {
			attempt += 1;
			try {
				return await downloadToFolder(root, plan, hooks);
			} catch (error) {
				if (!isRetryableDownloadError(error) || attempt >= maxAttempts) throw error;
				hooks.onRetry?.(attempt, maxAttempts, String(error?.message ?? error));
				if (backoffMs > 0) await new Promise((resolve, reject) => {
					const timer = setTimeout(resolve, backoffMs * attempt);
					hooks.signal?.addEventListener("abort", () => {
						clearTimeout(timer);
						reject(new DOMException("已取消", "AbortError"));
					}, { once: true });
				});
			}
		}
	}
	var MOD_DETAIL_PATTERNS = [/^\/games\/([^/]+)\/mods\/(\d+)/, /^\/([^/]+)\/mods\/(\d+)/];
	var COLLECTION_PATTERNS = [/^\/games\/([^/]+)\/collections\/([^/?#]+)/, /^\/([^/]+)\/collections\/([^/?#]+)/];
	var LIST_PATTERNS = [/^\/games\/([^/]+)\/mods\/?$/, /^\/([^/]+)\/mods\/?$/];
	function parsePageContext(href) {
		let url;
		try {
			url = new URL(href);
		} catch {
			return null;
		}
		if (/^(localhost|127\.0\.0\.1)$/i.test(url.hostname)) {
			const domain = url.searchParams.get("domain") || "preview";
			const forcedMode = url.searchParams.get("mode");
			if (forcedMode === "list") return {
				mode: "list",
				domain,
				modId: 0,
				collectionSlug: ""
			};
			if (forcedMode === "collection") return {
				mode: "collection",
				domain,
				modId: 0,
				collectionSlug: url.searchParams.get("slug") || ""
			};
			const forcedModId = Number.parseInt(url.searchParams.get("modId") ?? "", 10);
			if (Number.isFinite(forcedModId) && forcedModId > 0) return {
				mode: "detail",
				domain,
				modId: forcedModId,
				collectionSlug: ""
			};
			return {
				mode: "other",
				domain: "",
				modId: 0,
				collectionSlug: ""
			};
		}
		if (!/(^|\.)nexusmods\.com$/i.test(url.hostname)) return null;
		const path = url.pathname;
		for (const pattern of MOD_DETAIL_PATTERNS) {
			const matched = pattern.exec(path);
			if (matched) {
				const modId = Number.parseInt(matched[2], 10);
				if (!Number.isFinite(modId) || modId <= 0) return null;
				return {
					mode: "detail",
					domain: matched[1],
					modId,
					collectionSlug: ""
				};
			}
		}
		for (const pattern of COLLECTION_PATTERNS) {
			const matched = pattern.exec(path);
			if (matched) return {
				mode: "collection",
				domain: matched[1],
				modId: 0,
				collectionSlug: matched[2]
			};
		}
		for (const pattern of LIST_PATTERNS) {
			const matched = pattern.exec(path);
			if (matched) return {
				mode: "list",
				domain: matched[1],
				modId: 0,
				collectionSlug: ""
			};
		}
		if (/^\/search\/?$/.test(path) || path.startsWith("/search")) return {
			mode: "search",
			domain: "",
			modId: 0,
			collectionSlug: ""
		};
		return {
			mode: "other",
			domain: "",
			modId: 0,
			collectionSlug: ""
		};
	}
	function isModDetailPage(context) {
		return !!context && context.mode === "detail";
	}
	var DOWNLOADED_ICON = "i.material-icons[title*=\"downloaded\" i]";
	var FILE_ROW = "[data-id]";
	var ROW_STAT = ".stat-downloaded";
	function nameOfIcon(icon) {
		const sibling = icon.previousElementSibling;
		if (sibling?.tagName === "P") return (sibling.textContent ?? "").trim();
		return ((icon.parentElement?.querySelector("p"))?.textContent ?? "").trim();
	}
	function readDownloadedFileNames(root = document) {
		const names = new Set();
		for (const icon of root.querySelectorAll(DOWNLOADED_ICON)) {
			const text = nameOfIcon(icon);
			if (text) names.add(normalizeFileName(text));
		}
		return names;
	}
	function readDownloadedMarks(root = document) {
		const ids = new Set();
		for (const row of root.querySelectorAll(FILE_ROW)) {
			const id = (row.getAttribute("data-id") ?? "").trim();
			if (!/^\d+$/.test(id)) continue;
			if (Boolean(row.querySelector(DOWNLOADED_ICON)) || Boolean(row.querySelector(ROW_STAT))) ids.add(id);
		}
		return {
			ids,
			names: readDownloadedFileNames(root)
		};
	}
	function matchDownloadedByName(fileName, downloadedNames) {
		const target = normalizeFileName(fileName);
		if (!target || !downloadedNames.size) return false;
		return downloadedNames.has(target);
	}
	function matchDownloaded(file, marks) {
		if (marks.ids.size) return marks.ids.has(String(file.fileId));
		return matchDownloadedByName(file.name, marks.names);
	}
	var DOWNLOADED_KEY = "downloaded";
	var DOWNLOADED_MAX = 3e3;
	function loadDownloaded() {
		return readJson(DOWNLOADED_KEY, {});
	}
	function markDownloaded(fileId, now = Date.now()) {
		const id = String(fileId ?? "");
		if (!id) return;
		const record = loadDownloaded();
		record[id] = now;
		writeJson(DOWNLOADED_KEY, pruneRecord(record));
	}
	function pruneRecord(record) {
		const entries = Object.entries(record);
		if (entries.length <= DOWNLOADED_MAX) return record;
		const kept = entries.sort((left, right) => right[1] - left[1]).slice(0, DOWNLOADED_MAX);
		return Object.fromEntries(kept);
	}
	var EVENTS = {
		dockToggle: eventName("dock-toggle"),
		dockMove: eventName("dock-move"),
		fileDownload: eventName("file-download"),
		download: eventName("download"),
		toolbar: eventName("toolbar"),
		status: eventName("status"),
		settingsSave: eventName("settings-save"),
		settingsClose: eventName("settings-close"),
		settingsTest: eventName("settings-test")
	};
	var RESIDUAL_FORBIDDEN = /[\x00-\x1F\\/:*?"<>|]/g;
	var FILE_NAME_MAX_LENGTH = 120;
	function sanitizeFileName(raw, fallback) {
		let trimmed = applyCharMap(String(raw ?? "")).replace(RESIDUAL_FORBIDDEN, "_").replace(/\s+/g, " ").trim();
		if (trimmed.length > FILE_NAME_MAX_LENGTH) {
			const dotIndex = trimmed.lastIndexOf(".");
			const extension = dotIndex > 0 ? trimmed.slice(dotIndex) : "";
			trimmed = trimmed.slice(0, FILE_NAME_MAX_LENGTH - extension.length) + extension;
		}
		return trimmed || fallback || "file.zip";
	}
	var MAX_SAMPLES = 64;
	var SpeedMeter = class {
		#samples = [];
		#lastValue = 0;
		push(bytes, now = Date.now()) {
			const value = Math.max(0, Number(bytes) || 0);
			if (value === this.#lastValue && this.#samples.length) return this.#speed(now);
			this.#lastValue = value;
			this.#samples.push({
				at: now,
				bytes: value
			});
			while (this.#samples.length > 2 && now - this.#samples[1].at > 5e3) this.#samples.shift();
			if (this.#samples.length > MAX_SAMPLES) this.#samples.splice(0, this.#samples.length - MAX_SAMPLES);
			return this.#speed(now);
		}
		reset() {
			this.#samples = [];
			this.#lastValue = 0;
		}
		#speed(_now) {
			if (this.#samples.length < 2) return 0;
			const first = this.#samples[0];
			const last = this.#samples[this.#samples.length - 1];
			const elapsed = (last.at - first.at) / 1e3;
			const seconds = Math.max(1, elapsed);
			const delta = last.bytes - first.bytes;
			return delta > 0 ? delta / seconds : 0;
		}
	};
	function formatSourceLabel(browserCount, aria2Count) {
		const browser = Math.max(0, browserCount);
		const aria2 = Math.max(0, aria2Count);
		if (browser && aria2) return `${browser} 浏览器 · ${aria2} aria2`;
		if (aria2) return `${aria2} aria2`;
		if (browser) return `${browser} 浏览器`;
		return "";
	}
	function pickFileIdByUrl(files, fileName, modId) {
		const list = Array.isArray(files) ? files : [];
		const target = normalizeFileName(fileName);
		if (!list.length || !target) return "";
		const precise = modId === void 0 ? null : parseCdnNameWithModId(fileName, modId);
		if (precise) {
			const byId = list.find((file) => String(file.fileId) === precise.fileId);
			if (byId) return byId.fileId;
		}
		const sameAsUri = list.filter((file) => normalizeFileName(file.uri ?? "") === target);
		if (sameAsUri.length) return sameAsUri[0].fileId;
		const parsed = precise ?? parseNexusFileNameVersion(fileName, modId);
		if (!parsed) return "";
		const baseName = normalizeFileName(parsed.name);
		const sameNameVersion = list.filter((file) => normalizeFileName(file.name) === baseName && String(file.version) === parsed.version);
		if (sameNameVersion.length) return sameNameVersion[0].fileId;
		const prefixVersion = list.filter((file) => {
			const apiName = normalizeFileName(file.name);
			return Boolean(apiName) && baseName.startsWith(apiName) && String(file.version) === parsed.version;
		});
		if (prefixVersion.length === 1) return prefixVersion[0].fileId;
		return "";
	}
	function claimTasks(input) {
		const files = Array.isArray(input.files) ? input.files : [];
		const claimed = [];
		const skipped = [];
		if (!files.length) return {
			claimed,
			skipped
		};
		const knownIds = new Set(files.map((file) => String(file.fileId)));
		for (const task of Array.isArray(input.tasks) ? input.tasks : []) {
			const parsed = parseNexusCdnUrl(task.files?.[0]?.uri ?? "");
			if (!parsed) {
				const byPath = matchByPath(task, files);
				if (!byPath) {
					skipped.push({
						gid: task.gid,
						reason: "不是 N 网 CDN 直链"
					});
					continue;
				}
				claimed.push({
					gid: task.gid,
					fileId: byPath,
					status: task.status,
					completed: task.status === "complete",
					fileName: normalizeFileName(task.files?.[0]?.path ?? "")
				});
				continue;
			}
			if (input.modId !== void 0 && String(parsed.modId) !== String(input.modId)) {
				skipped.push({
					gid: task.gid,
					reason: "不属于当前 mod"
				});
				continue;
			}
			let fileId = pickFileIdByUrl(files, parsed.fileName, parsed.modId);
			if (!fileId) {
				const sameMod = files.filter((file) => Number(file.modId) === Number(parsed.modId));
				if (sameMod.length === 1) fileId = sameMod[0].fileId;
			}
			if (!fileId) {
				skipped.push({
					gid: task.gid,
					reason: "匹配不到 fileId"
				});
				continue;
			}
			if (!knownIds.has(String(fileId))) {
				skipped.push({
					gid: task.gid,
					reason: "不在当前文件列表"
				});
				continue;
			}
			claimed.push({
				gid: task.gid,
				fileId,
				status: task.status,
				completed: task.status === "complete",
				fileName: parsed.fileName
			});
		}
		return {
			claimed,
			skipped
		};
	}
	function matchByPath(task, files) {
		const path = task.files?.[0]?.path ?? "";
		if (!path) return "";
		const segments = path.split("/").filter(Boolean);
		const leaf = normalizeFileName(segments[segments.length - 1] ?? "");
		const parent = normalizeFileName(segments[segments.length - 2] ?? "");
		const stem = (value) => value.replace(/\.[A-Za-z0-9]{1,8}$/, "");
		for (const file of files) {
			const name = normalizeFileName(file.name);
			if (!name) continue;
			if (stem(leaf) === stem(name)) return file.fileId;
			if (parent === name) return file.fileId;
		}
		return "";
	}
	function summarizeSkipReasons(skipped) {
		const counts = new Map();
		for (const item of Array.isArray(skipped) ? skipped : []) {
			const reason = item?.reason || "未知原因";
			counts.set(reason, (counts.get(reason) ?? 0) + 1);
		}
		return [...counts.entries()].map(([reason, count]) => `${reason} ${count}`).join("、");
	}
	function createSender(post, config, options = {}) {
		const connections = options.connections;
		const intervalMs = Math.max(200, options.intervalMs ?? 1e3);
		return {
			async send(request) {
				return addUri(post, config, {
					url: request.url,
					dir: request.dir,
					out: request.out,
					connections
				});
			},
			watch(gid, onUpdate) {
				let stopped = false;
				let timer = null;
				const stop = () => {
					if (stopped) return;
					stopped = true;
					if (timer !== null) clearInterval(timer);
					timer = null;
				};
				const tick = async () => {
					if (stopped) return;
					let task;
					try {
						task = await tellStatus(post, config, gid);
					} catch {
						return;
					}
					if (stopped) return;
					if (!task) {
						stop();
						onUpdate({
							gid,
							status: "removed",
							completedLength: 0,
							totalLength: 0,
							downloadSpeed: 0,
							files: [],
							errorMessage: "aria2 里已经没有这个任务了"
						});
						return;
					}
					onUpdate(task);
					if (task.status === "complete" || task.status === "error" || task.status === "removed") stop();
				};
				timer = setInterval(() => void tick(), intervalMs);
				tick();
				return { stop };
			},
			async remove(gid) {
				await removeTask(post, config, gid);
			},
			async pause(gid) {
				await pauseTask(post, config, gid);
			},
			async unpause(gid) {
				await unpauseTask(post, config, gid);
			}
		};
	}
	function gmManagerName() {
		try {
			return typeof GM_info !== "undefined" && GM_info && GM_info.scriptHandler || "";
		} catch {
			return "";
		}
	}
	function hasGmDownloadApi() {
		if (typeof GM_download !== "function") return false;
		return !/violentmonkey/i.test(gmManagerName());
	}
	async function probeFileName(url, fallback = "", fetchImpl) {
		const doFetch = fetchImpl ?? fetch;
		try {
			const disposition = (await doFetch(url, {
				method: "HEAD",
				credentials: "omit"
			})).headers.get("content-disposition") ?? "";
			const matched = /filename\*?=(?:UTF-8''|")?([^";]+)/i.exec(disposition);
			const candidate = matched?.[1] ? decodeURIComponent(matched[1].replace(/"/g, "")) : "";
			if (candidate) return candidate;
		} catch {}
		return fileNameFromUrl(url) || fallback || "download.bin";
	}
	function downloadViaGm(url, relativePath, hooks = {}) {
		if (!hasGmDownloadApi()) return Promise.reject(new Error("当前脚本管理器不提供可用的下载接口"));
		return new Promise((resolve, reject) => {
			let settled = false;
			const finish = (error) => {
				if (settled) return;
				settled = true;
				if (error) reject(error);
				else resolve();
			};
			const request = {
				url,
				name: relativePath,
				downloadMode: "browser",
				saveAs: false,
				conflictAction: "uniquify",
				onload: () => finish(null),
				onerror: (error) => {
					const reason = error?.error || error?.reason || error?.message || "未知原因";
					hooks.onLateError?.(reason);
					finish(new Error(`浏览器下载失败：${reason}`));
				}
			};
			GM_download(request);
			if (hooks.startOnly) finish(null);
		});
	}
	async function downloadWithoutArchive(url, fileName) {
		if (!url) return {
			ok: false,
			message: "没有可下载的地址"
		};
		if (hasGmDownloadApi()) try {
			await downloadViaGm(url, fileName);
			return {
				ok: true,
				message: "已交给浏览器下载"
			};
		} catch (error) {
			return {
				ok: false,
				message: `浏览器下载失败：${error?.message ?? "未知原因"}`
			};
		}
		try {
			const anchor = document.createElement("a");
			anchor.href = url;
			if (/\.[A-Za-z0-9]{1,8}$/.test(fileName)) anchor.download = fileName;
			anchor.rel = "noopener";
			document.body.append(anchor);
			anchor.click();
			anchor.remove();
			return {
				ok: true,
				message: "已交给浏览器下载（文件名可能由浏览器决定）"
			};
		} catch (error) {
			return {
				ok: false,
				message: `浏览器下载失败：${error?.message ?? "未知原因"}`
			};
		}
	}
	function realWindow() {
		if (typeof unsafeWindow !== "undefined" && unsafeWindow) return unsafeWindow;
		return window;
	}
	function canPickDirectory(view = realWindow()) {
		return typeof view.showDirectoryPicker === "function";
	}
	function pickerApi(view = realWindow()) {
		const candidate = view.showDirectoryPicker;
		if (typeof candidate !== "function") return null;
		return candidate.bind(view);
	}
	var DB_NAME = "archive";
	var DB_VERSION = 1;
	var STORE = "handles";
	var KEY = "root";
	function openDatabase() {
		const indexedDb = realWindow().indexedDB;
		if (!indexedDb) return Promise.resolve(null);
		return new Promise((resolve) => {
			let request;
			try {
				request = indexedDb.open(DB_NAME, DB_VERSION);
			} catch {
				resolve(null);
				return;
			}
			const openRequest = request;
			openRequest.onupgradeneeded = () => {
				const database = openRequest.result;
				if (!database.objectStoreNames?.contains?.(STORE)) database.createObjectStore(STORE);
			};
			openRequest.onsuccess = () => resolve(openRequest.result);
			openRequest.onerror = () => resolve(null);
		});
	}
	async function saveRootHandle(handle) {
		const database = await openDatabase();
		if (!database) return false;
		try {
			await new Promise((resolve, reject) => {
				const transaction = database.transaction(STORE, "readwrite");
				const request = transaction.objectStore(STORE).put(handle, KEY);
				request.onsuccess = () => void 0;
				transaction.oncomplete = () => resolve();
				transaction.onerror = () => reject(new Error("写入目录句柄失败"));
			});
			return true;
		} catch {
			return false;
		} finally {
			database.close();
		}
	}
	async function loadRootHandle() {
		const database = await openDatabase();
		if (!database) return null;
		try {
			return await new Promise((resolve) => {
				const request = database.transaction(STORE, "readonly").objectStore(STORE).get(KEY);
				request.onsuccess = () => resolve(request.result ?? null);
				request.onerror = () => resolve(null);
			});
		} catch {
			return null;
		} finally {
			database.close();
		}
	}
	async function clearRootHandle() {
		const database = await openDatabase();
		if (!database) return;
		try {
			await new Promise((resolve) => {
				const transaction = database.transaction(STORE, "readwrite");
				const request = transaction.objectStore(STORE).delete(KEY);
				request.onsuccess = () => void 0;
				transaction.oncomplete = () => resolve();
				transaction.onerror = () => resolve();
			});
		} finally {
			database.close();
		}
	}
	async function hasRootPermission(handle) {
		try {
			if (typeof handle.queryPermission !== "function") return false;
			return await handle.queryPermission({ mode: "readwrite" }) === "granted";
		} catch {
			return false;
		}
	}
	async function requestRootPermission(handle) {
		try {
			if (typeof handle.requestPermission !== "function") return false;
			return await handle.requestPermission({ mode: "readwrite" }) === "granted";
		} catch {
			return false;
		}
	}
	var ROW_TEMPLATE = document.createElement("template");
	ROW_TEMPLATE.innerHTML = `
  <style>
    :host {
      display: block;
      font: ${ref("font-body")};
      color: ${ref("text")};
      border-bottom: 1px solid ${ref("border")};
    }
    :host([hidden]) { display: none; }
    [hidden] { display: none !important; }
    :host(:last-child) { border-bottom: none; }

    /* 四段各占一行：徽章 / 标题 / 进度条 / 操作 */
    .row {
      display: flex;
      flex-direction: column;
      gap: 4px;
      padding: 8px ${ref("pad")};
    }

    /* 徽章行：分类与「已下载」各占一格；没有徽章时也保留高度，
       免得有无徽章的行高低不一，列表滚动时看着跳 */
    .badges {
      display: flex;
      align-items: center;
      gap: 4px;
      min-height: 15px;
    }
    .category {
      flex: none;
      padding: 0 5px;
      border-radius: 3px;
      border: 1px solid ${ref("border-strong")};
      font-size: 10px;
      line-height: 14px;
      letter-spacing: 0.04em;
      color: ${ref("text-dim")};
      text-transform: uppercase;
    }
    .badge {
      flex: none;
      display: inline-flex;
      align-items: center;
      gap: 3px;
      padding: 0 6px;
      border-radius: 4px;
      font-size: ${ref("font-size-xs")};
      line-height: 15px;
      color: ${ref("on-accent")};
      background: ${ref("accent")};
    }
    .badge svg { width: 10px; height: 10px; }

    /* 标题行：独占一行，长了就省略，不挤压其它段 */
    .name {
      font-weight: 500;
      line-height: 1.35;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    /* 进度条行：没有进度时整行隐藏（用 hidden，不占位） */
    .progress {
      display: flex;
      align-items: center;
      gap: ${ref("gap-sm")};
    }
    .progress[hidden] { display: none; }
    .bar {
      flex: 1;
      height: 5px;
      min-width: 0;
      border-radius: 999px;
      background: ${ref("bg-raised")};
      overflow: hidden;
    }
    .bar > i {
      display: block;
      height: 100%;
      width: 0%;
      border-radius: 999px;
      transition: width 0.25s ease;
    }
    .pct {
      flex: none;
      font-size: ${ref("font-size-xs")};
      color: ${ref("text-muted")};
      font-variant-numeric: tabular-nums;
    }

    /* 操作行：按钮靠右，宽度不参与压缩 */
    .actions {
      display: flex;
      align-items: center;
      justify-content: flex-end;
      gap: ${ref("gap-sm")};
      min-height: 26px;
    }
    .meta {
      margin-right: auto;
      font-size: ${ref("font-size-xs")};
      color: ${ref("text-dim")};
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      min-width: 0;
    }
    /* 版本与体积之间的分隔点，避免写进文本节点 */
    .size:not(:empty)::before { content: ' · '; }
    /* 说明文本比版本长得多（合集里是文件名），超长按容器宽度截断 */
    .note:not(:empty) { max-width: 14em; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; display: inline-block; vertical-align: bottom; }
    .note:not(:empty)::before { content: '· '; }
    button {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      flex: none;
      padding: 3px 10px;
      border-radius: ${ref("radius-sm")};
      border: 1px solid ${ref("border-strong")};
      background: ${ref("bg-raised")};
      color: ${ref("text")};
      font: inherit;
      font-size: ${ref("font-size-xs")};
      white-space: nowrap;
      cursor: pointer;
    }
    button:hover:not(:disabled) { border-color: ${ref("accent")}; }
    button:focus-visible { outline: 2px solid ${ref("accent")}; outline-offset: 1px; }
    button:disabled { opacity: 0.45; cursor: not-allowed; }
    button svg { width: 13px; height: 13px; flex: none; }

    /* 一键下载：主操作，用强调色 */
    .download {
      border-color: ${ref("accent")};
      color: ${ref("accent-hover")};
    }
    :host([state="downloading"]) .download { opacity: 0.5; cursor: progress; }
    :host([state="done"]) .download { border-color: ${ref("border-strong")}; color: ${ref("text-muted")}; }
    :host([state="error"]) .download { border-color: ${ref("danger")}; color: ${ref("danger")}; }
  </style>

  <div class="row">
    <div class="badges">
      <span class="category" hidden></span>
      <span class="badge" hidden><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>已下载</span>
    </div>
    <div class="name"></div>

    <div class="name"></div>

    <div class="progress" hidden>
      <div class="bar"><i></i></div>
      <span class="pct"></span>
    </div>

    <div class="actions">
      <span class="meta"><span class="version"></span><span class="note"></span><span class="size"></span></span>
      <button class="download" type="button">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" /><polyline points="7 10 12 15 17 10" /><line x1="12" y1="15" x2="12" y2="3" />
        </svg>
        <span class="download-label">一键下载</span>
      </button>
      <button class="aria2" type="button" hidden>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <line x1="22" y1="2" x2="11" y2="13" /><polygon points="22 2 15 22 11 13 2 9 22 2" />
        </svg>
        <span>aria2</span>
      </button>
      <button class="pause" type="button" title="暂停这一行的任务" hidden>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <line x1="9" y1="5" x2="9" y2="19" /><line x1="15" y1="5" x2="15" y2="19" />
        </svg>
        <span>暂停</span>
      </button>
      <button class="stop" type="button" title="停止这一行的任务" hidden>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <rect x="6" y="6" width="12" height="12" rx="1" />
        </svg>
        <span>停止</span>
      </button>
    </div>
  </div>
`;
	var FileRowElement = class extends HTMLElement {
		static observedAttributes = [
			"state",
			"name",
			"version",
			"note",
			"size",
			"aria2-state",
			"category",
			"paused"
		];
		#name = null;
		#version = null;
		#note = null;
		#size = null;
		#category = null;
		#badge = null;
		#progress = null;
		#bar = null;
		#percent = null;
		#download = null;
		#downloadLabel = null;
		#aria2 = null;
		#pause = null;
		#stop = null;
		constructor() {
			super();
			const root = this.attachShadow({ mode: "open" });
			root.append(ROW_TEMPLATE.content.cloneNode(true));
			this.#name = root.querySelector(".name");
			this.#version = root.querySelector(".version");
			this.#note = root.querySelector(".note");
			this.#size = root.querySelector(".size");
			this.#category = root.querySelector(".category");
			this.#badge = root.querySelector(".badge");
			this.#progress = root.querySelector(".progress");
			this.#bar = root.querySelector(".bar > i");
			this.#percent = root.querySelector(".pct");
			this.#download = root.querySelector("button.download");
			this.#downloadLabel = root.querySelector(".download-label");
			this.#aria2 = root.querySelector("button.aria2");
			this.#pause = root.querySelector("button.pause");
			this.#stop = root.querySelector("button.stop");
		}
		#handleDownload = () => {
			this.dispatchEvent(new CustomEvent(eventName("file-download"), {
				bubbles: true,
				composed: true,
				detail: {
					channel: "browser",
					row: this
				}
			}));
		};
		#handleAria2 = () => {
			this.dispatchEvent(new CustomEvent(eventName("file-download"), {
				bubbles: true,
				composed: true,
				detail: {
					channel: "aria2",
					row: this
				}
			}));
		};
		#handlePause = () => {
			this.dispatchEvent(new CustomEvent(eventName("file-download"), {
				bubbles: true,
				composed: true,
				detail: {
					channel: "pause",
					row: this
				}
			}));
		};
		#handleStop = () => {
			this.dispatchEvent(new CustomEvent(eventName("file-download"), {
				bubbles: true,
				composed: true,
				detail: {
					channel: "stop",
					row: this
				}
			}));
		};
		connectedCallback() {
			this.#download?.addEventListener("click", this.#handleDownload);
			this.#aria2?.addEventListener("click", this.#handleAria2);
			this.#pause?.addEventListener("click", this.#handlePause);
			this.#stop?.addEventListener("click", this.#handleStop);
			this.#render();
		}
		disconnectedCallback() {
			this.#download?.removeEventListener("click", this.#handleDownload);
			this.#aria2?.removeEventListener("click", this.#handleAria2);
			this.#pause?.removeEventListener("click", this.#handlePause);
			this.#stop?.removeEventListener("click", this.#handleStop);
		}
		attributeChangedCallback() {
			this.#render();
		}
		setInfo(info) {
			this.setAttribute("name", info.name);
			this.setAttribute("version", info.version ?? "");
			this.setAttribute("note", info.note ?? "");
			this.setAttribute("size", info.sizeLabel ?? "");
			this.setAttribute("aria2-state", info.aria2State ?? "hidden");
			if (info.category) this.setAttribute("category", info.category);
			else this.removeAttribute("category");
			if (this.getAttribute("state") !== "downloading" || info.downloaded) this.setAttribute("state", info.downloaded ? "done" : "idle");
		}
		setProgress(percent, label) {
			if (!this.#progress) return;
			this.#progress.hidden = false;
			if (this.#bar) {
				const clamped = percent === null ? 100 : Math.max(0, Math.min(100, percent));
				this.#bar.style.width = `${clamped}%`;
				this.#bar.style.background = progressGradient(clamped);
			}
			if (this.#percent) this.#percent.textContent = label;
		}
		#hideProgress() {
			if (this.#progress) this.#progress.hidden = true;
		}
		#render() {
			const state = this.getAttribute("state") ?? "idle";
			const name = this.getAttribute("name") ?? "";
			const version = this.getAttribute("version") ?? "";
			const note = this.getAttribute("note") ?? "";
			const size = this.getAttribute("size") ?? "";
			const category = this.getAttribute("category") ?? "";
			const aria2State = this.getAttribute("aria2-state") ?? "hidden";
			if (this.#name) this.#name.textContent = name;
			if (this.#version) this.#version.textContent = version ? `v${version}` : "";
			if (this.#note) this.#note.textContent = note;
			if (this.#size) this.#size.textContent = size;
			if (this.#category) {
				this.#category.hidden = !category;
				this.#category.textContent = category;
			}
			if (this.#badge) this.#badge.hidden = state !== "done";
			if (state === "downloading") {
				if (this.#progress) this.#progress.hidden = false;
			} else this.#hideProgress();
			if (this.#downloadLabel) this.#downloadLabel.textContent = state === "downloading" ? "下载中…" : state === "error" ? "重试" : "一键下载";
			if (this.#download) this.#download.disabled = state === "downloading" || state === "done";
			if (this.#aria2) {
				this.#aria2.hidden = aria2State === "hidden";
				this.#aria2.disabled = aria2State !== "ready" || state === "downloading";
				this.#aria2.title = aria2State === "offline" ? "aria2 连不上：请检查设置里的地址与 token" : "";
			}
			const running = state === "downloading";
			const isPaused = this.hasAttribute("paused");
			if (this.#pause) {
				this.#pause.hidden = !running;
				const label = this.#pause.querySelector("span");
				if (label) label.textContent = isPaused ? "继续" : "暂停";
			}
			if (this.#stop) this.#stop.hidden = !running;
		}
	};
	if (!customElements.get(tag("file-row"))) customElements.define(tag("file-row"), FileRowElement);
	var ERROR_LINGER_MS = 8e3;
	var PANEL_TEMPLATE = document.createElement("template");
	PANEL_TEMPLATE.innerHTML = `
  <style>
    :host {
      /* 必须自己参与父级的 flex 收缩：内容一多才不会把面板顶穿。
         写成 block 时高度由内容撑开，max-height 只能从外面裁掉，
         列表本身永远不会滚动 —— 文件一多面板就直接超出屏幕。 */
      display: flex;
      flex-direction: column;
      /* 作为面板容器的子项：允许被压缩，且压缩后自己裁掉溢出 */
      flex: 1 1 auto;
      min-height: 0;
      overflow: hidden;
      font: ${ref("font-body")};
      color: ${ref("text")};
    }
    :host([hidden]) { display: none; }
    [hidden] { display: none !important; }

    /* 竖屏（默认）：一路纵向排下来 */
    .layout {
      display: flex;
      flex-direction: column;
      /* 用 flex 而不是 height:100%：父级高度由 max-height 决定时百分比高度算不出来 */
      flex: 1;
      min-height: 0;
    }
    /* 信息区高度固定：收缩全部由列表承担，否则头部/工具条会被压扁 */
    .side { display: flex; flex-direction: column; flex: none; }
    .main { flex: 1; min-height: 0; display: flex; flex-direction: column; }

    /* 布局属性只作为入口保留：横竖屏不改结构，只影响可用高度（高度由视口与列表保底行数决定）。
       将来若要「横屏更密」这类差异化，在这里加选择器即可，不用动 JS。 */

    .head {
      display: flex;
      align-items: center;
      gap: ${ref("gap")};
      padding: 10px ${ref("pad")} 6px;
      background: linear-gradient(180deg, ${ref("bg-raised")}, ${ref("bg-panel")});
    }
    /* 顶部是两个徽章：mod 标题 + 用户名，样式同一套，都靠左排 */
    .summary {
      flex: 0 1 auto;
      min-width: 0;
      padding: 1px 8px;
      border-radius: 4px;
      font-size: ${ref("font-size-xs")};
      color: ${ref("text")};
      border: 1px solid ${ref("border-strong")};
      background: ${ref("bg-raised")};
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    /* 账号胶囊：只是状态显示，不做成按钮，避免被当成可点 */
    .account {
      flex: none;
      max-width: 140px;
      padding: 1px 8px;
      border-radius: 4px;
      font-size: ${ref("font-size-xs")};
      color: ${ref("text-muted")};
      border: 1px solid ${ref("border")};
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    /* 身份四档配色：未登录保持中性；登录后按档位换前景/边框/底色 */
    .account[data-role="member"] {
      color: ${ref("role-member-fg")};
      border-color: ${ref("role-member-border")};
      background: ${ref("role-member-bg")};
    }
    .account[data-role="supporter"] {
      color: ${ref("role-supporter-fg")};
      border-color: ${ref("role-supporter-border")};
      background: ${ref("role-supporter-bg")};
    }
    .account[data-role="premium"] {
      color: ${ref("role-premium-fg")};
      border-color: ${ref("role-premium-border")};
      background: ${ref("role-premium-bg")};
    }
    .account[data-role="author"] {
      color: ${ref("role-author-fg")};
      border-color: ${ref("role-author-border")};
      background: ${ref("role-author-bg")};
    }

    .gear {
      flex: none;
      /* 齿轮推到最右：左边是两个徽章 */
      margin-left: auto;
      width: 24px;
      height: 24px;
      padding: 0;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      border-radius: ${ref("radius-sm")};
      border: 1px solid transparent;
      background: transparent;
      color: ${ref("text-muted")};
      cursor: pointer;
    }
    .gear:hover { color: ${ref("accent-hover")}; border-color: ${ref("border-strong")}; }
    .gear:focus-visible { outline: 2px solid ${ref("accent")}; outline-offset: 1px; }

    .toolbar {
      display: flex;
      align-items: center;
      gap: ${ref("gap-sm")};
      padding: 0 ${ref("pad")} 8px;
      border-bottom: 1px solid ${ref("border")};
      background: ${ref("bg-panel")};
      flex-wrap: wrap;
    }
    .toolbar button {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      padding: 3px 8px;
      border-radius: ${ref("radius-sm")};
      border: 1px solid ${ref("border-strong")};
      background: ${ref("bg-raised")};
      color: ${ref("text")};
      font: inherit;
      font-size: ${ref("font-size-xs")};
      white-space: nowrap;
      cursor: pointer;
    }
    .toolbar button:hover:not(:disabled) { background: ${ref("bg-hover")}; border-color: ${ref("accent")}; }
    .toolbar button:focus-visible { outline: 2px solid ${ref("accent")}; outline-offset: 1px; }
    .toolbar button:disabled { opacity: 0.4; cursor: not-allowed; }
    .toolbar svg { width: 13px; height: 13px; flex: none; }

    /* 目录授权状态：竖屏靠右收尾，横屏独占一行（栏太窄放不下） */
    .auth {
      margin-left: auto;
      font-size: ${ref("font-size-xs")};
      color: ${ref("text-dim")};
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      min-width: 0;
    }
    .auth[data-ok="yes"] { color: ${ref("success")}; }

    .status {
      padding: 4px ${ref("pad")};
      font-size: ${ref("font-size-xs")};
      color: ${ref("text-muted")};
      border-bottom: 1px solid ${ref("border")};
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .status:empty { display: none; }
    .status[data-tone="error"] { color: ${ref("danger")}; }
    .status[data-tone="ok"] { color: ${ref("success")}; }

    /* 总进度：多个文件同时下载时看整体，行内进度各自报自己的 */
    .total {
      display: grid;
      gap: 4px;
      padding: 8px ${ref("pad")};
      border-bottom: 1px solid ${ref("border")};
      background: ${ref("bg-row")};
    }
    .total[hidden] { display: none; }
    .total-bar {
      height: 6px;
      border-radius: 999px;
      background: ${ref("bg-raised")};
      overflow: hidden;
    }
    .total-bar > i {
      display: block;
      height: 100%;
      width: 0%;
      border-radius: 999px;
      transition: width 0.3s ease;
    }
    .total-text {
      display: flex;
      flex-wrap: wrap;
      gap: ${ref("gap-sm")};
      font-size: ${ref("font-size-xs")};
      color: ${ref("text-muted")};
      font-variant-numeric: tabular-nums;
      overflow: hidden;
    }
    .total-text .speed { color: ${ref("accent-hover")}; }
    .total-text > span {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .list {
      flex: 1;
      /* 保底能完整看到 N 行：横屏竖向空间再紧也不压没，超出的靠滚动 */
      min-height: ${ref("list-min-height")};
      /* 上限：竖屏 5 行；横屏在下面覆盖成 3 行 */
      max-height: ${ref("list-max-height")};
      min-width: 0;
      overflow: auto;
      overscroll-behavior: contain;
    }
    /* 横屏竖向空间紧张：列表最多 3 行，面板整体高度随之被压下来 */
    :host([layout="landscape"]) .list { max-height: ${ref("list-max-height-landscape")}; }
    .list::-webkit-scrollbar { width: 8px; }
    .list::-webkit-scrollbar-thumb { background: ${ref("border-strong")}; border-radius: 999px; }
    .list::-webkit-scrollbar-track { background: transparent; }

    .empty {
      margin: 0;
      padding: 28px ${ref("pad")};
      text-align: center;
      color: ${ref("text-dim")};
      font-size: ${ref("font-size-sm")};
    }
    .empty[hidden] { display: none; }
  </style>

  <div class="layout">
    <div class="side">
      <div class="head" part="head">
        <span class="summary"></span>
        <span class="account" part="account">未登录</span>
        <button class="gear" type="button" title="设置">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <circle cx="12" cy="12" r="3" />
            <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.6 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.6 1.65 1.65 0 0 0 10 3.09V3a2 2 0 1 1 4 0v.09A1.65 1.65 0 0 0 15 4.6a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9c.14.5.55.86 1.06 1H21a2 2 0 1 1 0 4h-.09c-.51.14-.92.5-1.06 1Z" />
          </svg>
        </button>
      </div>

      <div class="toolbar" part="toolbar">
        <button type="button" data-tool="refresh" title="刷新文件列表">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <polyline points="23 4 23 10 17 10" /><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10" />
          </svg>
          刷新
        </button>
        <button type="button" data-tool="download-all" title="下载合集内全部文件" hidden>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" /><polyline points="7 10 12 15 17 10" /><line x1="12" y1="15" x2="12" y2="3" />
          </svg>
          <span class="download-all-label">全部下载</span>
        </button>
        <button type="button" data-tool="images" title="下载图片到 mod 目录">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <rect x="3" y="3" width="18" height="18" rx="2" /><circle cx="8.5" cy="8.5" r="1.5" /><polyline points="21 15 16 10 5 21" />
          </svg>
          图片
        </button>
        <button type="button" data-tool="images-aria2" title="图片整批交给 aria2" disabled>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <line x1="22" y1="2" x2="11" y2="13" /><polygon points="22 2 15 22 11 13 2 9 22 2" />
          </svg>
          图片→aria2
        </button>
        <button type="button" data-tool="pair" title="选择或重新授权归档目录">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
          </svg>
          选目录
        </button>
        <span class="auth" part="auth">未授权目录</span>
      </div>

      <div class="status" part="status"></div>

      <div class="total" part="total" hidden>
        <div class="total-bar"><i></i></div>
        <div class="total-text">
          <span class="loaded"></span>
          <span class="speed"></span>
          <span class="source"></span>
        </div>
      </div>
    </div>

    <div class="main">
      <div class="list" part="list"></div>
      <p class="empty" hidden>这个 mod 没有可下载的文件</p>
    </div>
  </div>
`;
	var PanelElement = class extends HTMLElement {
		static observedAttributes = [];
		#list = null;
		#empty = null;
		#summary = null;
		#status = null;
		#statusTimer = 0;
		#account = null;
		#auth = null;
		#imagesAria2Button = null;
		#downloadAllButton = null;
		#total = null;
		#totalBar = null;
		#totalLoaded = null;
		#totalSpeed = null;
		#rows = new Map();
		#handleRowDownload = (event) => {
			const detail = event.detail;
			const fileId = detail?.row?.getAttribute("file-id") ?? "";
			event.stopPropagation();
			this.dispatchEvent(new CustomEvent(eventName("download"), {
				bubbles: true,
				composed: true,
				detail: {
					fileId,
					channel: detail?.channel ?? "browser",
					row: detail?.row
				}
			}));
		};
		#handleStatus = (event) => {
			const detail = event.detail;
			if (!detail?.text) return;
			this.setStatus(detail.text, detail.tone ?? "info");
		};
		#handleToolbarClick = (event) => {
			const tool = (event.target?.closest("button[data-tool]"))?.getAttribute("data-tool");
			if (!tool) return;
			this.dispatchEvent(new CustomEvent(eventName("toolbar"), {
				bubbles: true,
				composed: true,
				detail: { tool }
			}));
		};
		#handleGearClick = () => {
			this.dispatchEvent(new CustomEvent(eventName("toolbar"), {
				bubbles: true,
				composed: true,
				detail: { tool: "settings" }
			}));
		};
		constructor() {
			super();
			const root = this.attachShadow({ mode: "open" });
			root.append(PANEL_TEMPLATE.content.cloneNode(true));
			this.#list = root.querySelector(".list");
			this.#empty = root.querySelector(".empty");
			this.#summary = root.querySelector(".summary");
			this.#status = root.querySelector(".status");
			this.#account = root.querySelector(".account");
			this.#auth = root.querySelector(".auth");
			this.#imagesAria2Button = root.querySelector("button[data-tool=\"images-aria2\"]");
			this.#downloadAllButton = root.querySelector("button[data-tool=\"download-all\"]");
			this.#total = root.querySelector(".total");
			this.#totalBar = root.querySelector(".total-bar > i");
			this.#totalLoaded = root.querySelector(".total-text .loaded");
			this.#totalSpeed = root.querySelector(".total-text .speed");
		}
		connectedCallback() {
			this.addEventListener(eventName("file-download"), this.#handleRowDownload);
			this.addEventListener(eventName("status"), this.#handleStatus);
			(this.shadowRoot?.querySelector(".toolbar"))?.addEventListener("click", this.#handleToolbarClick);
			(this.shadowRoot?.querySelector(".gear"))?.addEventListener("click", this.#handleGearClick);
		}
		disconnectedCallback() {
			if (this.#statusTimer) {
				clearTimeout(this.#statusTimer);
				this.#statusTimer = 0;
			}
			this.removeEventListener(eventName("file-download"), this.#handleRowDownload);
			this.removeEventListener(eventName("status"), this.#handleStatus);
			(this.shadowRoot?.querySelector(".toolbar"))?.removeEventListener("click", this.#handleToolbarClick);
			(this.shadowRoot?.querySelector(".gear"))?.removeEventListener("click", this.#handleGearClick);
		}
		setLayout(layout) {
			this.setAttribute("layout", layout);
		}
		get layout() {
			return this.getAttribute("layout") === "landscape" ? "landscape" : "portrait";
		}
		setSummary(text) {
			if (this.#summary) this.#summary.textContent = text;
		}
		statusText() {
			return this.#status?.textContent ?? "";
		}
		setStatus(text, tone = "info") {
			if (!this.#status) return;
			this.#status.textContent = text;
			if (tone === "info") this.#status.removeAttribute("data-tone");
			else this.#status.setAttribute("data-tone", tone);
			if (this.#statusTimer) {
				clearTimeout(this.#statusTimer);
				this.#statusTimer = 0;
			}
			if (text && tone === "error") this.#statusTimer = window.setTimeout(() => {
				this.#statusTimer = 0;
				if (this.#status?.textContent === text) this.setStatus("");
			}, ERROR_LINGER_MS);
		}
		setAccountHidden(hidden) {
			if (this.#account) this.#account.hidden = hidden;
		}
		setAccount(name, role = "member") {
			if (!this.#account) return;
			const text = String(name ?? "").trim();
			this.#account.textContent = text || "未登录";
			if (text) {
				this.#account.setAttribute("data-login", "yes");
				this.#account.setAttribute("data-role", role);
			} else {
				this.#account.removeAttribute("data-login");
				this.#account.removeAttribute("data-role");
			}
		}
		setAuthState(state) {
			if (!this.#auth) return;
			const channel = state.channel ?? "fsa";
			if (channel === "none") {
				this.#auth.textContent = "此环境不支持归档目录";
				this.#auth.removeAttribute("data-ok");
				return;
			}
			if (channel === "gm") {
				this.#auth.textContent = state.folder ? `下载到：${state.folder}/` : "下载到浏览器下载目录";
				this.#auth.setAttribute("data-ok", "yes");
				return;
			}
			if (state.authorized) {
				this.#auth.textContent = state.folder ? `已授权：${state.folder}` : "已授权目录";
				this.#auth.setAttribute("data-ok", "yes");
				return;
			}
			if (state.expired) {
				this.#auth.textContent = state.folder ? `需重新授权：${state.folder}` : "需重新授权目录";
				this.#auth.removeAttribute("data-ok");
				return;
			}
			this.#auth.textContent = "未授权目录";
			this.#auth.removeAttribute("data-ok");
		}
		setAria2Ready(ready) {
			if (this.#imagesAria2Button) this.#imagesAria2Button.disabled = !ready;
		}
		setDownloadAll(label, disabled = false) {
			if (!this.#downloadAllButton) return;
			this.#downloadAllButton.hidden = !label;
			this.#downloadAllButton.disabled = !label || disabled;
			const text = this.#downloadAllButton.querySelector(".download-all-label");
			if (text && label) text.textContent = label;
		}
		setTotal(state) {
			if (!this.#total) return;
			this.#total.hidden = !state.active;
			if (!state.active) return;
			const percent = state.total > 0 ? Math.min(100, state.loaded / state.total * 100) : 0;
			if (this.#totalBar) {
				this.#totalBar.style.width = `${percent}%`;
				this.#totalBar.style.background = progressGradient(percent);
			}
			if (this.#totalLoaded) {
				const size = state.total > 0 ? `${formatBytes(state.loaded)} / ${formatBytes(state.total)}` : formatBytes(state.loaded);
				this.#totalLoaded.textContent = state.sourceLabel ? `${state.sourceLabel} · ${size}` : size;
			}
			if (this.#totalSpeed) this.#totalSpeed.textContent = state.speedLabel;
		}
		setFiles(files) {
			if (!this.#list) return;
			const keep = new Set(files.map((file) => file.fileId));
			for (const [fileId, row] of this.#rows) {
				if (keep.has(fileId)) continue;
				row.remove();
				this.#rows.delete(fileId);
			}
			for (const file of files) {
				let row = this.#rows.get(file.fileId);
				if (!row) {
					row = document.createElement(tag("file-row"));
					row.setAttribute("file-id", file.fileId);
					this.#rows.set(file.fileId, row);
					this.#list.append(row);
				}
				row.setInfo(file);
			}
			if (this.#empty) this.#empty.hidden = files.length > 0;
		}
		rowOf(fileId) {
			return this.#rows.get(fileId);
		}
	};
	if (!customElements.get(tag("panel"))) customElements.define(tag("panel"), PanelElement);
	function parseRetryAfterMs(headerValue, now = Date.now()) {
		const raw = String(headerValue ?? "").trim();
		if (!raw) return 0;
		if (/^\d+$/.test(raw)) {
			const seconds = Number.parseInt(raw, 10);
			return Number.isFinite(seconds) ? Math.max(0, seconds * 1e3) : 0;
		}
		const when = Date.parse(raw);
		if (!Number.isFinite(when)) return 0;
		return Math.max(0, when - now);
	}
	var DownloadUrlError = class extends Error {
		code;
		retryAfterMs;
		constructor(code, message, retryAfterMs = 0) {
			super(message);
			this.name = "DownloadUrlError";
			this.code = code;
			this.retryAfterMs = retryAfterMs;
		}
	};
	var GENERATE_PATH = "/Core/Libs/Common/Managers/Downloads?GenerateDownloadUrl";
	var FILE_PAGE_PATH = (domain, modId, fileId) => `/${encodeURIComponent(domain)}/mods/${modId}?tab=files&file_id=${encodeURIComponent(fileId)}&nmm=1`;
	function decodeDownloadUrl(raw) {
		return String(raw ?? "").replace(/\\\//g, "/").replace(/&amp;/g, "&").replace(/&#38;/g, "&").replace(/\\u0026/gi, "&");
	}
	function extractDownloadUrl(html) {
		for (const pattern of [
			/const downloadUrl\s*=\s*['"]([^'"]+)['"]/,
			/id="slowDownloadButton"[^>]*data-download-url="([^"]+)"/,
			/data-download-url\s*=\s*["']([^"']+)["']/,
			/href\s*=\s*["'](nxm:\/\/[^"']+)["']/i
		]) {
			const matched = pattern.exec(html);
			if (matched?.[1]) return decodeDownloadUrl(matched[1]);
		}
		return "";
	}
	var defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
	async function generateDownloadUrl(deps, fileId, gameId) {
		const doFetch = deps.fetchImpl ?? fetch;
		let response;
		try {
			response = await doFetch(GENERATE_PATH, {
				method: "POST",
				credentials: "include",
				headers: {
					"Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
					"X-Requested-With": "XMLHttpRequest"
				},
				body: `fid=${encodeURIComponent(fileId)}&game_id=${encodeURIComponent(gameId)}`
			});
		} catch {
			throw new DownloadUrlError("NETWORK", "网络错误，无法连接 Nexus");
		}
		if (!response.ok) {
			if (response.status === 401 || response.status === 403) throw new DownloadUrlError("FORBIDDEN", "没有下载权限（登录失效、需要 Premium，或作者未开放该文件）");
			if (response.status === 429) {
				const retryAfterMs = parseRetryAfterMs(response.headers?.get?.("retry-after"));
				throw new DownloadUrlError("RATE_LIMIT", retryAfterMs ? `请求过于频繁，站点已限流（建议 ${Math.ceil(retryAfterMs / 1e3)} 秒后再试）` : "请求过于频繁，站点已限流", retryAfterMs);
			}
			throw new DownloadUrlError("API", `生成下载链接失败（HTTP ${response.status}）`);
		}
		let payload;
		try {
			payload = await response.json();
		} catch {
			throw new DownloadUrlError("API", "接口返回的不是有效 JSON");
		}
		const url = String(payload?.url ?? "");
		if (!url) throw new DownloadUrlError("API", "接口没有返回下载地址");
		return url;
	}
	async function resolveDownloadUrl(deps, params) {
		if (!params.gameId) throw new DownloadUrlError("NO_GAME", "缺少游戏标识，无法换下载地址");
		let apiError = null;
		try {
			return await generateDownloadUrl(deps, params.fileId, params.gameId);
		} catch (error) {
			apiError = error;
			if (apiError.code === "NETWORK") {
				await (deps.sleep ?? defaultSleep)(800);
				try {
					return await generateDownloadUrl(deps, params.fileId, params.gameId);
				} catch (retryError) {
					apiError = retryError;
				}
			}
		}
		const doFetch = deps.fetchImpl ?? fetch;
		let status = 0;
		let html = "";
		let retryAfterMs = 0;
		try {
			const response = await doFetch(FILE_PAGE_PATH(params.domain, params.modId, params.fileId), { credentials: "include" });
			status = response.status;
			if (response.status === 429) retryAfterMs = parseRetryAfterMs(response.headers?.get?.("retry-after"));
			html = response.ok ? await response.text() : "";
		} catch {
			throw new DownloadUrlError("NETWORK", "网络错误，无法打开文件页");
		}
		if (!html) {
			if (status === 429) throw new DownloadUrlError("RATE_LIMIT", retryAfterMs ? `请求过于频繁，站点已限流（建议 ${Math.ceil(retryAfterMs / 1e3)} 秒后再试）` : "请求过于频繁，站点已限流", retryAfterMs);
			if (status === 401 || status === 403) throw new DownloadUrlError("FORBIDDEN", "没有下载权限（登录失效、需要 Premium，或作者未开放该文件）");
			if (apiError) throw apiError;
			throw new DownloadUrlError("API", `文件页返回空内容（HTTP ${status}）`);
		}
		if (html.includes("class=\"replaced-login-link\"")) throw new DownloadUrlError("AUTH", "请先登录 Nexus Mods 账号");
		if (html.includes("Just a moment")) throw new DownloadUrlError("CLOUDFLARE", "触发了 Cloudflare 校验，请手动打开该文件页完成校验后再试");
		if (html.includes("temporarily suspended")) throw new DownloadUrlError("RATE_LIMIT", "站点临时限制了下载，请稍后再试");
		const url = extractDownloadUrl(html);
		if (!url) {
			if (apiError) throw apiError;
			throw new DownloadUrlError("NO_URL", "未取到下载地址（该文件可能需要手动确认或 Premium）");
		}
		return url;
	}
	function splitIntoBatches(items, size) {
		const batchSize = Math.max(1, Math.floor(size) || 1);
		const batches = [];
		for (let index = 0; index < items.length; index += batchSize) batches.push(items.slice(index, index + batchSize));
		return batches;
	}
	var IMAGE_EXTENSION = /\.(png|jpe?g|webp|gif|bmp|avif)$/i;
	function isImageUrl(candidate) {
		const url = String(candidate ?? "").trim();
		if (!url || /^data:/i.test(url)) return false;
		const pathOnly = url.split("?")[0];
		if (!IMAGE_EXTENSION.test(pathOnly)) return false;
		if (/\/thumbnails\//i.test(pathOnly)) return false;
		return true;
	}
	function collectImageUrls(options = {}) {
		const root = options.root ?? document;
		const seen = new Set();
		const urls = [];
		const push = (candidate) => {
			const url = String(candidate ?? "").trim();
			if (!isImageUrl(url) || seen.has(url)) return;
			seen.add(url);
			urls.push(url);
		};
		root.querySelectorAll("ul.thumbgallery li.thumb[data-src], .thumbgallery .thumb[data-src]").forEach((element) => push(element.getAttribute("data-src")));
		push(options.pictureUrl);
		const limit = Math.max(0, Math.trunc(options.limit ?? 0));
		return limit > 0 ? urls.slice(0, limit) : urls;
	}
	function imageFileName(url, index) {
		const leaf = fileNameFromUrl(url);
		if (leaf && IMAGE_EXTENSION.test(leaf.split("?")[0])) return leaf;
		return `image-${index + 1}.jpg`;
	}
	var BATCH_GAP_MS = 300;
	var GM_IMAGE_GAP_MS = 400;
	function createImageBatch(deps) {
		const { panel, settings } = deps;
		const sentUrls = new Set();
		const targetFolder = () => {
			const folder = deps.folder();
			return settings.imageFolder ? `${folder}/images` : folder;
		};
		async function collect() {
			const urls = await deps.collect();
			return Array.isArray(urls) ? urls.filter(Boolean) : [];
		}
		async function download() {
			if (deps.channel === "none") {
				panel.setStatus("当前环境既没有目录选择器也没有下载接口，图片批量不可用", "error");
				return;
			}
			const urls = await collect();
			if (!urls.length) {
				panel.setStatus("这个页面没找到可下载的图片", "error");
				return;
			}
			if (deps.channel === "gm") {
				await downloadViaGmFolder(urls);
				return;
			}
			const root = await deps.ensureDirectory();
			if (!root.handle) {
				panel.setStatus(root.reason === "never" ? "批量存图前需要先选一次归档目录（点工具条的「选目录」）" : "归档目录权限已失效，请点「选目录」重新授权", "error");
				return;
			}
			const directory = root.handle;
			const folder = targetFolder();
			let saved = 0;
			for (let index = 0; index < urls.length; index += 1) {
				panel.setStatus(`下载图片 ${index + 1}/${urls.length}…`);
				try {
					await deps.downloadFile(directory, {
						url: urls[index],
						directoryPath: folder,
						fileName: imageFileName(urls[index], index)
					}, {});
					saved += 1;
				} catch (error) {
					panel.setStatus(`第 ${index + 1} 张失败：${error?.message ?? String(error)}`, "error");
				}
			}
			panel.setStatus(saved ? `图片已存 ${saved}/${urls.length} 张 → ${folder}` : "图片下载失败", saved ? "ok" : "error");
		}
		async function downloadViaGmFolder(urls) {
			const folder = targetFolder();
			let saved = 0;
			for (let index = 0; index < urls.length; index += 1) {
				panel.setStatus(`下载图片 ${index + 1}/${urls.length}…`);
				const fallbackName = imageFileName(urls[index], index);
				try {
					const probed = await probeFileName(urls[index], fallbackName);
					await downloadViaGm(urls[index], `${folder}/${sanitizeFileName(probed, fallbackName)}`);
					saved += 1;
				} catch (error) {
					panel.setStatus(`第 ${index + 1} 张失败：${error?.message ?? String(error)}`, "error");
				}
				if (index < urls.length - 1) await new Promise((resolve) => setTimeout(resolve, GM_IMAGE_GAP_MS));
			}
			panel.setStatus(saved ? `图片已存 ${saved}/${urls.length} 张 → ${folder}` : "图片下载失败", saved ? "ok" : "error");
		}
		async function sendToAria2() {
			const sender = deps.aria2.sender;
			if (!sender) {
				panel.setStatus("先在设置里填 aria2 地址", "error");
				return;
			}
			if (!deps.aria2.ready()) {
				panel.setStatus("aria2 连不上：请检查设置里的地址与 token", "error");
				return;
			}
			const collected = await collect();
			if (!collected.length) {
				panel.setStatus("这个页面没找到可下载的图片", "error");
				return;
			}
			const urls = collected.filter((url) => !sentUrls.has(url));
			if (!urls.length) {
				panel.setStatus(`这 ${collected.length} 张图片已经交给过 aria2，未重复发送`, "info");
				return;
			}
			const root = settings.archiveRoot.trim().replace(/\/+$/, "");
			const folder = targetFolder();
			const dir = root ? `${root}/${folder}` : void 0;
			const batches = splitIntoBatches(urls, imageBatchLimit());
			let sent = 0;
			for (let index = 0; index < batches.length; index += 1) {
				panel.setStatus(`发送图片 ${sent}/${urls.length}…`);
				for (const url of batches[index]) try {
					await sender.send({
						url,
						dir,
						out: imageFileName(url, sent)
					});
					sentUrls.add(url);
					sent += 1;
				} catch (error) {
					panel.setStatus(`第 ${sent + 1} 张发送失败：${error?.message ?? String(error)}`, "error");
				}
				if (index < batches.length - 1) await new Promise((resolve) => setTimeout(resolve, BATCH_GAP_MS));
			}
			panel.setStatus(`已交给 aria2 ${sent}/${urls.length} 张图片${dir ? `（${dir}）` : ""}`, sent === urls.length ? "ok" : "error");
		}
		return {
			download,
			sendToAria2,
			count: async () => (await collect()).length
		};
	}
	var GAME_BY_DOMAIN_QUERY = `query GameByDomain($domain: String!) {
  game(domainName: $domain) {
    id
    name
    domainName
  }
}`;
	var MOD_FILES_QUERY = `query ModFiles($modId: ID!, $gameId: ID!) {
  modFiles(modId: $modId, gameId: $gameId) {
    fileId name version sizeInBytes category primary totalDownloads uri
  }
}`;
	var COLLECTION_MODS_QUERY = `query CollectionRevisionMods($slug: String!, $domain: String) {
  collectionRevision(slug: $slug, domainName: $domain, viewAdultContent: true) {
    modCount revisionNumber totalSize
    collection {
      id name slug
      tileImage { url }
      media {
        ... on CollectionImage { url order }
      }
    }
    modFiles {
      optional
      fileId
      file { name sizeInBytes mod { modId name pictureUrl game { id domainName name } } }
    }
  }
}`;
	function createGqlTransport(options = {}) {
		const endpoint = options.endpoint ?? "https://api.nexusmods.com/v2/graphql";
		const doFetch = options.fetchImpl ?? fetch;
		return async (query, variables, operationName) => {
			const response = await doFetch(endpoint, {
				method: "POST",
				headers: {
					"content-type": "application/json",
					"x-graphql-operationname": operationName
				},
				credentials: "include",
				body: JSON.stringify({
					query,
					variables,
					operationName
				})
			});
			if (!response.ok) throw new Error(`取文件列表失败：HTTP ${response.status}`);
			const envelope = await response.json();
			if (envelope.errors && envelope.errors.length) throw new Error(envelope.errors[0].message || "GraphQL 返回错误");
			return envelope.data;
		};
	}
	function toNumber(value) {
		const parsed = typeof value === "number" ? value : Number.parseInt(String(value ?? ""), 10);
		return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
	}
	function normalizeModFiles(raw) {
		return (Array.isArray(raw) ? raw : []).map((entry) => {
			const record = entry ?? {};
			const fileId = String(record.fileId ?? "").trim();
			if (!fileId) return null;
			return {
				fileId,
				name: String(record.name ?? "").trim(),
				version: String(record.version ?? "").trim(),
				sizeInBytes: toNumber(record.sizeInBytes),
				category: String(record.category ?? ""),
				primary: Boolean(record.primary),
				totalDownloads: toNumber(record.totalDownloads),
				uri: String(record.uri ?? "")
			};
		}).filter((entry) => entry !== null);
	}
	async function fetchModFiles(transport, modId, gameId) {
		if (!modId || !gameId) throw new Error("缺少 mod 或游戏标识");
		return normalizeModFiles((await transport(MOD_FILES_QUERY, {
			modId: String(modId),
			gameId: String(gameId)
		}, "ModFiles"))?.modFiles);
	}
	var MOD_NAME_QUERY = `query ModName($modId: ID!, $gameId: ID!) {
  mod(modId: $modId, gameId: $gameId) {
    name
    viewerDownloaded
    pictureUrl
  }
}`;
	async function fetchDetailFiles(transport, domain, modId) {
		if (!domain) throw new Error("缺少游戏域名");
		if (!modId) throw new Error("缺少 mod 标识");
		const gameData = await transport(GAME_BY_DOMAIN_QUERY, { domain }, "GameByDomain");
		const gameId = String(gameData?.game?.id ?? "");
		if (!gameId) throw new Error(`未找到游戏：${domain}`);
		const gameName = String(gameData?.game?.name ?? "").trim();
		const [modData, files] = await Promise.all([transport(MOD_NAME_QUERY, {
			modId: String(modId),
			gameId
		}, "ModName").catch(() => null), fetchModFiles(transport, modId, gameId)]);
		return {
			gameId,
			gameName,
			modName: String(modData?.mod?.name ?? "").trim(),
			viewerDownloaded: Boolean(modData?.mod?.viewerDownloaded),
			pictureUrl: String(modData?.mod?.pictureUrl ?? "").trim(),
			files
		};
	}
	var VIEWER_QUERY = `query Viewer($id: Int!) {
  user(id: $id) {
    name
    memberId
    membershipRoles
    roles
  }
}`;
	async function fetchViewer(transport, memberId) {
		if (!memberId) throw new Error("缺少账号标识");
		const user = (await transport(VIEWER_QUERY, { id: memberId }, "Viewer"))?.user;
		if (!user) throw new Error("取不到账号信息");
		return {
			name: String(user.name ?? "").trim(),
			membershipRoles: user.membershipRoles,
			roles: user.roles
		};
	}
	async function fetchCollection(transport, slug, domain) {
		if (!slug) throw new Error("缺少合集标识");
		const revision = (await transport(COLLECTION_MODS_QUERY, {
			slug,
			domain
		}, "CollectionRevisionMods"))?.collectionRevision;
		if (!revision) throw new Error(`未找到合集：${slug}`);
		const rawFiles = Array.isArray(revision.modFiles) ? revision.modFiles : [];
		const files = [];
		let gameId = "";
		let gameName = "";
		for (const raw of rawFiles) {
			const fileId = String(raw.fileId ?? "").trim();
			const modId = Number.parseInt(String(raw.file?.mod?.modId ?? ""), 10);
			if (!fileId || !Number.isFinite(modId) || modId <= 0) continue;
			gameId ||= String(raw.file?.mod?.game?.id ?? "");
			gameName ||= String(raw.file?.mod?.game?.name ?? "");
			files.push({
				fileId,
				modId,
				modName: String(raw.file?.mod?.name ?? "").trim() || `Mod ${modId}`,
				fileName: String(raw.file?.name ?? "").trim(),
				sizeInBytes: Number.parseInt(String(raw.file?.sizeInBytes ?? "0"), 10) || 0,
				optional: Boolean(raw.optional)
			});
		}
		if (!files.length) throw new Error("合集里没有可下载的文件");
		const mediaRaw = Array.isArray(revision.collection?.media) ? revision.collection.media : [];
		const imageUrls = [];
		for (const entry of mediaRaw) {
			const url = String(entry?.url ?? "").trim();
			if (url && !imageUrls.includes(url)) imageUrls.push(url);
		}
		const cover = String(revision.collection?.tileImage?.url ?? "").trim();
		if (cover && !imageUrls.includes(cover)) imageUrls.push(cover);
		return {
			gameId,
			gameName,
			collectionName: String(revision.collection?.name ?? "").trim() || slug,
			collectionSlug: String(revision.collection?.slug ?? "").trim() || slug,
			revisionNumber: Number.parseInt(String(revision.revisionNumber ?? "1"), 10) || 1,
			modCount: Number.parseInt(String(revision.modCount ?? files.length), 10) || files.length,
			totalSize: Number.parseInt(String(revision.totalSize ?? "0"), 10) || files.reduce((sum, file) => sum + file.sizeInBytes, 0),
			imageUrls,
			files
		};
	}
	function pickViewerName(root = document) {
		const node = root.querySelector(".user-profile-menu-username");
		if (!node) return "";
		const title = (node.getAttribute("title") ?? "").trim();
		const text = (node.textContent ?? "").trim();
		return title || text;
	}
	function pickViewerRoleText(root = document) {
		return (root.querySelector(".user-profile-menu-role")?.textContent ?? "").trim();
	}
	function roleOf(roleText) {
		const text = String(roleText ?? "").toLowerCase();
		if (text.includes("premium")) return "premium";
		if (text.includes("supporter")) return "supporter";
		if (text.includes("author")) return "author";
		return "member";
	}
	function pickViewer(root = document) {
		return {
			name: pickViewerName(root),
			role: roleOf(pickViewerRoleText(root))
		};
	}
	var AVATAR_MEMBER_ID = /avatars\.nexusmods\.com\/(\d+)\//i;
	function pickViewerMemberId(root = document) {
		const image = root.querySelector("button#profile-menu img, .user-profile-menu-info img.profile-pic, img[data-testid=\"profile-image\"]");
		const matched = AVATAR_MEMBER_ID.exec(image?.getAttribute("src") ?? "");
		return matched ? Number.parseInt(matched[1], 10) : 0;
	}
	function roleOfMembershipRoles(membershipRoles, roles = []) {
		const all = [...Array.isArray(membershipRoles) ? membershipRoles : [], ...Array.isArray(roles) ? roles : []].map((entry) => String(entry ?? "").toLowerCase()).filter(Boolean);
		if (all.some((entry) => entry.includes("premium"))) return "premium";
		if (all.some((entry) => entry.includes("supporter"))) return "supporter";
		if (all.some((entry) => entry.includes("author"))) return "author";
		return "member";
	}
	async function resolveViewer(transport) {
		const local = pickViewer();
		if (local.name) return local;
		const memberId = pickViewerMemberId();
		if (!memberId) return local;
		try {
			const user = await fetchViewer(transport, memberId);
			return {
				name: user.name,
				role: roleOfMembershipRoles(user.membershipRoles, user.roles)
			};
		} catch {
			return local;
		}
	}
	function buildFileName(file, resolvedUrl) {
		const fromUrl = fileNameFromUrl(resolvedUrl);
		if (/\.[A-Za-z0-9]{1,8}$/.test(fromUrl)) return sanitizeFileName(fromUrl, `file-${file.fileId}.zip`);
		return `${sanitizeFileName(file.name, `file-${file.fileId}`)}${extensionOf(fromUrl) || extensionOf(file.uri ?? "") || ".zip"}`;
	}
	function describeError(error) {
		if (error instanceof DownloadUrlError) return error.message;
		const code = error?.code;
		if (code) return String(error.message || code);
		return (error?.message ?? String(error)) || "下载失败";
	}
	var ARIA2_PROBE_TIMEOUT_MS = 5e3;
	var BACKFILL_HARD_LIMIT = 2e3;
	var AUTO_BACKFILL_LOOKBACK = 100;
	var REPEAT_GUARD_MS = 3e4;
	async function probeAria2(url, token) {
		const timeout = new Promise((_resolve, reject) => {
			setTimeout(() => reject(new Error("探测超时")), ARIA2_PROBE_TIMEOUT_MS);
		});
		try {
			await Promise.race([ping(createGmPost(), {
				url,
				token
			}), timeout]);
			return true;
		} catch {
			return false;
		}
	}
	function toClaimFiles(files) {
		return files.map((file) => ({
			fileId: file.fileId,
			name: file.name,
			version: file.version ?? "",
			...file.uri ? { uri: file.uri } : {},
			...file.modId ? { modId: file.modId } : {}
		}));
	}
	async function mountFilePanel(container, source, deps = {}) {
		const transport = deps.gqlTransport ?? createGqlTransport({ fetchImpl: deps.fetchImpl });
		const downloadFile = deps.downloadFile ?? downloadWithRetry;
		const pickDirectory = deps.pickDirectory ?? (() => {
			const picker = pickerApi();
			if (!picker) throw new Error("当前环境不提供目录选择器");
			return picker({
				id: scopedId("archive"),
				mode: "readwrite"
			});
		});
		const archiveChannel = canPickDirectory() ? "fsa" : hasGmDownloadApi() ? "gm" : "none";
		const panel = document.createElement(tag("panel"));
		container.append(panel);
		function applyLayout() {
			panel.setLayout(window.innerWidth > window.innerHeight ? "landscape" : "portrait");
		}
		applyLayout();
		window.addEventListener("resize", applyLayout);
		window.addEventListener("orientationchange", applyLayout);
		let currentFiles = [];
		let gameId = "";
		let activeDirectory = null;
		const fileNameCache = new Map();
		function fileNameFor(file, resolvedUrl) {
			const cached = fileNameCache.get(file.fileId);
			if (cached) return cached;
			const name = buildFileName(file, resolvedUrl);
			fileNameCache.set(file.fileId, name);
			return name;
		}
		let rememberedHandle = null;
		let rootExpired = false;
		panel.setSummary("正在读取文件列表…");
		resolveViewer(transport).then((viewer) => panel.setAccount(viewer.name, viewer.role));
		const settings = {
			...DEFAULT_SETTINGS,
			...deps.settings ?? loadSettings()
		};
		let aria2State = settings.aria2Url ? "offline" : "hidden";
		panel.setAria2Ready(false);
		const aria2Sender = deps.aria2Sender !== void 0 ? deps.aria2Sender : settings.aria2Url ? createSender(createGmPost(), {
			url: settings.aria2Url,
			token: settings.aria2Token
		}, { connections: aria2Connections() }) : null;
		const aria2Tasks = new Map();
		let filesReady = false;
		let aria2Connected = false;
		function maybeClaimActiveTasks() {
			if (!filesReady || !aria2Connected) return;
			claimActiveTasks();
			backfillAll({
				silent: true,
				limit: AUTO_BACKFILL_LOOKBACK,
				onlyCurrentMod: true
			});
		}
		let aria2Probed = false;
		function applyAria2Reachable(reachable) {
			aria2Probed = true;
			aria2State = reachable ? "ready" : "offline";
			aria2Connected = reachable;
			panel.setAria2Ready(reachable);
			if (currentFiles.length) renderRows(currentFiles);
			if (!reachable) {
				if (!/正在下载|已交给 aria2|已发起|正在获取下载地址/.test(panel.statusText())) panel.setStatus("aria2 连不上：稍后点面板「刷新」可重试", "info");
				return;
			}
			maybeClaimActiveTasks();
		}
		async function refreshAria2() {
			if (!settings.aria2Url) return;
			applyAria2Reachable(await (deps.probeAria2 ?? (() => probeAria2(settings.aria2Url, settings.aria2Token)))().catch(() => false));
		}
		if (deps.aria2Ready !== void 0) applyAria2Reachable(deps.aria2Ready);
		else if (settings.aria2Url) refreshAria2();
		function syncAuthState() {
			panel.setAuthState({
				channel: archiveChannel,
				authorized: Boolean(activeDirectory),
				expired: rootExpired,
				folder: currentFiles.length ? source.folderFor(currentFiles[0]) : ""
			});
		}
		const activeTasks = new Map();
		const totalMeter = new SpeedMeter();
		let lastTotalAt = 0;
		const dockLike = container;
		function refreshTotal(force = false) {
			const now = Date.now();
			if (!force && now - lastTotalAt < 500) return;
			lastTotalAt = now;
			let loaded = 0;
			let total = 0;
			let browserCount = 0;
			let aria2Count = 0;
			for (const task of activeTasks.values()) {
				loaded += task.loaded;
				total += task.total;
				if (task.source === "aria2") aria2Count += 1;
				else browserCount += 1;
			}
			const active = activeTasks.size > 0;
			const speed = active ? totalMeter.push(loaded) : 0;
			const speedLabel = active ? formatSpeed(speed) : "";
			panel.setTotal({
				active,
				loaded,
				total,
				speedLabel,
				sourceLabel: formatSourceLabel(browserCount, aria2Count)
			});
			dockLike.setDownloadState?.({
				active,
				percent: total > 0 ? Math.min(100, Math.round(loaded / total * 100)) : 0,
				speedLabel
			});
		}
		function trackTask(fileId, loaded, total, source = "browser") {
			activeTasks.set(fileId, {
				loaded,
				total,
				source
			});
			refreshTotal();
		}
		function untrackTask(fileId) {
			if (!activeTasks.delete(fileId)) return;
			if (!activeTasks.size) totalMeter.reset();
			refreshTotal(true);
		}
		function isDownloaded(file) {
			if (activeTasks.has(file.fileId) || aria2Tasks.has(file.fileId)) return false;
			return Boolean(loadDownloaded()[file.fileId]) || Boolean(file.downloaded);
		}
		function renderRows(files) {
			panel.setFiles(files.map((file) => ({
				fileId: file.fileId,
				name: file.name || `文件 ${file.fileId}`,
				version: file.version,
				note: file.note,
				sizeLabel: file.sizeInBytes ? formatBytes(file.sizeInBytes) : "",
				category: file.category,
				downloaded: isDownloaded(file),
				aria2State
			})));
			panel.setSummary(source.summary());
		}
		function modIdOf(file) {
			const modId = source.modIdFor(file);
			if (!Number.isFinite(modId) || modId <= 0) throw new Error("这个文件没有对应的 mod，无法取下载地址");
			return modId;
		}
		async function reload() {
			panel.setStatus("正在读取文件列表…");
			if (settings.aria2Url && aria2Probed && aria2State === "offline") refreshAria2();
			try {
				const loaded = await source.load();
				currentFiles = loaded.files;
				gameId = loaded.gameId;
				renderRows(currentFiles);
				syncAuthState();
				panel.setStatus("");
				filesReady = true;
				maybeClaimActiveTasks();
			} catch (error) {
				panel.setSummary("读取失败");
				panel.setStatus(describeError(error), "error");
			}
		}
		async function restoreDirectory() {
			if (archiveChannel !== "fsa" || activeDirectory) return;
			const handle = await loadRootHandle();
			if (!handle) return;
			if (await hasRootPermission(handle)) {
				activeDirectory = handle;
				rememberedHandle = handle;
				rootExpired = false;
			} else {
				rememberedHandle = handle;
				rootExpired = true;
			}
			syncAuthState();
		}
		async function ensureRoot() {
			if (activeDirectory) return {
				handle: activeDirectory,
				reason: "ok"
			};
			const handle = rememberedHandle ?? await loadRootHandle();
			if (!handle) return {
				handle: null,
				reason: "never"
			};
			if (await hasRootPermission(handle) || await requestRootPermission(handle)) {
				activeDirectory = handle;
				rememberedHandle = handle;
				rootExpired = false;
				syncAuthState();
				return {
					handle,
					reason: "ok"
				};
			}
			rememberedHandle = handle;
			rootExpired = true;
			syncAuthState();
			return {
				handle: null,
				reason: "denied"
			};
		}
		const imageBatch = createImageBatch({
			panel,
			settings,
			collect: () => source.images?.() ?? [],
			folder: () => source.imageFolder?.() ?? (currentFiles.length ? source.folderFor(currentFiles[0]) : ""),
			ensureDirectory: ensureRoot,
			downloadFile,
			get aria2() {
				return {
					sender: aria2Sender,
					ready: () => aria2State === "ready"
				};
			},
			channel: archiveChannel
		});
		async function pickRoot() {
			try {
				const handle = await pickDirectory();
				activeDirectory = handle;
				rememberedHandle = handle;
				rootExpired = false;
				if (!await saveRootHandle(handle)) panel.setStatus("目录已选，但浏览器没能记住（刷新后需重选）", "info");
				syncAuthState();
				return handle;
			} catch (error) {
				if (error?.name === "AbortError") {
					panel.setStatus("已取消目录授权");
					return null;
				}
				panel.setStatus(describeError(error), "error");
				return null;
			}
		}
		async function resolveChannel() {
			if (archiveChannel !== "fsa") return {
				channel: archiveChannel,
				directory: null
			};
			const root = await ensureRoot();
			if (root.handle) return {
				channel: "fsa",
				directory: root.handle
			};
			if (root.reason === "never") {
				const picked = await pickRoot();
				if (picked) return {
					channel: "fsa",
					directory: picked
				};
				return {
					channel: "none",
					directory: null
				};
			}
			const fallbackChannel = hasGmDownloadApi() ? "gm" : "none";
			panel.setStatus(fallbackChannel === "gm" ? "归档目录权限已失效，本次交给浏览器下载：请点工具条的「选目录」重新授权" : "归档目录权限已失效，请点工具条的「选目录」重新授权", "error");
			return {
				channel: fallbackChannel,
				directory: null
			};
		}
		const recentDownloads = new Map();
		let paused = false;
		let stopped = false;
		let browserController = null;
		let downloadingFileId = null;
		let interruptedFileId = null;
		let singleInterrupt = null;
		function isTooSoon(fileId) {
			const last = recentDownloads.get(fileId);
			return last !== void 0 && Date.now() - last < REPEAT_GUARD_MS;
		}
		async function startDownload(file, row) {
			if (isTooSoon(file.fileId)) {
				panel.setStatus("刚刚已发起过同一个文件，请稍候再试", "info");
				return;
			}
			recentDownloads.set(file.fileId, Date.now());
			row?.setAttribute("state", "downloading");
			row?.setProgress(0, "准备中…");
			panel.setStatus("正在获取下载地址…");
			trackTask(file.fileId, 0, file.sizeInBytes || 0, "browser");
			try {
				const target = await resolveChannel();
				const url = await resolveDownloadUrl({ fetchImpl: deps.fetchImpl }, {
					domain: "",
					modId: modIdOf(file),
					fileId: file.fileId,
					gameId
				});
				const fileName = fileNameFor(file, url);
				const folder = source.folderFor(file);
				if (target.channel === "fsa" && target.directory) {
					panel.setStatus("正在下载…");
					browserController = new AbortController();
					downloadingFileId = file.fileId;
					const result = await downloadFile(target.directory, {
						url,
						directoryPath: folder,
						fileName,
						totalBytes: file.sizeInBytes || void 0
					}, {
						signal: browserController.signal,
						onProgress: (done, total) => {
							const percent = percentOf(done, total);
							row?.setProgress(percent, `${formatBytes(done)} / ${formatBytes(total)} · ${percent}%`);
							trackTask(file.fileId, done, total, "browser");
						},
						onRetry: (attempt, maxAttempts, reason) => {
							panel.setStatus(`第 ${attempt}/${maxAttempts} 次重试（${reason}）`, "info");
						}
					});
					browserController = null;
					downloadingFileId = null;
					markDownloaded(file.fileId);
					row?.setAttribute("state", "done");
					untrackTask(file.fileId);
					renderRows(currentFiles);
					panel.setStatus(`已保存：${folder}/${result.fileName}`, "ok");
					return;
				}
				if (target.channel === "gm") {
					const probedName = sanitizeFileName(await probeFileName(url, fileName, deps.fetchImpl), fileName);
					await downloadViaGm(url, `${folder}/${probedName}`);
					markDownloaded(file.fileId);
					row?.setAttribute("state", "done");
					untrackTask(file.fileId);
					renderRows(currentFiles);
					panel.setStatus(`已交给浏览器下载：${folder}/${probedName}`, "ok");
					return;
				}
				const fallbackResult = await downloadWithoutArchive(url, fileName);
				if (!fallbackResult.ok) throw new Error(fallbackResult.message);
				markDownloaded(file.fileId);
				row?.setAttribute("state", "done");
				untrackTask(file.fileId);
				renderRows(currentFiles);
				panel.setStatus(fallbackResult.message, "ok");
			} catch (error) {
				browserController = null;
				downloadingFileId = null;
				untrackTask(file.fileId);
				if (singleInterrupt && interruptedFileId === file.fileId) {
					const reason = singleInterrupt;
					singleInterrupt = null;
					interruptedFileId = null;
					row?.setAttribute("state", "idle");
					row?.setProgress(0, reason === "pause" ? "已暂停" : "已停止");
					panel.setStatus(reason === "pause" ? "已暂停这一行：点「一键下载」可从断点续" : "已停止这一行", "info");
					return;
				}
				if (paused || stopped) {
					interruptedFileId = paused ? file.fileId : null;
					row?.setAttribute("state", "idle");
					row?.setProgress(0, paused ? "已暂停" : "已停止");
					panel.setStatus(paused ? "已暂停这一行：点「一键下载」可从断点续" : "已停止这一行", "info");
					return;
				}
				recentDownloads.delete(file.fileId);
				row?.setAttribute("state", "error");
				panel.setStatus(describeError(error), "error");
			}
		}
		async function resumeOne(fileId) {
			const entry = aria2Tasks.get(fileId);
			if (!entry || !aria2Sender) {
				panel.setStatus("这一行没有可继续的任务", "info");
				return;
			}
			const ok = await aria2Sender.unpause(entry.gid).then(() => true).catch(() => false);
			if (ok) panel.rowOf(fileId)?.removeAttribute("paused");
			panel.setStatus(ok ? `已继续（gid ${entry.gid}）` : "继续失败：aria2 拒绝了请求", ok ? "info" : "error");
		}
		async function pauseOne(fileId) {
			const entry = aria2Tasks.get(fileId);
			if (entry && aria2Sender) {
				const ok = await aria2Sender.pause(entry.gid).then(() => true).catch(() => false);
				panel.setStatus(ok ? `已暂停（gid ${entry.gid}）` : "暂停失败：aria2 拒绝了请求", ok ? "info" : "error");
				return;
			}
			if (browserController && downloadingFileId === fileId) {
				singleInterrupt = "pause";
				interruptedFileId = fileId;
				browserController.abort();
				return;
			}
			panel.setStatus("这一行现在没有在跑的任务", "info");
		}
		async function stopOne(fileId) {
			const entry = aria2Tasks.get(fileId);
			if (entry) {
				entry.stop();
				aria2Tasks.delete(fileId);
				await aria2Sender?.remove(entry.gid).catch(() => void 0);
				untrackTask(fileId);
				const row = panel.rowOf(fileId);
				row?.setAttribute("state", "idle");
				row?.setProgress(0, "已停止");
				panel.setStatus("已停止，并移除了 aria2 任务", "info");
				return;
			}
			if (browserController && downloadingFileId === fileId) {
				singleInterrupt = "stop";
				browserController.abort();
				return;
			}
			panel.setStatus("这一行现在没有在跑的任务", "info");
		}
		async function pauseAll() {
			paused = true;
			browserController?.abort();
			let pausedTasks = 0;
			if (aria2Sender && aria2State === "ready") {
				for (const { gid } of aria2Tasks.values()) if (await aria2Sender.pause(gid).then(() => true).catch(() => false)) pausedTasks += 1;
			}
			panel.setStatus(`已暂停（aria2 ${pausedTasks} 个任务暂停，保留队列位置）`, "info");
		}
		async function resumeAll() {
			paused = false;
			if (aria2Sender && aria2State === "ready") for (const { gid } of aria2Tasks.values()) await aria2Sender.unpause(gid).catch(() => void 0);
			const interrupted = interruptedFileId;
			interruptedFileId = null;
			if (interrupted) {
				const file = currentFiles.find((entry) => entry.fileId === interrupted);
				if (file) startDownload(file, panel.rowOf(interrupted));
			}
			panel.setStatus("已继续", "info");
		}
		async function stopAll() {
			paused = false;
			stopped = true;
			interruptedFileId = null;
			browserController?.abort();
			const entries = [...aria2Tasks.entries()];
			aria2Tasks.clear();
			for (const [, entry] of entries) {
				entry.stop();
				await aria2Sender?.remove(entry.gid).catch(() => void 0);
			}
			activeTasks.clear();
			refreshTotal(true);
			panel.setStatus(`已停止：${entries.length} 个 aria2 任务已移除`, "info");
		}
		function onAria2Update(file, row, task) {
			row?.toggleAttribute("paused", task.status === "paused");
			if (task.status === "complete") {
				finishAria2(file, row, {
					ok: true,
					message: `aria2 已完成：${file.name}`
				});
				return;
			}
			if (task.status === "error" || task.status === "removed") {
				const finished = Boolean(loadDownloaded()[file.fileId]);
				finishAria2(file, row, {
					ok: finished,
					message: finished ? `aria2 里已没有这个任务（${file.name} 应当已下完，已记为完成）` : `aria2 中断：${task.errorMessage || "任务已不在 aria2 里"}`
				});
				return;
			}
			const percent = percentOf(task.completedLength, task.totalLength);
			row?.setProgress(percent, `${formatBytes(task.completedLength)} / ${formatBytes(task.totalLength)} · ${percent}%`);
			trackTask(file.fileId, task.completedLength, task.totalLength, "aria2");
		}
		function finishAria2(file, row, outcome) {
			const entry = aria2Tasks.get(file.fileId);
			if (entry) {
				entry.stop();
				aria2Tasks.delete(file.fileId);
			}
			untrackTask(file.fileId);
			if (outcome.ok) {
				markDownloaded(file.fileId);
				row?.setAttribute("state", "done");
				renderRows(currentFiles);
			} else row?.setAttribute("state", "error");
			panel.setStatus(outcome.message, outcome.ok ? "ok" : "error");
		}
		async function startAria2Task(file, row) {
			if (!aria2Sender) {
				panel.setStatus("先在设置里填 aria2 地址", "error");
				return;
			}
			if (aria2State !== "ready") {
				panel.setStatus("aria2 连不上：请检查设置里的地址与 token", "error");
				return;
			}
			if (loadDownloaded()[file.fileId]) {
				panel.setStatus(`已下载过：${file.name}，未重复发送`, "info");
				return;
			}
			const running = aria2Tasks.get(file.fileId);
			if (running) {
				panel.setStatus(`已在 aria2 下载中（gid ${running.gid}），未重复发送`, "info");
				return;
			}
			row?.setAttribute("state", "downloading");
			row?.setProgress(0, "发送中…");
			panel.setStatus("正在获取下载地址…");
			try {
				const url = await resolveDownloadUrl({ fetchImpl: deps.fetchImpl }, {
					domain: "",
					modId: modIdOf(file),
					fileId: file.fileId,
					gameId
				});
				const fileName = fileNameFor(file, url);
				const root = settings.archiveRoot.trim().replace(/\/+$/, "");
				const dir = root ? `${root}/${source.folderFor(file)}` : void 0;
				const gid = await aria2Sender.send({
					url,
					dir,
					out: fileName
				});
				const handle = aria2Sender.watch(gid, (task) => onAria2Update(file, row, task));
				aria2Tasks.set(file.fileId, {
					gid,
					stop: handle.stop
				});
				panel.setStatus(`已交给 aria2（gid ${gid}）`, "ok");
			} catch (error) {
				finishAria2(file, row, {
					ok: false,
					message: describeError(error)
				});
			}
		}
		async function claimActiveTasks() {
			if (!aria2Sender || !settings.aria2Url || aria2State !== "ready") return;
			let tasks = [];
			try {
				if (deps.listActiveTasks) tasks = await deps.listActiveTasks();
				else {
					const config = {
						url: settings.aria2Url,
						token: settings.aria2Token
					};
					const [active, waiting] = await Promise.all([listActive(createGmPost(), config), listWaiting(createGmPost(), config).catch(() => [])]);
					tasks = [...active, ...waiting];
				}
			} catch {
				return;
			}
			const modId = source.backfillModId && source.backfillModId > 0 ? source.backfillModId : void 0;
			const { claimed, skipped } = claimTasks({
				tasks,
				files: toClaimFiles(currentFiles),
				...modId === void 0 ? {} : { modId }
			});
			let recovered = 0;
			for (const item of claimed) {
				const file = currentFiles.find((entry) => entry.fileId === item.fileId);
				if (!file) continue;
				const row = panel.rowOf(item.fileId);
				if (item.completed) {
					markDownloaded(item.fileId);
					row?.setAttribute("state", "done");
					recovered += 1;
					continue;
				}
				if (aria2Tasks.has(item.fileId)) continue;
				const task = tasks.find((entry) => entry.gid === item.gid);
				if (!task) continue;
				row?.setAttribute("state", "downloading");
				const handle = aria2Sender.watch(item.gid, (update) => onAria2Update(file, row, update));
				aria2Tasks.set(item.fileId, {
					gid: item.gid,
					stop: handle.stop
				});
				onAria2Update(file, row, task);
				recovered += 1;
			}
			if (recovered) {
				renderRows(currentFiles);
				panel.setStatus(`已恢复 ${recovered} 个 aria2 任务的进度`, "ok");
			}
			if (skipped.length) console.debug("[aria2] 认领跳过：", summarizeSkipReasons(skipped));
		}
		async function backfillAll(options = {}) {
			const { silent = false, onlyCurrentMod = false } = options;
			if (!aria2Sender || !settings.aria2Url) {
				if (!silent) panel.setStatus("先在设置里填 aria2 地址", "error");
				return;
			}
			if (aria2State !== "ready") {
				if (!silent) panel.setStatus("aria2 连不上：请检查设置里的地址与 token", "error");
				return;
			}
			if (onlyCurrentMod && !currentFiles.length) return;
			const post = createGmPost();
			const config = {
				url: settings.aria2Url,
				token: settings.aria2Token
			};
			if (!silent) panel.setStatus("正在读取 aria2 已完成记录…");
			let tasks = [];
			try {
				const stat = await getGlobalStat(post, config);
				const available = Math.max(0, stat.numStopped);
				const take = Math.min(available, options.limit ?? BACKFILL_HARD_LIMIT);
				const start = Math.max(0, available - take);
				tasks = take > 0 ? await listStoppedRange(post, config, start, take) : [];
			} catch (error) {
				if (!silent) panel.setStatus(`回填失败：${describeError(error)}`, "error");
				return;
			}
			const entries = [];
			for (const task of tasks) {
				if (task.status !== "complete") continue;
				for (const file of task.files) {
					const uri = file.uri ?? "";
					if (!uri) continue;
					if (entries.some((entry) => entry.uri === uri)) continue;
					entries.push({
						uri,
						path: file.path ?? ""
					});
				}
			}
			if (!entries.length) {
				if (!silent) panel.setStatus("aria2 里没有已完成任务", "error");
				return;
			}
			const fileCache = new Map();
			const done = loadDownloaded();
			const seen = new Set();
			const marked = [];
			const already = [];
			const currentModId = source.backfillModId ?? 0;
			let skipped = 0;
			let failed = 0;
			for (let index = 0; index < entries.length; index += 1) {
				if (!silent && index % 5 === 0) panel.setStatus(`回填 ${index + 1}/${entries.length}…`);
				const parsed = parseNexusCdnUrl(entries[index].uri);
				if (!parsed) {
					const byPath = matchByPath({ files: [{ path: entries[index].path }] }, toClaimFiles(currentFiles));
					if (!byPath) {
						skipped += 1;
						continue;
					}
					if (done[byPath] || seen.has(byPath)) {
						already.push(byPath);
						continue;
					}
					seen.add(byPath);
					markDownloaded(byPath);
					marked.push(byPath);
					panel.rowOf(byPath)?.setAttribute("state", "done");
					continue;
				}
				if (onlyCurrentMod && currentModId > 0 && String(parsed.modId) !== String(currentModId)) {
					skipped += 1;
					continue;
				}
				const cacheKey = `${parsed.gameId}/${parsed.modId}`;
				if (!fileCache.has(cacheKey)) try {
					const files = await fetchModFiles(transport, Number(parsed.modId), parsed.gameId);
					fileCache.set(cacheKey, files.map((entry) => ({
						fileId: entry.fileId,
						name: entry.name,
						version: entry.version,
						uri: entry.uri
					})));
				} catch {
					fileCache.set(cacheKey, null);
				}
				const files = fileCache.get(cacheKey);
				if (!files) {
					failed += 1;
					continue;
				}
				const fileId = pickFileIdByUrl(files, parsed.fileName, parsed.modId);
				if (!fileId) {
					skipped += 1;
					continue;
				}
				if (done[fileId] || seen.has(fileId)) {
					already.push(fileId);
					continue;
				}
				seen.add(fileId);
				markDownloaded(fileId);
				marked.push(fileId);
				panel.rowOf(fileId)?.setAttribute("state", "done");
			}
			if (marked.some((fileId) => currentFiles.some((file) => file.fileId === fileId))) renderRows(currentFiles);
			if (!silent) panel.setStatus(`回填完成：新增 ${marked.length}、已存在 ${already.length}、跳过 ${skipped}、失败 ${failed}`, "ok");
		}
		async function handleTool(tool) {
			switch (tool) {
				case "refresh":
					await reload();
					return;
				case "pair":
					activeDirectory = null;
					rememberedHandle = null;
					rootExpired = false;
					await clearRootHandle();
					syncAuthState();
					await pickRoot();
					return;
				case "images":
					await imageBatch.download();
					return;
				case "images-aria2":
					await imageBatch.sendToAria2();
					return;
				default:
					if (tool === "settings") return;
					if (source.onTool && await source.onTool(tool)) return;
			}
		}
		panel.addEventListener(EVENTS.download, (event) => {
			const payload = event.detail;
			const file = currentFiles.find((entry) => entry.fileId === payload?.fileId);
			if (!file) return;
			const row = panel.rowOf(file.fileId);
			if (payload.channel === "pause") {
				panel.rowOf(file.fileId)?.hasAttribute("paused") ? resumeOne(file.fileId) : pauseOne(file.fileId);
				return;
			}
			if (payload.channel === "stop") {
				stopOne(file.fileId);
				return;
			}
			if (payload.channel === "aria2") {
				startAria2Task(file, row);
				return;
			}
			startDownload(file, row);
		});
		panel.addEventListener(EVENTS.toolbar, (event) => {
			const tool = event.detail?.tool;
			if (tool) handleTool(tool);
		});
		await reload();
		restoreDirectory();
		syncAuthState();
		function onVisibilityChange() {
			if (document.visibilityState !== "visible") return;
			if (!panel.isConnected) {
				document.removeEventListener("visibilitychange", onVisibilityChange);
				return;
			}
			refreshAria2();
		}
		document.addEventListener("visibilitychange", onVisibilityChange);
		return {
			reload,
			files: () => currentFiles,
			stats: () => ({
				total: currentFiles.length,
				downloaded: currentFiles.filter((file) => isDownloaded(file)).length
			}),
			backfill: () => backfillAll({
				silent: false,
				onlyCurrentMod: false
			}),
			panel,
			stop() {
				for (const entry of aria2Tasks.values()) entry.stop();
				aria2Tasks.clear();
				window.removeEventListener("resize", applyLayout);
				window.removeEventListener("orientationchange", applyLayout);
				document.removeEventListener("visibilitychange", onVisibilityChange);
				panel.remove();
			},
			control: {
				pause: pauseAll,
				resume: resumeAll,
				stop: stopAll,
				isPaused: () => paused,
				isStopped: () => stopped
			},
			downloadFile: async (fileId) => {
				if (stopped) return;
				const file = currentFiles.find((entry) => entry.fileId === fileId);
				if (!file) return;
				if (aria2Sender && aria2State === "ready") await startAria2Task(file, panel.rowOf(fileId));
				else await startDownload(file, panel.rowOf(fileId));
			}
		};
	}
	async function mountDetailPanel(container, deps = {}) {
		const parsed = parsePageContext(deps.href ?? location.href);
		if (!isModDetailPage(parsed)) return null;
		const context = parsed;
		const transport = deps.gqlTransport ?? createGqlTransport({ fetchImpl: deps.fetchImpl });
		let rawFiles = [];
		let gameId = "";
		let pictureUrl = "";
		let viewerDownloaded = false;
		let modName = "";
		let folderPrefix = "";
		let pageMarks = {
			ids: new Set(),
			names: new Set()
		};
		function toSeed(file) {
			return {
				fileId: file.fileId,
				name: file.name || `文件 ${file.fileId}`,
				version: file.version,
				sizeInBytes: file.sizeInBytes,
				category: file.category,
				uri: file.uri,
				modId: context.modId,
				downloaded: matchDownloaded({
					fileId: file.fileId,
					name: file.name
				}, pageMarks)
			};
		}
		const controller = await mountFilePanel(container, {
			summary: () => modName || `${rawFiles.length} 个文件`,
			load: async () => {
				const detail = await fetchDetailFiles(transport, context.domain, context.modId);
				rawFiles = detail.files;
				gameId = detail.gameId;
				pictureUrl = detail.pictureUrl;
				viewerDownloaded = detail.viewerDownloaded;
				modName = detail.modName || `Mod ${context.modId}`;
				pageMarks = readDownloadedMarks();
				folderPrefix = archiveFolderPath(detail.gameName, detail.modName || `Mod ${context.modId}`);
				return {
					gameId,
					files: rawFiles.map(toSeed)
				};
			},
			modIdFor: () => context.modId,
			folderFor: () => folderPrefix,
			backfillModId: context.modId,
			images: () => collectImageUrls({
				pictureUrl,
				limit: imageCollectLimit()
			}),
			imageFolder: () => folderPrefix
		}, {
			gqlTransport: transport,
			fetchImpl: deps.fetchImpl,
			pickDirectory: deps.pickDirectory,
			downloadFile: deps.downloadFile ?? downloadWithRetry,
			aria2Sender: deps.aria2Sender,
			settings: deps.settings,
			aria2Ready: deps.aria2Ready,
			probeAria2: deps.probeAria2,
			listActiveTasks: deps.listActiveTasks
		});
		if (viewerDownloaded && !rawFiles.some((file) => matchDownloaded({
			fileId: file.fileId,
			name: file.name
		}, pageMarks))) controller.panel.setStatus("你下载过这个 mod（站点没有记录具体是哪个文件）", "info");
		return {
			reload: () => controller.reload(),
			files: () => rawFiles,
			stats: () => ({
				total: rawFiles.length,
				downloaded: rawFiles.filter((file) => matchDownloaded({
					fileId: file.fileId,
					name: file.name
				}, pageMarks)).length,
				viewerDownloaded,
				modName
			}),
			backfill: () => controller.backfill(),
			panel: controller.panel,
			stop: () => controller.stop()
		};
	}
	var MOD_TILE_SELECTOR = "[data-e2eid=\"mod-tile\"]";
	var TITLE_SELECTOR = "[data-e2eid=\"mod-tile-title\"]";
	var UPDATE_SELECTOR = "[data-e2eid=\"mod-tile-update-available\"]";
	var DOWNLOADED_SELECTOR = "[data-e2eid=\"mod-tile-downloaded\"]";
	var UPDATED_SELECTOR = "[data-e2eid=\"mod-tile-updated\"] time[datetime]";
	var CATEGORY_SELECTOR = "[data-e2eid=\"mod-tile-category\"]";
	var ADULT_SELECTOR = ".text-danger-strong";
	var RESCAN_DEBOUNCE_MS = 250;
	function textOf(element) {
		return (element?.textContent ?? "").replace(/\s+/g, " ").trim();
	}
	function absoluteUrl(href) {
		if (!href) return "";
		try {
			return new URL(href, location.href).toString();
		} catch {
			return "";
		}
	}
	function readModId(href) {
		const parsed = parsePageContext(absoluteUrl(href));
		return parsed && parsed.mode === "detail" ? parsed.modId : 0;
	}
	function byUpdatedDesc(left, right) {
		if (left.updatedAt === right.updatedAt) return left.modId - right.modId;
		if (!left.updatedAt) return 1;
		if (!right.updatedAt) return -1;
		return left.updatedAt < right.updatedAt ? 1 : -1;
	}
	function scanModTiles(root = document) {
		const tiles = Array.from(root.querySelectorAll(MOD_TILE_SELECTOR));
		const items = [];
		const counts = {
			downloaded: 0,
			notDownloaded: 0,
			updateAvailable: 0,
			adult: 0
		};
		for (const tile of tiles) {
			const downloaded = Boolean(tile.querySelector(DOWNLOADED_SELECTOR));
			const updateAvailable = Boolean(tile.querySelector(UPDATE_SELECTOR));
			const adult = Boolean(tile.querySelector(ADULT_SELECTOR));
			if (downloaded) counts.downloaded += 1;
			else counts.notDownloaded += 1;
			if (updateAvailable) counts.updateAvailable += 1;
			if (adult) counts.adult += 1;
			const anchor = tile.querySelector(TITLE_SELECTOR);
			const href = anchor?.getAttribute("href") ?? "";
			const modId = readModId(href);
			if (!modId) continue;
			items.push({
				modId,
				title: textOf(anchor) || `Mod ${modId}`,
				updatedAt: tile.querySelector(UPDATED_SELECTOR)?.getAttribute("datetime") ?? "",
				category: textOf(tile.querySelector(CATEGORY_SELECTOR)),
				url: absoluteUrl(href),
				downloaded,
				updateAvailable,
				adult
			});
		}
		items.sort(byUpdatedDescWithUpdateFlag);
		return {
			total: tiles.length,
			items,
			counts,
			page: readPageState(root)
		};
	}
	function byUpdatedDescWithUpdateFlag(left, right) {
		if (left.updateAvailable !== right.updateAvailable) return left.updateAvailable ? -1 : 1;
		return byUpdatedDesc(left, right);
	}
	function filterItems(items, active) {
		if (!active.size) return items;
		return items.filter((item) => [...active].some((filter) => {
			switch (filter) {
				case "downloaded": return item.downloaded;
				case "notDownloaded": return !item.downloaded;
				case "updateAvailable": return item.updateAvailable;
				case "adult": return item.adult;
			}
		}));
	}
	var PAGE_NAV = "nav[aria-label=\"Pagination navigation\"]";
	var PAGE_PREV = "button[aria-label=\"Go to previous page\"]";
	var PAGE_NEXT = "button[aria-label=\"Go to next page\"]";
	var PAGE_JUMP = "input[aria-label=\"Jump to page\"]";
	var PAGE_CURRENT = "button[aria-current=\"true\"]";
	function readPageState(root = document) {
		const nav = root.querySelector(PAGE_NAV);
		if (!nav) {
			const fromUrl = Number.parseInt(new URL(location.href).searchParams.get("page") ?? "", 10);
			return {
				current: Number.isFinite(fromUrl) && fromUrl > 0 ? fromUrl : 1,
				total: 0,
				canPrev: false,
				canNext: false
			};
		}
		const max = Number.parseInt(nav.querySelector(PAGE_JUMP)?.getAttribute("max") ?? "", 10);
		const total = Number.isFinite(max) && max > 0 ? max : 0;
		const marked = Number.parseInt(nav.querySelector(PAGE_CURRENT)?.textContent ?? "", 10);
		const fromUrl = Number.parseInt(new URL(location.href).searchParams.get("page") ?? "", 10);
		const current = Number.isFinite(marked) && marked > 0 ? marked : Number.isFinite(fromUrl) && fromUrl > 0 ? fromUrl : 1;
		const prev = nav.querySelector(PAGE_PREV);
		const next = nav.querySelector(PAGE_NEXT);
		return {
			current,
			total,
			canPrev: prev !== null && !prev.disabled,
			canNext: next !== null && !next.disabled
		};
	}
	function navigateToPage(target, root = document) {
		const nav = root.querySelector(PAGE_NAV);
		if (nav) {
			const state = readPageState(root);
			if (target < state.current && target === state.current - 1) {
				const prev = nav.querySelector(PAGE_PREV);
				if (prev && !prev.disabled) {
					prev.click();
					return true;
				}
			}
			if (target > state.current && target === state.current + 1) {
				const next = nav.querySelector(PAGE_NEXT);
				if (next && !next.disabled) {
					next.click();
					return true;
				}
			}
			const jump = nav.querySelector(PAGE_JUMP);
			if (jump) {
				setReactControlledValue(jump, String(target));
				const form = jump.closest("form");
				if (form) {
					form.requestSubmit();
					window.setTimeout(() => {
						if (!(Number.parseInt(new URL(location.href).searchParams.get("page") ?? "", 10) === target || readPageState(root).current !== state.current)) assignPageUrl(target);
					}, 0);
					return true;
				}
			}
		}
		assignPageUrl(target);
		return true;
	}
	function setReactControlledValue(input, value) {
		const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
		if (setter) setter.call(input, value);
		else input.value = value;
		input.dispatchEvent(new Event("input", { bubbles: true }));
	}
	function assignPageUrl(target) {
		const url = new URL(location.href);
		url.searchParams.set("page", String(target));
		url.hash = "";
		location.assign(url.toString());
	}
	function signatureOf(result) {
		const counts = Object.entries(result.counts).map(([key, count]) => `${key}:${count}`).join(",");
		const ids = result.items.map((item) => `${item.modId}@${item.updatedAt}`).join(",");
		const page = result.page;
		return `${result.total}|${counts}|${ids}|${page.current}/${page.total}`;
	}
	function watchModTiles(onChange, options = {}) {
		const root = options.root ?? document;
		let lastSignature = "";
		const emit = () => {
			const result = scanModTiles(root);
			const signature = signatureOf(result);
			if (signature === lastSignature) return;
			lastSignature = signature;
			onChange(result);
		};
		if (options.immediate !== false) emit();
		let timer = 0;
		const observer = new MutationObserver(() => {
			window.clearTimeout(timer);
			timer = window.setTimeout(emit, RESCAN_DEBOUNCE_MS);
		});
		observer.observe(document.body, {
			childList: true,
			subtree: true
		});
		return () => {
			window.clearTimeout(timer);
			observer.disconnect();
		};
	}
	var FILTER_LABELS = {
		downloaded: "已下载",
		notDownloaded: "未下载",
		updateAvailable: "可更新",
		adult: "Adult"
	};
	var FILTER_STORAGE_KEY$1 = "list-filters";
	var DEFAULT_FILTERS = ["updateAvailable"];
	var contextByHost = new WeakMap();
	function createFilterChips() {
		return {
			slot: "filters",
			mount(host, ctx) {
				contextByHost.set(host, ctx);
				for (const filter of Object.keys(FILTER_LABELS)) {
					const button = document.createElement("button");
					button.type = "button";
					button.className = "chip";
					button.dataset.filter = filter;
					button.setAttribute("aria-pressed", "false");
					button.append(document.createTextNode(FILTER_LABELS[filter]));
					const count = document.createElement("span");
					count.className = "chip-count";
					button.append(count);
					button.addEventListener("click", () => {
						const current = contextByHost.get(host);
						if (!current) return;
						const next = new Set(current.active);
						if (next.has(filter)) next.delete(filter);
						else next.add(filter);
						writeJson(FILTER_STORAGE_KEY$1, [...next]);
						current.setFilters(next);
					});
					host.append(button);
				}
			},
			update(ctx, host) {
				contextByHost.set(host, ctx);
				for (const button of host.querySelectorAll("button[data-filter]")) {
					const filter = button.dataset.filter;
					button.setAttribute("aria-pressed", String(ctx.active.has(filter)));
					const count = button.querySelector(".chip-count");
					if (count) count.textContent = String(ctx.result.counts[filter]);
				}
			}
		};
	}
	function createStatusLine() {
		return {
			slot: "status",
			mount(host) {
				host.textContent = "";
			},
			update(ctx, host) {
				const { total, items } = ctx.result;
				const shown = filterItems(items, ctx.active).length;
				host.textContent = ctx.active.size === 0 ? `显示全部 ${shown} 个 · 点标题在新标签打开` : `显示 ${shown}/${total} · 点标题在新标签打开`;
			}
		};
	}
	function createPageNav() {
		return {
			slot: "head-actions",
			mount(host, ctx) {
				contextByHost.set(host, ctx);
				const wrap = document.createElement("div");
				wrap.className = "page-nav";
				wrap.hidden = true;
				const prev = document.createElement("button");
				prev.type = "button";
				prev.className = "page-nav-btn";
				prev.dataset.dir = "prev";
				prev.title = "上一页";
				prev.setAttribute("aria-label", "上一页");
				prev.textContent = "‹";
				prev.addEventListener("click", () => {
					const current = contextByHost.get(host);
					if (current) current.goToPage(current.result.page.current - 1);
				});
				const indicator = document.createElement("span");
				indicator.className = "page-nav-indicator";
				const input = document.createElement("input");
				input.type = "number";
				input.className = "page-nav-input";
				input.min = "1";
				input.setAttribute("aria-label", "当前页码");
				const jump = () => {
					const current = contextByHost.get(host);
					if (!current) return;
					const value = Number.parseInt(input.value, 10);
					if (Number.isFinite(value) && value >= 1 && value <= current.result.page.total) current.goToPage(value);
					else input.value = String(current.result.page.current);
				};
				const form = document.createElement("form");
				form.className = "page-nav-form";
				form.addEventListener("submit", (event) => {
					event.preventDefault();
					jump();
					input.blur();
				});
				input.addEventListener("change", jump);
				input.addEventListener("keydown", (event) => {
					if (event.key === "Enter") {
						event.preventDefault();
						jump();
						input.blur();
					}
				});
				const submitButton = document.createElement("button");
				submitButton.type = "submit";
				submitButton.hidden = true;
				form.append(input, submitButton);
				const totalLabel = document.createElement("span");
				totalLabel.className = "page-nav-total";
				indicator.append(form, document.createTextNode(" / "), totalLabel);
				const next = document.createElement("button");
				next.type = "button";
				next.className = "page-nav-btn";
				next.dataset.dir = "next";
				next.title = "下一页";
				next.setAttribute("aria-label", "下一页");
				next.textContent = "›";
				next.addEventListener("click", () => {
					const current = contextByHost.get(host);
					if (current) current.goToPage(current.result.page.current + 1);
				});
				wrap.append(prev, indicator, next);
				host.append(wrap);
			},
			update(ctx, host) {
				contextByHost.set(host, ctx);
				const wrap = host.querySelector(".page-nav");
				if (!wrap) return;
				const { current, total, canPrev, canNext } = ctx.result.page;
				wrap.hidden = total <= 0;
				const prev = wrap.querySelector("button[data-dir=\"prev\"]");
				const next = wrap.querySelector("button[data-dir=\"next\"]");
				const input = wrap.querySelector(".page-nav-input");
				const totalLabel = wrap.querySelector(".page-nav-total");
				if (prev) prev.disabled = !canPrev;
				if (next) next.disabled = !canNext;
				if (input) {
					input.max = String(Math.max(1, total));
					if (document.activeElement !== input) input.value = String(current);
				}
				if (totalLabel) totalLabel.textContent = String(total);
			}
		};
	}
	function defaultListSlots() {
		return [
			createStatusLine(),
			createFilterChips(),
			createPageNav()
		];
	}
	function defaultFilters() {
		return [...DEFAULT_FILTERS];
	}
	var emptyContext = {
		result: {
			total: 0,
			items: [],
			counts: {
				downloaded: 0,
				notDownloaded: 0,
				updateAvailable: 0,
				adult: 0
			},
			page: {
				current: 1,
				total: 0,
				canPrev: false,
				canNext: false
			}
		},
		active: new Set(),
		setFilters: () => void 0,
		goToPage: () => void 0
	};
	var UPDATE_TEMPLATE = document.createElement("template");
	UPDATE_TEMPLATE.innerHTML = `
  <style>
    :host {
      /* 与下载面板同一套收缩规则：内容多了不能把外面的容器顶穿，溢出由列表自己滚 */
      display: flex;
      flex-direction: column;
      flex: 1 1 auto;
      min-height: 0;
      overflow: hidden;
      font: ${ref("font-body")};
      color: ${ref("text")};
    }
    :host([hidden]) { display: none; }
    [hidden] { display: none !important; }

    .head {
      display: flex;
      align-items: center;
      gap: ${ref("gap")};
      padding: 10px ${ref("pad")} 6px;
      background: linear-gradient(180deg, ${ref("bg-raised")}, ${ref("bg-panel")});
      flex: none;
    }
    .badge {
      flex: 0 1 auto;
      min-width: 0;
      padding: 1px 8px;
      border-radius: 4px;
      font-size: ${ref("font-size-xs")};
      color: ${ref("text")};
      border: 1px solid ${ref("border-strong")};
      background: ${ref("bg-raised")};
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    /* 有可更新项时才用强调色，没有时保持中性，避免整块面板都在喊 */
    .badge[data-tone="alert"] {
      color: ${ref("accent")};
      border-color: ${ref("accent")};
      background: ${ref("accent-soft")};
    }
    .gear {
      flex: none;
      width: 24px;
      height: 24px;
      padding: 0;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      border-radius: ${ref("radius-sm")};
      border: 1px solid transparent;
      background: transparent;
      color: ${ref("text-muted")};
      cursor: pointer;
    }
    .gear:hover { color: ${ref("accent-hover")}; border-color: ${ref("border-strong")}; }
    .gear:focus-visible { outline: 2px solid ${ref("accent")}; outline-offset: 1px; }

    .status {
      flex: none;
      padding: 0 ${ref("pad")} 8px;
      font-size: ${ref("font-size-xs")};
      color: ${ref("text-muted")};
      border-bottom: 1px solid ${ref("border")};
      background: ${ref("bg-panel")};
    }

    /* 顶行右侧的控件槽：翻页等贡献者声明式挂进来，面板本身不认识它们 */
    .head-actions {
      display: flex;
      align-items: center;
      gap: 5px;
      flex: 0 1 auto;
      min-width: 0;
      margin-left: auto;
    }
    /* 翻页控件：‹ ｜ 15 / 32（15 可编辑）｜ › */
    .page-nav {
      display: inline-flex;
      align-items: center;
      gap: 2px;
      font-size: ${ref("font-size-xs")};
      color: ${ref("text-muted")};
    }
    .page-nav[hidden] { display: none !important; }
    .page-nav-btn {
      width: 20px;
      height: 20px;
      padding: 0;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      border: 1px solid ${ref("border-strong")};
      border-radius: 4px;
      background: transparent;
      color: ${ref("text")};
      font: inherit;
      font-size: 14px;
      line-height: 1;
      cursor: pointer;
    }
    .page-nav-btn:hover:not(:disabled) { border-color: ${ref("accent")}; color: ${ref("accent")}; }
    .page-nav-btn:disabled { opacity: 0.35; cursor: default; }
    .page-nav-indicator {
      display: inline-flex;
      align-items: center;
      gap: 2px;
      white-space: nowrap;
    }
    .page-nav-form {
      display: inline-flex;
      margin: 0;
      padding: 0;
    }
    .page-nav-input {
      width: 30px;
      height: 20px;
      padding: 0 2px;
      border: 1px solid ${ref("border-strong")};
      border-radius: 4px;
      background: transparent;
      color: ${ref("text")};
      font: inherit;
      font-size: ${ref("font-size-xs")};
      text-align: center;
      -moz-appearance: textfield;
    }
    .page-nav-input::-webkit-inner-spin-button,
    .page-nav-input::-webkit-outer-spin-button { -webkit-appearance: none; margin: 0; }
    .page-nav-input:focus { outline: 1px solid ${ref("accent")}; }

    .filters {
      flex: none;
      display: flex;
      flex-wrap: wrap;
      gap: 5px;
      padding: 7px ${ref("pad")};
      border-bottom: 1px solid ${ref("border")};
      background: ${ref("bg-panel")};
    }
    .chip {
      flex: 0 0 auto;
      padding: 2px 7px;
      border-radius: 10px;
      border: 1px solid ${ref("border-strong")};
      background: transparent;
      color: ${ref("text-muted")};
      font: inherit;
      font-size: ${ref("font-size-xs")};
      line-height: 1.5;
      cursor: pointer;
    }
    .chip:hover { border-color: ${ref("accent")}; color: ${ref("text")}; }
    .chip:focus-visible { outline: 2px solid ${ref("accent")}; outline-offset: 1px; }
    /* 选中态：橙描边 + 浅橙底，与面板其它强调色一致 */
    .chip[aria-pressed="true"] {
      color: ${ref("accent")};
      border-color: ${ref("accent")};
      background: ${ref("accent-soft")};
    }
    .chip-count { opacity: 0.75; margin-left: 3px; }

    .list {
      flex: 1 1 auto;
      min-height: 0;
      overflow-y: auto;
      padding: 6px ${ref("pad")} ${ref("pad")};
      display: flex;
      flex-direction: column;
      gap: ${ref("gap-sm")};
      background: ${ref("bg-panel")};
    }
    .list::-webkit-scrollbar { width: 8px; }
    .list::-webkit-scrollbar-thumb { background: ${ref("border-strong")}; border-radius: 4px; }
    .list::-webkit-scrollbar-track { background: transparent; }

    .item {
      display: flex;
      flex-direction: column;
      gap: 2px;
      padding: 6px 8px;
      border-radius: ${ref("radius-sm")};
      border: 1px solid ${ref("border")};
      background: ${ref("bg-row")};
      color: ${ref("text")};
      text-decoration: none;
    }
    .item:hover { background: ${ref("bg-hover")}; border-color: ${ref("accent")}; }
    .item:focus-visible { outline: 2px solid ${ref("accent")}; outline-offset: 1px; }
    .item-title {
      font-size: ${ref("font-size-sm")};
      line-height: 1.35;
      overflow: hidden;
      display: -webkit-box;
      -webkit-line-clamp: 2;
      -webkit-box-orient: vertical;
      word-break: break-word;
    }
    .item-meta {
      font-size: ${ref("font-size-xs")};
      color: ${ref("text-muted")};
      display: flex;
      align-items: center;
      gap: 8px;
      overflow: hidden;
      white-space: nowrap;
      text-overflow: ellipsis;
    }
    .meta-text { overflow: hidden; text-overflow: ellipsis; }
    /* 三个标记用颜色区分，比纯文本一眼就能扫出来 */
    .flag {
      flex: none;
      padding: 0 5px;
      border-radius: 4px;
      border: 1px solid currentColor;
      font-size: 0.92em;
      line-height: 1.5;
    }
    .flag[data-kind="downloaded"] { color: ${ref("success")}; }
    .flag[data-kind="update"] { color: ${ref("accent")}; }
    .flag[data-kind="adult"] { color: ${ref("danger")}; }

    .empty {
      flex: 1 1 auto;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: ${ref("pad")};
      font-size: ${ref("font-size-sm")};
      color: ${ref("text-muted")};
      text-align: center;
      background: ${ref("bg-panel")};
    }
  </style>
  <div class="head">
    <span class="badge" id="game"></span>
    <span class="badge" id="count"></span>
    <div class="head-actions" id="slot-head-actions"></div>
    <button class="gear" id="gear" type="button" aria-label="打开设置" title="设置">
      <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <circle cx="12" cy="12" r="3" />
        <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.09a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.09a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
      </svg>
    </button>
  </div>
  <div class="status" id="status"></div>
  <div class="filters" id="filters" role="group" aria-label="筛选 mod"></div>
  <div class="list" id="list"></div>
  <div class="empty" id="empty" hidden></div>
`;
	function datePart(iso) {
		return iso ? iso.slice(0, 10) : "";
	}
	var ListFilterPanelElement = class extends HTMLElement {
		#game = null;
		#count = null;
		#status = null;
		#filters = null;
		#list = null;
		#empty = null;
		#slots = {};
		#contributions = [];
		#pending = [];
		#gameName = "";
		#active;
		#result = null;
		constructor() {
			super();
			this.#active = new Set(defaultFilters());
		}
		connectedCallback() {
			if (this.shadowRoot) return;
			const root = this.attachShadow({ mode: "open" });
			root.append(UPDATE_TEMPLATE.content.cloneNode(true));
			this.#game = root.querySelector("#game");
			this.#count = root.querySelector("#count");
			this.#status = root.querySelector("#status");
			this.#filters = root.querySelector("#filters");
			this.#list = root.querySelector("#list");
			this.#empty = root.querySelector("#empty");
			this.#slots = {
				"head-actions": root.querySelector("#slot-head-actions") ?? void 0,
				status: this.#status ?? void 0,
				filters: this.#filters ?? void 0,
				list: this.#list ?? void 0
			};
			if (this.#gameName) this.setGame(this.#gameName);
			root.querySelector("#gear")?.addEventListener("click", () => {
				this.dispatchEvent(new CustomEvent(eventName("toolbar"), {
					bubbles: true,
					composed: true,
					detail: { tool: "settings" }
				}));
			});
			for (const contribution of this.#pending) {
				const host = this.#slots[contribution.slot];
				if (!host) continue;
				contribution.mount(host, this.#context() ?? emptyContext);
				this.#contributions.push({
					contribution,
					host
				});
			}
			this.#pending = [];
		}
		disconnectedCallback() {
			for (const { contribution } of this.#contributions) contribution.dispose?.();
			this.#contributions = [];
			this.#pending = [];
		}
		setInitialFilters(active) {
			this.#active = active;
		}
		setGame(name) {
			this.#gameName = name;
			if (this.#game) this.#game.textContent = name;
		}
		registerSlot(contribution) {
			const host = this.#slots[contribution.slot];
			if (host) {
				const ctx = this.#context();
				if (ctx) {
					contribution.mount(host, ctx);
					contribution.update?.(ctx, host);
					this.#contributions.push({
						contribution,
						host
					});
				}
				return;
			}
			this.#pending.push(contribution);
		}
		#context() {
			if (!this.#result) return null;
			return {
				result: this.#result,
				active: this.#active,
				setFilters: (next) => this.#setFilters(next),
				goToPage: (page) => navigateToPage(page)
			};
		}
		#setFilters(next) {
			this.#active = next;
			this.#render();
		}
		setResult(result) {
			this.#result = result;
			this.#render();
		}
		#render() {
			const ctx = this.#context();
			if (!ctx) return;
			this.#renderList();
			for (const { contribution, host } of this.#contributions) contribution.update?.(ctx, host);
		}
		#renderList() {
			const result = this.#result;
			if (!result || !this.#list || !this.#empty || !this.#count || !this.#status) return;
			const shown = filterItems(result.items, this.#active);
			this.#count.textContent = `${result.total} 个 mod`;
			this.#count.dataset.tone = "calm";
			this.#list.replaceChildren();
			this.#list.hidden = shown.length === 0;
			this.#empty.hidden = shown.length > 0;
			this.#empty.textContent = result.total ? "本页没有符合当前筛选的 mod" : "往下滚动或翻页后再看";
			for (const item of shown) this.#list.append(this.#itemOf(item));
		}
		#itemOf(item) {
			const anchor = document.createElement("a");
			anchor.className = "item";
			anchor.href = item.url;
			anchor.title = item.title;
			anchor.target = "_blank";
			anchor.rel = "noopener noreferrer";
			const title = document.createElement("span");
			title.className = "item-title";
			title.textContent = item.title;
			anchor.append(title);
			const meta = document.createElement("span");
			meta.className = "item-meta";
			const updated = datePart(item.updatedAt);
			const metaText = document.createElement("span");
			metaText.className = "meta-text";
			metaText.textContent = [updated ? `更新于 ${updated}` : "更新时间未知", item.category].filter(Boolean).join(" · ");
			meta.append(metaText);
			if (item.downloaded) meta.append(this.#flagOf("downloaded", "已下载"));
			if (item.updateAvailable) meta.append(this.#flagOf("update", "有更新"));
			if (item.adult) meta.append(this.#flagOf("adult", "Adult"));
			anchor.append(meta);
			return anchor;
		}
		#flagOf(kind, label) {
			const flag = document.createElement("span");
			flag.className = "flag";
			flag.dataset.kind = kind;
			flag.textContent = label;
			return flag;
		}
	};
	if (!customElements.get(tag("list-filter-panel"))) customElements.define(tag("list-filter-panel"), ListFilterPanelElement);
	var FILTER_STORAGE_KEY = "list-filters";
	function gameNameFromTitle(title) {
		return title.replace(/\s*[-–—]\s*Nexus Mods\s*$/i, "").trim().replace(/\s+Mods$/i, "").trim();
	}
	function mountListPanel(container) {
		const panel = document.createElement(tag("list-filter-panel"));
		if (!(panel instanceof ListFilterPanelElement)) throw new Error("list-filter-panel 未注册");
		panel.setInitialFilters(new Set(readJson(FILTER_STORAGE_KEY, defaultFilters())));
		for (const contribution of defaultListSlots()) panel.registerSlot(contribution);
		container.append(panel);
		panel.setGame(gameNameFromTitle(document.title));
		const stopWatching = watchModTiles((result) => panel.setResult(result));
		return { stop() {
			stopWatching();
			panel.remove();
		} };
	}
	function toSeed(file) {
		return {
			fileId: file.fileId,
			name: file.modName,
			note: file.fileName || void 0,
			sizeInBytes: file.sizeInBytes,
			category: file.optional ? "OPTIONAL" : "MAIN",
			modId: file.modId
		};
	}
	async function mountCollectionPanel(container, deps = {}) {
		const parsed = parsePageContext(deps.href ?? location.href);
		if (!parsed || parsed.mode !== "collection") return null;
		const context = parsed;
		const transport = deps.gqlTransport ?? createGqlTransport({ fetchImpl: deps.fetchImpl });
		let detail = null;
		let seeds = [];
		const fileById = new Map();
		let downloadingAll = false;
		let aborted = false;
		const controller = await mountFilePanel(container, {
			summary: () => detail ? `${detail.collectionName} r${detail.revisionNumber}` : "合集",
			load: async () => {
				const loaded = await fetchCollection(transport, context.collectionSlug, context.domain);
				detail = loaded;
				fileById.clear();
				for (const file of loaded.files) fileById.set(file.fileId, file);
				seeds = loaded.files.map(toSeed);
				return {
					gameId: loaded.gameId,
					files: seeds
				};
			},
			modIdFor: (file) => fileById.get(file.fileId)?.modId ?? 0,
			folderFor: (file) => {
				const entry = fileById.get(file.fileId);
				if (!detail || !entry) return "unknown-collection";
				return collectionFolderPath(detail.gameName, detail.collectionName, detail.revisionNumber, entry.modName);
			},
			backfillModId: 0,
			images: () => detail?.imageUrls ?? [],
			imageFolder: () => detail ? collectionRootPath(detail.gameName, detail.collectionName, detail.revisionNumber) : "",
			onTool: async (tool) => {
				if (tool === "download-all") {
					await downloadAll();
					return true;
				}
				return false;
			}
		}, {
			gqlTransport: transport,
			fetchImpl: deps.fetchImpl,
			downloadFile: deps.downloadFile ?? downloadWithRetry,
			aria2Sender: deps.aria2Sender,
			settings: deps.settings,
			aria2Ready: deps.aria2Ready,
			probeAria2: deps.probeAria2,
			listActiveTasks: deps.listActiveTasks
		});
		function applyCollectionHeader() {
			if (!detail) return;
			controller.panel.setStatus(`共 ${detail.modCount} 个 mod · 合计 ${formatBytes(detail.totalSize)}`);
			controller.panel.setDownloadAll(`全部下载 ${seeds.length}`);
		}
		applyCollectionHeader();
		async function downloadAll() {
			if (downloadingAll || !seeds.length) return;
			downloadingAll = true;
			aborted = false;
			controller.panel.setDownloadAll("下载中…", true);
			const gapMs = deps.settings?.collectionGapSeconds ? Math.max(0, deps.settings.collectionGapSeconds * 1e3) : collectionGapMs();
			let started = 0;
			let failures = 0;
			try {
				for (const seed of seeds) {
					while (controller.control.isPaused() && !aborted) await new Promise((resolve) => setTimeout(resolve, 200));
					if (aborted || controller.control.isStopped()) {
						controller.panel.setStatus(`已停止（已发起 ${started}/${seeds.length}）`, "info");
						return;
					}
					if (controller.panel.rowOf(seed.fileId)?.getAttribute("state") === "done") continue;
					await controller.downloadFile(seed.fileId);
					started += 1;
					const status = controller.panel.statusText();
					if (/限流|过于频繁/.test(status)) {
						controller.panel.setStatus(`${status}　已停止整批，等冷却结束再继续`, "error");
						return;
					}
					if (/失败|连不上|没有写入权限|未授权/.test(status)) {
						failures += 1;
						if (failures >= 3) {
							controller.panel.setStatus("连续 3 个文件没发起成功，已停止：先检查 aria2 连接与目录授权", "error");
							return;
						}
					} else failures = 0;
					controller.panel.setStatus(`已发起 ${started}/${seeds.length}：${seed.name}`);
					if (started < seeds.length) await new Promise((resolve) => setTimeout(resolve, gapMs));
				}
				controller.panel.setStatus(`已全部发起（${started} 个）`, "ok");
			} finally {
				downloadingAll = false;
				controller.panel.setDownloadAll(`全部下载 ${seeds.length}`);
			}
		}
		return {
			reload: async () => {
				await controller.reload();
				applyCollectionHeader();
			},
			backfill: () => controller.backfill(),
			pause: () => controller.control.pause(),
			resume: () => controller.control.resume(),
			stopBatch: async () => {
				aborted = true;
				await controller.control.stop();
			},
			stop: () => {
				aborted = true;
				controller.control.stop();
				controller.stop();
			}
		};
	}
	function routeKey(context) {
		if (!context) return "none";
		if (context.mode === "detail") return `detail:${context.domain}:${context.modId}`;
		if (context.mode === "collection") return `collection:${context.domain}:${context.collectionSlug}`;
		return `${context.mode}:${context.domain}`;
	}
	var REVEAL_KEYFRAMES = `${PREFIX}-defined-reveal`;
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
	var DOCK_RECOVER_DELAY_MS = 120;
	var DOCK_POSITION_KEY = "dock-position";
	var POSITION_SAVE_DELAY_MS = 300;
	function isDockPosition(value) {
		const record = value;
		return !!record && Number.isFinite(record.left) && Number.isFinite(record.top);
	}
	function isNexusModsPage() {
		const host = location.hostname;
		return host === "www.nexusmods.com" || host === "localhost" || host === "127.0.0.1";
	}
	function restoreDockPosition(dock) {
		const saved = readJson(DOCK_POSITION_KEY, null);
		if (isDockPosition(saved)) dock.setPosition(saved.left, saved.top);
	}
	var dockPersistBound = false;
	function persistDockPosition() {
		if (dockPersistBound) return;
		dockPersistBound = true;
		let timer = 0;
		document.addEventListener(eventName("dock-move"), (event) => {
			const detail = event.detail;
			if (!isDockPosition(detail)) return;
			window.clearTimeout(timer);
			timer = window.setTimeout(() => writeJson(DOCK_POSITION_KEY, detail), POSITION_SAVE_DELAY_MS);
		});
	}
	function normalizeDraft(draft) {
		return {
			aria2Url: draft.aria2Url.trim(),
			aria2Token: draft.aria2Token.trim(),
			archiveRoot: draft.archiveRoot.trim(),
			aria2Connections: normalizeInteger(draft.aria2Connections, DEFAULT_SETTINGS.aria2Connections, 1, 16),
			imageBatchLimit: normalizeInteger(draft.imageBatchLimit, DEFAULT_SETTINGS.imageBatchLimit, 1, 50),
			imageCollectLimit: normalizeInteger(draft.imageCollectLimit, DEFAULT_SETTINGS.imageCollectLimit, 0, 50),
			collectionGapSeconds: normalizeInteger(draft.collectionGapSeconds, DEFAULT_SETTINGS.collectionGapSeconds, 1, 60),
			imageFolder: Boolean(draft.imageFolder)
		};
	}
	var REPLACED_PANEL_TAGS = [tag("panel"), tag("list-filter-panel")];
	function bindSettingsPanel(dock) {
		let settingsElement = null;
		const panelsOfDock = () => REPLACED_PANEL_TAGS.map((tagName) => dock.querySelector(tagName)).filter((element) => !!element);
		const showSettings = (visible) => {
			if (!settingsElement) {
				settingsElement = document.createElement(tag("settings"));
				dock.append(settingsElement);
			}
			settingsElement.fill(normalizeDraft({
				...DEFAULT_SETTINGS,
				...loadSettings()
			}));
			settingsElement.hidden = !visible;
			for (const panel of panelsOfDock()) panel.hidden = visible;
			dock.open();
		};
		dock.addEventListener(eventName("settings-close"), () => showSettings(false));
		dock.addEventListener(eventName("settings-backfill"), () => {
			showSettings(false);
			const target = currentPanel ?? collectionPanel;
			if (target) {
				target.backfill();
				return;
			}
			const fallback = panelsOfDock()[0];
			if (fallback) fallback.dispatchEvent(new CustomEvent(eventName("status"), {
				bubbles: false,
				detail: {
					text: "回填需要文件列表：请到 mod 详情页或合集页使用",
					tone: "error"
				}
			}));
		});
		dock.addEventListener(eventName("settings-test"), (event) => {
			const draft = normalizeDraft(event.detail);
			const element = settingsElement;
			if (!element) return;
			if (!draft.aria2Url) {
				element.setTestResult("先填 RPC 地址", "error");
				return;
			}
			element.setTesting(true);
			element.setTestResult("正在连接…");
			ping(createGmPost(), {
				url: draft.aria2Url,
				token: draft.aria2Token
			}).then((version) => element.setTestResult(`连接成功，aria2 ${version}`, "ok")).catch((error) => {
				const message = error?.message ?? String(error);
				element.setTestResult(message || "连接失败", "error");
			}).finally(() => element.setTesting(false));
		});
		dock.addEventListener(eventName("settings-save"), (event) => {
			saveSettings(normalizeDraft(event.detail));
			showSettings(false);
			for (const panel of panelsOfDock()) panel.dispatchEvent(new CustomEvent(eventName("status"), {
				bubbles: false,
				detail: {
					text: "设置已保存，刷新页面后生效",
					tone: "ok"
				}
			}));
		});
		return () => showSettings(true);
	}
	var currentPanel = null;
	var listPanelStop = null;
	var collectionPanel = null;
	var menuRegistered = false;
	function mountPanelInto(dock) {
		listPanelStop?.();
		listPanelStop = null;
		collectionPanel?.stop();
		collectionPanel = null;
		currentPanel?.stop();
		currentPanel = null;
		for (const child of Array.from(dock.children)) if (REPLACED_PANEL_TAGS.includes(child.tagName.toLowerCase())) child.remove();
		const context = parsePageContext(location.href);
		if (context?.mode === "list") {
			listPanelStop = mountListPanel(dock).stop;
			return;
		}
		if (context?.mode === "collection") {
			mountCollectionPanel(dock).then((controller) => {
				collectionPanel = controller;
			}).catch(() => void 0);
			return;
		}
		mountDetailPanel(dock).then((controller) => {
			currentPanel = controller;
		}).catch(() => void 0);
	}
	function currentDock() {
		return document.querySelector(tag("dock"));
	}
	function guardDock() {
		let timer = 0;
		new MutationObserver(() => {
			if (currentDock()) return;
			window.clearTimeout(timer);
			timer = window.setTimeout(() => {
				if (currentDock()) return;
				const dock = mountDock();
				if (dock) mountPanelInto(dock);
			}, DOCK_RECOVER_DELAY_MS);
		}).observe(document.documentElement, { childList: true });
	}
	function watchRoute() {
		let lastKey = routeKey(parsePageContext(location.href));
		const check = () => {
			const dock = currentDock();
			if (!dock) {
				const rebuilt = mountDock();
				if (rebuilt) {
					lastKey = routeKey(parsePageContext(location.href));
					mountPanelInto(rebuilt);
				}
				return;
			}
			const nextKey = routeKey(parsePageContext(location.href));
			if (nextKey === lastKey) return;
			lastKey = nextKey;
			mountPanelInto(dock);
		};
		window.addEventListener("popstate", check);
		window.setInterval(check, 800);
	}
	function mountDock() {
		if (!isNexusModsPage()) return null;
		const existing = currentDock();
		if (existing) return existing;
		const dock = document.createElement(tag("dock"));
		restoreDockPosition(dock);
		document.documentElement.append(dock);
		persistDockPosition();
		const openSettings = bindSettingsPanel(dock);
		dock.addEventListener(eventName("toolbar"), (event) => {
			if (event.detail?.tool === "settings") openSettings();
		});
		document.documentElement.setAttribute(rootAttr("booted"), "1");
		if (typeof GM_registerMenuCommand === "function" && !menuRegistered) {
			menuRegistered = true;
			GM_registerMenuCommand("Nexus Mods 下载增强：设置", openSettings);
		}
		return dock;
	}
	function start() {
		const dock = mountDock();
		if (!dock) return;
		mountPanelInto(dock);
		watchRoute();
		guardDock();
	}
	function boot() {
		installTokens();
		installGuardStyle();
		start();
	}
	if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot, { once: true });
	else boot();
})();
