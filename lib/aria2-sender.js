/**
 * <aria2-sender> —— 把下载链接交给 aria2 的通用 Web Component
 *
 * 设计边界（保持通用性的关键）：
 *   · 只认 URL，不认识任何具体网站、不读 cookie、不处理登录态
 *   · 不做下载、不写文件，只把任务投给 aria2 的 JSON-RPC 并回报结果
 *   · 网络层可注入：油猴里传 GM_xmlhttpRequest 绕开 CORS，普通网页用默认 fetch
 *
 * 用法：
 *   const sender = document.createElement('aria2-sender');
 *   sender.rpcUrl = 'http://<aria2 设备地址>:<RPC 端口>/jsonrpc';
 *   sender.token = '<可选，与 aria2 --rpc-secret 一致>';
 *   sender.split = 8;                       // 每任务并发连接数
 *   sender.setTransport(fn);                // 可选：自定义 HTTP 传输
 *   document.body.appendChild(sender);
 *
 *   const gids = await sender.send([
 *       { url: 'https://example.com/a.zip', filename: 'a.zip' }
 *   ]);
 *   const info = await sender.status(gids[0]);   // 查进度
 *
 * 事件：
 *   'task-added'   detail: { gid, item }
 *   'rpc-error'    detail: { method, message, code }
 */
(function () {
    'use strict';

    // aria2 默认值：8 连接在多数场景够用，又不容易触发站点限流
    const DEFAULT_SPLIT = 8;
    // RPC 调用的超时（毫秒）：aria2 通常很快，超时说明设备不可达
    const RPC_TIMEOUT_MS = 15000;

    class Aria2Sender extends HTMLElement {
        constructor() {
            super();
            // 网络层留空表示用内置 fetch；油猴环境由宿主注入 GM_xmlhttpRequest
            this._transport = null;
            // 递增的 RPC 请求 id，便于人工排查日志
            this._requestId = 0;
            this._rpcUrl = '';
            this._token = '';
            this._split = DEFAULT_SPLIT;
        }

        // ---------- 配置项（用属性也能配，便于 HTML 里直接写） ----------

        get rpcUrl() { return this._rpcUrl || this.getAttribute('rpc-url') || ''; }
        set rpcUrl(value) { this._rpcUrl = String(value || ''); }

        get token() { return this._token || this.getAttribute('token') || ''; }
        set token(value) { this._token = String(value || ''); }

        get split() {
            const raw = this._split != null ? this._split : this.getAttribute('split');
            const parsed = parseInt(raw, 10);
            return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_SPLIT;
        }
        set split(value) { this._split = value; }

        /** 注入自定义 HTTP 传输：签名 (url, body) => Promise<string> */
        setTransport(transport) {
            this._transport = typeof transport === 'function' ? transport : null;
        }

        // ---------- RPC ----------

        /**
         * 发一次 JSON-RPC 调用。
         * aria2 的鉴权方式是「token:密钥」作为 params 的第一项，不是 HTTP 头。
         */
        async rpc(method, params) {
            const url = this.rpcUrl;
            if (!url) {
                const error = new Error('未配置 aria2 RPC 地址');
                this._emitError(method, error);
                throw error;
            }

            const finalParams = this.token ? ['token:' + this.token, ...params] : params;
            const body = JSON.stringify({
                jsonrpc: '2.0',
                id: String(++this._requestId),
                method: method,
                params: finalParams
            });

            let raw;
            try {
                raw = await this._request(url, body);
            } catch (networkError) {
                // 网络层失败（设备不可达、CORS 被拦）与 aria2 返回业务错误要分开报，
                // 否则用户看到「解析失败」会误以为是参数问题
                const error = new Error(
                    '无法连接 aria2（' + url + '）：' + (networkError && networkError.message ? networkError.message : networkError)
                );
                this._emitError(method, error);
                throw error;
            }

            let payload;
            try {
                payload = JSON.parse(raw);
            } catch (parseError) {
                const error = new Error('aria2 返回的不是合法 JSON：' + String(raw).slice(0, 120));
                this._emitError(method, error);
                throw error;
            }

            if (payload && payload.error) {
                const detail = payload.error;
                const error = new Error(
                    'aria2 拒绝请求：' + (detail.message || '未知错误') +
                    (detail.code != null ? '（code ' + detail.code + '）' : '')
                );
                error.code = detail.code;
                this._emitError(method, error);
                throw error;
            }

            return payload ? payload.result : undefined;
        }

        /** 内置传输：用 fetch POST，读写都按文本处理 */
        _request(url, body) {
            if (this._transport) return this._transport(url, body);

            const controller = typeof AbortController === 'function' ? new AbortController() : null;
            const timer = controller ? setTimeout(function () { controller.abort(); }, RPC_TIMEOUT_MS) : null;

            return fetch(url, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: body,
                signal: controller ? controller.signal : undefined
            })
                .then(function (response) { return response.text(); })
                .finally(function () { if (timer) clearTimeout(timer); });
        }

        // ---------- 对外方法 ----------

        /** 探活：拿到版本号说明地址与 token 都对 */
        async ping() {
            const info = await this.rpc('aria2.getVersion', []);
            return info && info.version ? String(info.version) : '';
        }

        /**
         * 投递下载任务。
         * items 可以是单项或数组，每项 { url, filename?, dir?, headers? }
         * 返回 gid 数组（与入参一一对应）。
         */
        async send(items) {
            const list = Array.isArray(items) ? items : [items];
            const gids = [];

            for (let i = 0; i < list.length; i++) {
                const item = list[i] || {};
                if (!item.url) {
                    const error = new Error('第 ' + (i + 1) + ' 项缺少 url');
                    this._emitError('aria2.addUri', error);
                    throw error;
                }

                const options = {
                    // 多连接是这个组件相对浏览器直写的核心价值：
                    // 单流被限速时，多连接往往能把总带宽吃回来
                    split: String(this.split),
                    'max-connection-per-server': String(this.split)
                };
                if (item.filename) options.out = String(item.filename);
                if (item.dir) options.dir = String(item.dir);
                // aria2 的 header 是数组形式，每项 "Key: Value"
                if (Array.isArray(item.headers) && item.headers.length) options.header = item.headers;

                const gid = await this.rpc('aria2.addUri', [[item.url], options]);
                gids.push(gid);
                this.dispatchEvent(new CustomEvent('task-added', {
                    detail: { gid: gid, item: item },
                    bubbles: true,
                    composed: true
                }));
            }

            return gids;
        }

        /** 查询单个任务状态，只取常用字段，避免把整份任务详情塞进事件 */
        async status(gid) {
            const keys = ['status', 'completedLength', 'totalLength', 'downloadSpeed', 'connections', 'errorMessage'];
            const info = await this.rpc('aria2.tellStatus', [gid, keys]);
            if (!info) return null;

            const total = Number(info.totalLength) || 0;
            const completed = Number(info.completedLength) || 0;
            return {
                status: info.status,
                completed: completed,
                total: total,
                percent: total ? Math.round((completed / total) * 100) : 0,
                speed: Number(info.downloadSpeed) || 0,
                connections: Number(info.connections) || 0,
                errorMessage: info.errorMessage || ''
            };
        }

        /** 停止单个任务（aria2 会保留已下载部分，便于之后续传） */
        async pause(gid) {
            await this.rpc('aria2.pause', [gid]);
        }

        _emitError(method, error) {
            this.dispatchEvent(new CustomEvent('rpc-error', {
                detail: { method: method, message: error && error.message, code: error && error.code },
                bubbles: true,
                composed: true
            }));
        }
    }

    // 重复注册会抛错，外部脚本重复引入本文件时靠这行兜住
    if (!customElements.get('aria2-sender')) {
        customElements.define('aria2-sender', Aria2Sender);
    }
})();
